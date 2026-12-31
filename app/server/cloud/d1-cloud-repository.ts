import {
  cloudSnapshotSchema,
  demoStateSchema,
  migrationResultSchema,
  proofItemSchema,
  type CloudSnapshot,
  type CompletionMutation,
  type MigrationRequest,
  type RepositoryMigrationResult,
  type RepositorySnapshot,
  type SetupAnswersInput,
} from "../../contracts/cloud-state";
import { completeDemoUnit, mergeSetup } from "../../lib/demo-store";
import { BasicGoalConflictError, ResearchSetupConflictError, type CloudRepository } from "./repository";

type GoalRow = {
  id: string;
  role_id: string;
  level: SetupAnswersInput["level"];
  weekly_minutes: number;
  target_weeks: number;
  updated_at: number;
};

type EventRow = { task_id: string };

type ProofRow = {
  id: string;
  title: string;
  kind: "completion" | "commit" | "project" | "note" | "upload";
  skill_ids_json: string;
  verified: number | boolean;
};

type ReceiptRow = { response_json: string; active_id: string | null };
type MigrationRow = { result_json: string; request_hash: string };

type RepositoryOptions = {
  createId: () => string;
  now: () => Date;
  hash: (value: string) => Promise<string>;
};

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const defaultOptions: RepositoryOptions = {
  createId: () => crypto.randomUUID(),
  now: () => new Date(),
  hash: sha256,
};

function parseStringArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new Error("D1 returned an invalid string array.");
  }
  return parsed;
}

function rethrowResearchGuardFailure(error: unknown, guarded: boolean): never {
  // These batches only invoke JSON1 for the guard's deliberately invalid literal.
  // All stored payloads are schema-validated and serialized before the batch.
  if (guarded && error instanceof Error && /malformed JSON/iu.test(error.message)) {
    throw new ResearchSetupConflictError();
  }
  throw error;
}

export class D1CloudRepository implements CloudRepository {
  private readonly options: RepositoryOptions;

  constructor(
    private readonly db: D1Database,
    options: Partial<RepositoryOptions> = {},
  ) {
    this.options = { ...defaultOptions, ...options };
  }

  private async findActiveGoal(userId: string): Promise<GoalRow | null> {
    return this.db.prepare(`
      SELECT id, role_id, level, weekly_minutes, target_weeks, updated_at
      FROM career_goals
      WHERE user_id = ?1 AND active_slot = 1
      LIMIT 1
    `).bind(userId).first<GoalRow>();
  }

  async getSnapshot(userId: string): Promise<RepositorySnapshot | null> {
    const goal = await this.findActiveGoal(userId);
    if (!goal) return null;

    const [eventRows, proofRows] = await Promise.all([
      this.db.prepare(`
        SELECT task_id
        FROM learning_events
        WHERE user_id = ?1 AND goal_id = ?2 AND kind = 'completed'
        ORDER BY created_at ASC
      `).bind(userId, goal.id).all<EventRow>(),
      this.db.prepare(`
        SELECT id, title, kind, skill_ids_json, verified
        FROM proof_items
        WHERE user_id = ?1 AND goal_id = ?2
        ORDER BY created_at ASC
      `).bind(userId, goal.id).all<ProofRow>(),
    ]);

    const state = demoStateSchema.parse({
      setup: {
        roleId: goal.role_id,
        level: goal.level,
        weeklyMinutes: goal.weekly_minutes,
        targetWeeks: goal.target_weeks,
      },
      completedUnitIds: [...new Set(eventRows.results.map((row) => row.task_id))],
      proofs: proofRows.results.map((row) => proofItemSchema.parse({
        id: row.id,
        title: row.title,
        kind: row.kind,
        skillIds: parseStringArray(row.skill_ids_json),
        verified: Boolean(row.verified),
      })),
    });

    return {
      ownerId: userId,
      state,
      activeGoalId: goal.id,
      revision: new Date(goal.updated_at).toISOString(),
    };
  }

  async getMigrationResult(userId: string, migrationId: string, request?: MigrationRequest): Promise<RepositoryMigrationResult | null> {
    const row = await this.db.prepare(`
      SELECT result_json, request_hash
      FROM migration_runs
      WHERE user_id = ?1 AND migration_id = ?2 AND status = 'completed'
      LIMIT 1
    `).bind(userId, migrationId).first<MigrationRow>();

    if (!row) return null;
    const result = migrationResultSchema.parse(JSON.parse(row.result_json));
    if (request?.expectedGoalId === null) {
      if (row.request_hash !== await this.options.hash(JSON.stringify(request))) throw new ResearchSetupConflictError();
      return { ownerId: userId, ...result, status: "already-imported" };
    }
    return { ownerId: userId, ...result };
  }

