"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { HistoryView as HistoryTab, HistoryChange, PlanningHistory, SavedWork } from "../../contracts/planning-history";
import type { PlanningWorkspaceResponse } from "../../contracts/planning-api";
import { planningHistoryClient, type PlanningHistoryClient } from "../../lib/planning-history-client";
import { HistoryList, WorkList } from "./history-list";
import { ArcApiError } from "../../lib/cloud-client";
import { AdaptivePath } from "./adaptive-path";
import { LearningResourceLink } from "./learning-resource-link";
import { updatePageQuery, usePageQuery } from "../../lib/use-page-query";
import { signInHref } from "../../lib/navigation-context";

type Result = { kind: "work"; value: SavedWork } | { kind: "list"; value: PlanningHistory } | { kind: "plan"; value: PlanningWorkspaceResponse };

export function PlanHistory({ ownerId, client = planningHistoryClient }: { ownerId: string; client?: PlanningHistoryClient }) {
  // Remount before rendering any response from a different account.
  return <OwnedPlanHistory key={ownerId} ownerId={ownerId} client={client} />;
}

function OwnedPlanHistory({ client, ownerId }: { client: PlanningHistoryClient; ownerId: string }) {
  const query = usePageQuery();
  const tab = query.get("view");
  const view = tab === "trash" || tab === "work" ? tab : "plans";
  const goal = view === "trash" ? null : query.get("goal") || null;
  const page = (key: string) => {
    const raw = query.get(key) ?? "0";
    return /^\d{1,6}$/.test(raw) && Number(raw) <= 100000 ? Math.floor(Number(raw) / 20) * 20 : 0;
  };
  const offset = page("offset");
  const workOffset = page("workOffset");
  return <HistoryView key={JSON.stringify([view,goal,offset,workOffset])} client={client} goal={goal} view={view}
    offset={offset} workOffset={workOffset} ownerId={ownerId} />;
}

const tabs = { plans: "Plans", trash: "Trash", work: "Saved work" };
const descriptions = {
  plans: "Select past plans to move them to Trash, or resume one where you left off.",
  trash: "Restore plans within 30 days. After that, only saved work and learning records remain available.",
  work: "Completed units and proofs from past plans stay here, even after you delete a plan.",
};
const messages = {
  rename: "Plan renamed.", activate: "Your current plan has changed.", trash: "Moved to Trash. You have 30 days to restore.",
  restore: "Restored to Plans.", delete: "Removed from Trash. Your saved work is still available.",
};
type Notice = { action: HistoryChange["action"] } | { error: string };

