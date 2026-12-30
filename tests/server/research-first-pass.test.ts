// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { drafts, discovery, reply } from "../fixtures/research/staged-responses";
import { TEST_BRIDGE_ENVIRONMENT } from "../helpers/research-bridge-fixture";
import { createExecutionRuntime } from "../../worker/research-executor/runtime";
import type { ExecutorEnvironment } from "../../worker/research-executor/environment";
import { RESEARCH_PROVIDER_VERSIONS } from "../../app/server/research/provider";
import { validateResearchCandidate } from "../../app/server/research/package-validator";
import { searchStatsSchema } from "../../app/server/research/search-signals";
import { lessonBatchSize, splitPractice } from "../../app/server/research/lesson-planning";

const context = { ...RESEARCH_PROVIDER_VERSIONS, packageId: "v12-test", blueprintVersion: "2026.09.1",
  registryVersion: "2026.09.1", templateVersion: "2026.09.1", observedAt: "2026-12-29", expiresAt: "2027-01-29" };
type Unit = ReturnType<typeof drafts>["units"][number];
type Assignment = { key: string; skillId: string; kind: Unit["kind"]; primaryResourceId: string };
function exercise(u: Unit) {
  const { title, objective, whyNow, steps, buildTask, completionCriteria, proofRequirement, rubric } = u;
  return { title, objective, whyNow, steps, buildTask, completionCriteria, proofRequirement, rubric };
}
function sample(role: string, topics: string[], complexity = 2) {
  const { outline, units } = drafts();
  outline.role.name = role;
  outline.skills.forEach((s, i) => {
    s.name = topics[i]!;
    s.masteryCriteria = Array.from({ length: complexity }, (_, j) => "Explain choice " + j + " for " + s.name);
  });
  const calls: Assignment[][] = [];
  const request = vi.fn<typeof fetch>(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.tools) return discovery();
    if (body.response_format.json_schema.name === "arc_outline") return reply(outline);
    expect(body.response_format.json_schema.strict).toBe(true);
    const input = JSON.parse(body.messages[1].content);
    const assignments: Assignment[] = input.assignments;
    calls.push(assignments);
    const schema = body.response_format.json_schema.schema.properties.units;
    expect(schema.required).toEqual(assignments.map(a => a.key));
    expect(schema.additionalProperties).toBe(false);
    expect(body.messages[0].content).toContain("WORKED_EXAMPLE");
    const batch: Record<string, unknown> = {};
    for (const a of [...assignments].reverse()) {
      const u = units.find(x => x.kind === a.kind && x.skillId === a.skillId)!;
      expect(u.primaryResourceId).toBe(a.primaryResourceId);
      const topic = outline.skills.find(s => s.id === a.skillId)!.name;
      batch[a.key] = { ...exercise(u), title: topic + " " + a.kind, objective: "Demonstrate " + topic,
        steps: [{ label: "Draft " + topic, minutes: 55 }, { label: "Review " + topic, minutes: 10 }] };
    }
    return reply({ units: batch });
  });
  const environment = { ...TEST_BRIDGE_ENVIRONMENT, ARC_AI_RESEARCH_MAX_COST_MICROS: "3000000",
    OPENROUTER_API_KEY: "synthetic-staged-key", EXECUTOR_DB: { prepare: vi.fn() },
    EXECUTOR_RECEIPTS: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } } as unknown as ExecutorEnvironment;
  const { provider } = createExecutionRuntime(environment, { providerFetch: request, bridgeFetch: vi.fn(), monoNow: () => 0 });
  return { outline, units, request, calls, run: () => provider.research({ role, locale: "en-US" }) };
}
describe("v12 first pass", () => {
  it.each([
    ["GIS Analyst", ["Projection", "Topology", "Spatial joins"], 2, [9]],
    ["Growth Manager", ["Attribution", "Segmentation", "Retention"], 4, [6, 3]],
    ["UX Designer", ["Interviews", "Wireframes", "Usability testing"], 6, [3, 3, 3]],
    ["Financial Analyst", ["Forecasts", "Valuation", "Risk"], 4, [6, 3]],
    ["Art Historian", ["Provenance", "Interpretation", "Comparison"], 2, [9]],
    ["Digital Archivist", ["Appraisal", "Metadata", "Preservation"], 6, [3, 3, 3]],
  ] as const)("builds the verified package without an extra model call for %s", async (role, topics, complexity, sizes) => {
    const h = sample(role, [...topics], complexity);
    const result = await h.run();
    expect(h.calls.map(a => a.length)).toEqual(sizes);
    expect(h.request).toHaveBeenCalledTimes(2 + sizes.length);
    expect(result.searchStats).toMatchObject({ repair: false,
      lessons: { expected: 9, matched: 9, accepted: 9, requested: 0 },
      firstPass: { search: true, outline: true, activities: { adjusted: 9, rescheduled: 9 } } });
    expect(searchStatsSchema.safeParse(result.searchStats).success).toBe(true);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    for (const unit of result.candidate!.unitTemplates) {
      expect(unit.estimatedMinutes).toBe(65);
      expect(unit.checkpoints).toHaveLength(2);
      expect(unit.checkpoints.every(c => c.estimatedMinutes >= 30 && c.estimatedMinutes <= 60)).toBe(true);
      expect(unit.title).toBe(h.outline.skills.find(s => s.id === unit.skillId)!.name + " " + unit.kind);
      expect(unit.primaryResourceId).toBe(h.units.find(u => u.skillId === unit.skillId)!.primaryResourceId);
    }
  });

  it("never silently changes a supplied course or treats the example as a lesson", async () => {
    for (const mode of ["wrong", "copied", "missing"] as const) {
      const h = sample("Editor", ["Fact checking", "Attribution", "Style"]);
      h.request.mockImplementationOnce(async () => discovery())
        .mockImplementationOnce(async () => reply(h.outline))
        .mockImplementationOnce(async (_, init) => {
          const body = JSON.parse(String(init?.body));
          const tasks: Assignment[] = JSON.parse(body.messages[1].content).assignments;
          const records = Object.fromEntries(tasks.map((a, i) => [a.key, exercise(h.units[i]!) ]));
          const key = tasks[0]!.key;
          if (mode === "wrong") Object.assign(records[key], { primaryResourceId: "ref-6" });
          if (mode === "copied") records[key] = JSON.parse(body.messages[0].content.split("WORKED_EXAMPLE\n")[1].split("\n")[0]).units.example;
          if (mode === "missing") delete records[key];
          return reply({ units: records });
        });
      const result = await h.run();
      expect(h.calls[0]).toHaveLength(1);
      expect(h.calls[0]![0]!.primaryResourceId).toBe("ref-1");
      expect(result.searchStats?.lessons?.requested).toBe(1);
      expect(result.searchStats?.firstPass?.activities?.[mode === "wrong" ? "resource" : mode === "copied" ? "format" : "missing"]).toBe(1);
    }
  });

  it("accepts unambiguous key and field spelling, exact repeated lists and integer minutes locally", async () => {
    const h = sample("Editor", ["Fact checking", "Attribution", "Style"]);
    h.request.mockImplementationOnce(async () => discovery()).mockImplementationOnce(async () => reply(h.outline))
      .mockImplementationOnce(async (_, init) => {
        const tasks: Assignment[] = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).assignments;
        return reply({ units: Object.fromEntries(tasks.map((a, i) => {
          const { whyNow, ...data } = exercise(h.units[i]!);
          return [a.key.toUpperCase().replace("_", "-"), { ...data, why_now: whyNow,
            rubric: [...data.rubric, ...data.rubric], steps: [{ label: "Review evidence", minutes: "40" }] }];
        })) });
      });
    const result = await h.run();
    expect(h.request).toHaveBeenCalledTimes(3);
    expect(result.searchStats?.firstPass?.activities).toMatchObject({ adjusted: 9, rescheduled: 0 });
    expect(result.candidate!.unitTemplates.every(u => u.estimatedMinutes === 40 && new Set(u.rubric).size === u.rubric.length)).toBe(true);
  });

  it("does not spend a lesson turn when even the minimum would exceed the shared token cap", async () => {
    const h = sample("Editor", ["Fiction", "Narrative", "Editing"]);
    const search = await discovery().json() as { usage: { completion_tokens: number; total_tokens: number } };
    search.usage.completion_tokens = 32768 - 30 - 3 * 3 * 320 + 1;
    search.usage.total_tokens = search.usage.completion_tokens + 20;
    h.request.mockImplementationOnce(async () => Response.json(search));
    await expect(h.run()).rejects.toMatchObject({ retryable: false });
    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it("does not guess which duplicate activity key is authoritative", async () => {
    const h = sample("Editor", ["Attribution", "Grammar", "Spelling"]);
    const task = JSON.stringify(exercise(h.units[0]!));
    h.request.mockImplementationOnce(async () => discovery()).mockImplementationOnce(async () => reply(h.outline))
      .mockImplementationOnce(async () => reply('{"units":{"activity_01":' + task + ',"activity_01":' + task + '}}'));
    await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-format", retryable: false });
    expect(h.request).toHaveBeenCalledTimes(3);
  });

  it("limits an ambiguous alias to the affected activity and retains the rest", async () => {
    const h = sample("Editor", ["Digitization", "Records", "Indexes"]);
    h.request.mockImplementationOnce(async () => discovery()).mockImplementationOnce(async () => reply(h.outline))
      .mockImplementationOnce(async (_, init) => {
        const tasks: Assignment[] = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).assignments;
        const batch = Object.fromEntries(tasks.map(a => [a.key, exercise(h.units.find(u =>
          u.kind === a.kind && u.skillId === a.skillId)!)]));
        return reply({ units: { ...batch, "ACTIVITY-01": batch.activity_01 } });
      });
    const result = await h.run();
    expect(result.searchStats?.lessons).toMatchObject({ accepted: 8, requested: 1 });
    expect(h.calls[0]?.map(a => a.key)).toEqual(["activity_01"]);
  });

  it("never exceeds the step, checkpoint or total-minute bounds and keeps order", () => {
    const toSteps = (v: number[]) => v.map((minutes, i) => ({ label: "Task " + i, minutes }));
    for (let total = 61; total <= 480; total++) {
      const steps = splitPractice(toSteps([total - 10, 10]))!;
      expect(steps.reduce((a, s) => a + s.minutes, 0)).toBe(total);
      expect(steps.every(s => s.minutes >= 1 && s.minutes <= 60)).toBe(true);
      expect(steps.length).toBeLessThanOrEqual(12);
      expect(steps.at(-1)!.label).toBe("Task 1");
      expect(steps.at(-1)!.minutes).toBe(10);
    }
    expect(splitPractice(toSteps([481]))).toBeUndefined();
    expect(splitPractice(toSteps([0, 35]))).toBeUndefined();
    expect(splitPractice(toSteps([22.5, 33]))).toBeUndefined();
  });

  it("scales batches down on tight output and leaves enough turns for all 18 skills", () => {
    const skills = drafts().outline.skills;
    expect(lessonBatchSize(skills, 6, 32000)).toBe(9);
    expect(lessonBatchSize(skills, 6, 5800)).toBe(6);
    expect(lessonBatchSize(skills, 6, 3600)).toBe(3);
    const long = Array.from({ length: 18 }, () => skills[0]!);
    expect(lessonBatchSize(long, 6, 18000)).toBe(9);
    expect(lessonBatchSize(long.slice(0, 4), 2, 4500)).toBe(6);
  });
});
