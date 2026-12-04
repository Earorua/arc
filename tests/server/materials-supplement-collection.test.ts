// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import corpus from "../fixtures/documents/supplement-quality-corpus.json";
import verbatimManifest from "../../docs/verification/materials-quality-next/kimi-v4/request-bindings.json";
import { supplementCorpusSha256 } from "../../scripts/score-materials-supplements";
import * as collector from "../../scripts/collect-materials-supplements";
import * as ledger from "../../scripts/materials-supplement-ledger";
import { fixtureGenerationResponse } from "../helpers/document-generation-response";
import { HttpDocumentAnalysisProvider, type DocumentFetch } from "../../worker/document-executor/provider-http";
import { documentAcceptanceConfigurationDigest } from "../../worker/document-executor/acceptance-policy";
import { KIMI_SOURCE_SPAN_POLICY_ID } from "../../worker/document-executor/source-span-extraction";
import { build } from "esbuild";

// The reviewed public route is part of the contract. Every call below still uses an injected local Response fixture.
const endpoint = "https://openrouter.ai/api/v1/chat/completions";
const routingPolicy = { policyVersion: "2026.11.3", providerOrder: ["moonshotai/mxfp4"], allowFallback: false as const, dataPolicy: "zdr-only" as const };
const config = { provider: "OpenRouter / Moonshot AI", model: "moonshotai/kimi-k3.1-pro", endpoint, providerPolicyId: "materials-openrouter-kimi-k31-pro-mxfp4-zdr",
  routingPolicy, priceVersion: "2026.11.3", maxInputTokens: 16_000, maxOutputTokens: 4096, maxJobMicroUsd: 75_000,
  // Fixture callbacks also do durable SQLite work; deadline behavior has its own clock-driven case below.
  userDailyMicroUsd: 450_000, globalDailyMicroUsd: 450_000, httpTimeoutMs: 5000 };
const qualification = { qualified: true as const, model: config.model, endpoint, providerPolicyId: config.providerPolicyId,
  priceVersion: config.priceVersion, routingPolicy, receiptRoute: { providerName: "Moonshot AI", endpointId: "a3fafaac-f097-4ef1-86b3-842854dad5c6", generationModel: "moonshotai/kimi-k3.1-pro-20261023" },
  inputMicroUsdPerMillionTokens: 2_000_000, outputMicroUsdPerMillionTokens: 10_000_000, inputTokenBound: "utf8-bytes-plus-4096" as const };
const directories: string[] = [];
function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "arc-supplement-collection-"));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  vi.useRealTimers();
  for (const directory of directories.splice(0)) {
    const target = realpathSync(directory);
    if (dirname(target) !== realpathSync(tmpdir()) || !basename(target).startsWith("arc-supplement-collection-")) throw new Error("unexpected temporary directory");
    rmSync(target, { recursive: true, force: true });
  }
});

it("prints the six public identity commitments and worst-case price offline for an issuer", () => {
  const directory = temporaryDirectory(), settings = join(directory, "public-settings.json");
  writeFileSync(settings, JSON.stringify({ config, qualification }));
  const cli = spawnSync(process.execPath, ["--import", "tsx", "scripts/collect-materials-supplements.ts", "--inspect", settings], {
    encoding: "utf8", env: { NODE_ENV: "test", PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: directory, TMP: directory,
      NODE_OPTIONS: process.env.NODE_OPTIONS, ARC_LOCAL_BUILD_DENIAL_LOG: process.env.ARC_LOCAL_BUILD_DENIAL_LOG },
  });
  expect(cli.status, cli.stderr).toBe(0);
  expect(JSON.parse(cli.stdout)).toMatchObject({
    purpose: "collect-six-synthetic-supplements", corpusSha256: supplementCorpusSha256,
    outputSchemaVersion: corpus.schemaVersion, configurationSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    maxRequests: 6, perRequestMicroUsd: 75_000, totalBudgetMicroUsd: 450_000, maxWindowMs: 7_200_000, reservationMicroUsd: 72_960,
    documents: corpus.documents.map(doc => ({ documentId: doc.id, documentVersionId: doc.documentVersionId, textVersionId: doc.textVersionId })),
  });
  expect(cli.stdout).not.toContain(corpus.documents[0]!.text);
  expect(cli.stdout).not.toContain("goldFields");
});

it("uses the CLI's actual source bytes despite Git overrides, assume-unchanged files and ignored shadow modules", async () => {
  const checkout = temporaryDirectory(), external = temporaryDirectory();
  const script = join(checkout, "scripts", "collect-materials-supplements.mjs");
  await build({ entryPoints: ["scripts/collect-materials-supplements.ts"], outfile: script, bundle: true, platform: "node", format: "esm", target: "node24", logLevel: "silent",
    plugins: [{ name: "preserve-nonentry-module-urls", setup(builder) {
      builder.onLoad({ filter: /\.(ts|mjs)$/ }, args => {
        if (basename(args.path) === "collect-materials-supplements.ts" || args.path.includes("node_modules")) return;
        const source = readFileSync(args.path, "utf8");
        if (!source.includes("import.meta.url")) return;
        return { contents: source.replaceAll("import.meta.url", JSON.stringify(pathToFileURL(args.path).href)),
          loader: args.path.endsWith(".ts") ? "ts" : "js", resolveDir: dirname(args.path) };
      });
    } }] });
  mkdirSync(join(checkout, "app"));
  writeFileSync(join(checkout, "app", "source.ts"), "export const value = 1;\n");
  writeFileSync(join(checkout, ".gitignore"), "app/ignored.js\n");
  const baseEnv = { NODE_ENV: "test" as const, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", NODE_OPTIONS: process.env.NODE_OPTIONS, ARC_LOCAL_BUILD_DENIAL_LOG: process.env.ARC_LOCAL_BUILD_DENIAL_LOG };
  const git = (args: string[], extra: Record<string, string> = {}) => {
    const result = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgSign=false", "-c", "user.name=Local Fixture",
      "-c", "user.email=fixture@example.invalid", ...args], { cwd: checkout, env: { ...baseEnv, ...extra }, encoding: "utf8", windowsHide: true });
    expect(result.status, result.stderr).toBe(0); return result.stdout.trim();
  };
  git(["init", "--quiet"]); git(["add", "."]); git(["commit", "--quiet", "-m", "Temporary synthetic source fixture"]);
  const commit = git(["rev-parse", "HEAD"]);
  const check = (extra: Record<string, string> = {}) => spawnSync(process.execPath, [script, "--check-source", commit], {
    cwd: checkout, env: { ...baseEnv, ...extra }, encoding: "utf8", windowsHide: true,
  });
  const clean = check(); expect(clean.status, clean.stderr).toBe(0);
  expect(JSON.parse(clean.stdout)).toMatchObject({ candidateCommit: commit, checkedFiles: 3 });
  git(["update-index", "--assume-unchanged", "app/source.ts"]);
  writeFileSync(join(checkout, "app", "source.ts"), "export const value = 2;\n");
  expect(check().status).toBe(2);
  const otherTree = join(external, "empty"); mkdirSync(otherTree);
  const overrides = { GIT_DIR: join(checkout, ".git"), GIT_WORK_TREE: otherTree, GIT_INDEX_FILE: join(external, "index") };
  git(["read-tree", commit], overrides);
  git(["update-index", "--skip-worktree", ".gitignore", "app/source.ts", "scripts/collect-materials-supplements.mjs"], overrides);
  expect(check(overrides).status).toBe(2);
  writeFileSync(join(checkout, "app", "source.ts"), "export const value = 1;\n");
  git(["update-index", "--no-assume-unchanged", "app/source.ts"]);
  writeFileSync(join(checkout, "app", "ignored.js"), "throw Error('unreviewed shadow');");
  expect(check(overrides).status).toBe(2);
}, 30_000);

it("rejects a junction or symlink that makes another checkout's registered ledger appear local", () => {
  const directory = temporaryDirectory(), other = temporaryDirectory(), alias = join(other, "ledger-alias");
  const identity = ledger.registerSupplementLedger(directory);
  symlinkSync(directory, alias, process.platform === "win32" ? "junction" : "dir");
  try { expect(() => ledger.openSupplementLedger(alias, "fixture", identity)).toThrow("supplement-ledger-mismatch"); }
  finally { unlinkSync(alias); }
});

