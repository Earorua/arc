import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { DocumentReceiptClaim } from "../app/server/documents/provider";
import { documentReceiptAuditSchema, type DocumentReceiptAudit } from "../app/server/documents/provider-receipt";
import { sourceSpanPolicy } from "../worker/document-executor/source-span-extraction";

import { z } from "zod";
import { DOCUMENT_SCHEMA_VERSION, materialDigestSchema, materialIdSchema, materialTimestampSchema } from "../app/contracts/documents";
import { documentAnalysisMetadataSchema, KIMI_VERBATIM_TERMS_POLICY_ID } from "../app/server/documents/policy";
import { documentProviderQualificationSchema, type DocumentQualificationPurpose } from "../worker/document-executor/provider-http";
import type requestManifest from "../docs/verification/materials-quality-next/kimi-v4/request-bindings.json";
import type { QualificationChatCapture } from "./materials-qualification-capture";
import { supplementCorpusSha256 } from "./score-materials-supplements";

export const supplementPurpose = "collect-six-synthetic-supplements";
export const supplementLimits = { maxRequests: 6, perRequestMicroUsd: 75_000, totalBudgetMicroUsd: 450_000, maxWindowMs: 2 * 60 * 60 * 1000 } as const;
export const supplementSettingsSchema = z.strictObject({ config: documentAnalysisMetadataSchema, qualification: documentProviderQualificationSchema });
/** Load the review by its original bytes before using a V4 budget or document commitment. */
export function readVerbatimSupplementBindings() {
  const bytes = readFileSync(new URL("../docs/verification/materials-quality-next/kimi-v4/request-bindings.json", import.meta.url));
  if (createHash("sha256").update(bytes).digest("hex") !== "01b782ce9e6a306bf8df9cf07bf919a0ce12a743d8d492626340cba526d18981")
    throw new Error("supplement-request-bindings-mismatch");
  const manifest: typeof requestManifest = JSON.parse(bytes.toString("utf8"));
  return { settings: manifest.configurations.supplement, records: manifest.records.filter(row => row.group === "supplement") };
}
const authorizationSchema = z.strictObject({
  purpose: z.literal(supplementPurpose), id: materialIdSchema, issuedBy: materialIdSchema, runId: materialIdSchema,
  candidateCommit: z.string().regex(/^[a-f0-9]{40}$/u), configurationSha256: materialDigestSchema,
  credentialSha256: materialDigestSchema, ledgerSha256: materialDigestSchema, corpusSha256: z.literal(supplementCorpusSha256), outputSchemaVersion: z.literal(DOCUMENT_SCHEMA_VERSION),
  documents: z.array(z.strictObject({ documentId: materialIdSchema, documentVersionId: materialIdSchema, textVersionId: materialIdSchema })).length(supplementLimits.maxRequests),
  approvedAt: materialTimestampSchema, expiresAt: materialTimestampSchema, maxRequests: z.literal(supplementLimits.maxRequests),
  perRequestMicroUsd: z.number().int().positive().max(supplementLimits.perRequestMicroUsd),
  totalBudgetMicroUsd: z.number().int().positive().max(supplementLimits.totalBudgetMicroUsd),
  // Absence is the historical one-GET grant. Only newly pinned issuances can expand it.
  maxMetadataReadsPerDocument: z.union([z.literal(1), z.literal(3)]).optional(),
});
const issuanceSchema = supplementSettingsSchema.extend({ authorization: authorizationSchema });

export const supplementFixtureToken = "synthetic-supplement-credential";
const checkedBindings = new WeakSet<SupplementIssuanceBinding>();
/** The original out-of-band SHA-256 authenticates the input bytes. Only normalized public fields go to SQLite. */
export function readPinnedSupplementIssuance(raw: string, digest: string | undefined, mode: SupplementIssuanceBinding["mode"],
  purpose: DocumentQualificationPurpose = "current-quality") {
  if (!digest || Buffer.byteLength(raw) > 32_768 || captureDigest(raw) !== digest) throw new Error("supplement-authorization-invalid");
  const issued = issuanceSchema.parse(JSON.parse(raw));
  if ((mode !== "offline-test" && mode !== "authorized-live") || (mode === "offline-test") !== (issued.authorization.credentialSha256 === captureDigest(supplementFixtureToken))
    || (purpose !== "current-quality" && purpose !== "verbatim-quality")
    || (issued.config.providerPolicyId === KIMI_VERBATIM_TERMS_POLICY_ID) !== (purpose === "verbatim-quality"))
    throw new Error("supplement-authorization-invalid");
  const binding = Object.freeze({ runId: issued.authorization.runId, authorizationId: issued.authorization.id,
    issuanceSha256: digest, publicIssuance: JSON.stringify(issued), mode });
  checkedBindings.add(binding);
  return { issued, binding };
}

