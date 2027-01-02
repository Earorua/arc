import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { AdaptiveTodaySession } from "../../app/components/today/adaptive-today-session";
import { PLANNING_SCHEMA_VERSION, planningWorkspaceSchema } from "../../app/contracts/planning";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";
import { buildLearningPaths } from "../../app/lib/planning/path-builder";
import { buildPlanVersion } from "../../app/lib/planning/scheduler";
import { applyPlanningEvent } from "../../app/lib/planning/event-reducer";

function workspace(firstDayMinutes?: number) {
  const audit = { id: "audit-today", schemaVersion: PLANNING_SCHEMA_VERSION, blueprintId: flagshipBlueprint.id, blueprintVersion: flagshipBlueprint.version, answers: flagshipBlueprint.skills.map(({ id }) => ({ skillId: id, level: "unseen" as const, evidenceRefs: [] })), evidence: [], createdBy: "learner", inputFingerprint: "audit-today-fingerprint" };
  const availability = { id: "availability-today", schemaVersion: PLANNING_SCHEMA_VERSION, timeZone: "UTC", weekdays: { monday: 180, tuesday: 180, wednesday: 180, thursday: 180, friday: 180, saturday: 180, sunday: 180 }, exceptions: firstDayMinutes === undefined ? [] : [{ date: "2026-08-14", minutes: firstDayMinutes, reason: null }], weeklyMinutes: 1260, inputFingerprint: "availability-today-fingerprint" };
  const target = { id: "target-today", schemaVersion: PLANNING_SCHEMA_VERSION, targetWeeks: 18, inputFingerprint: "target-today-fingerprint" };
  const path = buildLearningPaths({ blueprint: flagshipBlueprint, registry: flagshipUnitRegistry, audit, availability, target, planningDate: "2026-08-14" }).fullScope;
  const built = buildPlanVersion({ path, registry: flagshipUnitRegistry, availability, planningDate: "2026-08-14", generation: "initial", baseVersionId: null, replanReason: null, completedUnitIds: new Set() });
  return planningWorkspaceSchema.parse({ id: "workspace-today", goalId: "goal-today", revision: 0, lastSequence: 0, audit, availability, availabilityVersions: [availability], target, pathVersions: [path], planVersions: [built.plan], dailyUnits: built.dailyUnits, events: [], activePathVersionId: path.id, activePlanVersionId: built.plan.id, pendingPlanVersionId: null });
}

const fixedNow = () => new Date("2026-08-14T10:00:00.000Z");

async function openAdjustments(user: ReturnType<typeof userEvent.setup>) {
  const summary = screen.getByText("Adjust this task");
  if (!summary.closest("details")!.open) await user.click(summary);
}

