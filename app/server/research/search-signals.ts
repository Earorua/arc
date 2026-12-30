import { z } from "zod";

// Bounded counters only. No role, skill, model text, URL or account identifiers.
const stage = z.enum(["search", "outline", "course-links", "supplement", "lessons", "completion"]);
export const searchStatsSchema = z.object({
  seen: z.number().int().min(0).max(512),
  removed: z.number().int().min(0).max(512),
  repair: z.boolean(),
  stage,
  stages: z.array(stage).min(1).max(stage.options.length).readonly(),
}).strict().refine(s => s.removed <= s.seen && s.stages.includes(s.stage)
  && new Set(s.stages).size === s.stages.length).readonly();
export type SearchStats = z.infer<typeof searchStatsSchema>;