type Identity = { documentId: string; documentVersionId: string; textVersionId: string };
type Totals = { requestsSent: number; settledMicroUsd: number; heldMicroUsd: number };
export type SupplementIssuanceBinding = Readonly<{
  runId: string; authorizationId: string; issuanceSha256: string; publicIssuance: string; mode: "offline-test" | "authorized-live";
}>;
function mustWrite(changes: number | bigint) {
  if (changes !== 1) throw new Error("supplement-ledger-write-failed");
}
const captureDigest = (encodedContent: string) => createHash("sha256").update(encodedContent, "utf8").digest("hex");
const evidenceDigest = (runId: string, document: Identity, receipt: string, rawDigest: string, extractionJson: string) =>
  captureDigest(JSON.stringify([runId, document.documentId, document.documentVersionId, document.textVersionId, receipt, rawDigest, extractionJson]));

const countOrNull = z.number().int().nonnegative().nullable();
const receiptIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/u);
const distinctPrimary = (values: string[]) => new Set(values).size === 24;
export const supplementPrimaryReceiptsSchema = z.array(receiptIdSchema).length(24).refine(distinctPrimary);
const primaryHashesSchema = z.array(materialDigestSchema).length(24).refine(distinctPrimary);
function primaryScope(hashes: string[]) {
  const json = JSON.stringify(hashes.sort());
  return { json, sha256: captureDigest(json), hashes: new Set(hashes) };
}
const claimSchema = z.strictObject({ receiptId: receiptIdSchema,
  sentAt: materialTimestampSchema, returnedAt: materialTimestampSchema, inputTokens: countOrNull, outputTokens: countOrNull, actualMicroUsd: countOrNull });
type ObservedClaim = z.infer<typeof claimSchema>;
const chatSchema = z.strictObject({ status: z.enum(["captured", "http-rejected", "unreadable"]), httpStatus: z.union([z.literal(0), z.number().int().min(100).max(599)]),
  assistantContent: z.json(), finishReason: z.json(), nativeFinishReason: z.json(), topLevelFinishReason: z.json(), topLevelNativeFinishReason: z.json() });
export type SupplementWireObservation = {
  document: Identity; issuanceSha256: string; reservedMicroUsd: number; sourceTextSha256: string;
  requestBodySha256: string | null; chatJson: string | null; claimJson: string | null; receiptId: string | null;
};
// The projection already binds the unchanged assistant content and product-decoded candidate (including JSON null).
// Seal the separate wire and accounting observations to that exact projection, or to a recorded partial attempt.
function verbatimEvidenceDigest(runId: string, primaryReceiptsSha256: string, wire: SupplementWireObservation, state: string,
  actual: number | null, auditJson: string | null, reason: string | null, projectionDigest: string | null) {
  const { document } = wire;
  return captureDigest(JSON.stringify(["materials-supplement-wire-v1", runId, wire.issuanceSha256, primaryReceiptsSha256,
    document.documentId, document.documentVersionId, document.textVersionId, wire.sourceTextSha256, wire.requestBodySha256,
    wire.chatJson, wire.claimJson, wire.receiptId, wire.reservedMicroUsd, state, actual, auditJson, reason, projectionDigest]));
}
function atomic<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = write(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}

function ledgerIdentity(db: DatabaseSync, path: string) {
  const row = db.prepare("SELECT id FROM ledger_identity WHERE singleton=1").get();
  if (typeof row?.id !== "string") throw new Error("supplement-ledger-unregistered");
  return createHash("sha256").update(JSON.stringify([realpathSync.native(path), row.id])).digest("hex");
}
function checkLedgerPath(path: string) {
  let existing = resolve(path);
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) throw new Error("supplement-ledger-mismatch");
    existing = parent;
  }
  if (relative(existing, realpathSync.native(existing)) !== "" || (existing === resolve(path) && (!lstatSync(existing).isFile() || lstatSync(existing).nlink !== 1)))
    throw new Error("supplement-ledger-mismatch");
}

