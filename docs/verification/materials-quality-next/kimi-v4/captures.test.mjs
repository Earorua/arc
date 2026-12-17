import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as captures from "../current-captures.ts";
import * as adapter from "../current-adapter.ts";
import { runCurrentQualificationFixture } from "../../../../scripts/materials-current-quality-operator.ts";
import { registerSupplementLedger, supplementFixtureToken } from "../../../../scripts/materials-supplement-ledger.ts";
import { collectSupplementRun } from "../../../../scripts/collect-materials-supplements.ts";
import { fixtureGenerationResponse } from "../../../../tests/helpers/document-generation-response.ts";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const manifestBytes = await readFile(new URL("./request-bindings.json", import.meta.url));
const manifest = JSON.parse(manifestBytes);
const { config, qualification } = manifest.configurations["resume-jd"];
const window = { approvedAt: "2026-12-04T09:00:00.000Z", expiresAt: "2026-12-04T11:00:00.000Z" };
const runId = "v4-readback-primary", authorizationId = "v4-readback-grant";
const settings = JSON.stringify({ runId, config, qualification: { ...qualification, qualified: true }, authorization: {
  id: authorizationId, runId, ...window, endpoint: config.endpoint, model: config.model, provider: config.provider,
  providerPolicyId: config.providerPolicyId, priceVersion: config.priceVersion, routingPolicy: config.routingPolicy,
  receiptRoute: qualification.receiptRoute, inputMicroUsdPerMillionTokens: 2_000_000, outputMicroUsdPerMillionTokens: 10_000_000,
  maxRequests: 24, totalBudgetMicroUsd: 2_000_000, corpusSha256: manifest.sources.corpora[0].sha256,
  pricingEvidence: "https://example.invalid/prices", privacyEvidence: "https://example.invalid/privacy" } });
const expected = { mode: "offline-test", candidateCommit: "e".repeat(40), qualification: { runId, authorizationId, issuanceSha256: sha(settings) },
  supplement: { runId: "v4-readback-six", authorizationId: "v4-readback-six-grant", issuanceSha256: sha("separate six grant") } };

