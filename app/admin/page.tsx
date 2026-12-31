"use client";

import Link from "next/link";
import { ArcHomeLink } from "../components/brand/arc-home-link";
import { useEffect, useState } from "react";
import type { AdminHealthSnapshot } from "../server/admin/repository";
import { researchActivityFields, researchReasons, researchStages } from "../lib/research-quality-labels";
import { signInHref } from "../lib/navigation-context";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; snapshot: AdminHealthSnapshot; unlimitedDailyResearch: boolean }
  | { status: "failed"; signIn: boolean; forbidden: boolean };

const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const dollars = (micros: number) => usd.format(micros / 1_000_000);

function BudgetTime({ at, local = false }: { at: number; local?: boolean }) {
  const date = new Date(at);
  const iso = date.toISOString();
  const localTime = local && date.getTimezoneOffset() !== 0
    ? date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : null;
  return <time dateTime={iso}>
    {iso.slice(0, 10)} {iso.slice(11, 16)} UTC{localTime && ` (${localTime} local)`}
  </time>;
}

function ResearchBudget({ budget }: { budget: NonNullable<AdminHealthSnapshot["researchBudget"]> }) {
  const periods = [
    { name: budget.adminMonth || budget.perAccount ? "Shared daily" : "Daily", period: budget.day },
    ...(budget.adminMonth ? [{ name: "Your monthly", period: budget.adminMonth }] : []),
    { name: budget.perAccount ? "Your monthly" : budget.adminMonth ? "Standard monthly" : "Monthly", period: budget.month },
  ];
  return (
    <section className="admin-budget" aria-labelledby="research-budget">
      <header>
        <h2 id="research-budget">Research budget</h2>
        <p>As of <BudgetTime at={budget.asOf} /></p>
      </header>
      <p>Arc reserves up to {dollars(budget.maximumMicros)} per request from the shared daily budget and the applicable monthly balance. Unused funds return after settlement.</p>
      {budget.adminMonth && <p>Your account uses its own monthly balance. Other accounts share the standard monthly balance.</p>}
      <div className="admin-budget-periods">
        {periods.map(({ name, period }) => {
          const low = period.availableMicros < budget.maximumMicros;
          return (
            <article key={name} className={low ? "below-minimum" : undefined}>
              <h3>{name} balance</h3>
              <p className="admin-budget-amount">
                <strong>{dollars(period.availableMicros)}</strong> available of {dollars(period.limitMicros)}
              </p>
              <div className="admin-budget-meter" aria-hidden="true">
                <div style={{ width: `${100 * period.availableMicros / period.limitMicros}%` }} />
              </div>
              <p>{dollars(period.settledMicros)} spent · {dollars(period.reservedMicros)} reserved</p>
              <p>Resets <BudgetTime at={period.resetsAt} local /></p>
              {low && <p className="admin-budget-warning">{name} budget is below the amount needed for a new request.</p>}
            </article>
          );
        })}
        {budget.perAccount && (
          <article>
            <h3>Standard monthly limit</h3>
            <p className="admin-budget-amount">
              <strong>{dollars(budget.perAccount.standardLimitMicros)}</strong> per account
            </p>
            <p>Each standard account has its own monthly allowance.</p>
            <p>Site total this month · {dollars(budget.perAccount.siteSettledMicros)} spent · {dollars(budget.perAccount.siteReservedMicros)} reserved</p>
          </article>
        )}
      </div>
    </section>
  );
}

function rate(value: number, count: number) {
  return count ? (value / count).toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 }) : "—";
}

function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + String(seconds % 60).padStart(2, "0") + "s";
}

type FirstPassData = NonNullable<NonNullable<AdminHealthSnapshot["researchQuality"]>["firstPass"]>;

