import { fireEvent, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { researchedRole } from "./research-context";
import ProofPage from "../../app/proof/page";
import StackPage from "../../app/stack/page";
import { createDemoState, mergeSetup, saveDemoState } from "../../app/lib/demo-store";
import PathPage from "../../app/path/page";
import TodayPage from "../../app/today/page";
import { PLANNING_SCHEMA_VERSION, planningWorkspaceSchema } from "../../app/contracts/planning";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";
import { buildLearningPaths } from "../../app/lib/planning/path-builder";
import { buildPlanVersion } from "../../app/lib/planning/scheduler";

const { usePlanningWorkspace } = vi.hoisted(() => ({ usePlanningWorkspace: vi.fn(() => ({ workspace: null, source: "local", migration: "none", recovery: "none", generate: vi.fn(), record: vi.fn(), accept: vi.fn(), discard: vi.fn(), importLocal: vi.fn(), dismissMigration: vi.fn(), retry: vi.fn() })) }));
vi.mock("../../app/lib/use-planning-workspace", () => ({ usePlanningWorkspace }));
vi.mock("../../app/lib/use-arc-state", async (original) => {
  const actual = await original<typeof import("../../app/lib/use-arc-state")>();
  return { ...actual, useArcState: () => actual.useArcState({ useSession: () => ({ data: null, isPending: false }) }) };
});
vi.mock("../../app/components/account/account-menu", () => ({ AccountMenu: () => <span>Account</span> }));
vi.mock("../../app/lib/use-proof-ledger", async (original) => {
  const actual = await original<typeof import("../../app/lib/use-proof-ledger")>();
  return { ...actual, useProofLedger: (options: Parameters<typeof actual.useProofLedger>[0]) => actual.useProofLedger({ ...options, useSession: () => ({ data: null, isPending: false }) }) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => window.location.pathname }));

vi.mock("../../app/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "local-owner", name: "Learner", email: "learner@example.test" } }, isPending: false }) },
}));

beforeEach(() => {
  window.localStorage.clear();
  usePlanningWorkspace.mockReset();
  usePlanningWorkspace.mockReturnValue({ workspace: null, source: "local", migration: "none", recovery: "none", generate: vi.fn(), record: vi.fn(), accept: vi.fn(), discard: vi.fn(), importLocal: vi.fn(), dismissMigration: vi.fn(), retry: vi.fn() });
});
afterEach(cleanup);

const customSetup = {
  roleId: "数据产品经理",
  level: "advanced" as const,
  weeklyMinutes: 90,
  targetWeeks: 10,
};

function adaptiveWorkspace() {
  const audit = { id: "audit-page", schemaVersion: PLANNING_SCHEMA_VERSION, blueprintId: flagshipBlueprint.id, blueprintVersion: flagshipBlueprint.version, answers: flagshipBlueprint.skills.map(({ id }) => ({ skillId: id, level: "unseen" as const, evidenceRefs: [] })), evidence: [], createdBy: "learner", inputFingerprint: "audit-page-fingerprint" };
  const availability = { id: "availability-page", schemaVersion: PLANNING_SCHEMA_VERSION, timeZone: "UTC", weekdays: { monday: 180, tuesday: 180, wednesday: 180, thursday: 180, friday: 180, saturday: 180, sunday: 180 }, exceptions: [], weeklyMinutes: 1260, inputFingerprint: "availability-page-fingerprint" };
  const target = { id: "target-page", schemaVersion: PLANNING_SCHEMA_VERSION, targetWeeks: 18, inputFingerprint: "target-page-fingerprint" };
  const path = buildLearningPaths({ blueprint: flagshipBlueprint, registry: flagshipUnitRegistry, audit, availability, target, planningDate: "2026-08-14" }).fullScope;
  const built = buildPlanVersion({ path, registry: flagshipUnitRegistry, availability, planningDate: "2026-08-14", generation: "initial", baseVersionId: null, replanReason: null, completedUnitIds: new Set() });
  return planningWorkspaceSchema.parse({ id: "workspace-page", goalId: "goal-page", revision: 0, lastSequence: 0, audit, availability, availabilityVersions: [availability], target, pathVersions: [path], planVersions: [built.plan], dailyUnits: built.dailyUnits, events: [], activePathVersionId: path.id, activePlanVersionId: built.plan.id, pendingPlanVersionId: null });
}

