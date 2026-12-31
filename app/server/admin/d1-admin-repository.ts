import {
  adminHealthSnapshotSchema,
  type AdminHealthSnapshot,
  type AdminRepository,
} from "./repository";
import { monthlyUsageSql, type MonthlyAdmin } from "../research/monthly-allowance";
import { researchBudgetPeriods, researchBudgetResets, type ResearchBudgetLimits } from "../research/budget";

import { readResearchQuality } from "./research-quality";

type FlagRow = { enabled: number };
type AiRow = { calls_today: number; accepted_today: number };
type BudgetRow = { budget_units_today: number };
type ResearchStateRow = { state: unknown; total: unknown };
type ResearchExposureRow = { status: unknown; total_micros: unknown; invalid_rows: unknown };
type ResearchBalanceRow = {
  settled_micros: unknown; day_reserved: unknown;
  month_settled: unknown; month_reserved: unknown;
  verified?: number; owner_settled?: unknown; owner_reserved?: unknown;
};
type MigrationRow = { pending: number; failed_24h: number; completed_24h: number };
type FailureRow = {
  request_id: string;
  route: string;
  result_code: string;
  occurred_at: number;
};

function requiredCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Admin health aggregate is unavailable.");
  }
  return value;
}

function count(value: unknown): number {
  return value === null || value === undefined ? 0 : requiredCount(value);
}

function budgetPeriod(limitMicros: number, settled: unknown, reserved: unknown, resetsAt: number) {
  const settledMicros = requiredCount(settled);
  // The bucket counter already includes conservative holds, just as it does at admission.
  const reservedMicros = requiredCount(reserved);
  const availableMicros = Math.max(0, limitMicros - settledMicros - reservedMicros);
  return { limitMicros, settledMicros, reservedMicros, availableMicros, resetsAt };
}

function monthlyBalances(limits: ResearchBudgetLimits, balances: ResearchBalanceRow, resetsAt: number,
  monthlyAdmin?: MonthlyAdmin | null, accountId?: string) {
  const settled = requiredCount(balances.month_settled);
  const reserved = requiredCount(balances.month_reserved);
  const eligible = monthlyAdmin && balances.verified === 1 ? monthlyAdmin : null;
  if (accountId !== undefined) {
    const month = budgetPeriod(eligible?.limitMicros ?? limits.monthlyBudgetMicros,
      balances.owner_settled, balances.owner_reserved, resetsAt);
    if (month.settledMicros > settled || month.reservedMicros > reserved) {
      throw new Error("Admin health aggregate is unavailable.");
    }
    return {
      month,
      perAccount: {
        standardLimitMicros: limits.monthlyBudgetMicros,
        siteSettledMicros: settled,
        siteReservedMicros: reserved,
      },
    };
  }
  const personal = eligible
    ? budgetPeriod(eligible.limitMicros, balances.owner_settled, balances.owner_reserved, resetsAt)
    : undefined;
  return {
    month: budgetPeriod(limits.monthlyBudgetMicros,
      settled - (personal?.settledMicros ?? 0), reserved - (personal?.reservedMicros ?? 0), resetsAt),
    ...(personal && { adminMonth: personal }),
  };
}

const researchStates = ["queued", "researching", "validating", "ready", "needs-review", "failed"] as const;
const reservationStatuses = ["reserved", "settled", "conservative-hold", "released"] as const;

function researchSnapshot(
  states: ResearchStateRow[],
  exposures: ResearchExposureRow[],
  settled: ResearchBalanceRow | null,
) {
  const stateCounts = new Map<string, number>();
  for (const row of states) {
    if (typeof row.state !== "string"
      || !researchStates.includes(row.state as typeof researchStates[number])
      || stateCounts.has(row.state)) {
      throw new Error("Admin health aggregate is unavailable.");
    }
    stateCounts.set(row.state, requiredCount(row.total));
  }
  const exposureCounts = new Map<string, number>();
  for (const row of exposures) {
    if (
      typeof row.status !== "string"
      || !reservationStatuses.includes(row.status as typeof reservationStatuses[number])
      || requiredCount(row.invalid_rows) !== 0
      || exposureCounts.has(row.status)
    ) {
      throw new Error("Admin health aggregate is unavailable.");
    }
    exposureCounts.set(row.status, requiredCount(row.total_micros));
  }
  return {
    queued: stateCounts.get("queued") ?? 0,
    researching: stateCounts.get("researching") ?? 0,
    validating: stateCounts.get("validating") ?? 0,
    ready: stateCounts.get("ready") ?? 0,
    needsReview: stateCounts.get("needs-review") ?? 0,
    failed: stateCounts.get("failed") ?? 0,
    reservedMicros: exposureCounts.get("reserved") ?? 0,
    settledMicros: settled === null ? 0 : requiredCount(settled.settled_micros),
    conservativeHoldMicros: exposureCounts.get("conservative-hold") ?? 0,
  };
}

export class D1AdminRepository implements AdminRepository {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getHealthSnapshot(limits?: ResearchBudgetLimits | null, monthlyAdmin?: MonthlyAdmin | null, accountId?: string): Promise<AdminHealthSnapshot> {
    const nowMs = this.now().getTime();
    const period = researchBudgetPeriods(nowMs);
    const reset = researchBudgetResets(period);
    const today = period.day;
    const tomorrow = reset.day;
    const since24h = nowMs - 24 * 60 * 60 * 1000;
    const usage = monthlyUsageSql(monthlyAdmin, period.month, reset.month, 3, accountId);

