import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupFlow } from "../../app/components/setup/setup-flow";
import { AdaptiveSetupFlow } from "../../app/components/setup/adaptive-setup-flow";
import { SkillAuditStep, createSkillAuditDraft } from "../../app/components/setup/skill-audit-step";
import { researchAgentFixture } from "../helpers/research-agent-fixture";

beforeEach(() => localStorage.clear());
afterEach(cleanup);
const { blueprint, registry } = researchAgentFixture("UTC").sourceContext;
const data = { id: "research-package-agent", blueprint, registry };
const adaptive = { blueprint, registry, source: { source: "research" as const, researchRunId: "research-run-agent" },
  generate: vi.fn(), navigate: vi.fn(), createMutationId: () => "mutation-resume", now: () => new Date("2026-10-14T00:00:00Z"), timeZone: "UTC" };

describe("setup continuity", () => {
  it("retains the researched role, assessment, availability and target across Back navigation", async () => {
    const user = userEvent.setup();
    render(<SetupFlow researchEligible
      renderResearch={({ onUseResearch }) => <button onClick={() => onUseResearch(adaptive.source.researchRunId, data)}>Use research results</button>}
      renderAdaptive={controls => <AdaptiveSetupFlow {...adaptive} {...controls} />} />);
    fireEvent.change(screen.getByLabelText("Custom role"), { target: { value: blueprint.name } });
    const click = async (name: string) => user.click(screen.getByRole("button", { name }));
    await click("Use research results");
    const selection = () => within(screen.getByRole("group", { name: "Data modeling self-assessment" }))
      .getByRole("radio", { name: "Independent" });
    await user.click(selection());
    await click("Continue");
    fireEvent.change(screen.getByLabelText("Available minutes per week"), { target: { value: "180" } });
    await click("Continue");
    fireEvent.change(screen.getByLabelText("Target weeks"), { target: { value: "26" } });
    await click("Back");
    expect(screen.getByLabelText("Available minutes per week")).toHaveValue(180);
    await click("Back");
    expect(selection()).toBeChecked();
    await click("Back");
    expect(screen.getByLabelText("Custom role")).toHaveValue(blueprint.name);
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await click("Use research results");
    await click("Continue");
    await click("Continue");
    expect(screen.getByLabelText("Target weeks")).toHaveValue(26);
  });

  it("restores a role after refresh without sharing it with another owner", async () => {
    const view = render(<SetupFlow draftOwner="user:alice" />);
    await userEvent.type(await screen.findByLabelText("Custom role"), "生态研究员");
    view.unmount();
    const restored = render(<SetupFlow draftOwner="user:alice" />);
    expect(await screen.findByDisplayValue("生态研究员")).toBeVisible();
    expect(screen.getByText(/draft.*restored/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    restored.rerender(<SetupFlow draftOwner="user:bob" />);
    expect(await screen.findByLabelText("Custom role")).toHaveValue("");
    expect(screen.queryByDisplayValue("生态研究员")).not.toBeInTheDocument();
  });

  it.each([true, false])("never reopens a pre-research draft at confirmation (adaptive %s)", async adaptiveStarted => {
    const owner = "user:alice";
    const customRole = adaptiveStarted ? "" : "生态研究员";
    const legacy = {
      step: 3, furthestStep: 3, customRole, adaptiveStarted, adaptiveSelected: adaptiveStarted,
      answers: { roleId: customRole || "ai-native-full-stack-engineer", level: "advanced", weeklyMinutes: 300, targetWeeks: 20 },
      source: { source: "flagship", roleId: "ai-native-full-stack-engineer" },
    };
    localStorage.setItem(`arc:setup-draft:v1:${encodeURIComponent(owner)}:flow`,
      JSON.stringify({ version: 1, owner, source: "flow", updatedAt: Date.now(), data: legacy }));
    const renderAdaptive = vi.fn(() => <p>Unapproved source</p>);
    render(<SetupFlow draftOwner={owner} renderAdaptive={renderAdaptive} />);
    expect(await screen.findByText(/setup draft is restored/i)).toBeVisible();
    expect(screen.getByLabelText("Custom role")).toBeVisible();
    if (customRole) expect(await screen.findByDisplayValue(customRole)).toBeVisible();
    else expect(screen.getByLabelText("Custom role")).toHaveValue("");
    expect(renderAdaptive).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^(Create path|Continue)$/ })).not.toBeInTheDocument();
  });

  it("restores adaptive answers and stage only for the same owner and source", async () => {
    const user = userEvent.setup();
    const source = { source: "research" as const, researchRunId: "research-one" };
    const view = render(<AdaptiveSetupFlow {...adaptive} draftOwner="user:alice" source={source} />);
    await user.click(within(screen.getByRole("group", { name: "Data modeling self-assessment" })).getByRole("radio", { name: "Independent" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText("Monday minutes"), { target: { value: "90" } });
    view.unmount();
    const restored = render(<AdaptiveSetupFlow {...adaptive} draftOwner="user:alice" source={source} />);
    expect(await screen.findByLabelText("Monday minutes")).toHaveValue(90);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(within(screen.getByRole("group", { name: "Data modeling self-assessment" })).getByRole("radio", { name: "Independent" })).toBeChecked();
    restored.rerender(<AdaptiveSetupFlow {...adaptive} draftOwner="user:alice" source={{ source: "research", researchRunId: "research-two" }} />);
    expect(within(screen.getByRole("group", { name: "Data modeling self-assessment" })).getByRole("radio", { name: "Not started" })).toBeChecked();
    restored.rerender(<AdaptiveSetupFlow {...adaptive} draftOwner="user:bob" source={source} />);
    expect(within(screen.getByRole("group", { name: "Data modeling self-assessment" })).getByRole("radio", { name: "Not started" })).toBeChecked();
  });

  it("requires an explicit one-time guest draft handoff", async () => {
    const user = userEvent.setup();
    const guest = render(<SetupFlow draftOwner="guest" />);
    await user.type(await screen.findByLabelText("Custom role"), "访客目标");
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    guest.unmount();
    const account = render(<SetupFlow draftOwner="user:alice" />);
    expect(screen.getByLabelText("Custom role")).toHaveValue("");
    await user.click(await screen.findByRole("button", { name: "Continue guest draft" }));
    expect(screen.getByLabelText("Custom role")).toHaveValue("访客目标");
    expect(screen.queryByRole("button", { name: /^(Create path|Continue)$/ })).not.toBeInTheDocument();
    account.rerender(<SetupFlow draftOwner="user:bob" />);
    expect(screen.queryByRole("button", { name: "Continue guest draft" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Custom role")).toHaveValue("");
  });

  it("opens only a small first group and keeps bulk controls secondary", async () => {
    render(<SkillAuditStep blueprint={blueprint} value={createSkillAuditDraft(blueprint)} onChange={vi.fn()} />);
    expect(screen.getAllByRole("group", { name: /self-assessment$/ }).length).toBeLessThanOrEqual(5);
    expect(screen.queryByRole("button", { name: /^Set Data/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("Data bulk settings"));
    expect(screen.getByRole("button", { name: "Set Data to Need guidance" })).toBeVisible();
  });

  it("limits the initial skill group even when research puts all skills in one category", () => {
    const largeGroup = { ...blueprint, skills: [...blueprint.skills, ...blueprint.skills].map((skill, index) => ({
      ...skill, id: `data-skill-${index}`, category: "data" as const,
    })) };
    render(<SkillAuditStep blueprint={largeGroup} value={createSkillAuditDraft(largeGroup)} onChange={vi.fn()} />);
    expect(screen.getAllByRole("group", { name: /self-assessment$/ })).toHaveLength(4);
  });

  it("reuses the same generation mutation after an ambiguous save and refresh", async () => {
    const user = userEvent.setup();
    let mutation = 0;
    const generate = vi.fn().mockResolvedValue(false);
    const properties = { ...adaptive, draftOwner: "user:alice", generate, createMutationId: () => `mutation-resume-${++mutation}` };
    const view = render(<AdaptiveSetupFlow {...properties} />);
    for (let index = 0; index < 2; index++) await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Create path" }));
    const first = generate.mock.calls[0]![0];
    view.unmount();
    render(<AdaptiveSetupFlow {...properties} />);
    await user.click(await screen.findByRole("button", { name: "Create path" }));
    expect(generate.mock.calls[1]![0]).toEqual(first);
  });
});