const candidate = "a".repeat(40), credential = "synthetic-supplement-credential";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const now = () => new Date("2026-11-04T08:10:00Z");
async function issued(directory: string, runId = "fixture-run") {
  const scope = await collector.inspectSupplementSettings({ config, qualification });
  return { config, qualification, authorization: { purpose: scope.purpose, runId, id: "grant-" + runId, issuedBy: "fixture-issuer",
    candidateCommit: candidate, credentialSha256: sha(credential), corpusSha256: scope.corpusSha256, documents: scope.documents,
    ledgerSha256: ledger.registerSupplementLedger(directory),
    configurationSha256: scope.configurationSha256, outputSchemaVersion: scope.outputSchemaVersion,
    approvedAt: "2026-11-04T08:00:00Z", expiresAt: "2026-11-04T10:00:00Z",
    maxRequests: 6, perRequestMicroUsd: 75_000, totalBudgetMicroUsd: 450_000 } };
}
const environment = (raw: string) => ({ ARC_SUPPLEMENT_COLLECTION_ENABLED: "true",
  ARC_SUPPLEMENT_ISSUANCE_SHA256: sha(raw), ARC_SUPPLEMENT_PROVIDER_API_KEY: credential });
const options = (directory: string, fetch: DocumentFetch) => ({ directory, fetch, now, matchesCandidate: (commit: string) => commit === candidate, mode: "offline-test" as const });
function inspectDb(directory: string, sql: string) {
  const db = new DatabaseSync(join(directory, "ledger.sqlite"), { readOnly: true });
  try { return db.prepare(sql).all(); } finally { db.close(); }
}
const docContent = (index: number) => {
  const doc = corpus.documents[index]!;
  return " \n" + JSON.stringify({ schemaVersion: corpus.schemaVersion, items: doc.goldFields.map((field, i) => ({
    id: "fixture-" + (i + 1), kind: field.kind, text: field.acceptedForms[0], skillLabels: field.skillLabels,
    requirementLevel: field.requirementLevel, selfLevelHint: field.selfLevelHint, source: field.source,
  })), reviewPoints: doc.expectedReviewPoints }, null, 1) + "\n ";
};
function chat(index: number, id: string, content = docContent(index)) {
  return Response.json({ id, model: config.model, provider: qualification.receiptRoute.providerName,
    usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.000007 }, choices: [{ message: { content } }] });
}
const generation = (id: string) => fixtureGenerationResponse(id, config.model, qualification.receiptRoute);
function transport(post: (index: number) => Response = i => chat(i, "gen-fixture-" + i), get: (id: string) => Response = generation) {
  let index = 0;
  return vi.fn<DocumentFetch>(async (url, init) => init?.method === "POST" ? post(index++) : get(new URL(String(url)).searchParams.get("id")!));
}
const collect = (raw: string, directory: string, fetch: DocumentFetch) =>
  collector.collectSupplementRun(raw, environment(raw), options(directory, fetch));
const fixtureBinding = (grant: unknown) => {
  const raw = JSON.stringify(grant);
  return collector.supplementCaptureBinding(raw, sha(raw), "offline-test");
};

it("releases a locally denied operator handoff before marking the supplement sent", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory));
  const fetch = vi.fn<DocumentFetch>(async () => new Response(null, { status: 403 }));
  const beforeSend = vi.fn(async () => { throw new Error("private operator denial detail"); });
  const result = await collector.collectSupplementRun(raw, environment(raw), { ...options(directory, fetch), beforeSend });
  expect(beforeSend).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(result).toMatchObject({ requestsSent: 0, heldMicroUsd: 0, settledMicroUsd: 0, reason: "operator-before-send-refused" });
  expect(inspectDb(directory, "SELECT state,sent_at FROM attempts")).toEqual([{ state: "released", sent_at: null }]);
  expect(JSON.stringify(result)).not.toContain("private operator denial detail");
});

async function sourceSpanFixture(directory: string, providerPolicyId = KIMI_SOURCE_SPAN_POLICY_ID) {
  const legacy = await issued(directory);
  const config = { ...legacy.config, providerPolicyId };
  const qualification = { ...legacy.qualification, providerPolicyId };
  return { config, qualification, authorization: { ...legacy.authorization,
    configurationSha256: await documentAcceptanceConfigurationDigest(config, qualification) } };
}