function HistoryView({ client, goal, offset, ownerId, view, workOffset }: {
  client: PlanningHistoryClient; goal: string | null; offset: number; ownerId: string; view: HistoryTab; workOffset: number;
}) {
  const positionKey = `arc-history-position:${JSON.stringify([ownerId, view, offset])}`;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<"sign-in" | "retry" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        let next: Result;
        if (!goal) next = { kind: "list", value: view === "plans" ? await client.list(offset, signal) : await client.list(offset, signal, view) };
        else if (view === "work" && client.work) next = { kind: "work", value: await client.work(goal, workOffset, signal) };
        else next = { kind: "plan", value: await client.load(goal, signal) };
        if (!signal.aborted) setResult(next);
      } catch (e) {
        if (!signal.aborted) setError(e instanceof ArcApiError && e.status === 401 ? "sign-in" : "retry");
      }
    };
    void load();
    return () => controller.abort();
  }, [client, goal, offset, view, workOffset, revision]);
  useEffect(() => {
    if (result?.kind !== "list") return;
    let frame = 0;
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(positionKey) ?? "null");
      sessionStorage.removeItem(positionKey);
      if (saved && typeof saved === "object" && "y" in saved && typeof saved.y === "number" && Number.isFinite(saved.y) && saved.y >= 0) {
        const y = saved.y;
        const item = "goal" in saved && typeof saved.goal === "string" ? saved.goal : "";
        frame = requestAnimationFrame(() => {
          document.querySelectorAll<HTMLButtonElement>(".history-goals button[data-goal]").forEach(button => { if (button.dataset.goal === item) button.focus({ preventScroll: true }); });
          window.scrollTo({ top: y, behavior: "instant" });
        });
      }
    } catch { /* Restoring position is optional when session storage is blocked. */ }
    return () => cancelAnimationFrame(frame);
  }, [positionKey, result]);
  function navigate(nextGoal: string | null, nextOffset = offset) {
    if (goal === null && nextGoal) {
      try { sessionStorage.setItem(positionKey, JSON.stringify({ y: window.scrollY, goal: nextGoal })); } catch { /* The URL still restores the list page. */ }
    }
    updatePageQuery({ goal: nextGoal, offset: nextOffset > 0 ? String(nextOffset) : null, workOffset: null });
  }
  function refresh() {
    setError(null);
    setResult(null);
    setRevision(value => value + 1);
  }
  async function change(input: HistoryChange, signal: AbortSignal) {
    if (!client.change) return;
    try {
      await client.change(input, signal);
      if (signal.aborted) return;
      setNotice({ action: input.action });
      if (input.action === "activate") window.dispatchEvent(new Event("arc:learning-changed"));
    } catch (e) {
      if (signal.aborted) return;
      const status = e instanceof ArcApiError ? e.status : 0;
      if (status === 401) { setResult(null); setNotice(null); setError("sign-in"); return; }
      setNotice({ error: status === 409 || status === 404 ? "Your plans changed. Check the updated list before trying again."
        : status === 429 ? "Too many changes. Wait a minute before trying again."
        : "We couldn't confirm the change. Check the updated list before trying again." });
    }
    refresh();
  }
  function paginate(page: number) {
    if (goal && view === "work") updatePageQuery({ workOffset: page ? String(page) : null });
    else navigate(null, page);
  }
  const position = goal ? workOffset : offset;
  const destination = new URLSearchParams({ ...(goal ? { goal } : {}), view, offset: String(offset), workOffset: String(workOffset) });
  return <section className="plan-history">
    <div className="workspace-intro workspace-intro-with-return"><p className="eyebrow">Learning history</p>
      <h1>{goal && view === "work" ? "Saved work" : "Past learning plans"}</h1>
      {goal !== null ? <button className="workspace-return" type="button" onClick={() => navigate(null)}><span aria-hidden="true">←</span> Back to plan history</button> : <Link className="workspace-return" href="/path"><span aria-hidden="true">←</span> Back to current path</Link>}
      {goal !== null && <p className="history-current-return"><Link href="/path"><span aria-hidden="true">←</span> Back to current path</Link></p>}
    </div>
    {!goal && <>
      <nav className="history-tabs" aria-label="Plan history">
        {Object.entries(tabs).map(([key, label]) => <button type="button" key={key} aria-current={key === view ? "page" : undefined}
          onClick={() => { if (view !== key) updatePageQuery({view:key === "plans" ? null : key, goal:null, offset:null, workOffset:null}); }}>
          {label}</button>)}
      </nav>
      <p className="history-help">{descriptions[view]}</p>
    </>}
    {notice && ("error" in notice ? <p role="alert" className="history-notice danger">{notice.error}</p>
      : <p role="status" className="history-notice">{messages[notice.action]}{notice.action === "activate" && <> <a href="/path">Open current path</a></>}</p>)}
    {error === "sign-in" ? <p role="alert">Your session has expired. <Link href={signInHref(`/history?${destination}`, true)}>Sign in again</Link></p>
      : error ? <p role="alert">Plan history is temporarily unavailable. <button type="button" onClick={refresh}>Retry</button></p>
      : !result ? <p role="status">Loading plan history…</p>
      : result.kind === "plan" ? <SavedPlan value={result.value} /> : <>
        {result.kind === "list"
          ? <HistoryList value={result.value} view={view} open={navigate} submit={client.change ? change : undefined} />
          : <WorkList value={result.value} />}
        <nav className="history-pagination" aria-label="Plan history pagination">
          {position > 0 && <button type="button" onClick={() => paginate(Math.max(0, position - 20))}>Previous page</button>}
          {result.value.nextOffset !== null && <button type="button" onClick={() => paginate(result.value.nextOffset!)}>Next page</button>}
        </nav>
      </>}
  </section>;
}

