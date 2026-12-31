import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArcApiError } from "../../app/lib/cloud-client";

const mocks = vi.hoisted(() => ({ useSession: vi.fn(), replace: vi.fn(), social: vi.fn(), loadWorkspace: vi.fn(), search: "" }));
vi.mock("../../app/lib/auth-client", () => ({ authClient: { useSession: mocks.useSession, signIn: { social: mocks.social } } }));
vi.mock("../../app/lib/planning-client", () => ({ planningClient: { loadWorkspace: mocks.loadWorkspace } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => new URLSearchParams(mocks.search) }));
import SignInPage from "../../app/sign-in/page";

beforeEach(() => {
  mocks.search = "";
  mocks.useSession.mockReturnValue({ data: null, isPending: false });
  mocks.loadWorkspace.mockReset();
  mocks.replace.mockReset();
  mocks.social.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ providers: ["google"] })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const signedIn = () => mocks.useSession.mockReturnValue({ data: { user: { id: "owner" } }, isPending: false });

describe("sign-in destination", () => {
  it.each(["", "reauth=1", "error=oauth"])("keeps one showcase exit when the unavailable-provider panel is shown (%s)", async search => {
    mocks.search = search;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ providers: [] })));
    render(<SignInPage />);
    await screen.findByText("Account sign-in is not available yet.");
    expect(screen.getAllByRole("link", { name: "Explore the showcase" })).toHaveLength(1);
  });

  it("keeps the footer exit while the session is pending", async () => {
    mocks.useSession.mockReturnValue({ data: null, isPending: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ providers: [] })));
    render(<SignInPage />);
    await act(async () => {});
    expect(screen.getByRole("link", { name: "Explore the showcase" }).closest("footer")).not.toBeNull();
  });

  it("keeps the footer exit during signed-in redirect and plan-read recovery", async () => {
    signedIn();
    let fail!: (reason: Error) => void;
    mocks.loadWorkspace.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ providers: [] })));
    render(<SignInPage />);
    await screen.findByText("Opening your workspace…");
    expect(screen.getByRole("link", { name: "Explore the showcase" }).closest("footer")).not.toBeNull();
    await act(async () => fail(new Error("offline")));
    await screen.findByText("You're signed in, but we couldn't load your learning path. Please try again.");
    expect(screen.getByRole("link", { name: "Explore the showcase" }).closest("footer")).not.toBeNull();
  });
  it("reopens provider authentication when a cached identity fails the plan lookup with 401", async () => {
    signedIn(); mocks.loadWorkspace.mockRejectedValue(new ArcApiError(401, "UNAUTHENTICATED", "expired", "test", "sign-in"));
    render(<SignInPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Your session has expired");
    expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeEnabled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
  it("does not redirect a known expired session away from reauthentication", async () => {
    signedIn(); mocks.search = "next=%2Fstack%3Fskill%3Dweb&reauth=1";
    render(<SignInPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.social).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/stack?skill=web" }));
  });
  it("explains account creation and returns the learner to the same setup through OAuth", async () => {
    const next = "/setup?mode=create&returnTo=%2Fstack";
    mocks.search = `next=${encodeURIComponent(next)}&signup=1`;
    render(<SignInPage />);
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(screen.getByText(/return to your learning path setup/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to previous page" })).toHaveAttribute("href", next);
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(mocks.social).toHaveBeenCalledWith(expect.objectContaining({ provider: "google", callbackURL: next }));
  });

  it.each(["next=%2Fsetup", "next=%2Fsetup&reauth=1&signup=1", "next=%2Fstack&signup=1", "next=%2Fsetup%3FreturnTo%3D%2F%2Fexample.com&signup=1"])(
    "keeps the regular sign-in screen outside setup registration (%s)", async search => {
      mocks.search = search;
      render(<SignInPage />);
      expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeEnabled();
      expect(screen.getByRole("heading", { name: "Sign in. Keep moving." })).toBeInTheDocument();
    },
  );

  it("retains source context in the provider callback and return link", async () => {
    mocks.search = "next=%2Fsetup%3Fmode%3Dedit%26section%3Dtime";
    render(<SignInPage />);
    expect(screen.getByRole("main")).toHaveAttribute("lang", "en");
    expect(screen.getByRole("link", { name: "Back to previous page" })).toHaveAttribute("href", "/setup?mode=edit&section=time");
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(mocks.social).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/setup?mode=edit&section=time" }));
  });

  it("restores an explicit safe destination for a signed-in account without another plan lookup", async () => {
    signedIn(); mocks.search = "next=%2Fcoach%3Fdraft%3D1";
    render(<SignInPage />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/coach?draft=1"));
    expect(mocks.loadWorkspace).not.toHaveBeenCalled();
  });

  it.each([
    [{ workspace: { id: "existing-plan" } }, "/today"],
    [{ workspace: null, sourceContext: null }, "/today"],
  ])("resolves the actual account plan after a source-free login", async (response, destination) => {
    signedIn(); mocks.search = "complete=1"; mocks.loadWorkspace.mockResolvedValue(response);
    render(<SignInPage />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(destination));
    expect(mocks.loadWorkspace).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("treats the supported missing-goal response as a first setup", async () => {
    signedIn(); mocks.loadWorkspace.mockRejectedValue(new ArcApiError(404, "NOT_FOUND", "Goal not found", "test"));
    render(<SignInPage />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/setup"));
  });

  it("keeps a failed plan read visible and retryable without assuming there is no plan", async () => {
    signedIn(); mocks.loadWorkspace.mockRejectedValueOnce(new Error("unavailable"));
    mocks.loadWorkspace.mockResolvedValueOnce({ workspace: { id: "existing-plan" } });
    render(<SignInPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't load your learning path");
    expect(mocks.replace).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/today"));
  });

  it("shows an OAuth failure while retaining next and never immediately redirects the error away", async () => {
    signedIn(); mocks.search = "next=%2Fproof%3Fcompose%3D1&error=oauth";
    render(<SignInPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in didn't finish");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.loadWorkspace).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(mocks.social).toHaveBeenCalledWith(expect.objectContaining({ callbackURL: "/proof?compose=1" }));
  });

  it("does not navigate from a stale account lookup after logout", async () => {
    signedIn(); let resolve!: (value: unknown) => void;
    mocks.loadWorkspace.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const { rerender } = render(<SignInPage />);
    await waitFor(() => expect(mocks.loadWorkspace).toHaveBeenCalledOnce());
    mocks.useSession.mockReturnValue({ data: null, isPending: false });
    rerender(<SignInPage />);
    await act(async () => { resolve({ workspace: { id: "old-plan" } }); });
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
