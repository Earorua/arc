// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArcCloudClient } from "../../app/lib/cloud-client";
import { createDemoState } from "../../app/lib/demo-store";
import { flagshipRole } from "../../app/data/flagship-role";
import { D1CloudRepository } from "../../app/server/cloud/d1-cloud-repository";
import { CloudService } from "../../app/server/cloud/service";
import { createLearningEventHandler, createMigrationHandler, createWorkspaceHandlers } from "../../app/server/http/cloud-route-factories";
import { seedResearchPlanning } from "../helpers/seed-research-planning";
import { createResearchD1, seedUser, type SqliteD1 } from "../helpers/sqlite-d1";

const owner = "basic-owner";
const other = "other-owner";
const setup = { ...createDemoState().setup, roleId: "Designer" };
const unit = flagshipRole.today;
const completion = { mutationId: "completion-old", unitId: unit.id, title: unit.title,
  deliverable: unit.deliverable, skillIds: unit.skillIds };
let db: SqliteD1;
let service: CloudService;
let previousGoalId: string;
async function firstSetup() {
  const { researchRunId, blueprint } = await seedResearchPlanning(db as unknown as D1Database, other);
  return { researchRunId, state: { ...createDemoState(), setup: { ...setup, roleId: blueprint.name } } };
}
function switchGoalInAnotherTab() {
  const activeGoalId = "next-goal";
  db.database.prepare("UPDATE career_goals SET status='archived', active_slot=NULL WHERE user_id=? AND id=?")
    .run(owner, previousGoalId);
  db.database.prepare(`INSERT INTO career_goals(id,user_id,role_id,level,weekly_minutes,target_weeks,status,active_slot)
    SELECT ?,user_id,role_id,level,?,target_weeks,'active',1 FROM career_goals WHERE id=?`)
    .run(activeGoalId, setup.weeklyMinutes, previousGoalId);
  return activeGoalId;
}
const goals = () => db.database.prepare("SELECT * FROM career_goals ORDER BY id").all();
const records = (goalId: string) => ["learning_events", "proof_items", "proof_assets"].map(table =>
  db.database.prepare(table === "proof_assets"
    ? "SELECT * FROM proof_assets WHERE proof_id IN (SELECT id FROM proof_items WHERE goal_id=?)"
    : `SELECT * FROM ${table} WHERE goal_id=?`).all(goalId));

beforeEach(async () => {
  db = createResearchD1();
  seedUser(db, owner);
  seedUser(db, other);
  service = new CloudService(new D1CloudRepository(db as unknown as D1Database, { now: () => new Date("2026-09-05T00:00:00Z") }));
  const initial = await service.importLocalState(owner, { migrationId: "initial-goal", consent: true,
    state: { ...createDemoState(), setup } });
  previousGoalId = initial.activeGoalId!;
  // Existing installs used a globally keyed proof-<unit> ID and an unscoped task ID.
  db.database.prepare(`INSERT INTO learning_events (id,user_id,goal_id,task_id,mutation_id,kind,payload_json)
    VALUES ('old-event',?,?,?,'legacy-completion','completed','{}')`).run(owner, previousGoalId, unit.id);
  db.database.prepare(`INSERT INTO proof_items (id,user_id,goal_id,source_task_id,title,kind)
    VALUES (?,?,?,?,?,'completion')`).run(`proof-${unit.id}`, owner, previousGoalId, unit.id, unit.deliverable);
  db.database.prepare(`INSERT INTO proof_assets (id,user_id,proof_id,object_key,filename,content_type,size_bytes)
    SELECT 'old-asset', user_id, id, 'old-asset-key', 'example.txt', 'text/plain', 16 FROM proof_items WHERE goal_id=?`).run(previousGoalId);
});
afterEach(() => db.close());