export function SavedPlan({ value }: { value: PlanningWorkspaceResponse }) {
  const { workspace, sourceContext } = value;
  if (!workspace) return <p>This goal has no saved learning plan.</p>;
  const eventLabels = { completed: "Completed", delayed: "Delayed", skipped: "Skipped", too_hard: "Too difficult", already_known: "Self-assessed as known" };
  if (sourceContext?.reference.source !== "research") {
    // Keep the learner's actions visible without reopening the old sample course.
    const tasks = workspace.events.flatMap(event => {
      if (!("unitId" in event)) return [];
      const unit = workspace.dailyUnits.find(item => item.id === event.unitId && item.planVersionId === event.targetPlanVersionId);
      return <li key={event.eventId}>
        <p className="eyebrow">{event.planningDate}</p>
        <strong>{unit?.objective ?? event.unitId}</strong>
        <p>{eventLabels[event.kind]}</p>
      </li>;
    });
    return <section className="history-saved-plan">
      <h2>Learning activity</h2>
      {tasks.length ? <ol>{tasks}</ol> : <p>No task activity was recorded for this path.</p>}
      <p className="history-notice"><Link href={`/history?view=work&goal=${encodeURIComponent(workspace.goalId)}`}>View saved work</Link></p>
    </section>;
  }
  const { blueprint, registry } = sourceContext;
  const resources = new Map(blueprint.resources.map(resource => [resource.id, resource]));
  const templates = new Map(registry.tracks.flatMap(track => track.templates).map(template => [template.id, template]));
  return <div className="history-saved-plan">
    <h2>{blueprint.name}</h2><p className="workspace-notice">Past version · Read-only</p>
    <AdaptivePath readOnly workspace={workspace} blueprint={blueprint} registry={registry} headingLevel={2} title="Saved learning path" />
    <section aria-labelledby="history-days-title"><h2 id="history-days-title">Saved daily schedules</h2><p>Resource links reflect the versions saved at the time.</p>
      {workspace.planVersions.map((plan, index) => <details className="history-plan-version" key={plan.id}>
        <summary>Schedule version {index + 1}{plan.id === workspace.activePlanVersionId ? " · Last used" : ""}</summary>
        <ol>{workspace.dailyUnits.filter(unit => unit.planVersionId === plan.id).map(unit => {
          const title = templates.get(unit.templateId)?.title ?? unit.objective;
          const links = [unit.primaryResourceId, ...unit.alternativeResourceIds].flatMap(id => {
            const resource = resources.get(id);
            return resource && /^https?:\/\//i.test(resource.url) ? [resource] : [];
          });
          return <li key={unit.id}>
            <article className="history-day">
              <p className="eyebrow">{unit.scheduledDate} · {unit.estimatedMinutes} min</p>
              <h3>{title}</h3>
              {title !== unit.objective && <p>{unit.objective}</p>}
              <p className="history-rationale">{unit.whyNow}</p>
              {unit.steps.length > 0 && <details open>
                <summary>Learning steps</summary>
                <ol>{unit.steps.map(step => <li key={step.id}>{step.label}</li>)}</ol>
              </details>}
              <details>
                <summary>Completion criteria and proof</summary>
                <p>{unit.buildTask}</p>
                <ul>{unit.completionCriteria.map(item => <li key={item}>{item}</li>)}</ul>
                <p>{unit.proofRequirement}</p>
              </details>
              {links.length > 0 && <details open>
                <summary>Saved resources</summary>
                <div className="history-sources">{links.map((resource, index) =>
                  <LearningResourceLink key={`${resource.id}-${index}`} resource={resource} primary={resource.id === unit.primaryResourceId} />
                )}</div>
              </details>}
              {workspace.events.filter(event => "unitId" in event && event.unitId === unit.id && event.kind in eventLabels).map(event =>
                <p className="workspace-notice" key={event.eventId}>{eventLabels[event.kind as keyof typeof eventLabels]}</p>)}
            </article>
          </li>;
        })}</ol>
      </details>)}
    </section>
  </div>;
}
