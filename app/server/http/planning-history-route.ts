import { env } from "cloudflare:workers";
import { historyChangeSchema, historyIdSchema, historyOffsetSchema, historyViewSchema, planningHistorySchema, savedWorkSchema } from "../../contracts/planning-history";
import { planningWorkspaceResponseSchema } from "../../contracts/planning-api";
import { getD1 } from "../../../db/d1";
import { D1HistoryManager } from "../planning/history-manager";
import { D1PlanningHistoryReader } from "../planning/history-reader";
import { PlanningInvalidInputError, PlanningUnavailableError } from "../planning/service";
import { createProductionPlanningService, productionPlanningRouteDependencies, parseBody, runPlanningRoute, type PlanningRouteDependencies } from "./planning-route-factories";

type HistoryDependencies = Omit<PlanningRouteDependencies, "createService"> & {
  createService(): Pick<D1PlanningHistoryReader, "list" | "load"> & Partial<Pick<D1PlanningHistoryReader, "work">>;
};

export function createPlanningHistoryHandler(deps: HistoryDependencies) {
  return (request: Request) => runPlanningRoute(request, deps,
    { route: "/api/planning/history", scope: "planning:read", limit: 120, windowSeconds: 60 }, async (service, ownerId) => {
      const query = new URL(request.url).searchParams;
      if ([...query.keys()].some(key => !["goal", "work", "offset", "view"].includes(key) || query.getAll(key).length !== 1)
        || (query.has("goal") && query.size !== 1)
        || (query.has("work") && query.has("view"))) throw new PlanningInvalidInputError();
      if (query.has("goal")) {
        const goal = historyIdSchema.safeParse(query.get("goal"));
        if (!goal.success) throw new PlanningInvalidInputError();
        const result = planningWorkspaceResponseSchema.safeParse(await service.load(ownerId, goal.data));
        if (!result.success) throw new PlanningUnavailableError();
        return { body: result.data };
      }
      const rawOffset = query.get("offset") ?? "0";
      if (!/^(0|[1-9][0-9]*)$/.test(rawOffset)) throw new PlanningInvalidInputError();
      const offset = historyOffsetSchema.safeParse(Number(rawOffset));
      if (!offset.success) throw new PlanningInvalidInputError();
      if (query.has("work")) {
        const goal = historyIdSchema.parse(query.get("work"));
        if (!service.work) throw new PlanningUnavailableError();
        const work = savedWorkSchema.safeParse(await service.work(ownerId, goal, offset.data));
        if (!work.success) throw new PlanningUnavailableError();
        return { body: work.data };
      }
      const result = planningHistorySchema.safeParse(query.has("view")
        ? await service.list(ownerId, offset.data, historyViewSchema.parse(query.get("view")))
        : await service.list(ownerId, offset.data));
      if (!result.success) throw new PlanningUnavailableError();
      return { body: result.data };
    });
}

type ChangeDependencies = Omit<PlanningRouteDependencies, "createService"> & {
  configuredOrigin(): string | null;
  createService(): Pick<D1HistoryManager, "change">;
};

export function createHistoryChangeHandler(deps: ChangeDependencies) {
  return (request: Request) => runPlanningRoute(request, deps,
    { route: "/api/planning/history", scope: "planning:history-write", limit: 30, windowSeconds: 60 }, async (service, ownerId) => {
      const url = new URL(request.url);
      const site = request.headers.get("sec-fetch-site");
      const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (request.method !== "POST" || url.search || type !== "application/json"
        || url.origin !== deps.configuredOrigin() || request.headers.get("origin") !== url.origin
        || (site !== null && site !== "same-origin")) throw new PlanningInvalidInputError();
      const change = await parseBody(request, historyChangeSchema, 32 * 1024);
      await service.change(ownerId, change);
      return { body: { ok: true }, counters: { writes: "goals" in change ? change.goals.length : 1 } };
    });
}

export const productionHistoryChangeDependencies: ChangeDependencies = {
  ...productionPlanningRouteDependencies,
  configuredOrigin: () => {
    try { return new URL(String((env as { BETTER_AUTH_URL?: string }).BETTER_AUTH_URL)).origin; }
    catch { return null; }
  },
  createService: () => new D1HistoryManager(getD1(), new D1PlanningHistoryReader(getD1(), createProductionPlanningService())),
};

export const productionPlanningHistoryDependencies: HistoryDependencies = {
  ...productionPlanningRouteDependencies,
  createService: () => new D1PlanningHistoryReader(getD1(), createProductionPlanningService()),
};
