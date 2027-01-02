import type { RoleBlueprint } from "../../contracts/intelligence";
import type { UnitRegistry } from "../../contracts/planning";
import { primaryIdsForDay, parsePlanningWorkspaceAtRepositoryBoundary } from "../../contracts/planning";
import { flagshipBlueprint } from "../../data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../data/flagship-unit-registry";
import { studyRange } from "../../lib/planning/study-sessions";
import { PlanningVersionBoundary } from "./planning-version-boundary";

export function SevenDayTimeline({ workspace: value, blueprint = flagshipBlueprint, registry = flagshipUnitRegistry }: { workspace: unknown; blueprint?: RoleBlueprint; registry?: UnitRegistry }) {
  const resolved = resolveTimeline(value, blueprint, registry);
  if (!resolved) return <PlanningVersionBoundary />;
  const { plan, units, templates, exceptions, path, completed } = resolved;
  const parts = new Map(path.units.map(u => [u.id, u]));
  const resources = new Map(blueprint.resources.map(resource => [resource.id, resource]));
  return <section className="seven-day-plan" aria-labelledby="seven-day-title">
    <div className="seven-day-heading"><p className="section-index">Current plan · Seven-day schedule</p><h2 id="seven-day-title">{plan.days[0]!.date} — {plan.days[6]!.date}</h2></div>
    <ol aria-label="Seven-day learning schedule" className="seven-day-timeline">
      {plan.days.map((day) => {
        const ids = primaryIdsForDay(day);
        const stretch = day.stretchUnitId ? units.get(day.stretchUnitId) : undefined;
        const exception = exceptions.get(day.date);
        const firstSlice = ids.length > 1 ? parts.get(ids[0]!)?.studySlice : null;
        const sharedCourse = firstSlice?.kind === "course" && ids.every(id => {
          const slice = parts.get(id)?.studySlice;
          return slice?.kind === "course" && slice.sourceId === firstSlice.sourceId;
        }) ? resources.get(firstSlice.sourceId) : null;
        const total = ids.reduce((sum, id) => sum + units.get(id)!.estimatedMinutes, 0);
        return <li key={day.date}>
          <time dateTime={day.date}>{day.date}</time>
          <div className="day-assignments">
            {!ids.length && <strong>{day.status === "rest" ? "Rest" : "To be scheduled"}</strong>}
            {sharedCourse && <strong>{sharedCourse.title}</strong>}
            {ids.length > 1 && <p>{ids.length} tasks · {total} min scheduled</p>}
            {ids.map((id, index) => {
              const primary = units.get(id)!;
              const part = parts.get(id);
              const slice = part?.studySlice;
              const course = slice?.kind === "course" ? resources.get(slice.sourceId) : null;
              const template = templates.get(primary.templateId);
              const checkpointIndex = template?.checkpoints.findIndex(item => item.id === primary.checkpointId) ?? -1;
              const number = ids.length > 1 ? `${index + 1}. ` : "";
              return <div className={sharedCourse ? "course-session" : "day-assignment"} key={id}>
                {!sharedCourse && <strong>{number}{course?.title ?? template?.title ?? primary.objective}
                  {!course && checkpointIndex >= 0 && ` · Part ${checkpointIndex + 1} of ${template!.checkpoints.length}`}</strong>}
                <small>{sharedCourse && number}{completed.has(id) && "Completed · "}{primary.estimatedMinutes} min{slice && part && ` · ${studyRange(part)}`}</small>
              </div>;
            })}
            <p>{day.budgetMinutes} min available{exception && <><span> · </span><span>{exception.reason ? `Schedule exception: ${exception.reason}` : "Schedule exception · No reason given"}</span></>}</p>
            {stretch && <small>Optional stretch task · {templates.get(stretch.templateId)?.title ?? stretch.objective}</small>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

function resolveTimeline(value: unknown, blueprint: RoleBlueprint, registry: UnitRegistry) {
  try {
    const workspace = parsePlanningWorkspaceAtRepositoryBoundary(value);
    const plan = workspace.planVersions.find(({ id }) => id === workspace.activePlanVersionId);
    const path = workspace.pathVersions.find(({ id }) => id === workspace.activePathVersionId);
    if (!plan || !path || plan.pathVersionId !== path.id
      || path.blueprintId !== blueprint.id || path.blueprintVersion !== blueprint.version
      || path.registryId !== registry.id || path.registryVersion !== registry.version
      || registry.blueprintId !== blueprint.id || registry.blueprintVersion !== blueprint.version
      || !areConsecutive(plan.days.map(({ date }) => date))) throw new Error("Invalid plan lineage");
    const units = new Map(workspace.dailyUnits.filter(({ planVersionId }) => planVersionId === plan.id).map((unit) => [unit.id, unit]));
    const templates = new Map(registry.tracks.flatMap((track) => track.templates).map((template) => [template.id, template]));
    const exceptions = new Map(workspace.availability.exceptions.map((exception) => [exception.date, exception]));
    const completed = new Set(workspace.events.filter(e => e.kind === "completed").map(e => e.unitId));
    return { plan, units, templates, exceptions, path, completed };
  } catch { return null; }
}

function areConsecutive(dates: string[]): boolean {
  if (dates.length !== 7) return false;
  return dates.every((date, index) => index === 0 || dayNumber(date) - dayNumber(dates[index - 1]!) === 1);
}
function dayNumber(date: string): number { return Date.parse(`${date}T00:00:00Z`) / 86_400_000; }
