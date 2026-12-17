import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buildDocumentAnalysisBody } from "../../../../worker/document-executor/provider-http.ts";
import { sourceSpanPolicy } from "../../../../worker/document-executor/source-span-extraction.ts";
import { readVerbatimRequests, revisionForRequestDigest } from "../../../../scripts/materials-verbatim-bindings.ts";
import { checkRevision, freezeClauseRequests } from "./freeze-clause-requests.mjs";
import { documentRequestSource } from "./request-source.mjs";

test("recreates the revised 24+6 bodies without importing answers or inheriting a grant", async () => {
  const next = await freezeClauseRequests();
  const old = readVerbatimRequests();
  assert.deepEqual(readVerbatimRequests("clause-coverage-v1"), next);
  assert.equal(JSON.stringify(next, null, 2) + "\n", await readFile(new URL("./clause-request-bindings.json", import.meta.url), "utf8"));
  assert.equal(next.authorization, null);
  assert.equal(next.issuedRequests, 0);
  assert.equal(next.newSpendMicroUsd, 0);
  assert.deepEqual(next.fullMatrix, old.fullMatrix);
  assert.equal(next.records.length, 30);
  for (const [i, row] of next.records.entries()) {
    const prior = old.records[i];
    assert.equal(row.originalV4RequestBodySha256, prior.requestBodySha256);
    assert.equal(row.userMessageSha256, prior.userMessageSha256);
    assert.equal(row.reservationMicroUsd, prior.reservationMicroUsd);
    assert.ok(row.requestBodyBytes <= row.inputTokenUpperBound);
  }
  for (const [group, entry] of Object.entries(next.configurations)) {
    assert.deepEqual(entry.config, old.configurations[group].config);
    assert.equal(entry.qualification.qualified, false);
    assert.notEqual(entry.operatorConfigurationSha256IfQualified, old.configurations[group].operatorConfigurationSha256IfQualified);
  }
  assert.doesNotMatch(JSON.stringify(next), /"(?:messages|content|text|segments|goldFields|expectedReviewPoints|apiKey|credentialSha256)":/u);
  assert.throws(() => revisionForRequestDigest("a".repeat(64)));
  assert.throws(() => readVerbatimRequests("not-a-revision"));
});

test("the revision comparison rejects a different prompt, reordered messages, a changed user message, price or privacy", async () => {
  const prior = readVerbatimRequests(), next = readVerbatimRequests("clause-coverage-v1");
  const { config, qualification } = next.configurations["resume-jd"];
  const oldPrompt = sourceSpanPolicy(config.providerPolicyId).prompt;
  const newPrompt = sourceSpanPolicy(config.providerPolicyId, qualification.promptRevision).prompt;
  const { documents } = JSON.parse(await readFile(new URL("../../../../" + prior.sources.corpora[0].path, import.meta.url)));
  const raw = buildDocumentAnalysisBody(documentRequestSource(documents[0]), config, qualification);
  const compare = value => checkRevision(value, prior.records[0], oldPrompt, newPrompt);
  assert.deepEqual(compare(raw), next.records[0]);
  for (const change of [
    b => b.messages[0].content = oldPrompt, b => b.messages.reverse(), b => b.messages[1].content += " ",
    b => b.provider.zdr = false, b => b.provider.only.push("fallback"), b => b.provider.max_price.prompt++,
    b => b.reasoning.effort = "high", b => b.tools = [],
  ]) {
    const body = JSON.parse(raw);
    change(body);
    assert.throws(() => compare(JSON.stringify(body)));
  }
});
