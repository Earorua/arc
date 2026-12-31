"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ArcStateController } from "../../lib/use-arc-state";
import type { PlanningWorkspaceController } from "../../lib/use-planning-workspace";
import { setupHref } from "../../lib/navigation-context";
import { useAccountLocation } from "../account/use-account-location";
import { WorkspaceShell } from "./workspace-shell";

export function ResearchPathPrompt({ current, arc, planning, children }: {
  current: "Path" | "Today" | "Stack" | "Proof";
  arc: ArcStateController;
  planning: PlanningWorkspaceController;
  children?: ReactNode;
}) {
  const location = useAccountLocation();
  return <WorkspaceShell current={current} sourceUnresolved state={arc.state} source={arc.source}
    recovery={arc.recovery} onRetry={arc.retry} migration={arc.migration}
    migrationState={arc.localMigrationState} onImport={arc.importLocal} onDismissMigration={arc.dismissMigration}
    planningMigration={planning.migration} planningMigrationState={planning.source === "local" ? planning.workspace : null}
    onImportPlanning={planning.importLocal} onDismissPlanningMigration={planning.dismissMigration}
    planningRecovery={planning.recovery}>
    {children}
    <section className="workspace-intro">
      <h1>Research a role to create your path</h1>
      <p>Choose a role to get tasks and resources based on its requirements. Your existing learning records stay saved.</p>
      <div className="path-primary-actions">
        <Link className="primary-link" href={current === "Path" ? "/setup?mode=create" : setupHref(location)}>Research a role</Link>
        <Link href="/history">Plan history</Link>
      </div>
    </section>
  </WorkspaceShell>;
}
