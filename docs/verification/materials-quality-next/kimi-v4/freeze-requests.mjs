// node --import tsx docs/verification/materials-quality-next/kimi-v4/freeze-requests.mjs [--write-new] [--verify-private]
// Default: rebuild and compare the public manifest. All request bodies exist only in memory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const target = new URL("./request-bindings.json", import.meta.url);
const applicationCommit = "a48b9a8f8bfcd0a123d14d6423602b2927d23a6b";
const acceptedToolingCommit = "eb5f7f149be306f2e18e02e770146bb49ca4d953";
const originalFreezeCommit = "6191e23ac59289081c784b293e8726a25e59233c";
const historicalRun = "kimi-modal-quality-20261122-r1";
const historicalReview = {
  file: "modal-verbatim-input-review-20261122.json",
  sha256: "5ef066275f152bc9c834a28801e5ef9013138bd690e51d5df6e4c0c46676486f",
};
const historicalBindings = {
  path: "docs/verification/materials-quality-next/modal-request-bindings.json",
  sha256: "c16349e254118befba96cb9b729acec998aceaa3d4762ac83a4ebd926a5bf981",
};
const groups = [
  { group: "resume-jd", count: 24, path: "tests/fixtures/documents/quality-corpus.json",
    sha256: "69e5ddd1005f12abf24483e10dd235629ef309ba3a84e922166963ccd9aed750" },
  { group: "supplement", count: 6, path: "tests/fixtures/documents/supplement-quality-corpus.json",
    sha256: "9775b595f4b44563beb9e3b7f9249b171e731658b454e0f26279d2b46db213d7" },
];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const serialize = value => JSON.stringify(value, null, 2) + "\n";
const check = (condition, message) => { if (!condition) throw new Error(message); };
const same = (actual, expected, message) => check(isDeepStrictEqual(actual, expected), message);
const git = (...args) => execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args],
  { cwd: root, windowsHide: true, env: { ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" } });

function pinnedJson(file, expected) {
  const bytes = readFileSync(file);
  check(digest(bytes) === expected, "Frozen input differs: " + path.basename(file));
  return JSON.parse(bytes);
}

function verifySource() {
  const product = ["app", "worker", "scripts", "package.json", "package-lock.json", "tsconfig.json"];
  git("diff", "--quiet", "--no-ext-diff", applicationCommit, acceptedToolingCommit, "--", ...product);
  git("diff", "--quiet", "--no-ext-diff", applicationCommit, originalFreezeCommit, "--", ...product);
  git("diff", "--quiet", "--no-ext-diff", originalFreezeCommit, "--", "package-lock.json");
  const offlineResultPath = "docs/verification/materials-native-acceptance/v4-offline-20261204.json";
  const offlineResult = git("show", acceptedToolingCommit + ":" + offlineResultPath);
  check(JSON.parse(offlineResult).applicationCommit === applicationCommit, "Accepted tooling points to a different application");
  const sourceTrees = Object.fromEntries(["app", "worker", "scripts"].map(name => [name,
    git("rev-parse", applicationCommit + ":" + name).toString().trim()]));
  return { applicationCommit, acceptedToolingCommit, sourceTrees,
    acceptedOfflineResult: { path: offlineResultPath, sha256: digest(offlineResult) }, historicalBindings, historicalReview, corpora: groups };
}

// Reconstruct the original freeze from immutable Git objects. The execution operator checks
// the current candidate separately at each handoff, against these same 30 body commitments.
const sources = verifySource();
const work = path.join(root, "work");
mkdirSync(work, { recursive: true });
const parent = realpathSync(work), snapshot = mkdtempSync(path.join(parent, "kimi-original-freeze-"));
process.once("exit", () => {
  if (path.dirname(realpathSync(snapshot)) === parent && path.basename(snapshot).startsWith("kimi-original-freeze-"))
    rmSync(snapshot, { recursive: true, force: true });
});
const archive = path.join(snapshot, "source.tar"), requestSource = "docs/verification/materials-quality-next/kimi-v4/request-source.mjs";
git("archive", "--format=tar", "--output=" + archive, originalFreezeCommit, "--", "app", "worker", "scripts/materials-qualification-inputs.ts",
  "tests/fixtures/documents", "package.json", "tsconfig.json", requestSource);
execFileSync("tar", ["-xf", archive, "-C", snapshot], { windowsHide: true });
const originalModule = file => {
  const url = pathToFileURL(path.join(snapshot, file)).href;
  check(import.meta.resolve(url) === url, "Frozen module resolution differs: " + file);
  return import(url);
};
const [
  { canonicalJson }, { documentAnalysisMetadataSchema, KIMI_SOURCE_MENTIONS_POLICY_ID: v3, KIMI_VERBATIM_TERMS_POLICY_ID: v4 },
  { documentRequestSource }, { documentAcceptanceConfigurationDigest },
  { buildDocumentAnalysisBody, calculateDocumentReservation, documentProviderQualificationSchema, isDocumentProviderQualified },
  { sourceSpanPolicy },
] = await Promise.all([
  originalModule("app/lib/planning/fingerprint.ts"), originalModule("app/server/documents/policy.ts"),
  originalModule(requestSource), originalModule("worker/document-executor/acceptance-policy.ts"),
  originalModule("worker/document-executor/provider-http.ts"), originalModule("worker/document-executor/source-span-extraction.ts"),
]);

async function freezeConfiguration(prior, count) {
  check(prior.config.providerPolicyId === v3 && prior.qualification.qualified === false, "Historical Modal configuration differs");
  // This fingerprint uses the qualification shape present in the original paid run.
  // Only public metadata is passed to these pure validation and digest functions.
  const historicalShape = documentProviderQualificationSchema.parse({ ...prior.qualification, qualified: true });
  check(isDocumentProviderQualified(prior.config, historicalShape, "current-quality"), "Historical recipient or qualification differs");
  const config = documentAnalysisMetadataSchema.parse({ ...prior.config, providerPolicyId: v4 });
  const qualification = { ...prior.qualification, providerPolicyId: v4 };
  const shapeIfQualified = documentProviderQualificationSchema.parse({ ...qualification, qualified: true });
  check(!isDocumentProviderQualified(config, shapeIfQualified) && !isDocumentProviderQualified(config, shapeIfQualified, "current-quality"),
    "The V4 candidate crossed an existing qualification gate");
  const reserve = calculateDocumentReservation(config, shapeIfQualified);
  check(config.maxInputTokens === 16_000 && config.maxOutputTokens === 4_096 && config.maxJobMicroUsd === 75_000
    && reserve === 72_960 && config.userDailyMicroUsd === config.globalDailyMicroUsd && reserve * count <= config.userDailyMicroUsd,
  "Token or budget limits differ");
  return { config, qualification, draftConfigurationSha256: digest(canonicalJson({ config, qualification })),
    operatorConfigurationSha256IfQualified: await documentAcceptanceConfigurationDigest(config, shapeIfQualified),
    historicalV3OperatorConfigurationSha256: await documentAcceptanceConfigurationDigest(prior.config, historicalShape),
    requests: count, perRequestReservationMicroUsd: reserve, totalReservationMicroUsd: reserve * count,
    fullGroupBudgetCeilingMicroUsd: config.userDailyMicroUsd };
}

// A closed set of fields excludes tools, plugins, presets, alternate models, caching directives and provider overrides.
// Validate both the raw user message and the approved system prompt without logging either.
export function verifyBody(raw, input, policyId) {
  check(typeof raw === "string", "Request builder refused the input");
  const body = JSON.parse(raw), { messages, ...parameters } = body;
  const policy = sourceSpanPolicy(policyId);
  check((policyId === v3 || policyId === v4) && policy?.format === "source-spans-v3", "Unknown extraction policy or wire format");
  same(parameters, {
    model: "moonshotai/kimi-k3.1-pro", max_tokens: 4096, ...(policyId === v4 ? { reasoning: { effort: "low" } } : {}),
    stream: false, response_format: { type: "json_object" },
    provider: { only: ["modal/mxfp4"], order: ["modal/mxfp4"], allow_fallbacks: false, require_parameters: true,
      data_collection: "deny", zdr: true, max_price: { prompt: 2, completion: 10, request: 0 } },
  }, "Unexpected request parameters");
  const data = JSON.stringify({ kind: input.kind, segments: input.segments.map(({ id, start, end }) =>
    ({ segmentId: id, text: input.text.slice(start, end) })) });
  same(messages, [{ role: "system", content: policy.prompt }, { role: "user", content: data }], "Unexpected request messages");
  const fixedBytes = Buffer.byteLength(JSON.stringify({ ...body, messages: [messages[0]] }));
  const requestBodyBytes = Buffer.byteLength(raw), inputTokenUpperBound = Buffer.byteLength(data) + 4096;
  check(fixedBytes < 4096 && requestBodyBytes <= inputTokenUpperBound && inputTokenUpperBound <= 16_000, "Input bound exceeded");
  return { requestBodySha256: digest(raw), requestBodyBytes, fixedBytes, userMessageSha256: digest(data), inputTokenUpperBound };
}

function freezeDocument(doc, group, order, prior, candidate) {
  check(doc.synthetic === true && (group === "supplement" ? doc.kind === "supplement" : ["resume", "jd"].includes(doc.kind)),
    "Document outside the frozen synthetic corpus");
  const input = documentRequestSource(doc);
  // The pure builder consumes exactly kind, text and segments. Both revisions see the same source projection.
  const old = verifyBody(buildDocumentAnalysisBody(input, prior.config, prior.qualification), input, v3);
  const current = verifyBody(buildDocumentAnalysisBody(input, candidate.config, candidate.qualification), input, v4);
  check(current.userMessageSha256 === old.userMessageSha256 && current.requestBodySha256 !== old.requestBodySha256, "Unexpected policy delta");
  const boundaries = input.segments.map(({ id, start, end }) => ({ id, start, end }));
  return { order, group, documentId: doc.id, documentVersionId: doc.documentVersionId, textVersionId: doc.textVersionId,
    kind: doc.kind, category: doc.category, language: doc.language, synthetic: doc.synthetic, sourceTextSha256: digest(doc.text),
    sourceTextUtf8Bytes: Buffer.byteLength(doc.text), segmentCount: boundaries.length, segmentBoundariesSha256: digest(JSON.stringify(boundaries)),
    v3RequestBodySha256: old.requestBodySha256, ...current, reservationMicroUsd: candidate.perRequestReservationMicroUsd };
}

export function rebuildHistoricalReview(records, priorRecords) {
  check(records.length === 30 && records.every((r, index) => r.order === index + 1), "Incomplete or reordered records");
  for (const key of ["documentId", "documentVersionId", "textVersionId", "sourceTextSha256", "v3RequestBodySha256", "requestBodySha256"]) {
    check(new Set(records.map(r => r[key])).size === 30, "Duplicate " + key);
  }
  same(records.map(r => ({ group: r.group, documentId: r.documentId, requestBodySha256: r.v3RequestBodySha256 })),
    priorRecords, "Historical V3 request or order differs");
  const fixedBytes = records[0].fixedBytes;
  check(records.every(r => r.fixedBytes === fixedBytes), "Inconsistent fixed envelope size");
  const review = { policyId: v4, status: "offline-input-review", originalRequestHashesMatch: records.length, uidCount: records.length,
    uniqueNewHashes: records.length, reasoningEffort: "low", fixedBytes,
    reservationMicroUsd: records.reduce((sum, r) => sum + r.reservationMicroUsd, 0), modelCalls: 0,
    records: records.map(r => ({ group: r.group, id: r.documentId, sha256: r.requestBodySha256, fixedBytes: r.fixedBytes, reserve: r.reservationMicroUsd })) };
  const bytes = Buffer.from(serialize(review));
  check(digest(bytes) === historicalReview.sha256, "Historical V4 pre-review bytes differ");
  return bytes;
}

export async function freezeRequests() {
  const prior = pinnedJson(path.join(root, historicalBindings.path), historicalBindings.sha256);
  const configurations = {}, records = [];
  for (const group of groups) {
    const { documents } = pinnedJson(path.join(root, group.path), group.sha256);
    check(documents.length === group.count, "Corpus count differs");
    const settings = prior.configurations[group.group];
    const candidate = await freezeConfiguration(settings, documents.length);
    configurations[group.group] = candidate;
    for (const doc of documents) records.push(freezeDocument(doc, group.group, records.length + 1, settings, candidate));
  }
  same(["resume", "jd", "supplement"].map(kind => records.filter(row => row.kind === kind).length), [12, 12, 6], "Corpus kinds differ");
  const reviewBytes = rebuildHistoricalReview(records, prior.records);
  const groupsFrozen = Object.values(configurations);
  const fullMatrix = { documents: records.length, totalReservationMicroUsd: groupsFrozen.reduce((sum, c) => sum + c.totalReservationMicroUsd, 0),
    combinedBudgetCeilingMicroUsd: groupsFrozen.reduce((sum, c) => sum + c.fullGroupBudgetCeilingMicroUsd, 0) };
  check(fullMatrix.totalReservationMicroUsd === 2_188_800 && fullMatrix.combinedBudgetCeilingMicroUsd === 2_450_000, "Full matrix budget differs");
  const manifest = {
    schemaVersion: "materials-kimi-v4-offline-request-bindings-v1", status: "offline-review-only", authorization: null,
    issuedRequests: 0, newModelCalls: 0, newSpendMicroUsd: 0, sources: structuredClone(sources),
    policy: { policyId: v4, wireFormat: sourceSpanPolicy(v4).format, systemPromptSha256: digest(sourceSpanPolicy(v4).prompt),
      historicalV3PolicyId: v3, historicalV3SystemPromptSha256: digest(sourceSpanPolicy(v3).prompt),
      reasoningEffort: "low", stream: false, responseFormat: "json_object", tools: false, externalResources: false,
      providerOnlyAndOrder: ["modal/mxfp4"], allowFallbacks: false, requireParameters: true, dataCollection: "deny", zdr: true,
      priceAndEndpointEvidenceDate: "2026-11-22", currentExternalStatus: "unverified" },
    fullMatrix, configurations, historicalSettlement: { packetId: historicalRun, usedRequests: 30, remainingRequests: 0,
      resumeJdExactUsd: "0.6517196", supplementExactUsd: "0.0940632", totalExactUsd: "0.7457828", ledgerSettledMicroUsd: 745_784,
      unresolvedMicroUsd: 0, receiptAuditSha256: "3e0e22cd73b8e35ab984a2bd6509f0ac4adea252f3c5adcb465114f9144c5857" },
    records,
  };
  return { manifest, reviewBytes };
}

function verifyPrivateEvidence(manifest, reviewBytes) {
  const privateRoot = path.join(homedir(), ".arc-materials/gate-1b/materials-b2");
  const preflight = path.join(privateRoot, "quality-preflight/20261122");
  check(readFileSync(path.join(preflight, historicalReview.file)).equals(reviewBytes), "Saved private review bytes differ");
  const h = manifest.historicalSettlement;
  const audit = pinnedJson(path.join(preflight, "modal-receipt-quality-audit.json"), h.receiptAuditSha256);
  same([audit.packetId, audit.requests, audit.wireUsd, audit.pairedWireTotalUsd, audit.settledMicroUsd, audit.heldMicroUsd],
    [h.packetId, [24, 6], [h.resumeJdExactUsd, h.supplementExactUsd], h.totalExactUsd, [651721, 94063], [0, 0]], "Historical settlement differs");
  const total = values => values.reduce((sum, n) => sum + n, 0);
  same([total(audit.requests), total(audit.settledMicroUsd), total(audit.heldMicroUsd)],
    [h.usedRequests, h.ledgerSettledMicroUsd, h.unresolvedMicroUsd], "Historical group totals differ");
  const reportSha = JSON.parse(git("show", acceptedToolingCommit + ":" + manifest.sources.acceptedOfflineResult.path)).replay.inputDigests.qualityReport;
  const report = pinnedJson(path.join(privateRoot, "quality-approvals/current", historicalRun, "current-quality-result.json"), reportSha);
  same(report.componentObservations.map(r => [r.documentId, r.captureIdentity.configurationSha256]),
    manifest.records.map(r => [r.documentId, manifest.configurations[r.group].historicalV3OperatorConfigurationSha256]), "Historical run settings differ");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  check(new Set(args).size === args.length && args.every(s => ["--write-new", "--verify-private"].includes(s)), "Unknown or duplicate freeze option");
  const { manifest, reviewBytes } = await freezeRequests();
  if (args.includes("--verify-private")) verifyPrivateEvidence(manifest, reviewBytes);
  const bytes = Buffer.from(serialize(manifest));
  if (args.includes("--write-new")) writeFileSync(target, bytes, { flag: "wx" });
  else check(readFileSync(target).equals(bytes), "request-bindings.json differs from the reconstruction");
  console.log(JSON.stringify({ status: manifest.status, manifestSha256: digest(bytes),
    historicalReviewSha256: digest(reviewBytes), privateEvidenceCompared: args.includes("--verify-private"), ...manifest.fullMatrix }));
}
