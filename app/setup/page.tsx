"use client";

import Link from "next/link";
import { ArcHomeLink } from "../components/brand/arc-home-link";
import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SetupFlow, type SetupSource } from "../components/setup/setup-flow";
import { RoleResearchPanel } from "../components/setup/role-research-panel";
import { TimeEditFlow } from "../components/setup/time-edit-flow";
import { legacyDraftSchema, firstCreationAttemptSchema, readPendingCreation, activationAttemptSchema, goalAttemptSchema, readSetupDraft, writeSetupDraft } from "../components/setup/setup-draft";
import { AdaptiveSetupFlow } from "../components/setup/adaptive-setup-flow";
import { CloudStatus } from "../components/sync/cloud-status";
import type { GeneratePlanningRequest } from "../contracts/planning-api";
import { useArcState, type ArcStateController } from "../lib/use-arc-state";
import { usePlanningWorkspace } from "../lib/use-planning-workspace";
import { arcCloudClient } from "../lib/cloud-client";
import { authClient } from "../lib/auth-client";
import { useHydrated } from "../lib/use-hydrated";
import { useResearchEligibility } from "../lib/use-research-eligibility";
import { useRoleResearch, type RoleResearchController } from "../lib/use-role-research";
import type { ResearchPlanningData } from "../contracts/research";
import { safeReturnTo, signInHref } from "../lib/navigation-context";
import { usePageQuery } from "../lib/use-page-query";

type BasicGoal = { goalId: string };
type RenderSetup = (previous?: BasicGoal) => React.ReactNode;

function AdaptiveSetupConnector({ previous, navigate, onBackToRole, active, saveCommonRole, source, planningData, draftOwner }: { previous?: BasicGoal; draftOwner: string; navigate: (path: string) => void; onBackToRole: () => void; active: boolean; saveCommonRole: (request: GeneratePlanningRequest, roleId: string, signal: AbortSignal) => Promise<boolean>; source: SetupSource; planningData: ResearchPlanningData }) {
  const planning = usePlanningWorkspace({ cloudOnly: true });
  const [sourceChanged, setSourceChanged] = useState(false);
  const connected = useRef(false);
  const epoch = useRef(0);
  const saveCancellation = useRef<AbortController | null>(null);
  const newGoalAttempt = useRef<ReturnType<typeof goalAttemptSchema.parse> | null>(null);
  const sourceKey = source.researchRunId;
  useLayoutEffect(() => {
    const cancellation = new AbortController();
    saveCancellation.current = cancellation;
    connected.current = active; epoch.current += 1;
    return () => { cancellation.abort(); connected.current = false; epoch.current += 1; };
  }, [active, sourceKey]);
  const { blueprint, registry } = planningData;
  const firstCreation = readPendingCreation(draftOwner);
  const pendingFirstSource = firstCreation && JSON.stringify(firstCreation.source) === JSON.stringify(source);
  const attemptKey = `goal-attempt:${sourceKey}`;
  const savedAttempt = readSetupDraft(draftOwner, attemptKey, goalAttemptSchema);
  // A lost response can leave a new adaptive workspace in place on refresh.
  // Only replay the original mutation in that case, never replace it a second time.
  const retryBasic = !previous && savedAttempt?.previousKind === "basic";
  const createsNewGoal = !pendingFirstSource && (Boolean(previous) || retryBasic ||
    planning.workspace !== null);
  if (sourceChanged) return <section className="setup-flow"><h1>Your current goal has changed</h1><p>This unfinished draft belongs to another goal. Return to your current path; this draft will stay separate.</p><Link className="text-action" href="/path">View current path <span aria-hidden="true">→</span></Link></section>;
  const generate = async (request: GeneratePlanningRequest) => {
    if (!connected.current) return false;
    const started = epoch.current;
    const signal = saveCancellation.current?.signal;
    if (!signal || signal.aborted) return false;
    const pendingFirst = readPendingCreation(draftOwner);
    if (pendingFirst?.phase === "generate" && pendingFirst.mutationId === request.mutationId
      && JSON.stringify(pendingFirst.source) === JSON.stringify(source)) {
      const currentGoal = await arcCloudClient.loadWorkspace(signal);
      if (signal.aborted || !connected.current || started !== epoch.current) return false;
      if (!pendingFirst.goalId || currentGoal?.activeGoalId !== pendingFirst.goalId) { setSourceChanged(true); return false; }
      if (planning.source !== "cloud") await planning.retry(signal);
      if (signal.aborted || !connected.current || started !== epoch.current) return false;
      return planning.generate(request);
    }
    if (!newGoalAttempt.current) newGoalAttempt.current = readSetupDraft(draftOwner, attemptKey, goalAttemptSchema);
    if (createsNewGoal || (newGoalAttempt.current !== null && newGoalAttempt.current.mutationId === request.mutationId)) {
      if (newGoalAttempt.current?.mutationId !== request.mutationId) {
        const previousGoalId = previous ? previous.goalId : planning.workspace?.goalId;
        if (!previousGoalId || retryBasic) { setSourceChanged(true); return false; }
        newGoalAttempt.current = { mutationId: request.mutationId, previousGoalId, ...(previous && { previousKind: "basic" as const }) };
        writeSetupDraft(draftOwner, attemptKey, goalAttemptSchema, newGoalAttempt.current);
      }
      const { previousGoalId, previousKind } = newGoalAttempt.current;
      if (previous && (previousKind !== "basic" || previousGoalId !== previous.goalId)) {
        setSourceChanged(true);
        return false;
      }
      // Restore connectivity after an ambiguous response, retaining the original
      // mutation and previous goal so a retry can only replay that same save.
      if (planning.source !== "cloud") await planning.retry(signal);
      if (signal.aborted || !connected.current || started !== epoch.current) return false;
      return planning.generate({ ...request, source, newGoal: { previousGoalId, ...(previousKind && { previousKind }) } });
    }
    if (!await planning.preflightCurrentSetup(signal)) return false;
    if (signal.aborted || !connected.current || started !== epoch.current) return false;
    if (!await saveCommonRole(request, blueprint.name, signal)) return false;
    if (!connected.current || started !== epoch.current) return false;
    await planning.retry(signal);
    if (signal.aborted || !connected.current || started !== epoch.current) return false;
    return planning.generate(request);
  };
  return <AdaptiveSetupFlow
    syncUrl
    blueprint={blueprint}
    source={source}
    draftOwner={draftOwner}
    lockedGeneration={Boolean(pendingFirstSource)}
    createMutationId={() => `mutation-setup-${Date.now().toString(36)}-${crypto.randomUUID()}`}
    generate={generate}
    navigate={navigate}
    now={() => new Date()}
    onBackToRole={onBackToRole}
    active={active}
    savesToAccount
    createsNewGoal={createsNewGoal}
    registry={registry}
    timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"}
  />;
}

