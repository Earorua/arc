import { historyIdSchema, historyOffsetSchema, planningHistorySchema, savedWorkSchema, trashLifetime,
  type HistoryView, type PlanningHistory, type SavedWork } from "../../contracts/planning-history";
import { learningPathVersionSchema } from "../../contracts/planning";
import { PlanningNotFoundError, PlanningService, PlanningUnavailableError } from "./service";

type GoalRow = { id: string; role_id: string; target_weeks: number; weekly_minutes: number; created_at: number;
  has_workspace: number; active_path_version_id: string | null; path_payload: string | null; completed_unit_ids: string;
  updated_at: number; label: string | null; has_research_source: number };
type WorkRow = { kind: "proof" | "completed"; id: string; title: string; date: number; asset: number;
  summary: string | null; url: string | null };

const savedLabel = `(SELECT json_extract(r.response_json,'$.name') FROM idempotency_records r
  WHERE r.user_id=g.user_id AND r.scope='history-label-v1:' || g.id ORDER BY r.created_at DESC LIMIT 1)`;
// List only a provenance flag. Activation separately validates the locked package and workspace.
const hasResearchSource = `EXISTS (
  SELECT 1 FROM idempotency_records r
  WHERE r.user_id=g.user_id AND r.scope='adaptive-planning:' || g.id
    AND CASE WHEN json_valid(r.response_json) THEN
      json_extract(r.response_json,'$.kind')='generation'
      AND json_extract(r.response_json,'$.ownerId')=g.user_id
      AND json_extract(r.response_json,'$.goalId')=g.id
      AND json_extract(r.response_json,'$.result.workspace.id')=w.id
      AND json_extract(r.response_json,'$.sourceReference.source')='research'
      AND EXISTS (SELECT 1 FROM research_runs run
        WHERE run.user_id=g.user_id AND run.state='ready'
          AND run.id=json_extract(r.response_json,'$.sourceReference.researchRunId')
          AND run.package_id=json_extract(r.response_json,'$.sourceReference.packageId'))
    END
)`;
const earnedWork = `(EXISTS (SELECT 1 FROM proof_items WHERE user_id=g.user_id AND goal_id=g.id)
  OR EXISTS (SELECT 1 FROM planning_events WHERE user_id=g.user_id AND goal_id=g.id AND kind='completed')
  OR EXISTS (SELECT 1 FROM learning_events WHERE user_id=g.user_id AND goal_id=g.id AND kind='completed')
  OR EXISTS (SELECT 1 FROM learning_tasks WHERE user_id=g.user_id AND goal_id=g.id AND status='completed'))`;
const archivedWork = `g.active_slot IS NULL AND g.status IN ('archived','trashed','deleted') AND ${earnedWork}`;

export class D1PlanningHistoryReader {
  constructor(private readonly db: D1Database, private readonly planning: Pick<PlanningService, "getSavedWorkspaceResponse">,
    private readonly clock: () => number = Date.now) {}

  async list(ownerId: string, offset = 0, view?: HistoryView): Promise<PlanningHistory> {
    historyIdSchema.parse(ownerId);
    historyOffsetSchema.parse(offset);
    const trash = view === "trash";
    const work = view === "work";
    // Clients predating management have a strict response schema. Keep their list read-only.
    const metadata = view ? `g.updated_at, ${savedLabel} AS label, ${hasResearchSource} AS has_research_source,` : "";
    const predicate = trash ? "g.status='trashed' AND g.updated_at>?3"
      : work ? archivedWork : "g.status='archived'";
    try {
      const result = await this.db.prepare(`SELECT g.id, g.role_id, g.target_weeks, g.weekly_minutes, g.created_at,
        ${metadata} (w.id IS NOT NULL) AS has_workspace, w.active_path_version_id, p.payload_json AS path_payload,
        (SELECT json_group_array(DISTINCT e.unit_id) FROM planning_events e
          WHERE e.user_id=g.user_id AND e.goal_id=g.id AND e.workspace_id=w.id
            AND e.sequence<w.next_sequence AND e.kind='completed' AND e.unit_id IS NOT NULL) AS completed_unit_ids
        FROM career_goals g
        LEFT JOIN planning_workspaces w ON w.user_id=g.user_id AND w.goal_id=g.id
        LEFT JOIN learning_path_versions p ON p.user_id=g.user_id AND p.goal_id=g.id AND p.id=w.active_path_version_id
        WHERE g.user_id=?1 AND g.active_slot IS NULL AND ${predicate}
        ORDER BY ${trash ? "g.updated_at" : "g.created_at"} DESC, g.id ASC LIMIT 21 OFFSET ?2`)
        .bind(ownerId, offset, ...(trash ? [this.clock() - trashLifetime] : [])).all<GoalRow>();
      if (!result.success) throw new PlanningUnavailableError();
      const current = view === "plans" ? await this.db.prepare(`SELECT g.id, g.role_id AS roleId,
          g.updated_at AS version, ${savedLabel} AS label, ${hasResearchSource} AS has_research_source
          FROM career_goals g LEFT JOIN planning_workspaces w ON w.user_id=g.user_id AND w.goal_id=g.id
          WHERE g.user_id=?1 AND g.status='active' AND g.active_slot=1 LIMIT 1`)
        .bind(ownerId).first<{id:string; roleId:string; version:number; label:string|null; has_research_source:number}>() : null;
      return planningHistorySchema.parse({
        ...(view === "plans" ? {current: current && { id: current.id, roleId: current.roleId, version: current.version,
          hasResearchSource: current.has_research_source === 1, ...(current.label ? {name:current.label} : {}) }} : {}),
        goals: result.results.slice(0, 20).map(row => ({
          id: row.id, roleId: row.role_id, targetWeeks: row.target_weeks,
          weeklyMinutes: row.weekly_minutes, createdAt: row.created_at, hasWorkspace: row.has_workspace === 1,
          ...(view && { version: row.updated_at, hasResearchSource: row.has_research_source === 1, ...(row.label ? {name:row.label} : {}) }),
          ...(trash && { expiresAt: row.updated_at + trashLifetime }),
          progress: savedProgress(row),
        })),
        nextOffset: result.results.length > 20 ? offset + 20 : null,
      });
    } catch { throw new PlanningUnavailableError(); }
  }

