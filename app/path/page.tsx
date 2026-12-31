"use client";

import { useState } from "react";

import { ResearchPathPrompt } from "../components/workspace/research-path-prompt";
import { WorkspaceShell } from "../components/workspace/workspace-shell";
import { useArcState } from "../lib/use-arc-state";
import { usePlanningWorkspace } from "../lib/use-planning-workspace";
import { authClient } from "../lib/auth-client";
import { useHydrated } from "../lib/use-hydrated";
import { resolveWorkspacePresentation } from "../lib/workspace-presentation";
import { AdaptivePath } from "../components/workspace/adaptive-path";
import { PlanDiffReview } from "../components/workspace/plan-diff-review";
import { PlanningLoadBoundary, PlanningVersionBoundary } from "../components/workspace/planning-version-boundary";
import { AccountBoundary } from "../components/account/account-boundary";
import { WorkspaceHeader } from "../components/workspace/workspace-header";

export default function PathPage() {
  const session = authClient.useSession();
  const hydrated = useHydrated();
  if (!hydrated || session.isPending) return <WorkspaceShell current="Path" state={null} />;
  if (!session.data?.user) return <div className="workspace-shell"><WorkspaceHeader current="Path" /><main id="main-content" tabIndex={-1} className="workspace-main"><AccountBoundary destination="/path" title="A clear path to your next step" description="Sign in to view your goal, milestones, and current learning path.">{null}</AccountBoundary></main></div>;
  return <SessionPathPage key={session.data.user.id} />;
}

function SessionPathPage() {
  const arc = useArcState();
  const planning = usePlanningWorkspace();
  const [decisionMessage, setDecisionMessage] = useState<string | null>(null);
  const { state } = arc;

  if (state === null) return <WorkspaceShell current="Path" recovery={arc.recovery} source={arc.source} state={null} />;

  const resolved = resolveWorkspacePresentation(planning, arc.state !== null && arc.source === "local" && arc.recovery === "none");
  if (resolved.kind === "unavailable") return <WorkspaceShell sourceUnresolved current="Path" recovery={arc.recovery} source={arc.source} state={arc.state} planningRecovery={planning.recovery}>
    <PlanningVersionBoundary />
  </WorkspaceShell>;
  if (resolved.kind === "loading" || resolved.kind === "retry") return <WorkspaceShell sourceUnresolved current="Path" recovery={arc.recovery} source={arc.source} state={arc.state} planningRecovery={planning.recovery}>
    <PlanningLoadBoundary loading={resolved.kind === "loading"} onRetry={planning.retry} />
  </WorkspaceShell>;
  if (resolved.kind === "legacy" || planning.sourceContext?.reference.source !== "research") {
    return <ResearchPathPrompt current="Path" arc={arc} planning={planning} />;
  }
  const { workspace, blueprint, registry } = resolved;
  return <WorkspaceShell current="Path" roleName={blueprint.name} migration={arc.migration} migrationState={arc.localMigrationState} onDismissMigration={arc.dismissMigration} onImport={arc.importLocal} onRetry={arc.retry} recovery={arc.recovery} source={arc.source} state={arc.state} planningMigration={planning.migration} planningMigrationState={planning.source === "local" ? workspace : null} onDismissPlanningMigration={planning.dismissMigration} onImportPlanning={planning.importLocal} planningRecovery={planning.recovery} planningState={workspace}>
    <AdaptivePath blueprint={blueprint} registry={registry} workspace={workspace} />
    {decisionMessage && <p className="workspace-notice" role="status">{decisionMessage}</p>}
    {workspace.pendingPlanVersionId && <PlanDiffReview registry={registry} workspace={workspace} recovery={planning.recovery} onAccept={planning.accept} onDiscard={planning.discard} onSuccess={setDecisionMessage} />}
  </WorkspaceShell>;
}