test("reads a stopped V4 qualification from its original captures and journal with its paired packet", async t => {
  assert.equal(typeof captures.readV4QualificationCaptures, "function");
  const directory = await mkdtemp(path.join(tmpdir(), "arc-v4-readback-"));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.match(path.basename(directory), /^arc-v4-readback-/u);
    await rm(directory, { recursive: true, force: true });
  });
  let sent = 0;
  const fixture = await runCurrentQualificationFixture({ directory, settings,
    approval: { version: "materials-current-quality-modal-verbatim-v4", candidateCommit: expected.candidateCommit, ...window,
      requestDraftSha256: sha(manifestBytes), credentialSha256: sha(supplementFixtureToken) }, now: () => new Date("2026-12-04T09:03:00.000Z"),
    verifySource: async () => {}, checkRoute: async () => { if (sent === 3) throw new Error("fixture stopped"); },
    fetch: async (url, init) => {
      if (init.method === "GET") return fixtureGenerationResponse(new URL(url).searchParams.get("id"), config.model, qualification.receiptRoute);
      assert.equal(init.method, "POST");
      assert.equal(sha(init.body), manifest.records[sent].requestBodySha256);
      sent++;
      const choices = [{ finish_reason: sent === 1 ? "stop" : "length", message: { content: sent === 1 ? '{"format":"source-spans-v3","items":[],"reviewPoints":[]}' : "{" } }];
      if (sent === 3) choices.push({ finish_reason: "stop", message: { content: "{}" } });
      return Response.json({ id: "v4-transport-fixture-" + sent, model: config.model, provider: "Modal",
        usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.000007 }, choices });
    } });
  const read = (issuance = settings, pair = expected) => captures.readV4QualificationCaptures(fixture.captureDirectory, fixture.bindingSha256, issuance, pair);
  assert.equal(sent, 3);
  const batch = await read();
  assert.equal(batch.complete, false);
  assert.equal(batch.missingDocumentIds.length, 21);
  assert.equal(batch.outputs[0].provenance.actualModelOutput, false);
  assert.deepEqual(batch.outputs[0].decodedCandidate.items, []);
  assert.equal(batch.outputs[0].captureIdentity.issuanceSha256, sha(settings));
  assert.equal(batch.outputs[1].decodedCandidate, null);
  assert.equal(batch.outputs[1].rawAssistant.finishReason, "length");
  assert.equal(batch.outputs[1].accounting.receiptVerified, true);
  assert.equal(batch.outputs[2].decodedCandidate, null);
  assert.equal(batch.outputs[2].rawAssistant.finishReason, "length");
  assert.equal(batch.outputs[2].rawAssistant.extractionRead, "incomplete-finish");
  assert.equal(batch.outputs[2].rawAssistant.firstChoiceReplay, "output-limit");
  assert.equal(batch.binding.qualificationJournal.verified, true);
  assert.ok(Object.isFrozen(batch.outputs[0].decodedCandidate));
  assert.equal(captures.isVerifiedCaptureBatch(batch), false, "a historical grader must not accept the V4 brand");
  await assert.rejects(read(settings + " "), /capture-integrity/u);
  const reserialized = JSON.stringify(JSON.parse(settings), null, 2);
  await t.test("the initial journal event identifies the issued bytes even when another serialization has the same fields", async () => {
    await assert.rejects(read(reserialized, { ...expected, qualification: { ...expected.qualification, issuanceSha256: sha(reserialized) } }), /issuance/u);
  });
  await assert.rejects(read(settings, { ...expected, mode: "authorized-live" }), /capture-integrity/u);
  await assert.rejects(read(settings, { ...expected, candidateCommit: "f".repeat(40) }), /capture-integrity/u);
  await assert.rejects(read(settings, { ...expected, qualification: { ...expected.qualification, runId: "other-run" } }), /capture-integrity/u);
  const v3 = settings.replaceAll(config.providerPolicyId, manifest.policy.historicalV3PolicyId);
  await assert.rejects(read(v3, { ...expected, qualification: { ...expected.qualification, issuanceSha256: sha(v3) } }), /capture-integrity/u);

  const capturePath = path.join(fixture.captureDirectory, "resume-01.json");
  const original = await readFile(capturePath, "utf8");
  for (const change of [capture => { capture.requestBodySha256 = manifest.records[0].v3RequestBodySha256; },
    capture => { capture.outcome.audit.pairedReceipt.generationCostUsd = "0.00000700000000000001"; },
    capture => { capture.outcome.audit.actualEndpointId = "other-endpoint"; },
    capture => { capture.outcome.receiptId = "different-receipt"; },
    capture => { capture.outcome.candidate.items = [{ id: "handwritten" }]; }]) {
    const envelope = JSON.parse(original);
    change(envelope.capture);
    // Recompute the writer's public checksum. A checksum alone cannot authenticate the payload.
    envelope.captureSha256 = sha(JSON.stringify(envelope.capture));
    await writeFile(capturePath, JSON.stringify(envelope) + "\n");
    await assert.rejects(read(), /capture-integrity/u);
  }
  await writeFile(capturePath, original);
  await t.test("the journal detects changed raw text producing the same canonical result", async () => {
    const envelope = JSON.parse(original);
    envelope.capture.chat.assistantContent += " ";
    envelope.captureSha256 = sha(JSON.stringify(envelope.capture));
    await writeFile(capturePath, JSON.stringify(envelope));
    try { await assert.rejects(read(), /capture digest/u); }
    finally { await writeFile(capturePath, original); }
  });
  await t.test("an acknowledged output must still exist on a stopped run", async () => {
    await rm(capturePath);
    try { await assert.rejects(read(), /capture digest/u); }
    finally { await writeFile(capturePath, original); }
  });
  const journal = path.join(directory, "qualification", runId, "ledger.jsonl");
  const originalLedger = await readFile(journal, "utf8");
  const resultFile = path.join(directory, "qualification", runId, "result.json");
  const afterGrant = text => text.replaceAll("2026-12-04T09:03:00.000Z", "2026-12-04T12:03:00.000Z");
  const result = await readFile(resultFile, "utf8");
  const originals = new Map();
  for (const id of ["resume-01", "resume-02", "resume-03"]) {
    const file = path.join(fixture.captureDirectory, id + ".json"), before = await readFile(file, "utf8");
    originals.set(file, before);
    const altered = JSON.parse(afterGrant(before));
    altered.captureSha256 = sha(JSON.stringify(altered.capture));
    await writeFile(file, JSON.stringify(altered));
  }
  await writeFile(journal, afterGrant(originalLedger));
  await writeFile(resultFile, afterGrant(result));
  await assert.rejects(read(), /window/u, "even matching captures and ledger cannot attest a send outside the issued window");
  for (const [file, before] of originals) await writeFile(file, before);
  await writeFile(resultFile, result);
  await writeFile(journal, originalLedger.split("\n").filter(row => !row.includes('"type":"receipt"')).join("\n"));
  await assert.rejects(read(), /capture-integrity/u);
});

