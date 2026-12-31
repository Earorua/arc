import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";
import { D1PlanningRepository } from "../../app/server/planning/d1-planning-repository";
import { PlanningService } from "../../app/server/planning/service";
import { offlinePlanningRequest } from "../offline-uat/planning-fixture";
import { PlanningSourceResolver } from "../../app/server/planning/source-resolver";
import { D1PlanningReplayPackageReader, D1ResearchRepository } from "../../app/server/research/d1-repository";
import { validateResearchCandidate } from "../../app/server/research/package-validator";
import { validAnnotations, validResearchCandidate } from "../fixtures/research/valid-candidate";

const validation = validateResearchCandidate(validResearchCandidate, validAnnotations, {
  packageId: "research-package-basic", blueprintVersion: "2026.08.1", registryVersion: "2026.08.2",
  templateVersion: "2026.08.3", promptVersion: "research-prompt-v1", inputSchemaVersion: "research-input-v1",
  outputSchemaVersion: "research-output-v1", qualityVersion: "research-quality-v1",
  modelConfigVersion: "research-model-v1", observedAt: "2026-09-01", expiresAt: "2026-09-30",
});
if (!validation.ready) throw new Error("Expected validated research fixture");
const { blueprint } = validation.package;

export async function seedResearchPlanning(d1: D1Database, ownerId: string) {
  const now = () => new Date("2026-09-05T00:00:00Z");
  const research = new D1ResearchRepository(d1, { now: () => now().getTime() });
  const { run } = await research.createOrReplay({
    ownerId, requestId: "request-basic", mutationId: "mutation-research-basic",
    rawRole: blueprint.name, normalizedRoleKey: "data-product-manager", locale: "en-US",
    inputFingerprint: "input-basic", configFingerprint: "config-basic", activeExpiresAt: now().getTime() + 60_000,
  });
  await research.transition({ id: run.id, ownerId, expectedVersion: 0, from: "queued", to: "researching" });
  await research.transition({ id: run.id, ownerId, expectedVersion: 1, from: "researching", to: "validating" });
  await research.saveValidation({ id: run.id, ownerId, expectedVersion: 2, result: validation,
    normalizedRoleKey: "data-product-manager", locale: "en-US", configFingerprint: "config-basic" });
  const sourceResolver = new PlanningSourceResolver({
    intelligence: { getPublished: async () => flagshipBlueprint }, flagshipRegistry: flagshipUnitRegistry,
    researchRepository: research, replayPackageReader: new D1PlanningReplayPackageReader(d1),
  });
  const repository = new D1PlanningRepository(d1, { sourceResolver, now });
  const service = new PlanningService({ repository, sourceResolver, now });
  const request = { ...offlinePlanningRequest(blueprint, { source: "research", researchRunId: run.id }), planningDate: "2026-09-05" };
  return { service, repository, request, blueprint, researchRunId: run.id };
}