function FirstPass({ data }: { data?: FirstPassData }) {
  if (!data) return (
    <div className="first-pass">
      <h3>First-pass quality</h3>
      <p>Waiting for a run with first-pass data. Earlier runs are excluded.</p>
    </div>
  );
  const rows = [
    ["Approved links on first search", data.found, data.runs],
    ["Complete initial outlines", data.covered, data.outlines],
    ["Activities accepted unchanged", data.accepted - data.adjusted, data.activities],
    ["Activities ready after local checks", data.accepted, data.activities],
    ["Plans ready without model repair", data.direct, data.runs],
  ] as const;
  const issues = [
    ["Missing or mismatched activity", data.missing], ["Invalid format", data.format],
    ["Course mismatch", data.resource], ["Timing conflict", data.timing],
  ] as const;
  const fields = (Object.keys(researchActivityFields) as (keyof typeof researchActivityFields)[])
    .filter(k => data.fields[k]).sort((a, b) => data.fields[b]! - data.fields[a]!);
  return (
    <div className="quality-reports first-pass">
      <div>
        <h3>First-pass quality</h3>
        <p>{data.runs} measured · Passed / evaluated</p>
        <ul>{rows.map(([label, n, total]) => (
          <li key={label}>
            <span>{label}</span>
            <span className="quality-ratio">{total ? n + " / " + total : "No samples"}</span>
            <strong>{rate(n, total)}</strong>
          </li>
        ))}</ul>
      </div>
      <div>
        <h3>Activity corrections</h3>
        <p>{data.adjusted} fixed locally · {data.rescheduled} rescheduled · {data.requested} sent for repair</p>
        {data.activities > data.accepted ? (
          <ul>{issues.filter(([, n]) => n).map(([label, n]) => <li key={label}><span>{label}</span><strong>{n}</strong></li>)}</ul>
        ) : <p className="quality-empty">{data.activities ? "All activities passed local checks." : "No activity samples yet."}</p>}
        {fields.length > 0 && <details>
          <summary>Fields that failed validation</summary>
          <ul>{fields.map(k => <li key={k}><span>{researchActivityFields[k]}</span><strong>{data.fields[k]}</strong></li>)}</ul>
          <p>One activity may have several invalid fields.</p>
        </details>}
      </div>
    </div>
  );
}

function ResearchQuality({ data: q }: { data: NonNullable<AdminHealthSnapshot["researchQuality"]> }) {
  const metrics = [
    ["Success rate", rate(q.ready, q.total), q.total && q.ready + " of " + q.total + " ready"],
    ["Auto-repair success", rate(q.repaired, q.attempts), q.attempts && q.repaired + " of " + q.attempts + " repaired"],
    ["Links filtered", rate(q.removed, q.seen), q.seen && q.removed + " of " + q.seen + " citations"],
    ["Average cost", q.costs ? dollars(q.spentMicros / q.costs) : "—", q.costs && q.costs + " settled"],
    ["Average runtime", q.timed ? duration(q.durationMs / q.timed) : "—", q.timed && q.timed + " timed"],
  ] as const;
  return (
    <section className="admin-budget admin-quality" aria-labelledby="research-quality">
      <header>
        <h2 id="research-quality">Research quality</h2>
        <p>Last 7 days · Through <BudgetTime at={q.asOf} /></p>
      </header>
      <p>{q.total} finished · {q.total - q.ready} unsuccessful or awaiting review · {q.blocked} blocked by quota or budget before execution</p>
      <dl className="quality-summary">
        {metrics.map(([name, value, detail]) => (
          <div key={name}><dt>{name}</dt><dd><strong>{value}</strong><span>{detail || "No samples"}</span></dd></div>
        ))}
      </dl>
      <FirstPass data={q.firstPass} />
      <div className="quality-reports">
        <div>
          <h3>Failures by stage</h3>
          <p>Stopped here / reached this stage</p>
          {q.stages.length ? (
            <ul>{q.stages.map(s => (
              <li key={s.stage}>
                <span>{researchStages[s.stage]}</span>
                <span className="quality-ratio">{s.failed} / {s.reached}</span>
                <strong>{rate(s.failed, s.reached)}</strong>
                <span className="quality-line" aria-hidden="true" style={{ width: 100 * s.failed / s.reached + "%" }} />
              </li>
            ))}</ul>
          ) : <p className="quality-empty">No stage data yet.</p>}
        </div>
        <div>
          <h3>Failure reasons</h3>
          <p>One outcome per unsuccessful run</p>
          {q.reasons.length ? (
            <ul>{q.reasons.map(row => (
              <li key={row.reason}><span>{researchReasons[row.reason]}</span><strong>{row.count}</strong></li>
            ))}</ul>
          ) : <p className="quality-empty">{q.total ? "No failures in this period." : "No completed runs yet."}</p>}
        </div>
      </div>
      <details>
        <summary>How these metrics are counted</summary>
        <p>Success means the site accepted the result. Running requests and blocked starts are excluded.
          Auto-repair counts each run with an extra search, course match or lesson correction once.
          Filtered links failed URL or publisher checks. Each stage counts a run once, even after a restart.</p>
        <p>First-pass data includes only runs that report it. An outline passes when all skills have verified courses before correction.
          Activity rates use completed first drafts. Local adjustments include rescheduling and format fixes.
          A plan can pass without model repair even if it needed local adjustments.</p>
        <p>{q.measured} of {q.total} finished runs include stage, repair and link data. Averages use settled charges and recorded execution times.</p>
      </details>
    </section>
  );
}

