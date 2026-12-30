import type { ResearchCandidate } from "../../contracts/research";

type Step = { label: string; minutes: number };
export const ACTIVITIES_PER_SKILL = 3;
export const LESSON_BATCH_SIZE = 9;
export const MAX_LESSON_BATCHES = 6;
export const MIN_TOKENS_PER_ACTIVITY = 320;

// Recomputed only from the verified outline, previous usage and turn count.
// No time-dependent decision can move an assignment to another batch on resume.
export function lessonBatchSize(skills: ResearchCandidate["skills"], turns: number, remaining: number) {
  if (!skills.length || turns < 1 || skills.length > turns * 3) throw new RangeError("invalid lesson capacity");
  const perActivity = remaining / (skills.length * ACTIVITIES_PER_SKILL);
  const complexity = Math.max(...skills.slice(0, 3).map(s => Math.max(s.masteryCriteria.length,
    Math.ceil(s.masteryCriteria.join(" ").length / 160), s.resourceIds.length)));
  const preferred = complexity >= 6 || perActivity < 480 ? 1 : complexity >= 4 || perActivity < 720 ? 2 : 3;
  // Leave room for every remaining skill even in the six-batch worst case.
  const required = Math.ceil(skills.length / turns);
  return ACTIVITIES_PER_SKILL * Math.min(skills.length, Math.max(required, preferred));
}

// Called only when the original boundaries cannot form valid sessions. Keep
// the estimates and order, splitting practice into resumable parts. Course
// time is accounted for independently and never enters this computation.
export function splitPractice(steps: readonly Step[]): Step[] | undefined {
  if (!steps.length || steps.length > 12 || steps.some(s => !Number.isSafeInteger(s.minutes) || s.minutes < 1)) return;
  const total = steps.reduce((n, s) => n + s.minutes, 0);
  if (total > 480) return;
  if (total <= 60) return [...steps];
  const sessions = Math.ceil(total / 60);
  const cuts = new Set<number>();
  let time = 0;
  for (const step of steps) {
    time += step.minutes;
    if (time !== total) cuts.add(time);
  }
  // Find the fewest new step boundaries across every feasible session count.
  // Favor balanced sessions for ties. 8 sessions and 480 minutes bound the work.
  let states = new Map([[0, { score: 0, ends: [] as number[] }]]);
  let best: { score: number; ends: number[] } | undefined;
  for (let i = 1; i <= Math.min(8, Math.floor(total / 30)); i++) {
    const next = new Map<number, { score: number; ends: number[] }>();
    for (const [from, prev] of states) {
      for (let end = from + 30; end <= Math.min(total, from + 60); end++) {
        if (end < total && total - end < 30) continue;
        const added = end < total && !cuts.has(end) ? 1 : 0;
        const score = prev.score + 10000 * added + Math.abs(end - from - total / sessions);
        if ((next.get(end)?.score ?? Infinity) > score) next.set(end, { score, ends: [...prev.ends, end] });
      }
    }
    const candidate = next.get(total);
    if (candidate && (!best || candidate.score < best.score)) best = candidate;
    states = next;
  }
  if (!best) return;
  const out: Step[] = [];
  let start = 0;
  for (const step of steps) {
    const end = start + step.minutes;
    const boundaries = [...best.ends.filter(t => t > start && t < end), end];
    for (const [i, boundary] of boundaries.entries()) {
      const suffix = boundaries.length > 1 ? " (" + (i + 1) + "/" + boundaries.length + ")" : "";
      const label = step.label.length + suffix.length <= 180 ? step.label + suffix : step.label;
      out.push({ label, minutes: boundary - start });
      start = boundary;
    }
  }
  return out.length <= 12 ? out : undefined;
}
