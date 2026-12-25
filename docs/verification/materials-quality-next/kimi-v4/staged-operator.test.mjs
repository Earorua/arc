import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { registerSupplementLedger, supplementFixtureToken } from "../../../../scripts/materials-supplement-ledger.ts";
import { runVerbatimQualityFixture } from "../../../../scripts/materials-current-quality-operator.ts";
import { exportSupplementRun } from "../../../../scripts/collect-materials-supplements.ts";
import { loadVerbatimQualityRuntime, verbatimRuntimeFiles } from "../../../../scripts/materials-current-quality-runtime.ts";
import { fixtureGenerationResponse } from "../../../../tests/helpers/document-generation-response.ts";

const sha = value => createHash("sha256").update(value).digest("hex");
const [originalBytes, clauseBytes, contributionBytes] = await Promise.all(["request-bindings.json", "clause-request-bindings.json", "contribution-request-bindings.json"]
  .map(name => readFile(new URL(name, import.meta.url))));
const account = { creatorUserId: "fixture-owner", organizationId: null, workspaceId: "fixture-workspace" };
const at = "2026-12-04T09:05:00.000Z", now = () => new Date(at);
const window = { approvedAt: "2026-12-04T09:00:00.000Z", expiresAt: "2026-12-04T11:00:00.000Z" };
const attachment = (file, bytes = "fixture") => ({ path: file, sha256: sha(bytes) });

function packet(ledgerSha256, manifestBytes) {
  const manifest = JSON.parse(manifestBytes), primary = manifest.configurations["resume-jd"], six = manifest.configurations.supplement;
  const ids = { candidateCommit: "b".repeat(40), credentialSha256: sha(supplementFixtureToken) };
  const settings = JSON.stringify({ runId: "v4-fixture-primary", config: primary.config, qualification: { ...primary.qualification, qualified: true }, authorization: {
    id: "v4-fixture-primary-grant", runId: "v4-fixture-primary", ...window, endpoint: primary.config.endpoint, provider: primary.config.provider,
    model: primary.config.model, providerPolicyId: primary.config.providerPolicyId, priceVersion: primary.config.priceVersion,
    routingPolicy: primary.config.routingPolicy, receiptRoute: primary.qualification.receiptRoute, inputMicroUsdPerMillionTokens: 2_000_000,
    promptRevision: primary.qualification.promptRevision,
    outputMicroUsdPerMillionTokens: 10_000_000, maxRequests: 24, totalBudgetMicroUsd: 2_000_000, corpusSha256: manifest.sources.corpora[0].sha256,
    privacyEvidence: "https://example.invalid/privacy", pricingEvidence: "https://example.invalid/pricing" } });
  const supplementRaw = JSON.stringify({ config: six.config, qualification: { ...six.qualification, qualified: true }, authorization: {
    id: "v4-fixture-six-grant", runId: "v4-fixture-six", issuedBy: "fixture-issuer", ...ids, ...window, ledgerSha256,
    purpose: "collect-six-synthetic-supplements", documents: manifest.records.filter(row => row.group === "supplement")
      .map(({ documentId, documentVersionId, textVersionId }) => ({ documentId, documentVersionId, textVersionId })),
    corpusSha256: manifest.sources.corpora[1].sha256, configurationSha256: six.operatorConfigurationSha256IfQualified, outputSchemaVersion: "2026.11.1",
    maxRequests: 6, totalBudgetMicroUsd: 450_000, perRequestMicroUsd: 75_000, maxMetadataReadsPerDocument: 3 } });
  const creditsRaw = JSON.stringify({ version: "materials-modal-account-readback-v1", reviewedBy: "fixture-reviewer", capturedAt: at, account,
    credentialSha256: ids.credentialSha256, source: "openrouter-credits-ui", precision: "whole-dollar-lower-bound", displayedUsd: "4.20",
    evidence: attachment("fixture-credits.json"), strictZdrAssigned: true, safetyRetentionAllowed: false, inputOutputLogging: false,
    trainingEnabled: false, publicPrompts: false, traceDestinations: 0, responseCacheOptIn: false, modalByok: false, byokOnlyRouting: false,
    implicitCacheScope: "thirty-synthetic-documents" });
  const runtimeFiles = [...verbatimRuntimeFiles, "docs/verification/materials-quality-next/kimi-v4/provider-admission-review.json"];
  const approvalRaw = JSON.stringify({ version: "materials-current-quality-modal-verbatim-v4", status: "owner-approved", packetId: "v4-offline-fixture",
    ...ids, ...window, packetCommit: "c".repeat(40), ownerApproval: attachment("fixture-owner.md"), accountReadback: attachment("fixture-account.json", creditsRaw),
    sourceManifest: attachment("docs/fixture-source.json"), attachments: runtimeFiles.map(file => attachment(file)),
    qualification: { runId: "v4-fixture-primary", authorizationId: "v4-fixture-primary-grant", issuance: attachment("fixture-primary.json", settings) },
    supplement: { runId: "v4-fixture-six", authorizationId: "v4-fixture-six-grant", issuance: attachment("fixture-six.json", supplementRaw) },
    requestDraftSha256: sha(manifestBytes), firstReceiptDocumentId: "resume-01", totalBudgetMicroUsd: 2_450_000, maxMetadataReadsPerDocument: 3,
    approvedKeyLimitMicroUsd: 3_750_000, implicitCacheAccepted: true, screeningAndLegalPreservationAccepted: true });
  return { approvalRaw, approvalSha256: sha(approvalRaw), creditsRaw, settings, supplementRaw };
}

