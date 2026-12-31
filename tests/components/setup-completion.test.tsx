import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupFlow } from "../../app/components/setup/setup-flow";
import { AdaptiveSetupFlow } from "../../app/components/setup/adaptive-setup-flow";
import { researchAgentFixture } from "../helpers/research-agent-fixture";
import { buildPlanVersion, type PlanBuildInput } from "../../app/lib/planning/scheduler";

beforeEach(() => { localStorage.clear(); window.history.replaceState(null, "", "/setup?mode=create"); });
afterEach(cleanup);
const { blueprint, registry } = researchAgentFixture("UTC").sourceContext;
const data = { id: "research-package-agent", blueprint, registry };
const runId = "research-run-agent";
const adaptive = { blueprint, registry, source: { source: "research" as const, researchRunId: runId }, generate: vi.fn().mockResolvedValue(true), navigate: vi.fn(), createMutationId: () => "mutation-completion", now: () => new Date("2026-10-28T00:00:00Z"), timeZone: "UTC" };
const popTo = (step: string) => act(() => { window.history.replaceState(null, "", `/setup?mode=create&step=${step}`); window.dispatchEvent(new PopStateEvent("popstate")); });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

function researchFlow(owner = "user:alice", recovered = false) {
  return <SetupFlow draftOwner={owner} syncUrl researchEligible
    recoveredResearch={recovered ? { runId, planningData: data } : null}
    renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch(runId, data)}>Use research results</button>}
    renderAdaptive={controls => <AdaptiveSetupFlow {...adaptive} {...controls} draftOwner={owner} syncUrl />} />;
}

async function acceptResearch(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Custom role"), blueprint.name);
  expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Use research results" }));
}
async function reachConfirm(user: ReturnType<typeof userEvent.setup>) {
  await acceptResearch(user);
  for (let i = 0; i < 2; i++) await user.click(screen.getByRole("button", { name: "Continue" }));
}

