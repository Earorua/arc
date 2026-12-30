import { researchActivityFields, researchReasons, researchStages } from "../../lib/research-quality-labels";
import { researchQualitySchema } from "./repository";

// Each execution, import and budget join is on a unique key. Aggregate at the
// database boundary. Never select user, role, source or provider content.
const stages = Object.keys(researchStages) as (keyof typeof researchStages)[];
const reasons = Object.keys(researchReasons) as (keyof typeof researchReasons)[];
const fields = Object.keys(researchActivityFields) as (keyof typeof researchActivityFields)[];
const activityKeys = ["adjusted", "rescheduled", "missing", "format", "timing", "resource"] as const;
const keys = ["found", "outlines", "covered", "activities", "accepted", "requested", ...activityKeys] as const;
const qualityQuery = `
  WITH recent AS (
    SELECT r.state, r.error_code, e.began_at,
      CASE WHEN r.state = 'failed' AND e.began_at IS NULL AND r.error_code IN
        ('quota-denied','budget-denied','budget-day-denied','budget-month-denied','budget-both-denied')
        THEN 1 ELSE 0 END AS denied,
      CASE WHEN b.status = 'settled' THEN b.settled_micros END AS cost,
      json_extract(j.receipt_metadata_json, '$.latencyMs') AS elapsed,
      json_extract(j.receipt_metadata_json, '$.outcome.kind') AS kind,
      json_extract(j.receipt_metadata_json, '$.outcome.searchStats') AS stats
    FROM research_runs r
    JOIN research_site_executions e ON e.run_id = r.id
    LEFT JOIN research_site_imports j ON j.run_id = e.run_id AND j.job_id = e.job_id
    LEFT JOIN ai_budget_reservations b ON b.id = e.budget_reservation_id AND b.run_id = e.run_id
    WHERE r.updated_at >= ?1 AND r.updated_at <= ?2 AND r.state IN ('ready','failed','needs-review')
  ), grouped AS (
    SELECT denied, state,
      CASE WHEN state = 'ready' OR denied THEN NULL WHEN state = 'needs-review' THEN 'needs-review'
        WHEN error_code IN (${reasons.map(key => "'" + key + "'").join(",")}) THEN error_code ELSE 'other' END AS reason,
      cost, elapsed, kind, json_extract(stats,'$.stages') AS path,
      json_extract(stats,'$.firstPass') AS first_pass, json_extract(stats,'$.lessons') AS lessons,
      json_extract(stats,'$.stage') AS last_stage, json_extract(stats,'$.repair') AS repair,
      json_extract(stats,'$.seen') AS seen, json_extract(stats,'$.removed') AS removed
    FROM recent WHERE began_at IS NOT NULL OR denied = 1
  )
  SELECT denied, state, reason, kind, path, last_stage, repair, COUNT(*) AS runs,
    COUNT(first_pass) AS samples,
    SUM(COALESCE(json_extract(first_pass,'$.search'),0)) AS found,
    COUNT(json_extract(first_pass,'$.outline')) AS outlines,
    SUM(COALESCE(json_extract(first_pass,'$.outline'),0)) AS covered,
    ${["expected", "accepted", "requested"].map(k =>
      "SUM(CASE WHEN first_pass IS NULL THEN 0 ELSE COALESCE(json_extract(lessons,'$." + k + "'),0) END) AS "
      + (k === "expected" ? "activities" : k)).join(", ")},
    ${[...activityKeys, ...fields.map(f => "fields." + f)].map(k =>
      "SUM(COALESCE(json_extract(first_pass,'$.activities." + k + "'),0)) AS " + k.replace(".", "_")).join(", ")},
    COUNT(cost) AS costs, COALESCE(SUM(cost),0) AS spent, COUNT(elapsed) AS timed, COALESCE(SUM(elapsed),0) AS duration,
    COALESCE(SUM(seen),0) AS seen, COALESCE(SUM(removed),0) AS removed
  FROM grouped GROUP BY denied, state, reason, kind, path, last_stage, repair
`;

type Row = Record<typeof keys[number] | `fields_${typeof fields[number]}`, number> & {
  samples: number;
  denied: number; state: string; reason: keyof typeof researchReasons | null; kind: string | null;
  path: string | null; last_stage: string | null; repair: number | null; runs: number;
  costs: number; spent: number; timed: number; duration: number; seen: number; removed: number;
};

export async function readResearchQuality(db: D1Database, asOf: number) {
  const rows = await db.prepare(qualityQuery).bind(asOf - 7 * 86400000, asOf).all<Row>();
  const counts = { asOf, total: 0, ready: 0, measured: 0, blocked: 0, seen: 0, removed: 0, attempts: 0,
    repaired: 0, spentMicros: 0, costs: 0, timed: 0, durationMs: 0 };
  const firstPass = { runs: 0, direct: 0, found: 0, outlines: 0, covered: 0, activities: 0, adjusted: 0,
    accepted: 0, requested: 0, missing: 0, format: 0, resource: 0, timing: 0, rescheduled: 0,
    fields: {} as Partial<Record<typeof fields[number], number>> };
  const stageCounts = stages.map(stage => ({ stage, reached: 0, failed: 0 }));
  const failures = new Map<keyof typeof researchReasons, number>();
  for (const row of rows.results) {
    if (row.denied) { counts.blocked += row.runs; continue; }
    counts.total += row.runs;
    if (row.state === "ready") counts.ready += row.runs;
    if (row.reason) failures.set(row.reason, (failures.get(row.reason) ?? 0) + row.runs);
    counts.costs += row.costs;
    counts.spentMicros += row.spent;
    counts.timed += row.timed;
    counts.durationMs += row.duration;
    // Legacy receipts can contribute to success and cost, never to counters
    // that were not recorded. Every stage is counted at most once per run.
    if (!row.path) continue;
    const path = new Set<string>(JSON.parse(row.path));
    counts.measured += row.runs;
    if (row.samples) {
      firstPass.runs += row.samples;
      if (!row.repair && row.state === "ready") firstPass.direct += row.samples;
      for (const k of keys) firstPass[k] += row[k];
      for (const field of fields) {
        const n = row[`fields_${field}`];
        if (n) firstPass.fields[field] = (firstPass.fields[field] ?? 0) + n;
      }
    }
    counts.seen += row.seen;
    counts.removed += row.removed;
    if (row.repair) {
      counts.attempts += row.runs;
      if (row.state === "ready") counts.repaired += row.runs;
    }
    if (row.kind === "response") path.add("validation");
    const last = row.kind === "response" ? "validation" : row.last_stage;
    for (const item of stageCounts) {
      if (path.has(item.stage)) item.reached += row.runs;
      if (row.state !== "ready" && item.stage === last) item.failed += row.runs;
    }
  }
  return researchQualitySchema.parse({
    ...counts, ...(firstPass.runs && { firstPass }), stages: stageCounts.filter(s => s.reached > 0),
    reasons: Array.from(failures, ([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  });
}
