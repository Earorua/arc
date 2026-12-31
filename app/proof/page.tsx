"use client";

import Link from "next/link";
import { ProofProfile } from "../components/proof/proof-profile";
import { ProofWorkspace } from "../components/proof/proof-workspace";
import { ProofContextReturn } from "../components/proof/proof-context-return";
import { WorkspaceShell } from "../components/workspace/workspace-shell";
import { ResearchPathPrompt } from "../components/workspace/research-path-prompt";
import { useArcState } from "../lib/use-arc-state";
import { usePlanningWorkspace } from "../lib/use-planning-workspace";
import { useProofLedger } from "../lib/use-proof-ledger";
import { proofSelectableDailyUnits, resolveWorkspacePresentation } from "../lib/workspace-presentation";
import { PlanningLoadBoundary, PlanningVersionBoundary } from "../components/workspace/planning-version-boundary";
import { authClient } from "../lib/auth-client";
import { AccountBoundary } from "../components/account/account-boundary";
import { WorkspaceHeader } from "../components/workspace/workspace-header";
import { useHydrated } from "../lib/use-hydrated";
import { setupHref } from "../lib/navigation-context";
import { useAccountLocation } from "../components/account/use-account-location";

export default function ProofPage() {
  const session = authClient.useSession();
  const hydrated = useHydrated();
  if (!hydrated || session.isPending || !session.data?.user) return <div className="workspace-shell">
    <WorkspaceHeader current="Proof" />
    <main id="main-content" tabIndex={-1} className="workspace-main"><AccountBoundary destination="/proof" title="Sign in to save proof of your work" description="Save your work to your account and track each revision as your skills grow.">{null}</AccountBoundary></main>
  </div>;
  return <SessionProofPage key={session.data.user.id} ownerKey={`user:${session.data.user.id}`} />;
}

function SessionProofPage({ ownerKey }: { ownerKey: string }) {
  const arc = useArcState();
  const planning = usePlanningWorkspace();
  if (arc.source === "restoring" || planning.source === "restoring") return <WorkspaceShell current="Proof" state={null} />;
  const confirmedMissing = planning.cloudGoalMissing && !planning.workspace && !planning.sourceContext
    && arc.source === "local" && arc.recovery === "none" && ["none", "unavailable"].includes(planning.recovery);
  if (confirmedMissing) return <EmptyAccountProof />;
  return <ProofGoalPage ownerKey={ownerKey} arc={arc} planning={planning} />;
}

function EmptyAccountProof() {
  const location = useAccountLocation();
  return <div className="workspace-shell">
    <WorkspaceHeader current="Proof" />
    <main id="main-content" tabIndex={-1} className="workspace-main">
      <p className="eyebrow">Your account · Proof</p>
      <h1>Proof</h1>
      <p className="lede">Create a learning path, then save work that supports your learning goals.</p>
      <ProofContextReturn />
      <Link className="primary-action" href={setupHref(location)}>Create a learning path →</Link>
    </main>
  </div>;
}

function ProofGoalPage({ ownerKey, arc, planning }: { ownerKey: string; arc: ReturnType<typeof useArcState>; planning: ReturnType<typeof usePlanningWorkspace> }) {
  const { state } = arc;
  const resolved = resolveWorkspacePresentation(planning, state !== null && arc.source === "local" && arc.recovery === "none");
  if (state === null) return <WorkspaceShell current="Proof" recovery={arc.recovery} source={arc.source} state={null} />;
  if (resolved.kind === "legacy" || resolved.kind === "adaptive" && planning.sourceContext?.reference.source !== "research") {
    return <ResearchPathPrompt current="Proof" arc={arc} planning={planning}><ProofContextReturn /></ResearchPathPrompt>;
  }
  if (resolved.kind !== "adaptive") return <WorkspaceShell current="Proof" sourceUnresolved recovery={arc.recovery} source={arc.source} state={state}>
    <ProofContextReturn />
    {resolved.kind === "unavailable" ? <PlanningVersionBoundary /> : <PlanningLoadBoundary loading={resolved.kind === "loading"} onRetry={planning.retry} />}
  </WorkspaceShell>;
  return <ResearchedProof key={resolved.workspace.goalId} ownerKey={ownerKey} arc={arc} planning={planning} resolved={resolved} />;
}

function ResearchedProof({ ownerKey, arc, planning, resolved }: {
  ownerKey: string;
  arc: ReturnType<typeof useArcState>;
  planning: ReturnType<typeof usePlanningWorkspace>;
  resolved: Extract<ReturnType<typeof resolveWorkspacePresentation>, { kind: "adaptive" }>;
}) {
  const { state } = arc;
  const { blueprint, workspace } = resolved;
  const proof = useProofLedger({ planningWorkspace: workspace, legacyProofs: [], skillIds: blueprint.skills.map(({ id }) => id) });

  return (
    <WorkspaceShell
      current="Proof"
      roleName={blueprint.name}
      migration={arc.migration}
      migrationState={arc.localMigrationState}
      onDismissMigration={arc.dismissMigration}
      onImport={arc.importLocal}
      onRetry={arc.retry}
      recovery={arc.recovery}
      source={arc.source}
      state={state}
      planningMigration={planning.migration}
      planningMigrationState={planning.source === "local" ? planning.workspace : null}
      onDismissPlanningMigration={planning.dismissMigration}
      onImportPlanning={planning.importLocal}
      planningRecovery={planning.recovery}
      planningState={workspace}
    >
      <section className="workspace-intro"><p className="eyebrow">Your work and skill evidence</p><h1>Proof</h1><p>Review your submitted work, add revisions, and choose who can see each item.</p></section>
      <ProofWorkspace
        ownerKey={ownerKey}
        planGoalId={workspace.goalId}
        profile={<ProofProfile projections={proof.projections} skills={blueprint.skills} />}
        canUpload={proof.source === "cloud"}
        createProof={proof.createProof}
        dailyUnits={proofSelectableDailyUnits(workspace)}
        projections={proof.projections}
        recovery={proof.recovery}
        retry={proof.retry}
        reviseProof={proof.reviseProof}
        setVisibility={proof.setVisibility}
        skills={blueprint.skills}
        source={proof.source}
        withdrawProof={proof.withdrawProof}
        workspace={proof.workspace}
      />
    </WorkspaceShell>
  );
}
