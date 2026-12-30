import type { AdminAccessEnvironment } from "./access";
import {
  readResearchProductionConfiguration,
  type ResearchProductionEnvironment,
} from "../research/service-factory";

export { readAdminPolicy, readUnlimitedResearchAdmin, type AdminPolicy } from "./access";

export type AdminEnvironment = ResearchProductionEnvironment & AdminAccessEnvironment;

export function readResearchRuntimePolicy(
  environment: AdminEnvironment,
): Readonly<{ enabled: boolean }> {
  return { enabled: readResearchProductionConfiguration(environment) !== null };
}
