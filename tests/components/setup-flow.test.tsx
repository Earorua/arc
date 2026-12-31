import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetupFlow } from "../../app/components/setup/setup-flow";
import { AdaptiveSetupFlow } from "../../app/components/setup/adaptive-setup-flow";
import { researchAgentFixture } from "../helpers/research-agent-fixture";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const { blueprint, registry } = researchAgentFixture("UTC").sourceContext;
const data = { id: "research-package-agent", blueprint, registry };
const source = { source: "research" as const, researchRunId: "research-run-agent" };
const adaptive = {
  blueprint, registry, source, createMutationId: () => "mutation-setup",
  now: () => new Date("2026-10-14T00:00:00Z"), timeZone: "UTC",
  generate: vi.fn().mockResolvedValue(true), navigate: vi.fn(),
};

function expectNoShortcut() {
  expect(screen.queryByRole("button", { name: /^(Continue|Create path|Use curated path|AI-Native Full-Stack Engineer)$/i })).not.toBeInTheDocument();
  expect(screen.queryByText(/basic path|allocated by available time|continue directly/i)).not.toBeInTheDocument();
}

async function advance(user: ReturnType<typeof userEvent.setup>, times = 1) {
  for (let i = 0; i < times; i++) await user.click(screen.getByRole("button", { name: "Continue" }));
}

function renderReadyResearch(generate = vi.fn().mockResolvedValue(true), navigate = vi.fn()) {
  render(<SetupFlow researchEligible
    renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch(source.researchRunId, data)}>Use research results</button>}
    renderAdaptive={controls => <AdaptiveSetupFlow {...adaptive} {...controls} generate={generate} navigate={navigate} />} />);
  fireEvent.change(screen.getByLabelText("Custom role"), { target: { value: blueprint.name } });
  expectNoShortcut();
}