// Positive control for the software path only. Supply just the source facts and review
// points on the response side. The application must produce every course observation.
async function sourceReplies() {
  const { constructedControl } = await import("../../materials-quality-v2/candidate-controls.mjs");
  return new Map(constructedControl().documents.map(({ documentId, candidates, reviewPoints }) => [documentId, {
    format: "source-spans-v3", reviewPoints,
    items: candidates.map(({ kind, source, requirementLevel, skillLabels, selfLevelHint }) =>
      ({ kind, source, requirementLevel, skillTerms: skillLabels, selfLevelHint })),
  }]));
}

function transportFixture(scenario, manifest, replies) {
  const { config, qualification } = manifest.configurations["resume-jd"];
  const route = { name: "Modal | " + qualification.receiptRoute.generationModel, model_id: config.model, provider_name: "Modal", tag: "modal/mxfp4",
    quantization: "mxfp4", service_tier: null, status: 0, pricing: { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000002" },
    max_completion_tokens: 4096, max_prompt_tokens: null, context_length: 20096, supported_parameters: ["max_tokens", "response_format", "reasoning"] };
  const observed = { bodies: [], funding: 0, regularCatalogues: 0, zdrCatalogues: 0, reads: [], settled: new Set() };
  const transport = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "openrouter.ai"); assert.equal(init.redirect, "manual");
    if (url.pathname === "/api/v1/key") {
      observed.funding++;
      if (scenario === "positive") assert.equal(observed.settled.size, observed.funding === 1 ? 0 : 24);
      const insufficient = scenario === "balance" && observed.funding === 2;
      const remaining = insufficient ? 0.44 : 2.46, spent = insufficient ? 3.31 : 1.29;
      const budget = { scope: "key_limit", budget_id: null, guardrail_id: null, limit_usd: 3.75, spend_usd: spent, remaining_usd: remaining,
        reset_interval: null, resets_at: null, include_byok: false };
      return Response.json({ data: { creator_user_id: account.creatorUserId, organization_id: null, workspace_id: account.workspaceId, limit: 3.75,
        limit_remaining: remaining, usage: spent, limit_reset: null, byok_usage: 0, include_byok_in_limit: false, is_free_tier: false,
        is_management_key: false, is_provisioning_key: false, allowed_data_regions: ["global"], effective_budget: budget, budgets: [budget] } });
    }
    if (url.pathname.endsWith("/endpoints")) { observed.regularCatalogues++; return Response.json({ data: { id: config.model, endpoints: [route] } }); }
    if (url.pathname.endsWith("/zdr")) {
      observed.zdrCatalogues++;
      if (scenario === "positive" && observed.zdrCatalogues === 12) {
        assert.equal(observed.bodies.length, 10);
        assert.equal(init.method, "GET");
        assert.equal(init.headers, undefined);
        throw new TypeError("simulated pre-header reset", { cause: { code: "ECONNRESET" } });
      }
      if (scenario === "interrupted" && observed.zdrCatalogues >= 12)
        throw new TypeError("private connection detail", { cause: { code: "ECONNRESET" } });
      const withdrawn = scenario === "withdrawn" && observed.zdrCatalogues === 27;
      return Response.json({ data: [{ ...route, safety_retention: withdrawn }] });
    }
    if (url.pathname === "/api/v1/generation") {
      const id = url.searchParams.get("id"); assert.match(id, /^v4-local-\d+$/u);
      const pending = scenario === "positive" && ["v4-local-1", "v4-local-25"].includes(id) && !observed.reads.includes(id);
      observed.reads.push(id);
      if (pending) return new Response(null, { status: 404 });
      observed.settled.add(id);
      return fixtureGenerationResponse(id, config.model, qualification.receiptRoute);
    }
    assert.equal(url.href, config.endpoint); assert.equal(init.method, "POST");
    assert.equal(observed.settled.size, observed.bodies.length, "previous receipt must be checked before another send");
    const record = manifest.records[observed.bodies.length];
    assert.equal(sha(init.body), record.requestBodySha256); observed.bodies.push(record.documentId);
    const args = JSON.parse(init.body); assert.equal(args.reasoning.effort, "low");
    assert.equal(sha(args.messages[0].content), manifest.policy.systemPromptSha256);
    const wire = replies ? replies.get(record.documentId) : { format: "source-spans-v3", items: [], reviewPoints: [] };
    assert.ok(wire);
    if (!replies && record.documentId === "resume-01") {
      const { segments } = JSON.parse(args.messages[1].content), segment = segments.find(s => s.segmentId.endsWith("segment-2"));
      wire.items.push({ kind: "experience", source: { segmentId: segment.segmentId, quote: segment.text }, requirementLevel: null, skillTerms: ["清洗空值记录"], selfLevelHint: null });
    }
    const truncated = !replies && record.documentId === "supplement-01";
    const id = scenario === "duplicate" && record.documentId === "supplement-01" ? "v4-local-1" : `v4-local-${observed.bodies.length}`;
    return Response.json({ id, model: config.model, provider: "Modal",
      usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.000007 }, choices: [{ finish_reason: truncated ? "length" : "stop",
        native_finish_reason: truncated ? "max_tokens" : "stop", message: { role: "assistant", content: truncated ? "{" : JSON.stringify(wire) } }] });
  };
  return { observed, transport };
}

