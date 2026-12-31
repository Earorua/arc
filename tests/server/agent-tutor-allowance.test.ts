import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createResearchD1, seedUser } from "../helpers/sqlite-d1";
import { readTutorAllowance } from "../../app/server/agents/configuration";
import { D1AgentRepository, type AgentReservation } from "../../app/server/agents/repository";

const settings = {
  ARC_ADMIN_EMAILS: "alice@example.test,bob@example.test",
  ARC_AGENT_TUTOR_ADMIN: JSON.stringify({ userId: "alice", email: "Alice@EXAMPLE.test" }),
  ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "10000000",
};
const limits = { userDailyMicros: 2_000_000, siteDailyMicros: 5_000_000, siteMonthlyMicros: 5_000_000 };
const today = Date.UTC(2026, 8, 15);
const tomorrow = today + 86_400_000;
function fixture(overrides: Record<string, unknown> = {}) {
  const db = createResearchD1();
  for (const owner of ["alice", "bob", "carol"]) seedUser(db, owner);
  db.database.exec("UPDATE users SET email_verified=1");
  db.database.exec(readFileSync("drizzle/0013_learning_agents.sql", "utf8"));
  const repository = new D1AgentRepository(db as unknown as D1Database, readTutorAllowance({ ...settings, ...overrides }));
  let next = 0;
  function request(values: Partial<AgentReservation> = {}): AgentReservation {
    return { id: "q-" + next++, ownerId: "alice", goalId: "goal", kind: "tutor", message: "Explain", context: "{}",
      workspaceId: "workspace", baseVersionId: "plan", revision: 1, model: "test/tutor", effort: "low",
      reservedMicros: 500_000, fingerprint: "synthetic", createdAt: today, ...values };
  }
  async function complete(values: Partial<AgentReservation> = {}) {
    const run = request(values);
    expect(await repository.reserve(run, limits)).toBe(true);
    const stored = await repository.find(run.ownerId, run.goalId, run.id);
    await repository.update(stored!, { status: "complete" });
  }
  return { db, repository, request, complete };
}

describe("separate daily tutoring allowance", () => {
  it("counts earlier reservations, across goals and effort levels, up to the exact UTC daily limit", async () => {
    const { db, repository, request, complete } = fixture();
    try {
      for (let i = 0; i < 19; i++) await complete({ goalId: "goal-" + i, effort: i % 2 ? "low" : "high" });
      const last = request({ goalId: "a", createdAt: tomorrow - 1 });
      const other = request({ goalId: "b", createdAt: tomorrow - 1 });
      const result = await Promise.all([repository.reserve(last, limits), repository.reserve(other, limits)]);
      expect(result.filter(Boolean)).toHaveLength(1);
      expect(await repository.reserve(request({ goalId: "c", createdAt: tomorrow - 1 }), limits)).toBe(false);
      await complete({ createdAt: tomorrow });
    } finally { db.close(); }
  });

  it("retains both shared limits and the standard account limit for planners and other admins", async () => {
    const { db, repository, request, complete } = fixture();
    try {
      await complete({ reservedMicros: 9_500_000 });
      await complete({ kind: "planner", reservedMicros: 2_000_000 });
      expect(await repository.reserve(request({ kind: "planner" }), limits)).toBe(false);
      await complete({ ownerId: "bob", reservedMicros: 2_000_000 });
      expect(await repository.reserve(request({ ownerId: "bob" }), limits)).toBe(false);
      await complete({ ownerId: "carol", reservedMicros: 1_000_000 });
      const regular = request({ ownerId: "carol" });
      expect(await repository.reserve(regular, { ...limits, siteMonthlyMicros: 8_000_000 })).toBe(false);
      expect(await repository.reserve({ ...regular, createdAt: tomorrow }, limits)).toBe(false);
      await complete();
      expect(await repository.reserve(request(), limits)).toBe(false);
      await complete({ createdAt: tomorrow });
      await complete({ ownerId: "bob", createdAt: Date.UTC(2026, 9, 1) });
    } finally { db.close(); }
  });

  it("requires a separate server grant and a bounded, integer tutor allowance", () => {
    expect(readTutorAllowance(settings)).toEqual({ userId: "alice", email: "alice@example.test", limitMicros: 10_000_000 });
    expect(readTutorAllowance({ ...settings, ARC_AGENT_TUTOR_ADMIN: undefined,
      ARC_RESEARCH_UNLIMITED_ADMIN: settings.ARC_AGENT_TUTOR_ADMIN })).toBeNull();
    expect(readTutorAllowance({ ...settings, ARC_AGENT_TUTOR_ADMIN: JSON.stringify({ userId: "alice", email: "alice@example.test", extra: true }) })).toBeNull();
    expect(readTutorAllowance({ ...settings, ARC_ADMIN_EMAILS: "*" })).toBeNull();
    expect(readTutorAllowance({ ...settings, ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "10000001" })).toBeNull();
  });

  it.each([
    { ARC_AGENT_TUTOR_ADMIN: undefined },
    { ARC_AGENT_TUTOR_ADMIN: "invalid" },
    { ARC_AGENT_TUTOR_ADMIN: JSON.stringify({ userId: "bob", email: "alice@example.test" }) },
    { ARC_AGENT_TUTOR_ADMIN: JSON.stringify({ userId: "alice", email: "bob@example.test" }) },
    { ARC_ADMIN_EMAILS: "bob@example.test" },
    { ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "10000001" },
    { ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "0" },
    { ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "1e7" },
    { ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: undefined },
  ])("does not grant an exception with invalid configuration or mismatched identity %#", async overrides => {
    const { db, repository, request, complete } = fixture(overrides);
    try {
      await complete({ reservedMicros: 2_000_000 });
      expect(await repository.reserve(request(), limits)).toBe(false);
    } finally { db.close(); }
  });

  it("includes existing tutor holds, leaves released holds at zero and never adds the common allowance", async () => {
    const { db, repository, request } = fixture({ ARC_AGENT_ADMIN_TUTOR_DAILY_BUDGET_MICROS: "1000000" });
    try {
      const before = new D1AgentRepository(db as unknown as D1Database);
      const run = request();
      expect(await before.reserve(run, limits)).toBe(true);
      const earlier = await before.find(run.ownerId, run.goalId, run.id);
      await before.update(earlier!, { status: "failed" });
      expect(await repository.reserve(request({ reservedMicros: 500_001 }), limits)).toBe(false);
      db.database.prepare("UPDATE learning_agent_runs SET reserved_micros=0 WHERE id=?1").run(run.id);
      expect(await repository.reserve(request({ reservedMicros: 1_000_000 }), limits)).toBe(true);
      expect(await repository.reserve(request({ goalId: "next" }), limits)).toBe(false);
    } finally { db.close(); }
  });

  it("rechecks verification at reservation time and keeps duplicate and in-flight guards", async () => {
    const { db, repository, request } = fixture();
    try {
      const run = request({ reservedMicros: 2_000_000 });
      expect(await repository.reserve(run, limits)).toBe(true);
      expect(await repository.reserve(run, limits)).toBe(false);
      expect(await repository.reserve(request(), limits)).toBe(false);
      db.database.exec("UPDATE users SET email_verified=0 WHERE id='alice'");
      expect(await repository.reserve(request({ goalId: "second" }), limits)).toBe(false);
      db.database.exec("UPDATE users SET email_verified=1, email='changed@example.test' WHERE id='alice'");
      expect(await repository.reserve(request({ goalId: "second" }), limits)).toBe(false);
    } finally { db.close(); }
  });
});