export function AdminHealthView({ snapshot, unlimitedDailyResearch }: { snapshot: AdminHealthSnapshot; unlimitedDailyResearch?: boolean }) {
  return (
    <>
    {snapshot.researchBudget && <ResearchBudget budget={snapshot.researchBudget} />}
    {snapshot.researchQuality && <ResearchQuality data={snapshot.researchQuality} />}
    <section className="admin-grid" aria-label="Arc operational health">
      <article className="admin-card admin-service">
        <p className="section-index">01 / System</p>
        <h2>Service</h2>
        <strong>{snapshot.service === "ok" ? "Operating normally" : "Needs attention"}</strong>
      </article>
      <article className="admin-card">
        <p className="section-index">02 / Control</p>
        <h2>AI switch</h2>
        <strong>{snapshot.ai.enabled ? "Enabled" : "Disabled"}</strong>
      </article>
      <article className="admin-card">
        <p className="section-index">03 / Today</p>
        <h2>Usage</h2>
        <strong>{snapshot.ai.callsToday} calls / {snapshot.ai.acceptedToday} accepted</strong>
        <span>{snapshot.ai.budgetUnitsToday} budget units</span>
        {unlimitedDailyResearch && <span>No daily Research limit on your account. Rate and site budget limits still apply.</span>}
      </article>
      <article className="admin-card">
        <p className="section-index">04 / Transfer</p>
        <h2>Migrations</h2>
        <strong>{snapshot.migrations.pending} pending / {snapshot.migrations.failed24h} failed / {snapshot.migrations.completed24h} completed</strong>
        <span>Last 24 hours</span>
      </article>
      <article className="admin-card admin-failures">
        <p className="section-index">05 / Diagnostics</p>
        <h2>Recent failures</h2>
        {snapshot.failures.length === 0 ? (
          <p>No sanitized failures in the last 24 hours.</p>
        ) : (
          <ol>
            {snapshot.failures.map((failure) => (
              <li key={`${failure.requestId}:${failure.occurredAt}`}>
                <div><strong>{failure.code}</strong><span>{failure.route}</span></div>
                <small>{failure.requestId} · {failure.occurredAt}</small>
              </li>
            ))}
          </ol>
        )}
      </article>
    </section>
    </>
  );
}

export default function AdminPage() {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    void fetch("/api/admin/health", { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Object.assign(new Error("Admin health unavailable."), { status: response.status });
        return response.json() as Promise<{ health: AdminHealthSnapshot; unlimitedDailyResearch?: boolean }>;
      })
      .then(({ health, unlimitedDailyResearch }) => {
        if (active) setLoad({ status: "ready", snapshot: health, unlimitedDailyResearch: unlimitedDailyResearch === true });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const status = typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status: unknown }).status)
          : 0;
        setLoad({ status: "failed", signIn: status === 401, forbidden: status === 403 });
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main id="main-content" tabIndex={-1} className="admin-page">
      <header className="admin-header">
        <ArcHomeLink />
        <span>Site administration · Read only</span>
      </header>
      <div className="admin-intro">
        <p className="eyebrow">Operational health</p>
        <h1>Site health at a glance</h1>
        <p>Review research quality, budgets, usage and service status.</p>
      </div>
      {load.status === "loading" && <p className="admin-loading" role="status">Loading site health…</p>}
      {load.status === "failed" && (
        <div className="cloud-status" role="alert">
          <p>{load.signIn ? "Sign in to view site administration." : load.forbidden ? "This account does not have administrator access." : "Site health is temporarily unavailable."}</p>
          <Link href={load.signIn ? signInHref("/admin", true) : "/"}>{load.signIn ? "Sign in and return" : "Back to home"}</Link>
        </div>
      )}
      {load.status === "ready" && <AdminHealthView snapshot={load.snapshot} unlimitedDailyResearch={load.unlimitedDailyResearch} />}
    </main>
  );
}
