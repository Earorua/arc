// Build only in memory. Publish commitments to the 30 new bodies, never their content or a grant.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "../../../../app/lib/planning/fingerprint.ts";
import { documentAcceptanceConfigurationDigest } from "../../../../worker/document-executor/acceptance-policy.ts";
import { buildDocumentAnalysisBody, calculateDocumentReservation, documentProviderQualificationSchema,
  isDocumentProviderQualified } from "../../../../worker/document-executor/provider-http.ts";
import { CLAUSE_COVERAGE_REVISION, CONTRIBUTION_SCOPE_REVISION, sourceSpanPolicy } from "../../../../worker/document-executor/source-span-extraction.ts";
import { documentRequestSource } from "./request-source.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const baseline = { path: "docs/verification/materials-quality-next/kimi-v4/request-bindings.json",
  sha256: "632c34684c5da494e7cdc841364f3539a1e0e0f9b130af6a61cb47b0ab882bdd" };
async function pinned(file) {
  const bytes = await readFile(new URL("../../../../" + file.path, import.meta.url));
  assert.equal(sha(bytes), file.sha256, file.path);
  return JSON.parse(bytes);
}

// Restoring the old system message must reproduce the exact historical bytes. This
// catches any change to the user data, message order, price, routing or output limits.
export function checkRevision(raw, row, originalPrompt, revisedPrompt) {
  assert.equal(typeof raw, "string");
  const body = JSON.parse(raw);
  assert.equal(JSON.stringify(body), raw, "noncanonical wire");
  assert.ok(body.messages[0].role === "system" && body.messages[0].content === revisedPrompt, "wrong system instruction");
  assert.equal(sha(body.messages[1].content), row.userMessageSha256);
  const fixedBytes = Buffer.byteLength(JSON.stringify({ ...body, messages: [body.messages[0]] }));
  const requestBodyBytes = Buffer.byteLength(raw);
  assert.equal(row.inputTokenUpperBound, Buffer.byteLength(body.messages[1].content) + 4096);
  assert.ok(fixedBytes < 4096 && requestBodyBytes <= row.inputTokenUpperBound && row.inputTokenUpperBound <= 16_000);
  body.messages[0].content = originalPrompt;
  assert.equal(sha(JSON.stringify(body)), row.requestBodySha256, "non-prompt change to request");
  return { ...row, originalV4RequestBodySha256: row.requestBodySha256,
    requestBodySha256: sha(raw), requestBodyBytes, fixedBytes };
}

export const freezeClauseRequests = () => freezeRevision(CLAUSE_COVERAGE_REVISION, "581f865e7be79236dac1cca1c47e81091d2f4671");
export const freezeContributionRequests = () => freezeRevision(CONTRIBUTION_SCOPE_REVISION, "b59836455b98e393f89e73533a944afa77f3134e");

