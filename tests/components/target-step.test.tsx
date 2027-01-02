import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLANNING_SCHEMA_VERSION, type AvailabilityVersion, type PathBuildResult, type PlanningTarget, type SkillAuditVersion } from "../../app/contracts/planning";
import { TargetStep } from "../../app/components/setup/target-step";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";
import { buildLearningPaths } from "../../app/lib/planning/path-builder";

function createSkillAuditVersion(): SkillAuditVersion {
  return { id: "audit-setup", schemaVersion: PLANNING_SCHEMA_VERSION, blueprintId: flagshipBlueprint.id, blueprintVersion: flagshipBlueprint.version, answers: flagshipBlueprint.skills.map(({ id }) => ({ skillId: id, level: "unseen", evidenceRefs: [] })), evidence: [], createdBy: "learner", inputFingerprint: "audit-fingerprint" };
}
function createAvailabilityVersion(): AvailabilityVersion {
  return { id: "availability-setup", schemaVersion: PLANNING_SCHEMA_VERSION, timeZone: "Asia/Shanghai", weekdays: { monday: 60, tuesday: 60, wednesday: 60, thursday: 60, friday: 60, saturday: 60, sunday: 60 }, exceptions: [], weeklyMinutes: 420, inputFingerprint: "availability-fingerprint" };
}
function createTarget(targetWeeks: number): PlanningTarget {
  return { id: "target-setup", schemaVersion: PLANNING_SCHEMA_VERSION, targetWeeks, inputFingerprint: `target-${targetWeeks}` };
}

afterEach(cleanup);

describe("TargetStep", () => {
  const props = {
    blueprint: flagshipBlueprint, selectedScope: null as "full-scope" | "target-date" | null,
    target: createTarget(18), onScopeChange: vi.fn(), onTargetChange: vi.fn(),
  };
  const result = buildLearningPaths({ blueprint: flagshipBlueprint, registry: flagshipUnitRegistry, audit: createSkillAuditVersion(), availability: createAvailabilityVersion(), target: createTarget(18), planningDate: "2026-08-14" });

  it("renders the provided deterministic result and validates the 4..52 week boundary", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [weeks, setWeeks] = useState(18);
      return <TargetStep {...props} onTargetChange={setWeeks} result={result} target={createTarget(weeks)} />;
    }
    render(<Harness />);
    await user.clear(screen.getByLabelText("Target weeks"));
    await user.type(screen.getByLabelText("Target weeks"), "3");
    expect(screen.getByLabelText("Target weeks")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("4 to 52");
  });

  it("shows honest scope choices without persisting before Build", async () => {
    const user = userEvent.setup();
    const targetDate = { ...result.fullScope, id: "path-target", scopeMode: "target-date" as const, deferredSkills: [{ skillId: "observability", reason: "target-date-advantage" as const }] };
    const pathResult: PathBuildResult = { fullScope: result.fullScope, targetDate, infeasibleReason: null };
    const onScopeChange = vi.fn();
    render(<TargetStep {...props} onScopeChange={onScopeChange} result={pathResult} />);
    expect(screen.getByRole("radio", { name: /Full scope/ })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /By target date/ })).toBeEnabled();
    expect(screen.getByText(/Observability/i)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /By target date/ }));
    expect(onScopeChange).toHaveBeenCalledWith("target-date");
  });

  it("omits a redundant chooser when full scope fits and explains an infeasible target", () => {
    const view = render(<TargetStep {...props} result={{ fullScope: result.fullScope, targetDate: { ...result.fullScope, id: "path-target", scopeMode: "target-date" }, infeasibleReason: null }} />);
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByText(/You have time to cover every skill/)).toBeInTheDocument();
    view.rerender(<TargetStep {...props} result={{ fullScope: result.fullScope, targetDate: null, infeasibleReason: "Core prerequisites cannot fit inside this target." }} />);
    expect(screen.getByRole("radio", { name: /By target date/ })).toBeDisabled();
    expect(screen.getByText(/Core prerequisites cannot fit/i)).toBeInTheDocument();
  });

  it("offers a feasible duration, or a time adjustment when the core exceeds 52 weeks", async () => {
    const user = userEvent.setup();
    const onTargetChange = vi.fn(), onEditTime = vi.fn();
    const data = { ...result, targetDate: null, coreWeeks: 32, infeasibleReason: "Core skills need more study time." };
    const view = render(<TargetStep {...props} onTargetChange={onTargetChange} onEditTime={onEditTime} result={data} />);
    await user.click(screen.getByRole("button", { name: "Use 32 weeks" }));
    expect(onTargetChange).toHaveBeenCalledWith(32);
    view.rerender(<TargetStep {...props} target={createTarget(52)} onEditTime={onEditTime} result={{ ...data, coreWeeks: 56 }} />);
    expect(screen.queryByRole("button", { name: "Use 56 weeks" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Edit weekly time/ }));
    expect(onEditTime).toHaveBeenCalledOnce();
    expect(screen.getByRole("radio", { name: /By target date/ })).toBeDisabled();
  });

  it("renders a safe parent computation error without attempting its own build", () => {
    render(<TargetStep {...props} error="Arc could not compare the paths. Check your settings and try again." result={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not compare");
  });
});
