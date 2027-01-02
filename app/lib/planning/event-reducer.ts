import { roleBlueprintSchema, type RoleBlueprint } from "../../contracts/intelligence";
import {
  availabilityVersionSchema,
  learningPathVersionSchema,
  planningEventSchema,
  primaryIdsForDay,
  planningWorkspaceSchema,
  unitRegistrySchema,
  type AvailabilityVersion,
  type DailyUnit,
  type LearningPathVersion,
  type PathUnit,
  type PlanDiff,
  type PlanVersion,
  type PlanningEvent,
  type PlanningWorkspace,
  type UnitRegistry,
} from "../../contracts/planning";
import { getCurrentLearningUnit } from "./current-learning-unit";
import { addCalendarDays, minutesForDate } from "./calendar";
import { canonicalJson, deterministicId, fingerprint } from "./fingerprint";
import { PlanningEventError, diffPlans } from "./plan-diff";
import { buildPlanVersion, estimateCompletionDate, PlanningScheduleError } from "./scheduler";
import { divideStudyTime, remainingPlan, type ScheduleMode } from "./study-sessions";

export { PlanningEventError } from "./plan-diff";

export type PlanningTransition =
  | { kind: "automatic"; event: PlanningEvent; workspace: PlanningWorkspace }
  | { kind: "proposed"; event: PlanningEvent; workspace: PlanningWorkspace; diff: PlanDiff }
  | { kind: "accepted" | "discarded"; event: PlanningEvent; workspace: PlanningWorkspace };

export function applyPlanningEvent(input: {
  workspace: PlanningWorkspace;
  event: PlanningEvent;
  blueprint: RoleBlueprint;
  registry: UnitRegistry;
}): PlanningTransition {
  const parsed = parseApplyInput(input);
  return validateTransition(applyTrustedPlanningEvent(
    parsed.workspace,
    parsed.event,
    parsed.registry,
  ));
}

export function replayPlanningEvents(input: {
  initial: PlanningWorkspace;
  events: readonly PlanningEvent[];
  blueprint: RoleBlueprint;
  registry: UnitRegistry;
}, trustedObserver?: (transition: Readonly<PlanningTransition>) => void): PlanningWorkspace {
  const fields = exactObject(input, ["initial", "events", "blueprint", "registry"]);
  let workspace = planningWorkspaceSchema.parse(cloneData(fields.initial));
  const blueprint = roleBlueprintSchema.parse(cloneData(fields.blueprint));
  const registry = unitRegistrySchema.parse(cloneData(fields.registry));
  if (!Array.isArray(fields.events)) throw new TypeError("Planning events must be an array.");
  const events = planningEventSchema.array().parse(cloneData(fields.events));
  assertWorkspaceLifecycle(workspace);
  const eventLog = [...workspace.events];
  for (const event of events) {
    const transition = applyTrustedPlanningEvent(workspace, event, registry, eventLog);
    workspace = transition.workspace;
    trustedObserver?.(transition);
  }
  void blueprint;
  assertWorkspaceLifecycle(workspace);
  return deepFreeze(planningWorkspaceSchema.parse(workspace));
}

function applyTrustedPlanningEvent(
  workspace: PlanningWorkspace,
  event: PlanningEvent,
  registry: UnitRegistry,
  eventLog?: PlanningEvent[],
): PlanningTransition {
  assertWorkspaceLifecycle(workspace);
  assertEventOrder(workspace, event);
  if (event.kind === "replan_accepted" || event.kind === "replan_discarded") {
    return applyDecision(workspace, event, eventLog);
  }
  if (workspace.pendingPlanVersionId !== null) {
    throw new PlanningEventError("PENDING_REPLAN_REQUIRED");
  }
  assertActiveTarget(workspace, event);
  if (event.kind === "completed") {
    return applyCompletion(workspace, event, registry, eventLog);
  }
  return proposeReplan(workspace, event, registry, eventLog);
}