async function freezeRevision(revision, applicationCommit) {
  const original = await pinned(baseline);
  const policy = sourceSpanPolicy(original.policy.policyId, revision);
  const historical = sourceSpanPolicy(original.policy.policyId);
  assert.equal(sha(historical.prompt), original.policy.systemPromptSha256);
  assert.deepEqual({ ...policy, prompt: historical.prompt }, historical);
  if (revision === CLAUSE_COVERAGE_REVISION) {
    assert.ok(policy.prompt.startsWith(historical.prompt + "\n") && policy.prompt.length > historical.prompt.length + 1);
  } else {
    assert.equal(revision, CONTRIBUTION_SCOPE_REVISION);
    const prior = sourceSpanPolicy(original.policy.policyId, CLAUSE_COVERAGE_REVISION);
    assert.notEqual(sha(policy.prompt), sha(prior.prompt));
    // Only the nomination paragraph changes relative to the original prompt.
    const lines = policy.prompt.split("\n"), before = historical.prompt.split("\n");
    assert.equal(lines.length, before.length);
    assert.notEqual(lines[3], before[3]);
    lines[3] = before[3];
    assert.deepEqual(lines, before);
  }
  const configurations = {}, records = [];
  const inputs = await Promise.all(original.sources.corpora.map(pinned));
  for (const [i, { group, count }] of original.sources.corpora.entries()) {
    const old = original.configurations[group], { config } = old;
    const qualification = { ...old.qualification, promptRevision: revision };
    const shape = documentProviderQualificationSchema.parse({ ...qualification, qualified: true });
    assert.equal(qualification.qualified, false);
    assert.ok(!isDocumentProviderQualified(config, shape) && !isDocumentProviderQualified(config, shape, "current-quality")
      && isDocumentProviderQualified(config, shape, "verbatim-quality"));
    const digest = await documentAcceptanceConfigurationDigest(config, shape);
    assert.notEqual(digest, old.operatorConfigurationSha256IfQualified);
    const reserved = calculateDocumentReservation(config, shape);
    assert.equal(reserved, 72_960);
    assert.ok(count === old.requests && reserved * count === old.totalReservationMicroUsd && reserved * count <= old.fullGroupBudgetCeilingMicroUsd);
    configurations[group] = { ...old, qualification, draftConfigurationSha256: sha(canonicalJson({ config, qualification })),
      originalV4ConfigurationSha256: old.operatorConfigurationSha256IfQualified, operatorConfigurationSha256IfQualified: digest };
    assert.equal(inputs[i].documents.length, count);
    for (const doc of inputs[i].documents) {
      const row = original.records[records.length], source = documentRequestSource(doc);
      assert.ok(doc.synthetic === true && doc.id === row.documentId && doc.kind === row.kind && group === row.group
        && doc.documentVersionId === row.documentVersionId && doc.textVersionId === row.textVersionId);
      assert.equal(sha(source.text), row.sourceTextSha256);
      assert.equal(sha(JSON.stringify(source.segments.map(({ id, start, end }) => ({ id, start, end })))), row.segmentBoundariesSha256);
      assert.equal(sha(buildDocumentAnalysisBody(source, config, old.qualification)), row.requestBodySha256);
      assert.equal(row.reservationMicroUsd, reserved);
      const raw = buildDocumentAnalysisBody(source, config, shape);
      records.push(checkRevision(raw, row, historical.prompt, policy.prompt));
    }
  }
  assert.equal(records.length, 30);
  assert.equal(new Set(records.map(row => row.requestBodySha256)).size, 30);
  assert.ok(records.every(row => row.requestBodySha256 !== row.originalV4RequestBodySha256));
  return { schemaVersion: "materials-kimi-v4-clause-requests-v1", status: "offline-review-only", authorization: null,
    issuedRequests: 0, newModelCalls: 0, newSpendMicroUsd: 0, sources: { applicationCommit, baseline, corpora: original.sources.corpora },
    policy: { ...original.policy, promptRevision: revision, originalV4SystemPromptSha256: original.policy.systemPromptSha256,
      systemPromptSha256: sha(policy.prompt) }, fullMatrix: original.fullMatrix, configurations, records };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const contribution = args[0] === "--contribution";
  if (contribution) args.shift();
  const target = new URL(contribution ? "./contribution-request-bindings.json" : "./clause-request-bindings.json", import.meta.url);
  assert.ok(!args.length || (args.length === 1 && args[0] === "--write-new"));
  const value = await (contribution ? freezeContributionRequests() : freezeClauseRequests());
  const bytes = JSON.stringify(value, null, 2) + "\n";
  if (args.length) await writeFile(target, bytes, { flag: "wx" });
  assert.equal(sha(await readFile(target)), sha(bytes));
  console.log(JSON.stringify({ sha256: sha(bytes), documents: value.records.length, revision: value.policy.promptRevision,
    fixedBytes: value.records[0].fixedBytes, minimumHeadroom: Math.min(...value.records.map(r => r.inputTokenUpperBound - r.requestBodyBytes)),
    modelCalls: 0, authorized: false }));
}