describe("complete setup experience", () => {
  it("rechecks unavailable research without losing the existing-plan role input", async () => {
    const retry = vi.fn();
    render(<SetupFlow researchEligible={false} onRetryResearchAvailability={retry} renderResearch={() => <p>Research</p>} />);
    fireEvent.change(screen.getByLabelText("Custom role"), { target: { value: "AI 工程师" } });
    expect(screen.getByRole("status")).toHaveTextContent("Role research is temporarily unavailable");
    expect(screen.queryByText(/This role will use a basic path allocated by available time/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check research availability again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Custom role")).toHaveValue("AI 工程师");
  });

  it("passes the selected research run to the assessment", async () => {
    const onResult = vi.fn();
    render(<SetupFlow researchEligible renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch("research-ready", data)}>Use research results</button>} renderAdaptive={(controls) => { onResult(controls.source); return <p>Assessment</p>; }} />);
    fireEvent.change(screen.getByLabelText("Custom role"), { target: { value: "AI 工程师" } });
    expect(screen.queryByText(/Continue directly for/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use research results" }));
    expect(onResult).toHaveBeenCalledWith({ source: "research", researchRunId: "research-ready" });
  });

  it("uses four named steps and puts scope choices alongside creation confirmation", async () => {
    const user = userEvent.setup();
    render(<AdaptiveSetupFlow {...adaptive} />);
    expect(screen.getByRole("list", { name: "Setup progress" }).children).toHaveLength(4);
    expect(screen.getByText("02 / 04 · Experience")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Target weeks")).toBeVisible();
    expect(screen.getByRole("button", { name: "Create path" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  });

  it("restores completed research steps with browser Back and Forward without leaking answers in the URL", async () => {
    const user = userEvent.setup();
    render(researchFlow());
    await acceptResearch(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(new URLSearchParams(window.location.search).get("step")).toBe("time");
    popTo("foundation");
    expect(await screen.findByRole("heading", { name: "Assess your current skills." })).toBeVisible();
    popTo("time");
    expect(await screen.findByLabelText("Available minutes per week")).toBeVisible();
    expect([...new URLSearchParams(window.location.search).keys()].sort()).toEqual(["mode", "step"]);
    expect(decodeURIComponent(window.location.search)).not.toContain(blueprint.name);
    expect(window.location.search).not.toContain(runId);
  });

  it("does not let a URL skip research or borrow another account's progress", async () => {
    window.history.replaceState(null, "", "/setup?step=confirm");
    const page = render(researchFlow());
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("goal"));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Custom role"), blueprint.name);
    popTo("confirm");
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("goal"));
    expect(screen.queryByRole("button", { name: "Create path" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    expect(await screen.findByRole("heading", { name: "Assess your current skills." })).toBeVisible();
    page.rerender(researchFlow("user:bob"));
    expect(await screen.findByLabelText("Custom role")).toHaveValue("");
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("goal"));
  });

  it("cannot use a completed research draft after changing the role and navigating forward", async () => {
    const user = userEvent.setup();
    render(researchFlow());
    await reachConfirm(user);
    popTo("goal");
    const role = await screen.findByRole("textbox", { name: "Custom role" });
    fireEvent.change(role, { target: { value: "Architect" } });
    popTo("confirm");
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("goal"));
    expect(role).toHaveValue("Architect");
    expect(screen.queryByRole("button", { name: /^(Create path|Continue)$/ })).not.toBeInTheDocument();
  });

  it("guards confirmation after browser navigation invalidates the required time input", async () => {
    const user = userEvent.setup();
    render(researchFlow());
    await reachConfirm(user);
    popTo("time");
    fireEvent.change(await screen.findByLabelText("Available minutes per week"), { target: { value: "0" } });
    popTo("confirm");
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("time"));
    expect(screen.getByLabelText("Available minutes per week")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Create path" })).not.toBeInTheDocument();
  });

  it("restores the adaptive confirmation only with the recovered run after refresh and browser back", async () => {
    const user = userEvent.setup();
    const page = render(researchFlow());
    await reachConfirm(user);
    page.unmount();
    render(researchFlow("user:alice", true));
    expect(await screen.findByRole("button", { name: "Create path" })).toBeVisible();
    popTo("goal");
    expect(await screen.findByRole("textbox", { name: "Custom role" })).toBeVisible();
    popTo("confirm");
    expect(await screen.findByRole("button", { name: "Create path" })).toBeVisible();
  });

  it("never borrows a different recovered run to unlock the saved confirmation", async () => {
    const page = render(researchFlow());
    await reachConfirm(userEvent.setup());
    page.unmount();
    const renderAdaptive = vi.fn(() => <p>Unexpected assessment</p>);
    render(<SetupFlow draftOwner="user:alice" syncUrl researchEligible
      recoveredResearch={{ runId: "another-run", planningData: data }} renderAdaptive={renderAdaptive} />);
    expect(await screen.findByDisplayValue(blueprint.name)).toBeVisible();
    expect(renderAdaptive).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^(Create path|Continue)$/ })).not.toBeInTheDocument();
  });

  it("keeps research recovery active on refresh before trusting a saved research source", async () => {
    const user = userEvent.setup(); const onActive = vi.fn();
    const flow = <SetupFlow draftOwner="user:alice" syncUrl researchEligible researchRecoveryAvailable onResearchActiveChange={onActive}
      renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch("research-ready", data)}>Use research results</button>}
      renderAdaptive={(controls) => <AdaptiveSetupFlow {...adaptive} {...controls} draftOwner="user:alice" syncUrl />} />;
    const page = render(flow);
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    page.unmount(); onActive.mockClear(); render(flow);
    await act(async () => {});
    expect(onActive).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole("button", { name: "Create path" })).not.toBeInTheDocument();
  });

  it("keeps an ambiguous first save on its locked confirmation when browser Back requests the goal", async () => {
    window.history.replaceState(null, "", "/setup?mode=create&step=goal");
    render(<AdaptiveSetupFlow {...adaptive} syncUrl lockedGeneration />);
    expect(await screen.findByRole("button", { name: "Retry saving original plan" })).toBeVisible();
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("confirm"));
    expect(screen.getByLabelText("Target weeks")).toBeDisabled();
  });

  it.each(["schedule", "save"])("keeps confirmation frozen when browser Back requests earlier steps during pending %s", async (pendingStage) => {
    const user = userEvent.setup(); const navigate = vi.fn();
    const scheduleWork = deferred<ReturnType<typeof buildPlanVersion>>(); const saveWork = deferred<boolean>();
    let scheduleInput!: PlanBuildInput;
    const scheduleForSubmit = (input: PlanBuildInput) => { scheduleInput = input; return pendingStage === "schedule" ? scheduleWork.promise : buildPlanVersion(input); };
    const generate = vi.fn(() => pendingStage === "save" ? saveWork.promise : Promise.resolve(true));
    render(<SetupFlow draftOwner="user:alice" syncUrl researchEligible
      renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch(runId, data)}>Use research results</button>}
      renderAdaptive={(controls) => <AdaptiveSetupFlow {...adaptive} {...controls} generate={generate} navigate={navigate} scheduleForSubmit={scheduleForSubmit} draftOwner="user:alice" syncUrl />} />);
    await reachConfirm(user);
    await user.click(screen.getByRole("button", { name: "Create path" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(pendingStage === "schedule" ? "Scheduling the next seven days" : "Saving your plan"));
    for (const earlierStep of ["time", "foundation", "goal"]) {
      popTo(earlierStep);
      await waitFor(() => expect(new URLSearchParams(window.location.search).get("step")).toBe("confirm"));
      expect(screen.getByRole("heading", { name: "Confirm your learning path." })).toBeVisible();
      expect(screen.getByLabelText("Target weeks")).toBeDisabled();
      expect(screen.queryByLabelText("Monday minutes")).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "What role or field do you want to learn?" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Create path" })).toBeDisabled();
      expect(navigate).not.toHaveBeenCalled();
    }
    if (pendingStage === "schedule") {
      await act(async () => scheduleWork.resolve(buildPlanVersion(scheduleInput)));
      await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith("/path?created=1"));
    } else {
      await act(async () => saveWork.resolve(false));
      expect(await screen.findByRole("alert")).toHaveTextContent("could not save your plan");
      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(screen.getByLabelText("Monday minutes")).toBeEnabled();
      expect(navigate).not.toHaveBeenCalled();
    }
    expect(generate).toHaveBeenCalledOnce();
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ availability: expect.objectContaining({ weeklyMinutes: 420 }), target: expect.objectContaining({ targetWeeks: 18 }) }));
  });
});