afterEach(cleanup);
describe("AdaptiveTodaySession", () => {
  it("shows the full course duration separately from today's allocated time", () => {
    const current = workspace();
    const blueprint = structuredClone(flagshipBlueprint);
    const resource = blueprint.resources.find(r => r.id === current.dailyUnits[0]!.primaryResourceId)!;
    Object.assign(resource, { format: "course", purpose: "primary", estimatedMinutes: 2400, title: "Long course" });
    const { audit, availability, target } = current;
    const path = buildLearningPaths({ blueprint, registry: flagshipUnitRegistry, audit, availability, target, planningDate: "2026-08-14" }).fullScope;
    const { plan, dailyUnits } = buildPlanVersion({ path, registry: flagshipUnitRegistry, availability, planningDate: "2026-08-14",
      generation: "initial", baseVersionId: null, replanReason: null, completedUnitIds: new Set() });
    const state = { ...current, pathVersions: [path], activePathVersionId: path.id, planVersions: [plan], activePlanVersionId: plan.id, dailyUnits };
    render(<AdaptiveTodaySession workspace={state} blueprint={blueprint} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Long course" })).toBeInTheDocument();
    expect(screen.getByText(/Main task 1 of 3/)).toBeInTheDocument();
    const timeline = screen.getByRole("list", { name: "Seven-day learning schedule", hidden: true });
    const day = timeline.querySelector("li")!;
    expect(within(day).getAllByText("Long course")).toHaveLength(1);
    expect(day).toHaveTextContent("3 tasks");
    expect(day).toHaveTextContent("180 min scheduled");
    expect(day).toHaveTextContent("Course · 2 hr–3 hr of 40 hr");
    expect(screen.getByText(/Course · 0 min–1 hr of 40 hr\./)).toBeInTheDocument();
    expect(screen.getByText(/Full course · 40 hr/)).toBeInTheDocument();
    expect(screen.getByText(/Course · 1 hr–2 hr of 40 hr/)).toBeInTheDocument();
  });

  it("shows a completed route after its saved week instead of a version error or a repeated task", () => {
    const current = workspace();
    const path = current.pathVersions[0];
    path.units = path.units.slice(0, 3);
    path.phases = path.phases.map(phase => ({ ...phase, unitIds: phase.unitIds.filter(id => path.units.some(unit => unit.id === id)) })).filter(phase => phase.unitIds.length > 0);
    current.events = current.pathVersions[0].units.map((unit, index) => ({ kind: "completed" as const, unitId: unit.id, actualMinutes: null, planningDate: "2026-08-14", occurredAt: "2026-08-14T10:00:00.000Z", eventId: `done-${index}`, mutationId: `done-${index}`, sequence: index + 1, targetPlanVersionId: current.activePlanVersionId }));
    current.lastSequence = current.events.length;
    planningWorkspaceSchema.parse(current);
    render(<AdaptiveTodaySession workspace={current} now={() => new Date("2026-10-28T10:00:00.000Z")} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "You have completed this path." })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete task" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Review your learning path" })).toHaveAttribute("href", "/path");
  });
  it("links the actual task skill and keeps mobile resources available on demand", () => {
    const previous = window.matchMedia;
    window.matchMedia = vi.fn(query => ({ matches: query === "(max-width: 760px)", media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() }));
    try {
      const current = workspace();
      const plan = current.planVersions.find(item => item.id === current.activePlanVersionId)!;
      const task = current.dailyUnits.find(item => item.id === plan.days[0]!.primaryUnitId)!;
      render(<AdaptiveTodaySession workspace={current} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
      expect(screen.getByRole("link", { name: "View skill in Stack" })).toHaveAttribute("href", `/stack?skill=${encodeURIComponent(task.skillId)}&returnTo=%2Ftoday`);
      const disclosure = screen.getByText("Learning resources").closest("details")!;
      expect(disclosure).not.toHaveAttribute("open");
      fireEvent.click(screen.getByText("Learning resources"));
      expect(disclosure).toHaveAttribute("open");
      expect(screen.getByRole("link", { name: flagshipBlueprint.resources[0]!.title })).toBeVisible();
    } finally { cleanup(); window.matchMedia = previous; }
  });
  it("uses the short template title and retains the full objective as body copy", () => {
    const current = workspace();
    const plan = current.planVersions.find(({ id }) => id === current.activePlanVersionId)!;
    const primary = current.dailyUnits.find(({ id }) => id === plan.days[0]!.primaryUnitId)!;
    const template = flagshipUnitRegistry.tracks.flatMap(({ templates }) => templates).find(({ id }) => id === primary.templateId)!;
    render(<AdaptiveTodaySession workspace={current} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1, name: template.title })).toBeInTheDocument();
    expect(screen.getByText(primary.objective).tagName).toBe("P");
  });

  it("discloses adjustment actions without recording an event", async () => {
    const record = vi.fn();
    const user = userEvent.setup();
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);
    const disclosure = screen.getByText("Adjust this task").closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    await user.click(screen.getByText("Adjust this task"));
    expect(disclosure).toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Delay" })).toBeVisible();
    expect(record).not.toHaveBeenCalled();
  });

  it("closes adjustment options by button or Escape and returns focus without editing the task", async () => {
    const record = vi.fn();
    const user = userEvent.setup();
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);
    const toggle = screen.getByText("Adjust this task").closest("summary")!;
    const disclosure = toggle.closest("details")!;
    const step = screen.getAllByRole("checkbox")[0]!;
    await user.click(step);
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Close adjustment options" }));
    expect(disclosure.open).toBe(false);
    expect(toggle).toHaveFocus();
    await user.click(toggle);
    screen.getByRole("button", { name: "Skip" }).focus();
    await user.keyboard("{Escape}");
    expect(disclosure.open).toBe(false);
    expect(toggle).toHaveFocus();
    expect(step).toBeChecked();
    expect(record).not.toHaveBeenCalled();
  });

  it("shows the current plan dates before expanding the week and counts checked steps locally", async () => {
    const user = userEvent.setup();
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    const week = screen.getByText("View this week’s schedule").closest("summary")!;
    expect(week).toHaveTextContent(/Aug 14\s*–\s*20/);
    expect(week.closest("details")).not.toHaveAttribute("open");
    const steps = screen.getAllByRole("checkbox");
    const work = within(screen.getByRole("region", { name: "Learning steps" }));
    expect(work.getByText(`0 of ${steps.length}`)).toBeVisible();
    await user.click(steps[0]!);
    expect(work.getByText(`1 of ${steps.length}`)).toBeVisible();
    await user.click(steps[0]!);
    expect(work.getByText(`0 of ${steps.length}`)).toBeVisible();
  });

  it("shows overdue original scheduling while recording the current planning date", async () => {
    const record = vi.fn().mockResolvedValue(true);
    const user = userEvent.setup();
    render(<AdaptiveTodaySession workspace={workspace()} now={() => new Date("2026-08-15T10:00:00.000Z")} record={record} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.getByText("Overdue task · Originally scheduled for 2026-08-14")).toBeInTheDocument();
    await user.click(screen.getByText("Adjust this task"));
    await openAdjustments(user);
    await user.click(screen.getByRole("button", { name: "Delay" }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: "delayed", planningDate: "2026-08-15" }));
  });

  it("requires an explicit completion and resets local checks when reopened", async () => {
    const record = vi.fn();
    const user = userEvent.setup();
    const props = { workspace: workspace(), now: fixedNow, record, accept: vi.fn(), discard: vi.fn() };
    const view = render(<AdaptiveTodaySession {...props} />);
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    expect(screen.getByRole("button", { name: "Complete task" })).toBeEnabled();
    expect(record).not.toHaveBeenCalled();
    expect(screen.getByText("Checked steps are kept on this page only. Select Complete task to save your progress.")).toBeInTheDocument();
    view.unmount();
    render(<AdaptiveTodaySession {...props} />);
    expect(screen.getByRole("button", { name: "Complete task" })).toBeDisabled();
    expect(screen.getAllByRole("checkbox").every((box) => !(box as HTMLInputElement).checked)).toBe(true);
  });

  it("renders one complete primary brief, exact source attributes, and at most one optional stretch", () => {
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.getByText(/Today · 2026-08-14 · Main task/)).toBeInTheDocument();
    expect(screen.getByText("Your deliverable")).toBeInTheDocument(); expect(screen.getByText("Completion criteria")).toBeInTheDocument();
    expect(screen.getByText("Proof requirements")).toBeInTheDocument(); expect(screen.getByText("Assessment rubric")).toBeInTheDocument();
    const source = screen.getByRole("link", { name: flagshipBlueprint.resources[0]!.title });
    expect(source).toHaveAttribute("target", "_blank"); expect(source).toHaveAttribute("rel", "noreferrer"); expect(source).toHaveAttribute("lang", "en");
    expect(within(screen.getByRole("article")).queryAllByText(/Optional stretch task/).length).toBeLessThanOrEqual(1);
    expect(screen.queryByText(/verified|demo/i)).not.toBeInTheDocument();
  });

  it("keeps step checks ephemeral, requires them for Complete, and emits contextual event kinds", async () => {
    const user = userEvent.setup(); const record = vi.fn().mockResolvedValue(true);
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);
    const complete = screen.getByRole("button", { name: "Complete task" }); expect(complete).toBeDisabled();
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    await user.click(complete); expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "completed" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Task complete. This skill is now Practicing. Add proof of your work to show what you can do.",
    );
    const receipt = new URL(screen.getByRole("link", { name: "Add proof" }).getAttribute("href")!, "http://localhost");
    expect(receipt.pathname).toBe("/proof");
    expect(receipt.searchParams.get("compose")).toBe("1");
    expect(receipt.searchParams.get("unit")).toBe(record.mock.calls.at(-1)![0].unitId);
    expect(receipt.searchParams.get("returnTo")).toBe("/today");
    await openAdjustments(user);
    for (const [label, kind] of [["Delay", "delayed"], ["Skip", "skipped"], ["Too difficult", "too_hard"], ["Already know this", "already_known"]] as const) { await user.click(screen.getByRole("button", { name: label })); expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ kind })); }
    expect(screen.getByRole("status")).toHaveTextContent("Your current plan is unchanged");
  });

  it("shows no status promotion language after a failed completion mutation", async () => {
    const user = userEvent.setup();
    render(<AdaptiveTodaySession
      workspace={workspace()} now={fixedNow} record={vi.fn().mockResolvedValue(false)}
      accept={vi.fn()} discard={vi.fn()}
    />);
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Complete task" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Arc could not update your plan");
    expect(screen.queryByText(/This skill is now Practicing|Add proof/iu)).not.toBeInTheDocument();
  });

  it("advances to a fresh checklist and only offers stretch after the last main checklist", async () => {
    const user = userEvent.setup();
    const current = workspace(105);
    const firstDay = current.planVersions[0].days[0]!;
    expect(firstDay.additionalPrimaryUnitIds).toHaveLength(1);
    expect(firstDay.stretchUnitId).not.toBeNull();
    const record = vi.fn().mockResolvedValue(true);
    const props = { now: fixedNow, record, accept: vi.fn(), discard: vi.fn() };
    const { rerender } = render(<AdaptiveTodaySession workspace={current} {...props} />);
    expect(screen.getByText(/Main task 1 of 2/)).toBeInTheDocument();
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    expect(within(screen.getByRole("article")).queryByText(/Optional stretch task/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Complete task" }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ unitId: firstDay.primaryUnitId, kind: "completed" }));
    const updated = applyPlanningEvent({
      workspace: current, blueprint: flagshipBlueprint, registry: flagshipUnitRegistry,
      event: { ...record.mock.calls[0]![0], eventId: "event-first", mutationId: "mutation-first",
        sequence: 1, targetPlanVersionId: current.activePlanVersionId, occurredAt: fixedNow().toISOString() },
    });
    rerender(<AdaptiveTodaySession workspace={updated.workspace} {...props} />);
    expect(screen.getByText(/Main task 2 of 2/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add proof" }).getAttribute("href")).toContain(`unit=${firstDay.primaryUnitId}`);
    expect(screen.getByRole("button", { name: "Complete task" })).toBeDisabled();
    for (const box of screen.getAllByRole("checkbox")) {
      expect(box).not.toBeChecked();
      await user.click(box);
    }
    expect(within(screen.getByRole("article")).getByText(/Optional stretch task/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Complete task" }));
    const done = applyPlanningEvent({
      workspace: updated.workspace, blueprint: flagshipBlueprint, registry: flagshipUnitRegistry,
      event: { ...record.mock.calls[1]![0], eventId: "event-second", mutationId: "mutation-second",
        sequence: 2, targetPlanVersionId: updated.workspace.activePlanVersionId, occurredAt: fixedNow().toISOString() },
    });
    rerender(<AdaptiveTodaySession workspace={done.workspace} {...props} />);
    expect(screen.getByRole("heading", { name: "You’re done for today." })).toBeInTheDocument();
    expect(screen.getByText(/Your next task is scheduled for 2026-08-15/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete task" })).not.toBeInTheDocument();
  });

  it("uses the current availability-zone date for overdue work and event rollover", async () => {
    const user = userEvent.setup();
    const record = vi.fn().mockResolvedValue(true);
    render(<AdaptiveTodaySession
      workspace={workspace()}
      now={() => new Date("2026-08-15T10:00:00.000Z")}
      record={record}
      accept={vi.fn()}
      discard={vi.fn()}
    />);

    expect(screen.getByText(/Today · 2026-08-15 · Main task/)).toBeInTheDocument();
    await openAdjustments(user);
    await user.click(screen.getByRole("button", { name: "Delay" }));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ planningDate: "2026-08-15" }));
  });

  it("uses the current availability-zone date on a Rest day", () => {
    const current = workspace();
    const availability = {
      ...current.availability,
      id: "availability-today-rest",
      weekdays: { ...current.availability.weekdays, friday: 0, saturday: 0 },
      weeklyMinutes: 900,
      inputFingerprint: "availability-today-rest-fingerprint",
    };
    const path = buildLearningPaths({
      blueprint: flagshipBlueprint,
      registry: flagshipUnitRegistry,
      audit: current.audit,
      availability,
      target: current.target,
      planningDate: "2026-08-14",
    }).fullScope;
    const built = buildPlanVersion({
      path,
      registry: flagshipUnitRegistry,
      availability,
      planningDate: "2026-08-14",
      generation: "initial",
      baseVersionId: null,
      replanReason: null,
      completedUnitIds: new Set(),
    });
    const restDay = built.plan.days.find(({ date }) => date === "2026-08-15")!;
    const restWorkspace = planningWorkspaceSchema.parse({
      ...current,
      availability,
      availabilityVersions: [availability],
      pathVersions: [path],
      planVersions: [built.plan],
      dailyUnits: built.dailyUnits,
      activePathVersionId: path.id,
      activePlanVersionId: built.plan.id,
    });

    render(<AdaptiveTodaySession
      workspace={restWorkspace}
      now={() => new Date(`${restDay.date}T10:00:00.000Z`)}
      record={vi.fn()}
      accept={vi.fn()}
      discard={vi.fn()}
    />);

    expect(screen.getByText(`Today · ${restDay.date}`)).toBeInTheDocument();
    expect(screen.queryByText("Today · 2026-08-14")).not.toBeInTheDocument();
  });

  it("contains a rejected action and restores the controls for retry", async () => {
    const user = userEvent.setup();
    const record = vi.fn()
      .mockRejectedValueOnce(new Error("private transport detail"))
      .mockResolvedValueOnce(true);
    render(<AdaptiveTodaySession workspace={workspace()} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);
    await openAdjustments(user);
    const delay = screen.getByRole("button", { name: "Delay" });

    await user.click(delay);

    expect(await screen.findByRole("alert")).toHaveTextContent("Arc could not update your plan");
    expect(screen.getByRole("alert")).not.toHaveTextContent("private transport detail");
    expect(delay).toBeEnabled();

    await user.click(delay);
    expect(record).toHaveBeenCalledTimes(2);
  });

  it("fails closed before rendering Today when the active path lineage diverges", () => {
    const current = workspace();
    const activePath = current.pathVersions.find(({ id }) => id === current.activePathVersionId)!;
    const activePlan = current.planVersions.find(({ id }) => id === current.activePlanVersionId)!;
    const alternatePath = { ...activePath, id: "path-ui-alternate", inputFingerprint: "path-ui-alternate-fingerprint" };
    const mismatched = planningWorkspaceSchema.parse({
      ...current,
      pathVersions: [activePath, alternatePath],
      planVersions: [{ ...activePlan, pathVersionId: alternatePath.id }],
    });
    const view = render(<AdaptiveTodaySession workspace={mismatched} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);

    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This plan is temporarily unavailable");
    expect(screen.getByRole("alert")).toHaveTextContent("Your plan and learning history are preserved");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();

    view.rerender(<AdaptiveTodaySession workspace={current} now={fixedNow} registry={{ ...flagshipUnitRegistry, blueprintVersion: "2026.99" }} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This version cannot be converted automatically yet");
  });

  it("keeps active Today visible but locks learning actions while a candidate diff is pending", async () => {
    const user = userEvent.setup();
    const record = vi.fn();
    const current = workspace();
    const path = current.pathVersions.find(({ id }) => id === current.activePathVersionId)!;
    const active = current.planVersions.find(({ id }) => id === current.activePlanVersionId)!;
    const candidate = buildPlanVersion({ path, registry: flagshipUnitRegistry, availability: current.availability, planningDate: "2026-08-15", generation: "proposed", baseVersionId: active.id, replanReason: "delayed", completedUnitIds: new Set() });
    const pending = planningWorkspaceSchema.parse({
      ...current,
      revision: 1,
      planVersions: [active, candidate.plan],
      dailyUnits: [...current.dailyUnits, ...candidate.dailyUnits],
      pendingPlanVersionId: candidate.plan.id,
    });
    const activePrimaryId = active.days.find(({ primaryUnitId }) => primaryUnitId !== null)!.primaryUnitId!;
    const activeObjective = current.dailyUnits.find(({ id, planVersionId }) => id === activePrimaryId && planVersionId === active.id)!.objective;

    render(<AdaptiveTodaySession workspace={pending} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);

    expect(screen.getByText(activeObjective)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What will change" })).toBeInTheDocument();
    expect(screen.getByText(/only after you select Accept new schedule/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Your proposed changes are ready to review");
    await openAdjustments(user);
    for (const name of ["Complete task", "Delay", "Skip", "Too difficult", "Already know this"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Accept new schedule" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Keep current schedule" })).toBeEnabled();

    await openAdjustments(user);
    await user.click(screen.getByRole("button", { name: "Delay" }));
    expect(record).not.toHaveBeenCalled();
  });

  it("prefers an authoritative candidate workspace over a stale failed record result", async () => {
    const current = workspace();
    const proposal = applyPlanningEvent({
      workspace: current,
      blueprint: flagshipBlueprint,
      registry: flagshipUnitRegistry,
      event: {
        eventId: "event-today-delay-race",
        mutationId: "mutation-today-delay-race",
        sequence: 1,
        targetPlanVersionId: current.activePlanVersionId,
        occurredAt: "2026-08-14T10:00:00.000Z",
        kind: "delayed",
        unitId: current.dailyUnits.find(({ planVersionId }) => planVersionId === current.activePlanVersionId)!.id,
        planningDate: "2026-08-14",
      },
    });
    if (proposal.kind !== "proposed") throw new Error("Expected a delayed candidate plan");

    function CandidateRaceHarness() {
      const [value, setValue] = useState(current);
      const record = async () => {
        setValue(proposal.workspace);
        return false;
      };
      return <AdaptiveTodaySession workspace={value} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />;
    }

    const user = userEvent.setup();
    render(<CandidateRaceHarness />);
    await openAdjustments(user);
    await user.click(screen.getByRole("button", { name: "Delay" }));

    expect(await screen.findByRole("heading", { name: "What will change" })).toBeInTheDocument();
    expect(screen.getByText("Adjust this task").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("status")).toHaveTextContent("Your proposed changes are ready to review");
    expect(screen.queryByText(/connection is restored/)).not.toBeInTheDocument();
  });

  it("keeps the accepted-plan announcement visible when the candidate makes Today a Rest day", async () => {
    const current = workspace();
    const changedAvailability = {
      ...current.availability,
      id: "availability-today-accepted-rest",
      weekdays: { ...current.availability.weekdays, friday: 0 },
      weeklyMinutes: 1080,
      inputFingerprint: "availability-today-accepted-rest-fingerprint",
    };
    const proposal = applyPlanningEvent({
      workspace: current,
      blueprint: flagshipBlueprint,
      registry: flagshipUnitRegistry,
      event: {
        eventId: "event-today-rest-proposal",
        mutationId: "mutation-today-rest-proposal",
        sequence: 1,
        targetPlanVersionId: current.activePlanVersionId,
        occurredAt: "2026-08-14T10:00:00.000Z",
        kind: "availability_changed",
        availability: changedAvailability,
        planningDate: "2026-08-14",
      },
    });
    if (proposal.kind !== "proposed") throw new Error("Expected a proposed rest-day plan");

    function TodayDecisionHarness() {
      const [value, setValue] = useState(proposal.workspace);
      const accept = async (candidatePlanVersionId: string) => {
        const accepted = applyPlanningEvent({
          workspace: value,
          blueprint: flagshipBlueprint,
          registry: flagshipUnitRegistry,
          event: {
            eventId: "event-today-rest-accept",
            mutationId: "mutation-today-rest-accept",
            sequence: value.lastSequence + 1,
            targetPlanVersionId: value.activePlanVersionId,
            occurredAt: "2026-08-14T10:01:00.000Z",
            kind: "replan_accepted",
            candidatePlanVersionId,
          },
        });
        setValue(accepted.workspace);
        return true;
      };
      return <AdaptiveTodaySession workspace={value} now={fixedNow} record={vi.fn()} accept={accept} discard={vi.fn()} />;
    }

    const user = userEvent.setup();
    render(<TodayDecisionHarness />);
    await user.click(screen.getByRole("button", { name: "Accept new schedule" }));

    expect(await screen.findByRole("heading", { name: "Take a rest day." })).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent("New schedule accepted");
  });

  it("separates a repeated provider suffix from the title without changing the source link", () => {
    const current = workspace();
    const blueprint = structuredClone(flagshipBlueprint);
    const unit = current.dailyUnits.find(item => item.id === current.planVersions[0]!.days[0]!.primaryUnitId)!;
    unit.alternativeResourceIds = [];
    const resource = blueprint.resources.find(item => item.id === unit.primaryResourceId)!;
    Object.assign(resource, { title: "地图 | 空间分析入门 | 开放学院", provider: "开放学院", language: "zh-CN" });
    render(<AdaptiveTodaySession workspace={current} blueprint={blueprint} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);

    const link = screen.getByRole("link", { name: resource.title });
    expect(within(link).getByText("地图 | 空间分析入门")).toBeVisible();
    expect(link).toHaveAccessibleDescription(/开放学院.*Primary.*new tab/);
    expect(link).toHaveAttribute("href", resource.url);
    expect(link).toHaveAttribute("hreflang", "zh-CN");
    expect(screen.getByText("Learning resources").closest("summary")).toHaveTextContent("1 link");
    expect(screen.queryByText(/more resources?/i)).not.toBeInTheDocument();
  });

  it("keeps the task's source order and reveals every extra alternative without recording progress", async () => {
    const user = userEvent.setup();
    const record = vi.fn();
    const current = workspace();
    const blueprint = structuredClone(flagshipBlueprint);
    const unit = current.dailyUnits.find(item => item.id === current.planVersions[0]!.days[0]!.primaryUnitId)!;
    const primary = blueprint.resources.find(item => item.id === unit.primaryResourceId)!;
    const alternatives = Array.from({ length: 8 }, (_, i) => ({
      ...primary, id: `extra-${i}`, title: `Design studio ${i} | Field notes`, provider: "Open Studio",
      url: `https://example.org/studio/${i}`, format: "practice" as const, purpose: "alternative" as const,
    }));
    blueprint.resources.push(...alternatives);
    unit.alternativeResourceIds = alternatives.map(item => item.id).reverse();
    render(<AdaptiveTodaySession workspace={current} blueprint={blueprint} now={fixedNow} record={record} accept={vi.fn()} discard={vi.fn()} />);

    const resources = within(screen.getByRole("region", { name: "Learning resources" }));
    expect(screen.getByText("Learning resources").closest("summary")).toHaveTextContent("9 links");
    const more = resources.getByText("6 more resources");
    expect(resources.getByText(alternatives[7]!.title)).toBeVisible();
    expect(resources.getByText(alternatives[6]!.title)).toBeVisible();
    expect(resources.getByText(alternatives[5]!.title)).not.toBeVisible();
    await user.click(more);
    const links = resources.getAllByRole("link");
    expect(links.map(link => link.getAttribute("href"))).toEqual([primary.url, ...alternatives.map(item => item.url).reverse()]);
    expect(links.at(-1)).toBeVisible();
    expect(links.at(-1)).toHaveAccessibleDescription(/Open Studio.*new tab/);
    await user.click(more);
    expect(links.at(-1)).not.toBeVisible();
    expect(record).not.toHaveBeenCalled();
  });

  it("keeps alternatives and skill navigation usable when a source disappears between path versions", () => {
    const current = workspace();
    const unit = current.dailyUnits.find(item => item.id === current.planVersions[0]!.days[0]!.primaryUnitId)!;
    const other = flagshipBlueprint.resources.find(item => item.id !== unit.primaryResourceId)!;
    unit.alternativeResourceIds = [other.id, "unavailable-source"];
    const props = { workspace: current, now: fixedNow, record: vi.fn(), accept: vi.fn(), discard: vi.fn() };
    const { rerender } = render(<AdaptiveTodaySession {...props} blueprint={{ ...flagshipBlueprint, resources: [other] }} />);
    expect(screen.getByText(/primary resource .*temporarily unavailable/i)).toBeVisible();
    expect(screen.getByRole("link", { name: other.title })).toHaveAttribute("href", other.url);
    expect(screen.getByText("Learning resources").closest("summary")).toHaveTextContent("1 link");

    const unrelated = flagshipBlueprint.resources.filter(item => item.id !== unit.primaryResourceId && item.id !== other.id);
    rerender(<AdaptiveTodaySession {...props} blueprint={{ ...flagshipBlueprint, resources: unrelated }} />);
    expect(screen.getByText("No learning resources are available for this task.")).toBeVisible();
    expect(screen.queryByRole("link", { name: other.title })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View skill in Stack" })).toHaveAttribute("href", `/stack?skill=${encodeURIComponent(unit.skillId)}&returnTo=%2Ftoday`);
  });

  it("uses exact safe-link attributes for primary and alternative sources", () => {
    const current = workspace();
    const active = current.planVersions.find(({ id }) => id === current.activePlanVersionId)!;
    const primaryId = active.days.find(({ primaryUnitId }) => primaryUnitId !== null)!.primaryUnitId!;
    const primary = current.dailyUnits.find(({ id, planVersionId }) => id === primaryId && planVersionId === active.id)!;
    const alternative = flagshipBlueprint.resources.find(({ id }) => id !== primary.primaryResourceId)!;
    const withAlternative = planningWorkspaceSchema.parse({
      ...current,
      dailyUnits: current.dailyUnits.map((unit) => unit.id === primary.id && unit.planVersionId === primary.planVersionId
        ? { ...unit, alternativeResourceIds: [alternative.id] }
        : unit),
    });

    render(<AdaptiveTodaySession workspace={withAlternative} now={fixedNow} record={vi.fn()} accept={vi.fn()} discard={vi.fn()} />);

    expect(screen.getByText("Learning resources").closest("summary")).toHaveTextContent("2 links");
    for (const resource of [flagshipBlueprint.resources.find(({ id }) => id === primary.primaryResourceId)!, alternative]) {
      const link = screen.getByRole("link", { name: resource.title });
      expect(link).toHaveAttribute("href", resource.url);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noreferrer");
      expect(link).toHaveAttribute("lang", resource.language);
    }
  });
});
