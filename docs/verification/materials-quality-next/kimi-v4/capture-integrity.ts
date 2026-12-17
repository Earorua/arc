import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import { materialDigestSchema, materialIdSchema, materialTimestampSchema, type MaterialReferenceContext } from "../../../../app/contracts/documents";
import { KIMI_VERBATIM_TERMS_POLICY_ID } from "../../../../app/server/documents/policy";
import type { DocumentExtractionRead, DocumentReceiptAudit } from "../../../../app/server/documents/provider-receipt";
import type { QualificationChatCapture } from "../../../../scripts/materials-qualification-capture";
import type { QualificationCheckpoint, QualificationResult } from "../../../../scripts/materials-qualification-runner";
import { CLAUSE_COVERAGE_REVISION, incompleteSourceSpanOutput, readSourceSpanExtraction, sourceSpanPolicy } from "../../../../worker/document-executor/source-span-extraction";
import { readVerbatimRequests, type VerbatimManifest as Manifest } from "../../../../scripts/materials-verbatim-bindings";
import type { CaptureBatch, CapturedDocument } from "../current-captures";

const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error("capture-integrity: " + message);
}
const grant = z.strictObject({ runId: materialIdSchema, authorizationId: materialIdSchema, issuanceSha256: materialDigestSchema });
const pair = z.strictObject({ mode: z.enum(["offline-test", "authorized-live"]), candidateCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  promptRevision: z.literal(CLAUSE_COVERAGE_REVISION).optional(), qualification: grant, supplement: grant });
export type V4RunExpectation = z.infer<typeof pair>;
export function checkedRunExpectation(input: V4RunExpectation) {
  const parsed = pair.safeParse(input);
  check(parsed.success, "invalid V4 run expectation");
  const { qualification, supplement } = parsed.data;
  check(qualification.runId !== supplement.runId && qualification.authorizationId !== supplement.authorizationId
    && qualification.issuanceSha256 !== supplement.issuanceSha256, "groups require separate V4 grants");
  return parsed.data;
}

type CorpusDocument = Pick<MaterialReferenceContext, "text" | "segments" | "documentVersionId" | "textVersionId"> & { id: string; kind: string };

/** These sources are exactly the segments that the verified request builder placed on the wire. */
export async function loadV4CaptureContext(revision?: V4RunExpectation["promptRevision"]) {
  const resolution = new URL("./request-source.mjs", import.meta.url).href;
  check(import.meta.resolve(resolution) === resolution, "V4 request source resolution differs");
  const { documentRequestSource } = await import("./request-source.mjs");
  const manifest = readVerbatimRequests(revision);
  const policy = sourceSpanPolicy(KIMI_VERBATIM_TERMS_POLICY_ID, revision);
  check(policy?.verbatimTerms && manifest.policy.policyId === KIMI_VERBATIM_TERMS_POLICY_ID
    && digest(policy.prompt) === manifest.policy.systemPromptSha256, "missing or mismatched V4 policy");
  const sources = new Map<string, Pick<MaterialReferenceContext, "text" | "segments">>();
  for (const corpus of manifest.sources.corpora) {
    const bytes = await readFile(new URL("../../../../" + corpus.path, import.meta.url));
    check(digest(bytes) === corpus.sha256, "V4 corpus bytes differ");
    const { documents }: { documents: CorpusDocument[] } = JSON.parse(bytes.toString("utf8"));
    const rows = manifest.records.filter(row => row.group === corpus.group);
    check(documents.length === rows.length, "V4 document count differs");
    for (const [index, raw] of documents.entries()) {
      const source = documentRequestSource(raw), row = rows[index]!;
      const boundaries = source.segments.map(({ id, start, end }: MaterialReferenceContext["segments"][number]) => ({ id, start, end }));
      check(raw.id === row.documentId && raw.documentVersionId === row.documentVersionId && raw.textVersionId === row.textVersionId
        && source.kind === row.kind && digest(source.text) === row.sourceTextSha256
        && digest(JSON.stringify(boundaries)) === row.segmentBoundariesSha256, "V4 request source differs");
      sources.set(raw.id, source);
    }
  }
  return { manifest, sources, decode(documentId: string, envelope: Record<string, unknown>, priorRead?: DocumentExtractionRead) {
    const source = sources.get(documentId);
    check(source, "unknown V4 document");
    return readSourceSpanExtraction(envelope, source, priorRead, policy);
  } };
}
type Context = Awaited<ReturnType<typeof loadV4CaptureContext>>;
const issuanceWindow = z.object({ approvedAt: materialTimestampSchema, expiresAt: materialTimestampSchema });
export type IssuanceWindow = z.infer<typeof issuanceWindow>;
function withinGrant(timestamp: string, window: IssuanceWindow) {
  const time = Date.parse(timestamp);
  return time >= Date.parse(window.approvedAt) && time < Date.parse(window.expiresAt);
}