function parseApplyInput(input: unknown): {
  workspace: PlanningWorkspace;
  event: PlanningEvent;
  blueprint: RoleBlueprint;
  registry: UnitRegistry;
} {
  const fields = exactObject(input, ["workspace", "event", "blueprint", "registry"]);
  return {
    workspace: planningWorkspaceSchema.parse(cloneData(fields.workspace)),
    event: planningEventSchema.parse(cloneData(fields.event)),
    blueprint: roleBlueprintSchema.parse(cloneData(fields.blueprint)),
    registry: unitRegistrySchema.parse(cloneData(fields.registry)),
  };
}

function assertEventOrder(workspace: PlanningWorkspace, event: PlanningEvent): void {
  if (workspace.events.some(({ mutationId }) => mutationId === event.mutationId)) {
    throw new PlanningEventError("DUPLICATE_MUTATION");
  }
  if (event.sequence !== workspace.lastSequence + 1) throw new PlanningEventError("STALE_SEQUENCE");
}

function assertWorkspaceLifecycle(workspace: PlanningWorkspace): void {
  const activePlan = getPlan(workspace, workspace.activePlanVersionId);
  if (activePlan.pathVersionId !== workspace.activePathVersionId) {
    throw new PlanningEventError("BASE_REVISION_MISMATCH");
  }
  if (workspace.pendingPlanVersionId === null) return;
  const pending = getPlan(workspace, workspace.pendingPlanVersionId);
  if (pending.generation !== "proposed"
    || pending.baseVersionId !== workspace.activePlanVersionId
    || !workspace.pathVersions.some(({ id }) => id === pending.pathVersionId)) {
    throw new PlanningEventError("BASE_REVISION_MISMATCH");
  }
}

function assertActiveTarget(
  workspace: PlanningWorkspace,
  event: Exclude<PlanningEvent, { kind: "replan_accepted" | "replan_discarded" }>,
): void {
  if (event.targetPlanVersionId !== workspace.activePlanVersionId) {
    throw new PlanningEventError("BASE_REVISION_MISMATCH");
  }
  if (!("unitId" in event)) return;
  const activePlan = getPlan(workspace, workspace.activePlanVersionId);
  // A duplicate submission can race the next task without changing the week ID.
  if (activePlan.scheduleMode && completedIds(workspace).has(event.unitId)) throw new PlanningEventError("BASE_REVISION_MISMATCH");
  if (getCurrentLearningUnit(workspace, event.planningDate)?.id !== event.unitId) {
    throw new PlanningEventError("UNIT_NOT_ACTIVE");
  }
}

function futureAvailability(availability: AvailabilityVersion, date: string) {
  return { ...availability, exceptions: availability.exceptions.filter(e => e.date >= date) };
}

// The saved availability is immutable. Subtract sessions already studied on
// this date only from the scheduling input for a fresh plan.
function remainingCapacity(workspace: PlanningWorkspace, availability: AvailabilityVersion, date: string,
  justCompleted?: Extract<PlanningEvent, { kind: "completed" }>) {
  const future = futureAvailability(availability, date);
  const events = justCompleted ? [...workspace.events, justCompleted] : workspace.events;
  let used = 0;
  for (const e of events) {
    if (e.kind !== "completed" || e.planningDate !== date) continue;
    used += e.actualMinutes ?? workspace.dailyUnits.find(unit =>
      unit.planVersionId === e.targetPlanVersionId && unit.id === e.unitId)!.estimatedMinutes;
  }
  if (!used) return { date, availability: future };
  const left = minutesForDate(availability, date) - used;
  const exceptions = future.exceptions.filter(e => e.date !== date);
  if (exceptions.length >= 90) {
    const tomorrow = addCalendarDays(date, 1);
    return { date: tomorrow, availability: futureAvailability(future, tomorrow) };
  }
  return { date, availability: { ...future, exceptions: [{ date, minutes: left >= 15 ? left : 0, reason: null }, ...exceptions] } };
}

