// @vitest-environment node
import { afterEach, beforeEach, expect, it } from "vitest";
import { createResearchD1, seedUser, type SqliteD1 } from "../helpers/sqlite-d1";
import { seedResearchPlanning } from "../helpers/seed-research-planning";
import { D1PlanningHistoryReader } from "../../app/server/planning/history-reader";
import { D1HistoryManager } from "../../app/server/planning/history-manager";
import { PlanningService, PlanningConflictError, PlanningNotFoundError } from "../../app/server/planning/service";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import type { GeneratePlanningRequest } from "../../app/contracts/planning-api";
import { offlinePlanningRequest } from "../offline-uat/planning-fixture";

const owner = "learner";
const start = 1800000000000;
let request: GeneratePlanningRequest;
let now: number, db: SqliteD1, planning: PlanningService, reader: D1PlanningHistoryReader, manager: D1HistoryManager;
const row = (id: string) => db.database.prepare("SELECT * FROM career_goals WHERE id=?").get(id)!;
const ref = (id: string) => ({ id, version: Number(row(id).updated_at) });
const list = (view: "plans" | "trash" | "work" = "plans") => reader.list(owner, 0, view);
const archived = (id: string, user = owner) => db.database.prepare("INSERT INTO career_goals (id,user_id,role_id,level,weekly_minutes,target_weeks,status,active_slot,created_at,updated_at) VALUES(?,?,?,'beginner',420,18,'archived',NULL,100,100)").run(id,user,flagshipBlueprint.id);
function setCurrent(id: string) {
  db.database.prepare("UPDATE career_goals SET active_slot=NULL,status='archived' WHERE user_id=?").run(owner);
  db.database.prepare("UPDATE career_goals SET active_slot=1,status='active' WHERE id=?").run(id);
}
beforeEach(async () => {
  now = start;
  db = createResearchD1();
  seedUser(db, owner);
  seedUser(db, "other");
  for (const id of ["old", "second", "active"]) archived(id);
  archived("foreign", "other");
  setCurrent("active");
  const d1 = db as unknown as D1Database;
  ({ service: planning, request } = await seedResearchPlanning(d1, owner));
  reader = new D1PlanningHistoryReader(d1, planning, () => now);
  manager = new D1HistoryManager(d1, reader, () => now);
});
afterEach(() => db.close());

it("opens empty archived basic work directly without exposing active or other accounts' records", async () => {
  await expect(reader.work(owner, "old", 0)).resolves.toEqual({ items: [], nextOffset: null });
  for (const goal of ["foreign", "active"]) {
    await expect(reader.work(owner, goal, 0)).rejects.toBeInstanceOf(PlanningNotFoundError);
  }
  expect((await list("work")).goals).toEqual([]);
});

it("keeps a private label across trash and restore without repurposing the role", async () => {
  const current = row("active");
  const old = ref("old");
  await manager.change(owner, { action: "rename", goal: old, name: "UX · Spring" });
  expect((await list()).goals[0]).toMatchObject({ id: "old", name: "UX · Spring", roleId: flagshipBlueprint.id });
  await expect(manager.change(owner, { action: "trash", goals: [old] })).rejects.toBeInstanceOf(PlanningConflictError);
  await manager.change(owner, { action: "trash", goals: [ref("old"), ref("second")] });
  expect((await list()).goals).toEqual([]);
  expect((await reader.list(owner)).goals).toEqual([]);
  await expect(reader.load(owner, "old")).rejects.toBeInstanceOf(PlanningNotFoundError);
  expect((await list("trash")).goals).toHaveLength(2);
  await manager.change(owner, { action: "restore", goals: [ref("old")] });
  expect((await list()).goals[0]?.name).toBe("UX · Spring");
  expect(row("active")).toEqual(current);
  expect(row("old").active_slot).toBeNull();
});