describe("personalized workspace state", () => {
  it.each([["Today", TodayPage], ["Path", PathPage]])("renders a researched role with the same name as the historical sample on %s", async (page, Page) => {
    const workspace = adaptiveWorkspace();
    const currentUtcDate = new Date().toISOString().slice(0, 10);
    saveDemoState(createDemoState());
    usePlanningWorkspace.mockReturnValue({ workspace, sourceContext: researchedRole, source: "cloud", migration: "none", recovery: "none", generate: vi.fn(), record: vi.fn(), accept: vi.fn(), discard: vi.fn(), importLocal: vi.fn(), dismissMigration: vi.fn(), retry: vi.fn() } as never);

    render(<Page />);

    if (page === "Today") {
      expect(await screen.findByText(`Today · ${currentUtcDate} · Main task 1 of 4`)).toBeInTheDocument();
      fireEvent.click(screen.getByText("View this week’s schedule"));
      expect(screen.getByRole("list", { name: "Seven-day learning schedule" })).toBeInTheDocument();
    } else {
      expect(await screen.findByRole("list", { name: "Learning phases" })).toBeInTheDocument();
    }
    expect(usePlanningWorkspace).toHaveBeenCalled();
  });

  it.each([["Today", TodayPage], ["Path", PathPage]])("protects device records and offers role research for a custom legacy goal on %s", async (_, Page) => {
    usePlanningWorkspace.mockClear();
    saveDemoState(mergeSetup(createDemoState(), customSetup));
    render(<Page />);
    expect(await screen.findByRole("link", { name: "Research a role" })).toBeInTheDocument();
    expect(screen.queryByTitle("数据产品经理 · 10 weeks")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/full-stack/i);
    expect(usePlanningWorkspace).toHaveBeenCalled();
  });

  it("keeps device-only role details out of a Stack account with no saved plan", async () => {
    saveDemoState(mergeSetup(createDemoState(), customSetup));
    render(<StackPage />);
    expect(await screen.findByText("Create a learning path to view the skills and sources saved to your account.")).toBeInTheDocument();
    expect(screen.queryByText("数据产品经理 · 10 weeks")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Web Platform" })).not.toBeInTheDocument();
    expect(usePlanningWorkspace).toHaveBeenCalled();
  });

  it("does not substitute example skills for an unresearched role on Proof", async () => {
    saveDemoState(mergeSetup(createDemoState(), customSetup));
    render(<ProofPage />);

    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.queryByText(/18 weeks/)).not.toBeInTheDocument();

    expect(await screen.findByRole("link", { name: "Research a role" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add proof/ })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/full-stack/i);
  });

  it("offers only Daily Units from the active plan when linking proof", async () => {
    const initial = adaptiveWorkspace();
    const replanned = {
      plan: {
        ...initial.planVersions[0]!, id: "plan-active-two", generation: "automatic" as const,
        baseVersionId: initial.activePlanVersionId, replanReason: "delayed" as const,
        inputFingerprint: "active-plan-two-fingerprint",
      },
      dailyUnits: initial.dailyUnits.map((unit) => ({ ...unit, planVersionId: "plan-active-two" })),
    };
    const workspace = planningWorkspaceSchema.parse({
      ...initial,
      planVersions: [...initial.planVersions, replanned.plan],
      dailyUnits: [...initial.dailyUnits, ...replanned.dailyUnits],
      activePlanVersionId: replanned.plan.id,
    });
    saveDemoState(createDemoState());
    usePlanningWorkspace.mockReturnValue({ workspace, sourceContext: researchedRole, source: "cloud", migration: "none", recovery: "none", generate: vi.fn(), record: vi.fn(), accept: vi.fn(), discard: vi.fn(), importLocal: vi.fn(), dismissMigration: vi.fn(), retry: vi.fn() } as never);

    render(<ProofPage />);

    const addProof = await screen.findByRole("button", { name: /Add proof/ });
    await waitFor(() => expect(addProof).toBeEnabled());
    fireEvent.click(addProof);
    const select = await screen.findByLabelText("Related learning unit");
    expect(within(select).getAllByRole("option")).toHaveLength(replanned.dailyUnits.length + 1);
    const firstUnit = replanned.dailyUnits[0]!;
    const labels = within(select).getAllByRole("option").map(option => option.textContent);
    expect(new Set(labels).size).toBe(labels.length);
    expect(within(select).getAllByRole("option", {
      name: `${firstUnit.scheduledDate} · Main task 1 of 4 · ${firstUnit.objective}`,
    })).toHaveLength(1);
  });
});