function applyCompletion(
  workspace: PlanningWorkspace,
  event: Extract<PlanningEvent, { kind: "completed" }>,
  registry: UnitRegistry,
  eventLog?: PlanningEvent[],
): PlanningTransition {
  const activePath = getPath(workspace, workspace.activePathVersionId);
  const completed = completedIdsForPath(workspace, activePath);
  if (activePath.units.some(({ id }) => id === event.unitId)) completed.add(event.unitId);
  const sliced = activePath.units.some(u => u.studySlice);
  const activePlan = getPlan(workspace, workspace.activePlanVersionId);
  const mode = activePlan.scheduleMode ?? "single";
  const nextDay = activePlan.days.find(day => primaryIdsForDay(day).some(id => !completed.has(id)));
  // Advance inside the saved week without duplicating its tasks or unlocking tomorrow.
  // A late completion can change today's remaining budget, so roll forward in that case.
  const finished = activeDailyUnit(workspace, event.unitId);
  const onTime = finished.scheduledDate === event.planningDate;
  const overran = event.actualMinutes !== null && event.actualMinutes > finished.estimatedMinutes;
  const keepWeek = mode === "capacity"
    ? (sliced || activePlan.days.some(d => d.additionalPrimaryUnitIds))
      && ((onTime && !overran) || (nextDay && nextDay.date > event.planningDate))
    : sliced && nextDay && nextDay.date > event.planningDate;
  if (nextDay && keepWeek) {
    return { kind: "automatic", event, workspace: finalizeWorkspace(workspace, event, {}, eventLog) };
  }
  const remaining = mode === "capacity" ? remainingCapacity(workspace, workspace.availability, event.planningDate, event) : null;
  const planningDate = remaining?.date ?? (sliced ? addCalendarDays(event.planningDate, 1) : event.planningDate);
  const { plan, dailyUnits } = buildPlanVersion({
    path: activePath,
    registry,
    availability: remaining?.availability ?? (sliced ? futureAvailability(workspace.availability, planningDate) : workspace.availability),
    planningDate,
    generation: "automatic",
    baseVersionId: workspace.activePlanVersionId,
    replanReason: "completed",
    completedUnitIds: completed,
  }, mode);
  const next = finalizeWorkspace(workspace, event, {
    planVersions: appendUnique(workspace.planVersions, plan),
    dailyUnits: appendDailyUnits(workspace.dailyUnits, dailyUnits),
    activePlanVersionId: plan.id,
    pendingPlanVersionId: null,
  }, eventLog);
  return { kind: "automatic", event, workspace: next };
}

