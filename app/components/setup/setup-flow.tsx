"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ResearchPlanningData } from "../../contracts/research";
import { claimGuestSetupDraft, clearSetupDrafts, legacyDraftSchema, readSetupDraft, writeSetupDraft, type LegacySetupDraft } from "./setup-draft";
import { setupStepNames, useSetupNavigation } from "./setup-navigation";
import { updatePageQuery } from "../../lib/use-page-query";

export type SetupSource = { source: "research"; researchRunId: string };
type Selection = { source: SetupSource; planningData: ResearchPlanningData };
type AdaptiveControls = Selection & { active: boolean; onBackToRole: () => void };
type ResearchControls = { role: string; onUseResearch: (runId: string, data: ResearchPlanningData) => void };

type SetupFlowProps = {
  renderAdaptive?: (controls: AdaptiveControls) => ReactNode;
  researchEligible?: boolean;
  researchRecoveryAvailable?: boolean;
  renderResearch?: (controls: ResearchControls) => ReactNode;
  onResearchActiveChange?: (active: boolean) => void;
  onRoleChange?: () => void;
  draftOwner?: string;
  recoveredResearch?: { runId: string; planningData: ResearchPlanningData } | null;
  syncUrl?: boolean;
  researchChecking?: boolean;
  onRetryResearchAvailability?: () => void;
};

export function SetupFlow(props: SetupFlowProps) {
  return <OwnedSetupFlow key={props.draftOwner ?? "ephemeral"} {...props} />;
}

