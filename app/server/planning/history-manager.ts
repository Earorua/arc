import { historyChangeSchema, historyIdSchema, trashLifetime, type HistoryChange, type HistoryRef } from "../../contracts/planning-history";
import { planningWorkspaceResponseSchema } from "../../contracts/planning-api";
import type { D1PlanningHistoryReader } from "./history-reader";
import { PlanningConflictError, PlanningUnavailableError } from "./service";

// updated_at is a compare-and-swap token, including for two edits in one millisecond.
// Every guarded update must change one row. SQLite rolls back the entire batch
// if any condition fails, including the interval between the two active-slot writes.
export class D1HistoryManager {
  constructor(private readonly db: D1Database, private readonly reader: Pick<D1PlanningHistoryReader, "load">,
    private readonly clock: () => number = Date.now) {}

  async change(owner: string, input: HistoryChange): Promise<void> {
    const user = historyIdSchema.parse(owner);
    const action = historyChangeSchema.parse(input);
    const statements: D1PreparedStatement[] = [];
    const guard = (statement: D1PreparedStatement) => {
      statements.push(statement, this.db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('') END AS history_guard"));
    };
    const update = (target: HistoryRef, from: "archived" | "trashed", to: "archived" | "trashed" | "deleted") => {
      const now = this.clock();
      guard(this.db.prepare(`UPDATE career_goals SET status=?1, updated_at=MAX(updated_at+1, ?2)
        WHERE user_id=?3 AND id=?4 AND updated_at=?5 AND status=?6 AND active_slot IS NULL
          AND (status!='trashed' OR updated_at>?7)`)
        .bind(to, now, user, target.id, target.version, from, now - trashLifetime));
    };

    if (action.action === "activate") {
      const { goal, current } = action;
      if (goal.id === current?.id) throw new PlanningConflictError();
      // Replay locked sources and validate the saved workspace before touching the active plan.
      const { workspace, sourceContext } = planningWorkspaceResponseSchema.parse(await this.reader.load(user, goal.id));
      if (!workspace || sourceContext?.reference.source !== "research" || workspace.goalId !== goal.id) throw new PlanningConflictError();
      const now = this.clock();
      if (current) {
        guard(this.db.prepare(`UPDATE career_goals SET status='archived', active_slot=NULL, updated_at=MAX(updated_at+1,?1)
          WHERE user_id=?2 AND id=?3 AND status='active' AND active_slot=1 AND updated_at=?4`)
          .bind(now, user, current.id, current.version));
      }
      guard(this.db.prepare(`UPDATE career_goals SET status='active', active_slot=1, updated_at=MAX(updated_at+1,?1)
        WHERE user_id=?2 AND id=?3 AND updated_at=?4 AND status='archived' AND active_slot IS NULL
          AND NOT EXISTS (SELECT 1 FROM career_goals WHERE user_id=?2 AND active_slot=1)
          AND EXISTS (SELECT 1 FROM planning_workspaces WHERE user_id=?2 AND goal_id=?3 AND id=?5
            AND revision=?6 AND active_plan_version_id=?7 AND next_sequence=?8)`)
        .bind(now, user, goal.id, goal.version, workspace.id, workspace.revision,
          workspace.activePlanVersionId, workspace.lastSequence + 1));
    } else if (action.action === "rename") {
      update(action.goal, "archived", "archived");
      // A separate, owner-scoped mutation receipt stores only the label.
      // The role, generated content and its immutable replay stream never change.
      guard(this.db.prepare(`INSERT INTO idempotency_records (id,user_id,scope,mutation_id,response_json,created_at)
        SELECT ?1,user_id,'history-label-v1:' || id,CAST(updated_at AS TEXT),?2,updated_at FROM career_goals
        WHERE user_id=?3 AND id=?4 AND status='archived' AND active_slot IS NULL`)
        .bind(crypto.randomUUID(), JSON.stringify({name: action.name}), user, action.goal.id));
    } else {
      for (const goal of action.goals) {
        if (action.action === "trash") update(goal, "archived", "trashed");
        else update(goal, "trashed", action.action === "restore" ? "archived" : "deleted");
      }
    }
    // Deleting a career_goals row would cascade into learning events, work and attachments.
    // A terminal status removes the plan from the product while preserving earned work.
    try {
      const result = await this.db.batch(statements);
      if (result.length !== statements.length || result.some(r => !r.success)) throw new PlanningUnavailableError();
    } catch (error) {
      if (error instanceof Error && /malformed JSON|unique constraint failed/iu.test(error.message)) throw new PlanningConflictError();
      throw new PlanningUnavailableError();
    }
  }
}
