import type { PlanningSourceContext } from "../../app/contracts/planning";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";

// Keep the same role name and skill IDs as an old plan. Only the research
// provenance distinguishes this fixture from the retired sample.
export const researchedRole: PlanningSourceContext = {
  reference: {
    source: "research", researchRunId: "research-same-role", packageId: "package-same-role",
    blueprintId: flagshipBlueprint.id, blueprintVersion: flagshipBlueprint.version,
    registryId: flagshipUnitRegistry.id, registryVersion: flagshipUnitRegistry.version,
    configFingerprint: "same-role-config", contentFingerprint: "same-role-content",
  },
  blueprint: flagshipBlueprint,
  registry: flagshipUnitRegistry,
};