export default function SetupPage() {
  const session = authClient.useSession();
  const hydrated = useHydrated();
  const pending = !hydrated || session.isPending;
  const userId = pending ? null : session.data?.user.id ?? null;
  const [researchActive, setResearchActive] = useState(true);
  // A fresh fetch function retriggers the existing owner-bound, abortable check.
  const [eligibilityFetch, setEligibilityFetch] = useState(() => (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const eligibility = useResearchEligibility({ userId, fetch: eligibilityFetch });
  // Keep owner-bound controllers connected across account changes so their
  // reviewed cleanup clears recovery identity; remount only editable page state.
  const research = useRoleResearch({ userId, eligible: eligibility.eligible, active: researchActive });
  if (pending) return <main className="setup-page" id="main-content" tabIndex={-1}><p role="status">Checking your account…</p></main>;
  return <SessionSetupPage key={session.isPending ? "pending" : userId ?? "guest"} userId={userId}
    research={research} eligible={eligibility.eligible} researchChecking={userId !== null && eligibility.resolved === false}
    onRetryResearchAvailability={() => setEligibilityFetch(() => (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))}
    onResearchActiveChange={setResearchActive} />;
}

function GuestRegistration({ destination }: { destination: string }) {
  const signIn = signInHref(destination);
  const [role, setRole] = useState(() => readSetupDraft("guest", "flow", legacyDraftSchema)?.customRole ?? "");
  const [failed, setFailed] = useState(false);
  return <section className="setup-flow setup-registration">
    <h1>Create an account to start your path</h1>
    <p>Sign up to research a role, assess your skills and save your learning progress.</p>
    <label className="answer-field">Role or field (optional)
      <input aria-label="Custom role" value={role} maxLength={160} placeholder="For example: Data Product Manager"
        onChange={event => {
          const value = event.target.value;
          setRole(value);
          setFailed(!writeSetupDraft("guest", "flow", legacyDraftSchema, {
            step: 0, customRole: value, source: { source: "role" }, adaptiveSelected: false, adaptiveStarted: false,
          }));
        }} />
    </label>
    {failed ? <p role="alert">This browser could not save your draft. Enter your role again after signing in.</p>
      : role.trim() && <p>After signing in, choose “Continue guest draft” to use this role.</p>}
    <div className="setup-actions">
      <Link className="setup-next" href={signIn + "&signup=1"}>Create account</Link>
      <Link className="text-action" href={signIn}>Sign in</Link>
    </div>
  </section>;
}

function SessionSetupPage({ userId, research, eligible, researchChecking, onRetryResearchAvailability, onResearchActiveChange }: {
  userId: string | null; research: RoleResearchController; eligible: boolean; researchChecking: boolean; onRetryResearchAvailability: () => void; onResearchActiveChange: (active: boolean) => void;
}) {
  const router = useRouter();
  const query = usePageQuery();
  const requestedReturn = query.get("returnTo");
  const returnTo = requestedReturn && safeReturnTo(requestedReturn) === requestedReturn ? requestedReturn : null;
  const completionHref = `/path?created=1${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  const editingTime = query.get("mode") === "edit" && query.get("section") === "time";
  const destination = (editingTime ? "/setup?mode=edit&section=time" : "/setup?mode=create")
    + (returnTo ? "&returnTo=" + encodeURIComponent(returnTo) : "");
  const draftOwner = userId ? `user:${userId}` : "guest";
  const arc = useArcState();
  const [creationStartedHere, setCreationStartedHere] = useState(false);
  const setupActivation = useRef<{ key: string; id: string } | null>(null);
  const saveCommonRole = async (request: GeneratePlanningRequest, roleId: string, signal: AbortSignal) => {
    if (signal.aborted || !userId || !("source" in request) || request.source.source !== "research") return false;
    const setup = {
      roleId,
      level: arc.state?.setup.level ?? "beginner",
      weeklyMinutes: request.availability.weeklyMinutes,
      targetWeeks: request.target.targetWeeks,
    };
    const source: SetupSource = request.source;
    const key = JSON.stringify({ owner: userId, source, setup });
    if (!setupActivation.current) setupActivation.current = readSetupDraft(draftOwner, "activation", activationAttemptSchema);
    if (setupActivation.current?.key !== key) setupActivation.current = { key, id: `current-setup-${crypto.randomUUID()}` };
    writeSetupDraft(draftOwner, "activation", activationAttemptSchema, setupActivation.current);
    setCreationStartedHere(true);
    const attempt = { mutationId: request.mutationId, activationId: setupActivation.current.id, source, setup, phase: "activation" as const };
    writeSetupDraft(draftOwner, "first-creation", firstCreationAttemptSchema, attempt);
    try {
      // Always replay the create-only import receipt. The ordinary setup update
      // path can edit an existing legacy goal, so it cannot authorize this retry.
      const result = await arcCloudClient.importLocal({ setup, completedUnitIds: [], proofs: [] }, "reject", attempt.activationId, signal, "research-setup", null, source.researchRunId);
      if (signal.aborted || result.migrationId !== attempt.activationId || !["imported", "already-imported"].includes(result.status)
        || !result.activeGoalId || result.importedCompletionCount !== 0 || result.importedProofCount !== 0 || result.availableResolutions.length !== 0) return false;
      const snapshot = await arcCloudClient.loadWorkspace(signal);
      if (signal.aborted || !snapshot || snapshot.activeGoalId !== result.activeGoalId
        || JSON.stringify(snapshot.state.setup) !== JSON.stringify(setup)
        || snapshot.state.completedUnitIds.length !== 0 || snapshot.state.proofs.length !== 0) return false;
      writeSetupDraft(draftOwner, "first-creation", firstCreationAttemptSchema, { ...attempt, goalId: result.activeGoalId, phase: "generate" });
      return true;
    } catch { return false; }
  };

  return (
    <main className="setup-page" id="main-content" tabIndex={-1}>
      <header className="setup-page-header">
        <ArcHomeLink className="setup-wordmark" />
        <Link className="setup-route-back" href={userId ? "/path" : "/"}><span aria-hidden="true">←</span> {userId ? "Back to your path" : "Back to home"}</Link>
      </header>
      {!userId ? <GuestRegistration destination={destination} />
        : editingTime ? <TimeEditFlow arc={arc} draftOwner={draftOwner} signedIn onResearchActiveChange={onResearchActiveChange} />
        : <CurrentGoalCreationGuard arc={arc} draftOwner={draftOwner} creationStartedHere={creationStartedHere} render={previous =>
          <SetupFlow syncUrl researchChecking={researchChecking} onRetryResearchAvailability={onRetryResearchAvailability} draftOwner={draftOwner}
            recoveredResearch={research.run && research.planningData ? { runId: research.run.id, planningData: research.planningData } : null}
            researchEligible={eligible} researchRecoveryAvailable={research.restoring || research.run !== null || research.error !== null || research.recoveryUncertain || research.replacementPending}
            onResearchActiveChange={onResearchActiveChange} onRoleChange={research.reset}
            renderResearch={({ role, onUseResearch }) => <RoleResearchPanel controller={research} role={role} eligible={eligible}
              onStart={() => void research.start({ role, locale: "en-US" })}
              onUse={runId => { if (research.planningData) onUseResearch(runId, research.planningData); }} />}
            renderAdaptive={({ active, onBackToRole, source, planningData }) =>
              <AdaptiveSetupConnector previous={previous} draftOwner={draftOwner}
                active={active} navigate={path => router.push(path === "/path?created=1" ? completionHref : path)}
                onBackToRole={onBackToRole} saveCommonRole={saveCommonRole} source={source} planningData={planningData} />} />} />}
      {arc.recovery === "session-expired" && <CloudStatus kind="session-expired" />}
    </main>
  );
}

type GuardProps = { arc: ArcStateController; draftOwner: string; creationStartedHere: boolean; render: RenderSetup };
function CurrentGoalCreationGuard({ arc, draftOwner, creationStartedHere, render }: GuardProps) {
  const planning = usePlanningWorkspace({ cloudOnly: true });
  if (planning.source === "restoring" || arc.source === "restoring") return <p role="status">Loading your current plan…</p>;
  const pendingCreation = readPendingCreation(draftOwner);
  const canRecoverCreation = creationStartedHere || pendingCreation !== null;
  const confirmedMissing = planning.cloudGoalMissing && !planning.workspace && !planning.sourceContext;
  const lookupFailed = arc.source === "offline-cloud" ||
    (!confirmedMissing && (planning.source === "offline-cloud" || (planning.recovery && planning.recovery !== "none")));
  if (!canRecoverCreation && (lookupFailed || (arc.source === "cloud" && (confirmedMissing || !arc.activeGoalId)))) {
    return <section className="setup-flow">
      <h1>Create a new learning goal</h1>
      <p role="alert">Your current plan could not be confirmed. Reload it to continue.</p>
      <div className="setup-completion-links">
        <button className="text-action" type="button" onClick={() => void Promise.all([arc.retry(), planning.retry()])}>Reload plan</button>
        <Link className="text-action" href="/path">View current path <span aria-hidden="true">→</span></Link>
      </div>
    </section>;
  }
  const basic = !planning.workspace && !canRecoverCreation && arc.source === "cloud" && arc.activeGoalId;
  if (basic || (planning.workspace && !canRecoverCreation)) {
    const display = basic && arc.state?.setup.roleId !== "ai-native-full-stack-engineer" ? arc.state?.setup.roleId : null;
    return <>
      <aside className="setup-create-notice setup-archive-notice" aria-label="Current learning goal">
        <h2>Create a new path</h2>
        <p>Once your new path is ready, Arc will archive {display ? <strong><bdi>{display}</bdi></strong> : "your current goal"}
          {" "}and keep your progress and proofs in plan history.</p>
        <nav className="setup-completion-links" aria-label="Current path actions">
          {!basic && planning.sourceContext?.reference.source === "research" ? <>
            <Link className="text-action" href="/path">View current path <span aria-hidden="true">→</span></Link>
            <Link className="text-action" href="/today">Start today&apos;s task <span aria-hidden="true">→</span></Link>
          </> : <>
            <Link className="text-action" href="/history">Plan history <span aria-hidden="true">→</span></Link>
            <Link className="text-action" href="/history?view=work">Saved work <span aria-hidden="true">→</span></Link>
          </>}
        </nav>
      </aside>
      {render(basic ? { goalId: basic } : undefined)}
    </>;
  }
  return <>{render()}</>;
}