function routeDependencies() {
  return {
    requireUser: async () => ({ id: owner, name: "Learner", email: "learner@example.test" }),
    createService: () => service, rateLimiter: { reserve: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    recordEvent: async () => {},
  };
}

function cloudClient() {
  const deps = routeDependencies();
  const { PUT } = createWorkspaceHandlers(deps);
  const complete = createLearningEventHandler(deps);
  const migrate = createMigrationHandler(deps);
  return createArcCloudClient({ fetch: async (input, init) => {
    const request = new Request(new URL(String(input), "https://arc.example"), init);
    if (input === "/api/workspace" && init?.method === "PUT") return PUT(request);
    if (input === "/api/learning/events" && init?.method === "POST") return complete(request);
    if (input === "/api/migrations/local-state" && init?.method === "POST") return migrate(request);
    throw new Error("Unexpected request.");
  } });
}

describe("basic goal write guards", () => {
  it.each(["setup", "completion"])("protects %s writes and their offline replays after a switch", async operation => {
    const client = cloudClient();
    const id = "tab-before-archive";
    const createdAt = new Date().toISOString();
    const edited = { ...setup, weeklyMinutes: 180 };
    const write = (goalId: string, mutationId: string) => operation === "setup"
      ? client.saveSetup(edited, mutationId, undefined, undefined, goalId)
      : client.completeUnit(unit, mutationId, goalId);
    const first = await write(previousGoalId, id);
    expect(await write(previousGoalId, id)).toEqual(first);
    const next = switchGoalInAnotherTab();
    const active = await service.getWorkspace(owner);
    const archivedWork = records(previousGoalId);
    const conflict = { status: 409, code: "CONFLICT" };
    await expect(write(previousGoalId, "tab-after-archive")).rejects.toMatchObject(conflict);
    await expect(write(previousGoalId, id)).rejects.toMatchObject(conflict);
    await expect(write(next, id)).rejects.toMatchObject(conflict);
    const offlineId = "offline-tab-save";
    const offline = operation === "setup" ? client.replay({
      kind: "save-setup", id: offlineId, createdAt,
      payload: { mutationId: offlineId, setup: edited, expectedGoalId: previousGoalId },
    }) : client.replay({
      kind: "complete-unit", id: offlineId, createdAt,
      payload: { ...completion, mutationId: offlineId, expectedGoalId: previousGoalId },
    });
    await expect(offline).rejects.toMatchObject(conflict);
    expect(await service.getWorkspace(owner)).toEqual(active);
    expect(records(previousGoalId)).toEqual(archivedWork);
  });

  it.each(["setup", "completion"])("rolls back a %s write racing a replacement at the batch boundary", async operation => {
    const client = cloudClient();
    const batch = db.batch.bind(db);
    const before = records(previousGoalId);
    vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
      switchGoalInAnotherTab();
      return batch(statements);
    });
    const pending = operation === "setup"
      ? client.saveSetup({ ...setup, weeklyMinutes: 160 }, "race-save", undefined, undefined, previousGoalId)
      : client.completeUnit({ ...unit, id: "unit-race" }, "race-save", previousGoalId);
    await expect(pending).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(goals()).toHaveLength(2);
    expect(records(previousGoalId)).toEqual(before);
    expect((await service.getWorkspace(owner))?.state).toEqual({ setup, completedUnitIds: [], proofs: [] });
    expect(db.database.prepare("SELECT * FROM idempotency_records WHERE mutation_id='race-save'").all()).toEqual([]);
  });
});