/** Register once, before issuance. A new or relocated DB requires a new ledger pin. */
export function registerSupplementLedger(directory: string) {
  const path = join(directory, "ledger.sqlite");
  checkLedgerPath(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return ledgerIdentity(db, path); } finally { db.close(); }
  }
  closeSync(openSync(path, "wx", 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA synchronous=FULL; BEGIN;
      CREATE TABLE ledger_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL) STRICT;
      CREATE TABLE collection_runs(
        run_id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL UNIQUE, issuance_sha256 TEXT NOT NULL UNIQUE,
        issuance_json TEXT NOT NULL, mode TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT
      ) STRICT;
      CREATE UNIQUE INDEX one_open_supplement_run ON collection_runs((1)) WHERE status IN ('collecting','held');
      CREATE TABLE attempts(
        run_id TEXT NOT NULL REFERENCES collection_runs(run_id), document_id TEXT NOT NULL,
        document_version_id TEXT NOT NULL, text_version_id TEXT NOT NULL, reserved_at TEXT NOT NULL, sent_at TEXT,
        state TEXT NOT NULL, reserved_micro_usd INTEGER NOT NULL, actual_micro_usd INTEGER, receipt_id TEXT UNIQUE,
        raw_content_json TEXT, chat_json TEXT, audit_json TEXT, reason TEXT, PRIMARY KEY(run_id, document_id)
      ) STRICT;`);
    db.prepare("INSERT INTO ledger_identity VALUES(1,?)").run(randomUUID());
    db.exec("COMMIT");
    return ledgerIdentity(db, path);
  } finally { db.close(); }
}

/** Collection opens the same registered DB on every start. No replacement, reset or automatic resume. */
export function openSupplementLedger(directory: string, runId: string, expectedIdentity: string) {
  const path = join(directory, "ledger.sqlite");
  checkLedgerPath(path);
  if (!existsSync(path)) throw new Error("supplement-ledger-unregistered");
  const db = new DatabaseSync(path);
  try {
    if (ledgerIdentity(db, path) !== expectedIdentity) throw new Error("supplement-ledger-mismatch");
    db.exec("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
  } catch (error) { db.close(); throw error; }
  const matchesBinding = (binding: SupplementIssuanceBinding) => Boolean(checkedBindings.has(binding) && binding.runId === runId &&
    db.prepare(`SELECT 1 FROM collection_runs WHERE run_id=? AND authorization_id=? AND issuance_sha256=? AND issuance_json=? AND mode=?`)
      .get(runId, binding.authorizationId, binding.issuanceSha256, binding.publicIssuance, binding.mode));
  const sourceSpanRun = (binding: SupplementIssuanceBinding) => sourceSpanPolicy(JSON.parse(binding.publicIssuance).config.providerPolicyId);
  let primaryReceipts: ReturnType<typeof primaryScope> | undefined;
  const storeRawContent = (id: string, content: unknown) => {
    // Encoding the value preserves whitespace, embedded NULs, malformed JSON and lone surrogates.
    const encoded = JSON.stringify(content);
    mustWrite(db.prepare("UPDATE attempts SET raw_content_json=? WHERE run_id=? AND document_id=? AND raw_content_json IS NULL AND state='reserved'")
      .run(encoded, runId, id).changes);
    return captureDigest(encoded);
  };
  return {
    close: () => db.close(),
    matchesBinding,
    start(binding: SupplementIssuanceBinding, at: string, primaryReceiptIds?: readonly string[]) {
      if (!checkedBindings.has(binding) || binding.runId !== runId) throw new Error("supplement-run-binding-mismatch");
      atomic(db, () => {
        const written = db.prepare(`INSERT INTO collection_runs(run_id,authorization_id,issuance_sha256,issuance_json,mode,started_at,status)
          VALUES(?,?,?,?,?,?,'collecting') ON CONFLICT DO NOTHING`).run(runId, binding.authorizationId, binding.issuanceSha256, binding.publicIssuance, binding.mode, at);
        if (written.changes !== 1) throw new Error("supplement-run-unavailable");
        const policy = sourceSpanRun(binding);
        if (policy) db.exec(`CREATE TABLE IF NOT EXISTS source_span_outputs(
          run_id TEXT NOT NULL, document_id TEXT NOT NULL, receipt_id TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
          extraction_json TEXT NOT NULL CHECK(json_valid(extraction_json)), PRIMARY KEY(run_id,document_id),
          FOREIGN KEY(run_id,document_id) REFERENCES attempts(run_id,document_id), FOREIGN KEY(receipt_id) REFERENCES attempts(receipt_id)
        ) STRICT`);
        // Only a newly issued V4 run creates wire storage. No historical attempt is backfilled.
        if (policy?.verbatimTerms) {
          primaryReceipts = primaryScope(supplementPrimaryReceiptsSchema.parse(primaryReceiptIds).map(captureDigest));
          db.exec(`CREATE TABLE IF NOT EXISTS verbatim_wire_captures(
          run_id TEXT NOT NULL, document_id TEXT NOT NULL, source_text_sha256 TEXT NOT NULL, request_body_sha256 TEXT NOT NULL,
          chat_json TEXT CHECK(chat_json IS NULL OR json_valid(chat_json)), evidence_sha256 TEXT, PRIMARY KEY(run_id,document_id),
          FOREIGN KEY(run_id,document_id) REFERENCES attempts(run_id,document_id)
          ) STRICT;
          CREATE TABLE IF NOT EXISTS verbatim_primary_scope(
            run_id TEXT PRIMARY KEY REFERENCES collection_runs(run_id), receipt_hashes_json TEXT NOT NULL CHECK(json_valid(receipt_hashes_json))
          ) STRICT`);
          mustWrite(db.prepare("INSERT INTO verbatim_primary_scope(run_id,receipt_hashes_json) VALUES(?,?)").run(runId, primaryReceipts.json).changes);
        }
      });
    },
    totals() {
      return db.prepare(`SELECT COUNT(sent_at) AS requestsSent,
        COALESCE(SUM(CASE WHEN state='settled' THEN actual_micro_usd ELSE 0 END),0) AS settledMicroUsd,
        COALESCE(SUM(CASE WHEN state IN ('reserved','held') THEN reserved_micro_usd ELSE 0 END),0) AS heldMicroUsd
        FROM attempts WHERE run_id=?`).get(runId) as Totals;
    },
    reserve(doc: Identity, amount: number, at: string) {
      db.prepare(`INSERT INTO attempts(run_id,document_id,document_version_id,text_version_id,reserved_at,state,reserved_micro_usd)
        VALUES(?,?,?,?,?,'reserved',?)`).run(runId, doc.documentId, doc.documentVersionId, doc.textVersionId, at, amount);
    },
    markSending(id: string, at: string, wire?: { sourceTextSha256: string; requestBodySha256: string }) {
      const mark = () => mustWrite(db.prepare("UPDATE attempts SET sent_at=? WHERE run_id=? AND document_id=? AND state='reserved' AND sent_at IS NULL").run(at, runId, id).changes);
      if (!wire) return mark();
      atomic(db, () => {
        mark();
        mustWrite(db.prepare("INSERT INTO verbatim_wire_captures(run_id, document_id, source_text_sha256, request_body_sha256) VALUES(?,?,?,?)")
          .run(runId, id, wire.sourceTextSha256, wire.requestBodySha256).changes);
      });
    },
    capture: storeRawContent,
    captureVerbatimChat(id: string, chatJson: string) {
      const chat: QualificationChatCapture = JSON.parse(chatJson);
      return atomic(db, () => {
        mustWrite(db.prepare("UPDATE verbatim_wire_captures SET chat_json=? WHERE run_id=? AND document_id=? AND chat_json IS NULL")
          .run(chatJson, runId, id).changes);
        return chat.status === "captured" ? storeRawContent(id, chat.assistantContent) : null;
      });
    },
    claim(id: string, receipt: string, observed: Parameters<DocumentReceiptClaim>[1]) {
      const chat = JSON.stringify({ receiptId: receipt, ...observed });
      if (!primaryReceipts?.hashes.has(captureDigest(receipt))) {
        const written = db.prepare(`UPDATE attempts SET receipt_id=?,chat_json=? WHERE run_id=? AND document_id=?
          AND receipt_id IS NULL AND state='reserved' AND NOT EXISTS(SELECT 1 FROM attempts WHERE receipt_id=?)`).run(receipt, chat, runId, id, receipt);
        if (written.changes === 1) return true;
        if (!db.prepare("SELECT 1 FROM attempts WHERE receipt_id=?").get(receipt)) throw new Error("supplement-ledger-write-failed");
      }
      mustWrite(db.prepare("UPDATE attempts SET chat_json=? WHERE run_id=? AND document_id=? AND chat_json IS NULL AND receipt_id IS NULL AND state='reserved'").run(chat, runId, id).changes);
      return false;
    },
    finishAttempt(id: string, state: "released" | "held" | "settled", actual: number | null, audit: DocumentReceiptAudit | null, reason: string | null,
      decoded?: { receiptId: string; rawDigest: string; extractionJson: string }, wire?: SupplementWireObservation) {
      // Commit the final observation separately. A failed transition leaves the reservation and its evidence recoverable together.
      mustWrite(db.prepare("UPDATE attempts SET actual_micro_usd=?,audit_json=?,reason=? WHERE run_id=? AND document_id=? AND state='reserved'")
        .run(actual, audit ? JSON.stringify(audit) : null, reason, runId, id).changes);
      let projectionDigest: string | null = null;
      if (decoded) {
        try {
          const row = db.prepare(`SELECT document_id AS documentId,document_version_id AS documentVersionId,text_version_id AS textVersionId,raw_content_json
            FROM attempts WHERE run_id=? AND document_id=? AND receipt_id=? AND state='reserved'`)
            .get(runId, id, decoded.receiptId) as (Identity & { raw_content_json: string | null }) | undefined;
          if (typeof row?.raw_content_json !== "string" || captureDigest(row.raw_content_json) !== decoded.rawDigest) throw new Error("supplement-capture-mismatch");
          const digest = evidenceDigest(runId, row, decoded.receiptId, decoded.rawDigest, decoded.extractionJson);
          mustWrite(db.prepare("INSERT INTO source_span_outputs(run_id,document_id,receipt_id,evidence_sha256,extraction_json) VALUES(?,?,?,?,?)")
            .run(runId, id, decoded.receiptId, digest, decoded.extractionJson).changes);
          projectionDigest = digest;
        } catch {
          // Failure to preserve a projection stops collection, while a verified charge can still settle.
          reason = "capture-failed";
          mustWrite(db.prepare("UPDATE attempts SET reason=? WHERE run_id=? AND document_id=? AND state='reserved'").run(reason, runId, id).changes);
        }
      }
      const finishState = () => mustWrite(db.prepare(`UPDATE attempts SET state=?,sent_at=CASE WHEN ?='released' THEN NULL ELSE sent_at END
        WHERE run_id=? AND document_id=? AND state='reserved'`).run(state, state, runId, id).changes);
      if (!wire) finishState();
      else atomic(db, () => {
        if (state === "released") {
          db.prepare("DELETE FROM verbatim_wire_captures WHERE run_id=? AND document_id=?").run(runId, id);
        } else {
          if (!primaryReceipts) throw new Error("supplement-run-binding-mismatch");
          const digest = verbatimEvidenceDigest(runId, primaryReceipts.sha256, wire, state, actual, audit && JSON.stringify(audit), reason, projectionDigest);
          mustWrite(db.prepare(`UPDATE verbatim_wire_captures SET evidence_sha256=? WHERE run_id=? AND document_id=?
            AND evidence_sha256 IS NULL AND source_text_sha256=? AND request_body_sha256=? AND chat_json IS ?`)
            .run(digest, runId, id, wire.sourceTextSha256, wire.requestBodySha256, wire.chatJson).changes);
        }
        finishState();
      });
      return reason;
    },
    captures(binding: SupplementIssuanceBinding) {
      if (!matchesBinding(binding)) throw new Error("supplement-run-binding-mismatch");
      if (sourceSpanRun(binding)?.verbatimTerms) {
        return readSupplementCaptureArchive(directory, binding).outputs.filter(row => row.state === "settled").map(row => ({
          documentId: row.documentId, documentVersionId: row.documentVersionId, textVersionId: row.textVersionId, extraction: row.extraction,
        }));
      }
      if (sourceSpanRun(binding)) {
        const rows = db.prepare(`SELECT a.document_id AS documentId,a.document_version_id AS documentVersionId,a.text_version_id AS textVersionId,
          a.receipt_id AS receipt,a.raw_content_json AS content,o.evidence_sha256 AS digest,o.extraction_json AS extraction FROM attempts a
          LEFT JOIN source_span_outputs o ON o.run_id=a.run_id AND o.document_id=a.document_id AND o.receipt_id=a.receipt_id
          WHERE a.run_id=? AND a.state='settled' ORDER BY a.rowid`).all(runId) as (Identity & { receipt: string | null; content: string | null; digest: string | null; extraction: string | null })[];
        return rows.map(({ receipt, content, digest, extraction, ...identity }) => {
          if (receipt === null || content === null || extraction === null || evidenceDigest(runId, identity, receipt, captureDigest(content), extraction) !== digest)
            throw new Error("supplement-capture-mismatch");
          return { ...identity, extraction: JSON.parse(extraction) as unknown };
        });
      }
      const rows = db.prepare(`SELECT document_id AS documentId,document_version_id AS documentVersionId,text_version_id AS textVersionId,
        raw_content_json AS content FROM attempts WHERE run_id=? AND state='settled' ORDER BY rowid`).all(runId) as (Identity & { content: string | null })[];
      return rows.map(({ content, ...identity }) => {
        if (content === null) throw new Error("supplement-capture-missing");
        const original = JSON.parse(content);
        let extraction: unknown = null;
        if (typeof original === "string") {
          try { extraction = JSON.parse(original); } catch { /* Keep the invalid original and let the scorer fail it. */ }
        }
        return { ...identity, extraction };
      });
    },
    finish(result: { status: string; mode: string }, binding: SupplementIssuanceBinding) {
      const requireBinding = result.status === "complete" || result.status === "quality-failed";
      if (!checkedBindings.has(binding) || result.mode !== binding.mode || binding.runId !== runId) throw new Error("supplement-run-binding-mismatch");
      mustWrite(db.prepare(`UPDATE collection_runs SET status=?,result_json=? WHERE run_id=? AND status='collecting'
        AND (?=0 OR (authorization_id=? AND issuance_sha256=? AND issuance_json=? AND mode=?))`)
        .run(result.status, JSON.stringify(result), runId, Number(requireBinding), binding.authorizationId, binding.issuanceSha256, binding.publicIssuance, binding.mode).changes);
    },
  };
}

function captureMismatch(): never { throw new Error("supplement-capture-mismatch"); }

type WireFields = { evidenceSha256: string | null; sourceTextSha256?: string | null; requestBodySha256?: string | null;
  chat?: QualificationChatCapture | null; receiptClaim?: ObservedClaim | null };
function verifiedWireFields(binding: SupplementIssuanceBinding, document: Identity, request: (typeof requestManifest.records)[number], primaryReceiptsSha256: string,
  row: Record<string, SQLOutputValue>, receiptClaim: ObservedClaim | null, audit: DocumentReceiptAudit | null): WireFields {
  const text = (field: string) => typeof row[field] === "string" ? row[field] as string : null;
  if (request.documentId !== document.documentId || request.documentVersionId !== document.documentVersionId || request.textVersionId !== document.textVersionId)
    return captureMismatch();
  const requestBodySha256 = text("request_body_sha256"), sourceTextSha256 = text("source_text_sha256"), chatJson = text("wire_chat_json");
  if (row.sent_at === null) {
    if (requestBodySha256 !== null || (row.state !== "reserved" && row.state !== "released") || receiptClaim !== null || audit !== null
      || row.raw_content_json !== null || row.actual_micro_usd !== null || row.receipt_id !== null) return captureMismatch();
    return { sourceTextSha256, requestBodySha256, receiptClaim, chat: null, evidenceSha256: null };
  }
  if (requestBodySha256 !== request.requestBodySha256 || sourceTextSha256 !== request.sourceTextSha256) return captureMismatch();
  const chat: QualificationChatCapture | null = chatJson === null ? null : JSON.parse(chatJson);
  if (chatJson !== null && !chatSchema.safeParse(chat).success) return captureMismatch();
  if (chat?.status === "captured") {
    if (chat.httpStatus !== 200 || JSON.stringify(chat.assistantContent) !== row.raw_content_json) return captureMismatch();
  } else if (row.raw_content_json !== null) return captureMismatch();
  if (row.extraction_json !== null && (chat?.status !== "captured" || !audit?.extractionRead
    || (audit.extractionRead === "parsed") === (row.extraction_json === "null"))) return captureMismatch();
  if (audit?.status === "verified" && (!receiptClaim || !audit.pairedReceipt || audit.costEvidenceVersion !== "wire-decimal-v1"
    || audit.metadataAttempts < 1 || !audit.metadataLookups || receiptClaim.actualMicroUsd === null || receiptClaim.actualMicroUsd !== audit.metadataMicroUsd
    || receiptClaim.inputTokens === null || receiptClaim.inputTokens !== audit.metadataInputTokens
    || receiptClaim.outputTokens === null || receiptClaim.outputTokens !== audit.metadataOutputTokens
    || receiptClaim.sentAt !== audit.sentAt || receiptClaim.returnedAt !== audit.returnedAt)) return captureMismatch();
  const wire = { document, issuanceSha256: binding.issuanceSha256, reservedMicroUsd: Number(row.reserved_micro_usd),
    sourceTextSha256, requestBodySha256, chatJson, claimJson: text("chat_json"), receiptId: text("receipt_id") };
  const evidenceSha256 = text("wire_sha256");
  if (row.state === "reserved" && evidenceSha256 !== null) return captureMismatch();
  if (row.state !== "reserved" && evidenceSha256 !== verbatimEvidenceDigest(binding.runId, primaryReceiptsSha256, wire, String(row.state),
    row.actual_micro_usd === null ? null : Number(row.actual_micro_usd), text("audit_json"), text("reason"), text("evidence_sha256"))) return captureMismatch();
  return { requestBodySha256, sourceTextSha256, chat, receiptClaim, evidenceSha256 };
}

/** Reopen only for reading. Original externally pinned issuance remains the source/configuration authority. */
export function readSupplementCaptureArchive(directory: string, binding: SupplementIssuanceBinding) {
  if (!checkedBindings.has(binding)) throw new Error("supplement-run-binding-mismatch");
  const issued = issuanceSchema.parse(JSON.parse(binding.publicIssuance));
  const { authorization, qualification, config } = issued;
  const verbatim = config.providerPolicyId === KIMI_VERBATIM_TERMS_POLICY_ID ? readVerbatimSupplementBindings() : null;
  const path = join(directory, "ledger.sqlite");
  checkLedgerPath(path);
  if (!existsSync(path)) throw new Error("supplement-ledger-unregistered");
  const db = new DatabaseSync(path, { readOnly: true });
  const mismatch = captureMismatch;
  try {
    db.exec("BEGIN");
    if (ledgerIdentity(db, path) !== authorization.ledgerSha256) throw new Error("supplement-ledger-mismatch");
    const run = db.prepare(`SELECT status,result_json FROM collection_runs WHERE run_id=? AND authorization_id=?
      AND issuance_sha256=? AND issuance_json=? AND mode=?`).get(binding.runId, binding.authorizationId, binding.issuanceSha256, binding.publicIssuance, binding.mode);
    if (!run) throw new Error("supplement-run-binding-mismatch");
    if (!sourceSpanPolicy(config.providerPolicyId)) throw new Error("supplement-export-policy-unsupported");
    let primaryReceipts: ReturnType<typeof primaryScope> | null = null;
    if (verbatim) {
      const scope = db.prepare("SELECT receipt_hashes_json FROM verbatim_primary_scope WHERE run_id=? AND length(receipt_hashes_json)<=2048").get(binding.runId);
      if (typeof scope?.receipt_hashes_json !== "string") return mismatch();
      primaryReceipts = primaryScope(primaryHashesSchema.parse(JSON.parse(scope.receipt_hashes_json)));
      if (primaryReceipts.json !== scope.receipt_hashes_json) return mismatch();
    }
    if (verbatim && (authorization.configurationSha256 !== verbatim.settings.operatorConfigurationSha256IfQualified
      || db.prepare("SELECT 1 FROM verbatim_wire_captures WHERE run_id=? AND length(chat_json)>1048576 LIMIT 1").get(binding.runId))) mismatch();
    const oversized = db.prepare(`SELECT 1 FROM attempts a LEFT JOIN source_span_outputs o ON o.run_id=a.run_id AND o.document_id=a.document_id
      WHERE a.run_id=? AND (length(a.raw_content_json)>1048576 OR length(a.chat_json)>16384 OR length(a.audit_json)>32768
        OR length(o.extraction_json)>1048576) LIMIT 1`).get(binding.runId);
    if (oversized) mismatch();
    const rows = db.prepare(`SELECT a.*,o.receipt_id AS output_receipt,o.evidence_sha256,o.extraction_json
      ${verbatim ? ",w.source_text_sha256,w.request_body_sha256,w.chat_json AS wire_chat_json,w.evidence_sha256 AS wire_sha256" : ""} FROM attempts a
      LEFT JOIN source_span_outputs o ON o.run_id=a.run_id AND o.document_id=a.document_id
      ${verbatim ? "LEFT JOIN verbatim_wire_captures w ON w.run_id=a.run_id AND w.document_id=a.document_id" : ""} WHERE a.run_id=? ORDER BY a.rowid`).all(binding.runId);
    if (rows.length > authorization.maxRequests) mismatch();
    const seenReceipts = new Set<string>();
    const outputs = rows.map((row, index) => {
      const identity = authorization.documents[index]!;
      if (row.document_id !== identity.documentId || row.document_version_id !== identity.documentVersionId || row.text_version_id !== identity.textVersionId
        || !["reserved", "released", "held", "settled"].includes(String(row.state))) mismatch();
      const receiptId = typeof row.receipt_id === "string" ? row.receipt_id : null;
      if (receiptId && seenReceipts.has(receiptId)) mismatch();
      if (receiptId) seenReceipts.add(receiptId);
      const audit = row.audit_json === null ? null : documentReceiptAuditSchema.parse(JSON.parse(String(row.audit_json)));
      const rawClaim = row.chat_json === null ? null : JSON.parse(String(row.chat_json));
      const claim: ObservedClaim | null = verbatim && rawClaim !== null ? claimSchema.parse(rawClaim) : rawClaim;
      const unfinished = verbatim && row.state === "reserved" && run.status === "collecting";
      if (primaryReceipts && receiptId && primaryReceipts.hashes.has(captureDigest(receiptId))) mismatch();
      if (claim && claim.receiptId !== receiptId && !(verbatim && receiptId === null && (row.state === "held" || unfinished) && audit?.status === "duplicate-receipt"
        && (primaryReceipts?.hashes.has(captureDigest(claim.receiptId)) || db.prepare("SELECT 1 FROM attempts WHERE receipt_id=?").get(claim.receiptId)))) mismatch();
      if (row.state === "settled" && (!receiptId || !Number.isSafeInteger(row.actual_micro_usd) || Number(row.actual_micro_usd) < 0
        || row.actual_micro_usd !== (claim?.actualMicroUsd ?? audit?.metadataMicroUsd))) mismatch();
      if (audit?.status === "verified" && (!claim || audit.actualModel !== (qualification.receiptRoute.generationModel ?? config.model)
        || audit.actualProvider !== qualification.receiptRoute.providerName || audit.actualEndpointId !== qualification.receiptRoute.endpointId
        || audit.metadataAttempts > (authorization.maxMetadataReadsPerDocument ?? 1)
        || (claim.actualMicroUsd !== null && audit.metadataMicroUsd !== null && claim.actualMicroUsd !== audit.metadataMicroUsd))) mismatch();
      const content = row.raw_content_json === null ? null : String(row.raw_content_json);
      const extractionJson = row.extraction_json === null ? null : String(row.extraction_json);
      if (extractionJson !== null) {
        if (!receiptId || content === null || row.output_receipt !== receiptId || (row.state !== "settled" && !unfinished) || audit?.status !== "verified"
          || evidenceDigest(binding.runId, identity, receiptId, captureDigest(content), extractionJson) !== row.evidence_sha256) mismatch();
      } else if (row.state === "settled" && audit?.status === "verified" && (verbatim ? row.reason === null : row.reason !== "capture-failed")) mismatch();
      const wireFields: WireFields = verbatim && primaryReceipts ? verifiedWireFields(binding, identity, verbatim.records[index]!, primaryReceipts.sha256, row, claim, audit)
        : { evidenceSha256: row.evidence_sha256 as string | null };
      return { ...identity, state: String(row.state), receiptId, reservedMicroUsd: Number(row.reserved_micro_usd),
        actualMicroUsd: row.actual_micro_usd === null ? null : Number(row.actual_micro_usd), audit, reason: row.reason,
        rawCaptured: content !== null, assistantContent: content === null ? null : JSON.parse(content) as unknown,
        rawContentSha256: content === null ? null : captureDigest(content), extractionRecorded: extractionJson !== null,
        extraction: extractionJson === null ? null : JSON.parse(extractionJson) as unknown, ...wireFields };
    });
    const complete = outputs.length === authorization.maxRequests && ["complete", "quality-failed"].includes(String(run.status))
      && outputs.every(output => output.state === "settled" && output.audit?.status === "verified" && output.extractionRecorded
        && (!verbatim || (output.reason === null && output.chat?.status === "captured" && output.evidenceSha256 !== null)));
    if (verbatim && ["complete", "quality-failed"].includes(String(run.status))) {
      const result = JSON.parse(String(run.result_json));
      if (!complete || result.status !== run.status || result.mode !== binding.mode || result.runId !== binding.runId
        || result.requestsSent !== authorization.maxRequests || result.heldMicroUsd !== 0
        || result.settledMicroUsd !== outputs.reduce((sum, row) => sum + (row.actualMicroUsd ?? 0), 0)) mismatch();
    }
    return { schemaVersion: verbatim ? "materials-supplement-export-v2" as const : "materials-supplement-export-v1" as const,
      runId: binding.runId, authorizationId: binding.authorizationId,
      issuanceSha256: binding.issuanceSha256, ledgerSha256: authorization.ledgerSha256, candidateCommit: authorization.candidateCommit,
      configurationSha256: authorization.configurationSha256, corpusSha256: authorization.corpusSha256,
      mode: binding.mode, status: String(run.status), complete, outputs, ...(primaryReceipts ? { primaryReceiptsSha256: primaryReceipts.sha256 } : {}) };
  } finally { db.close(); }
}
