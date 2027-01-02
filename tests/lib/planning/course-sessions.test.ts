// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PLANNING_SCHEMA_VERSION, planningWorkspaceSchema, type PlanningEventInput, type PlanningWorkspace } from "../../../app/contracts/planning";
import { applyPlanningEvent, replayPlanningEvents } from "../../../app/lib/planning/event-reducer";
import { buildLearningPaths, type PathBuildInput } from "../../../app/lib/planning/path-builder";
import { buildPlanVersion, estimateUnitSchedule } from "../../../app/lib/planning/scheduler";
import { getCurrentLearningUnit } from "../../../app/lib/planning/current-learning-unit";
import { validateResearchCandidate } from "../../../app/server/research/package-validator";
import { validAnnotations, validResearchCandidate } from "../../fixtures/research/valid-candidate";

function fixture(total = 2400, minutes = 45): PathBuildInput {
  const research = validateResearchCandidate(validResearchCandidate, validAnnotations, {
    packageId: "package-test", blueprintVersion: "2026.12.1", registryVersion: "2026.12.1", templateVersion: "2026.12.1",
    promptVersion: "research-staged-v9", inputSchemaVersion: "input-v1", outputSchemaVersion: "output-v1",
    qualityVersion: "quality-v1", modelConfigVersion: "model-v1", observedAt: "2026-12-01", expiresAt: "2027-01-01",
  });
  if (!research.ready) throw Error("Invalid fixture");
  const { blueprint, registry } = research.package;
  Object.assign(blueprint.resources[0]!, { format: "course", estimatedMinutes: total });
  Object.assign(blueprint.resources[1]!, { format: "course", estimatedMinutes: 3000 });
  const schemaVersion = PLANNING_SCHEMA_VERSION;
  return { blueprint, registry, planningDate: "2026-12-28",
    audit: { id: "audit", schemaVersion, blueprintId: blueprint.id, blueprintVersion: blueprint.version,
      answers: blueprint.skills.map(s => ({ skillId: s.id, level: "unseen", evidenceRefs: [] })),
      evidence: [], createdBy: "learner", inputFingerprint: "audit" },
    availability: { id: "avail", schemaVersion, timeZone: "UTC", inputFingerprint: "avail", weeklyMinutes: 5 * minutes,
      weekdays: { monday: minutes, tuesday: minutes, wednesday: minutes, thursday: minutes, friday: minutes, saturday: 0, sunday: 0 },
      exceptions: [{ date: "2026-12-29", minutes: 0, reason: "Rest" }, { date: "2026-12-30", minutes: 30, reason: "Short" }] },
    target: { id: "target", schemaVersion, targetWeeks: 4, inputFingerprint: "target" },
  };
}

function start(input: PathBuildInput) {
  const { audit, availability, target, registry, planningDate } = input;
  const path = buildLearningPaths(input).fullScope;
  const { plan, dailyUnits } = buildPlanVersion({ path, availability, registry, planningDate, generation: "initial",
    baseVersionId: null, replanReason: null, completedUnitIds: new Set() });
  return planningWorkspaceSchema.parse({ id: "workspace", goalId: "goal", revision: 0, lastSequence: 0, audit,
    availability, availabilityVersions: [availability], target, pathVersions: [path], planVersions: [plan], dailyUnits,
    events: [], activePlanVersionId: plan.id, activePathVersionId: path.id, pendingPlanVersionId: null });
}

function apply(input: PathBuildInput, workspace: PlanningWorkspace, data: PlanningEventInput | { kind: "replan_accepted"; candidatePlanVersionId: string }) {
  const sequence = workspace.lastSequence + 1;
  return applyPlanningEvent({ workspace, blueprint: input.blueprint, registry: input.registry,
    event: { ...data, sequence, mutationId: "mutation-" + sequence, eventId: "event-" + sequence,
      occurredAt: "2026-12-30T12:00:00Z", targetPlanVersionId: workspace.activePlanVersionId } }).workspace;
}

