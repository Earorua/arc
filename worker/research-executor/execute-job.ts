import { assertBridgeProviderBudget, BridgeBeginError } from "../../app/server/research/executor/begin";
import { parseBridgeProviderReceipt, type BridgeProviderErrorOutcome,
  type BridgeProviderResponseOutcome } from "../../app/server/research/executor/receipt";
import { ResearchProviderError, type ResearchProvider } from "../../app/server/research/provider";
import { MAX_RESEARCH_CALLS, ProgressUnavailable, StepSaved, type stagedResearch } from "../../app/server/research/staged-provider";
import { researchProgress } from "./research-progress";
import type { D1BridgeJobStore } from "./d1-job-store";
import type { ExecutorReceiptStore } from "./receipt-store";
import type { SiteBridgeClient } from "./site-client";
import type { ExecutionReference } from "./workflow-policy";

export type ResearchJobDependencies = Readonly<{
  jobs: Pick<D1BridgeJobStore, "get" | "recordBegin" | "claimDispatch" | "closeUnclaimed">;
  receipts: Pick<ExecutorReceiptStore, "save" | "recover">;
  site: Pick<SiteBridgeClient, "begin">;
  provider: Pick<ResearchProvider, "research">;
  staged?: { bucket: R2Bucket; research: (request: Parameters<typeof stagedResearch>[0],
    progress: ReturnType<typeof researchProgress>) => ReturnType<typeof stagedResearch> };
  wallNow: () => number;
  monoNow: () => number;
}>;

export async function runResearchJob(jobId: string, dependencies: ResearchJobDependencies): Promise<ExecutionReference> {
  return execute(jobId, dependencies);
}

// Only a native Workflow can advance a turn. One fresh call per step, no
// transport retries and no raw content or role in the Workflow history.
export async function runResearchStep(jobId: string, dependencies: ResearchJobDependencies, turn: number) {
  if (!Number.isInteger(turn) || turn < 0 || turn >= MAX_RESEARCH_CALLS) throw new ProgressUnavailable();
  try { return await execute(jobId, dependencies, turn); }
  catch (error) {
    if (error instanceof StepSaved) return "saved-v8" as const;
    throw error;
  }
}

async function execute(_jobId: string, _dependencies: ResearchJobDependencies, turn?: number): Promise<ExecutionReference> {
  const { jobs, receipts, site, provider, wallNow, monoNow } = _dependencies;
  const unavailable = (): ExecutionReference => Object.freeze({ jobId: _jobId, state: "unavailable", receiptHash: null });
  let stored: Awaited<ReturnType<typeof jobs.get>>;
  try { stored = await jobs.get(_jobId); }
  catch { return unavailable(); }
  if (!stored || stored.job.jobId !== _jobId) return unavailable();
  if (stored.dispatchState === "closed") {
    return Object.freeze({ jobId: _jobId, state: "closed", receiptHash: null });
  }
  const staged = turn !== undefined ? _dependencies.staged : undefined;
  let grant;
  let startedAt: number;
  const alreadyClaimed = stored.dispatchState === "claimed";
  if (alreadyClaimed) {
    try {
      const recovered = await receipts.recover(_jobId, wallNow());
      if (recovered) return Object.freeze({ jobId: _jobId, state: "recorded", receiptHash: recovered.metadata.receiptHash });
    } catch { return unavailable(); }
    if (!staged || !stored.grant || stored.dispatchAt === null) {
      return Object.freeze({ jobId: _jobId, state: "already-claimed", receiptHash: null });
    }
    grant = stored.grant;
    startedAt = stored.dispatchAt;
    if (wallNow() < startedAt || wallNow() >= grant.executionExpiresAt) return unavailable();
  } else {
    if (turn) return unavailable();
    const beginStarted = monoNow();
    let reply: Awaited<ReturnType<typeof site.begin>>;
    try {
      reply = await site.begin(stored.job);
      assertBridgeProviderBudget(reply, monoNow() - beginStarted);
      await jobs.recordBegin(stored.job, reply.grant);
      assertBridgeProviderBudget(reply, monoNow() - beginStarted);
    } catch (error) {
      if (error instanceof BridgeBeginError && error.code === "insufficient-time") {
        try {
          const closed = await jobs.closeUnclaimed(stored.job, wallNow());
          return Object.freeze({ jobId: _jobId,
            state: closed.dispatchState === "closed" ? "closed" : "unavailable", receiptHash: null });
        } catch { return unavailable(); }
      }
      return unavailable();
    }

    let claimed: boolean;
    startedAt = wallNow();
    try { claimed = await jobs.claimDispatch(stored.job, reply.grant, startedAt); }
    catch { return unavailable(); }
    if (!claimed) return Object.freeze({ jobId: _jobId, state: "already-claimed", receiptHash: null });
    try { assertBridgeProviderBudget(reply, monoNow() - beginStarted); }
    catch { return unavailable(); }

    grant = reply.grant;
  }

  const progress = staged && turn !== undefined
    ? researchProgress(staged.bucket, _jobId, stored.requestHash, startedAt, turn, alreadyClaimed) : undefined;
  const dispatchedAt = monoNow();
  let outcome: BridgeProviderResponseOutcome | BridgeProviderErrorOutcome;
  try {
    const input = { role: stored.job.role, locale: stored.job.locale };
    const result = progress && staged ? await staged.research(input, progress) : await provider.research(input);
    outcome = { kind: "response", content: result.content, annotations: result.annotations,
      actualModel: result.actualModel, usage: result.usage, ...(result.searchStats && { searchStats: result.searchStats }) };
  } catch (error) {
    if (error instanceof StepSaved) throw error;
    if (error instanceof ProgressUnavailable) return unavailable();
    outcome = error instanceof ResearchProviderError
      ? { kind: "error", code: error.code, retryable: error.retryable, charged: error.charged,
        actualModel: error.actualModel, usage: error.usage,
        ...(error.searchStats && { searchStats: error.searchStats }),
        ...(error.draftFailure && { draftFailure: error.draftFailure }),
        ...(error.failureSkill && { failureSkill: error.failureSkill }),
        ...(error.billedMicros === undefined ? {} : { billedMicros: error.billedMicros }) }
      : { kind: "error", code: "unavailable", retryable: false, charged: "unknown",
        actualModel: null, usage: null };
  }
  let receipt;
  try {
    const producedAt = wallNow();
    receipt = parseBridgeProviderReceipt({ grant, producedAt,
      latencyMs: Math.ceil(Math.max(monoNow() - dispatchedAt, progress ? producedAt - startedAt : 0)), outcome });
    const saved = await receipts.save(receipt, wallNow());
    if (progress) await progress.clear().catch(() => { /* The bounded sweep also handles orphaned drafts. */ });
    return Object.freeze({ jobId: _jobId, state: "recorded", receiptHash: saved.metadata.receiptHash });
  } catch { return unavailable(); }
}