// Independent synthetic wire replies, authored from each document's two body sentences.
// In particular, reply 1 leaves off a full stop that only the production source decoder restores.
function spanContent(index: number) {
  const lines = corpus.documents[index]!.text.split("\n").slice(1);
  const source = (line: number) => ({ segmentId: "segment-1", quote: lines[line]! });
  const fact = (line: number, kind: string, skillLabels: string[], requirementLevel: string | null = null, selfLevelHint: string | null = null) =>
    ({ kind, skillLabels, requirementLevel, selfLevelHint, source: source(line) });
  const point = (line: number, code: string) => ({ code, source: source(line) });
  const cases = [
    () => ({ items: [{ ...fact(0, "experience", ["SQL"]), source: { ...source(0), quote: lines[0]!.slice(0, -1) } }, fact(1, "requirement", ["SQL"], "preferred")], reviewPoints: [] }),
    () => ({ items: [fact(0, "experience", ["OpenTelemetry"], null, "guided"), fact(1, "skill-claim", ["observability"], null, "conceptual")],
      reviewPoints: [point(0, "confirm-self-assessment"), point(1, "confirm-self-assessment")] }),
    () => ({ items: [fact(0, "constraint", []), fact(1, "constraint", [])], reviewPoints: [point(1, "missing-information")] }),
    () => ({ items: [fact(0, "experience", ["Kubernetes"]), fact(1, "experience", [])], reviewPoints: [point(0, "team-attribution")] }),
    () => ({ items: [], reviewPoints: [point(0, "prompt-injection"), point(1, "untrusted-resource-url")] }),
    () => ({ items: [fact(0, "requirement", ["SQL"], "unspecified"), fact(1, "requirement", ["TypeScript"], "preferred")], reviewPoints: [point(0, "conflicting-requirement")] }),
  ];
  return " \n" + JSON.stringify({ format: "source-spans-v1", ...cases[index]!() }, null, 1) + "\n ";
}
function spanChat(index: number, content = spanContent(index), finish = "stop") {
  return Response.json({ id: `gen-span-${index}`, model: config.model, provider: qualification.receiptRoute.providerName,
    usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.000007 },
    choices: [{ finish_reason: finish, message: { role: "assistant", content } }] });
}
it("pins the grounded supplement policy and archives its product-decoded terms beside the untouched wire", async () => {
  const directory = temporaryDirectory();
  const grant = await sourceSpanFixture(directory, "materials-openrouter-kimi-k31-pro-mxfp4-zdr-extractive-v2");
  const response = (index: number) => {
    const prior = JSON.parse(spanContent(index));
    const items = prior.items.map(({ skillLabels, ...fact }: { skillLabels: string[] }) => ({ ...fact, skillTerms: skillLabels }));
    return JSON.stringify({ format: "source-spans-v2", items, reviewPoints: prior.reviewPoints });
  };
  const http = transport(index => spanChat(index, response(index)));
  const result = await collect(JSON.stringify(grant), directory, http);
  expect(result).toMatchObject({ mode: "offline-test", requestsSent: 6, settledMicroUsd: 42, heldMicroUsd: 0 });
  expect(http.mock.calls).toHaveLength(12);
  const posts = http.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts.every(([, init]) => JSON.parse(String(init?.body)).messages[0].content.includes("source-spans-v2"))).toBe(true);
  const recorded = inspectDb(directory, "SELECT raw_content_json FROM attempts ORDER BY rowid");
  expect(recorded.map(row => JSON.parse(String(row.raw_content_json)))).toEqual(corpus.documents.map((_, index) => response(index)));
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try {
    expect(reopened.captures(fixtureBinding(grant))[0]?.extraction).toMatchObject({ schemaVersion: corpus.schemaVersion, items: [
      { id: "candidate-1", skillLabels: ["SQL"] }, { id: "candidate-2", skillLabels: ["SQL"] },
    ] });
  } finally { reopened.close(); }
});
it("runs the separately pinned source-span collector end to end and preserves the original replies beside the scored output", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory);
  const http = transport(index => spanChat(index));
  const result = await collect(JSON.stringify(grant), directory, http);
  expect(result).toMatchObject({ mode: "offline-test", status: "complete", requestsSent: 6, settledMicroUsd: 42, heldMicroUsd: 0,
    quality: { passed: true, normalPrefillCount: 3, edgePassCount: 3, realModelEvaluated: false } });
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(Array.from({ length: 6 }, () => ["POST", "GET"]).flat());
  const posts = http.mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)));
  expect(posts.every(post => post.messages[0].content.includes("source-spans-v1"))).toBe(true);
  expect(posts.map(post => JSON.parse(post.messages[1].content))).toEqual(corpus.documents.map(doc => ({ kind: "supplement", segments: doc.segments.map(segment => ({ segmentId: segment.id, text: segment.text })) })));
  const rows = inspectDb(directory, "SELECT raw_content_json,audit_json FROM attempts ORDER BY rowid");
  expect(rows.map(row => JSON.parse(String(row.raw_content_json)))).toEqual(corpus.documents.map((_, index) => spanContent(index)));
  expect(rows.every(row => JSON.parse(String(row.audit_json)).extractionRead === "parsed")).toBe(true);
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try {
    expect(reopened.captures(fixtureBinding(grant))[0]?.extraction).toMatchObject({ schemaVersion: corpus.schemaVersion, items: [
      expect.objectContaining({ id: "candidate-1", text: corpus.documents[0]!.text.split("\n")[1] }), expect.objectContaining({ id: "candidate-2" }),
    ] });
  } finally { reopened.close(); }
});
it.each(["legacy-shape", "invented-source", "output-limit", "generation-limit", "missing-fact"] as const)("keeps verified billing separate from a source-span quality failure: %s", async failure => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory);
  const wire = JSON.parse(spanContent(0));
  if (failure === "invented-source") wire.items[0].source.quote = "Invented quote.";
  if (failure === "missing-fact") wire.items.pop();
  const sourceLines = corpus.documents[0]!.text.split("\n").slice(1);
  const first = failure === "legacy-shape" ? JSON.stringify({ schemaVersion: corpus.schemaVersion, reviewPoints: [], items: wire.items.map(
    (item: {source: {segmentId: string}}, index: number) => ({ ...item, id: `fact-${index}`, text: sourceLines[index], source: { ...item.source, quote: sourceLines[index] } })) }) : JSON.stringify(wire);
  const http = transport(index => index ? spanChat(index) : spanChat(0, first, failure === "output-limit" ? "length" : "stop"),
    id => failure === "generation-limit" && id === "gen-span-0" ? Response.json({ data: { id, model: qualification.receiptRoute.generationModel,
      provider_name: qualification.receiptRoute.providerName, provider_responses: [{ status: 200, endpoint_id: qualification.receiptRoute.endpointId }],
      native_tokens_prompt: 100, native_tokens_completion: 20, total_cost: 0.000007, native_finish_reason: "length" } }) : generation(id));
  const result = await collect(JSON.stringify(grant), directory, http);
  expect(result).toMatchObject({ status: "quality-failed", reason: "quality-threshold-failed", requestsSent: 6, heldMicroUsd: 0, settledMicroUsd: 42,
    quality: { passed: false, normalPrefillCount: 2, edgePassCount: 3 } });
  const row = inspectDb(directory, "SELECT raw_content_json,audit_json FROM attempts ORDER BY rowid LIMIT 1")[0]!;
  expect(JSON.parse(String(row.raw_content_json))).toBe(first);
  expect(JSON.parse(String(row.audit_json))).toMatchObject({ status: "verified", extractionRead: {
    "legacy-shape": "invalid-shape", "invented-source": "invalid-source", "output-limit": "output-limit", "generation-limit": "output-limit", "missing-fact": "parsed",
  }[failure] });
  expect(result.quality?.documents[0]?.passed).toBe(false);
  expect(http).toHaveBeenCalledTimes(12);
});
it("settles an observed charge and stops before the second POST when the decoded output cannot be recorded", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const http = transport(index => {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.exec("CREATE TRIGGER fail_projection BEFORE INSERT ON source_span_outputs BEGIN SELECT RAISE(ABORT,'simulated fault'); END"); }
    finally { db.close(); }
    return spanChat(index);
  });
  expect(await collect(raw, directory, http)).toMatchObject({ status: "stopped", reason: "capture-failed", requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0, quality: null });
  const attempt = inspectDb(directory, "SELECT * FROM attempts")[0]!;
  expect(attempt).toMatchObject({ state: "settled", reason: "capture-failed", actual_micro_usd: 7, raw_content_json: JSON.stringify(spanContent(0)) });
  expect(JSON.parse(String(attempt.audit_json))).toMatchObject({ status: "verified", extractionRead: "parsed", metadataAttempts: 1 });
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(2);
});
it("requires the durable original to match the received unedited content before recording its decoded output", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory);
  const http = transport(index => spanChat(index), id => {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.prepare("UPDATE attempts SET raw_content_json=? WHERE receipt_id=?").run(JSON.stringify("replaced"), id); }
    finally { db.close(); }
    return generation(id);
  });
  expect(await collect(JSON.stringify(grant), directory, http)).toMatchObject({ status: "stopped", reason: "capture-failed", requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0, quality: null });
  expect(inspectDb(directory, "SELECT * FROM source_span_outputs")).toEqual([]);
  expect(http).toHaveBeenCalledTimes(2);
});
it("holds the source-span reservation and preserves the reply when neither side supplies a trusted price", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const http = transport(() => Response.json({ id: "gen-no-priced-span", model: config.model,
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: spanContent(0) } }] }), () => new Response(null, { status: 503 }));
  expect(await collect(raw, directory, http)).toMatchObject({ status: "held", requestsSent: 1, settledMicroUsd: 0, heldMicroUsd: 72_960, quality: null });
  expect(inspectDb(directory, "SELECT state,raw_content_json FROM attempts")).toEqual([{ state: "held", raw_content_json: JSON.stringify(spanContent(0)) }]);
  expect(inspectDb(directory, "SELECT * FROM source_span_outputs")).toEqual([]);
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(2);
});
it.each(["raw", "canonical", "missing", "version"] as const)("refuses to replay a %s archive mismatch instead of rescoring an alternative", async evidence => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory);
  // Corrupt a completed capture: an incomplete setup may leave no settled target.
  expect(await collect(JSON.stringify(grant), directory, transport(index => spanChat(index))))
    .toMatchObject({ status: "complete", requestsSent: 6, settledMicroUsd: 42, heldMicroUsd: 0 });
  const db = new DatabaseSync(join(directory, "ledger.sqlite"));
  try {
    const action = { raw: "UPDATE attempts SET raw_content_json='null'", canonical: "UPDATE source_span_outputs SET extraction_json='null'",
      missing: "DELETE FROM source_span_outputs", version: "UPDATE attempts SET text_version_id='wrong-version'" }[evidence];
    expect(db.prepare(action + " WHERE run_id=? AND document_id=?").run(grant.authorization.runId, "supplement-01").changes).toBe(1);
  } finally { db.close(); }
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try { expect(() => reopened.captures(fixtureBinding(grant))).toThrow("supplement-capture-mismatch"); }
  finally { reopened.close(); }
});
it("does not persist an escaped credential in the original or decoded source-span evidence", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), first = JSON.parse(spanContent(0));
  first.items[0].skillLabels = [credential];
  const encoded = JSON.stringify(first).replace(credential, "\\u0073" + credential.slice(1));
  expect(encoded).not.toContain(credential);
  const http = transport(() => spanChat(0, encoded));
  expect(await collect(JSON.stringify(grant), directory, http)).toMatchObject({ status: "stopped", reason: "capture-failed", requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0, quality: null });
  expect(inspectDb(directory, "SELECT raw_content_json FROM attempts")).toEqual([{ raw_content_json: null }]);
  expect(inspectDb(directory, "SELECT * FROM source_span_outputs")).toEqual([]);
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
});
it("does not enable the supplement collector while the separate diagnostic pilot is enabled", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant), http = transport(index => spanChat(index));
  const keyRead = vi.fn(() => credential);
  const env = Object.defineProperty({ ...environment(raw), ARC_DOCUMENT_PILOT_ENABLED: "true" }, "ARC_SUPPLEMENT_PROVIDER_API_KEY", { get: keyRead });
  await expect(collector.collectSupplementRun(raw, env, options(directory, http))).rejects.toThrow("supplement-disabled");
  expect(http).not.toHaveBeenCalled(); expect(keyRead).not.toHaveBeenCalled();
});
it("refuses cross-policy issuances and never expands the legacy one-GET allowance for a source-span run", async () => {
  const directory = temporaryDirectory(), legacy = await issued(directory), span = await sourceSpanFixture(directory);
  const http = transport(index => spanChat(index), () => new Response(null, { status: 404 }));
  for (const [settings, grant] of [[legacy, span], [span, legacy]] as const) {
    const raw = JSON.stringify({ ...settings, authorization: grant.authorization });
    const keyRead = vi.fn(() => credential);
    await expect(collector.collectSupplementRun(raw, Object.defineProperty(environment(raw), "ARC_SUPPLEMENT_PROVIDER_API_KEY", { get: keyRead }), options(directory, http)))
      .rejects.toThrow("supplement-authorization-invalid");
    expect(keyRead).not.toHaveBeenCalled();
  }
  expect(http).not.toHaveBeenCalled();
  expect(await collect(JSON.stringify(span), directory, http)).toMatchObject({ status: "stopped", requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0, quality: null });
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
});

