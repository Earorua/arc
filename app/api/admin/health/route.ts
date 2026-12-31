import { env } from "cloudflare:workers";
import { getD1 } from "../../../../db/d1";
import { D1AdminRepository } from "../../../server/admin/d1-admin-repository";
import {
  readAdminPolicy,
  readUnlimitedResearchAdmin,
  readResearchRuntimePolicy,
  type AdminEnvironment,
} from "../../../server/admin/policy";
import {
  adminHealthSnapshotSchema,
  type AdminRepository,
} from "../../../server/admin/repository";
import { requireArcUser, UnauthenticatedError, type ArcUser } from "../../../server/auth/session";
import { monthlyBudgetOptions } from "../../../server/research/monthly-allowance";
import { parseResearchBudgetEnvironment } from "../../../server/research/budget";
import { apiError, apiJson } from "../../../server/http/api-response";

export type AdminHealthRouteDependencies = {
  requireUser: (headers: Headers) => Promise<ArcUser>;
  environment: AdminEnvironment;
  isVerifiedAccount: (userId: string, email: string) => Promise<boolean>;
  repository: AdminRepository;
  createRequestId?: () => string;
};

export function createAdminHealthHandler(deps: AdminHealthRouteDependencies) {
  return async function GET(request: Request): Promise<Response> {
    const requestId = (deps.createRequestId ?? (() => crypto.randomUUID()))();
    try {
      const user = await deps.requireUser(request.headers);
      const email = user.email.trim().toLowerCase();
      const grant = readUnlimitedResearchAdmin(deps.environment);
      const pinned = grant?.email === email;
      if (!readAdminPolicy(deps.environment).allows(email) || (pinned && grant.userId !== user.id)
        || !await deps.isVerifiedAccount(user.id, email)) {
        return apiError("FORBIDDEN", "This Arc account cannot access operations.", 403, requestId);
      }
      const { monthlyAdmin, perAccount } = monthlyBudgetOptions(deps.environment);
      const health = adminHealthSnapshotSchema.parse(
        await deps.repository.getHealthSnapshot(
          parseResearchBudgetEnvironment(deps.environment), monthlyAdmin, perAccount ? user.id : undefined,
        ),
      );
      // Only the authenticated holder may see their individual monthly activity.
      const showPersonal = pinned && monthlyAdmin?.userId === user.id;
      if (health.researchBudget && !showPersonal) delete health.researchBudget.adminMonth;
      const effectiveHealth = adminHealthSnapshotSchema.parse({
        ...health,
        ai: {
          ...health.ai,
          enabled: health.ai.enabled && readResearchRuntimePolicy(deps.environment).enabled,
        },
      });
      return apiJson({ health: effectiveHealth, ...(pinned && { unlimitedDailyResearch: true }) }, requestId, {
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        return apiError("UNAUTHENTICATED", "Sign in to access Arc operations.", 401, requestId);
      }
      return apiError("INTERNAL", "Arc operations are temporarily unavailable.", 500, requestId);
    }
  };
}

function productionDependencies(): AdminHealthRouteDependencies {
  return {
    requireUser: (headers) => requireArcUser(headers),
    environment: env,
    isVerifiedAccount: async (userId, email) => Boolean(await getD1().prepare(
      "SELECT 1 FROM users WHERE id=?1 AND email_verified=1 AND lower(email)=?2",
    ).bind(userId, email).first()),
    repository: new D1AdminRepository(getD1()),
  };
}

export const dynamic = "force-dynamic";
export const GET = (request: Request) => createAdminHealthHandler(productionDependencies())(request);