it("rejects stale, active, duplicate, foreign and wrong-state selections atomically", async () => {
  for (const id of ["active", "foreign", "old"]) {
    await expect(manager.change(owner, { action: "trash", goals: [ref("old"),ref(id)] })).rejects.toThrow();
    expect(row("old").status).toBe("archived");
  }
  for (const id of ["active", "foreign"]) {
    await expect(manager.change(owner, { action: "rename", goal: ref(id), name: "blocked" })).rejects.toThrow();
  }
  await expect(manager.change(owner, { action: "delete", goals: [ref("old")], confirmation: "delete-forever" })).rejects.toThrow();
  expect((await list()).goals).toHaveLength(2);
  expect((await list("trash")).goals).toEqual([]);
});

it("expires exactly at 30 days and never restores or serves expired goals", async () => {
  await manager.change(owner, { action: "trash", goals: [ref("second")] });
  now += 30 * 86400000 - 1;
  expect((await list("trash")).goals[0]?.expiresAt).toBe(now + 1);
  now++;
  expect((await list("trash")).goals).toEqual([]);
  await expect(manager.change(owner, { action: "restore", goals: [ref("second")] })).rejects.toThrow();
  await expect(reader.load(owner, "second")).rejects.toBeInstanceOf(PlanningNotFoundError);
});

async function withProgress() {
  setCurrent("old");
  const initial = await planning.generate(owner, { ...request, mutationId: "generate-old" });
  const unit = initial.workspace.dailyUnits[0]!;
  const result = await planning.appendEvent(owner, {
    mutationId: "completion-one", baseVersionId: initial.workspace.activePlanVersionId,
    event: { kind: "completed", unitId: unit.id, actualMinutes: unit.estimatedMinutes, planningDate: unit.scheduledDate },
  });
  db.database.exec("INSERT INTO proof_items(id,user_id,goal_id,title,kind) VALUES('proof-a','learner','old','My work','project'); INSERT INTO proof_assets(id,user_id,proof_id,object_key,filename,content_type,size_bytes) VALUES('asset','learner','proof-a','private-key','a.pdf','application/pdf',30)");
  setCurrent("active");
  await planning.generate(owner, { ...request, mutationId: "generate-active" });
  return result.workspace;
}

it("isolates an old tab even when two plans have the same schedule ID", async () => {
  setCurrent("old");
  const old = (await planning.generate(owner, offlinePlanningRequest(flagshipBlueprint, undefined, "source-plan"))).workspace;
  setCurrent("active");
  const current = (await planning.generate(owner, offlinePlanningRequest(flagshipBlueprint, undefined, "other-plan"))).workspace;
  expect(current.activePlanVersionId).toBe(old.activePlanVersionId);
  const unit = current.dailyUnits[0];
  const stale = { expectedGoalId: "old", baseVersionId: current.activePlanVersionId, mutationId: "old-tab" };
  await expect(planning.appendEvent(owner, { ...stale, event: {
    kind: "completed", unitId: unit.id, actualMinutes: unit.estimatedMinutes, planningDate: unit.scheduledDate,
  } })).rejects.toBeInstanceOf(PlanningConflictError);
  await expect(planning.discardReplan(owner, { ...stale, candidatePlanVersionId: "candidate" })).rejects.toBeInstanceOf(PlanningConflictError);
  expect(await planning.getWorkspace(owner)).toEqual(current);
  expect((await reader.load(owner, "old")).workspace).toEqual(old);
});

it("keeps legacy completed tasks, including imported units without a matching event, once", async () => {
  db.database.exec(`INSERT INTO learning_tasks(id,user_id,goal_id,unit_id,title,deliverable,status,sort_order)
    VALUES ('task-a','learner','old','a','Prototype','A','completed',1), ('task-b','learner','old','b','Retrospective','B','completed',2);
    INSERT INTO learning_events(id,user_id,goal_id,task_id,mutation_id,kind) VALUES ('event-a','learner','old','a','mark-a','completed')`);
  await manager.change(owner, { action: "trash", goals: [ref("old")] });
  now += 30 * 86400000;
  expect((await reader.work(owner, "old", 0)).items.map(x => x.title).sort()).toEqual(["Prototype","Retrospective"]);
});