  async importState(userId: string, request: MigrationRequest): Promise<RepositoryMigrationResult> {
    const replay = await this.getMigrationResult(userId, request.migrationId, request);
    if (replay) return replay;

    // A first activation must never adopt a same-role goal opened by another tab.
    // Passing null to the batch guard asserts absence before any writes.
    const activeGoal = request.expectedGoalId === null ? null : await this.findActiveGoal(userId);
    const roleConflicts = activeGoal && activeGoal.role_id !== request.state.setup.roleId;
    if (roleConflicts && request.conflictResolution === "reject") {
      return {
        ownerId: userId,
        migrationId: request.migrationId,
        status: "conflict",
        activeGoalId: activeGoal.id,
        importedCompletionCount: 0,
        importedProofCount: 0,
        availableResolutions: ["archive-import", "activate-import"],
      };
    }

    const now = this.options.now().getTime();
    const newGoalRequired = !activeGoal || Boolean(roleConflicts);
    const importedGoalId = newGoalRequired ? this.options.createId() : activeGoal.id;
    const archivedImport = Boolean(activeGoal && roleConflicts && request.conflictResolution === "archive-import");
    const result = migrationResultSchema.parse({
      migrationId: request.migrationId,
      status: "imported",
      activeGoalId: archivedImport ? activeGoal?.id ?? null : importedGoalId,
      importedCompletionCount: request.state.completedUnitIds.length,
      importedProofCount: request.state.proofs.length,
      availableResolutions: [],
    });
    const statements: D1PreparedStatement[] = [];
    const guarded = request.intent === "research-setup";

    // Assert the captured goal before any insert can collide with a newer active
    // goal. JSON1 failure rolls back this entire D1 batch, including its receipt.
    statements.push(this.db.prepare(`
      INSERT INTO learner_profiles (id, user_id, state_version, created_at, updated_at)
      VALUES (?1, ?2, ${guarded ? `CASE WHEN
        (?4 IS NULL AND EXISTS (
          SELECT 1 FROM research_runs r JOIN research_packages p ON p.id = r.package_id
          WHERE r.id = ?6 AND r.user_id = ?2 AND r.state = 'ready' AND p.expires_at > ?3
            AND p.config_fingerprint = r.config_fingerprint AND p.normalized_role_key = r.normalized_role_key
            AND p.locale = r.locale AND json_extract(p.package_json, '$.blueprint.name') = ?5
        ) AND NOT EXISTS (
          SELECT 1 FROM career_goals WHERE user_id = ?2 AND active_slot = 1
        )) OR (?4 IS NOT NULL AND EXISTS (
          SELECT 1 FROM career_goals
          WHERE user_id = ?2 AND id = ?4 AND active_slot = 1 AND role_id = ?5
            AND NOT EXISTS (
              SELECT 1 FROM planning_workspaces WHERE user_id = ?2 AND goal_id = ?4
            ) AND NOT EXISTS (
              SELECT 1 FROM learning_events WHERE user_id = ?2 AND goal_id = ?4
            ) AND NOT EXISTS (
              SELECT 1 FROM proof_items WHERE user_id = ?2 AND goal_id = ?4
            )
        )) THEN 1 ELSE json('') END` : "1"}, ?3, ?3)
      ON CONFLICT(user_id) DO UPDATE SET updated_at = excluded.updated_at
    `).bind(
      this.options.createId(), userId, now,
      ...(guarded ? [activeGoal?.id ?? null, request.state.setup.roleId, request.researchRunId ?? null] : []),
    ));

    if (activeGoal && roleConflicts && request.conflictResolution === "activate-import") {
      statements.push(this.db.prepare(`
        UPDATE career_goals
        SET status = 'archived', active_slot = NULL, updated_at = ?1
        WHERE id = ?2 AND user_id = ?3 AND active_slot = 1
      `).bind(now, activeGoal.id, userId));
    }

    if (newGoalRequired) {
      statements.push(this.db.prepare(`
        INSERT INTO career_goals (
          id, user_id, role_id, level, weekly_minutes, target_weeks,
          status, active_slot, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
      `).bind(
        importedGoalId,
        userId,
        request.state.setup.roleId,
        request.state.setup.level,
        request.state.setup.weeklyMinutes,
        request.state.setup.targetWeeks,
        archivedImport ? "archived" : "active",
        archivedImport ? null : 1,
        now,
      ));
    } else {
      statements.push(this.db.prepare(`
        UPDATE career_goals
        SET level = ?1, weekly_minutes = ?2, target_weeks = ?3, updated_at = ?4
        WHERE id = ?5 AND user_id = ?6 AND active_slot = 1
      `).bind(
        request.state.setup.level,
        request.state.setup.weeklyMinutes,
        request.state.setup.targetWeeks,
        now,
        importedGoalId,
        userId,
      ));
    }

    for (const unitId of request.state.completedUnitIds) {
      statements.push(this.db.prepare(`
        INSERT INTO learning_events (
          id, user_id, goal_id, task_id, mutation_id, kind, payload_json, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, 'completed', '{}', ?6)
        ON CONFLICT(user_id, mutation_id) DO NOTHING
      `).bind(
        this.options.createId(),
        userId,
        importedGoalId,
        unitId,
        `${request.migrationId}:unit:${unitId}`,
        now,
      ));
    }

    for (const proof of request.state.proofs) {
      statements.push(this.db.prepare(`
        INSERT INTO proof_items (
          id, user_id, goal_id, source_task_id, title, kind,
          skill_ids_json, verified, created_at, updated_at
        ) VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?8)
      `).bind(
        this.options.createId(),
        userId,
        importedGoalId,
        proof.title,
        proof.kind,
        JSON.stringify(proof.skillIds),
        proof.verified ? 1 : 0,
        now,
      ));
    }

    statements.push(this.db.prepare(`
      INSERT INTO migration_runs (
        id, user_id, migration_id, request_hash, status,
        checkpoint_json, result_json, started_at, completed_at
      ) VALUES (?1, ?2, ?3, ?4, 'completed', '{}', ${guarded ? `CASE WHEN EXISTS (
        SELECT 1 FROM career_goals
        WHERE user_id = ?7 AND id = ?8 AND active_slot = 1 AND role_id = ?9
      ) AND NOT EXISTS (
        SELECT 1 FROM planning_workspaces WHERE user_id = ?7 AND goal_id = ?8
      ) THEN ?5 ELSE json('') END` : "?5"}, ?6, ?6)
    `).bind(
      this.options.createId(),
      userId,
      request.migrationId,
      await this.options.hash(JSON.stringify(request)),
      JSON.stringify(result),
      now,
      ...(guarded ? [userId, importedGoalId, request.state.setup.roleId] : []),
    ));

    try {
      await this.db.batch(statements);
    } catch (error) {
      const winner = await this.getMigrationResult(userId, request.migrationId, request);
      if (winner) return winner;
      rethrowResearchGuardFailure(error, guarded);
    }
    return { ownerId: userId, ...result };
  }