    const [flag, ai, budget, researchStateResult, researchExposureResult, balances, migrations, failureResult, researchQuality] = await Promise.all([
      this.db.prepare(`
        SELECT enabled
        FROM feature_flags
        WHERE key = ?1
        LIMIT 1
      `).bind("role-research-beta").first<FlagRow>(),
      this.db.prepare(`
        SELECT
          COUNT(*) AS calls_today,
          COALESCE(SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END), 0) AS accepted_today
        FROM ai_runs
        WHERE created_at >= ?1 AND created_at < ?2
      `).bind(today, nowMs + 1).first<AiRow>(),
      this.db.prepare(`
        SELECT COALESCE(SUM(units), 0) AS budget_units_today
        FROM quota_ledger
        WHERE entry_kind = 'accepted' AND created_at >= ?1 AND created_at < ?2
      `).bind(today, nowMs + 1).first<BudgetRow>(),
      this.db.prepare(`
        SELECT state, COUNT(*) AS total
        FROM research_runs
        WHERE updated_at >= ?1 AND updated_at < ?2
        GROUP BY state
        ORDER BY state
      `).bind(today, tomorrow).all<ResearchStateRow>(),
      this.db.prepare(`
        SELECT
          reservation.status AS status,
          COALESCE(SUM(CASE
            WHEN reservation.status IN ('reserved', 'conservative-hold')
              AND typeof(reservation.maximum_reserved_micros) = 'integer'
              AND reservation.maximum_reserved_micros BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
            THEN reservation.maximum_reserved_micros
            ELSE 0
          END), 0) AS total_micros,
          COALESCE(SUM(CASE
            WHEN reservation.status NOT IN ('reserved', 'settled', 'conservative-hold', 'released')
              OR typeof(reservation.maximum_reserved_micros) <> 'integer'
              OR reservation.maximum_reserved_micros NOT BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
              OR typeof(reservation.settled_micros) <> 'integer'
              OR reservation.settled_micros NOT BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
              OR (reservation.status <> 'settled' AND reservation.settled_micros <> 0)
            THEN 1
            ELSE 0
          END), 0) AS invalid_rows
        FROM ai_budget_buckets AS day_bucket
        JOIN ai_budget_reservations AS reservation
          ON reservation.day_bucket_id = day_bucket.id
        WHERE day_bucket.scope = 'site'
          AND day_bucket.period_kind = 'day'
          AND day_bucket.period_start = ?1
        GROUP BY reservation.status
        ORDER BY reservation.status
      `).bind(today).all<ResearchExposureRow>(),
      this.db.prepare(`
        SELECT * FROM (
          SELECT
            COALESCE(MAX(CASE WHEN period_kind = 'day' THEN settled_micros END), 0) AS settled_micros,
            COALESCE(MAX(CASE WHEN period_kind = 'day' THEN reserved_micros END), 0) AS day_reserved,
            COALESCE(MAX(CASE WHEN period_kind = 'month' THEN settled_micros END), 0) AS month_settled,
            COALESCE(MAX(CASE WHEN period_kind = 'month' THEN reserved_micros END), 0) AS month_reserved
          FROM ai_budget_buckets
          WHERE (scope = 'site' AND period_kind = 'day' AND period_start = ?1)
             OR (scope = 'site' AND period_kind = 'month' AND period_start = ?2)
        ) AS totals ${usage?.sql ?? ""}
      `).bind(today, period.month, ...(usage?.values ?? [])).first<ResearchBalanceRow>(),
      this.db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN status = 'started' THEN 1 ELSE 0 END), 0) AS pending,
          COALESCE(SUM(CASE WHEN status = 'failed' AND started_at >= ?1 THEN 1 ELSE 0 END), 0) AS failed_24h,
          COALESCE(SUM(CASE WHEN status = 'completed' AND completed_at >= ?1 THEN 1 ELSE 0 END), 0) AS completed_24h
        FROM migration_runs
      `).bind(since24h).first<MigrationRow>(),
      this.db.prepare(`
        SELECT request_id, route, result_code, occurred_at
        FROM operational_events
        WHERE result_code NOT IN ('OK', 'IMPORTED', 'COMPLETED') AND occurred_at >= ?1
        ORDER BY occurred_at DESC
        LIMIT 12
      `).bind(since24h).all<FailureRow>(),
      readResearchQuality(this.db, nowMs),
    ]);

    const migrationSnapshot = {
      pending: count(migrations?.pending),
      failed24h: count(migrations?.failed_24h),
      completed24h: count(migrations?.completed_24h),
    };
    const failures = (failureResult.results ?? []).map((row) => ({
      requestId: row.request_id,
      route: row.route,
      code: row.result_code,
      occurredAt: new Date(row.occurred_at).toISOString(),
    }));
    return adminHealthSnapshotSchema.parse({
      service: migrationSnapshot.failed24h > 0 || failures.length > 0 ? "degraded" : "ok",
      ai: {
        enabled: Boolean(flag?.enabled),
        callsToday: count(ai?.calls_today),
        acceptedToday: count(ai?.accepted_today),
        budgetUnitsToday: count(budget?.budget_units_today),
      },
      researchQuality,
      research: researchSnapshot(
        researchStateResult.results ?? [],
        researchExposureResult.results ?? [],
        balances,
      ),
      ...(limits && balances && limits.dailyBudgetMicros > 0 && limits.monthlyBudgetMicros > 0 && limits.maximumMicros > 0 && {
        researchBudget: {
          asOf: nowMs,
          maximumMicros: limits.maximumMicros,
          day: budgetPeriod(limits.dailyBudgetMicros, balances.settled_micros, balances.day_reserved, reset.day),
          ...monthlyBalances(limits, balances, reset.month, monthlyAdmin, accountId),
        },
      }),
      migrations: migrationSnapshot,
      failures,
    });
  }
}
