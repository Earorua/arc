import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SetupPage from "../../app/setup/page";
import { flagshipRole } from "../../app/data/flagship-role";
import { completeDemoUnit, createDemoState, loadDemoState, saveDemoState } from "../../app/lib/demo-store";
import { legacyDraftSchema, readSetupDraft } from "../../app/components/setup/setup-draft";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../../app/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: null, isPending: false }) },
}));

beforeEach(() => {
  window.history.replaceState(null, "", "/setup");
  window.localStorage.clear();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("Guest setup", () => {
  it.each(["/setup", "/setup?mode=create&step=confirm"])("offers registration and sign-in, with no sample or local plan creation at %s", async url => {
    window.history.replaceState(null, "", url);
    const existing = completeDemoUnit(createDemoState(), flagshipRole.today);
    saveDemoState(existing);
    render(<SetupPage />);
    expect(await screen.findByRole("link", { name: "Create account" })).toHaveAttribute("href", "/sign-in?next=%2Fsetup%3Fmode%3Dcreate&signup=1");
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in?next=%2Fsetup%3Fmode%3Dcreate");
    await userEvent.type(screen.getByLabelText("Custom role"), "数据产品经理");
    expect(readSetupDraft("guest", "flow", legacyDraftSchema)?.customRole).toBe("数据产品经理");
    expect(screen.queryByRole("button", { name: /Continue|Create path|Research this role/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/full-stack|basic path|curated path/i)).not.toBeInTheDocument();
    expect(loadDemoState()).toEqual(existing);
    expect(push).not.toHaveBeenCalled();
  });

  it.each(["/proof?compose=1&unit=old-unit&returnTo=%2Ftoday#draft", "https://outside.example", "/proof?returnTo=%2Fsign-in"])("carries only a safe return destination through signup (%s)", async destination => {
    window.history.replaceState(null, "", "/setup?returnTo=" + encodeURIComponent(destination));
    render(<SetupPage />);
    const link = await screen.findByRole("link", { name: "Create account" });
    const next = new URL((link as HTMLAnchorElement).href).searchParams.get("next");
    expect(next).toBe("/setup?mode=create" + (destination.includes("old-unit") ? "&returnTo=" + encodeURIComponent(destination) : ""));
  });

  it("keeps registration available if storing the guest role fails", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage unavailable"); });
    render(<SetupPage />);
    await userEvent.type(await screen.findByLabelText("Custom role"), "Ecologist");
    expect(screen.getByRole("alert")).toHaveTextContent("could not save your draft");
    expect(screen.getByRole("link", { name: "Create account" })).toBeVisible();
    expect(push).not.toHaveBeenCalled();
  });
});