describe("SetupFlow", () => {
  it.each([
    "ai-native-full-stack-engineer", "  AI-NATIVE-FULL-STACK-ENGINEER  ",
    "AI-Native Full-Stack Engineer", "  ai-native   full-stack\tengineer ",
    "ＡＩ-Native Full-Stack Engineer", "  ai　原生全栈工程师  ", "AI-Native Full-Stack Engineer II",
  ])("treats the public example alias %s as an ordinary role requiring research", role => {
    const renderAdaptive = vi.fn(() => <p>Assessment</p>);
    render(<SetupFlow researchEligible renderAdaptive={renderAdaptive}
      renderResearch={({ role }) => <button>Research {role}</button>} />);
    expect(screen.queryByText(/AI-Native Full-Stack Engineer/i)).not.toBeInTheDocument();
    expectNoShortcut();
    fireEvent.change(screen.getByLabelText("Custom role"), { target: { value: role } });
    expect(screen.getByRole("button", { name: /^Research / })).toHaveTextContent(role.trim().replace(/\s+/gu, " "));
    expectNoShortcut();
    expect(renderAdaptive).not.toHaveBeenCalled();
  });

  it("preserves Back edits for the same research source and remounts the audit for another run", async () => {
    const user = userEvent.setup();
    render(<SetupFlow researchEligible researchRecoveryAvailable
      renderResearch={({ onUseResearch }) => <>
        <button onClick={() => onUseResearch("research-one", data)}>Use first research</button>
        <button onClick={() => onUseResearch("research-two", data)}>Use second research</button>
      </>}
      renderAdaptive={controls => <AdaptiveSetupFlow {...adaptive} {...controls} />} />);
    await user.click(screen.getByRole("button", { name: "Use first research" }));
    await user.click(screen.getByText("Product bulk settings"));
    await user.click(screen.getByRole("button", { name: "Set Product to Need guidance" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Use first research" }));
    expect(screen.getAllByRole("radio", { name: "Need guidance", checked: true })).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Use second research" }));
    expect(screen.queryAllByRole("radio", { name: "Need guidance", checked: true })).toHaveLength(0);
  });

  it("keeps recovery controls available while new research is unavailable", async () => {
    render(<SetupFlow researchRecoveryAvailable renderResearch={() => <button>Check previous research</button>} />);
    await userEvent.type(screen.getByLabelText("Custom role"), "Data Product Manager");
    expect(screen.getByRole("button", { name: "Check previous research" })).toBeVisible();
    expectNoShortcut();
  });

  it("focuses the assessment heading and restores the role input on Back", async () => {
    const user = userEvent.setup();
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    renderReadyResearch();
    const question = screen.getByRole("heading", { level: 1 });
    expect(question.closest("section")).not.toHaveAttribute("aria-live");
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    const assessment = screen.getByRole("heading", { name: "Assess your current skills." });
    expect(assessment).toHaveFocus();
    const focus = focusSpy.mock.contexts.findIndex(context => context === assessment);
    expect(focus).toBeGreaterThanOrEqual(0);
    expect(focusSpy.mock.calls[focus]).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(screen.getByLabelText("Custom role")).toHaveValue(blueprint.name);
    expectNoShortcut();
  });

  it("submits only the reviewed research run with its audit, availability and target", async () => {
    const user = userEvent.setup();
    const generate = vi.fn().mockResolvedValue(true);
    const navigate = vi.fn();
    renderReadyResearch(generate, navigate);
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    const skill = within(screen.getByRole("group", { name: "Data modeling self-assessment" }));
    expect(skill.getByRole("radio", { name: "Not started" })).toBeChecked();
    await user.click(skill.getByRole("radio", { name: "Independent" }));
    expect(skill.getByRole("radio", { name: "Independent" })).toBeChecked();
    await advance(user);
    fireEvent.change(screen.getByLabelText("Available minutes per week"), { target: { value: "600" } });
    await advance(user);
    fireEvent.change(screen.getByLabelText("Target weeks"), { target: { value: "26" } });
    await user.click(screen.getByRole("button", { name: "Create path" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/path?created=1"));
    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.calls[0][0]).toMatchObject({
      source, audit: { blueprintId: blueprint.id, answers: expect.arrayContaining([
        expect.objectContaining({ skillId: "data-modeling", level: "independent" }),
      ]) }, availability: { weeklyMinutes: 600 }, target: { targetWeeks: 26 },
    });
  });

  it.each([true, false])("requires research for a custom role even on Enter with eligibility %s", async eligible => {
    const user = userEvent.setup();
    const renderAdaptive = vi.fn(() => <p>Adaptive workspace</p>);
    const retry = vi.fn();
    render(<SetupFlow researchEligible={eligible} renderAdaptive={renderAdaptive}
      renderResearch={({ role }) => <button>Research {role}</button>} onRetryResearchAvailability={retry} />);
    await user.type(screen.getByLabelText("Custom role"), "数据产品经理{Enter}");
    expectNoShortcut();
    expect(renderAdaptive).not.toHaveBeenCalled();
    if (eligible) {
      expect(screen.getByRole("button", { name: "Research 数据产品经理" })).toBeVisible();
    } else {
      expect(screen.getByText(/Role research is temporarily unavailable/)).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Check research availability again" }));
      expect(retry).toHaveBeenCalledOnce();
      expect(screen.getByLabelText("Custom role")).toHaveValue("数据产品经理");
      expectNoShortcut();
    }
  });

  it("keeps an empty or cleared role at the first step without a default course", async () => {
    const user = userEvent.setup();
    const renderAdaptive = vi.fn(() => <p>Assessment</p>);
    render(<SetupFlow researchEligible renderAdaptive={renderAdaptive} renderResearch={({ role }) => <button>Research {role}</button>} />);
    const input = screen.getByLabelText("Custom role");
    expect(input).toHaveValue("");
    expectNoShortcut();
    await user.type(input, "Designer");
    expect(screen.getByRole("button", { name: "Research Designer" })).toBeVisible();
    await user.clear(input);
    await user.type(input, "  {Enter}");
    expect(screen.queryByRole("button", { name: /^Research/ })).not.toBeInTheDocument();
    expectNoShortcut();
    expect(renderAdaptive).not.toHaveBeenCalled();
  });

  it("blocks invalid weekly minutes and accepts both boundaries in the adaptive schedule", async () => {
    const user = userEvent.setup();
    renderReadyResearch();
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    await advance(user);
    const weekly = screen.getByLabelText("Available minutes per week");
    const submit = screen.getByRole("button", { name: "Continue" });
    for (const value of ["", "29", "2401"]) {
      fireEvent.change(weekly, { target: { value } });
      expect(screen.getByText(/Weekly time must be a whole number from 30 to 2400/)).toBeVisible();
      expect(submit).toBeDisabled();
      await user.click(submit);
      expect(screen.queryByLabelText("Target weeks")).not.toBeInTheDocument();
    }
    for (const value of ["30", "2400"]) {
      fireEvent.change(weekly, { target: { value } });
      expect(submit).toBeEnabled();
    }
  });

  it("blocks invalid target weeks and accepts both boundaries during adaptive confirmation", async () => {
    const user = userEvent.setup();
    const generate = vi.fn();
    renderReadyResearch(generate);
    await user.click(screen.getByRole("button", { name: "Use research results" }));
    await advance(user, 2);
    const weeks = screen.getByLabelText("Target weeks");
    const submit = screen.getByRole("button", { name: "Create path" });
    for (const value of ["", "3", "53"]) {
      fireEvent.change(weeks, { target: { value } });
      expect(weeks).toHaveAttribute("aria-invalid", "true");
      expect(weeks).toHaveAttribute("aria-describedby", "target-weeks-error");
      expect(screen.getByRole("alert")).toHaveTextContent("4 to 52");
      expect(submit).toBeDisabled();
      await user.click(submit);
      expect(generate).not.toHaveBeenCalled();
    }
    for (const value of ["4", "52"]) {
      fireEvent.change(weeks, { target: { value } });
      expect(weeks).toHaveAttribute("aria-invalid", "false");
      const fullScope = screen.queryByRole("radio", { name: /^Full scope/ });
      if (fullScope) await user.click(fullScope);
      expect(submit).toBeEnabled();
    }
  });
});