describe("basic goal archive boundaries", () => {
  it("rejects a direct basic-to-basic replacement without touching the active goal or its work", async () => {
    const original = goals();
    const earned = records(previousGoalId);
    const body = { intent: "new-basic-goal", previousGoalId, mutationId: "new-basic-mutation", setup };
    const response = await createWorkspaceHandlers(routeDependencies()).PUT(new Request("https://arc.example/api/workspace", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_INPUT" } });
    await expect(service.saveSetup(owner, body)).rejects.toThrow();
    expect(goals()).toEqual(original);
    expect(records(previousGoalId)).toEqual(earned);
  });

  it("rejects a retired creation intent even for a snapshot with no history", async () => {
    const original = goals();
    const response = await createMigrationHandler(routeDependencies())(new Request("https://arc.example/api/migrations/local-state", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        migrationId: "invalid-creation", consent: true, intent: "first-goal", conflictResolution: "reject",
        state: { ...createDemoState(), setup },
      }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "INVALID_INPUT" } });
    expect(goals()).toEqual(original);
  });

  it("protects an occupied goal from research activation while retaining explicit local import", async () => {
    const original = goals();
    const earned = records(previousGoalId);
    const state = { ...createDemoState(), setup: { ...setup, weeklyMinutes: 160 } };
    const client = cloudClient();
    await expect(client.saveSetup(state.setup, "save-occupied", undefined, "research-setup"))
      .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(db.database.prepare("SELECT * FROM idempotency_records WHERE mutation_id='save-occupied'").all()).toEqual([]);
    await expect(client.importLocal(state, "reject", "activation-occupied", undefined, "research-setup", null, "run-occupied"))
      .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(goals()).toEqual(original);
    expect(records(previousGoalId)).toEqual(earned);
    expect(await service.getWorkspace(owner)).toMatchObject({ activeGoalId: previousGoalId, state: { setup } });
    await expect(client.importLocal({ ...state, completedUnitIds: ["from-device"] }, "reject", "explicit-import"))
      .resolves.toMatchObject({ status: "imported", activeGoalId: previousGoalId });
    expect((await service.getWorkspace(owner))?.state.setup).toEqual(state.setup);
    expect(records(previousGoalId)[0]).toEqual(expect.arrayContaining(earned[0]));
    expect(records(previousGoalId).slice(1)).toEqual(earned.slice(1));
  });

  it("does not reuse another tab's same-role empty goal for a new activation", async () => {
    const activeGoalId = switchGoalInAnotherTab();
    const previous = await service.getWorkspace(owner);
    const state = { ...createDemoState(), setup: { ...setup, weeklyMinutes: 150 } };
    await expect(cloudClient().importLocal(state, "reject", "activation-fresh", undefined, "research-setup", null, "run-fresh"))
      .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(await service.getWorkspace(owner)).toEqual(previous);
    expect(records(activeGoalId)).toEqual([[], [], []]);
    expect(db.database.prepare("SELECT * FROM migration_runs WHERE migration_id='activation-fresh'").all()).toEqual([]);
  });

  it("keeps an exact activation replay idempotent after work begins, without accepting another request's receipt", async () => {
    const id = "new-activation";
    const { state, researchRunId } = await firstSetup();
    const activate = (request = state) => service.importLocalState(other, {
      migrationId: id, consent: true, state: request, intent: "research-setup", expectedGoalId: null, researchRunId,
    });
    const result = await activate();
    expect(result.status).toBe("imported");
    await service.recordCompletion(other, completion);
    const saved = await service.getWorkspace(other);
    await expect(activate()).resolves.toEqual({ ...result, status: "already-imported" });
    await expect(activate({ ...state, setup: { ...state.setup, weeklyMinutes: 150 } })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await service.getWorkspace(other)).toEqual(saved);
    expect(db.database.prepare("SELECT * FROM migration_runs WHERE migration_id=?").all(id)).toHaveLength(1);
  });

  it("returns the same new goal when a concurrent retry commits first", async () => {
    const { state, researchRunId } = await firstSetup();
    const activate = () => service.importLocalState(other, {
      migrationId: "activation-duplicate", consent: true, intent: "research-setup", expectedGoalId: null, researchRunId, state,
    });
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
      const winner = await activate();
      expect(winner.status).toBe("imported");
      return batch(statements);
    });
    const retry = await activate();
    expect(retry.status).toBe("already-imported");
    expect(await service.getWorkspace(other)).toMatchObject({ activeGoalId: retry.activeGoalId, state });
    expect(db.database.prepare("SELECT id FROM career_goals WHERE user_id=?").all(other)).toEqual([{ id: retry.activeGoalId }]);
  });

  it("rolls back a new activation when another tab creates the same role during the write", async () => {
    const { state, researchRunId } = await firstSetup();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
      await service.importLocalState(other, { migrationId: "other-tab", consent: true, state });
      return batch(statements);
    });
    await expect(service.importLocalState(other, {
      migrationId: "racing-activation", researchRunId, consent: true, intent: "research-setup", expectedGoalId: null,
      state: { ...state, setup: { ...state.setup, weeklyMinutes: 150 } },
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await service.getWorkspace(other))?.state).toEqual(state);
    expect(db.database.prepare("SELECT migration_id FROM migration_runs WHERE user_id=?").all(other)).toEqual([{ migration_id: "other-tab" }]);
  });

  it("rejects an activation guard on a standard import", async () => {
    await expect(service.importLocalState(other, {
      migrationId: "ordinary-import", consent: true, state: createDemoState(), expectedGoalId: null,
    })).rejects.toMatchObject({ name: "ZodError" });
    expect(await service.getWorkspace(other)).toBeNull();
  });

  it("keeps research activation compatible with a matching empty legacy goal", async () => {
    const activeGoalId = switchGoalInAnotherTab();
    const state = { ...createDemoState(), setup: { ...setup, weeklyMinutes: 160 } };
    await expect(cloudClient().importLocal(state, "reject", "activate-empty", undefined, "research-setup"))
      .rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    await expect(service.importLocalState(owner, { state, consent: true, migrationId: "activate-empty", intent: "research-setup" }))
      .resolves.toMatchObject({ status: "imported", activeGoalId });
    expect(await service.getWorkspace(owner)).toMatchObject({ activeGoalId, state });
  });

  it.each(["event", "proof"])("rolls back activation if another tab adds a %s to an empty goal", async kind => {
    const goalId = switchGoalInAnotherTab();
    const original = goals();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
      if (kind === "event") {
        db.database.prepare(`INSERT INTO learning_events (id,user_id,goal_id,task_id,mutation_id,kind,payload_json)
          VALUES ('new-event',?,?,?,'racing-completion','completed','{}')`).run(owner, goalId, unit.id);
      } else {
        db.database.prepare(`INSERT INTO proof_items (id,user_id,goal_id,title,kind)
          VALUES ('new-proof',?,?,?,'note')`).run(owner, goalId, "Current notes");
      }
      return batch(statements);
    });
    const state = { ...createDemoState(), setup: { ...setup, weeklyMinutes: 190 } };
    await expect(service.importLocalState(owner, { state, consent: true, migrationId: "activation-race", intent: "research-setup" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(goals()).toEqual(original);
    expect(records(goalId)[kind === "event" ? 0 : 1]).toHaveLength(1);
    expect(db.database.prepare("SELECT * FROM migration_runs WHERE migration_id='activation-race'").all()).toEqual([]);
  });

  it("keeps independent completion proofs for the same unit in both goals and across users", async () => {
    const original = records(previousGoalId);
    await service.importLocalState(other, { migrationId: "other-goal", consent: true, state: createDemoState() });
    await service.recordCompletion(other, completion);
    const next = switchGoalInAnotherTab();
    await service.recordCompletion(owner, { ...completion, mutationId: "completion-new" });
    const current = await service.getWorkspace(owner);
    expect(current?.activeGoalId).toBe(next);
    expect(current?.state.proofs).toHaveLength(1);
    expect(current?.state.proofs[0].id).not.toBe(`proof-${unit.id}`);
    expect((await service.getWorkspace(other))?.state.proofs).toHaveLength(1);
    expect(db.database.prepare("SELECT proof_id FROM proof_assets WHERE id='old-asset'").get())
      .toEqual({ proof_id: `proof-${unit.id}` });
    expect(records(previousGoalId)).toEqual(original);
    expect(db.database.prepare("SELECT count(*) AS n FROM proof_items").get()).toEqual({ n: 3 });
  });
});
