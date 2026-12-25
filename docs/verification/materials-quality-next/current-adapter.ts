import { createHash } from "node:crypto";
import { documentExtractionSchema, type DocumentCandidate, type DocumentCandidateReviewPoint, type MaterialReferenceContext } from "../../../app/contracts/documents";
import { flagshipBlueprint } from "../../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../../app/data/flagship-unit-registry";
import { validateDocumentExtraction } from "../../../app/server/documents/extraction-validator";
import { KIMI_SOURCE_MENTIONS_POLICY_ID } from "../../../app/server/documents/policy";
import { mapMaterialItemTerms } from "../../../app/lib/materials/skill-mapper";
import { createCourseTaskCoverageEvaluator } from "../../../app/lib/materials/course-task-coverage";
import { validateCandidateInput } from "../materials-quality-v2/candidate-input.mjs";
import { evaluateSource } from "../materials-quality-v2/candidate-source.mjs";
import { evaluateCourse } from "../materials-quality-v2/candidate-course.mjs";
import { fixedDenominators } from "../materials-quality-v2/candidate-common.mjs";
import { assertCurrentReviewedReferences, isCurrentReviewedReferences, loadCurrentReviewedReferences } from "./current-references.mjs";
import { isVerifiedCaptureBatch, type CaptureBatch, type CapturedDocument, type V4RunExpectation } from "./current-captures";

type References = Awaited<ReturnType<typeof loadCurrentReviewedReferences>>;
type V4References = Awaited<ReturnType<typeof import("./kimi-v4/references.mjs").loadV4ReviewedReferences>>;
type QualityPolicy = typeof KIMI_SOURCE_MENTIONS_POLICY_ID | typeof import("../../../app/server/documents/policy").KIMI_VERBATIM_TERMS_POLICY_ID;
type Projection = ReturnType<typeof validateDocumentExtraction>;
type WireSource = Pick<MaterialReferenceContext, "text" | "segments">;
type V4Review = { sources: ReadonlyMap<string, WireSource>; courseItems: (review: Projection) => Projection["items"] };
type QualityInput = { qualification?: CaptureBatch; supplement?: CaptureBatch; controls?: CapturedDocument[]; courseView?: "baseline" | "simulated-explicit-choice" };
type Issue = { code: string; documentId: string; candidateId?: string; literal?: string; path?: string };
type SourceInput = { documentId: string; documentVersionId: string; textVersionId: string; candidates: DocumentCandidate[]; reviewPoints: DocumentCandidateReviewPoint[] };
type Observation = { documentId: string; candidateId: string; literal: string | null;
  topic: { status: "mapped" | "ambiguous" | "uncovered" | "non-learning"; skillIds: string[]; basis: "literal" | "contextual" | "none" | "not-applicable" };
  taskCoverage: { status: "full" | "partial" | "none" | "not-applicable" } };
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const provenance = { kind: "product-observation", description: "Actual current component outputs from preserved decoded captures; no plan execution." };
const packet = (documents: SourceInput[], courseObservations?: Observation[]) => ({ schemaVersion: "materials-quality-candidate-v2.1", provenance, documents,
  ...(courseObservations ? { courseObservations } : {}) });

/** Low-level observation API also accepts openly authored software controls; it confers no capture/accounting trust. */
export function observeCapturedDocument(capture: CapturedDocument, references: References) {
  if (!isCurrentReviewedReferences(references)) throw new Error("current-reference-unverified");
  return observe(capture, references, KIMI_SOURCE_MENTIONS_POLICY_ID);
}

