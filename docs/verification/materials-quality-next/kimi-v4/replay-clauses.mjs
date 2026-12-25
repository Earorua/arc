// Local, synthetic, offline controls only. Do not read a credential, issue a grant,
// resubmit a document, or treat re-decoded responses as live captures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { readV4File, loadV4CaptureContext, checkedRunExpectation } from "./capture-integrity.ts";
import { loadV4ReviewedReferences } from "./references.mjs";
import { evaluateV4QualityControls } from "../current-adapter.ts";

const packet = "kimi-v4-clauses-modal-quality-20261225-r1";
const reportHash = "69bbf9b0823109a0bce5d61419707f6d2b30260be092d2724ca7aeb82200aab8";
const reportPath = path.join(homedir(), ".arc-materials/gate-1b/materials-b2/quality-approvals/current",
  packet, "current-quality-result.json");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function sealedReplies() {
  const bytes = await readV4File(reportPath, 2 * 1024 * 1024);
  assert.equal(hash(bytes), reportHash, "Original audited report differs");
  const original = JSON.parse(bytes);
  const pair = checkedRunExpectation(original.runExpectation);
  assert.equal(pair.mode, "authorized-live");
  assert.equal(pair.candidateCommit, "9a9c45a20ea6b71360e2abdf719c962ee2388f9a");
  assert.equal(pair.promptRevision, "clause-coverage-v1");
  assert.equal(original.status, "failed");
  assert.ok(original.actualModelQualityEvaluated && !original.gateApproved);
  assert.equal(original.captureAccounting.receiptVerifiedDocuments, 30);
  assert.equal(original.componentObservations.length, 30);
  const context = await loadV4CaptureContext(pair.promptRevision);
  const replies = original.componentObservations.map((row, index) => {
    const request = context.manifest.records[index];
    const group = index < 24 ? pair.qualification : pair.supplement;
    const chat = row.rawAssistant;
    assert.ok(row.accounting.receiptVerified && row.accounting.state === "settled");
    assert.ok(row.captureIdentity.runId === group.runId && row.captureIdentity.issuanceSha256 === group.issuanceSha256);
    assert.equal(row.captureIdentity.requestBodySha256, request.requestBodySha256);
    for (const key of ["documentId", "documentVersionId", "textVersionId"]) assert.equal(row[key], request[key]);
    assert.ok(chat.status === "captured" && chat.httpStatus === 200 && chat.finishReason === "stop"
      && chat.finishEvidence === "captured" && typeof chat.assistantContent === "string");
    return { documentId: row.documentId, envelope: {
      finish_reason: chat.topLevelFinishReason, native_finish_reason: chat.topLevelNativeFinishReason,
      choices: [{ finish_reason: chat.finishReason, native_finish_reason: chat.nativeFinishReason,
        message: { role: "assistant", content: chat.assistantContent } }],
    } };
  });
  return { original, replies, revision: pair.promptRevision };
}

function summarize(report) {
  const docs = report.source.documents;
  const count = rows => [rows.filter(row => row.status === "passed").length, rows.length];
  const ratio = key => ["numerator", "denominator"].map(n => docs.reduce((sum, row) => sum + row.metrics[key][n], 0));
  return {
    parsed: report.componentObservations.filter(row => row.rawAssistant.extractionRead === "parsed").length,
    source: count(docs), critical: ratio("criticalRecall"), additional: ratio("additionalRecall"),
    references: ratio("sourceValidity"), classification: Object.fromEntries(Object.entries(report.source.classification)
      .map(([name, { numerator, denominator }]) => [name, [numerator, denominator]])),
    course: count(report.course.observations), adapterIssues: report.adapterIssues.length,
    sourceStatus: report.source.status, courseStatus: report.course.status,
  };
}

