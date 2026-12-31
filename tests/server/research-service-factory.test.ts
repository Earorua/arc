// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { signBridgeMessage, verifyBridgeMessage } from "../../app/server/research/executor/auth";
import { BRIDGE_BODY_LIMITS, readBridgeBody } from "../../app/server/research/executor/body";
import { encodeBridgeDto } from "../../app/server/research/executor/bridge-contract";
import { readResearchBridgeConnection } from "../../app/server/research/executor/connection-config";
import { D1BridgeNonceStore } from "../../app/server/research/executor/d1-nonce-store";
import { hashBridgeJob, parseBridgeJob } from "../../app/server/research/executor/job";
import { D1SiteBridgeRepository } from "../../app/server/research/d1-site-bridge-repository";
import { D1ResearchRepository } from "../../app/server/research/d1-repository";
import { readResearchPolicyConfiguration, type ResearchProductionEnvironment } from "../../app/server/research/production-policy";
import { createResearchServiceFactory, readResearchProductionConfiguration } from "../../app/server/research/service-factory";
import { createD1OperationBarrier, createResearchBridgeFixture, TEST_PRODUCTION_ENVIRONMENT } from "../helpers/research-bridge-fixture";
import { createSiteAdmissionFixture } from "../helpers/site-admission-fixture";
import { createResearchD1, seedUser } from "../helpers/sqlite-d1";

const NOW = Date.parse("2026-09-15T12:00:00.000Z");
const input = { role: "Data Product Manager", locale: "en-US", mutationId: "factory-mutation-1" };
const gate = { cohortEnabled: true, rateAllowed: true };
const cleanup: (() => void)[] = [];
const forbidden: ReturnType<typeof vi.fn>[] = [];
afterEach(() => {
  for (const spy of forbidden.splice(0)) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.useRealTimers();
  for (const dispose of cleanup.splice(0)) dispose();
});

function setup(changes: ResearchProductionEnvironment = {}) {
  const f = createSiteAdmissionFixture();
  const executorDb = createResearchD1();
  cleanup.push(() => { f.db.close(); executorDb.close(); });
  const keyRead = vi.fn(() => { throw new Error("Site must not read Provider key"); });
  const createProvider = vi.fn(() => { throw new Error("Site must not construct Provider"); });
  forbidden.push(keyRead, createProvider);
  const environment: ResearchProductionEnvironment = { ...TEST_PRODUCTION_ENVIRONMENT, ...changes };
  Object.defineProperty(environment, "OPENROUTER_API_KEY", { enumerable: true, get: keyRead });
  const connection = readResearchBridgeConnection(TEST_PRODUCTION_ENVIRONMENT)!;
  let wall = NOW; let mono = 0; let ids = 0;
  let db = f.db as unknown as D1Database;
  let beforeResponse: (() => Promise<void>) | null = null;
  const bridgeFetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = input instanceof Request && init === undefined ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    expect(path).toBe("/internal/research-bridge/submit");
    const jobId = request.headers.get("x-arc-bridge-job-id")!;
    const body = await readBridgeBody(request, { maxBytes: BRIDGE_BODY_LIMITS.request, timeoutMs: 1000 });
    await verifyBridgeMessage({ context: { direction: "site-to-executor", kind: "request", method: "POST", path,
      audience: connection.executorOrigin, jobId, status: null }, body, headers: request.headers,
      keyId: connection.siteToExecutor.keyId, keyBytes: connection.siteToExecutor.copyKeyBytes(),
      nonces: new D1BridgeNonceStore(executorDb as unknown as D1Database), now: () => wall });
    const job = parseBridgeJob(JSON.parse(new TextDecoder().decode(body)));
    const output = encodeBridgeDto({ jobId, requestHash: await hashBridgeJob(job), workflowId: jobId,
      workflowAcceptedAt: wall }, BRIDGE_BODY_LIMITS.status);
    await beforeResponse?.();
    const headers = await signBridgeMessage({ context: { direction: "site-to-executor", kind: "response", method: "POST", path,
      audience: connection.executorOrigin, jobId, status: 202 }, body: output,
      keyId: connection.siteToExecutor.keyId, keyBytes: connection.siteToExecutor.copyKeyBytes(), now: () => wall });
    return new Response(new Uint8Array(output), { status: 202, headers });
  });
  forbidden.push(vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network")));
  const runtime = { environment, getD1: vi.fn(() => db), createProvider, fetch: bridgeFetch,
    now: () => wall, monoNow: () => mono, createId: () => `factory-id-${++ids}` };
  const factory = createResearchServiceFactory(runtime);
  const createStored = async () => {
    const command = f.remoteCommand();
    return f.research.createRemoteOrReplay({ ...command, mutationId: input.mutationId,
      configFingerprint: readResearchPolicyConfiguration(TEST_PRODUCTION_ENVIRONMENT)!.configuration.configFingerprint });
  };
  return { f, runtime, factory, environment, keyRead, createProvider, bridgeFetch, createStored,
    setDb: (value: D1Database) => { db = value; }, setMono: (value: number) => { mono = value; },
    setWall: (value: number) => { wall = value; f.setAppNow(value); f.setSqlNow(value); },
    beforeResponse: (hook: () => Promise<void>) => { beforeResponse = hook; } };
}

