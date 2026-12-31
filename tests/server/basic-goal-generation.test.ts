// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createResearchD1, seedUser } from "../helpers/sqlite-d1";
import { seedResearchPlanning } from "../helpers/seed-research-planning";
import { offlinePlanningRequest } from "../offline-uat/planning-fixture";

async function basicGoal(ownerId = "owner") {
  const db = createResearchD1();
  seedUser(db, "owner");
  if (ownerId !== "owner") seedUser(db, ownerId);
  db.database.exec(`
    INSERT INTO career_goals (id,user_id,role_id,level,weekly_minutes,target_weeks,status,active_slot)
      VALUES ('basic-goal','owner','Designer','advanced',210,12,'active',1);
    INSERT INTO learning_tasks (id,user_id,goal_id,unit_id,title,deliverable,status,sort_order)
      VALUES ('task','owner','basic-goal','unit-1','Sketch','Study','completed',1);
    INSERT INTO learning_events (id,user_id,goal_id,task_id,mutation_id,kind)
      VALUES ('event','owner','basic-goal','task','done-1','completed');
    INSERT INTO proof_items (id,user_id,goal_id,source_task_id,title,kind)
      VALUES ('proof','owner','basic-goal','task','Sketch','project');
  `);
  const d1 = db as unknown as D1Database;
  const { repository, service, request, blueprint } = await seedResearchPlanning(d1, ownerId);
  const input = { ...request, newGoal: { previousGoalId: "basic-goal", previousKind: "basic" } };
  const goals = () => db.database.prepare(`SELECT id,role_id,level,weekly_minutes,target_weeks,status,active_slot
    FROM career_goals ORDER BY active_slot`).all();
  const work = () => ["learning_tasks", "learning_events", "proof_items"].map(table =>
    db.database.prepare(`SELECT * FROM ${table}`).all());
  return { db, repository, service, input, request, goals, work, blueprint };
}

describe("archiving a basic goal during adaptive generation", () => {
  it("keeps the basic goal and its records intact, activates a researched plan and replays once", async () => {
    const { db, service, input, goals, work, blueprint } = await basicGoal();
    try {
      const [old] = goals();
      const records = work();
      const created = await service.generateResponse("owner", input);
      expect(created.sourceContext?.reference).toMatchObject({ source: "research", packageId: "research-package-basic" });
      expect(created.result.workspace.events).toEqual([]);
      expect(await service.getWorkspace("owner")).toEqual(created.result.workspace);
      expect(await service.generateResponse("owner", input)).toEqual(created);
      expect(goals()).toEqual([
        { ...old, status: "archived", active_slot: null },
        { id: created.result.workspace.goalId, role_id: blueprint.name, level: "advanced",
          weekly_minutes: 420, target_weeks: 18, status: "active", active_slot: 1 },
      ]);
      expect(work()).toEqual(records);
      expect(db.database.prepare("SELECT goal_id FROM planning_workspaces").all()).toEqual([{ goal_id: created.result.workspace.goalId }]);
    } finally { db.close(); }
  });

  it("accepts a legacy cloud ID only for the basic goal and gives its successor a planning ID", async () => {
    const { db, service, input } = await basicGoal("legacy-owner");
    try {
      const previousGoalId = "Legacy_Goal:01";
      db.database.prepare(`INSERT INTO career_goals (id,user_id,role_id,level,weekly_minutes,target_weeks,status,active_slot)
        VALUES (?1,'legacy-owner','Designer','new',180,10,'active',1)`).run(previousGoalId);
      expect(await service.getWorkspaceResponse("legacy-owner")).toEqual({ workspace: null, sourceContext: null });
      await expect(service.generate("legacy-owner", { ...input, newGoal: { previousGoalId } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
      const result = await service.generate("legacy-owner", { ...input, newGoal: { previousGoalId, previousKind: "basic" } });
      expect(result.workspace.goalId).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
      expect(await service.getWorkspace("legacy-owner")).toEqual(result.workspace);
      expect(db.database.prepare("SELECT status FROM career_goals WHERE id=?1").get(previousGoalId)).toEqual({ status: "archived" });
      expect(await service.getWorkspace("owner")).toBeNull();
    } finally { db.close(); }
  });

  it("rolls back the swap if generation fails after the active slot moves", async () => {
    const { db, service, input, goals, work } = await basicGoal();
    try {
      const original = goals();
      const records = work();
      db.failAtBatchStatement = 4;
      await expect(service.generate("owner", input)).rejects.toMatchObject({ code: "PLANNING_UNAVAILABLE" });
      expect(goals()).toEqual(original);
      expect(work()).toEqual(records);
      expect(await service.getWorkspace("owner")).toBeNull();
      db.failAtBatchStatement = null;
      await service.generate("owner", input);
      expect(goals()).toHaveLength(2);
    } finally { db.close(); }
  });

  it("rejects stale goals, curated swaps, and a basic swap against an adaptive goal", async () => {
    const { db, service, input, request, goals } = await basicGoal();
    try {
      const original = goals();
      await expect(service.generate("owner", { ...input, newGoal: { previousGoalId: "other", previousKind: "basic" } }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      await expect(service.generate("owner", { ...offlinePlanningRequest(), newGoal: input.newGoal }))
        .rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(service.generate("owner", { ...input, newGoal: { previousGoalId: "basic-goal" } }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect(goals()).toEqual(original);
      const adaptive = await service.generate("owner", request);
      await expect(service.generate("owner", input)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await service.getWorkspace("owner")).toEqual(adaptive.workspace);
      expect(goals()).toEqual([{ ...original[0], weekly_minutes: 420 }]);
    } finally { db.close(); }
  });

  it("returns the winning save if an identical request commits after receipt lookup", async () => {
    const { db, repository, service, input, goals } = await basicGoal();
    try {
      const findMutation = repository.findMutation.bind(repository);
      let winner: unknown;
      vi.spyOn(repository, "findMutation").mockImplementationOnce(async lookup => {
        const result = await findMutation(lookup);
        winner = await service.generateResponse("owner", input);
        return result;
      });
      expect(await service.generateResponse("owner", input)).toEqual(winner);
      expect(goals()).toHaveLength(2);
    } finally { db.close(); }
  });

  it("does not accept a receipt from a different basic goal or source", async () => {
    const { db, service, input, goals } = await basicGoal();
    try {
      await service.generate("owner", input);
      const after = goals();
      await expect(service.generate("owner", { ...input, newGoal: { ...input.newGoal, previousGoalId: "other" } }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      await expect(service.generate("owner", { ...input, source: { source: "research", researchRunId: "other-run" } }))
        .rejects.toMatchObject({ code: "CONFLICT" });
      expect(goals()).toEqual(after);
    } finally { db.close(); }
  });

  it("checks the basic goal is still unplanned inside the write batch", async () => {
    const { db, service, input, request, goals } = await basicGoal();
    try {
      const batch = db.batch.bind(db);
      vi.spyOn(db, "batch").mockImplementationOnce(async statements => {
        await service.generate("owner", request);
        return batch(statements);
      });
      await expect(service.generate("owner", input)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(goals()).toMatchObject([{ id: "basic-goal", status: "active", active_slot: 1 }]);
      expect((await service.getWorkspace("owner"))?.goalId).toBe("basic-goal");
    } finally { db.close(); }
  });
});