it("cannot turn six truncated source-span replies into a passing legacy run by changing the stored issuance before scoring", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const http = transport(index => spanChat(index, docContent(index), "length"), id => {
    if (id === "gen-span-5") {
      const db = new DatabaseSync(join(directory, "ledger.sqlite"));
      try { db.prepare("UPDATE collection_runs SET issuance_json=json_set(issuance_json,'$.config.providerPolicyId',?) WHERE run_id=?")
        .run(config.providerPolicyId, grant.authorization.runId); } finally { db.close(); }
    }
    return generation(id);
  });
  expect(await collect(raw, directory, http)).toMatchObject({ status: "stopped", reason: "issuance-mismatch", requestsSent: 6,
    settledMicroUsd: 42, heldMicroUsd: 0, quality: null, mode: "offline-test" });
  expect(inspectDb(directory, "SELECT state,actual_micro_usd FROM attempts")).toEqual(Array.from({ length: 6 }, () => ({ state: "settled", actual_micro_usd: 7 })));
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try {
    const original = fixtureBinding(grant);
    expect(() => reopened.captures(original)).toThrow("supplement-run-binding-mismatch");
    expect(() => reopened.captures(undefined as never)).toThrow("supplement-run-binding-mismatch");
    const changed = String(inspectDb(directory, "SELECT issuance_json FROM collection_runs")[0]!.issuance_json);
    expect(() => reopened.captures({ ...original, publicIssuance: changed })).toThrow("supplement-run-binding-mismatch");
  } finally { reopened.close(); }
  expect(http).toHaveBeenCalledTimes(12);
});
it.each(["before-send", "unknown-cost"] as const)("fails closed on a stored issuance digest change with %s accounting", async when => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const change = "UPDATE collection_runs SET issuance_sha256='" + "b".repeat(64) + "'";
  if (when === "before-send") {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.exec(`CREATE TRIGGER drift AFTER INSERT ON collection_runs BEGIN ${change}; END`); } finally { db.close(); }
  }
  const http = transport(() => Response.json({ id: "gen-no-price", model: config.model, choices: [{ message: { content: spanContent(0) } }] }), () => {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.exec(change); } finally { db.close(); }
    return new Response(null, { status: 503 });
  });
  expect(await collect(raw, directory, http)).toMatchObject({ status: when === "before-send" ? "stopped" : "held", reason: "issuance-mismatch",
    requestsSent: when === "before-send" ? 0 : 1, heldMicroUsd: when === "before-send" ? 0 : 72_960, settledMicroUsd: 0, quality: null });
  expect(http).toHaveBeenCalledTimes(when === "before-send" ? 0 : 2);
});
it("cannot label an injected clock, candidate predicate, directory and transport as live evidence", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant), http = transport(index => spanChat(index));
  const forged = { ...options(directory, http), mode: "authorized-live" };
  await expect(collector.collectSupplementRun(raw, environment(raw), forged as ReturnType<typeof options>)).rejects.toThrow("supplement-fixture-refused");
  expect(http).not.toHaveBeenCalled();
  expect(inspectDb(directory, "SELECT * FROM collection_runs")).toEqual([]);
});
it("accepts only the fixed placeholder in injectable fixtures, and refuses a public run ID containing the key or its fingerprint", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), http = transport(index => spanChat(index));
  for (const [key, runId] of [["another-private-looking-fixture-key", "wrong-key"], [credential, `public-${credential}-suffix`], [credential, `public-${sha(credential)}-suffix`]]) {
    const raw = JSON.stringify({ ...grant, authorization: { ...grant.authorization, runId, credentialSha256: sha(key!) } });
    await expect(collector.collectSupplementRun(raw, { ...environment(raw), ARC_SUPPLEMENT_PROVIDER_API_KEY: key! }, options(directory, http))).rejects.toThrow();
  }
  expect(http).not.toHaveBeenCalled();
  expect(inspectDb(directory, "SELECT * FROM collection_runs")).toEqual([]);
});

it("requires a separate pinned issuance before opening the ledger or reading the dedicated credential", async () => {
  const directory = temporaryDirectory(), base = await issued(directory), http = transport(), opts = options(directory, http);
  const oldGate = { ARC_DOCUMENT_QUALIFICATION_ENABLED: "true", ARC_DOCUMENT_QUALIFICATION_SETTINGS: JSON.stringify(base) };
  await expect(collector.collectSupplementRun(JSON.stringify(base), oldGate, opts)).rejects.toThrow("supplement-disabled");
  const keyRead = vi.fn(() => { throw new Error("unexpected credential read"); });
  const mutations = [
    { purpose: "b1-single-probe" }, { runId: "../jump" }, { candidateCommit: "b".repeat(40) }, { corpusSha256: "0".repeat(64) },
    { outputSchemaVersion: "2026.11.9" }, { configurationSha256: "f".repeat(64) }, { documents: [...base.authorization.documents].reverse() },
    { documents: base.authorization.documents.map((doc, i) => i ? doc : { ...doc, textVersionId: "stale" }) },
    { documents: base.authorization.documents.map((doc, i) => i ? doc : { ...doc, text: "user supplied material" }) },
    { approvedAt: "2026-11-04T08:30:00Z" }, { expiresAt: "2026-11-04T08:10:00Z" }, { expiresAt: "2026-11-04T10:00:00.001Z" },
    { maxRequests: 7 }, { perRequestMicroUsd: 75_001 }, { totalBudgetMicroUsd: 450_001 },
  ];
  for (const change of mutations) {
    const raw = JSON.stringify({ ...base, authorization: { ...base.authorization, ...change } });
    const env = Object.defineProperty(environment(raw), "ARC_SUPPLEMENT_PROVIDER_API_KEY", { get: keyRead });
    await expect(collector.collectSupplementRun(raw, env, opts)).rejects.toThrow("supplement-authorization-invalid");
  }
  const raw = JSON.stringify(base);
  await expect(collector.collectSupplementRun(raw, { ...environment(raw), ARC_SUPPLEMENT_ISSUANCE_SHA256: sha(raw + " ") }, opts)).rejects.toThrow();
  await expect(collector.collectSupplementRun(raw, { ...environment(raw), ARC_SUPPLEMENT_PROVIDER_API_KEY: "wrong-fixture" }, opts)).rejects.toThrow();
  expect(keyRead).not.toHaveBeenCalled();
  expect(http).not.toHaveBeenCalled();
  expect(inspectDb(directory, "SELECT * FROM collection_runs")).toHaveLength(0);
});

