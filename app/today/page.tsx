"use client";

import { ResearchPathPrompt } from "../components/workspace/research-path-prompt";
import { WorkspaceShell } from "../components/workspace/workspace-shell";
import { useArcState } from "../lib/use-arc-state";
import { usePlanningWorkspace } from "../lib/use-planning-workspace";
import { authClient } from "../lib/auth-client";
import { useHydrated } from "../lib/use-hydrated";
import { resolveWorkspacePresentation } from "../lib/workspace-presentation";
import { AdaptiveTodaySession } from "../components/today/adaptive-today-session";
import { PlanningLoadBoundary, PlanningVersionBoundary } from "../components/workspace/planning-version-boundary";
import { AccountBoundary } from "../components/account/account-boundary";
import { WorkspaceHeader } from "../components/workspace/workspace-header";

export default function TodayPage() {
  const session = authClient.useSession();
  const hydrated = useHydrated();
  if (!hydrated || session.isPending) return <WorkspaceShell current="Today" state={null} />;
  if (!session.data?.user) return <div className="workspace-shell"><WorkspaceHeader current="Today" /><main id="main-content" tabIndex={-1} className="workspace-main"><AccountBoundary destination="/today" title="Start with one task today" description="Sign in to continue your tasks, learning steps, and portfolio.">{null}</AccountBoundary></main></div>;
  return <SessionTodayPage key={session.data.user.id} />;
}

function SessionTodayPage() {
  const arc = useArcState();
  const planning = usePlanningWorkspace();
  const { state } = arc;

  if (state === null) return <WorkspaceShell current="Today" recovery={arc.recovery} source={arc.source} state={null} />;

  const resolved = resolveWorkspacePresentation(planning, arc.state !== null && arc.source === "local" && arc.recovery === "none");
  if (resolved.kind === "unavailable") return <WorkspaceShell sourceUnresolved current="Today" recovery={arc.recovery} source={arc.source} state={arc.state} planningRecovery={planning.recovery}>
    <PlanningVersionBoundary />
  </WorkspaceShell>;
  if (resolved.kind === "loading" || resolved.kind === "retry") return <WorkspaceShell sourceUnresolved current="Today" recovery={arc.recovery} source={arc.source} state={arc.state} planningRecovery={planning.recovery}>
    <PlanningLoadBoundary loading={resolved.kind === "loading"} onRetry={planning.retry} />
  </WorkspaceShell>;
  if (resolved.kind === "legacy" || planning.sourceContext?.reference.source !== "research") {
    return <ResearchPathPrompt current="Today" arc={arc} planning={planning} />;
  }
  const { workspace, blueprint, registry } = resolved;
  return <WorkspaceShell current="Today" roleName={blueprint.name} migration={arc.migration} migrationState={arc.localMigrationState} onDismissMigration={arc.dismissMigration} onImport={arc.importLocal} onRetry={arc.retry} recovery={arc.recovery} source={arc.source} state={arc.state} planningMigration={planning.migration} planningMigrationState={planning.source === "local" ? workspace : null} onDismissPlanningMigration={planning.dismissMigration} onImportPlanning={planning.importLocal} planningRecovery={planning.recovery} planningState={workspace}>
    <AdaptiveTodaySession blueprint={blueprint} registry={registry} accept={planning.accept} discard={planning.discard} record={planning.record} recovery={planning.recovery} workspace={workspace} />
  </WorkspaceShell>;
}