describe("course sessions", () => {
  it("fits a long course into 52 weeks by using the whole day, including exceptions", () => {
    const input = fixture(18_000, 150);
    input.target.targetWeeks = 52;
    const result = buildLearningPaths(input);
    expect(result.targetDate).not.toBeNull();
    const forecast = estimateUnitSchedule({ units: result.fullScope.units, availability: input.availability, planningDate: input.planningDate });
    const live = start(input);
    const required = live.dailyUnits.filter(u => u.required);
    expect(required.filter(u => u.scheduledDate === input.planningDate).map(u => u.estimatedMinutes)).toEqual([60, 60, 30]);
    expect(required.filter(u => u.scheduledDate === "2026-12-30").map(u => u.estimatedMinutes)).toEqual([30]);
    expect(required.map(u => ({ unitId: u.id, date: u.scheduledDate }))).toEqual(forecast.slice(0, required.length));
    expect(result.fullScope.estimatedCompletionDate).toBe(forecast.at(-1)?.date);
    expect(result.fullScope.units.reduce((sum, u) => sum + u.estimatedMinutes, 0)).toBe(18_360);
  });

  it("explains the real bottleneck when even 52 weeks cannot fit the protected work", () => {
    const input = fixture(18_000, 60);
    input.target.targetWeeks = 52;
    const result = buildLearningPaths(input);
    expect(result.targetDate).toBeNull();
    expect(result.infeasibleReason).toContain("52 weeks");
    expect(result.infeasibleReason).toMatch(/core skills/i);
    expect(result.coreWeeks).toBe(62);
    expect(result.infeasibleReason).toContain("53 min more per week");
    expect(result.infeasibleReason).toContain("2028-02-28");
    expect(result.infeasibleReason).not.toContain("authored units");
  });

  it("uses extra time on an exceptional day without creating tasks that cannot be deferred", () => {
    const input = fixture(721, 30);
    input.availability.exceptions = [{ date: input.planningDate, minutes: 150, reason: "Long day" }];
    const initial = start(input);
    const tasks = initial.dailyUnits.filter(unit => unit.scheduledDate === input.planningDate && unit.required);
    expect(tasks.reduce((sum, unit) => sum + unit.estimatedMinutes, 0)).toBe(150);
    const proposal = apply(input, initial, { kind: "delayed", planningDate: input.planningDate, unitId: tasks[0]!.id });
    const accepted = apply(input, proposal, { kind: "replan_accepted", candidatePlanVersionId: proposal.pendingPlanVersionId! });
    expect(getCurrentLearningUnit(accepted, input.planningDate)).toBeNull();
    expect(getCurrentLearningUnit(accepted, "2026-12-29")?.estimatedMinutes).toBe(30);
  });

  it("deducts actual time when a session takes longer than planned", () => {
    const input = fixture(721, 150);
    const initial = start(input);
    const updated = apply(input, initial, { kind: "completed", planningDate: input.planningDate,
      unitId: initial.dailyUnits[0]!.id, actualMinutes: 125 });
    expect(getCurrentLearningUnit(updated, input.planningDate)).toBeNull();
    expect(updated.planVersions.at(-1)?.days[0].budgetMinutes).toBe(25);
  });

  it("gives a feasible duration and avoids recommending more than the weekly limit", () => {
    const input = fixture(18_000, 150);
    const result = buildLearningPaths(input);
    expect(result.coreWeeks).toBe(25);
    expect(result.infeasibleReason).toMatch(/weekly limit/);
    input.target.targetWeeks = result.coreWeeks!;
    expect(buildLearningPaths(input).targetDate).not.toBeNull();
  });

  it("advances through same-day work in order, survives replay and respects a mid-day replan", () => {
    const input = fixture(721, 150);
    const initial = start(input);
    const [first, second, third] = initial.dailyUnits.filter(u => u.required);
    const planningDate = input.planningDate;
    const complete = (ws: PlanningWorkspace, unitId: string) => apply(input, ws, { kind: "completed", planningDate, unitId, actualMinutes: null });
    expect(() => complete(initial, second!.id)).toThrow();
    const after = complete(initial, first!.id);
    expect(getCurrentLearningUnit(after, planningDate)?.id).toBe(second!.id);
    expect(() => complete(after, first!.id)).toThrow();
    const more = complete(after, second!.id);
    expect(getCurrentLearningUnit(more, planningDate)?.id).toBe(third!.id);
    const done = complete(more, third!.id);
    expect(getCurrentLearningUnit(done, planningDate)).toBeNull();
    expect(getCurrentLearningUnit(done, "2026-12-30")?.estimatedMinutes).toBe(30);
    expect(replayPlanningEvents({ initial, events: done.events, blueprint: input.blueprint, registry: input.registry })).toEqual(done);
    const proposal = apply(input, after, { kind: "availability_changed", planningDate,
      availability: { ...fixture(721, 90).availability, id: "short", inputFingerprint: "short" } });
    const accepted = apply(input, proposal, { kind: "replan_accepted", candidatePlanVersionId: proposal.pendingPlanVersionId! });
    expect(getCurrentLearningUnit(accepted, planningDate)?.estimatedMinutes).toBe(30);
  });

  it.each([15, 30, 45, 60, 120])("covers a 40-hour primary course once with %i daily minutes and preserves exercises", minutes => {
    const input = fixture(2400, minutes);
    const { fullScope, targetDate } = buildLearningPaths(input);
    const { units } = fullScope;
    const sessions = units.filter(u => u.studySlice?.kind === "course");
    expect(sessions.length).toBeGreaterThanOrEqual(40);
    let offset = 0;
    for (const session of sessions) {
      expect(session.studySlice).toMatchObject({ startMinute: offset, totalMinutes: 2400 });
      offset += session.estimatedMinutes;
    }
    expect(offset).toBe(2400);
    expect(units.every(u => u.estimatedMinutes <= 60)).toBe(true);
    expect(units.reduce((sum, unit) => sum + unit.estimatedMinutes, 0)).toBe(2400 + 360);
    expect(new Set(units.map(u => u.id)).size).toBe(units.length);
    expect(targetDate).toBeNull();
    expect(buildLearningPaths(input).fullScope).toEqual(fullScope);
    const placements = estimateUnitSchedule({ ...{ units, availability: input.availability, planningDate: input.planningDate } });
    expect(placements).toHaveLength(units.length);
    const perDay = new Map<string, number>();
    placements.forEach(({ date }, index) => {
      perDay.set(date, (perDay.get(date) ?? 0) + units[index]!.estimatedMinutes);
    });
    expect(perDay.get("2026-12-28")).toBe(minutes);
    expect(perDay.get("2026-12-30")).toBe(30);
    expect(perDay.has("2026-12-29")).toBe(false);
    expect([...perDay].every(([date, total]) => total <= (date === "2026-12-30" ? 30 : minutes))).toBe(true);
    expect(placements.at(-1)?.date).toBe(fullScope.estimatedCompletionDate);
    const initial = start(input);
    const primaries = initial.dailyUnits.filter(u => u.required);
    expect([...new Set(primaries.map(u => u.scheduledDate))]).toEqual(["2026-12-28", "2026-12-30", "2026-12-31", "2027-01-01"]);
    expect(primaries.filter(u => u.scheduledDate === "2026-12-28")).toHaveLength(Math.ceil(minutes / 60));
    expect(primaries[0]?.estimatedMinutes).toBe(Math.min(minutes, 60));
    expect(primaries.find(u => u.scheduledDate === "2026-12-30")?.estimatedMinutes).toBeLessThanOrEqual(30);
    expect(primaries[0]?.steps).not.toEqual(primaries[1]?.steps);
    for (const unit of primaries) expect(unit.steps.reduce((sum, s) => sum + s.minutes, 0)).toBe(unit.estimatedMinutes);
  });

  it("keeps the original duration, completed sessions and a short final session across replay and re-planning", () => {
    const input = fixture(721, 60);
    const initial = start(input);
    const first = initial.dailyUnits[0]!;
    const after = apply(input, initial, { kind: "completed", unitId: first.id, actualMinutes: null, planningDate: "2026-12-28" });
    expect(getCurrentLearningUnit(after, "2026-12-28")).toBeNull();
    expect(getCurrentLearningUnit(after, "2026-12-29")).toBeNull();
    const second = getCurrentLearningUnit(after, "2026-12-30")!;
    expect(second.estimatedMinutes).toBe(30);
    const next = apply(input, after, { kind: "completed", unitId: second.id, actualMinutes: null, planningDate: "2026-12-30" });
    const shorter = fixture(721, 30).availability;
    const proposal = apply(input, next, { kind: "availability_changed", planningDate: "2026-12-31",
      availability: { ...shorter, exceptions: [], id: "short", inputFingerprint: "short" } });
    const changed = apply(input, proposal, { kind: "replan_accepted", candidatePlanVersionId: proposal.pendingPlanVersionId! });
    const units = changed.pathVersions.find(p => p.id === changed.activePathVersionId)!.units;
    expect(units.slice(0, 2).map(u => u.id)).toEqual([first.id, second.id]);
    expect(units.slice(2).every(u => u.estimatedMinutes <= 30)).toBe(true);
    expect(units.filter(u => u.studySlice?.kind === "course").reduce((sum, u) => sum + u.estimatedMinutes, 0)).toBe(721);
    expect(units[2]?.studySlice?.startMinute).toBe(90);
    expect(replayPlanningEvents({ initial, events: changed.events, blueprint: input.blueprint, registry: input.registry })).toEqual(changed);
  });

  it("completes every day in a 40-hour course and replays the week boundaries without losing a minute", () => {
    const input = fixture(2400, 60);
    const initial = start(input);
    const path = initial.pathVersions[0]!;
    const dates = estimateUnitSchedule({ units: path.units, availability: input.availability, planningDate: input.planningDate });
    let live = initial;
    let courseMinutes = 0;
    for (const [index, { date, unitId }] of dates.entries()) {
      const today = getCurrentLearningUnit(live, date);
      expect(today?.id).toBe(unitId);
      if (path.units.find(u => u.id === unitId)?.studySlice?.kind === "course") courseMinutes += today!.estimatedMinutes;
      live = apply(input, live, { kind: "completed", unitId, actualMinutes: null, planningDate: date });
      const following = dates[index + 1];
      expect(getCurrentLearningUnit(live, date)?.id).toBe(following?.date === date ? following.unitId : undefined);
    }
    expect(courseMinutes).toBe(2400);
    expect(live.dailyUnits.filter(u => u.required)).toHaveLength(dates.length);
    expect(live.planVersions.length).toBeLessThan(dates.length);
    expect(replayPlanningEvents({ initial, events: live.events, blueprint: input.blueprint, registry: input.registry })).toEqual(live);
  }, 20_000);

  it("resumes a long course after a whole week with no available days", () => {
    const input = fixture(721, 60);
    input.availability.exceptions = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"]
      .map(date => ({ date, minutes: 0, reason: "Away" }));
    let live = start(input);
    for (const first of live.dailyUnits.filter(u => u.required)) {
      live = apply(input, live, { kind: "completed", unitId: first.id, actualMinutes: null, planningDate: first.scheduledDate });
    }
    expect(getCurrentLearningUnit(live, "2027-01-08")).toBeNull();
    expect(getCurrentLearningUnit(live, "2027-01-11")?.estimatedMinutes).toBe(60);
  });

  it("counts a shared primary only once and never schedules an alternative or a reference as a course", () => {
    const input = fixture(721, 60);
    const shared = input.blueprint.resources[0]!;
    const skill = input.blueprint.skills[1]!;
    skill.resourceIds.push(shared.id);
    shared.skillIds.push(skill.id);
    input.registry.tracks[1]!.templates[0]!.primaryResourceId = shared.id;
    const result = buildLearningPaths(input).fullScope;
    expect(result.units.filter(u => u.studySlice?.kind === "course").reduce((sum,u) => sum + u.estimatedMinutes, 0)).toBe(721);
    shared.estimatedMinutes = null;
    expect(buildLearningPaths(input).fullScope.units.some(u => u.studySlice?.kind === "course")).toBe(false);
    shared.estimatedMinutes = 2400;
    shared.format = "reference";
    expect(buildLearningPaths(input).fullScope.units.some(u => u.studySlice?.kind === "course")).toBe(false);
  });

  it("bounds unreasonable durations before attempting to allocate sessions", () => {
    expect(() => buildLearningPaths(fixture(Number.MAX_SAFE_INTEGER, 60))).toThrowError(/horizon/i);
  });
});
