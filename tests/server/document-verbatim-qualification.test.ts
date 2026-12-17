// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import verbatim from "../../docs/verification/materials-quality-next/kimi-v4/request-bindings.json";
import modal from "../../docs/verification/materials-quality-next/modal-request-bindings.json";
import moonshot from "../../docs/verification/materials-quality-next/request-draft/manifest.json";
import { documentAnalysisMetadataSchema } from "../../app/server/documents/policy";
import { documentProviderQualificationSchema, HttpDocumentAnalysisProvider, isDocumentProviderQualified, type DocumentFetch } from "../../worker/document-executor/provider-http";
import { documentReceiptAuditSchema } from "../../app/server/documents/provider-receipt";
import { readQualificationConfiguration, runDocumentQualification, type QualificationCheckpoint } from "../../scripts/materials-qualification-runner";
import type { QualificationOutputCapture } from "../../scripts/materials-qualification-capture";
import { fixtureGenerationResponse } from "../helpers/document-generation-response";

const primary = verbatim.configurations["resume-jd"];
const purpose = "verbatim-quality";
const now = () => new Date("2026-12-04T10:05:00.000Z");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const rawContent = ' {"format":"source-spans-v3","items":[],"reviewPoints":[]}\n';
const chat = (id: string, cost = 0.000007) => Response.json({ id, model: primary.config.model, provider: "Modal",
  choices: [{ finish_reason: "stop", native_finish_reason: "stop", message: { content: rawContent } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, cost } });

it("requires the primary grant to name exactly the prompt revision in the qualified settings", () => {
  const env = settings();
  const packet = JSON.parse(env.ARC_DOCUMENT_QUALIFICATION_SETTINGS);
  const read = () => readQualificationConfiguration({ ...env, ARC_DOCUMENT_QUALIFICATION_SETTINGS: JSON.stringify(packet) }, now(), purpose);
  packet.qualification.promptRevision = "clause-coverage-v1";
  expect(read).toThrow("qualification-authorization-mismatch");
  packet.authorization.promptRevision = packet.qualification.promptRevision;
  expect(read().qualification).toMatchObject({ promptRevision: "clause-coverage-v1" });
  delete packet.qualification.promptRevision;
  expect(read).toThrow("qualification-authorization-mismatch");
});

function settings(selected: Pick<typeof primary, "config" | "qualification"> = primary, totalBudgetMicroUsd = selected.config.userDailyMicroUsd) {
  const { config } = selected, qualification = { ...selected.qualification, qualified: true };
  const { endpoint, model, provider, providerPolicyId, priceVersion, routingPolicy } = config;
  const { receiptRoute, inputMicroUsdPerMillionTokens, outputMicroUsdPerMillionTokens } = qualification;
  const runId = "offline-verbatim-qualification";
  const authorization = { id: "offline-verbatim-grant", runId, endpoint, model, provider, providerPolicyId, priceVersion, routingPolicy,
    receiptRoute, inputMicroUsdPerMillionTokens, outputMicroUsdPerMillionTokens, maxRequests: 24, totalBudgetMicroUsd,
    corpusSha256: verbatim.sources.corpora.find(row => row.group === "resume-jd")!.sha256,
    privacyEvidence: "https://fixture.example/privacy", pricingEvidence: "https://fixture.example/pricing",
    approvedAt: "2026-12-04T10:00:00.000Z", expiresAt: "2026-12-04T12:00:00.000Z" };
  return { ARC_DOCUMENT_QUALIFICATION_ENABLED: "true", ARC_DOCUMENT_PROVIDER_API_KEY: "offline-verbatim-fixture-key",
    ARC_DOCUMENT_QUALIFICATION_SETTINGS: JSON.stringify({ runId, config, qualification, authorization }) };
}

it.each(["resume-jd", "supplement"] as const)("accepts only an explicitly qualified V4 %s configuration in the new purpose", group => {
  const { config: raw, qualification } = verbatim.configurations[group];
  const config = documentAnalysisMetadataSchema.parse(raw), approved = { ...qualification, qualified: true };
  expect(isDocumentProviderQualified(config, approved, purpose)).toBe(true);
  expect(isDocumentProviderQualified(config, qualification, purpose)).toBe(false);
  expect(isDocumentProviderQualified(config, approved)).toBe(false);
  expect(isDocumentProviderQualified(config, approved, "current-quality")).toBe(false);
});

it("keeps the historical policies on their own routes, including the non-Modal fallback path", () => {
  for (const [binding, historicalPurpose] of [[modal, "current-quality"], [moonshot, undefined]] as const) {
    const selected = binding.configurations["resume-jd"];
    const config = documentAnalysisMetadataSchema.parse(selected.config);
    const approved = { ...selected.qualification, qualified: true };
    expect(isDocumentProviderQualified(config, approved, historicalPurpose)).toBe(true);
    expect(isDocumentProviderQualified(config, approved, purpose)).toBe(false);
    const providerPolicyId = primary.config.providerPolicyId;
    if (binding === moonshot) {
      expect(isDocumentProviderQualified({ ...config, providerPolicyId }, { ...approved, providerPolicyId }, purpose)).toBe(false);
    }
  }
});

it("binds V4 routing, receipt identity, both rates and the exact per-job and group bounds", () => {
  const config = documentAnalysisMetadataSchema.parse(primary.config);
  const approved = documentProviderQualificationSchema.parse({ ...primary.qualification, qualified: true });
  for (const change of [
    { provider: "OpenRouter / Moonshot AI" }, { maxJobMicroUsd: 74_999 }, { maxInputTokens: 15_999 }, { maxOutputTokens: 4_095 },
    { httpTimeoutMs: 179_999 }, { userDailyMicroUsd: 450_000 }, { globalDailyMicroUsd: 2_000_001 },
    { userDailyMicroUsd: 1_900_000, globalDailyMicroUsd: 1_900_000 },
  ]) {
    expect(isDocumentProviderQualified({ ...config, ...change }, approved, purpose), JSON.stringify(change)).toBe(false);
  }
  for (const change of [
    { model: "different-model" }, { endpoint: "https://fixture.example/v1/chat/completions" }, { priceVersion: "2026.11.3" },
    { routingPolicy: { ...config.routingPolicy, policyVersion: "2026.11.3" } },
    { routingPolicy: { ...config.routingPolicy, providerOrder: ["moonshotai/mxfp4"] } },
    { routingPolicy: { ...config.routingPolicy, providerOrder: ["modal/mxfp4", "moonshotai/mxfp4"] } },
  ]) {
    expect(isDocumentProviderQualified({ ...config, ...change }, { ...approved, ...change }, purpose), JSON.stringify(change)).toBe(false);
  }
  for (const change of [
    { inputMicroUsdPerMillionTokens: 1_999_999 }, { outputMicroUsdPerMillionTokens: 9_999_999 },
    { inputTokenBound: "token-estimate" }, { routingPolicy: { ...approved.routingPolicy, allowFallback: true } },
    { routingPolicy: { ...approved.routingPolicy, dataPolicy: "allow" } },
    { routingPolicy: { ...approved.routingPolicy, providerOrder: ["moonshotai/mxfp4"] } },
    { receiptRoute: { ...approved.receiptRoute, providerName: "Moonshot AI" } },
    { receiptRoute: { ...approved.receiptRoute, endpointId: "another-endpoint" } },
    { receiptRoute: { ...approved.receiptRoute, generationModel: undefined } },
    { receiptRoute: { ...approved.receiptRoute, generationModel: config.model } },
  ]) {
    expect(isDocumentProviderQualified(config, { ...approved, ...change }, purpose), JSON.stringify(change)).toBe(false);
  }
});

it("requires the primary group budget for the 24-document V4 runner", () => {
  expect(readQualificationConfiguration(settings(), now(), purpose).reservationMicroUsd).toBe(72_960);
  expect(() => readQualificationConfiguration(settings(verbatim.configurations.supplement), now(), purpose)).toThrow("qualification-authorization-mismatch");
  expect(() => readQualificationConfiguration(settings(primary, 1_999_999), now(), purpose)).toThrow("qualification-authorization-mismatch");
});

it("refuses a V4 run missing a callable handoff or capture before any reservation or transport, even for otherwise valid historical settings", async () => {
  const fetch = vi.fn<DocumentFetch>(async () => new Response(null, { status: 403 })), checkpoint = vi.fn(async () => {});
  const hook = async () => {};
  for (const env of [settings(), settings(moonshot.configurations["resume-jd"])]) {
    for (const hooks of [{ beforeSend: hook }, { capture: hook }, {}, { capture: hook, beforeSend: true }, { capture: true, beforeSend: hook }]) {
      const deps = { mode: "offline-test", now, fetch, checkpoint, purpose, ...hooks };
      // The runtime entry can also be called from JavaScript with malformed dependencies.
      await expect(runDocumentQualification(env, deps as Parameters<typeof runDocumentQualification>[1])).rejects.toThrow("qualification-authorization-mismatch");
    }
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(checkpoint).not.toHaveBeenCalled();
});

it("sends the frozen 24 bodies to offline transport, then captures the paired receipts and V4 decode", async () => {
  const records = verbatim.records.filter(row => row.group === "resume-jd");
  const wireDigests: string[] = [], guardedDigests: (string | null)[] = [];
  const captures: QualificationOutputCapture[] = [], checkpoints: QualificationCheckpoint[] = [];
  const fetch: DocumentFetch = async (url, init) => {
    if (init?.method === "GET") return fixtureGenerationResponse(new URL(String(url)).searchParams.get("id")!, primary.config.model, primary.qualification.receiptRoute);
    expect(init?.method).toBe("POST");
    expect(url).toBe(primary.config.endpoint);
    wireDigests.push(hash(String(init?.body)));
    return chat("gen-v4-" + wireDigests.length);
  };
  const result = await runDocumentQualification(settings(), { mode: "offline-test", now, fetch, purpose,
    beforeSend: async request => { guardedDigests.push(request.bodySha256); }, checkpoint: async row => { checkpoints.push(row); },
    capture: async row => { captures.push(row); } });
  expect(result).toMatchObject({ requestsSent: 24, settledMicroUsd: 168, heldMicroUsd: 0, stoppedReason: null, passed: false });
  expect(wireDigests).toEqual(records.map(row => row.requestBodySha256));
  expect(guardedDigests).toEqual(wireDigests);
  expect(checkpoints[0]).toMatchObject({ type: "run-start", issuanceSha256: hash(settings().ARC_DOCUMENT_QUALIFICATION_SETTINGS) });
  expect(captures.map(row => [row.documentId, row.requestBodySha256])).toEqual(records.map(row => [row.documentId, row.requestBodySha256]));
  expect(checkpoints.filter(row => row.type === "settlement").map(row => row.captureSha256))
    .toEqual(captures.map(capture => hash(JSON.stringify(capture))));
  expect(captures[0]).toMatchObject({ mode: "offline-test", providerPolicyId: primary.config.providerPolicyId,
    chat: { status: "captured", assistantContent: rawContent, finishReason: "stop", nativeFinishReason: "stop" },
    outcome: { kind: "received", candidate: { schemaVersion: "2026.11.1", items: [], reviewPoints: [] }, receiptId: "gen-v4-1",
      audit: { status: "verified", extractionRead: "parsed", pairedReceipt: { chatProvider: "Modal", chatCostUsd: "0.000007", generationCostUsd: "0.000007" } } },
    accounting: { state: "settled", reservedMicroUsd: 72_960, actualMicroUsd: 7 } });
  expect(checkpoints.filter(row => row.type === "receipt").map(row => row.receiptId)).toEqual(records.map((_, i) => "gen-v4-" + (i + 1)));
});

it("keeps the paid settlement and omits the capture hash when the V4 output write fails", async () => {
  const checkpoints: QualificationCheckpoint[] = [];
  const id = "gen-v4-write-failure";
  const fetch = vi.fn<DocumentFetch>(async (_url, init) => init?.method === "POST" ? chat(id)
    : fixtureGenerationResponse(id, primary.config.model, primary.qualification.receiptRoute));
  const result = await runDocumentQualification(settings(), { mode: "offline-test", now, fetch, purpose, beforeSend: async () => {},
    capture: async () => { throw new Error("fixture-write-failure"); }, checkpoint: async row => { checkpoints.push(row); } });
  expect(result).toMatchObject({ requestsSent: 1, heldMicroUsd: 0, settledMicroUsd: 7, stoppedReason: "capture-failed" });
  const settlement = checkpoints.find(row => row.type === "settlement");
  expect(settlement).toMatchObject({ receiptId: id, actualMicroUsd: 7, status: "capture-failed" });
  expect(settlement).not.toHaveProperty("captureSha256");
});

it("holds the first V4 reservation on a sub-microdollar cost disagreement and preserves the original decimals", async () => {
  const id = "gen-cost-1", checkpoints: QualificationCheckpoint[] = [], captures: QualificationOutputCapture[] = [];
  const fetch = vi.fn<DocumentFetch>(async (_url, init) => init?.method === "POST" ? chat(id, 0.0000071)
    : fixtureGenerationResponse(id, primary.config.model, primary.qualification.receiptRoute));
  const result = await runDocumentQualification(settings(), { mode: "offline-test", now, fetch, purpose, beforeSend: async () => {},
    capture: async row => { captures.push(row); }, checkpoint: async row => { checkpoints.push(row); } });
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
  expect(result).toMatchObject({ requestsSent: 1, heldMicroUsd: 72_960, settledMicroUsd: 0, stoppedReason: "cost-conflict" });
  expect(captures).toHaveLength(1);
  expect(captures[0]?.outcome).toMatchObject({ kind: "received", candidate: null, actualMicroUsd: null,
    audit: { status: "cost-conflict", conflictingCostsUsd: { chat: "0.0000071", generation: "0.000007" } } });
  expect(checkpoints.map(row => row.type)).toEqual(["run-start", "reservation", "receipt", "settlement", "run-end"]);
});

it.each(["recover", "exhaust", "single", "abort", "denied"] as const)(
  "bounds V4 receipt transport errors without replaying the chat request (%s)", async scenario => {
    vi.useFakeTimers();
    try {
      const id = "gen-v4-transient", abort = new AbortController();
      const config = { ...documentAnalysisMetadataSchema.parse(primary.config), apiKey: "offline-verbatim-fixture-key" };
      const qualification = documentProviderQualificationSchema.parse({ ...primary.qualification, qualified: true });
      let reads = 0;
      const fetch = vi.fn<DocumentFetch>(async (_, init) => {
        if (init?.method === "POST") return chat(id);
        reads++;
        if (scenario === "denied") throw new Error("supplement-request-refused");
        if (scenario === "recover") {
          if (reads === 1) return new Response(null, { status: 404 });
          if (reads === 3) return fixtureGenerationResponse(id, config.model, qualification.receiptRoute);
        }
        if (scenario === "abort") abort.abort();
        throw new TypeError("fetch failed", { cause: new Error("private network detail") });
      });
      const provider = new HttpDocumentAnalysisProvider(config, { qualification, fetch, purpose,
        ...(scenario === "single" ? { singleMetadataRead: true as const } : {}) });
      const pending = provider.analyze({ kind: "resume", text: "Synthetic.", segments: [{ id: "s", start: 0, end: 10 }],
        textVersionId: "synthetic-one", outputSchemaVersion: "2026.11.1", providerPolicyId: config.providerPolicyId }, abort.signal);
      await vi.runAllTimersAsync();
      const result = await pending;
      const attempts = scenario === "recover" || scenario === "exhaust" ? 3 : 1;
      expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", ...Array(attempts).fill("GET")]);
      for (const [url, init] of fetch.mock.calls.slice(1)) {
        expect(String(url)).toBe("https://openrouter.ai/api/v1/generation?id=" + id);
        expect(init).toMatchObject({ redirect: "manual", cache: "no-store" });
        expect(init?.body).toBeUndefined();
      }
      if (result.kind !== "received") throw new Error("Missing chat receipt");
      const audit = documentReceiptAuditSchema.parse(result.audit);
      expect(audit.metadataAttempts).toBe(attempts);
      expect(audit.status).toBe(scenario === "recover" ? "verified" : scenario === "abort" ? "metadata-timeout" : "metadata-unavailable");
      expect(audit.metadataLookups?.map(row => [row.startMs, row.httpStatus, row.outcome])).toEqual(scenario === "recover"
        ? [[0, 404, "http-status"], [10_000, null, "transport-error"], [20_000, 200, "record"]]
        : Array.from({ length: attempts }, (_, i) => [i * 10_000, null, scenario === "abort" ? "aborted" : "transport-error"]));
      expect(result.actualMicroUsd).toBe(7);
      expect(result.candidate !== null).toBe(scenario === "recover");
      expect(JSON.stringify(result)).not.toContain("private network detail");
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

it("limits the first V4 receipt to three read-only lookups of its claimed generation and stops on failure", async () => {
  vi.useFakeTimers();
  try {
    const id = "gen-retry-1", checkpoints: QualificationCheckpoint[] = [];
    const statuses = [404, 429, 503];
    let started!: () => void;
    const firstRead = new Promise<void>(resolve => { started = resolve; });
    const fetch = vi.fn<DocumentFetch>(async (_url, init) => {
      if (init?.method === "POST") return chat(id);
      expect(checkpoints.at(-1)).toMatchObject({ type: "receipt", receiptId: id, actualMicroUsd: 7 });
      started();
      return new Response(null, { status: statuses.shift() });
    });
    const pending = runDocumentQualification(settings(), { mode: "offline-test", now, fetch, purpose, beforeSend: async () => {},
      capture: async () => {}, checkpoint: async row => { checkpoints.push(row); } });
    await firstRead;
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pending;
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET", "GET", "GET"]);
    for (const [url, init] of fetch.mock.calls.slice(1)) {
      expect(String(url)).toBe("https://openrouter.ai/api/v1/generation?id=" + id);
      expect(init).toMatchObject({ redirect: "manual", cache: "no-store" });
      expect(init?.body).toBeUndefined();
    }
    expect(result).toMatchObject({ requestsSent: 1, heldMicroUsd: 0, settledMicroUsd: 7, stoppedReason: "metadata-unavailable" });
    expect(result.documents[0]?.audit).toMatchObject({ metadataAttempts: 3, metadataLookups: [
      { httpStatus: 404 }, { httpStatus: 429 }, { httpStatus: 503 }] });
  } finally { vi.useRealTimers(); }
});