export async function replayClauses() {
  const [{ original, replies, revision }, refs] = await Promise.all([sealedReplies(), loadV4ReviewedReferences()]);
  const report = await evaluateV4QualityControls(replies, refs, revision);
  assert.ok(!report.actualModelQualityEvaluated && !report.qualificationApproved && !report.gateApproved && !report.releaseApproved);
  assert.equal(report.captureAccounting.receiptVerifiedDocuments, 0);
  assert.equal(report.captureAccounting.missingDocumentIds.length, 0);
  assert.equal(report.course.view, original.course.view);
  assert.deepEqual(original.referenceDigests.candidateProduct, refs.digests.clauseProduct);
  assert.deepEqual(report.denominators, original.denominators);
  assert.deepEqual(report.referenceDigests.assets, original.referenceDigests.assets);
  assert.equal(report.course.omittedErrors, 0);
  assert.equal(report.source.omittedErrors, 0);
  const provenance = { facts: 0, reviewPoints: 0, labelsWithinNominations: 0, retainedFacts: 0,
    changedKinds: 0, changedHints: 0, changedPriorities: 0 };
  for (const [index, row] of report.componentObservations.entries()) {
    const reply = replies[index];
    assert.equal(reply.documentId, row.documentId);
    const wire = JSON.parse(reply.envelope.choices[0].message.content);
    const old = original.componentObservations[index].sourceInput?.candidates ?? [];
    const current = row.sourceInput?.candidates ?? [];
    provenance.facts += current.length;
    provenance.reviewPoints += row.sourceInput?.reviewPoints.length ?? 0;
    for (const fact of current) {
      const matches = other => other.source.segmentId === fact.source.segmentId && other.source.quote === fact.source.quote;
      const nominations = wire.items.filter(matches);
      assert.ok(nominations.length && fact.text === fact.source.quote, "Missing original statement in " + row.documentId);
      for (const label of fact.skillLabels) {
        assert.ok(fact.text.includes(label) && nominations.some(item => item.skillTerms.some(term => term.includes(label))),
          "Unnominated label in " + row.documentId);
        provenance.labelsWithinNominations++;
      }
    }
    for (const fact of old) {
      const retained = current.find(next => next.source.segmentId === fact.source.segmentId && next.source.quote === fact.source.quote);
      assert.ok(retained, "Lost original fact in " + row.documentId);
      provenance.retainedFacts++;
      if (retained.kind !== fact.kind) provenance.changedKinds++;
      if (retained.requirementLevel !== fact.requirementLevel) provenance.changedPriorities++;
      if (retained.selfLevelHint !== fact.selfLevelHint) provenance.changedHints++;
    }
  }
  const documents = report.source.documents.map(doc => {
    const { documentId } = doc;
    const before = original.source.documents.find(d => d.documentId === documentId);
    const outcomes = result => result.course.observations.filter(o => o.documentId === documentId);
    const passed = rows => rows.filter(row => row.status === "passed").length;
    const course = outcomes(report);
    return { documentId, originalStatus: before.status, replayStatus: doc.status,
      originalFieldsPassed: before.fields.filter(f => f.passed).length, fieldsPassed: doc.fields.filter(f => f.passed).length,
      fields: doc.fields.length, originalCourse: [passed(outcomes(original)), outcomes(original).length],
      replayCourse: [passed(course), course.length],
      sourceIssues: [...doc.errors, ...doc.fields.flatMap(field => field.errors)].map(error => error.code),
      courseIssues: report.course.errors.filter(e => e.documentId === documentId).map(error => error.code) };
  });
  return { mode: "offline-replay-of-sealed-clause-responses", packet, reportHash, revision,
    product: refs.digests.candidateProduct, original: summarize(original), replay: summarize(report), provenance, documents,
    courseView: report.course.view, modelCalls: 0, spendMicroUsd: 0, actualModelQualityEvaluated: false,
    qualificationApproved: false, gateApproved: false, releaseApproved: false };
}

if (import.meta.main) {
  globalThis.fetch = async () => { throw new Error("No network during replay"); };
  console.log(JSON.stringify(await replayClauses(), null, 2));
}