function proposeReplan(
  workspace: PlanningWorkspace,
  event: Exclude<PlanningEvent, { kind: "completed" | "replan_accepted" | "replan_discarded" }>,
  registry: UnitRegistry,
  eventLog?: PlanningEvent[],
): PlanningTransition {
  const completedHistory = completedIds(workspace);
  const activePlan = getPlan(workspace, workspace.activePlanVersionId);
  let availability = workspace.availability;
  let availabilityVersions = workspace.availabilityVersions;
  let path = getPath(workspace, workspace.activePathVersionId);
  let pathVersions = workspace.pathVersions;

  const sliced = path.units.some(u => u.studySlice);
  const mode = activePlan.scheduleMode ?? "single";
  if (event.kind === "availability_changed") {
    availability = availabilityVersionSchema.parse(event.availability);
    availabilityVersions = appendAvailability(workspace.availabilityVersions, availability);
  }
  const remaining = mode === "capacity" ? remainingCapacity(workspace, availability, event.planningDate) : null;
  const usedToday = sliced && workspace.events.some(e => e.kind === "completed" && e.planningDate === event.planningDate);
  const startDate = remaining?.date ?? (usedToday ? addCalendarDays(event.planningDate, 1) : event.planningDate);
  const effective = remaining?.availability ?? availability;
  if (event.kind === "agent_replanned") {
    if (event.baseRevision !== workspace.revision) throw new PlanningEventError("BASE_REVISION_MISMATCH");
    const unfinished = path.units.filter(unit => !completedHistory.has(unit.id));
    const byId = new Map(unfinished.map(unit => [unit.id, unit]));
    if (event.unitOrder.length !== unfinished.length || new Set(event.unitOrder).size !== unfinished.length
      || event.unitOrder.some(id => !byId.has(id))) throw new PlanningEventError("UNIT_NOT_ACTIVE");
    const earlier = new Set(completedHistory);
    const ordered = event.unitOrder.map(id => {
      const unit = byId.get(id)!;
      if (unit.prerequisiteUnitIds.some(required => !earlier.has(required))) throw new PlanningEventError("UNIT_NOT_ACTIVE");
      earlier.add(id);
      return unit;
    });
    let cursor = 0;
    const units = path.units.map(unit => completedHistory.has(unit.id) ? unit : ordered[cursor++]);
    path = derivedPath(path, units, path.phases.map(phase => {
      const ids = new Set(phase.unitIds);
      return { ...phase, unitIds: units.filter(unit => ids.has(unit.id)).map(unit => unit.id) };
    }), effective, startDate, "agent-replanned", completedHistory, mode);
    pathVersions = appendUnique(pathVersions, path);
  } else if (event.kind === "availability_changed") {
    path = derivedPath(
      path,
      [...path.units],
      path.phases.map((phase) => ({ ...phase, unitIds: [...phase.unitIds] })),
      effective,
      startDate,
      "availability-changed",
      completedHistory,
      mode,
    );
    pathVersions = appendUnique(pathVersions, path);
  } else if (event.kind === "already_known") {
    const target = activeDailyUnit(workspace, event.unitId);
    // An uncertain assessment still needs learning; a self-claim is not reviewed evidence.
    if (workspace.audit.answers.find(({ skillId }) => skillId === target.skillId)?.level !== "uncertain") {
      path = alreadyKnownPath(path, target, registry, effective, remaining?.date ?? event.planningDate, completedHistory, mode);
      pathVersions = appendUnique(pathVersions, path);
    }
  } else if (event.kind === "too_hard") {
    path = reinforcePath(
      path,
      activeDailyUnit(workspace, event.unitId),
      registry,
      effective,
      remaining?.date ?? event.planningDate,
      completedHistory,
      mode,
    );
    pathVersions = appendUnique(pathVersions, path);
  }

  const scheduleAvailability = (event.kind === "delayed" || event.kind === "skipped") && (!remaining || startDate === event.planningDate)
    ? availabilityWithDeferredDate(effective, event.planningDate)
    : effective;
  const completed = completedIdsForPath(workspace, path);
  const built = buildPlanVersion({
    path,
    registry,
    availability: sliced ? futureAvailability(scheduleAvailability, startDate) : scheduleAvailability,
    planningDate: startDate,
    generation: "proposed",
    baseVersionId: activePlan.id,
    replanReason: event.kind,
    completedUnitIds: completed,
  }, mode);
  const candidate = event.kind === "delayed" || event.kind === "skipped"
    ? restoreDisplayedBudget(built.plan, built.dailyUnits, availability, event.planningDate)
    : built;
  const diff = diffPlans({ active: remainingPlan(activePlan, completedHistory), candidate: candidate.plan, completedUnitIds: completedHistory });
  const next = finalizeWorkspace(workspace, event, {
    availability: workspace.availability,
    availabilityVersions,
    pathVersions,
    planVersions: appendUnique(workspace.planVersions, candidate.plan),
    dailyUnits: appendDailyUnits(workspace.dailyUnits, candidate.dailyUnits),
    pendingPlanVersionId: candidate.plan.id,
  }, eventLog);
  return { kind: "proposed", event, workspace: next, diff };
}

function applyDecision(
  workspace: PlanningWorkspace,
  event: Extract<PlanningEvent, { kind: "replan_accepted" | "replan_discarded" }>,
  eventLog?: PlanningEvent[],
): PlanningTransition {
  if (workspace.pendingPlanVersionId === null
    || workspace.pendingPlanVersionId !== event.candidatePlanVersionId) {
    throw new PlanningEventError("PENDING_REPLAN_REQUIRED");
  }
  const candidate = getPlan(workspace, event.candidatePlanVersionId);
  if (candidate.baseVersionId !== workspace.activePlanVersionId
    || event.targetPlanVersionId !== workspace.activePlanVersionId) {
    throw new PlanningEventError("BASE_REVISION_MISMATCH");
  }
  const accepted = event.kind === "replan_accepted";
  const candidatePath = getPath(workspace, candidate.pathVersionId);
  const candidateAvailability = workspace.availabilityVersions.find(({ id }) => id === candidatePath.availabilityVersionId);
  if (!candidateAvailability) throw new PlanningEventError("BASE_REVISION_MISMATCH");
  const next = finalizeWorkspace(workspace, event, {
    activePlanVersionId: accepted ? candidate.id : workspace.activePlanVersionId,
    activePathVersionId: accepted ? candidate.pathVersionId : workspace.activePathVersionId,
    availability: accepted ? candidateAvailability : workspace.availability,
    pendingPlanVersionId: null,
  }, eventLog);
  return { kind: accepted ? "accepted" : "discarded", event, workspace: next };
}