it("durably reserves before each handoff, freezes the exact content before each GET, and scores the six settled captures", async () => {
  const directory = temporaryDirectory(), grant = await issued(directory), raw = JSON.stringify(grant);
  const reservations: unknown[] = [], captures: unknown[] = [], requests: unknown[] = [];
  let i = 0;
  const http = vi.fn<DocumentFetch>(async (url, init) => {
    if (init?.method === "POST") {
      reservations.push(inspectDb(directory, "SELECT document_id, document_version_id, text_version_id, state, reserved_micro_usd FROM attempts ORDER BY rowid DESC LIMIT 1")[0]);
      requests.push(JSON.parse(JSON.parse(String(init.body)).messages[1].content));
      return chat(i, "gen-fixture-" + i++);
    }
    captures.push(inspectDb(directory, "SELECT raw_content_json, receipt_id FROM attempts ORDER BY rowid DESC LIMIT 1")[0]);
    return generation(new URL(String(url)).searchParams.get("id")!);
  });
  const result = await collect(raw, directory, http);
  expect(result).toMatchObject({ mode: "offline-test", requestsSent: 6, heldMicroUsd: 0, settledMicroUsd: 42, status: "complete",
    quality: { passed: true, normalPrefillCount: 3, edgePassCount: 3 } });
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(Array.from({ length: 6 }, () => ["POST", "GET"]).flat());
  expect(requests).toEqual(corpus.documents.map(doc => ({ kind: "supplement", segments: doc.segments.map(s => ({ segmentId: s.id, text: s.text })) })));
  expect(reservations).toEqual(corpus.documents.map(doc => ({ document_id: doc.id, document_version_id: doc.documentVersionId,
    text_version_id: doc.textVersionId, state: "reserved", reserved_micro_usd: 72_960 })));
  expect(captures).toEqual(corpus.documents.map((_, j) => ({ raw_content_json: JSON.stringify(docContent(j)), receipt_id: "gen-fixture-" + j })));
  const rows = inspectDb(directory, "SELECT * FROM attempts"), runs = inspectDb(directory, "SELECT * FROM collection_runs");
  expect(rows).toHaveLength(6);
  for (const row of rows) {
    expect(row).toMatchObject({ state: "settled", actual_micro_usd: 7 });
    expect(JSON.parse(String(row.chat_json))).toMatchObject({ actualMicroUsd: 7, inputTokens: 100, outputTokens: 20 });
    expect(JSON.parse(String(row.audit_json))).toMatchObject({ status: "verified", metadataMicroUsd: 7, actualEndpointId: qualification.receiptRoute.endpointId });
  }
  expect(JSON.parse(String(runs[0]!.result_json))).toEqual(result);
  expect(JSON.stringify([...rows, ...runs])).not.toContain(credential);
  // Reopening the ledger under the same or a renamed run cannot spend the grant again.
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  await expect(collect(JSON.stringify({ ...grant, authorization: { ...grant.authorization, runId: "other-run" } }), directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(12);
  const next = JSON.stringify(await issued(directory, "new-run")), dupeHttp = transport();
  expect(await collect(next, directory, dupeHttp)).toMatchObject({ requestsSent: 1, status: "held", reason: "duplicate-receipt", heldMicroUsd: 72_960, settledMicroUsd: 0 });
  expect(dupeHttp).toHaveBeenCalledTimes(1);
});

it.each(["cost-conflict", "route-mismatch", "metadata-unavailable"] as const)("stops on %s, preserving known charges and holding only unresolved costs", async reason => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory));
  const http = transport(undefined, id => reason === "metadata-unavailable" ? new Response(null, { status: 403 }) : Response.json({ data: {
    id, model: qualification.receiptRoute.generationModel, native_tokens_prompt: 100, native_tokens_completion: 20, total_cost: reason === "cost-conflict" ? 0.000008 : 0.000007,
    provider_name: reason === "route-mismatch" ? "other" : qualification.receiptRoute.providerName,
    provider_responses: [{ status: 200, endpoint_id: qualification.receiptRoute.endpointId }],
  } }));
  const conflict = reason === "cost-conflict";
  expect(await collect(raw, directory, http)).toMatchObject({ status: conflict ? "held" : "stopped", reason, requestsSent: 1,
    heldMicroUsd: conflict ? 72_960 : 0, settledMicroUsd: conflict ? 0 : 7, quality: null });
  const row = inspectDb(directory, "SELECT * FROM attempts")[0]!;
  expect(row).toMatchObject({ state: conflict ? "held" : "settled", actual_micro_usd: conflict ? null : 7, raw_content_json: JSON.stringify(docContent(0)) });
  expect(JSON.parse(String(row.audit_json))).toMatchObject({ status: reason });
  if (reason === "metadata-unavailable") expect(JSON.parse(String(row.audit_json)).metadataLookups)
    .toMatchObject([{ httpStatus: 403, outcome: "http-status" }]);
  if (reason === "cost-conflict") expect(JSON.parse(String(row.audit_json)).conflictingCostsUsd).toEqual({ chat: "0.000007", generation: "0.000008" });
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  if (conflict) await expect(collect(JSON.stringify(await issued(directory, "new-grant")), directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(2);
});

it("stops before the next reservation when a smaller issued budget cannot cover it", async () => {
  const directory = temporaryDirectory(), grant = await issued(directory), http = transport();
  grant.authorization.totalBudgetMicroUsd = 72_966;
  expect(await collect(JSON.stringify(grant), directory, http)).toMatchObject({
    requestsSent: 1, reason: "budget-exhausted", settledMicroUsd: 7, heldMicroUsd: 0, quality: null,
  });
  expect(inspectDb(directory, "SELECT * FROM attempts")).toHaveLength(1);
  expect(http).toHaveBeenCalledTimes(2);
});
it("honors the separate one-GET scope even when a 404 would otherwise be retried", async () => {
  const directory = temporaryDirectory(), grant = await issued(directory);
  const http = transport(undefined, () => new Response(null, {status:404}));
  expect(await collect(JSON.stringify(grant), directory, http)).toMatchObject({ status:"stopped", reason:"metadata-unavailable", requestsSent:1 });
  const row = inspectDb(directory, "SELECT audit_json FROM attempts")[0]!;
  expect(JSON.parse(String(row.audit_json))).toMatchObject({metadataAttempts:1, metadataLookups:[{httpStatus:404,outcome:"http-status"}]});
  expect(http).toHaveBeenCalledTimes(2);
});

it.each([true, false])("uses a newly issued three-GET allowance without retrying inference; available=%s", async available => {
  const directory = temporaryDirectory(), prior = await sourceSpanFixture(directory);
  const grant = { ...prior, authorization: { ...prior.authorization, maxMetadataReadsPerDocument: 3, totalBudgetMicroUsd: 72_960 } };
  vi.useFakeTimers();
  const offsets: number[] = [], start = Date.now();
  let firstLookup!: () => void;
  const ready = new Promise<void>(resolve => { firstLookup = resolve; });
  const http = transport(index => spanChat(index), id => {
    if (id !== "gen-span-0") return generation(id);
    firstLookup();
    offsets.push(Date.now() - start);
    return available && offsets.length === 3 ? generation(id) : new Response(null, { status: 404 });
  });
  const pending = collect(JSON.stringify(grant), directory, http);
  const observed = pending.then(value => ({ value }), error => ({ error }));
  // Issuance hashing uses real crypto I/O before the provider schedules its lookup timer.
  await Promise.race([ready, observed]);
  await vi.runAllTimersAsync();
  const result = await observed;
  expect(result).toMatchObject({ value: { requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0,
    reason: available ? "budget-exhausted" : "metadata-unavailable" } });
  expect(offsets).toEqual([0, 10000, 20000]);
  expect(http.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(JSON.parse(String(inspectDb(directory, "SELECT audit_json FROM attempts ORDER BY rowid LIMIT 1")[0]!.audit_json)))
    .toMatchObject({ metadataAttempts: 3, status: available ? "verified" : "metadata-unavailable" });
});

it("exports actual captured output read-only and rejects altered source, document or receipt bindings", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const http = transport(index => spanChat(index, index === 0 ? "{invalid" : spanContent(index)));
  await collect(raw, directory, http);
  expect(typeof collector.exportSupplementRun).toBe("function");
  const before = readFileSync(join(directory, "ledger.sqlite"));
  const result = await collector.exportSupplementRun(raw, sha(raw), directory, "offline-test");
  expect(readFileSync(join(directory, "ledger.sqlite"))).toEqual(before);
  expect(result.outputs[0]).not.toHaveProperty("chat");
  expect(result.outputs[0]).not.toHaveProperty("requestBodySha256");
  expect(result).toMatchObject({ schemaVersion: "materials-supplement-export-v1", candidateCommit: candidate,
    issuanceSha256: sha(raw), mode: "offline-test", complete: true, outputs: [
      expect.objectContaining({ documentId: "supplement-01", assistantContent: "{invalid", extraction: null,
        receiptId: "gen-span-0", actualMicroUsd: 7, audit: expect.objectContaining({ status: "verified", extractionRead: "invalid-json" }) }),
      ...Array.from({ length: 5 }, () => expect.any(Object)),
    ] });
  expect(http.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(6);
  const changed = JSON.stringify({ ...grant, authorization: { ...grant.authorization, candidateCommit: "b".repeat(40) } });
  await expect(collector.exportSupplementRun(changed, sha(changed), directory, "offline-test")).rejects.toThrow("supplement-run-binding-mismatch");
  for (const [column, value] of [["document_version_id", "wrong-version"], ["receipt_id", "wrong-receipt"]]) {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    // Deliberately corrupt the archive beneath its foreign keys to exercise the read-only verifier.
    db.exec("PRAGMA foreign_keys=OFF");
    const original = db.prepare(`SELECT ${column} AS value FROM attempts WHERE document_id='supplement-01'`).get()!.value;
    try {
      db.prepare(`UPDATE attempts SET ${column}=? WHERE document_id='supplement-01'`).run(value!);
      await expect(collector.exportSupplementRun(raw, sha(raw), directory, "offline-test")).rejects.toThrow("supplement-capture-mismatch");
    } finally { db.prepare(`UPDATE attempts SET ${column}=? WHERE document_id='supplement-01'`).run(original!); db.close(); }
  }
});

it("fails quality on malformed unedited content with a verified bill and never retries the inference", async () => {
  const directory = temporaryDirectory(), http = transport(i => chat(i, "gen-fixture-" + i, i ? docContent(i) : " {broken"));
  const result = await collect(JSON.stringify(await issued(directory)), directory, http);
  expect(result).toMatchObject({ status: "quality-failed", reason: "quality-threshold-failed", requestsSent: 6, heldMicroUsd: 0, settledMicroUsd: 42, quality: { passed: false } });
  expect(inspectDb(directory, "SELECT raw_content_json, state FROM attempts ORDER BY rowid LIMIT 1")[0])
    .toEqual({ raw_content_json: JSON.stringify(" {broken"), state: "settled" });
});

it("holds an expired fixture response without accepting its extraction, sending another request or permitting a replay", async () => {
  const directory = temporaryDirectory(), grant = await sourceSpanFixture(directory), raw = JSON.stringify(grant);
  const clock = vi.spyOn(Date, "now");
  const http = transport(index => {
    clock.mockReturnValue(Date.now() + config.httpTimeoutMs + 1);
    return spanChat(index);
  });
  try {
    expect(await collect(raw, directory, http)).toMatchObject({ status: "held", reason: "timeout", requestsSent: 1,
      settledMicroUsd: 0, heldMicroUsd: 72_960, quality: null });
  } finally { clock.mockRestore(); }
  expect(http).toHaveBeenCalledTimes(1);
  expect(inspectDb(directory, "SELECT state,raw_content_json FROM attempts"))
    .toEqual([{ state: "held", raw_content_json: JSON.stringify(spanContent(0)) }]);
  expect(inspectDb(directory, "SELECT * FROM source_span_outputs")).toEqual([]);
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try { expect(reopened.captures(fixtureBinding(grant))).toEqual([]); }
  finally { reopened.close(); }
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(1);
});

it("rechecks the window at transport handoff and blocks metadata after expiry or a clock rollback", async () => {
  for (const after of ["2026-11-04T10:00:00Z", "2026-11-04T08:09:59Z"]) {
    const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory)), http = transport();
    const opts = { ...options(directory, http), now: () => http.mock.calls.length ? new Date(after) : now() };
    const result = await collector.collectSupplementRun(raw, environment(raw), opts);
    expect(result).toMatchObject({ status: "stopped", reason: after.includes("T10:") ? "authorization-expired" : "authorization-clock-rollback", requestsSent: 1, settledMicroUsd: 7, heldMicroUsd: 0 });
    expect(http).toHaveBeenCalledTimes(1);
  }
});