function observe(capture: CapturedDocument, references: References | V4References, policy: QualityPolicy, v4?: V4Review) {
  const issues: Issue[] = [], removedTerms: { candidateId: string; literal: string }[] = [];
  const issue = (code: string, extra: Partial<Issue> = {}) => issues.push({ code, documentId: capture.documentId, ...extra });
  const raw = references.corpora.find((doc: { id: string }) => doc.id === capture.documentId);
  const wireSource = v4 ? v4.sources.get(capture.documentId) : raw;
  const identity = { documentId: capture.documentId, documentVersionId: capture.documentVersionId, textVersionId: capture.textVersionId };
  const decodedCandidate = capture.decodedCandidate;
  let sourceInput: SourceInput | null = null, projection: ReturnType<typeof validateDocumentExtraction> | null = null;
  if (!raw || !wireSource || capture.documentVersionId !== raw.documentVersionId || capture.textVersionId !== raw.textVersionId
    || (capture.sourceTextSha256 !== null && capture.sourceTextSha256 !== hash(raw.text))) issue("capture-document-identity");
  if (capture.providerPolicyId !== policy) issue("capture-projection-policy");
  const extraction = documentExtractionSchema.safeParse(decodedCandidate);
  if (!extraction.success) issue(decodedCandidate === undefined ? "decoded-candidate-missing" : decodedCandidate === null ? "decoded-candidate-null" : "decoded-candidate-invalid");
  else {
    // The independent protocol requires actual reviewPoints. No default is supplied from production or gold.
    const actual = decodedCandidate as { items: DocumentCandidate[]; reviewPoints?: DocumentCandidateReviewPoint[] };
    const candidateInput = { ...identity, candidates: actual.items, reviewPoints: actual.reviewPoints };
    const errors = validateCandidateInput(packet([candidateInput as SourceInput]));
    if (errors.length) for (const error of errors) issue("candidate-input-unrepresentable", { path: error.path });
    else if (!issues.length) sourceInput = candidateInput as SourceInput;
  }
  if (wireSource && !issues.some(value => ["capture-document-identity", "capture-projection-policy"].includes(value.code))) {
    try {
      projection = validateDocumentExtraction(decodedCandidate, "current-quality-component-observer", {
        ownerId: "current-quality-component-observer", ...identity, lifecycle: "active", text: wireSource.text, segments: wireSource.segments,
      }, policy);
    } catch { issue("production-extraction-invalid"); }
  }
  if (sourceInput && projection) for (const candidate of sourceInput.candidates) {
    const item = projection.items.find(item => item.id === candidate.id);
    if (!item) { issue("projected-item-missing", { candidateId: candidate.id }); continue; }
    for (const literal of candidate.skillLabels) if (!item.skillLabels?.includes(literal)) {
      removedTerms.push({ candidateId: candidate.id, literal }); issue("projected-term-removed", { candidateId: candidate.id, literal });
    }
  }
  const taskCoverage = createCourseTaskCoverageEvaluator(flagshipBlueprint, flagshipUnitRegistry);
  const courseItems = projection && v4 ? v4.courseItems(projection) : projection?.items ?? [];
  // This is exactly the product eligibility rule, using actual source role and projected kind only.
  const eligible = raw ? courseItems.filter(item => raw.kind !== "jd" && (item.kind === "constraint" || item.kind === "requirement")).map(item => item.id) : [];
  const view = (learningIntentItemIds: string[], name: "no-choice-baseline" | "simulated-explicit-choice") => {
    const mappings = mapMaterialItemTerms(courseItems, flagshipBlueprint, flagshipUnitRegistry, { learningIntentItemIds })
      .map(detail => ({ ...detail, taskCoverage: taskCoverage(detail, courseItems.find(item => item.id === detail.itemId)!) }));
    const observations: Observation[] = [];
    for (const mapping of mappings) {
      if (mapping.status === "omitted" || mapping.basis === "manual") {
        issue("course-observation-unrepresentable", { candidateId: mapping.itemId, literal: mapping.term }); continue;
      }
      observations.push({ documentId: capture.documentId, candidateId: mapping.itemId, literal: mapping.term,
        topic: { status: mapping.status, skillIds: mapping.skillIds, basis: mapping.basis ?? (mapping.status === "non-learning" ? "not-applicable" : "none") },
        taskCoverage: { status: mapping.taskCoverage.status } });
    }
    // The independent wire protocol explicitly specifies a null literal for an actual no-label fact.
    // A dropped nonempty label list never takes this path and remains a missing observation.
    if (projection && sourceInput) for (const candidate of sourceInput.candidates) {
      const item = courseItems.find(item => item.id === candidate.id);
      if (candidate.skillLabels.length === 0 && item?.skillLabels?.length === 0)
        observations.push({ documentId: capture.documentId, candidateId: candidate.id, literal: null,
          topic: { status: "non-learning", skillIds: [], basis: "not-applicable" }, taskCoverage: { status: "not-applicable" } });
    }
    return { kind: name, learningIntentItemIds, unadoptedLearningIntentItemIds: eligible.filter(id => !learningIntentItemIds.includes(id)),
      userConfirmationPerformed: false, planWritesPerformed: false, sourceFactsChanged: false, selfAssessmentsAdopted: false, mappings, observations };
  };
  const baseline = view([], "no-choice-baseline"), simulatedExplicitChoice = view([...eligible], "simulated-explicit-choice");
  return { ...identity, rawAssistant: capture.rawAssistant, decodedCandidate,
    decodedCandidateState: decodedCandidate === undefined ? "missing" : decodedCandidate === null ? "null" : "present", sourceInput,
    sourceValidation: { status: projection ? "valid" : "invalid", policyId: policy }, projection, removedTerms,
    ...(v4 ? { confirmationItemsForCourse: courseItems } : {}),
    views: { baseline, simulatedExplicitChoice }, accounting: capture.accounting, captureIdentity: capture.captureIdentity,
    originalCapture: capture.originalCapture, originalSupplementOutput: capture.originalSupplementOutput, issues };
}

