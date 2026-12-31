import { z } from "zod";
import { researchActivityFields, researchReasons, researchStages } from "../../lib/research-quality-labels";
import type { MonthlyAdmin } from "../research/monthly-allowance";
import type { ResearchBudgetLimits } from "../research/budget";

const boundedIntegerSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const adminResearchHealthSchema = z.object({
  queued: boundedIntegerSchema,
  researching: boundedIntegerSchema,
  validating: boundedIntegerSchema,
  ready: boundedIntegerSchema,
  needsReview: boundedIntegerSchema,
  failed: boundedIntegerSchema,
  reservedMicros: boundedIntegerSchema,
  settledMicros: boundedIntegerSchema,
  conservativeHoldMicros: boundedIntegerSchema,
}).strict();

const budgetPeriodSchema = z.object({
  limitMicros: boundedIntegerSchema.positive(),
  reservedMicros: boundedIntegerSchema,
  settledMicros: boundedIntegerSchema,
  availableMicros: boundedIntegerSchema,
  resetsAt: boundedIntegerSchema,
}).strict().refine(period =>
  period.availableMicros === Math.max(0, period.limitMicros - period.settledMicros - period.reservedMicros),
);

const qualityStage = z.enum(Object.keys(researchStages) as (keyof typeof researchStages)[]);
const qualityReason = z.enum(Object.keys(researchReasons) as (keyof typeof researchReasons)[]);
const firstPassSchema = z.object({
  runs: boundedIntegerSchema.positive(), direct: boundedIntegerSchema, found: boundedIntegerSchema,
  outlines: boundedIntegerSchema, covered: boundedIntegerSchema, activities: boundedIntegerSchema,
  adjusted: boundedIntegerSchema, accepted: boundedIntegerSchema, requested: boundedIntegerSchema,
  rescheduled: boundedIntegerSchema, missing: boundedIntegerSchema, format: boundedIntegerSchema,
  resource: boundedIntegerSchema, timing: boundedIntegerSchema,
  fields: z.partialRecord(z.enum(Object.keys(researchActivityFields) as (keyof typeof researchActivityFields)[]),
    boundedIntegerSchema),
}).strict().refine(p => p.found <= p.runs && p.covered <= p.outlines && p.outlines <= p.runs
  && p.direct <= p.runs && p.accepted <= p.activities && p.activities <= p.outlines * 54
  && p.rescheduled <= p.adjusted && p.adjusted <= p.accepted && p.requested <= p.activities - p.accepted
  && p.missing + p.format + p.timing + p.resource === p.activities - p.accepted
  && Object.values(p.fields).every(n => n <= p.format));
export const researchQualitySchema = z.object({
  firstPass: firstPassSchema.optional(),
  asOf: boundedIntegerSchema, total: boundedIntegerSchema, ready: boundedIntegerSchema,
  blocked: boundedIntegerSchema, measured: boundedIntegerSchema, attempts: boundedIntegerSchema,
  repaired: boundedIntegerSchema, seen: boundedIntegerSchema, removed: boundedIntegerSchema,
  spentMicros: boundedIntegerSchema, costs: boundedIntegerSchema, durationMs: boundedIntegerSchema, timed: boundedIntegerSchema,
  stages: z.array(z.object({
    stage: qualityStage, reached: boundedIntegerSchema.positive(), failed: boundedIntegerSchema,
  }).strict()).max(qualityStage.options.length),
  reasons: z.array(z.object({
    reason: qualityReason, count: boundedIntegerSchema.positive(),
  }).strict()).max(qualityReason.options.length),
}).strict().refine(q => q.ready <= q.total && q.measured <= q.total && q.attempts <= q.measured
  && (!q.firstPass || (q.firstPass.runs <= q.measured && q.firstPass.direct <= q.ready))
  && q.repaired <= Math.min(q.ready, q.attempts) && q.removed <= q.seen
  && q.costs <= q.total && q.timed <= q.total && q.seen <= 512 * q.measured
  && q.stages.every(s => s.failed <= s.reached && s.reached <= q.measured)
  && new Set(q.stages.map(s => s.stage)).size === q.stages.length
  && new Set(q.reasons.map(s => s.reason)).size === q.reasons.length
  && q.reasons.reduce((n, r) => n + r.count, 0) === q.total - q.ready);

export const adminHealthSnapshotSchema = z.object({
  researchQuality: researchQualitySchema.optional(),
  service: z.enum(["ok", "degraded"]),
  ai: z.object({
    enabled: z.boolean(),
    callsToday: boundedIntegerSchema,
    acceptedToday: boundedIntegerSchema,
    budgetUnitsToday: boundedIntegerSchema,
  }).strict(),
  research: adminResearchHealthSchema,
  researchBudget: z.object({
    maximumMicros: boundedIntegerSchema.positive(),
    asOf: boundedIntegerSchema,
    day: budgetPeriodSchema,
    month: budgetPeriodSchema,
    adminMonth: budgetPeriodSchema.optional(),
    perAccount: z.object({
      standardLimitMicros: boundedIntegerSchema.positive(),
      siteSettledMicros: boundedIntegerSchema,
      siteReservedMicros: boundedIntegerSchema,
    }).strict().optional(),
  }).strict().optional(),
  migrations: z.object({
    pending: boundedIntegerSchema,
    failed24h: boundedIntegerSchema,
    completed24h: boundedIntegerSchema,
  }).strict(),
  failures: z.array(z.object({
    requestId: z.string().min(1).max(160),
    route: z.string().min(1).max(160),
    code: z.string().min(1).max(64),
    occurredAt: z.string().max(32).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  }).strict()).max(12),
}).strict();

export type AdminHealthSnapshot = z.infer<typeof adminHealthSnapshotSchema>;

export interface AdminRepository {
  getHealthSnapshot(limits?: ResearchBudgetLimits | null, monthlyAdmin?: MonthlyAdmin | null, accountId?: string): Promise<AdminHealthSnapshot>;
}