function OwnedSetupFlow({ renderAdaptive, researchEligible = false, researchRecoveryAvailable = false, renderResearch,
  onResearchActiveChange, onRoleChange, draftOwner, recoveredResearch, syncUrl = false, researchChecking = false,
  onRetryResearchAvailability }: SetupFlowProps) {
  const [adaptiveSelected, setAdaptiveSelected] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const [customRole, setCustomRole] = useState("");
  const [draftReady, setDraftReady] = useState(!draftOwner);
  const [restored, setRestored] = useState(false);
  const [guestAvailable, setGuestAvailable] = useState(false);
  const [restoringSource, setRestoringSource] = useState<SetupSource | null>(null);
  const [draftError, setDraftError] = useState(false);

  const restore = (draft: LegacySetupDraft) => {
    // Old drafts can suggest a role, never a completed assessment or a sample course.
    setCustomRole(draft.customRole);
    setRestored(true);
    setSelection(null);
    setAdaptiveSelected(false);
    setRestoringSource(draft.source.source === "research" && draft.adaptiveStarted ? draft.source : null);
  };
  useEffect(() => {
    if (!draftOwner) return;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      const draft = readSetupDraft(draftOwner, "flow", legacyDraftSchema);
      if (draft) restore(draft);
      const guest = draftOwner !== "guest" && readSetupDraft("guest", "flow", legacyDraftSchema);
      setGuestAvailable(Boolean(guest && guest.customRole.trim() && guest.source.source !== "research"));
      setDraftReady(true);
    });
    return () => { current = false; };
  }, [draftOwner]);
  useEffect(() => {
    if (!restoringSource || recoveredResearch?.runId !== restoringSource.researchRunId) return;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      setSelection({ source: restoringSource, planningData: recoveredResearch.planningData });
      setAdaptiveSelected(true);
      setRestoringSource(null);
    });
    return () => { current = false; };
  }, [recoveredResearch, restoringSource]);
  useEffect(() => {
    if (!draftReady || restoringSource) return;
    const saved = writeSetupDraft(draftOwner, "flow", legacyDraftSchema, {
      step: 0, customRole, source: selection?.source ?? { source: "role" },
      adaptiveSelected, adaptiveStarted: Boolean(selection),
    });
    let current = true;
    queueMicrotask(() => { if (current) setDraftError(!saved); });
    return () => { current = false; };
  }, [draftReady, draftOwner, customRole, selection, adaptiveSelected, restoringSource]);

  const navigateStep = useSetupNavigation({ enabled: syncUrl, ready: draftReady && !restoringSource, active: !adaptiveSelected,
    currentStep: 0, maximumStep: selection ? 3 : 0, onNavigate: next => setAdaptiveSelected(next > 0 && Boolean(selection)),
  });
  const resetDraft = () => {
    clearSetupDrafts(draftOwner);
    navigateStep(0, true);
    setCustomRole(""); setSelection(null); setRestoringSource(null); setRestored(false);
  };
  const updateCustomRole = (value: string) => {
    setRestoringSource(null);
    onRoleChange?.();
    setSelection(null);
    setCustomRole(value);
  };
  useLayoutEffect(() => { onResearchActiveChange?.(!adaptiveSelected); }, [onResearchActiveChange, adaptiveSelected]);
  const useResearch = (researchRunId: string, planningData: ResearchPlanningData) => {
    if (!renderAdaptive) return;
    setSelection({ source: { source: "research", researchRunId }, planningData });
    setAdaptiveSelected(true); setRestoringSource(null);
    if (syncUrl) updatePageQuery({ step: "foundation" });
  };
  useEffect(() => {
    if (!adaptiveSelected) questionRef.current?.focus();
  }, [adaptiveSelected]);

  const role = customRole.trim();
  return <>
    {!adaptiveSelected && draftOwner && <div className="setup-draft-bar">
      {restored && <p>Your setup draft is restored. Continue where you left off or start again.</p>}
      {guestAvailable && <div><p>This device has a guest draft. You can choose to use it with your account.</p>
        <button className="text-action" type="button" onClick={() => {
          const draft = claimGuestSetupDraft(draftOwner);
          if (draft) { restore(draft); setGuestAvailable(false); onRoleChange?.(); }
        }}>Continue guest draft</button></div>}
      <details><summary>Draft options</summary><button className="text-action" type="button" onClick={resetDraft}>Restart setup</button><p>This clears only the setup draft. Saved plans and role research are kept.</p></details>
      {draftError && <p>Your draft could not be saved. Keep this page open until you finish setup.</p>}
    </div>}
    <section className="setup-flow" hidden={adaptiveSelected}>
      <p className="setup-progress">01 / 04</p>
      <ol className="setup-step-names" aria-label="Setup progress">{setupStepNames.map((name, index) => <li key={name} aria-current={index === 0 ? "step" : undefined}>{name}</li>)}</ol>
      <h1 ref={questionRef} tabIndex={-1}>What role or field do you want to learn?</h1>
      <label className="answer-field">Role or field
        <input aria-label="Custom role" onChange={event => updateCustomRole(event.target.value)}
          maxLength={160} placeholder="For example: Data Product Manager" value={customRole} />
      </label>
      <div className="setup-research-availability">
        {!researchEligible && <p role="status">{researchChecking ? "Checking role research availability…"
          : "Role research is temporarily unavailable, so a new path cannot be created yet. Your existing plan and learning records are saved."}</p>}
        {researchEligible && role.length < 2 && <p>Enter a new role name with at least 2 characters. Research it to continue.</p>}
        {role.length > 160 && <p role="alert">Shorten the role name to 160 characters or fewer.</p>}
        {!researchEligible && onRetryResearchAvailability && <div className="setup-actions">
          <button className="text-action" disabled={researchChecking} onClick={onRetryResearchAvailability} type="button">Check research availability again</button>
        </div>}
      </div>
      {renderResearch && (researchRecoveryAvailable || researchEligible && role.length >= 2) &&
        renderResearch({ role, onUseResearch: useResearch })}
    </section>
    {renderAdaptive && selection && <div key={selection.source.researchRunId} hidden={!adaptiveSelected}>
      {renderAdaptive({ ...selection, active: adaptiveSelected, onBackToRole: () => { setAdaptiveSelected(false); navigateStep(0); } })}
    </div>}
  </>;
}