export async function checkedIssuance(raw: string, expected: V4RunExpectation, group: "resume-jd" | "supplement", manifest: Manifest) {
  const scope = expected[group === "resume-jd" ? "qualification" : "supplement"];
  check(typeof raw === "string" && Buffer.byteLength(raw) <= 32768 && digest(raw) === scope.issuanceSha256, "issued bytes differ from packet");
  const issued = JSON.parse(raw), frozen = manifest.configurations[group];
  check(issued.qualification?.promptRevision === expected.promptRevision, "issued V4 prompt revision differs");
  check(equal(issued.config, frozen.config) && equal(issued.qualification, { ...frozen.qualification, qualified: true }), "issued V4 configuration differs");
  check(issued.authorization?.id === scope.authorizationId && issued.authorization.runId === scope.runId, "issued V4 run identity differs");
  const window = issuanceWindow.parse(issued.authorization);
  const duration = Date.parse(window.expiresAt) - Date.parse(window.approvedAt);
  check(duration > 0 && duration <= 2 * 60 * 60 * 1000, "issued V4 time window differs");
  if (group === "resume-jd") {
    // Reuse the grant parser at the original start, with a placeholder credential. Reopening an expired journal is read-only.
    const { readQualificationConfiguration } = await import("../../../../scripts/materials-qualification-runner");
    const checked = readQualificationConfiguration({ ARC_DOCUMENT_QUALIFICATION_ENABLED: "true", ARC_DOCUMENT_QUALIFICATION_SETTINGS: raw,
      ARC_DOCUMENT_PROVIDER_API_KEY: "read-only-configuration-check" }, new Date(issued.authorization.approvedAt), "verbatim-quality");
    check(checked.runId === scope.runId && checked.authorization.totalBudgetMicroUsd === frozen.fullGroupBudgetCeilingMicroUsd
      && checked.reservationMicroUsd === frozen.perRequestReservationMicroUsd, "issued qualification scope differs");
  } else {
    check(issued.authorization.candidateCommit === expected.candidateCommit
      && issued.authorization.configurationSha256 === frozen.operatorConfigurationSha256IfQualified
      && issued.authorization.totalBudgetMicroUsd === frozen.fullGroupBudgetCeilingMicroUsd
      && issued.authorization.maxMetadataReadsPerDocument === 3, "issued supplement scope differs");
  }
  return { ...frozen, window };
}

/** Paired audit fields use numeric wire lexemes. Compare their decimal values before rounding to ledger microdollars. */
function wireCost(literal: string) {
  const [significand, power = "0"] = literal.toLowerCase().split("e");
  const [whole, fraction = ""] = significand!.replace(/^-/, "").split(".");
  const coefficient = (whole + fraction).replace(/^0+/u, "");
  if (!coefficient) return { exact: "0", microUsd: 0 };
  check(!literal.startsWith("-"), "negative paired cost");
  const digits = coefficient.replace(/0+$/u, "");
  const exponent = BigInt(power) + BigInt(coefficient.length - digits.length - fraction.length);
  const point = exponent + BigInt(digits.length + 6);
  check(point <= BigInt(16), "paired cost exceeds ledger range");
  const index = Number(point);
  const microUsd = index < 0 ? 0 : Number(digits.slice(0, index).padEnd(index, "0")) + Number(digits.charAt(index) >= "5");
  return { exact: `${digits}e${exponent}`, microUsd };
}

