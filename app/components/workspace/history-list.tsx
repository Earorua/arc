"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { planNameSchema, type HistoryChange, type HistoryGoal, type HistoryRef, type HistoryView,
  type PlanningHistory, type SavedWork } from "../../contracts/planning-history";
import { getRoleDisplayName } from "../../lib/personalized-plan";

type Action = HistoryChange["action"];
type Editable = HistoryGoal & HistoryRef;
type Selection = { action: Action; items: Editable[] };
type Current = PlanningHistory["current"];
const verbs = { rename: "Save name", trash: "Move to trash", restore: "Restore", delete: "Delete forever", activate: "Make current" };
const empty = { plans: "No past learning plans yet.", trash: "Trash is empty.", work: "No completed units or proofs from past plans yet." };
type GoalLabel = Pick<HistoryGoal, "roleId" | "name" | "hasResearchSource">;
const roleName = (item: GoalLabel) => item.hasResearchSource !== true && item.roleId === "ai-native-full-stack-engineer"
  ? "Saved plan" : getRoleDisplayName(item.roleId);
const nameOf = (item: GoalLabel) => item.name ?? roleName(item);
const reference = ({id, version}: HistoryRef) => ({ id, version });
const dateOf = (time: number) => new Date(time).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });

function HistoryDialog({ selection: { action, items }, current, cancel, submit }: {
  selection: Selection; current: Current; cancel(): void; submit(change: HistoryChange, signal: AbortSignal): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(nameOf(items[0]));
  const [confirmed, setConfirmed] = useState(false);
  const validName = planNameSchema.safeParse(name);
  const count = items.length + (items.length === 1 ? " plan" : " plans");
  const destructive = action === "delete";
  const disabled = busy || (destructive && !confirmed)
    || (action === "rename" && (!validName.success || validName.data === nameOf(items[0])));
  useEffect(() => {
    const modal = dialog.current!;
    const previous = document.activeElement;
    if (typeof modal.showModal === "function") modal.showModal();
    else modal.setAttribute("open", "");
    if (action === "rename") modal.querySelector("input")?.select();
    else modal.querySelector("button")?.focus();
    return () => {
      pending.current?.abort();
      modal.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [action]);

  function confirm() {
    if (disabled || pending.current) return;
    const goals = items.map(reference);
    let command: HistoryChange;
    if (action === "rename") command = { action, goal: goals[0], name: name.trim() };
    else if (action === "activate") {
      if (current === undefined) return;
      command = { action, goal: goals[0], current: current ? reference(current) : null };
    } else if (action === "delete") command = { action, goals, confirmation: "delete-forever" };
    else command = { action, goals };
    pending.current = new AbortController();
    setBusy(true);
    void submit(command, pending.current.signal);
  }

  return <dialog className="history-dialog" ref={dialog} aria-labelledby="history-question"
    onCancel={event => { event.preventDefault(); if (!pending.current) cancel(); }}>
    <form onSubmit={event => { event.preventDefault(); confirm(); }}>
      <h2 id="history-question">{{ rename: "Rename plan", trash: "Move " + count + " to trash?",
        restore: "Restore " + count + "?", delete: "Delete " + count + " forever?", activate: "Switch current plan?" }[action]}</h2>
      {action === "rename" ? <>
        <p>Only the name in your history changes. The role and course content stay the same.</p>
        <label htmlFor="history-name">Plan name</label>
        <input id="history-name" type="text" value={name} maxLength={80} required disabled={busy}
          onChange={event => setName(event.target.value)} aria-invalid={!validName.success} aria-describedby="history-name-help" />
        <p id="history-name-help">{validName.success ? "Up to 80 characters." : "Enter a name without line breaks or control characters."}</p>
      </> : <>
        <ul>{items.map(item => <li key={item.id}><bdi>{nameOf(item)}</bdi> <span>· {dateOf(item.createdAt)}</span></li>)}</ul>
        {action === "activate" && <p>Resume this plan with its saved progress. {current && <>
          Your current plan, <strong><bdi>{nameOf(current)}</bdi></strong>, will move to history with its progress and proofs intact.</>}</p>}
        {action === "trash" && <p>You have <strong>30 days</strong> to restore from Trash. Your current plan, progress and proofs are protected.</p>}
        {action === "restore" && <p>Restored plans return to Plans. Your current plan stays the same.</p>}
        {destructive && <>
          <p>You will no longer be able to open or restore {items.length === 1 ? "this plan" : "these plans"}. Completed units and proofs stay in Saved work. Learning records and attached files are retained.</p>
          <label className="history-check"><input type="checkbox" checked={confirmed} disabled={busy}
            onChange={event => setConfirmed(event.target.checked)} />I understand this cannot be undone.</label>
        </>}
      </>}
      <div className="history-dialog-actions">
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" className={destructive ? "history-confirm danger" : "history-confirm"} disabled={disabled}>{busy ? "Saving…" : verbs[action]}</button>
      </div>
    </form>
  </dialog>;
}

export function HistoryList({ value, view, open, submit }: {
  value: PlanningHistory; view: HistoryView; open(goal: string): void;
  submit?: (change: HistoryChange, signal: AbortSignal) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Selection | null>(null);
  const { goals, current } = value;
  const editable = (item: HistoryGoal): item is Editable =>
    !!submit && view !== "work" && item.version !== undefined && item.id !== current?.id;
  const eligible = goals.filter(editable);
  const chosen = eligible.filter(item => selected.includes(item.id));
  const all = chosen.length === eligible.length;

  return <>
    {view === "plans" && current && <p className="history-current">Current plan <strong><bdi>{nameOf(current)}</bdi></strong></p>}
    {eligible.length > 0 && <div className="history-selection">
      <label className="history-check"><input type="checkbox" aria-label="Select all on this page" checked={all}
        ref={el => { if (el) el.indeterminate = !!chosen.length && !all; }}
        onChange={() => setSelected(all ? [] : eligible.map(item => item.id))} />Select page</label>
      {chosen.length > 0 && <div className="history-actions">
        {(view === "trash" ? ["restore", "delete"] as const : ["trash"] as const).map(action =>
          <button type="button" className={action === "restore" ? "" : "danger"} key={action}
            onClick={() => setDialog({ action, items: chosen })}>{verbs[action]} ({chosen.length})</button>)}
      </div>}
    </div>}
    {goals.length === 0 ? <p className="history-empty">{empty[view]}</p>
      : <ul className="history-goals">{goals.map(item => {
        const name = nameOf(item);
        const checked = selected.includes(item.id);
        return <li key={item.id} className={checked ? "is-selected" : undefined}>
          <div className="history-summary">
            {editable(item) && <label className="history-check"><input type="checkbox" aria-label={"Select " + name} checked={checked}
              onChange={() => setSelected(ids => checked ? ids.filter(id => id !== item.id) : [...ids, item.id])} /></label>}
            <div><strong><bdi>{name}</bdi></strong>
              <p>{item.name && <>{roleName(item)} · </>}{dateOf(item.createdAt)}
                {view !== "work" && <> · {item.targetWeeks} weeks · {item.weeklyMinutes} min per week</>}</p>
              {view === "trash" && item.expiresAt && <p className="history-expiry">Restore before {new Date(item.expiresAt).toLocaleString("en", {dateStyle:"medium",timeStyle:"short"})}</p>}
              {view === "plans" && (item.progress ? <p className="history-progress">{item.progress.completedUnits} / {item.progress.totalUnits} learning units complete</p>
                : item.hasWorkspace ? <p className="history-progress">Progress is temporarily unavailable</p> : <p>Basic path</p>)}
            </div>
          </div>
          {view === "work" && <button type="button" data-goal={item.id} onClick={() => open(item.id)} aria-label={"View work for " + name}>View work ↗</button>}
          {view === "plans" && <div className="history-actions">
            {!item.hasWorkspace && <Link href={`/history?view=work&goal=${encodeURIComponent(item.id)}`} aria-label={"Saved work for " + name}>Saved work ↗</Link>}
            {item.hasWorkspace && <button type="button" data-goal={item.id} onClick={() => open(item.id)} aria-label={"View " + name}>View plan ↗</button>}
            {editable(item) && <button type="button" onClick={() => setDialog({action:"rename",items:[item]})} aria-label={"Rename " + name}>Rename</button>}
            {editable(item) && item.hasWorkspace && item.hasResearchSource === true && current !== undefined && <button type="button" className="history-activate"
              onClick={() => setDialog({action:"activate",items:[item]})} aria-label={"Make current " + name}>Make current</button>}
          </div>}
        </li>;
      })}</ul>}
    {dialog && submit && <HistoryDialog selection={dialog} current={current} cancel={() => setDialog(null)} submit={submit} />}
  </>;
}

export function WorkList({ value }: { value: SavedWork }) {
  return value.items.length === 0 ? <p>No saved work on this page.</p> : <ul className="history-goals">
    {value.items.map(item => <li key={item.kind + item.id}>
      <div><p className="eyebrow">{item.kind === "proof" ? "Proof" : "Completed unit"} · {dateOf(item.date)}</p>
        <strong>{item.title}</strong>{item.summary && <p>{item.summary}</p>}</div>
      <div className="history-actions">
        {item.url && <a href={item.url} target="_blank" rel="noreferrer">Open project ↗</a>}
        {item.asset && <a href={`/api/proofs/${encodeURIComponent(item.id)}/asset`} download>Download file</a>}
      </div>
    </li>)}
  </ul>;
}