describe("production Research factory remote integration", () => {
  const admin = {
    ARC_AI_USER_DAILY_QUOTA: "1",
    ARC_ADMIN_EMAILS: "Owner-A@example.test,owner-b@example.test",
    ARC_RESEARCH_UNLIMITED_ADMIN: JSON.stringify({ userId: "owner-a", email: "Owner-A@example.test" }),
  };
  async function useDailySlot(s: ReturnType<typeof setup>, userId: string) {
    const startMs = Date.parse("2026-09-15T00:00:00.000Z");
    const slot = await s.f.quota.admitResearch({ userId, purpose: "role-research", idempotencyKey: "accepted-slot",
      units: 1, dailyQuota: 1, period: { startMs, endMs: startMs + 86_400_000 } });
    if (!slot.allowed) throw new Error("Expected a prior slot");
    await s.f.quota.finalize(slot.reservationId, "accepted", 1);
  }

  const splitBudget = { ...admin, ARC_AI_RESEARCH_PIPELINE: "staged-v1", ARC_AI_RESEARCH_MAX_COST_MICROS: "3000000",
    ARC_AI_SITE_DAILY_BUDGET_MICROS: "5000000", ARC_AI_SITE_MONTHLY_BUDGET_MICROS: "5000000",
    ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: "20000000" };

  it.each([
    ["designated admin", "owner-a", {}, 1, true],
    ["other admin", "owner-b", {}, 1, false],
    ["unverified", "owner-a", {}, 0, false],
    ["wrong email", "owner-a", { ARC_RESEARCH_UNLIMITED_ADMIN: JSON.stringify({ userId: "owner-a", email: "owner-b@example.test" }) }, 1, false],
    ["revoked", "owner-a", { ARC_ADMIN_EMAILS: "owner-b@example.test" }, 1, false],
    ["disabled", "owner-a", { ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: "0" }, 1, false],
    ["missing", "owner-a", { ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: undefined }, 1, false],
    ["invalid", "owner-a", { ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: "20.00" }, 1, false],
    ["over ceiling", "owner-a", { ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: "20000001" }, 1, false],
  ] as const)("isolates the admin monthly allowance for %s", async (_, userId, overrides, verified, admitted) => {
    const s = setup({ ...splitBudget, ...overrides });
    s.f.db.database.prepare("UPDATE users SET email_verified=?1").run(verified);
    s.setWall(NOW - 86_400_000);
    const earlier = await s.f.createRemote("owner-b", { maximumMicros: 3_000_000 });
    const held = await s.f.budget.reserveRemote(s.f.budgetCommand(earlier.execution));
    if (!held.allowed) throw new Error("Expected an earlier reservation");
    await s.f.budget.settle("owner-b", held.reservation.id, { kind: "actual", actualMicros: 2_000_001 });
    s.setWall(NOW);
    const result = await s.factory.createNewCallService()!.start(userId, input, gate);
    expect(result).toMatchObject(admitted ? { state: "queued", backgroundAccepted: true }
      : { state: "failed", failureDetail: "site-budget-month", retryable: true });
    expect(s.bridgeFetch).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(s.f.readCounts().aiBudgetReservations).toBe(admitted ? 2 : 1);
    expect(JSON.stringify(result)).not.toMatch(/example\.test|owner-a|20000000|adminMonthly/i);
  });

  it.each([
    ["another ordinary account", "owner-b", "owner-a", { ARC_ADMIN_EMAILS: undefined, ARC_RESEARCH_UNLIMITED_ADMIN: undefined }, true],
    ["an ordinary account with a separate verified admin", "owner-b", "owner-c", { ARC_ADMIN_EMAILS: "owner-a@example.test" }, true],
    ["own earlier charges", "owner-b", "owner-b", { ARC_ADMIN_EMAILS: "owner-a@example.test" }, false],
    ["read-only admin", "owner-b", "owner-b", {}, false],
    ["designated admin", "owner-a", "owner-a", {}, true],
    ["revoked admin", "owner-a", "owner-a", { ARC_ADMIN_EMAILS: "owner-b@example.test" }, false],
    ["unverified admin", "owner-a", "owner-a", {}, false],
    ["disabled admin allowance", "owner-a", "owner-a", { ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS: "0" }, false],
    ["unrecognized scope", "owner-b", "owner-c", { ARC_AI_MONTHLY_BUDGET_SCOPE: "accounts" }, false],
  ] as const)("applies the per-account month for %s", async (name, userId, earlierOwner, overrides, admitted) => {
    const s = setup({ ...splitBudget, ARC_AI_MONTHLY_BUDGET_SCOPE: "account", ...overrides });
    seedUser(s.f.db, "owner-c");
    s.f.db.database.exec("UPDATE users SET email_verified=1");
    if (name === "unverified admin") s.f.db.database.exec("UPDATE users SET email_verified=0 WHERE id='owner-a'");
    s.setWall(NOW - 86_400_000);
    const earlier = await s.f.createRemote(earlierOwner, { maximumMicros: 3_000_000 });
    const held = await s.f.budget.reserveRemote(s.f.budgetCommand(earlier.execution));
    if (!held.allowed) throw new Error("Expected a pre-change reservation");
    await s.f.budget.settle(earlierOwner, held.reservation.id, { kind: "actual", actualMicros: 2_000_001 });
    s.setWall(NOW);
    const result = await s.factory.createNewCallService()!.start(userId, { ...input, role: "Another role" }, gate);
    expect(result).toMatchObject(admitted ? { state: "queued", backgroundAccepted: true }
      : { state: "failed", failureDetail: "site-budget-month", retryable: true });
    expect(s.bridgeFetch).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(s.f.readCounts().aiBudgetReservations).toBe(admitted ? 2 : 1);
    expect(JSON.stringify(result)).not.toMatch(/owner-[abc]|account_reserved|example\.test|20000000/);
  });

  it("lets only the verified pinned administrator retry after using the daily slot, with accounting intact", async () => {
    const s = setup({ ...admin, ARC_AI_RESEARCH_PIPELINE: "staged-v1", ARC_AI_RESEARCH_MAX_COST_MICROS: "3000000", ARC_RESEARCH_UNLIMITED_ADMIN: undefined });
    s.f.db.database.exec("UPDATE users SET email_verified=1");
    await useDailySlot(s, "owner-a");
    const denied = await s.factory.createNewCallService()!.start("owner-a", input, gate);
    expect(denied).toMatchObject({ failureDetail: "daily-quota", retryable: true });
    expect(s.bridgeFetch).not.toHaveBeenCalled();
    const before = readResearchProductionConfiguration(s.environment);
    s.environment.ARC_RESEARCH_UNLIMITED_ADMIN = admin.ARC_RESEARCH_UNLIMITED_ADMIN;
    expect(readResearchProductionConfiguration(s.environment)).toEqual(before);
    const service = s.factory.createNewCallService()!;
    const retry = () => service.retry("owner-a", denied.id, "after-quota-change", gate);
    const view = await retry();
    expect(view).toMatchObject({ state: "queued", backgroundAccepted: true });
    expect(await retry()).toEqual(view);
    expect(s.bridgeFetch).toHaveBeenCalledOnce();
    expect(s.f.readCounts()).toMatchObject({ quotaLedger: 3, aiBudgetReservations: 1 });
    expect((await s.f.executions.read("owner-a", view.id))?.policy.userDailyQuota).toBe(1);
    expect(JSON.stringify([view, before])).not.toMatch(/example\.test|owner-a|unlimited/i);
  });

  it.each([
    ["ordinary account", "owner-b", { ARC_ADMIN_EMAILS: "owner-a@example.test" }, 1],
    ["other administrator", "owner-b", {}, 1],
    ["unverified account", "owner-a", {}, 0],
    ["revoked administrator", "owner-a", { ARC_ADMIN_EMAILS: "owner-b@example.test" }, 1],
    ["invalid grant", "owner-a", { ARC_RESEARCH_UNLIMITED_ADMIN: "*" }, 1],
    ["wrong administrator email", "owner-a", { ARC_RESEARCH_UNLIMITED_ADMIN: JSON.stringify({ userId: "owner-a", email: "owner-b@example.test" }) }, 1],
  ] as const)("preserves the daily cap for %s", async (_, userId, overrides, verified) => {
    const s = setup({ ...admin, ...overrides });
    s.f.db.database.prepare("UPDATE users SET email_verified=?1").run(verified);
    await useDailySlot(s, userId);
    const result = await s.factory.createNewCallService()!.start(userId, input, gate);
    expect(result).toMatchObject({ state: "failed", failureDetail: "daily-quota" });
    expect(s.f.readCounts()).toMatchObject({ quotaLedger: 2, aiBudgetReservations: 0 });
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it.each(["budget", "rate", "cohort"])("retains the %s guard for an unlimited administrator", async kind => {
    const s = setup({ ...admin, ARC_AI_SITE_DAILY_BUDGET_MICROS: "5000000" });
    s.f.db.database.exec("UPDATE users SET email_verified=1");
    await useDailySlot(s, "owner-a");
    if (kind === "budget") {
      const other = await s.f.createRemote("owner-b", { maximumMicros: 5_000_000, dailyBudgetMicros: 5_000_000 });
      const cost = await s.f.budget.reserveRemote(s.f.budgetCommand(other.execution));
      if (!cost.allowed) throw new Error("Expected an earlier reservation");
      await s.f.budget.settle("owner-b", cost.reservation.id, { kind: "unknown" });
    }
    const result = await s.factory.createNewCallService()!.start("owner-a", input, {
      cohortEnabled: kind !== "cohort", rateAllowed: kind !== "rate",
    });
    expect(result).toMatchObject({ state: "failed", failureDetail: kind === "budget" ? "site-budget-day" : "start-blocked" });
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("rejects private mode without its binding before admission despite a legacy fetch override", () => {
    const s = setup();
    Object.assign(s.environment, { ARC_AI_RESEARCH_BRIDGE_TRANSPORT: "service-binding-v1" });
    expect(s.factory.createNewCallService()).toBeNull();
    expect(readResearchProductionConfiguration(s.environment)).toBeNull();
    expect(s.runtime.getD1).not.toHaveBeenCalled();
    expect(s.f.readCounts()).toMatchObject({ researchRuns: 0, siteExecutions: 0, quotaLedger: 0, aiBudgetReservations: 0 });
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("submits through the private binding without a runtime fetch override and preserves accepted recovery", async () => {
    const s = setup();
    Object.assign(s.environment, { ARC_AI_RESEARCH_BRIDGE_TRANSPORT: "service-binding-v1",
      ARC_RESEARCH_EXECUTOR: { fetch: s.bridgeFetch } });
    const factory = createResearchServiceFactory({ ...s.runtime, fetch: undefined });
    expect(readResearchProductionConfiguration(s.environment)).not.toBeNull();
    const service = factory.createNewCallService(); expect(service).not.toBeNull();
    const view = await service!.start("owner-a", input, gate);
    expect(view).toMatchObject({ state: "queued", backgroundAccepted: true });
    expect(s.bridgeFetch).toHaveBeenCalledOnce();
    expect(s.f.readCounts()).toMatchObject({ researchRuns: 1, siteExecutions: 1, quotaLedger: 1, aiBudgetReservations: 1 });
    Object.assign(s.environment, { ARC_AI_ENABLED: "false", ARC_AI_RESEARCH_ENABLED: "false", ARC_RESEARCH_EXECUTOR: undefined });
    expect(factory.createNewCallService()).toBeNull();
    expect(await factory.createRecoveryService().get("owner-a", view.id)).toEqual(view);
    expect(await factory.createRecoveryService().recover("owner-a", { ...input, kind: "start" })).toEqual(view);
    expect(s.bridgeFetch).toHaveBeenCalledOnce();
  });

  it("exposes credential-free configuration, rate and fresh service construction", () => {
    const s = setup();
    expect(readResearchProductionConfiguration(s.environment)).toEqual(readResearchPolicyConfiguration(s.environment)!.configuration);
    expect(s.factory.rateLimitPerMinute()).toBe(2);
    expect(s.factory.createNewCallService()).not.toBeNull();
    expect(s.factory.createRecoveryService()).toBeDefined();
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("starts with actual guarded admission and persisted signed acceptance, then reads/replays/recovers", async () => {
    const s = setup(); const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const view = await service!.start("owner-a", input, gate);
    expect(view).toMatchObject({ state: "queued", backgroundAccepted: true });
    expect(await service!.get("owner-a", view.id)).toEqual(view);
    expect(await service!.recover("owner-a", { ...input, kind: "start" })).toEqual(view);
    expect(await service!.start("owner-a", input, gate)).toEqual(view);
    expect(await s.factory.createRecoveryService().get("owner-a", view.id)).toEqual(view);
    expect(await s.factory.createRecoveryService().recover("owner-a", { ...input, kind: "start" })).toEqual(view);
    expect(s.bridgeFetch).toHaveBeenCalledTimes(1);
    expect(s.f.readCounts()).toMatchObject({ researchRuns: 1, siteExecutions: 1, quotaLedger: 1, aiBudgetReservations: 1 });
    const execution = (await s.f.executions.read("owner-a", view.id))!;
    const bridge = new D1SiteBridgeRepository(s.f.db as unknown as D1Database, s.f.research, s.f.executions);
    expect(await bridge.readAcceptance(execution)).not.toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/jobId|workflowId|requestHash|reservation|secret|kimi/u);
  });

  it("retries a terminal source through the production factory without Provider capabilities", async () => {
    const s = setup(); const source = await s.createStored();
    const execution = source.execution!;
    await s.f.executions.closeBeforeBegin(s.f.closeCommand(execution));
    const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const view = await service!.retry("owner-a", source.run.id, "factory-retry-1", gate);
    expect(view).toMatchObject({ state: "queued", backgroundAccepted: true });
    expect(view.id).not.toBe(source.run.id);
    expect(await service!.recover("owner-a", { ...input, mutationId: "factory-retry-1", kind: "retry", sourceRunId: source.run.id })).toEqual(view);
    expect(s.bridgeFetch).toHaveBeenCalledTimes(1);
  });

  it.each(["", "unknown", "synchronous"])("rejects selector %j before DB, key, Provider or external requests", (selector) => {
    const s = setup({ ARC_AI_RESEARCH_EXECUTOR: selector });
    expect(readResearchProductionConfiguration(s.environment)).toBeNull();
    expect(s.factory.rateLimitPerMinute()).toBe(0); expect(s.factory.createNewCallService()).toBeNull();
    expect(s.runtime.getD1).not.toHaveBeenCalled(); expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it.each([
    { ARC_AI_RESEARCH_EXECUTOR_URL: undefined }, { ARC_AI_RESEARCH_SITE_TO_EXECUTOR_SECRET_HEX: undefined },
    { ARC_AI_RESEARCH_PROFILE: undefined }, { ARC_AI_IP_HASH_SALT: "short" },
    { ARC_AI_RESEARCH_TIMEOUT_MS: "1200001" }, { ARC_AI_ENABLED: "false" }, { ARC_AI_RESEARCH_ENABLED: "false" },
  ])("rejects incomplete remote configuration before storage: %j", (changes) => {
    const s = setup(changes);
    expect(readResearchProductionConfiguration(s.environment)).toBeNull();
    expect(s.factory.createNewCallService()).toBeNull(); expect(s.factory.rateLimitPerMinute()).toBe(0);
    expect(s.runtime.getD1).not.toHaveBeenCalled(); expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it.each([
    { ARC_AI_ENABLED: "false", ARC_AI_RESEARCH_ENABLED: "false" },
    { ARC_AI_RESEARCH_EXECUTOR: "unknown", ARC_AI_RESEARCH_PROFILE: undefined },
    { ARC_AI_RESEARCH_EXECUTOR: undefined, ARC_AI_RESEARCH_EXECUTOR_URL: undefined },
  ])("recovers by persisted remote mode despite changed new-call settings %j", async (changes) => {
    const s = setup(changes); const source = await s.createStored();
    const recovery = s.factory.createRecoveryService();
    const view = await recovery.get("owner-a", source.run.id);
    expect(view).toMatchObject({ id: source.run.id, state: "failed", failureCategory: "service-unavailable", backgroundAccepted: false });
    expect(await recovery.recover("owner-a", { ...input, kind: "start" })).toEqual(view);
    expect(s.bridgeFetch).not.toHaveBeenCalled();
    expect(s.f.readCounts()).toMatchObject({ quotaLedger: 0, aiBudgetReservations: 0 });
  });

  it("keeps accepted remote reads visible when new-call gates and bridge configuration are removed", async () => {
    const s = setup(); const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const view = await service!.start("owner-a", input, gate);
    s.environment.ARC_AI_ENABLED = "false"; s.environment.ARC_AI_RESEARCH_ENABLED = "false";
    s.environment.ARC_AI_RESEARCH_EXECUTOR_URL = undefined;
    expect(s.factory.createNewCallService()).toBeNull();
    const recovery = s.factory.createRecoveryService();
    expect(await recovery.get("owner-a", view.id)).toEqual(view);
    expect(await recovery.recover("owner-a", { ...input, kind: "start" })).toEqual(view);
    expect(s.bridgeFetch).toHaveBeenCalledTimes(1);
  });

  it("does not expose write methods through recovery-only composition", async () => {
    const s = setup(); const recovery = s.factory.createRecoveryService();
    await expect(recovery.start("owner-a", input, gate)).rejects.toMatchObject({ code: "RESEARCH_UNAVAILABLE" });
    await expect(recovery.retry("owner-a", "missing-run", "factory-retry-1", gate)).rejects.toMatchObject({ code: "RESEARCH_UNAVAILABLE" });
    expect(s.f.readCounts().researchRuns).toBe(0); expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("hides owner-B reads before remote transport and rejects owner-B retry", async () => {
    const s = setup(); const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const view = await service!.start("owner-a", input, gate);
    expect(await s.factory.createRecoveryService().get("owner-b", view.id)).toBeNull();
    expect(await s.factory.createRecoveryService().recover("owner-b", { ...input, kind: "start" })).toBeNull();
    await expect(service!.retry("owner-b", view.id, "factory-retry-1", gate)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(s.bridgeFetch).toHaveBeenCalledTimes(1);
  });

  it("rechecks new-call gates at admission after service construction", async () => {
    const s = setup(); const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    s.environment.ARC_AI_RESEARCH_ENABLED = "false";
    expect(await service!.start("owner-a", input, gate)).toMatchObject({ state: "failed", backgroundAccepted: false });
    expect(s.f.readCounts()).toMatchObject({ quotaLedger: 0, aiBudgetReservations: 0 });
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("uses the operation fence for the Site signed-response nonce claim", async () => {
    const s = setup(); const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const original = D1BridgeNonceStore.prototype.claim;
    let claims = 0;
    vi.spyOn(D1BridgeNonceStore.prototype, "claim").mockImplementation(async function (this: D1BridgeNonceStore, value) {
      claims += 1;
      if (claims === 2) s.setMono(4501); // First is executor request, second is Site response.
      return original.call(this, value);
    });
    const view = await service!.start("owner-a", input, gate);
    expect(view).toMatchObject({ state: "queued", backgroundAccepted: false });
    expect(claims).toBe(2);
    expect(s.f.db.database.prepare("SELECT count(*) AS n FROM research_bridge_nonces").get()).toMatchObject({ n: 0 });
    expect(s.f.db.database.prepare("SELECT count(*) AS n FROM research_site_acceptances").get()).toMatchObject({ n: 0 });
  });

  it("fences late admission writes after a stalled initial owned read", async () => {
    vi.useFakeTimers(); const s = setup();
    const barrier = createD1OperationBarrier(s.f.db as unknown as D1Database,
      (sql) => sql.includes("FROM research_runs"));
    s.setDb(barrier.db);
    const service = s.factory.createNewCallService(); expect(service).not.toBeNull();
    const result = service!.start("owner-a", input, gate).catch((error: unknown) => error);
    await barrier.entered; s.setMono(4501); barrier.expire(); await vi.advanceTimersByTimeAsync(4501);
    expect(await result).toMatchObject({ code: "RESEARCH_UNAVAILABLE" });
    barrier.release(); await vi.advanceTimersByTimeAsync(1);
    expect(barrier.lateStarts()).toBe(0); expect(s.f.readCounts().researchRuns).toBe(0);
    expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("preserves synchronous fingerprint/provider arguments and observes a remote alias without Provider work", async () => {
    const s = setup();
    const environment: ResearchProductionEnvironment = { ...TEST_PRODUCTION_ENVIRONMENT, ARC_AI_RESEARCH_EXECUTOR: undefined,
      OPENROUTER_API_KEY: "synthetic-test-key" };
    const research = vi.fn(async () => { throw new Error("must not invoke Provider for stored remote alias"); });
    const repair = vi.fn(async () => { throw new Error("must not repair stored remote alias"); });
    const createProvider = vi.fn(() => ({ research, repair }));
    const factory = createResearchServiceFactory({ environment, getD1: () => s.f.db as unknown as D1Database,
      createProvider, now: () => NOW, createId: () => "sync-request-1", fetch: s.bridgeFetch });
    const configuration = readResearchProductionConfiguration(environment)!;
    expect(configuration).toEqual(readResearchPolicyConfiguration(environment)!.configuration);
    expect(configuration.configFingerprint).toBe("p2-bf84466e68fe0508833fac9a35e83654");
    // Active aliases require the same frozen configuration; a selector change alone changes its fingerprint.
    const remote = await s.f.research.createRemoteOrReplay({ ...s.f.remoteCommand(), configFingerprint: configuration.configFingerprint });
    const service = factory.createNewCallService()!;
    expect(createProvider).toHaveBeenCalledExactlyOnceWith({ OPENROUTER_API_KEY: "synthetic-test-key",
      ARC_AI_MODEL_RESEARCH: "moonshotai/kimi-k3", ARC_AI_MODEL_ECONOMY: "test/economy-fixed",
      researchTimeoutMs: 1200000, repairTimeoutMs: 10000, researchProfile: "kimi-low-output32k-v3" });
    expect(await service.start("owner-a", { ...input, mutationId: "sync-alias-mutation" }, gate)).toMatchObject({ id: remote.run.id, state: "queued" });
    expect(research).not.toHaveBeenCalled(); expect(repair).not.toHaveBeenCalled(); expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it("delegates stored synchronous recovery unchanged with closed remote settings", async () => {
    const s = setup({ ARC_AI_ENABLED: "false" });
    const source = await s.f.research.createOrReplay(s.f.command());
    const original = D1ResearchRepository.prototype.getPublicRun;
    const read = vi.spyOn(D1ResearchRepository.prototype, "getPublicRun").mockImplementation(function (this: D1ResearchRepository, owner, run) {
      return original.call(this, owner, run);
    });
    expect(await s.factory.createRecoveryService().get("owner-a", source.run.id)).toMatchObject({ id: source.run.id, state: "queued", backgroundAccepted: false });
    expect(read).toHaveBeenCalled(); expect(s.bridgeFetch).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "new-call", privateBinding: false }, { mode: "recovery", privateBinding: false },
    { mode: "new-call", privateBinding: true }, { mode: "recovery", privateBinding: true },
  ])("pulls a begun remote receipt through the $mode factory with private binding=$privateBinding while never reading Site credentials", async ({ mode, privateBinding }) => {
    const f = await createResearchBridgeFixture();
    cleanup.push(() => { f.db.close(); f.clientDb.close(); });
    const keyRead = vi.fn(() => { throw new Error("No Site key"); });
    const createProvider = vi.fn(() => { throw new Error("No Site Provider"); });
    forbidden.push(keyRead, createProvider, vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network")));
    const environment: ResearchProductionEnvironment = { ...TEST_PRODUCTION_ENVIRONMENT };
    if (privateBinding) Object.assign(environment, { ARC_AI_RESEARCH_BRIDGE_TRANSPORT: "service-binding-v1",
      ARC_RESEARCH_EXECUTOR: { fetch: f.executorFetch } });
    Object.defineProperty(environment, "OPENROUTER_API_KEY", { get: keyRead });
    if (mode === "recovery") { environment.ARC_AI_ENABLED = "false"; environment.ARC_AI_RESEARCH_EXECUTOR = "unknown"; }
    const factory = createResearchServiceFactory({ environment, getD1: () => f.db as unknown as D1Database,
      createProvider, fetch: privateBinding ? undefined : f.executorFetch, now: f.wallNow, monoNow: f.monoNow });
    const metadata = await f.metadata();
    f.setExecutorStatus({ jobId: f.execution.jobId, requestHash: f.execution.requestHash, dispatchState: "claimed",
      accepted: null, unsent: null, metadata, bodyState: "available" });
    const service = mode === "new-call" ? factory.createNewCallService() : factory.createRecoveryService();
    expect(service).not.toBeNull();
    const result = await service!.get("owner-a", f.execution.runId);
    expect(result).toMatchObject({ state: "ready", backgroundAccepted: false });
    expect(f.executorFetches()).toBe(2); expect(f.syntheticProviderCalls()).toBe(0);
    expect(await f.imports.reconcileMetadata(f.identity, metadata)).toMatchObject({ run: { state: "ready" } });
  });

  it("rejects a replay after a genuine remote-to-synchronous fingerprint change without invoking Provider", async () => {
    const s = setup(); await s.createStored();
    const research = vi.fn(async () => { throw new Error("No Provider replay"); });
    const repair = vi.fn(async () => { throw new Error("No Repair replay"); });
    const environment: ResearchProductionEnvironment = { ...TEST_PRODUCTION_ENVIRONMENT,
      ARC_AI_RESEARCH_EXECUTOR: undefined, OPENROUTER_API_KEY: "synthetic-test-key" };
    const factory = createResearchServiceFactory({ environment, getD1: () => s.f.db as unknown as D1Database,
      now: () => NOW, createProvider: () => ({ research, repair }), fetch: s.bridgeFetch });
    await expect(factory.createNewCallService()!.start("owner-a", input, gate)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(research).not.toHaveBeenCalled(); expect(repair).not.toHaveBeenCalled(); expect(s.bridgeFetch).not.toHaveBeenCalled();
    expect(await factory.createRecoveryService().recover("owner-a", { ...input, kind: "start" })).toMatchObject({ state: "failed" });
  });
});