/** Aggregate only authenticated local capture readers, or an explicitly separate software-control input. */
export async function evaluateCurrentQuality(input: QualityInput, references: References) {
  await assertCurrentReviewedReferences(references);
  return evaluate(input, references, KIMI_SOURCE_MENTIONS_POLICY_ID);
}

async function v4ReviewContext(references: V4References, revision?: V4RunExpectation["promptRevision"]) {
  for (const file of ["./kimi-v4/references.mjs", "./kimi-v4/capture-integrity.ts", "./kimi-v4/request-source.mjs"]) {
    const expected = new URL(file, import.meta.url).href;
    if (import.meta.resolve(expected) !== expected) throw new Error("v4-runtime-resolution-mismatch");
  }
  const { assertV4ReviewedReferences } = await import("./kimi-v4/references.mjs");
  await assertV4ReviewedReferences(references);
  const [{ loadV4CaptureContext }, { KIMI_VERBATIM_TERMS_POLICY_ID: policy }, contracts, labels] = await Promise.all([
    import("./kimi-v4/capture-integrity.ts"), import("../../../app/server/documents/policy"),
    import("../../../app/contracts/documents"), import("../../../app/lib/materials/skill-labels"),
  ]);
  const { sources, decode } = await loadV4CaptureContext(revision);
  const review: V4Review = { sources, courseItems(projection) {
    if (projection.reviewProjection !== contracts.VERBATIM_MATERIAL_REVIEW_PROJECTION) throw new Error("current-quality: unexpected V4 review projection");
    return contracts.confirmedMaterialItemsSchema.parse(labels.confirmationItemsForReview(projection));
  } };
  return { policy, review, decode } as const;
}

/** Only constructed replies enter this offline path. It issues no receipts or authorizations. */
export async function evaluateV4QualityControls(replies: { documentId: string; envelope: Record<string, unknown> }[], references: V4References,
  revision?: V4RunExpectation["promptRevision"]) {
  if (!Array.isArray(replies) || replies.length > 30) throw new Error("current-quality: invalid document count");
  const { policy, review, decode } = await v4ReviewContext(references, revision);
  const controls = replies.map(({ documentId, envelope }): CapturedDocument => {
    const raw = references.corpora.find((doc: { id: string }) => doc.id === documentId);
    if (!raw) throw new Error("current-quality: unknown document");
    const { candidate, extractionRead } = decode(documentId, envelope);
    return { documentId, documentVersionId: raw.documentVersionId, textVersionId: raw.textVersionId, sourceTextSha256: hash(raw.text),
      providerPolicyId: policy, decodedCandidate: candidate, rawAssistant: { envelope, extractionRead },
      provenance: { kind: "constructed-control", actualModelOutput: false }, accounting: { state: "not-sent", receiptVerified: false }, captureIdentity: {} };
  });
  return evaluate({ controls }, references, policy, review);
}

/** Read-only grading of the actual saved outputs of both groups. The operator supplies the independently pinned run pair. */
export async function evaluateV4CapturedQuality(input: { qualification: CaptureBatch; supplement: CaptureBatch; courseView?: QualityInput["courseView"] },
  references: V4References, expected: V4RunExpectation) {
  const { qualification, supplement, courseView } = input;
  if ("controls" in input || Object.keys(input).some(key => !["qualification", "supplement", "courseView"].includes(key))
    || (courseView !== undefined && !["baseline", "simulated-explicit-choice"].includes(courseView)))
    throw new Error("capture-integrity: invalid V4 captured grading input");
  const { assertV4CapturePair } = await import("./current-captures");
  const pair = await assertV4CapturePair(qualification, supplement, expected);
  const { policy, review } = await v4ReviewContext(references, pair.promptRevision);
  return { ...evaluate({ qualification, supplement, courseView }, references, policy, review), runExpectation: pair };
}