export function verifyCapturedDocument(capture: CapturedDocument, chat: QualificationChatCapture | null,
  claim: { inputTokens: number | null; outputTokens: number | null; actualMicroUsd: number | null } | null,
  audit: DocumentReceiptAudit | null, context: Context, window: IssuanceWindow) {
  const row = context.manifest.records.find(row => row.documentId === capture.documentId);
  check(row && row.documentVersionId === capture.documentVersionId && row.textVersionId === capture.textVersionId
    && capture.sourceTextSha256 === row.sourceTextSha256 && capture.providerPolicyId === KIMI_VERBATIM_TERMS_POLICY_ID, "V4 capture identity differs");
  if (capture.captureIdentity.requestBodySha256 != null || capture.accounting.receiptVerified)
    check(capture.captureIdentity.requestBodySha256 === row.requestBodySha256, "actual V4 request body differs");
  check(capture.accounting.reservedMicroUsd === row.reservationMicroUsd, "V4 reservation differs");
  if (audit) check(withinGrant(audit.sentAt, window) && Date.parse(audit.sentAt) <= Date.parse(audit.returnedAt)
    && Date.parse(audit.returnedAt) <= Date.parse(audit.checkedAt), "receipt outside issued V4 window or chronology");
  if (!capture.accounting.receiptVerified) {
    check(capture.decodedCandidate == null, "unverified V4 receipt supplied a candidate");
    return;
  }
  const { config, qualification } = context.manifest.configurations[row.group as "resume-jd" | "supplement"];
  const route = qualification.receiptRoute, paired = audit?.pairedReceipt;
  check(audit?.status === "verified" && audit.costEvidenceVersion === "wire-decimal-v1" && !audit.conflictingCostsUsd && paired
    && audit.actualProvider === route.providerName && audit.actualModel === route.generationModel && audit.actualEndpointId === route.endpointId
    && paired.chatProvider === route.providerName && paired.chatModel === config.model && audit.metadataAttempts >= 1
    && audit.metadataLookups?.at(-1)?.outcome === "record" && audit.metadataLookups.at(-1)?.httpStatus === 200, "paired V4 receipt route differs");
  const chatCost = wireCost(paired.chatCostUsd), metadataCost = wireCost(paired.generationCostUsd);
  check(claim && claim.inputTokens !== null && claim.inputTokens === audit.metadataInputTokens && claim.inputTokens <= config.maxInputTokens
    && claim.outputTokens !== null && claim.outputTokens === audit.metadataOutputTokens && claim.outputTokens <= config.maxOutputTokens
    && chatCost.exact === metadataCost.exact && chatCost.microUsd === claim.actualMicroUsd && claim.actualMicroUsd === audit.metadataMicroUsd
    && claim.actualMicroUsd === capture.accounting.actualMicroUsd && claim.actualMicroUsd <= row.reservationMicroUsd
    && claim.actualMicroUsd <= Math.ceil((claim.inputTokens * qualification.inputMicroUsdPerMillionTokens
      + claim.outputTokens * qualification.outputMicroUsdPerMillionTokens) / 1_000_000), "paired V4 receipt usage or cost differs");
  // A missing output after a capture failure remains missing. It cannot complete a V4 group or provide a source input.
  if (capture.decodedCandidate === undefined) return;
  check(chat?.status === "captured" && chat.httpStatus === 200 && audit.extractionRead, "missing original V4 chat or decoder evidence");
  // Refusals, extra choices and generation-side finish flags can veto a decode. The original decoder's veto can only produce null.
  const top = { finish_reason: chat.topLevelFinishReason, native_finish_reason: chat.topLevelNativeFinishReason };
  const replay = context.decode(capture.documentId, { ...top,
    choices: [{ finish_reason: chat.finishReason, native_finish_reason: chat.nativeFinishReason, message: { content: chat.assistantContent } }] }, audit.extractionRead);
  // The capture stores choice zero. For multiple choices the product decoder ignores that choice's finish and vetoes the whole response.
  const firstChoiceLimit = audit.extractionRead === "incomplete-finish" && replay.extractionRead === "output-limit"
    && incompleteSourceSpanOutput(top) !== "output-limit" && capture.decodedCandidate === null;
  check((replay.extractionRead === audit.extractionRead || firstChoiceLimit) && equal(replay.candidate, capture.decodedCandidate),
    "stored V4 decode differs from captured response");
  if (firstChoiceLimit) capture.rawAssistant.firstChoiceReplay = replay.extractionRead;
}

export async function readV4File(file: string, maximum: number) {
  const info = await lstat(file);
  check(info.isFile() && info.nlink === 1 && info.size <= maximum && path.relative(path.resolve(file), await realpath(file)) === "", "invalid V4 capture file");
  const bytes = await readFile(file);
  check(bytes.length === info.size, "V4 capture file changed during read");
  return bytes;
}

