import { readUnlimitedResearchAdmin, type AdminAccessEnvironment, type UnlimitedResearchAdmin } from "../admin/access";

export type MonthlyAdmin = UnlimitedResearchAdmin & Readonly<{ limitMicros: number }>;

// A daily count exemption alone never grants an extra spending allowance.
export function readMonthlyAdmin(environment: AdminAccessEnvironment): MonthlyAdmin | null {
  const raw = environment.ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS;
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,7}$/u.test(raw) || Number(raw) > 20_000_000) return null;
  const grant = readUnlimitedResearchAdmin(environment);
  return grant && { ...grant, limitMicros: Number(raw) };
}

// One indexed calendar month, including reservations from before the grant.
// Both admission and the dashboard use this inside the same statement as the
// site counters. The existing buckets remain the only settlement ledger.
export function monthlyUsageSql(grant: MonthlyAdmin, start: number, end: number, first: number) {
  const id = "?" + first, email = "?" + (first + 1), from = "?" + (first + 2), to = "?" + (first + 3);
  return {
    sql: `CROSS JOIN (
      WITH eligible AS (
        SELECT id FROM users WHERE id=${id} AND email_verified=1 AND lower(email)=${email}
      )
      SELECT EXISTS(SELECT 1 FROM eligible) AS verified,
        COALESCE(SUM(CASE WHEN h.status='settled' THEN h.settled_micros ELSE 0 END),0) AS admin_settled,
        COALESCE(SUM(CASE WHEN h.status IN ('reserved','conservative-hold') THEN h.maximum_reserved_micros ELSE 0 END),0) AS admin_reserved
      FROM ai_budget_buckets mb
      CROSS JOIN ai_budget_buckets days
      CROSS JOIN ai_budget_reservations h ON h.day_bucket_id=days.id AND h.month_bucket_id=mb.id
      CROSS JOIN research_runs rr ON rr.id=h.run_id AND rr.request_id=h.request_id
      WHERE mb.scope='site' AND mb.period_kind='month' AND mb.period_start=${from}
        AND days.scope='site' AND days.period_kind='day' AND days.period_start>=${from} AND days.period_start<${to}
        AND rr.user_id=(SELECT id FROM eligible)
    ) allowance`,
    values: [grant.userId, grant.email, start, end],
  };
}

export function monthlyAdmission(grant: MonthlyAdmin | null | undefined, start: number, end: number, remote: boolean) {
  const standard = remote ? "?9" : "?10";
  if (!grant) return { sql: "", values: [], fits: `m.reserved_micros <= ${standard}-m.settled_micros-?4` };
  const usage = monthlyUsageSql(grant, start, end, remote ? 15 : 12);
  const limit = remote ? "?19" : "?16";
  const owner = remote ? "?10" : "?11";
  const designated = remote ? "?15" : "?12";
  // Never let a depleted personal allowance spill over into the standard pool.
  // Require the split to fit the site counters before subtracting either part.
  const fits = `(m.reserved_micros>=allowance.admin_reserved AND m.settled_micros>=allowance.admin_settled
    AND CASE WHEN allowance.verified=1 AND ${owner}=${designated}
      THEN allowance.admin_reserved <= ${limit}-allowance.admin_settled-?4
      ELSE m.reserved_micros-allowance.admin_reserved <= ${standard}-(m.settled_micros-allowance.admin_settled)-?4
    END)`;
  return { sql: usage.sql, values: [...usage.values, grant.limitMicros], fits };
}
