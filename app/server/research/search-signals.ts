import { z } from "zod";

// Bounded counters only. No role, skill, model text, URL or account identifiers.
const lessons = z.object({
  expected: z.number().int().min(3).max(54).multipleOf(3),
  matched: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  requested: z.number().int().min(0).max(18),
}).strict().refine(l => l.accepted <= l.matched && l.matched <= l.expected
  && l.requested <= l.expected - l.accepted);
const stage = z.enum(["search", "outline", "course-links", "supplement", "lessons", "completion"]);
export const searchStatsSchema = z.object({
  seen: z.number().int().min(0).max(512),
  removed: z.number().int().min(0).max(512),
  repair: z.boolean(),
  // First-pass counts plus distinct activity slots sent for correction.
  lessons: lessons.optional(),
  stage,
  stages: z.array(stage).min(1).max(stage.options.length).readonly(),
}).strict().refine(s => s.removed <= s.seen && s.stages.includes(s.stage)
  && (!s.lessons || (s.stages.includes("lessons")
    && (!s.lessons.requested || (s.repair && s.stages.includes("completion")))))
  && new Set(s.stages).size === s.stages.length).readonly();
export type SearchStats = z.infer<typeof searchStatsSchema>;