function reinforcePath(
  source: LearningPathVersion,
  target: DailyUnit,
  registry: UnitRegistry,
  availability: AvailabilityVersion,
  planningDate: string,
  completedUnitIds: ReadonlySet<string>,
  mode: ScheduleMode,
): LearningPathVersion {
  const template = registry.tracks.find(({ skillId }) => skillId === target.skillId)?.templates
    .find(({ kind }) => kind === "reinforce");
  if (!template) throw new PlanningEventError("REINFORCEMENT_UNAVAILABLE");
  const targetIndex = source.units.findIndex(({ id }) => id === target.id);
  if (targetIndex < 0) throw new PlanningEventError("UNIT_NOT_ACTIVE");
  const sourceTarget = source.units[targetIndex]!;
  const reinforcement: PathUnit = {
    id: deterministicId("path-unit", {
      pathVersionId: source.id, targetUnitId: sourceTarget.id,
      templateId: template.id, templateVersion: template.version,
    }),
    templateId: template.id,
    templateVersion: template.version,
    checkpointId: null,
    skillId: template.skillId,
    kind: "reinforce",
    estimatedMinutes: template.estimatedMinutes,
    prerequisiteUnitIds: [...sourceTarget.prerequisiteUnitIds],
  };
  const units = source.units.map((unit) => unit.id === sourceTarget.id
    ? { ...unit, prerequisiteUnitIds: [reinforcement.id] }
    : unit);
  units.splice(targetIndex, 0, reinforcement);
  const phases = source.phases.map((phase) => ({
    ...phase,
    unitIds: phase.unitIds.flatMap((unitId) => unitId === sourceTarget.id ? [reinforcement.id, unitId] : [unitId]),
  }));
  return derivedPath(
    source,
    units,
    phases,
    availability,
    planningDate,
    "too-hard-reinforcement",
    completedUnitIds,
    mode,
  );
}

function alreadyKnownPath(
  source: LearningPathVersion,
  target: DailyUnit,
  registry: UnitRegistry,
  availability: AvailabilityVersion,
  planningDate: string,
  completedUnitIds: ReadonlySet<string>,
  mode: ScheduleMode,
): LearningPathVersion {
  const unfinishedLearnUnits = source.units.filter((unit) =>
    unit.skillId === target.skillId
    && unit.kind === "learn"
    && !completedUnitIds.has(unit.id));
  const existingCalibrations = source.units.filter((unit) =>
    unit.skillId === target.skillId && unit.kind === "calibrate");
  if (unfinishedLearnUnits.length === 0 && (existingCalibrations.length === 1
    || (existingCalibrations.length > 0 && source.units.some(unit => unit.studySlice)))) return source;

  const template = registry.tracks.find(({ skillId }) => skillId === target.skillId)?.templates
    .find(({ kind }) => kind === "calibrate");
  if (!template) throw new PlanningEventError("UNIT_NOT_ACTIVE");
  const removedIds = new Set(unfinishedLearnUnits.map(({ id }) => id));
  const firstRemovedIndex = source.units.findIndex(({ id }) => removedIds.has(id));
  const externalPrerequisites = uniqueIds(unfinishedLearnUnits.flatMap(({ prerequisiteUnitIds }) =>
    prerequisiteUnitIds.filter((id) => !removedIds.has(id))));
  const existingCalibration = existingCalibrations[0];
  const calibration: PathUnit = existingCalibration
    ? { ...existingCalibration, prerequisiteUnitIds: uniqueIds([...existingCalibration.prerequisiteUnitIds, ...externalPrerequisites]) }
    : {
      id: deterministicId("path-unit", {
        sourcePathVersionId: source.id,
        skillId: target.skillId,
        templateId: template.id,
        templateVersion: template.version,
        replacedUnitIds: [...removedIds].sort(compareOrdinal),
      }),
      templateId: template.id,
      templateVersion: template.version,
      checkpointId: null,
      skillId: template.skillId,
      kind: "calibrate",
      estimatedMinutes: template.estimatedMinutes,
      prerequisiteUnitIds: externalPrerequisites,
    };
  const units = source.units
    .filter((unit) => !removedIds.has(unit.id) && (unit.kind !== "calibrate" || unit.skillId !== target.skillId))
    .map((unit) => ({
      ...unit,
      prerequisiteUnitIds: uniqueIds(unit.prerequisiteUnitIds.map((id) => removedIds.has(id) ? calibration.id : id)),
    }));
  const insertionIndex = Math.max(0, firstRemovedIndex);
  units.splice(insertionIndex, 0, calibration);
  const phases = source.phases.map((phase) => {
    let inserted = false;
    const unitIds = phase.unitIds.flatMap((id) => {
      if (!removedIds.has(id)) {
        if (id === existingCalibration?.id) return [];
        return [id];
      }
      if (inserted) return [];
      inserted = true;
      return [calibration.id];
    });
    return { ...phase, unitIds };
  });
  return derivedPath(source, units, phases, availability, planningDate, "already-known", completedUnitIds, mode);
}

