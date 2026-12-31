import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import StackPage from "../../app/stack/page";
import ProofPage from "../../app/proof/page";
import { createDemoState } from "../../app/lib/demo-store";
import { offlinePlanningRequest } from "../offline-uat/planning-fixture";
import { PlanningService } from "../../app/server/planning/service";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";

const injected = vi.hoisted(() => ({ planning: vi.fn(), proof: vi.fn() }));
vi.mock("../../app/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: { user: { id: "owner" } }, isPending: false }) } }));
vi.mock("../../app/lib/use-arc-state", () => ({ useArcState: () => ({ state: createDemoState(), source: "cloud", recovery: "none" }) }));
vi.mock("../../app/lib/use-planning-workspace", () => ({ usePlanningWorkspace: injected.planning }));
vi.mock("../../app/lib/use-proof-ledger", () => ({ useProofLedger: injected.proof }));
vi.mock("../../app/components/account/account-menu", () => ({ AccountMenu: () => null }));
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

it.each([StackPage, ProofPage].flatMap(Page => ["legacy", "flagship"].map(source => ({ Page, source }))))(
  "requires role research on $Page.name for $source plans without loading sample skills", async ({ Page, source }) => {
    const service = new PlanningService({
      repository: {
        findActiveGoal: async () => ({ ownerId: "owner", goalId: "old" }), load: async () => null, findMutation: async () => null,
        saveGeneration: async c => ({ ...c, payload: c.result }), saveEvent: async c => ({ ...c, payload: c.result }),
      },
      intelligence: { getPublished: async () => flagshipBlueprint }, registry: flagshipUnitRegistry,
    });
    const plan = await service.generateResponse("owner", offlinePlanningRequest(flagshipBlueprint, undefined, "legacy-ui-fixture"));
    const destination = Page === StackPage ? "/stack?skill=testing" : "/proof?compose=1";
    window.history.replaceState(null, "", destination);
    injected.planning.mockReturnValue({ source: "cloud", recovery: "none",
      workspace: source === "flagship" ? plan.result.workspace : null,
      sourceContext: source === "flagship" ? plan.sourceContext : null });
    injected.proof.mockReturnValue({ projections: [], source: "cloud", recovery: "none", workspace: null });
    render(<Page />);
    expect(screen.getByRole("link", { name: "Research a role" })).toHaveAttribute("href", `/setup?mode=create&returnTo=${encodeURIComponent(destination)}`);
    expect(document.body).not.toHaveTextContent(/full-stack|web platform|typed service boundary/i);
    expect(injected.proof).not.toHaveBeenCalled();
  },
);