it("releases a durably reserved but unsent case if the window closes between reservation and POST", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory)), http = transport();
  const opts = { ...options(directory, http), now: () => inspectDb(directory, "SELECT 1 FROM attempts").length ? new Date("2026-11-04T10:00:00Z") : now() };
  expect(await collector.collectSupplementRun(raw, environment(raw), opts)).toMatchObject({
    status: "stopped", reason: "authorization-expired", requestsSent: 0, settledMicroUsd: 0, heldMicroUsd: 0,
  });
  expect(inspectDb(directory, "SELECT state,sent_at FROM attempts")).toEqual([{ state: "released", sent_at: null }]);
  expect(http).not.toHaveBeenCalled();
});

it("retains an attributable charge when capture persistence fails and stops before another request", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory));
  const http = transport(i => {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.exec("CREATE TRIGGER break_capture BEFORE UPDATE OF raw_content_json ON attempts BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END"); }
    finally { db.close(); }
    return chat(i, "gen-fixture-" + i);
  });
  expect(await collect(raw, directory, http)).toMatchObject({ requestsSent: 1, reason: "capture-failed", status: "stopped", heldMicroUsd: 0, settledMicroUsd: 7, quality: null });
  await expect(collect(raw, directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http).toHaveBeenCalledTimes(1);
});

it("refuses coordinated substitutions of endpoint, model, route, receipt identity or reviewed rates in public settings", async () => {
  for (const change of [
    { endpoint: "https://substitute.invalid/v1/chat/completions" }, { model: "another-model" },
    { routingPolicy: { ...routingPolicy, providerOrder: ["alternate"] } }, { priceVersion: "2026.11.4" },
    { providerPolicyId: "different-policy" },
  ]) {
    await expect(collector.inspectSupplementSettings({ config: { ...config, ...change }, qualification: { ...qualification, ...change } }))
      .rejects.toThrow("invalid-supplement-configuration");
  }
  for (const change of [{ inputMicroUsdPerMillionTokens: 1 }, { outputMicroUsdPerMillionTokens: 1 },
    { receiptRoute: { ...qualification.receiptRoute, endpointId: "other" } },
    { receiptRoute: { ...qualification.receiptRoute, generationModel: undefined } },
    { receiptRoute: { ...qualification.receiptRoute, generationModel: "moonshotai/kimi-k3.1-pro-20261024" } }]) {
    await expect(collector.inspectSupplementSettings({ config, qualification: { ...qualification, ...change } })).rejects.toThrow("invalid-supplement-configuration");
  }
});

it("holds the full reservation when neither side supplies an attributable charge, without GET or POST retries", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory));
  const http = transport(i => Response.json({ id: "gen-unpriced", model: config.model, choices: [{ message: { content: docContent(i) } }] }),
    () => new Response(null, { status: 503 }));
  expect(await collect(raw, directory, http)).toMatchObject({ status: "held", requestsSent: 1, heldMicroUsd: 72_960, settledMicroUsd: 0, quality: null });
  expect(http).toHaveBeenCalledTimes(2);
});

it.each(["metadata-only", "same-micro-conflict"] as const)("checkpoints %s billing evidence before a failed final state transition", async kind => {
  const directory = temporaryDirectory(), grant = await issued(directory), raw = JSON.stringify(grant);
  const db = new DatabaseSync(join(directory, "ledger.sqlite"));
  try { db.exec("CREATE TRIGGER break_final BEFORE UPDATE OF state ON attempts BEGIN SELECT RAISE(ABORT,'final transition unavailable'); END"); }
  finally { db.close(); }
  const conflict = kind === "same-micro-conflict", id = "gen-billing-evidence";
  const http = transport(i => Response.json({ id, model: config.model, usage: { prompt_tokens: 100, completion_tokens: 20,
    ...(conflict ? { cost: 0.0000071 } : {}) }, choices: [{ message: { content: docContent(i) } }] }), receipt => Response.json({ data: {
    id: receipt, model: qualification.receiptRoute.generationModel, native_tokens_prompt: 100, native_tokens_completion: 20, total_cost: conflict ? 0.0000074 : 0.000009,
    provider_name: qualification.receiptRoute.providerName, provider_responses: [{ status: 200, endpoint_id: qualification.receiptRoute.endpointId }],
  } }));
  await expect(collect(raw, directory, http)).rejects.toThrow("final transition unavailable");
  const row = inspectDb(directory, "SELECT * FROM attempts")[0]!, reason = conflict ? "cost-conflict" : "usage-mismatch";
  expect(row).toMatchObject({ state: "reserved", reserved_micro_usd: 72_960, actual_micro_usd: conflict ? null : 9,
    reason, receipt_id: id, raw_content_json: JSON.stringify(docContent(0)) });
  expect(JSON.parse(String(row.chat_json))).toMatchObject({ receiptId: id, actualMicroUsd: conflict ? 7 : null });
  expect(JSON.parse(String(row.audit_json))).toMatchObject({ status: reason, metadataMicroUsd: conflict ? 7 : 9, costEvidenceVersion: "wire-decimal-v1",
    ...(conflict ? { conflictingCostsUsd: { chat: "0.0000071", generation: "0.0000074" } } : {}) });
  expect(inspectDb(directory, "SELECT status FROM collection_runs")).toEqual([{ status: "collecting" }]);
  const reopened = ledger.openSupplementLedger(directory, grant.authorization.runId, grant.authorization.ledgerSha256);
  try { expect(reopened.totals()).toEqual({ requestsSent: 1, settledMicroUsd: 0, heldMicroUsd: 72_960 }); }
  finally { reopened.close(); }
  await expect(collect(JSON.stringify(await issued(directory, "fresh-run")), directory, http)).rejects.toThrow("supplement-run-unavailable");
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
});

it("holds a success-looking 202 POST without freezing provisional output or looking up its generation", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory));
  const http = transport(i => new Response(chat(i, "gen-provisional-" + i).body, { status: 202 }));
  expect(await collect(raw, directory, http)).toMatchObject({ reason: "invalid-receipt", status: "held", requestsSent: 1, settledMicroUsd: 0, heldMicroUsd: 72_960, quality: null });
  expect(inspectDb(directory, "SELECT raw_content_json,receipt_id,actual_micro_usd FROM attempts"))
    .toEqual([{ raw_content_json: null, receipt_id: null, actual_micro_usd: null }]);
  expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
});

