import { readUnlimitedResearchAdmin, type AdminAccessEnvironment, type UnlimitedResearchAdmin } from "../admin/access";

export type MonthlyAdmin = UnlimitedResearchAdmin & Readonly<{ limitMicros: number }>;

// A daily count exemption alone never grants an extra spending allowance.
export function readMonthlyAdmin(environment: AdminAccessEnvironment): MonthlyAdmin | null {
  const raw = environment.ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS;
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,7}$/u.test(raw) || Number(raw) > 20_000_000) return null;
  const grant = readUnlimitedResearchAdmin(environment);
  return grant && { ...grant, limitMicros: Number(raw) };
}

export function monthlyBudgetOptions(environment: AdminAccessEnvironment) {
  return {
    monthlyAdmin: readMonthlyAdmin(environment),
    perAccount: environment.ARC_AI_MONTHLY_BUDGET_SCOPE === "account",
  };
}

// Count by the authenticated owner in account mode. Shared mode needs only
// the designated account's portion, and only while its grant is verified.
// Both admission and the dashboard use this inside the same statement as the
// site counters. The existing buckets remain the only settlement ledger.
export function monthlyUsageSql(grant: MonthlyAdmin | null | undefined, start: number, end: number,
  first: number, accountId?: string) {
  const target = accountId ?? grant?.userId;
  if (!target) return null;
  const adminEmail = grant?.userId === target ? grant.email : null;
  const id = "?" + first, email = "?" + (first + 1), from = "?" + (first + 2), to = "?" + (first + 3);
  return {
    sql: `CROSS JOIN (
      WITH eligible AS (
        SELECT id FROM users WHERE id=${id} AND email_verified=1 AND lower(email)=${email}
      )
      SELECT EXISTS(SELECT 1 FROM eligible) AS verified,
        COALESCE(SUM(CASE WHEN h.status='settled' THEN h.settled_micros ELSE 0 END),0) AS owner_settled,
        COALESCE(SUM(CASE WHEN h.status IN ('reserved','conservative-hold') THEN h.maximum_reserved_micros ELSE 0 END),0) AS owner_reserved
      FROM ai_budget_buckets mb
      CROSS JOIN ai_budget_buckets days
      CROSS JOIN ai_budget_reservations h ON h.day_bucket_id=days.id AND h.month_bucket_id=mb.id
      CROSS JOIN research_runs rr ON rr.id=h.run_id AND rr.request_id=h.request_id
      WHERE mb.scope='site' AND mb.period_kind='month' AND mb.period_start=${from}
        AND days.scope='site' AND days.period_kind='day' AND days.period_start>=${from} AND days.period_start<${to}
        AND rr.user_id=${accountId === undefined ? "(SELECT id FROM eligible)" : id}
    ) allowance`,
    values: [target, adminEmail, start, end],
  };
}

export function monthlyAdmission(grant: MonthlyAdmin | null | undefined, start: number, end: number,
  remote: boolean, accountId?: string) {
  const standard = remote ? "?9" : "?10";
  const usage = monthlyUsageSql(grant, start, end, remote ? 15 : 12, accountId);
  if (!usage) return { sql: "", values: [], fits: `m.reserved_micros <= ${standard}-m.settled_micros-?4` };
  const limit = remote ? "?19" : "?16";
  const owner = remote ? "?10" : "?11";
  const target = remote ? "?15" : "?12";
  // Check the limit, holds and verification inside the same INSERT. An owner
  // can never borrow from another account or switch pools when out of funds.
  const standardFits = accountId === undefined
    ? `m.reserved_micros-allowance.owner_reserved <= ${standard}-(m.settled_micros-allowance.owner_settled)-?4`
    : `${owner}=${target} AND allowance.owner_reserved <= ${standard}-allowance.owner_settled-?4`;
  const fits = `(m.reserved_micros>=allowance.owner_reserved AND m.settled_micros>=allowance.owner_settled
    AND m.reserved_micros <= ${Number.MAX_SAFE_INTEGER}-m.settled_micros-?4
    AND CASE WHEN allowance.verified=1 AND ${owner}=${target}
      THEN allowance.owner_reserved <= ${limit}-allowance.owner_settled-?4
      ELSE ${standardFits}
    END)`;
  return { sql: usage.sql, values: [...usage.values, grant?.limitMicros ?? 0], fits };
}