  private readReceipt(userId: string, scope: string, mutationId: string) {
    return this.db.prepare(`
      SELECT r.response_json, g.id AS active_id
      FROM idempotency_records r
      LEFT JOIN career_goals g ON g.user_id=r.user_id AND g.status='active' AND g.active_slot=1
      WHERE r.user_id=?1 AND r.scope=?2 AND r.mutation_id=?3
    `).bind(userId, scope, mutationId).first<ReceiptRow>();
  }

  private async getIdempotentSnapshot(
    userId: string,
    scope: string,
    mutationId: string,
    expectedGoalId?: string,
  ): Promise<RepositorySnapshot | null> {
    const row = await this.readReceipt(userId, scope, mutationId);

    if (!row) return null;
    const snapshot = cloudSnapshotSchema.parse(JSON.parse(row.response_json));
    if (expectedGoalId && (snapshot.activeGoalId !== expectedGoalId || row.active_id !== expectedGoalId)) {
      throw new BasicGoalConflictError();
    }
    return { ownerId: userId, ...snapshot };
  }

  private async commitSnapshot(
    userId: string,
    scope: "setup" | "research-setup" | "completion",
    snapshot: CloudSnapshot,
    statements: D1PreparedStatement[],
    now: number,
    expectedGoalId?: string,
  ): Promise<RepositorySnapshot> {
    // Verify the displayed goal again inside the batch. A concurrent switch
    // rolls back all setup, task and proof writes along with their receipt.
    const guarded = scope === "research-setup" || expectedGoalId !== undefined;
    statements.push(this.db.prepare(`
      INSERT INTO idempotency_records (id, user_id, scope, mutation_id, response_json, created_at)
      VALUES (?1, ?2, ?3, ?4, ${guarded ? `CASE WHEN EXISTS (
        SELECT 1 FROM career_goals WHERE user_id=?2 AND id=?7 AND status='active' AND active_slot=1
      ) AND NOT EXISTS (
        SELECT 1 FROM planning_workspaces WHERE user_id=?2 AND goal_id=?7
      ) ${scope === "research-setup" ? `AND NOT EXISTS (
        SELECT 1 FROM learning_events WHERE user_id=?2 AND goal_id=?7
      ) AND NOT EXISTS (
        SELECT 1 FROM proof_items WHERE user_id=?2 AND goal_id=?7
      )` : ""} THEN ?5 ELSE json('') END` : "?5"}, ?6)
    `).bind(
      this.options.createId(), userId, scope, snapshot.revision, JSON.stringify(snapshot), now,
      ...(guarded ? [snapshot.activeGoalId] : []),
    ));
    try {
      await this.db.batch(statements);
    } catch (error) {
      if (expectedGoalId) {
        const winner = await this.getIdempotentSnapshot(userId, scope, snapshot.revision, expectedGoalId);
        if (winner) return winner;
        if (error instanceof Error && /malformed JSON/iu.test(error.message)) throw new BasicGoalConflictError();
      }
      rethrowResearchGuardFailure(error, guarded);
    }
    return { ownerId: userId, ...snapshot };
  }