export async function verifyQualificationJournal(directory: string, batch: CaptureBatch, expected: V4RunExpectation, context: Context, window: IssuanceWindow) {
  const { runId, authorizationId } = expected.qualification;
  check(path.basename(directory) === runId && path.basename(path.dirname(directory)) === "captures", "V4 qualification capture directory differs");
  const journal = path.join(path.dirname(path.dirname(directory)), "qualification", runId);
  const [ledgerBytes, resultBytes] = await Promise.all([readV4File(path.join(journal, "ledger.jsonl"), 2 * 1024 * 1024),
    readV4File(path.join(journal, "result.json"), 8 * 1024 * 1024)]);
  const ledger = ledgerBytes.toString("utf8");
  check(ledger.endsWith("\n"), "qualification journal is truncated");
  const events: QualificationCheckpoint[] = ledger.trimEnd().split("\n").map(line => JSON.parse(line));
  const result: QualificationResult = JSON.parse(resultBytes.toString("utf8"));
  const rows = context.manifest.records.filter(row => row.group === "resume-jd"), { config, qualification } = context.manifest.configurations["resume-jd"];
  check(withinGrant(result.startedAt, window) && result.authorizationExpiresAt === window.expiresAt
    && Date.parse(result.completedAt) >= Date.parse(result.startedAt), "qualification journal window differs");
  check(result.runId === runId && result.authorizationId === authorizationId && result.mode === expected.mode && result.maxRequests === rows.length
    && result.providerPolicyId === config.providerPolicyId && result.endpoint === config.endpoint && result.model === config.model
    && result.provider === config.provider && equal(result.receiptRoute, qualification.receiptRoute) && equal(result.routingPolicy, config.routingPolicy)
    && result.corpusSha256 === context.manifest.sources.corpora[0]!.sha256 && events.every(e => e.runId === runId)
    && result.totalBudgetMicroUsd === config.userDailyMicroUsd && result.inputMicroUsdPerMillionTokens === qualification.inputMicroUsdPerMillionTokens
    && result.outputMicroUsdPerMillionTokens === qualification.outputMicroUsdPerMillionTokens && result.priceVersion === config.priceVersion
    && result.documents.length === rows.length && events.length <= 2 + 3 * rows.length, "qualification journal scope differs");
  let index = 0;
  const next = (type: QualificationCheckpoint["type"], row?: typeof rows[number]) => {
    const event = events[index++];
    check(event?.type === type && (!row || event.documentId === row.documentId && event.textVersionId === row.textVersionId), "qualification journal event differs");
    return event;
  };
  let sent = 0, held = 0, settled = 0;
  check(next("run-start").issuanceSha256 === expected.qualification.issuanceSha256, "qualification journal issuance differs from packet");
  for (const [i, entry] of result.documents.entries()) {
    const row = rows[i]!, output = batch.outputs.find(output => output.documentId === row.documentId), capture = output?.originalCapture;
    check(entry.documentId === row.documentId, "qualification result document order differs");
    if (entry.accounting === "not-reserved") { check(!capture, "unreserved qualification capture"); continue; }
    const reservation = next("reservation", row);
    check(reservation.state === "reserved" && reservation.reservedMicroUsd === row.reservationMicroUsd && entry.reservedMicroUsd === row.reservationMicroUsd,
      "qualification journal reservation differs");
    const claim = events[index]?.type === "receipt" ? next("receipt", row) : null;
    const settlement = next("settlement", row);
    check(settlement.captureSha256 === output?.captureIdentity.captureSha256
      && (entry.audit?.status !== "verified" || entry.reason === "capture-failed" || Boolean(settlement.captureSha256)), "qualification journal capture digest differs");
    check(settlement.state === entry.accounting && settlement.reservedMicroUsd === entry.reservedMicroUsd && settlement.actualMicroUsd === entry.actualMicroUsd
      && settlement.receiptId === entry.receiptId && settlement.inputTokens === entry.inputTokens && settlement.outputTokens === entry.outputTokens
      && settlement.sentAt === entry.sentAt && settlement.returnedAt === entry.returnedAt && equal(settlement.audit, entry.audit), "qualification journal settlement differs");
    if (entry.audit?.status === "verified") check(claim && claim.receiptId === entry.receiptId && claim.actualMicroUsd === entry.actualMicroUsd
      && claim.inputTokens === entry.inputTokens && claim.outputTokens === entry.outputTokens && claim.sentAt === entry.sentAt && claim.returnedAt === entry.returnedAt,
    "qualification journal receipt differs");
    if (capture) {
      const received = capture.outcome.kind === "received" ? capture.outcome : null;
      check(entry.sentAt && entry.accounting === capture.accounting.state && entry.actualMicroUsd === capture.accounting.actualMicroUsd
        && entry.receiptId === (received?.receiptId ?? null) && entry.inputTokens === (received?.inputTokens ?? null)
        && entry.outputTokens === (received?.outputTokens ?? null) && equal(entry.audit, received?.audit ?? null), "qualification capture differs from journal");
    }
    if (entry.sentAt !== null) { check(withinGrant(entry.sentAt, window), "qualification send outside issued window"); sent++; }
    if (entry.accounting === "held-unknown") held += entry.reservedMicroUsd;
    if (entry.accounting === "settled") { check(Number.isSafeInteger(entry.actualMicroUsd), "missing settled cost"); settled += entry.actualMicroUsd!; }
  }
  const end = next("run-end");
  check(typeof result.passed === "boolean" && end.status === (result.stoppedReason ?? (result.passed ? "passed" : "quality-threshold-failed")), "qualification journal end status differs");
  check(index === events.length && sent === result.requestsSent && held === result.heldMicroUsd && settled === result.settledMicroUsd,
    "qualification journal totals differ");
  return { verified: true, ledgerSha256: digest(ledgerBytes), resultSha256: digest(resultBytes), requestsSent: sent,
    heldMicroUsd: held, settledMicroUsd: settled, stoppedReason: result.stoppedReason };
}