function evaluate(input: QualityInput, references: References | V4References, policy: QualityPolicy, v4?: V4Review) {
  if (input.controls && (input.qualification || input.supplement)) throw new Error("current-quality: controls and captured runs must remain separate");
  if (!v4 && input.qualification && (!isVerifiedCaptureBatch(input.qualification) || input.qualification.collection !== "qualification-24")) throw new Error("current-quality: unverified qualification capture");
  if (!v4 && input.supplement && (!isVerifiedCaptureBatch(input.supplement) || input.supplement.collection !== "supplement-6")) throw new Error("current-quality: unverified supplement capture");
  const batches = [input.qualification, input.supplement].filter((batch): batch is CaptureBatch => Boolean(batch));
  const captures = input.controls ?? batches.flatMap(batch => batch.outputs);
  if (captures.length > 30 || new Set(captures.map(capture => capture.documentId)).size !== captures.length) throw new Error("current-quality: duplicate or excess captured documents");
  const receiptIds = captures.flatMap(capture => capture.accounting.receiptId ? [capture.accounting.receiptId] : []);
  if (new Set(receiptIds).size !== receiptIds.length) throw new Error("current-quality: duplicate-receipt across captured documents");
  const observations = captures.map(capture => observe(capture, references, policy, v4));
  const documents = observations.flatMap(observation => observation.sourceInput ? [observation.sourceInput] : []);
  const selectedView = input.courseView ?? "simulated-explicit-choice";
  const courseObservations = observations.flatMap(observation => selectedView === "baseline" ? observation.views.baseline.observations : observation.views.simulatedExplicitChoice.observations);
  const validation = validateCandidateInput(packet(documents, courseObservations));
  if (validation.length) throw new Error("current-quality: unrepresentable adapter batch");
  // These are the unchanged independent pure scorers and thresholds. No old trust credential or planning after-state is constructed.
  const source = evaluateSource(documents, references);
  const hasRepresentableProjection = observations.some(observation => observation.sourceInput && observation.projection);
  const course = evaluateCourse(hasRepresentableProjection ? courseObservations : undefined, documents, source.bindings, references);
  const issues = observations.flatMap(observation => observation.issues);
  const captureComplete = Boolean(input.qualification?.complete && input.supplement?.complete && captures.length === 30);
  const missing = references.corpora.filter((doc: { id: string }) => !captures.some(capture => capture.documentId === doc.id)).map((doc: { id: string }) => doc.id);
  const live = batches.length === 2 && batches.every(batch => batch.mode === "authorized-live");
  const failed = issues.length > 0 || source.report.status === "failed" || course.status === "failed";
  const schemaVersion = v4 ? (input.controls ? "materials-v4-offline-quality-control-v1" : "materials-v4-captured-quality-report-v1") : "materials-current-quality-report-v1";
  return { schemaVersion, status: failed ? "failed" : captureComplete ? "passed" : "incomplete",
    provenance: { kind: input.controls ? "constructed-control" : "captured-output", modelReceiptsIndependentlyRequeried: false },
    qualificationApproved: false, gateApproved: false, releaseApproved: false, historyRewritten: false,
    actualModelQualityEvaluated: captureComplete && live, actualProductIntegrationVerified: false, referenceCorpusSynthetic: true,
    denominators: { ...fixedDenominators }, referenceDigests: references.digests,
    captureAccounting: { status: captureComplete ? "complete" : "incomplete", meaning: "all 30 outputs recorded with settled locally verified receipt accounting",
      startupWindowVerified: false, budgetAuthorizationVerified: false, originalQualificationJournalVerified: Boolean(v4 && input.qualification),
      capturedDocuments: captures.length, expectedDocuments: 30,
      missingDocumentIds: missing, receiptVerifiedDocuments: captures.filter(capture => capture.accounting.receiptVerified).length,
      collections: batches.map(batch => ({ collection: batch.collection, mode: batch.mode, complete: batch.complete, binding: batch.binding,
        missingDocumentIds: batch.missingDocumentIds, limitations: batch.limitations })) },
    source: source.report, course: { ...course, view: selectedView, observationScope: "current-component-potential-relations; simulated IDs are not actual user adoption" },
    componentObservations: observations, adapterIssues: issues, nativeBehaviorReuse: references.nativeBehaviorReuse,
    limitations: ["Startup, budget and approval evidence remains in the original run journal/operator packet; this report does not verify or grant a live authorization.",
      v4 ? "Native behavior reuses the 14-case and English UI evidence from the verified V4 source." : "Native behavior is separately reused from its original accepted run and reviewed source delta; it is not a current plan execution.",
      "A local quality measurement cannot authorize a paid call, production qualification, migration, deployment or release."] };
}
