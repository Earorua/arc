import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodayPage from "../../app/today/page";
import { createDemoState, mergeSetup, saveDemoState } from "../../app/lib/demo-store";
import { flagshipRole } from "../../app/data/flagship-role";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
const { usePlanningWorkspace } = vi.hoisted(() => ({ usePlanningWorkspace: vi.fn(() => ({ workspace: null, source: "local", migration: "none", recovery: "none", generate: vi.fn(), record: vi.fn(), accept: vi.fn(), discard: vi.fn(), importLocal: vi.fn(), dismissMigration: vi.fn(), retry: vi.fn() })) }));
vi.mock("../../app/lib/use-planning-workspace", () => ({ usePlanningWorkspace }));
vi.mock("../../app/lib/use-arc-state", async (original) => {
  const actual = await original<typeof import("../../app/lib/use-arc-state")>();
  return { ...actual, useArcState: () => actual.useArcState({ useSession: () => ({ data: null, isPending: false }) }) };
});
vi.mock("../../app/components/account/account-menu", () => ({ AccountMenu: () => <span>Account</span> }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }), usePathname: () => window.location.pathname,
}));

vi.mock("../../app/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "local-owner", name: "Learner", email: "learner@example.test" } }, isPending: false }) },
}));

beforeEach(() => {
  window.localStorage.clear();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TodayPage", () => {
  it.each(["Data product manager", flagshipRole.id])("requires research for %s instead of exposing a sample lesson", async roleId => {
    saveDemoState(mergeSetup(createDemoState(), { roleId, level: "beginner", weeklyMinutes: 30, targetWeeks: 10 }));
    window.history.replaceState(null, "", "/today");
    const previous = { ...localStorage };
    render(<TodayPage />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(await screen.findByRole("link", { name: "Research a role" })).toHaveAttribute("href", "/setup?mode=create&returnTo=%2Ftoday");
    expect(screen.queryByText(flagshipRole.today.title)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete task" })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/full-stack|exceeding your weekly budget/i);
    expect({ ...localStorage }).toEqual(previous);
    expect(push).not.toHaveBeenCalled();
  });

  it("does not fall back to a legacy lesson when the adaptive catalogue version is unavailable", async () => {
    usePlanningWorkspace.mockReturnValue({
      workspace: null,
      source: "offline-cloud",
      migration: "none",
      recovery: "version-unavailable",
      generate: vi.fn(),
      record: vi.fn(),
      accept: vi.fn(),
      discard: vi.fn(),
      importLocal: vi.fn(),
      dismissMigration: vi.fn(),
      retry: vi.fn(),
    });

    render(<TodayPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("This plan is temporarily unavailable");
    expect(screen.getByRole("alert")).toHaveTextContent("Your plan and learning history are preserved");
    expect(screen.queryByText("45")).not.toBeInTheDocument();
  });

  it.each([
    ["restoring", "none"],
    ["offline-cloud", "unavailable"],
  ] as const)("does not expose legacy completion while adaptive cloud state is %s", async (source, recovery) => {
    const retry = vi.fn();
    usePlanningWorkspace.mockReturnValue({
      workspace: null,
      source,
      migration: "none",
      recovery,
      generate: vi.fn(),
      record: vi.fn(),
      accept: vi.fn(),
      discard: vi.fn(),
      importLocal: vi.fn(),
      dismissMigration: vi.fn(),
      retry,
    });

    render(<TodayPage />);

    expect(await screen.findByText(source === "restoring" ? "Loading your learning content…" : "Learning plan unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete task" })).not.toBeInTheDocument();
    expect(screen.queryByText("45")).not.toBeInTheDocument();
    if (source === "offline-cloud") {
      await userEvent.click(screen.getByRole("button", { name: /Reload plan/ }));
      expect(retry).toHaveBeenCalledTimes(1);
    }
  });
});