  async saveSetup(
    userId: string,
    mutationId: string,
    setup: SetupAnswersInput,
    intent?: "research-setup",
    expectedGoalId?: string,
  ): Promise<RepositorySnapshot> {
    const scope = intent ?? "setup";
    const replay = await this.getIdempotentSnapshot(userId, scope, mutationId, expectedGoalId);
    if (replay) return replay;
    const current = await this.getSnapshot(userId);
    if (expectedGoalId && current?.activeGoalId !== expectedGoalId) throw new BasicGoalConflictError();
    if (!current) throw new Error("Arc cloud workspace is unavailable.");

    const snapshot: CloudSnapshot = {
      state: mergeSetup(current.state, setup),
      activeGoalId: current.activeGoalId,
      revision: mutationId,
    };
    const now = this.options.now().getTime();
    const statements = [
      this.db.prepare(`
        UPDATE career_goals
        SET role_id = ?1, level = ?2, weekly_minutes = ?3, target_weeks = ?4, updated_at = ?5
        WHERE id = ?6 AND user_id = ?7 AND active_slot = 1
      `).bind(
        setup.roleId,
        setup.level,
        setup.weeklyMinutes,
        setup.targetWeeks,
        now,
        current.activeGoalId,
        userId,
      ),
    ];
    return this.commitSnapshot(userId, scope, snapshot, statements, now, expectedGoalId);
  }

  async recordCompletion(userId: string, request: CompletionMutation): Promise<RepositorySnapshot> {
    const replay = await this.getIdempotentSnapshot(userId, "completion", request.mutationId, request.expectedGoalId);
    if (replay) return replay;
    const current = await this.getSnapshot(userId);
    if (request.expectedGoalId && current?.activeGoalId !== request.expectedGoalId) throw new BasicGoalConflictError();
    if (!current) throw new Error("Arc cloud workspace is unavailable.");

    const state = completeDemoUnit(current.state, {
      id: request.unitId,
      title: request.title,
      deliverable: request.deliverable,
      skillIds: request.skillIds,
      minutes: 1,
      steps: [],
    });
    // Demo proof IDs only identify a unit. Persist a stable, globally unique
    // ID for each goal so a repeated unit cannot collide with archived work.
    const proof = state !== current.state ? state.proofs.at(-1) : undefined;
    const scopedUnitId = JSON.stringify([current.activeGoalId, request.unitId]);
    if (proof) proof.id = `proof-${await this.options.hash(scopedUnitId)}`;
    const snapshot = cloudSnapshotSchema.parse({
      state,
      activeGoalId: current.activeGoalId,
      revision: request.mutationId,
    });
    const now = this.options.now().getTime();
    const statements: D1PreparedStatement[] = [
      this.db.prepare(`
        INSERT INTO learning_events (
          id, user_id, goal_id, task_id, mutation_id, kind, payload_json, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, 'completed', '{}', ?6)
        ON CONFLICT(user_id, mutation_id) DO NOTHING
      `).bind(
        this.options.createId(),
        userId,
        current.activeGoalId,
        request.unitId,
        request.mutationId,
        now,
      ),
    ];

    if (proof) {
      // The legacy index is unique per user and task. Keep the original task
      // key unless an earlier goal already owns it. Never repoint an old proof.
      statements.push(this.db.prepare(`
        INSERT INTO proof_items (
          id, user_id, goal_id, source_task_id, title, kind,
          skill_ids_json, verified, created_at, updated_at
        ) VALUES (?1, ?2, ?3, CASE WHEN EXISTS (
          SELECT 1 FROM proof_items WHERE user_id=?2 AND source_task_id=?4 AND goal_id<>?3
        ) THEN ?10 ELSE ?4 END, ?5, ?6, ?7, ?8, ?9, ?9)
        ON CONFLICT(user_id, source_task_id) DO NOTHING
      `).bind(
        proof.id,
        userId,
        current.activeGoalId,
        request.unitId,
        proof.title,
        proof.kind,
        JSON.stringify(proof.skillIds),
        proof.verified ? 1 : 0,
        now,
        scopedUnitId,
      ));
    }

    return this.commitSnapshot(userId, "completion", snapshot, statements, now, request.expectedGoalId);
  }
}