function derivedPath(
  source: LearningPathVersion,
  units: PathUnit[],
  phases: LearningPathVersion["phases"],
  availability: AvailabilityVersion,
  planningDate: string,
  reason: string,
  completedUnitIds: ReadonlySet<string>,
  mode: ScheduleMode,
): LearningPathVersion {
  if (mode === "capacity" || source.units.some(unit => unit.studySlice)) {
    availability = futureAvailability(availability, planningDate);
    if (reason !== "agent-replanned") {
      const skills = new Map(units.map(unit => [unit.id, unit.skillId]));
      units = divideStudyTime(units, availability, planningDate, completedUnitIds,
        () => { throw new PlanningScheduleError("SCHEDULE_HORIZON_EXCEEDED"); }, mode);
      phases = phases.map(phase => {
        const phaseSkills = new Set(phase.unitIds.map(id => skills.get(id)));
        return { ...phase, unitIds: units.filter(u => phaseSkills.has(u.skillId)).map(u => u.id) };
      });
    }
  }
  const estimatedCompletionDate = estimateCompletionDate({ units, availability, planningDate, completedUnitIds }, mode);
  const sourceFields = {
    schemaVersion: source.schemaVersion,
    blueprintId: source.blueprintId,
    blueprintVersion: source.blueprintVersion,
    registryId: source.registryId,
    registryVersion: source.registryVersion,
    auditVersionId: source.auditVersionId,
    availabilityVersionId: source.availabilityVersionId,
    targetId: source.targetId,
    scopeMode: source.scopeMode,
    deferredSkills: source.deferredSkills,
  };
  const core = {
    ...sourceFields,
    units,
    phases,
    estimatedStartDate: planningDate,
    estimatedCompletionDate,
    availabilityVersionId: availability.id,
  };
  const inputFingerprint = fingerprint({ sourcePathVersionId: source.id, reason, ...core });
  return learningPathVersionSchema.parse({
    ...core,
    id: deterministicId("learning-path", { inputFingerprint }),
    inputFingerprint,
  });
}

function availabilityWithDeferredDate(availability: AvailabilityVersion, date: string): AvailabilityVersion {
  const exceptions = availability.exceptions.filter((exception) => exception.date !== date);
  exceptions.push({ date, minutes: 0, reason: "Deferred learning unit" });
  exceptions.sort((left, right) => compareOrdinal(left.date, right.date));
  const availabilityFields = {
    id: availability.id,
    schemaVersion: availability.schemaVersion,
    timeZone: availability.timeZone,
    weekdays: availability.weekdays,
    weeklyMinutes: availability.weeklyMinutes,
  };
  const inputFingerprint = fingerprint({ ...availabilityFields, exceptions });
  return availabilityVersionSchema.parse({ ...availability, exceptions, inputFingerprint });
}