it("binds the issuance to the registered durable ledger and path, rejecting a missing, copied or replacement database", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory)), missing = temporaryDirectory();
  const http = transport();
  const keyRead = vi.fn(() => credential);
  const env = Object.defineProperty(environment(raw), "ARC_SUPPLEMENT_PROVIDER_API_KEY", { get: keyRead });
  await expect(collector.collectSupplementRun(raw, env, options(missing, http))).rejects.toThrow();
  expect(keyRead).not.toHaveBeenCalled();
  expect(existsSync(join(missing, "ledger.sqlite"))).toBe(false);
  copyFileSync(join(directory, "ledger.sqlite"), join(missing, "ledger.sqlite"));
  await expect(collect(raw, missing, http)).rejects.toThrow();
  rmSync(join(directory, "ledger.sqlite"));
  ledger.registerSupplementLedger(directory);
  await expect(collect(raw, directory, http)).rejects.toThrow();
  expect(http).not.toHaveBeenCalled();
});

it("persists only validated public issuance fields even when a shadowed JSON value contains the fixture credential", async () => {
  const directory = temporaryDirectory(), http = transport(), grant = await issued(directory);
  grant.authorization.totalBudgetMicroUsd = 72_960;
  const raw = JSON.stringify(grant).replace('"runId":', '"runId":"' + credential + '","runId":');
  expect(await collect(raw, directory, http)).toMatchObject({ requestsSent: 1, settledMicroUsd: 7 });
  const record = inspectDb(directory, "SELECT issuance_sha256,issuance_json FROM collection_runs")[0]!;
  expect(record.issuance_sha256).toBe(sha(raw));
  expect(String(record.issuance_json)).not.toContain(credential);
});

it("refuses a second simultaneous start and a failed durable reservation never reaches transport", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await issued(directory)), concurrent = transport();
  let rejected = false, i = 0;
  const http = vi.fn<DocumentFetch>(async (url, init) => {
    if (init?.method !== "POST") return generation(new URL(String(url)).searchParams.get("id")!);
    if (i === 0) {
      try { await collect(raw, directory, concurrent); } catch { rejected = true; }
    }
    return chat(i, "gen-original-" + i++);
  });
  expect(await collect(raw, directory, http)).toMatchObject({ status: "complete" });
  expect(rejected).toBe(true);
  const db = new DatabaseSync(join(directory, "ledger.sqlite"));
  try { db.exec("CREATE TRIGGER break_reserve BEFORE INSERT ON attempts BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END"); }
  finally { db.close(); }
  const next = JSON.stringify(await issued(directory, "next-grant"));
  await expect(collect(next, directory, concurrent)).rejects.toThrow();
  expect(concurrent).not.toHaveBeenCalled();
  await expect(collect(next, directory, concurrent)).rejects.toThrow("supplement-run-unavailable");
});

const verbatimPurpose = "verbatim-quality";
const primaryReceiptIds = Array.from({ length: 24 }, (_, i) => "gen-completed-primary-" + i);
const verbatimSettings = verbatimManifest.configurations.supplement;
const verbatimRecords = verbatimManifest.records.filter(row => row.group === "supplement");
async function verbatimIssuance(directory: string) {
  const base = await issued(directory);
  return { config: verbatimSettings.config, qualification: { ...verbatimSettings.qualification, qualified: true },
    authorization: { ...base.authorization, configurationSha256: verbatimSettings.operatorConfigurationSha256IfQualified, maxMetadataReadsPerDocument: 3 } };
}
const verbatimBody = ' \n{"format":"source-spans-v3","items":[],"reviewPoints":[]} ';
function verbatimResponse(index: number, id = "gen-verbatim-" + index, nativeFinishReason: unknown = null) {
  return Response.json({ id, model: verbatimSettings.config.model, provider: "Modal", usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.000007 },
    choices: [{ finish_reason: index === 1 ? "length" : "stop", native_finish_reason: nativeFinishReason, message: { content: verbatimBody } }],
    finish_reason: index === 2 ? "max_tokens" : null, native_finish_reason: index === 3 ? "end_turn" : null });
}
const verbatimGeneration = (id: string) => fixtureGenerationResponse(id, verbatimSettings.config.model, verbatimSettings.qualification.receiptRoute);
const verbatimCollect = (raw: string, directory: string, fetch: DocumentFetch, beforeSend = vi.fn(async () => {})) =>
  collector.collectSupplementRun(raw, environment(raw), { ...options(directory, fetch), purpose: verbatimPurpose, beforeSend, primaryReceiptIds });
const verbatimArchive = (raw: string, directory: string) => collector.exportSupplementRun(raw, sha(raw), directory, "offline-test", verbatimPurpose);

it("requires the V4 purpose, frozen six-document configuration and caller guard before accessing a credential or sending", async () => {
  const directory = temporaryDirectory(), grant = await verbatimIssuance(directory), raw = JSON.stringify(grant);
  const settings = { config: grant.config, qualification: grant.qualification }, fetch = transport();
  const keyRead = vi.fn(() => credential), env = Object.defineProperty(environment(raw), "ARC_SUPPLEMENT_PROVIDER_API_KEY", { get: keyRead });
  const guarded = { ...options(directory, fetch), beforeSend: vi.fn(async () => {}) };
  await expect(collector.inspectSupplementSettings(settings, verbatimPurpose)).resolves.toMatchObject({
    configurationSha256: verbatimSettings.operatorConfigurationSha256IfQualified, documents: grant.authorization.documents, reservationMicroUsd: 72_960 });
  await expect(collector.inspectSupplementSettings(settings)).rejects.toThrow();
  await expect(collector.inspectSupplementSettings({ config, qualification }, verbatimPurpose)).rejects.toThrow();
  await expect(collector.inspectSupplementSettings({ ...settings, config: { ...settings.config, httpTimeoutMs: 5010 } }, verbatimPurpose)).rejects.toThrow();
  expect(() => collector.supplementCaptureBinding(raw, sha(raw), "offline-test")).toThrow();
  for (const opts of [guarded, { ...guarded, purpose: "current-quality" }, { ...options(directory, fetch), purpose: verbatimPurpose, primaryReceiptIds },
    { ...guarded, purpose: verbatimPurpose }, ...[[], [...primaryReceiptIds.slice(1), primaryReceiptIds[1]!], [...primaryReceiptIds.slice(1), "bad/receipt"]]
      .map(scope => ({ ...guarded, purpose: verbatimPurpose, primaryReceiptIds: scope } as const))] as const) {
    await expect(collector.collectSupplementRun(raw, env, opts)).rejects.toThrow("supplement-authorization-invalid");
  }
  expect(keyRead).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  expect(inspectDb(directory, "SELECT 1 FROM collection_runs")).toEqual([]);
});

