import { z } from "zod";
import { publicHttpsUrlSchema } from "./intelligence";

export const trashLifetime = 30 * 86400000;
export const historyIdSchema = z.string().trim().min(1).max(256);
export const historyOffsetSchema = z.number().int().min(0).max(100000);
export const historyViewSchema = z.enum(["plans", "trash", "work"]);
export type HistoryView = z.infer<typeof historyViewSchema>;
const timestamp = z.number().int().nonnegative();
export const planNameSchema = z.string().trim().min(1).max(80)
  .refine(name => !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name) && /[^\s\p{Cf}]/u.test(name));
const ref = z.object({ id: historyIdSchema, version: timestamp }).strict();
const selection = z.array(ref).min(1).max(20).refine(goals => new Set(goals.map(g => g.id)).size === goals.length);
export const historyChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rename"), goal: ref, name: planNameSchema }).strict(),
  z.object({ action: z.literal("activate"), goal: ref, current: ref.nullable() }).strict(),
  z.object({ action: z.literal("trash"), goals: selection }).strict(),
  z.object({ action: z.literal("restore"), goals: selection }).strict(),
  z.object({ action: z.literal("delete"), goals: selection, confirmation: z.literal("delete-forever") }).strict(),
]);
export type HistoryChange = z.infer<typeof historyChangeSchema>;
export type HistoryRef = z.infer<typeof ref>;
const label = { roleId: z.string().min(1).max(256), name: planNameSchema.optional(), hasResearchSource: z.boolean().optional() };
const historyProgressSchema = z.object({
  completedUnits: z.number().int().nonnegative().max(2000),
  totalUnits: z.number().int().positive().max(2000),
}).strict().refine(progress => progress.completedUnits <= progress.totalUnits, "Completed units cannot exceed the saved route total");
export const planningHistorySchema = z.object({
  current: ref.extend(label).nullable().optional(),
  goals: z.array(z.object({
    id: historyIdSchema,
    ...label,
    version: timestamp.optional(),
    expiresAt: timestamp.optional(),
    targetWeeks: z.number().int().positive(),
    weeklyMinutes: z.number().int().nonnegative(),
    createdAt: timestamp,
    hasWorkspace: z.boolean(),
    progress: historyProgressSchema.nullable(),
  }).strict().refine(goal => goal.hasWorkspace || goal.progress === null, "A goal without a workspace cannot have route progress")).max(20),
  nextOffset: historyOffsetSchema.nullable(),
}).strict();
export type PlanningHistory = z.infer<typeof planningHistorySchema>;
export type HistoryGoal = PlanningHistory["goals"][number];

export const savedWorkSchema = z.object({
  items: z.array(z.object({
    kind: z.enum(["completed", "proof"]), id: historyIdSchema,
    title: z.string().min(1).max(512), date: timestamp, asset: z.boolean(),
    summary: z.string().max(2000).optional(),
    url: publicHttpsUrlSchema.max(2048).optional(),
  }).strict()).max(20),
  nextOffset: historyOffsetSchema.nullable(),
}).strict();
export type SavedWork = z.infer<typeof savedWorkSchema>;
