"use client";

import Link from "next/link";
import { ArcHomeLink } from "../components/brand/arc-home-link";
import { useEffect, useState } from "react";
import type { AdminHealthSnapshot } from "../server/admin/repository";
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
  return (
    <section className="admin-budget" aria-labelledby="research-budget">
      <header>
        <h2 id="research-budget">Research budget</h2>
        <p>As of <BudgetTime at={budget.asOf} /></p>
      </header>
      <p>Arc reserves up to {dollars(budget.maximumMicros)} per request against both site budgets. Unused funds return after settlement.</p>
      <div className="admin-budget-periods">
        {(["day", "month"] as const).map((key) => {
          const name = key === "day" ? "Daily" : "Monthly";
          const period = budget[key];
          const low = period.availableMicros < budget.maximumMicros;
          return (
            <article key={key} className={low ? "below-minimum" : undefined}>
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
      </div>
    </section>
  );
}

export function AdminHealthView({ snapshot, unlimitedDailyResearch }: { snapshot: AdminHealthSnapshot; unlimitedDailyResearch?: boolean }) {
  return (
    <>
    {snapshot.researchBudget && <ResearchBudget budget={snapshot.researchBudget} />}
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
        <p>Review research budgets, service status, usage, migrations, and recent failures.</p>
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