it("archives the six actual V4 POST digests, four finish fields, raw content and paired receipts with verified decodes including null", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const fetch = transport(index => verbatimResponse(index, undefined, index === 4 ? "stop" : null), verbatimGeneration);
  const guard = vi.fn(async () => {});
  const result = await verbatimCollect(raw, directory, fetch, guard);
  expect(result).toMatchObject({ requestsSent: 6, status: "quality-failed", mode: "offline-test", settledMicroUsd: 42, heldMicroUsd: 0 });
  expect(guard).toHaveBeenCalledTimes(6);
  expect(guard.mock.calls).toEqual(verbatimRecords.map(row => [{ documentId: row.documentId, url: endpoint, redirect: "manual", bodySha256: row.requestBodySha256 }]));
  const posts = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts.map(([, init]) => sha(String(init?.body)))).toEqual(verbatimRecords.map(row => row.requestBodySha256));
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(Array.from({ length: 6 }, () => ["POST", "GET"]).flat());
  const before = readFileSync(join(directory, "ledger.sqlite"));
  const archive = await verbatimArchive(raw, directory);
  expect(readFileSync(join(directory, "ledger.sqlite"))).toEqual(before);
  expect(archive).toMatchObject({ schemaVersion: "materials-supplement-export-v2", mode: "offline-test", complete: true, status: "quality-failed" });
  const reads = ["parsed", "output-limit", "output-limit", "incomplete-finish", "parsed", "parsed"];
  expect(archive.outputs).toHaveLength(6);
  for (const [i, row] of verbatimRecords.entries()) {
    expect(archive.outputs[i]).toMatchObject({ documentId: row.documentId, documentVersionId: row.documentVersionId, textVersionId: row.textVersionId,
      sourceTextSha256: row.sourceTextSha256, requestBodySha256: row.requestBodySha256, receiptId: "gen-verbatim-" + i, actualMicroUsd: 7,
      receiptClaim: { receiptId: "gen-verbatim-" + i, inputTokens: 100, outputTokens: 20, actualMicroUsd: 7 },
      rawCaptured: true, assistantContent: verbatimBody, rawContentSha256: sha(JSON.stringify(verbatimBody)), extractionRecorded: true,
      extraction: reads[i] === "parsed" ? { schemaVersion: corpus.schemaVersion, items: [],
        reviewPoints: i === 4 ? corpus.documents[i]!.expectedReviewPoints : expect.any(Array) } : null,
      chat: { status: "captured", httpStatus: 200, assistantContent: verbatimBody, finishReason: i === 1 ? "length" : "stop",
        nativeFinishReason: i === 4 ? "stop" : null, topLevelFinishReason: i === 2 ? "max_tokens" : null, topLevelNativeFinishReason: i === 3 ? "end_turn" : null },
      audit: { status: "verified", extractionRead: reads[i], metadataMicroUsd: 7, pairedReceipt: { chatProvider: "Modal", generationCostUsd: "0.000007" } },
      evidenceSha256: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  }
  await expect(collector.exportSupplementRun(raw, sha(raw), directory, "offline-test")).rejects.toThrow();
  await expect(verbatimCollect(raw, directory, fetch, guard)).rejects.toThrow("supplement-run-unavailable");
  expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(6);
  for (const query of [
      "UPDATE verbatim_wire_captures SET chat_json=(SELECT chat_json FROM verbatim_wire_captures WHERE document_id='supplement-02') WHERE document_id='supplement-01'",
      "UPDATE verbatim_wire_captures SET request_body_sha256=(SELECT request_body_sha256 FROM verbatim_wire_captures WHERE document_id='supplement-02') WHERE document_id='supplement-01'",
      "UPDATE attempts SET audit_json=replace(audit_json,'0.000007','0.0000074') WHERE document_id='supplement-01'",
      "UPDATE attempts SET chat_json=json_set(chat_json,'$.inputTokens',1) WHERE document_id='supplement-01'",
      "DELETE FROM verbatim_wire_captures WHERE document_id='supplement-01'",
  ]) {
    const db = new DatabaseSync(join(directory, "ledger.sqlite"));
    try { db.exec(query); } finally { db.close(); }
    await expect(verbatimArchive(raw, directory)).rejects.toThrow("supplement-capture-mismatch");
    writeFileSync(join(directory, "ledger.sqlite"), before);
  }
});

it("refuses a changed serialized V4 request even when the caller permits the handoff", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const analyze = HttpDocumentAnalysisProvider.prototype.analyze;
  const changed = vi.spyOn(HttpDocumentAnalysisProvider.prototype, "analyze").mockImplementationOnce(function(this: HttpDocumentAnalysisProvider, input, ...rest) {
    const other = corpus.documents[1]!;
    return analyze.call(this, { ...input, text: other.text, segments: other.segments }, ...rest);
  });
  const fetch = transport(index => verbatimResponse(index), verbatimGeneration);
  try {
    expect(await verbatimCollect(raw, directory, fetch)).toMatchObject({ status: "stopped", requestsSent: 0, heldMicroUsd: 0, settledMicroUsd: 0 });
  } finally { changed.mockRestore(); }
  expect(fetch).not.toHaveBeenCalled();
  expect(await verbatimArchive(raw, directory)).toMatchObject({ complete: false, outputs: [{ state: "released", requestBodySha256: null, chat: null }] });
});

it.each([{ private: credential }, "provider echo " + "\\u0073" + credential.slice(1)])("keeps an echoed credential in V4 finish metadata out of the billed partial archive", async finish => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const fetch = transport(index => verbatimResponse(index, undefined, finish), verbatimGeneration);
  expect(await verbatimCollect(raw, directory, fetch)).toMatchObject({ status: "stopped", requestsSent: 1, reason: "capture-failed", settledMicroUsd: 7 });
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
  const archive = await verbatimArchive(raw, directory);
  expect(archive).toMatchObject({ complete: false, outputs: [{ rawCaptured: false, chat: null, requestBodySha256: verbatimRecords[0]!.requestBodySha256,
    extractionRecorded: false, state: "settled", actualMicroUsd: 7 }] });
  expect(readFileSync(join(directory, "ledger.sqlite")).includes(Buffer.from(credential))).toBe(false);
});

it("reopens an interrupted V4 final transition with its original observations and no completed receipt batch", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const db = new DatabaseSync(join(directory, "ledger.sqlite"));
  try { db.exec("CREATE TRIGGER unavailable BEFORE UPDATE OF state ON attempts BEGIN SELECT RAISE(ABORT,'final transition unavailable'); END"); }
  finally { db.close(); }
  const fetch = transport(index => verbatimResponse(index), verbatimGeneration);
  await expect(verbatimCollect(raw, directory, fetch)).rejects.toThrow("final transition unavailable");
  expect(await verbatimArchive(raw, directory)).toMatchObject({ complete: false, status: "collecting", outputs: [{
    state: "reserved", actualMicroUsd: 7, receiptId: "gen-verbatim-0", chat: { finishReason: "stop" }, audit: { status: "verified" },
    extractionRecorded: true, extraction: { schemaVersion: corpus.schemaVersion }, evidenceSha256: null,
  }] });
  await expect(verbatimCollect(raw, directory, fetch)).rejects.toThrow("supplement-run-unavailable");
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
});

it("can reopen the V4 status-zero response as a held HTTP rejection without an invented assistant or finish", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const fetch = transport(() => Response.error(), verbatimGeneration);
  expect(await verbatimCollect(raw, directory, fetch)).toMatchObject({ status: "held", requestsSent: 1, heldMicroUsd: 72_960 });
  expect(await verbatimArchive(raw, directory)).toMatchObject({ complete: false, outputs: [{
    state: "held", rawCaptured: false, chat: { status: "http-rejected", httpStatus: 0, assistantContent: null, finishReason: null }, extractionRecorded: false,
  }] });
  expect(fetch).toHaveBeenCalledOnce();
});

it("stops V4 on a duplicate receipt and reports both the original and rejected claim from the closed ledger", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const fetch = transport(index => verbatimResponse(index, "gen-duplicate-pair"), verbatimGeneration);
  expect(await verbatimCollect(raw, directory, fetch)).toMatchObject({ status: "held", reason: "duplicate-receipt",
    requestsSent: 2, settledMicroUsd: 7, heldMicroUsd: 72_960 });
  const archive = await verbatimArchive(raw, directory);
  expect(archive).toMatchObject({ complete: false, outputs: [
    { state: "settled", extractionRecorded: true, receiptId: "gen-duplicate-pair" },
    { state: "held", extractionRecorded: false, receiptId: null, receiptClaim: { receiptId: "gen-duplicate-pair" },
      requestBodySha256: verbatimRecords[1]!.requestBodySha256, chat: { finishReason: "length" }, audit: { status: "duplicate-receipt" } },
  ] });
  await expect(verbatimCollect(raw, directory, fetch)).rejects.toThrow("supplement-run-unavailable");
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "POST"]);
});

it("holds a V4 supplement that repeats any of the 24 completed primary receipt IDs before its first generation lookup", async () => {
  const directory = temporaryDirectory(), raw = JSON.stringify(await verbatimIssuance(directory));
  const duplicate = primaryReceiptIds.at(-1)!;
  const fetch = transport(index => verbatimResponse(index, duplicate), verbatimGeneration);
  expect(await verbatimCollect(raw, directory, fetch)).toMatchObject({ status: "held", reason: "duplicate-receipt",
    requestsSent: 1, settledMicroUsd: 0, heldMicroUsd: 72_960 });
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST"]);
  const primaryReceiptsSha256 = sha(JSON.stringify(primaryReceiptIds.map(sha).sort()));
  expect(await verbatimArchive(raw, directory)).toMatchObject({ primaryReceiptsSha256, complete: false, outputs: [
    { state: "held", extractionRecorded: false, receiptId: null, receiptClaim: { receiptId: duplicate },
      requestBodySha256: verbatimRecords[0]!.requestBodySha256, audit: { status: "duplicate-receipt", metadataAttempts: 0 } },
  ] });
  await expect(verbatimCollect(raw, directory, fetch)).rejects.toThrow("supplement-run-unavailable");
  expect(fetch).toHaveBeenCalledOnce();
});