  // Only owner-visible learning outcomes. Never return replay data, original schedules,
  // storage keys, share tokens or a restorable workspace from this endpoint.
  async work(ownerId: string, goalId: string, offset: number): Promise<SavedWork> {
    historyIdSchema.parse(ownerId);
    historyIdSchema.parse(goalId);
    historyOffsetSchema.parse(offset);
    try {
      // A basic path can be opened from Plans before it has any saved work.
      const goal = await this.db.prepare(`SELECT 1 FROM career_goals g WHERE g.user_id=?1 AND g.id=?2
        AND g.active_slot IS NULL AND (g.status='archived' OR (g.status IN ('trashed','deleted') AND ${earnedWork}))`)
        .bind(ownerId,goalId).first();
      if (!goal) throw new PlanningNotFoundError();
      const result = await this.db.prepare(`SELECT * FROM (
        SELECT 'proof' AS kind, i.id, COALESCE(v.title,i.title) AS title, i.created_at AS date,
          EXISTS (SELECT 1 FROM proof_assets a WHERE a.user_id=i.user_id AND a.proof_id=i.id) AS asset,
          v.summary, v.artifact_url AS url FROM proof_items i
        LEFT JOIN proof_versions v ON v.user_id=i.user_id AND v.goal_id=i.goal_id AND v.proof_id=i.id
          AND v.version_number=(SELECT MAX(version_number) FROM proof_versions
            WHERE user_id=i.user_id AND goal_id=i.goal_id AND proof_id=i.id)
        WHERE i.user_id=?1 AND i.goal_id=?2
        UNION ALL
        SELECT 'completed', e.id, COALESCE(CASE WHEN json_valid(d.payload_json) THEN json_extract(d.payload_json,'$.objective') END,e.unit_id,'Completed unit'),
          e.occurred_at, 0, NULL, NULL FROM planning_events e
        LEFT JOIN daily_units d ON d.user_id=e.user_id AND d.goal_id=e.goal_id
          AND d.plan_version_id=e.target_plan_version_id AND d.unit_id=e.unit_id
        WHERE e.user_id=?1 AND e.goal_id=?2 AND e.kind='completed'
        UNION ALL
        SELECT 'completed', e.id, COALESCE((SELECT title FROM learning_tasks
          WHERE user_id=?1 AND goal_id=?2 AND (id=e.task_id OR unit_id=e.task_id) LIMIT 1),e.task_id), e.created_at,0,NULL,NULL
        FROM learning_events e WHERE e.user_id=?1 AND e.goal_id=?2 AND e.kind='completed'
        UNION ALL
        SELECT 'completed', 'task-' || t.id, t.title, t.updated_at,0,NULL,NULL
        FROM learning_tasks t WHERE t.user_id=?1 AND t.goal_id=?2 AND t.status='completed'
          AND NOT EXISTS (SELECT 1 FROM learning_events e WHERE e.user_id=?1 AND e.goal_id=?2
            AND e.kind='completed' AND e.task_id IN (t.id,t.unit_id))
      ) ORDER BY date DESC, kind, id LIMIT 21 OFFSET ?3`).bind(ownerId,goalId,offset).all<WorkRow>();
      if (!result.success) throw new PlanningUnavailableError();
      return savedWorkSchema.parse({
        items: result.results.slice(0,20).map(r=>({ kind:r.kind, id:r.id, title:r.title, date:r.date,
          asset: r.asset===1, ...(r.summary && {summary:r.summary}), ...(r.url && {url:r.url}) })),
        nextOffset: result.results.length>20 ? offset+20 : null,
      });
    } catch (error) {
      if (error instanceof PlanningNotFoundError) throw error;
      throw new PlanningUnavailableError();
    }
  }

  async load(ownerId: string, goalId: string) {
    historyIdSchema.parse(ownerId);
    historyIdSchema.parse(goalId);
    let row: { id: string } | null;
    try {
      row = await this.db.prepare(`SELECT id FROM career_goals
        WHERE user_id=?1 AND id=?2 AND status='archived' AND active_slot IS NULL LIMIT 1`)
        .bind(ownerId, goalId).first<{ id: string }>();
    } catch { throw new PlanningUnavailableError(); }
    if (!row) throw new PlanningNotFoundError();
    return this.planning.getSavedWorkspaceResponse(ownerId, goalId);
  }
}

function savedProgress(row: GoalRow): PlanningHistory["goals"][number]["progress"] {
  if (!row.has_workspace || !row.path_payload) return null;
  try {
    const path = learningPathVersionSchema.parse(JSON.parse(row.path_payload));
    if (path.id !== row.active_path_version_id) return null;
    const completed: unknown = JSON.parse(row.completed_unit_ids);
    if (!Array.isArray(completed) || completed.some(id => typeof id !== "string")) return null;
    const completedIds = new Set(completed);
    return { completedUnits: path.units.filter(unit => completedIds.has(unit.id)).length, totalUnits: path.units.length };
  } catch { return null; }
}