test("a six-document grant refused before handoff retains the release and zero captured documents", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "arc-v4-release-"));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.match(path.basename(directory), /^arc-v4-release-/u);
    await rm(directory, { recursive: true, force: true });
  });
  const frozen = manifest.configurations.supplement, rows = manifest.records.filter(row => row.group === "supplement");
  const raw = JSON.stringify({ config: frozen.config, qualification: { ...frozen.qualification, qualified: true }, authorization: {
    id: expected.supplement.authorizationId, runId: expected.supplement.runId, issuedBy: "fixture-issuer", candidateCommit: expected.candidateCommit,
    ...window, ledgerSha256: registerSupplementLedger(directory), credentialSha256: sha(supplementFixtureToken),
    purpose: "collect-six-synthetic-supplements", documents: rows.map(({ documentId, documentVersionId, textVersionId }) => ({ documentId, documentVersionId, textVersionId })),
    corpusSha256: manifest.sources.corpora[1].sha256, configurationSha256: frozen.operatorConfigurationSha256IfQualified, outputSchemaVersion: "2026.11.1",
    maxRequests: 6, totalBudgetMicroUsd: 450_000, perRequestMicroUsd: 75_000, maxMetadataReadsPerDocument: 3 } });
  const pair = { ...expected, supplement: { ...expected.supplement, issuanceSha256: sha(raw) } };
  const env = { ARC_SUPPLEMENT_COLLECTION_ENABLED: "true", ARC_SUPPLEMENT_ISSUANCE_SHA256: sha(raw), ARC_SUPPLEMENT_PROVIDER_API_KEY: supplementFixtureToken };
  let sends = 0;
  const result = await collectSupplementRun(raw, env, { directory, mode: "offline-test", purpose: "verbatim-quality",
    primaryReceiptIds: Array.from({ length: 24 }, (_, i) => "v4-local-primary-" + i), now: () => new Date("2026-12-04T09:05:00.000Z"),
    matchesCandidate: candidate => candidate === expected.candidateCommit, beforeSend: async () => { throw new Error("fixture refused"); },
    fetch: async () => { sends++; throw new Error("unexpected transport"); } });
  assert.equal(sends, 0); assert.equal(result.requestsSent, 0);
  const batch = await captures.readV4SupplementCaptures(directory, raw, pair);
  assert.equal(batch.complete, false); assert.equal(batch.outputs.length, 0);
  assert.equal(batch.binding.unsentAttempts[0].state, "released");
  assert.deepEqual(batch.missingDocumentIds, rows.map(row => row.documentId));
  await assert.rejects(captures.readV4SupplementCaptures(directory, raw, { ...pair, mode: "authorized-live" }), /capture-integrity/u);
});

test("the V4 aggregate refuses plain batches and a control supplied alongside authenticated runs", async () => {
  assert.equal(typeof adapter.evaluateV4CapturedQuality, "function");
  const qualification = { collection: "qualification-24", mode: "authorized-live", complete: true, outputs: [] };
  const supplement = { collection: "supplement-6", mode: "authorized-live", complete: true, outputs: [] };
  await assert.rejects(adapter.evaluateV4CapturedQuality({ qualification, supplement }, {}, expected), /capture-integrity/u);
  await assert.rejects(adapter.evaluateV4CapturedQuality({ qualification, supplement, controls: [] }, {}, expected), /controls|capture-integrity/u);
});
