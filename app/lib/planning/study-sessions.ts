import type { AvailabilityVersion, PathUnit, PlanVersion, UnitTemplate, UnitStep } from "../../contracts/planning";
import { addCalendarDays, weekdayForDate } from "./calendar";
import { deterministicId } from "./fingerprint";

export const SESSION_MINUTES = 60;
export const SCHEDULE_HORIZON_DAYS = 3_660;
export const PATH_UNIT_LIMIT = 2_000;

// A completed session stays in its immutable week for history and proof.
export function remainingPlan(plan: PlanVersion, completed: ReadonlySet<string>): PlanVersion {
  if (!plan.dailyUnitIds.some(id => completed.has(id))) return plan;
  const days = plan.days.map(day => day.primaryUnitId && completed.has(day.primaryUnitId)
    ? { ...day, primaryUnitId: null, stretchUnitId: null, status: "open" as const } : day);
  const dailyUnitIds = days.flatMap(d => [d.primaryUnitId, d.stretchUnitId]).filter((id): id is string => id !== null);
  return { ...plan, days, dailyUnitIds };
}

export function formatStudyTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return !hours ? rest + " min" : hours + " hr" + (rest ? " " + rest + " min" : "");
}

export function studyRange(unit: Pick<PathUnit, "studySlice" | "estimatedMinutes">) {
  const slice = unit.studySlice;
  if (!slice) return "";
  const end = slice.startMinute + unit.estimatedMinutes;
  return (slice.kind === "course" ? "Course" : "Practice") + " · " + formatStudyTime(slice.startMinute)
    + "–" + formatStudyTime(end) + " of " + formatStudyTime(slice.totalMinutes);
}

// An internal block may be much longer than a path unit. Bound expansion by
// the actual path and calendar limits, without allocating one entry per minute.
export function divideStudyTime(units: PathUnit[], availability: AvailabilityVersion, startDate: string,
  completed: ReadonlySet<string>, horizonExceeded: () => never) {
  const weeklyMax = Math.max(...Object.values(availability.weekdays));
  if (!units.some(unit => unit.studySlice || unit.estimatedMinutes > Math.min(SESSION_MINUTES, weeklyMax))) return units;
  const overrides = new Map(availability.exceptions.map(e => [e.date, e.minutes]));
  const output: PathUnit[] = [];
  const last = new Map<string, string>();
  let days = 0;
  function nextBudget() {
    while (days < SCHEDULE_HORIZON_DAYS) {
      const date = addCalendarDays(startDate, days++);
      const minutes = overrides.get(date) ?? availability.weekdays[weekdayForDate(date)];
      if (minutes > 0) return Math.min(SESSION_MINUTES, weeklyMax, minutes);
    }
    return horizonExceeded();
  }
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    if (completed.has(unit.id)) {
      output.push(unit);
      continue;
    }
    const slice = unit.studySlice ?? { kind: "lesson" as const, sourceId: unit.id, startMinute: 0, totalMinutes: unit.estimatedMinutes };
    let end = slice.startMinute + unit.estimatedMinutes;
    const originals = [unit.id];
    // Recombine only contiguous unfinished intervals of this exact block.
    // Never move the boundary of an already completed session.
    while (i + 1 < units.length && unit.studySlice) {
      const next = units[i + 1]!;
      if (!next.studySlice || completed.has(next.id) || next.studySlice.sourceId !== slice.sourceId
        || next.studySlice.kind !== slice.kind || next.studySlice.startMinute !== end
        || next.templateId !== unit.templateId || next.checkpointId !== unit.checkpointId
        || next.prerequisiteUnitIds.length !== 1 || next.prerequisiteUnitIds[0] !== originals.at(-1)) break;
      end += next.estimatedMinutes;
      originals.push(next.id);
      i++;
    }
    if (end - slice.startMinute > (PATH_UNIT_LIMIT - output.length) * SESSION_MINUTES) return horizonExceeded();
    let prerequisites = unit.prerequisiteUnitIds.map(id => last.get(id) ?? id);
    for (let startMinute = slice.startMinute; startMinute < end;) {
      if (output.length >= PATH_UNIT_LIMIT) return horizonExceeded();
      const estimatedMinutes = Math.min(end - startMinute, nextBudget());
      const studySlice = { ...slice, startMinute };
      const id = deterministicId("study", { templateId: unit.templateId, version: unit.templateVersion, studySlice, estimatedMinutes });
      output.push({ ...unit, id, studySlice, prerequisiteUnitIds: prerequisites, estimatedMinutes });
      prerequisites = [id];
      startMinute += estimatedMinutes;
    }
    for (const original of originals) last.set(original, prerequisites[0]!);
  }
  return output;
}

// Keep the original instructions and only the minutes overlapping this session.
export function lessonSteps(steps: UnitStep[], unit: PathUnit) {
  const slice = unit.studySlice;
  if (!slice || slice.kind !== "lesson") return steps;
  let offset = 0;
  const end = slice.startMinute + unit.estimatedMinutes;
  return steps.flatMap(step => {
    const start = offset;
    offset += step.minutes;
    const from = Math.max(start, slice.startMinute);
    const to = Math.min(offset, end);
    if (to <= from) return [];
    if (from === start && to === offset) return [step];
    const range = " (" + (from - start) + "–" + (to - start) + " min)";
    return [{ ...step, label: step.label.slice(0, 180 - range.length) + range, minutes: to - from }];
  });
}

export function courseWork(unit: PathUnit, template: UnitTemplate) {
  const range = studyRange(unit);
  return {
    objective: range + ". Follow the course in order and save where you stop.",
    steps: [{ id: unit.id, label: unit.studySlice!.startMinute === 0
      ? "Start the course and note where to resume." : "Resume at your bookmark and save your next starting point.",
      minutes: unit.estimatedMinutes }],
    buildTask: "Keep a brief note on what you learned and how it applies to " + template.title + ".",
    completionCriteria: ["Record the section you reached and one takeaway."],
    proofRequirement: "Save a progress note with the section name and your takeaway.",
    rubric: ["The note identifies the section and explains a concept in your own words."],
  };
}
