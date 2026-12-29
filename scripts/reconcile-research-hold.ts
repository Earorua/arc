// Operator-only. Supply the verified sum of distinct billable rows for ONE
// attempt, including tool calls, and a digest of the private evidence. Execute
// the entire returned string in one atomic batch. Never expose as an HTTP API.
export type VerifiedBill = Readonly<{
  receipt: string; evidence: string; model: string; nanoUsd: number;
  first: number; last: number; created: number; updated: number;
  maximum: number; dayVersion: number; monthVersion: number;
}>;

// Use rows from a complete, isolated export for one verified attempt. Reject
// mismatches instead of filtering them out or deduplicating an ambiguous bill.
// Only cost_total is additive. Cache credits and tool breakdowns are included.
export function verifiedOpenRouterSpend(rows: readonly Record<string, string>[], attempt: {
  keyName: string; model: string; beganAt: number; producedAt: number;
}): Pick<VerifiedBill, "first" | "last" | "nanoUsd"> {
  const reject = (): never => { throw new Error("Cannot establish one verified OpenRouter charge"); };
  if (!rows.length || !attempt.keyName.trim() || !attempt.model.trim()
    || !Number.isSafeInteger(attempt.beganAt) || !Number.isSafeInteger(attempt.producedAt)) reject();
  const seen = new Set<string>();
  let sum = BigInt(0);
  let first = Infinity;
  let last = -Infinity;
  for (const row of rows) {
    const id = row.generation_id;
    const stamp = row.created_at.replace(" ", "T") + "Z";
    const ms = Date.parse(stamp);
    const model = row.model_permaslug;
    if (!/^gen-[A-Za-z0-9_-]{1,124}$/u.test(id) || seen.has(id) || row.api_key_name !== attempt.keyName
      || row.spend_is_known !== "true" || row.cancelled !== "false" || row.byok_usage_inference !== "0"
      || !Number.isSafeInteger(ms) || new Date(ms).toISOString() !== stamp || ms < attempt.beganAt || ms > attempt.producedAt
      || !(model === attempt.model || (model.startsWith(attempt.model + "-") && /^\d{8}$/u.test(model.slice(attempt.model.length + 1))))
      || !/^(?:0|[1-9]\d{0,6})(?:\.\d{1,9})?$/u.test(row.cost_total)) reject();
    const [whole, fraction = ""] = row.cost_total.split(".");
    sum += BigInt(whole + fraction.padEnd(9, "0"));
    seen.add(id);
    first = Math.min(ms, first);
    last = Math.max(ms, last);
  }
  if (sum <= BigInt(0) || sum > BigInt(Number.MAX_SAFE_INTEGER)) reject();
  return { first, last, nanoUsd: Number(sum) };
}

export function reconciliationSql(input: VerifiedBill): string {
  const { receipt, evidence, model, nanoUsd, first, last, created, updated, maximum, dayVersion, monthVersion } = input;
  const date = new Date(created);
  const day = Math.floor(created / 86400000) * 86400000;
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  if (![receipt, evidence].every(v => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v))
    || typeof model !== "string" || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.:-]{1,100}$/u.test(model)
    || ![first, last, created, updated, maximum, dayVersion, monthVersion, nanoUsd, day, month]
      .every(n => Number.isSafeInteger(n) && n > 0)
    || first < created || first > last || updated < created) throw new Error("Invalid bill evidence");
  const amount = Number((BigInt(nanoUsd) + BigInt(999)) / BigInt(1000));
  const id = "research-bill:" + evidence;
  const target = `SELECT mutation_id FROM idempotency_records WHERE id='${id}'`;
  const timestamp = `(SELECT created_at FROM idempotency_records WHERE id='${id}')`;
  // A failed predicate must abort the whole batch, including the evidence insert.
  const assertRows = (n: number) => `SELECT CASE WHEN changes()=${n} THEN 1 ELSE json('row mismatch') END AS checked_rows;`;
  return `INSERT INTO idempotency_records(id,user_id,scope,mutation_id,response_json,created_at)
    SELECT '${id}',r.user_id,'research-bill-v1',b.id,
      json_object('receipt',j.receipt_hash,'evidence','${evidence}','nanoUsd',${nanoUsd},'micros',${amount}),
      CAST(ROUND(unixepoch('subsec')*1000) AS INTEGER)
    FROM ai_budget_reservations b
    JOIN research_runs r ON r.id=b.run_id AND r.request_id=b.request_id
    JOIN research_site_executions e ON e.run_id=r.id AND e.request_id=r.request_id AND e.user_id=r.user_id AND e.budget_reservation_id=b.id
    JOIN research_site_imports j ON j.run_id=r.id AND j.request_id=r.request_id AND j.user_id=r.user_id AND j.job_id=e.job_id AND j.request_hash=e.request_hash
    JOIN ai_budget_buckets d ON d.id=b.day_bucket_id JOIN ai_budget_buckets m ON m.id=b.month_bucket_id
    WHERE b.created_at=${created} AND b.updated_at=${updated} AND b.status='conservative-hold' AND b.settled_micros=0
      AND b.maximum_reserved_micros=${maximum} AND e.maximum_micros=${maximum}
      AND r.state='failed' AND j.phase=5 AND j.mode='body' AND j.receipt_hash='${receipt}'
      AND json_extract(j.audit_json,'$.provider')='openrouter' AND json_extract(j.audit_json,'$.model')='${model}'
      AND json_extract(j.audit_json,'$.status') IN ('rejected','failed') AND json_type(j.audit_json,'$.usage')='null'
      AND json_extract(j.settlement_json,'$.kind')='unknown' AND e.began_at<=${first}
      AND json_extract(j.receipt_metadata_json,'$.producedAt')>=${last}
      AND NOT EXISTS(SELECT 1 FROM research_site_recoveries p WHERE p.job_id=e.job_id)
      AND d.scope='site' AND m.scope='site' AND d.period_kind='day' AND m.period_kind='month'
      AND d.period_start=${day} AND m.period_start=${month} AND d.version=${dayVersion} AND m.version=${monthVersion}
      AND d.reserved_micros>=${maximum} AND m.reserved_micros>=${maximum};
    ${assertRows(1)}
    UPDATE ai_budget_reservations SET status='settled',settled_micros=${amount},updated_at=${timestamp}
      WHERE id=(${target}) AND status='conservative-hold' AND updated_at=${updated};
    ${assertRows(1)}
    UPDATE ai_budget_buckets SET reserved_micros=reserved_micros-${maximum},settled_micros=settled_micros+${amount},version=version+1,updated_at=${timestamp}
      WHERE id IN (SELECT day_bucket_id FROM ai_budget_reservations WHERE id=(${target})
        UNION SELECT month_bucket_id FROM ai_budget_reservations WHERE id=(${target})) AND reserved_micros>=${maximum};
    ${assertRows(2)}`.replace(/\s+/gu, " ").trim();
}