const scenarios = {
  contributions: "the contribution revision binds both ledgers and scores 30 controls without live credit",
  stale: "the contribution revision refuses approval for the earlier clause request set before any transport",
  positive: "V4 positive control recovers read-only lookups and grades both settled groups without model credit",
  interrupted: "records a strict catalogue failure before jd-02 without retrying any paid handoff",
  source: "distinguishes private source failures without retaining the exception",
  withdrawn: "rejects a changed privacy policy before the first supplement without retry",
  complete: "reopens two settled fixture ledgers and scores the 30 V4 wire responses",
  clauses: "binds the clause revision across all 30 simulated requests, both ledgers and the score",
  mixed: "rejects an original operator packet with revised issuance files before contacting the fixture",
  balance: "stops before the 25th handoff when the second funding check fails",
  duplicate: "holds the first supplement that repeats a primary receipt without another metadata read or inference",
};
for (const [scenario, title] of Object.entries(scenarios)) test(title, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "arc-v4-staging-"));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), await realpath(tmpdir()));
    assert.match(path.basename(target), /^arc-v4-staging-/u);
    await rm(target, { recursive: true, force: true });
  });
  const supplementDirectory = path.join(directory, "six-ledger"); await mkdir(supplementDirectory);
  const contribution = scenario === "contributions" || scenario === "stale";
  const positive = scenario === "positive" || scenario === "contributions";
  const bytes = contribution ? contributionBytes : ["clauses", "mixed", "positive"].includes(scenario) ? clauseBytes : originalBytes;
  const manifest = JSON.parse(bytes);
  const inputs = packet(registerSupplementLedger(supplementDirectory), bytes);
  const replies = positive ? await sourceReplies() : undefined;
  const { observed, transport } = transportFixture(positive ? "positive" : scenario, manifest, replies);
  let checks = 0;
  // Let the successful control's persisted timestamps advance across the two delayed lookups.
  const start = performance.now();
  const clock = positive ? () => new Date(Date.parse(at) + performance.now() - start) : now;
  const run = () => runVerbatimQualityFixture({ ...inputs, directory, supplementDirectory, now: clock, transport, verifySource: async () => {
    if (scenario === "source" && ++checks === 3) throw new Error("private source detail");
  } });
  if (positive) {
    const network = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected external fetch"); });
    const result = await run();
    assert.equal(network.mock.callCount(), 0);
    assert.equal(result.status, "collection-recorded");
    assert.equal(result.mode, "offline-test");
    assert.equal(result.captureComplete, true);
    assert.deepEqual([result.qualificationRequests, result.supplementRequests, result.heldMicroUsd], [24, 6, 0]);
    assert.deepEqual(observed.bodies, manifest.records.map(row => row.documentId));
    assert.deepEqual([observed.funding, observed.regularCatalogues, observed.zdrCatalogues], [2, 32, 33]);
    assert.equal(observed.settled.size, 30);
    assert.equal(observed.reads.length, 32);
    const [primary, six, grade] = await Promise.all(["qualification/v4-fixture-primary/result.json", "supplement-result.json",
      "current-quality-result.json"].map(async name => JSON.parse(await readFile(path.join(directory, name)))));
    assert.deepEqual([primary.settledMicroUsd, six.settledMicroUsd], [24 * 7, 6 * 7]);
    assert.deepEqual([primary.heldMicroUsd, six.heldMicroUsd], [0, 0]);
    // The old canonical-label check still fails on these verbatim terms. Preserve
    // both diagnostics even when the independently reviewed V4 criteria pass.
    assert.equal(primary.stoppedReason, null);
    assert.equal(primary.passed, false);
    assert.equal(six.quality.passed, false);
    assert.equal(six.reason, "quality-threshold-failed");
    assert.equal(grade.runExpectation.promptRevision, contribution ? "contribution-scope-v1" : "clause-coverage-v1");
    assert.equal(grade.runExpectation.mode, "offline-test");
    assert.equal(grade.captureAccounting.receiptVerifiedDocuments, 30);
    assert.deepEqual(grade.captureAccounting.missingDocumentIds, []);
    assert.equal(grade.captureAccounting.collections.length, 2);
    assert.ok(grade.captureAccounting.collections.every(group => group.mode === "offline-test" && group.complete));
    assert.equal(grade.componentObservations.length, 30);
    for (const [i, row] of grade.componentObservations.entries()) {
      assert.equal(row.documentId, manifest.records[i].documentId);
      assert.equal(row.captureIdentity.requestBodySha256, manifest.records[i].requestBodySha256);
      assert.equal(row.accounting.audit.extractionRead, "parsed");
      assert.equal(row.sourceValidation.status, "valid");
      assert.equal(row.views.simulatedExplicitChoice.planWritesPerformed, false);
      assert.deepEqual(row.accounting.audit.metadataLookups.map(lookup => lookup.httpStatus), [0, 24].includes(i) ? [404, 200] : [200]);
    }
    assert.equal(grade.actualModelQualityEvaluated, false);
    assert.equal(grade.actualProductIntegrationVerified, false);
    assert.equal(grade.qualificationApproved, false);
    assert.equal(grade.gateApproved, false);
    assert.equal(grade.releaseApproved, false);
    assert.deepEqual(grade.adapterIssues, []);
    assert.equal(grade.source.status, "passed");
    assert.equal(grade.source.documents.length, 30);
    assert.ok(grade.source.documents.every(doc => doc.status === "passed" && doc.metrics.sourceValidity.value === 1));
    const fields = grade.source.documents.flatMap(doc => doc.fields);
    assert.equal(fields.filter(field => field.fieldKind === "legacy" && field.passed).length, 84);
    assert.equal(fields.filter(field => field.fieldKind === "additional" && field.passed).length, 2);
    assert.equal(grade.course.status, "passed");
    assert.equal(grade.course.view, "simulated-explicit-choice");
    assert.equal(grade.course.observations.length, 146);
    assert.ok(grade.course.observations.every(row => row.status === "passed"));
    assert.equal(grade.status, "passed");
    t.diagnostic(JSON.stringify({ mode: result.mode, input: "constructed-source-control", actualModelQualityEvaluated: false,
      receiptPairs: observed.settled.size, metadataReads: observed.reads.length, heldMicroUsd: result.heldMicroUsd,
      legacyPrimaryPassed: primary.documents.filter(doc => doc.quality?.passed).length,
      legacySupplementPassed: six.quality.documents.filter(doc => doc.passed).length,
      sourcePassed: grade.source.documents.length, fieldsPassed: fields.length, classification: grade.source.classification,
      citations: grade.source.documents.reduce((sum, doc) => sum + doc.metrics.sourceValidity.numerator, 0),
      coursePassed: grade.course.observations.length, gateApproved: grade.gateApproved }));
    return;
  }
  if (scenario === "mixed" || scenario === "stale") {
    inputs.approvalRaw = JSON.stringify({ ...JSON.parse(inputs.approvalRaw), requestDraftSha256: sha(contribution ? clauseBytes : originalBytes) });
    inputs.approvalSha256 = sha(inputs.approvalRaw);
    await assert.rejects(run(), /current-quality-operator-refused/u);
    assert.equal(observed.funding + observed.regularCatalogues + observed.zdrCatalogues + observed.bodies.length, 0);
    return;
  }
  if (["interrupted", "withdrawn", "source"].includes(scenario)) {
    await assert.rejects(run());
    const sent = { interrupted: 10, withdrawn: 24, source: 0 }[scenario];
    assert.deepEqual(observed.bodies, manifest.records.slice(0, sent).map(row => row.documentId));
    assert.equal(observed.reads.length, sent);
    assert.equal(observed.zdrCatalogues, { interrupted: 13, withdrawn: 27, source: 1 }[scenario]);
    const supplemental = scenario === "withdrawn";
    const location = supplemental ? "supplement-result.json" : "qualification/v4-fixture-primary/result.json";
    const result = JSON.parse(await readFile(path.join(directory, location)));
    assert.equal(result.requestsSent, supplemental ? 0 : sent);
    assert.equal(result.heldMicroUsd, 0);
    assert.equal(result.reason ?? result.stoppedReason, "operator-before-send-refused");
    const log = JSON.parse(await readFile(path.join(directory, "before-send-refusal.json")));
    assert.deepEqual(log, { group: supplemental ? "supplement" : "resume-jd", documentId: manifest.records[sent].documentId,
      stage: scenario === "source" ? "source" : "catalogue",
      ...(scenario === "source" ? {} : { catalogue: "strict-zdr", reason: supplemental ? "policy" : "connection", attempts: supplemental ? 1 : 2 }) });
    return;
  }
  if (scenario === "balance") {
    await assert.rejects(run(), /current-quality-operator-refused/u);
    assert.deepEqual(observed.bodies, manifest.records.slice(0, 24).map(row => row.documentId));
    await assert.rejects(readFile(path.join(directory, "v4-fixture-six.started")), { code: "ENOENT" });
  } else if (scenario === "duplicate") {
    await assert.rejects(run());
    assert.deepEqual(observed.bodies, manifest.records.slice(0, 25).map(row => row.documentId));
    assert.equal(observed.reads.length, 24);
    const stopped = JSON.parse(await readFile(path.join(directory, "supplement-result.json")));
    assert.equal(stopped.requestsSent, 1); assert.equal(stopped.heldMicroUsd, 72_960); assert.equal(stopped.settledMicroUsd, 0);
    const archive = await exportSupplementRun(inputs.supplementRaw, sha(inputs.supplementRaw), supplementDirectory, "offline-test", "verbatim-quality");
    const attempted = archive.outputs.find(row => row.documentId === "supplement-01");
    assert.equal(attempted.audit.status, "duplicate-receipt"); assert.equal(attempted.receiptClaim.receiptId, "v4-local-1");
    assert.equal(attempted.receiptId, null); assert.equal(attempted.audit.metadataAttempts, 0);
  } else {
    const result = await run();
    assert.equal(result.mode, "offline-test"); assert.equal(result.captureComplete, true); assert.equal(result.heldMicroUsd, 0);
    assert.deepEqual(observed.bodies, manifest.records.map(row => row.documentId));
    const grade = JSON.parse(await readFile(path.join(directory, "current-quality-result.json")));
    assert.equal(grade.actualModelQualityEvaluated, false); assert.equal(grade.gateApproved, false); assert.equal(grade.releaseApproved, false);
    assert.equal(grade.source.status, "failed"); assert.equal(grade.captureAccounting.receiptVerifiedDocuments, 30);
    const first = grade.componentObservations.find(row => row.documentId === "resume-01");
    assert.deepEqual(first.confirmationItemsForCourse[0].skillLabels, ["清洗空值记录"]);
    const truncated = grade.componentObservations.find(row => row.documentId === "supplement-01");
    assert.equal(truncated.rawAssistant.finishReason, "length"); assert.equal(truncated.decodedCandidateState, "null");
    assert.equal(observed.regularCatalogues, 32); assert.equal(observed.zdrCatalogues, 32);
    const approval = JSON.parse(inputs.approvalRaw);
    const expectedGroup = group => ({ runId: group.runId, authorizationId: group.authorizationId, issuanceSha256: group.issuance.sha256 });
    const expected = { mode: "offline-test", candidateCommit: approval.candidateCommit,
      ...(manifest.policy.promptRevision ? { promptRevision: manifest.policy.promptRevision } : {}),
      qualification: expectedGroup(approval.qualification), supplement: expectedGroup(approval.supplement) };
    assert.deepEqual(grade.runExpectation, expected);
    const runtime = await loadVerbatimQualityRuntime();
    const references = await runtime.loadV4ReviewedReferences();
    const captureDirectory = path.join(directory, "captures", expected.qualification.runId);
    const bindingSha256 = sha(await readFile(path.join(captureDirectory, "binding.json")));
    const qualification = await runtime.readV4QualificationCaptures(captureDirectory, bindingSha256, inputs.settings, expected);
    const supplement = await runtime.readV4SupplementCaptures(supplementDirectory, inputs.supplementRaw, expected);
    if (scenario === "clauses") {
      const legacy = { ...expected };
      delete legacy.promptRevision;
      await assert.rejects(runtime.readV4QualificationCaptures(captureDirectory, bindingSha256, inputs.settings, legacy), /capture-integrity/u);
      await assert.rejects(runtime.readV4SupplementCaptures(supplementDirectory, inputs.supplementRaw, legacy), /capture-integrity/u);
      await assert.rejects(runtime.evaluateV4CapturedQuality({ qualification, supplement }, references, legacy), /capture-integrity/u);
    }
    const wrongPair = await runtime.readV4SupplementCaptures(supplementDirectory, inputs.supplementRaw,
      { ...expected, qualification: { ...expected.qualification, runId: "different-fixture-run" } });
    for (const other of [structuredClone(supplement), wrongPair]) {
      await assert.rejects(runtime.evaluateV4CapturedQuality({ qualification, supplement: other }, references, expected));
    }
    const reads = { qualification: 0, supplement: 0, courseView: 0 };
    const repeatedRead = await runtime.evaluateV4CapturedQuality({
      get qualification() { return ++reads.qualification === 1 ? qualification : { ...qualification, mode: "authorized-live" }; },
      get supplement() { return ++reads.supplement === 1 ? supplement : { ...supplement, mode: "authorized-live" }; },
      get courseView() { return ++reads.courseView === 1 ? "baseline" : "simulated-explicit-choice"; },
    }, references, expected);
    assert.deepEqual(reads, { qualification: 1, supplement: 1, courseView: 1 });
    assert.equal(repeatedRead.actualModelQualityEvaluated, false);
  }
  assert.equal(observed.funding, 2);
});
