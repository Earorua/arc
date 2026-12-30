import { z } from "zod";

// Bounded counters only. No role, skill, model text, URL or account identifiers.
const lessons = z.object({
  expected: z.number().int().min(3).max(54).multipleOf(3),
  matched: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  requested: z.number().int().min(0).max(18),
}).strict().refine(l => l.accepted <= l.matched && l.matched <= l.expected
  && l.requested <= l.expected - l.accepted);
const count = z.number().int().min(0).max(54);
export const lessonFields = ["title", "objective", "whyNow", "steps", "buildTask", "completionCriteria", "proofRequirement", "rubric"] as const;
const activityCounts = z.object({
  adjusted: count, rescheduled: count, missing: count, format: count, timing: count, resource: count,
  fields: z.partialRecord(z.enum(lessonFields), count),
}).strict();
export type ActivityCounts = z.infer<typeof activityCounts>;
const firstPass = z.object({
  search: z.boolean(), outline: z.boolean().optional(), activities: activityCounts.optional(),
}).strict();
const stage = z.enum(["search", "outline", "course-links", "supplement", "lessons", "completion"]);
export const searchStatsSchema = z.object({
  seen: z.number().int().min(0).max(512),
  removed: z.number().int().min(0).max(512),
  repair: z.boolean(),
  // First-pass counts plus distinct activity slots sent for correction.
  lessons: lessons.optional(),
  firstPass: firstPass.optional(),
  stage,
  stages: z.array(stage).min(1).max(stage.options.length).readonly(),
}).strict().refine(s => s.removed <= s.seen && s.stages.includes(s.stage)
  && (!s.lessons || (s.stages.includes("lessons")
    && (!s.lessons.requested || (s.repair && s.stages.includes("completion")))))
  && new Set(s.stages).size === s.stages.length).refine(s => {
  const f = s.firstPass;
  if (!f) return true;
  if (!s.stages.includes("search") || (f.outline !== undefined && !s.stages.includes("outline"))) return false;
  const a = f.activities, l = s.lessons;
  if (!a || !l) return !a && !l;
  return f.outline !== undefined && a.adjusted <= l.accepted && a.rescheduled <= a.adjusted
    && a.missing === l.expected - l.matched && a.format + a.timing + a.resource === l.matched - l.accepted
    && Object.values(a.fields).every(n => n <= a.format);
}).readonly();
export type SearchStats = z.infer<typeof searchStatsSchema>;