it("keeps a historical sample readable but never activates it", async () => {
  setCurrent("old");
  const sample = await planning.generate(owner, offlinePlanningRequest());
  setCurrent("active");
  const before = row("active");
  expect((await reader.load(owner, "old")).workspace).toEqual(sample.workspace);
  await expect(manager.change(owner, { action: "activate", goal: ref("old"), current: ref("active") }))
    .rejects.toBeInstanceOf(PlanningConflictError);
  expect(row("active")).toEqual(before);
  expect(row("old").status).toBe("archived");
  const history = await list();
  expect(history.goals.find(g => g.id === "old")).toMatchObject({ hasWorkspace: true, hasResearchSource: false });
  expect(history.current).toMatchObject({ hasResearchSource: false });
  expect((await reader.list(owner)).goals[0]).not.toHaveProperty("hasResearchSource");
});

it("switches only a loadable research plan even with the sample role ID and can switch back", async () => {
  const old = await withProgress();
  const history = await list();
  expect(history.current).toMatchObject({ roleId: flagshipBlueprint.id, hasResearchSource: true });
  expect(history.goals.find(g => g.id === "old")).toMatchObject({ roleId: flagshipBlueprint.id, hasResearchSource: true });
  expect(history.goals.find(g => g.id === "second")).toMatchObject({ hasWorkspace: false, hasResearchSource: false });
  const original = await planning.getWorkspace(owner);
  const input = { action: "activate" as const, goal: ref("old"), current: ref("active") };
  await expect(manager.change(owner, { ...input, current: null })).rejects.toThrow();
  await expect(manager.change(owner, { ...input, current: { id: "active", version: 0 } })).rejects.toThrow();
  await expect(manager.change(owner, { ...input, goal: ref("second") })).rejects.toThrow();
  db.failAtBatchStatement = 2;
  await expect(manager.change(owner, input)).rejects.toThrow();
  expect(row("active").active_slot).toBe(1);
  db.failAtBatchStatement = null;
  await manager.change(owner, input);
  expect(await planning.getWorkspace(owner)).toEqual(old);
  expect((await reader.load(owner,"active")).workspace).toEqual(original);
  await expect(manager.change(owner, input)).rejects.toThrow();
  await manager.change(owner, { action: "activate", goal: ref("active"), current: ref("old") });
  expect(await planning.getWorkspace(owner)).toEqual(original);
  expect((await reader.load(owner,"old")).workspace).toEqual(old);
  expect(db.database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
}, 30000);

it.each(["expire", "delete"])("keeps earned work accessible after %s without exposing a plan or a different owner", async mode => {
  await withProgress();
  const current = row("active");
  await manager.change(owner, { action: "trash", goals: [ref("old")] });
  if (mode === "expire") now += 30 * 86400000;
  else await manager.change(owner, { action: "delete", goals: [ref("old")], confirmation: "delete-forever" });
  expect((await list("trash")).goals).toHaveLength(0);
  expect((await list("work")).goals.map(g => g.id)).toEqual(["old"]);
  const work = await reader.work(owner, "old", 0);
  expect(work.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "proof", title: "My work", asset: true }),
    expect.objectContaining({ kind: "completed" }),
  ]));
  expect(JSON.stringify(work)).not.toContain("private-key");
  await expect(reader.work("other", "old", 0)).rejects.toBeInstanceOf(PlanningNotFoundError);
  await expect(reader.load(owner, "old")).rejects.toBeInstanceOf(PlanningNotFoundError);
  await expect(manager.change(owner, {action:"restore", goals:[ref("old")]})).rejects.toThrow();
  expect(row("active")).toEqual(current);
  expect(db.database.prepare("SELECT count(*) n FROM proof_assets").get()?.n).toBe(1);
  expect(db.database.prepare("SELECT count(*) n FROM planning_events").get()?.n).toBe(1);
  expect(db.database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
}, 30000);