function restoreDisplayedBudget(
  plan: PlanVersion,
  dailyUnits: DailyUnit[],
  availability: AvailabilityVersion,
  date: string,
): { plan: PlanVersion; dailyUnits: DailyUnit[] } {
  const budgetMinutes = minutesForDate(availability, date);
  return {
    plan: {
      ...plan,
      days: plan.days.map((day) => day.date === date
        ? { ...day, budgetMinutes, status: day.primaryUnitId === null ? "open" as const : day.status }
        : day),
    },
    dailyUnits,
  };
}

function completedIds(workspace: PlanningWorkspace): Set<string> {
  return new Set(workspace.events.filter((event): event is Extract<PlanningEvent, { kind: "completed" }> => event.kind === "completed")
    .map(({ unitId }) => unitId));
}

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function completedIdsForPath(workspace: PlanningWorkspace, path: LearningPathVersion): Set<string> {
  const pathUnitIds = new Set(path.units.map(({ id }) => id));
  return new Set([...completedIds(workspace)].filter((id) => pathUnitIds.has(id)));
}

function activeDailyUnit(workspace: PlanningWorkspace, unitId: string): DailyUnit {
  const unit = workspace.dailyUnits.find((item) => item.planVersionId === workspace.activePlanVersionId && item.id === unitId);
  if (!unit) throw new PlanningEventError("UNIT_NOT_ACTIVE");
  return unit;
}

function getPlan(workspace: PlanningWorkspace, id: string): PlanVersion {
  const plan = workspace.planVersions.find((item) => item.id === id);
  if (!plan) throw new PlanningEventError("BASE_REVISION_MISMATCH");
  return plan;
}

function getPath(workspace: PlanningWorkspace, id: string): LearningPathVersion {
  const path = workspace.pathVersions.find((item) => item.id === id);
  if (!path) throw new PlanningEventError("BASE_REVISION_MISMATCH");
  return path;
}

function finalizeWorkspace(
  workspace: PlanningWorkspace,
  event: PlanningEvent,
  changes: Partial<PlanningWorkspace>,
  eventLog?: PlanningEvent[],
): PlanningWorkspace {
  const events = eventLog ?? [...workspace.events, event];
  if (eventLog) eventLog.push(event);
  return {
    ...workspace,
    ...changes,
    revision: workspace.revision + 1,
    lastSequence: event.sequence,
    events,
  };
}

function validateTransition(transition: PlanningTransition): PlanningTransition {
  const workspace = deepFreeze(planningWorkspaceSchema.parse(transition.workspace));
  return deepFreeze({ ...transition, workspace });
}

function appendUnique<T extends { id: string }>(items: readonly T[], item: T): T[] {
  const existing = items.find(({ id }) => id === item.id);
  if (existing) {
    if (canonicalJson(existing) !== canonicalJson(item)) throw new PlanningEventError("BASE_REVISION_MISMATCH");
    return [...items];
  }
  return [...items, item];
}

function appendAvailability(items: readonly AvailabilityVersion[], item: AvailabilityVersion): AvailabilityVersion[] {
  return appendUnique(items, item);
}

function appendDailyUnits(items: readonly DailyUnit[], additions: readonly DailyUnit[]): DailyUnit[] {
  const keys = new Map(items.map((unit) => [`${unit.planVersionId}:${unit.id}`, unit]));
  const result = [...items];
  for (const unit of additions) {
    const key = `${unit.planVersionId}:${unit.id}`;
    const existing = keys.get(key);
    if (existing) {
      if (canonicalJson(existing) !== canonicalJson(unit)) throw new PlanningEventError("BASE_REVISION_MISMATCH");
      continue;
    }
    keys.set(key, unit);
    result.push(unit);
  }
  return result;
}

function exactObject(value: unknown, required: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError("Planning event input is invalid.");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Object.getOwnPropertySymbols(descriptors).length > 0
    || Object.keys(descriptors).some((key) => !required.includes(key))
    || required.some((key) => !Object.hasOwn(descriptors, key))) {
    throw new TypeError("Planning event input is invalid.");
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of required) {
    const descriptor = descriptors[key]!;
    if (!descriptor.enumerable || !("value" in descriptor)) throw new TypeError("Planning event input is invalid.");
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function cloneData(value: unknown): unknown {
  return JSON.parse(canonicalJson(value)) as unknown;
}

function compareOrdinal(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
