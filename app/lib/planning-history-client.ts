import { z } from "zod";
import {
  historyChangeSchema, planningHistorySchema, savedWorkSchema, type HistoryChange, type HistoryView, type PlanningHistory, type SavedWork,
} from "../contracts/planning-history";
import { planningWorkspaceResponseSchema, type PlanningWorkspaceResponse } from "../contracts/planning-api";
import { readBoundedResponse } from "./planning-client";
import { ArcApiError } from "./cloud-client";

export interface PlanningHistoryClient {
  list(offset: number, signal?: AbortSignal, view?: HistoryView): Promise<PlanningHistory>;
  work?(goalId: string, offset: number, signal?: AbortSignal): Promise<SavedWork>;
  change?(change: HistoryChange, signal?: AbortSignal): Promise<void>;
  load(goalId: string, signal?: AbortSignal): Promise<PlanningWorkspaceResponse>;
}

async function read<T>(query: string, schema: z.ZodType<T>, signal?: AbortSignal, change?: HistoryChange): Promise<T> {
  const response = await fetch("/api/planning/history" + (query ? "?" + query : ""), {
    cache: "no-store", credentials: "include", signal,
    ...(change ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(historyChangeSchema.parse(change)),
    } : { method: "GET" }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArcApiError(response.status, response.status === 401 ? "UNAUTHENTICATED" : "HISTORY_UNAVAILABLE",
      "Saved learning history is unavailable.", "request-unavailable");
  }
  const value = await readBoundedResponse(response, signal);
  signal?.throwIfAborted();
  return schema.parse(JSON.parse(value));
}

export const planningHistoryClient: PlanningHistoryClient = {
  list: (offset, signal, view = "plans") => read(`view=${view}&offset=${offset}`, planningHistorySchema, signal),
  work: (goalId, offset, signal) => read(`work=${encodeURIComponent(goalId)}&offset=${offset}`, savedWorkSchema, signal),
  change: async (change, signal) => { await read("", z.object({ ok: z.literal(true) }), signal, change); },
  load: (goalId, signal) => read(`goal=${encodeURIComponent(goalId)}`, planningWorkspaceResponseSchema, signal),
};
