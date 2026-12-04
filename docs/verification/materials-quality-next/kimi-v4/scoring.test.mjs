import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import * as adapter from "../current-adapter.ts";

const corpus = JSON.parse(await readFile(new URL("../../../../tests/fixtures/documents/quality-corpus.json", import.meta.url), "utf8"));
const doc = corpus.documents.find(row => row.id === "resume-01");
const segment = doc.segments[1];
const body = { format: "source-spans-v3", items: [{ kind: "experience", source: { segmentId: segment.id, quote: segment.text },
  requirementLevel: null, skillTerms: ["清洗空值记录"], selfLevelHint: null }, { kind: "experience",
  source: { segmentId: "qualification-gap-1", quote: doc.text.slice(0, doc.segments[0].start).trim() },
  requirementLevel: null, skillTerms: [], selfLevelHint: null }], reviewPoints: [] };
const reply = (documentId, finish, content) => ({ documentId, envelope: { choices: [{ finish_reason: finish,
  message: { role: "assistant", content: JSON.stringify(content) } }] } });

test("V4 scores an authored wire response via the confirmation snapshot and preserves a truncated response", async () => {
  assert.equal(typeof adapter.evaluateV4QualityControls, "function");
  const { loadV4ReviewedReferences } = await import("./references.mjs");
  const refs = await loadV4ReviewedReferences();
  const result = await adapter.evaluateV4QualityControls([reply(doc.id, "stop", body), reply("supplement-01", "length", body)], refs);
  const [parsed, truncated] = result.componentObservations;
  assert.equal(result.schemaVersion, "materials-v4-offline-quality-control-v1");
  assert.equal(result.provenance.kind, "constructed-control");
  assert.equal(result.actualModelQualityEvaluated, false);
  assert.equal(result.gateApproved, false);
  assert.equal(result.denominators.documents, 30);
  assert.equal(result.captureAccounting.receiptVerifiedDocuments, 0);
  assert.equal(result.source.status, "failed");
  assert.equal(result.nativeBehaviorReuse.nativeCasesPassed, 14);
  assert.equal(parsed.rawAssistant.extractionRead, "parsed");
  assert.equal(parsed.sourceValidation.status, "valid");
  const extra = parsed.sourceInput.candidates.find(fact => fact.source.segmentId === "qualification-gap-1");
  assert.ok(extra && result.source.errors.some(error => error.documentId === doc.id && error.candidateId === extra.id && error.code === "unmatched-fact"));
  assert.deepEqual(parsed.sourceInput.candidates[0].skillLabels, ["清洗空值记录"]);
  assert.equal(parsed.confirmationItemsForCourse[0].skillLabelProjection, "verbatim-skill-mentions-v4");
  assert.ok(parsed.views.baseline.observations.some(observation => observation.literal === "清洗空值记录"));
  assert.equal(truncated.rawAssistant.extractionRead, "output-limit");
  assert.equal(truncated.decodedCandidateState, "null");
  assert.deepEqual(truncated.confirmationItemsForCourse, []);
  assert.equal(result.captureAccounting.missingDocumentIds.length, 28);
  await assert.rejects(adapter.evaluateV4QualityControls([], structuredClone(refs)), /unverified/u);
  await assert.rejects(adapter.evaluateV4QualityControls([reply("not-in-corpus", "stop", body)], refs), /document/u);
  await assert.rejects(adapter.evaluateV4QualityControls([reply(doc.id, "stop", body), reply(doc.id, "stop", body)], refs), /duplicate/u);
});
