// Reconstruct offline inputs from four sealed, paired, synthetic responses only.
// Never present them as a new run. No credential, database write or API access.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { readV4File, loadV4CaptureContext } from "./capture-integrity.ts";
import { loadV4ReviewedReferences } from "./references.mjs";
import { evaluateV4QualityControls } from "../current-adapter.ts";
import { evaluateSource } from "../../materials-quality-v2/candidate-source.mjs";

const root = path.join(homedir(), ".arc-materials/gate-1b/materials-b2");
const packet = "quality-approvals/current/kimi-v4-modal-quality-20261213-r1";
const run = "materials-b2-modal-v4-20261213-r1";
const journal = path.join(packet, "qualification", run);
const auditFile = "quality-preflight/20261213/audit-v4-r1-stop.json";
const auditHash = "01cfdad77a64e91d3f1d0523d2f2a11d72deb5d8772b967b9868ea836688d19d";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
async function pinned(file, sha256) {
  const bytes = await readV4File(path.join(root, file), 8 * 1024 * 1024);
  assert.equal(hash(bytes), sha256, "Sealed evidence changed");
  return bytes;
}

async function replay() {
  const audit = JSON.parse(await pinned(auditFile, auditHash));
  const [resultBytes, , context, refs] = await Promise.all([
    pinned(path.join(journal, "result.json"), audit.evidenceSha256.qualificationResult),
    pinned(path.join(journal, "ledger.jsonl"), audit.evidenceSha256.qualificationJournal),
    loadV4CaptureContext(), loadV4ReviewedReferences(),
  ]);
  const result = JSON.parse(resultBytes);
  assert.equal(result.runId, run);
  assert.equal(result.requestsSent, 5);
  assert.equal(audit.officialPairCount, 4);
  assert.equal(audit.usableForCompleteGate, false);
  assert.equal(result.documents[4].audit.status, "metadata-unavailable");
  const paired = result.documents.filter(doc => doc.audit?.status === "verified");
  assert.equal(paired.length, audit.officialPairCount);
  assert.equal(new Set(paired.map(doc => doc.receiptId)).size, paired.length);
  const rows = await Promise.all(paired.map(async (doc, index) => {
    const request = context.manifest.records[index];
    assert.equal(doc.documentId, request.documentId);
    const sealed = audit.documents.find(row => row.id === doc.documentId);
    const file = path.join(packet, "captures", run, request.documentId + ".json");
    const { capture } = JSON.parse(await pinned(file, sealed.captureSha256));
    assert.ok(capture.runId === run && capture.mode === "authorized-live" && capture.accounting.state === "settled");
    assert.ok(capture.outcome.receiptId && capture.outcome.receiptId === doc.receiptId);
    assert.deepEqual(capture.outcome.audit, doc.audit);
    for (const key of ["documentId", "documentVersionId", "textVersionId", "sourceTextSha256", "requestBodySha256"])
      assert.equal(capture[key], request[key]);
    const { documentId, documentVersionId, textVersionId, chat, outcome } = capture;
    assert.ok(chat.status === "captured" && chat.httpStatus === 200 && chat.finishReason === "stop");
    const envelope = { finish_reason: chat.topLevelFinishReason, native_finish_reason: chat.topLevelNativeFinishReason,
      choices: [{ finish_reason: chat.finishReason, native_finish_reason: chat.nativeFinishReason,
        message: { role: "assistant", content: chat.assistantContent } }] };
    return { documentId, envelope, originalRead: doc.audit.extractionRead, original: outcome.candidate && {
      documentId, documentVersionId, textVersionId, candidates: outcome.candidate.items, reviewPoints: outcome.candidate.reviewPoints,
    } };
  }));

  // Keep the sealed decode as the comparison. The new decoder sees the same
  // assistant bytes via reconstructed envelopes, never stored drafts or gold.
  const original = evaluateSource(rows.flatMap(row => row.original ? [row.original] : []), refs).report;
  const report = await evaluateV4QualityControls(rows.map(({ documentId, envelope }) => ({ documentId, envelope })), refs);
  assert.ok(!report.actualModelQualityEvaluated && !report.gateApproved && !report.releaseApproved);
  assert.equal(report.captureAccounting.receiptVerifiedDocuments, 0);
  assert.equal(report.captureAccounting.missingDocumentIds.length, 26);
  assert.equal(report.source.status, "failed"); // Four responses cannot complete the 30-document gate.
  const results = rows.map(({ documentId, originalRead, original: old }, i) => {
    const before = original.documents.find(doc => doc.documentId === documentId);
    const after = report.source.documents.find(doc => doc.documentId === documentId);
    const component = report.componentObservations[i];
    const courses = report.course.observations.filter(item => item.documentId === documentId);
    assert.equal(component.documentId, documentId);
    const passedFields = doc => doc.fields.filter(field => field.passed).length;
    return { documentId, originalRead, beforePassedFields: old ? passedFields(before) : null,
      replayRead: component.rawAssistant.extractionRead, projected: component.sourceValidation.status,
      afterPassedFields: passedFields(after), fields: after.fields.length, sourceStatus: after.status,
      sourceValidity: after.metrics.sourceValidity, reviewPoints: component.sourceInput?.reviewPoints.length ?? 0,
      passedCourseObservations: courses.filter(row => row.status === "passed").length, courseObservations: courses.length };
  });
  return { mode: "offline-replay-of-four-paired-synthetic-responses", auditHash, product: refs.digests.candidateProduct,
    results, courseView: report.course.view, adapterIssues: report.adapterIssues.length, courseErrors: report.course.errors.length,
    missingFromReplay: report.captureAccounting.missingDocumentIds.length,
    newRequests: 0, newSpendMicroUsd: 0, liveQualification: false, gatePassed: false, releaseApproved: false };
}

globalThis.fetch = async () => { throw new Error("No network during replay"); };
console.log(JSON.stringify(await replay(), null, 2));
