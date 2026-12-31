// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { drafts, discovery, reply } from "../fixtures/research/staged-responses";
import { validAnnotations } from "../fixtures/research/valid-candidate";
import { courseSearch } from "../../app/server/research/course-search";
import { STAGED_VERSIONS } from "../../app/server/research/production-policy";
import { validateResearchCandidate } from "../../app/server/research/package-validator";
import { stagedResearch } from "../../app/server/research/staged-provider";
import { searchStatsSchema } from "../../app/server/research/search-signals";

const context = { ...STAGED_VERSIONS, packageId: "cross-domain", observedAt: "2026-12-31", expiresAt: "2027-01-31" };
type Assignment = { key: string; kind: "learn" | "calibrate" | "reinforce"; skillId: string; primaryResourceId: string };
type Body = { messages: { content: string }[]; max_tool_calls?: number; tool_choice?: string; tools?: unknown;
  max_tokens: number; response_format?: { json_schema: { name: string } } };
const dataOf = (body: Body) => JSON.parse(body.messages[1]!.content);
function runSynthetic(role: string, next: (body: Body, n: number) => Response, locale: "en-US" | "zh-CN" = "en-US") {
  const calls: Body[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
    const body: Body = JSON.parse(String(init?.body));
    calls.push(body);
    return next(body, calls.length);
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const result = stagedResearch({ role, locale }, { fetch, key: "fixture-only", maximumMicros: "3000000",
    onRejection: vi.fn(), monoNow: () => 0, wallNow: () => Date.parse("2026-12-31T02:00:00Z") });
  return { calls, result };
}
afterEach(() => vi.restoreAllMocks());

// All teaching URLs and activities below are synthetic. Skill counts, graph topology,
// publisher mix, exercise evidence and language vary independently of the title.
const fields = [
  ["Sound editor", "mix sheet", "Gain staging", "Noise profiles", "Crossfades"],
  ["Maritime historian", "annotated voyage log", "Source dating", "Port records"],
  ["Public transit planner", "route proposal", "Demand estimation", "Transfer windows", "Service maps", "Headways"],
  ["Textile conservator", "condition map", "Fibre identification", "Weave structure", "Damage classification"],
  ["Museum lighting specialist", "lighting plot", "Illuminance", "Reflection", "Glare control", "Energy use", "Exhibit layout"],
  ["Urban forester", "canopy inventory", "Plot sampling", "Species keys", "Canopy cover", "Site comparison"],
  ["Visual storyteller", "storyboard", "Sequencing", "Framing", "Scene transitions"],
  ["Mathematical modeller", "sensitivity chart", "Interpolation", "Error bounds"],
  ["Supply planner", "replenishment schedule", "Demand variation", "Lead time", "Capacity", "Safety stock", "Lot sizing", "Reorder points"],
  ["Preservation architect", "survey drawing", "Measurement", "Elevation", "Scale"],
  ["Language instructor", "lesson portfolio", "Phonetics", "Fluency assessment", "Scaffolding", "Peer review"],
  ["Solar resource assessor", "yield comparison", "Insolation", "Shading", "Orientation"],
  ["天文科普策划", "观测记录表", "星图判读", "亮度比较", "观测设计", "展板设计"],
  ["舞台监督", "演出提示单", "剧本分析", "场次衔接", "排练记录"],
  ["艺术品编目员", "馆藏目录", "来源考证", "元数据标准", "实体识别", "版本辨识", "索引构建"],
  ["餐饮运营策划", "运营测算表", "供需预测", "原料盘点", "损耗核算", "流程设计"],
  ["Accessibility + oral history", "accessible transcript", "Interview structure", "Transcription", "Time codes", "Audio description"],
  ["Experimental typographer", "type specimen", "Letter spacing"],
] as const;

function scenario([role, artifact, ...topics]: typeof fields[number], index: number) {
  const zh = /\p{Script=Han}/u.test(role);
  const localized = index % 2 === 0 || zh;
  const id = (i: number) => localized ? (zh ? "技能" : "Axis_") + (i + 1) : "topic-" + (i + 1);
  const language = zh ? "zh-CN" : "en";
  const criteria = (topic: string) => zh
    ? ["使用给定材料独立完成" + topic + "并记录依据", "核对" + artifact + "中关于" + topic + "的误差并给出修改意见"]
    : ["Demonstrate " + topic + " on independent material", "Justify a revision to the " + artifact + " using evidence"];
  const skills = topics.map((name, i) => ({ id: id(i), name, category: "foundations", importance: "core",
    why: zh ? name + "是提交完整" + artifact + "时需要掌握的关键技能。" : name + " supports a defensible " + artifact + ".",
    masteryCriteria: criteria(name), resourceIds: ["ref-" + (i + 1)] }));
  const groups = index % 3 === 0 || skills.length === 1 ? [skills] : [skills.slice(0, 1), skills.slice(1)];
  const prerequisites = skills.slice(1).map((skill, i) => ({ skillId: skill.id, prerequisiteSkillId: id(index % 2 ? 0 : i) }));
  const resources = skills.map((skill, i) => ({ id: "ref-" + (i + 1), title: skill.name + (zh ? "公开课" : " workshop"),
    language, format: "course", cost: "free", estimatedMinutes: 1200 + i, sourceTier: "institutional", purpose: "primary" }));
  const citations = resources.map((r, i) => ({ type: "url_citation" as const, title: r.title, url: [
    "https://ocw.mit.edu/courses/synthetic-", "https://learn.microsoft.com/en-us/training/modules/synthetic-",
    "https://edu.alibabacloud.com/course/9"][(index + i) % 3] + String(1000 + 10 * index + i) }));
  const outline = {
    role: { id: localized ? (zh ? "领域角色" : "Role_Key") : "field-role", name: role,
      summary: zh ? "通过专门的知识学习和实践训练，完成可核验的" + artifact + "。" : "Apply the field methods to deliver a reviewed " + artifact + "." },
    skills, prerequisiteEdges: prerequisites, resources,
    stages: groups.map((part, i) => ({ id: localized ? "Phase_" + (i + 1) : "phase-" + (i + 1), name: "Phase " + (i + 1),
      weeks: part.length, outcome: skills[0]!.why, skillIds: part.map(s => s.id) })),
  };
  return { outline, citations, zh, artifact, role };
}
describe("role-independent generation", () => {
  it.each(fields.map((f, i) => ({ ...scenario(f, i), index: i })))("validates every activity and reference for $role",
    async ({ role, artifact, outline, citations, zh, index }) => {
      const { result, calls } = runSynthetic(role, (body, n) => {
        if (n === 1) return reply("Synthetic lesson sources", citations, 2);
        if (n === 2) return reply(outline);
        const input = dataOf(body);
        const entries = (input.assignments as Assignment[]).map(a => {
          const skill = input.skills.find((s: { id: string }) => s.id === a.skillId);
          const task = (zh ? { learn: "示范讲解", calibrate: "独立复核", reinforce: "迁移运用" }[a.kind] : a.kind) + " " + skill.name;
          const proof = (zh ? "提交注明修改理由的" : "Submit annotated ") + artifact + " " + task;
          const criterion = skill.masteryCriteria[0];
          const abbreviated = index % 3 === 0;
          return [a.key, { title: task, objective: criterion, whyNow: skill.why,
            steps: [{ label: task, minutes: 20 }, { label: proof, minutes: 25 }], buildTask: proof,
            completionCriteria: abbreviated ? criterion : [criterion], proofRequirement: proof,
            rubric: abbreviated ? skill.masteryCriteria[1] : [skill.masteryCriteria[1]] }];
        });
        return reply({ units: Object.fromEntries(entries.reverse()) });
      }, zh ? "zh-CN" : "en-US");
      const done = await result;
      const candidate = done.candidate!;
      expect(validateResearchCandidate(candidate, done.annotations, context).ready).toBe(true);
      expect(searchStatsSchema.parse(done.searchStats).firstPass?.activities?.adjusted).toBe(index % 3 ? 0 : 3 * outline.skills.length);
      expect(done.searchStats?.repair).toBe(false);
      expect(calls).toHaveLength(2 + Math.ceil(outline.skills.length / 3));
      expect(calls[0]!.tool_choice).toBe("required");
      expect(calls.slice(1).every(c => !c.tools && !c.messages[0]!.content.includes(role))).toBe(true);
      expect(candidate.role.name).toBe(role);
      expect(candidate.stages.map(s => s.skillIds)).toEqual(outline.stages.map(stage => stage.skillIds.map(id =>
        candidate.skills[outline.skills.findIndex(s => s.id === id)]!.id)));
      expect(candidate.prerequisiteEdges).toEqual(outline.prerequisiteEdges.map(edge => ({
        skillId: candidate.skills[outline.skills.findIndex(s => s.id === edge.skillId)]!.id,
        prerequisiteSkillId: candidate.skills[outline.skills.findIndex(s => s.id === edge.prerequisiteSkillId)]!.id,
      })));
      expect(candidate.resources.map(r => r.url)).toEqual(citations.map(c => c.url));
      for (const [i, s] of candidate.skills.entries()) {
        const activities = candidate.unitTemplates.filter(u => u.skillId === s.id);
        expect(activities.map(u => u.kind)).toEqual(["learn", "calibrate", "reinforce"]);
        for (const u of activities) {
          expect(u.primaryResourceId).toBe("ref-" + (i + 1));
          expect(u.title).toContain(outline.skills[i]!.name);
          expect(u.proofRequirement).toContain(artifact);
          expect(u.rubric).toEqual([s.masteryCriteria[1]]);
          expect(u.estimatedMinutes).toBe(45);
        }
      }
    });

  it("keeps the full subject and both disciplines when one side has many hints", () => {
    const [topic, other] = ["Data analytics & oral history", "海洋考古与数据可视化"];
    const search = courseSearch([topic!, other!]);
    expect(search.queries.every(row => row.length <= 4)).toBe(true);
    expect(search.queries[0]![0]).toContain(topic);
    expect(search.queries[0]!.join(" ")).toContain("oral history");
    expect(search.queries[1]!.join(" ")).toContain("海洋考古");
    const mixed = courseSearch(["Data analytics and cloud and software", "Usability testing"]);
    expect(mixed.courseLeads.some(l => l.url.includes("user-interface-design"))).toBe(true);
    expect(mixed.courseLeads.length).toBeLessThanOrEqual(6);
    expect(courseSearch(["Project Manager"]).courseLeads).toEqual([]);
    expect(courseSearch(["Developer"]).courseLeads).toEqual([]);
    expect(courseSearch(["project management"]).courseLeads.length).toBeGreaterThan(0);
  });

  it("retains a topic without preset leads and changes approach on fallback", async () => {
    const { outline, units } = drafts();
    const title = "Clock conservation / enamel finishing";
    const { result, calls } = runSynthetic(title, (_, n) =>
      [reply("No teaching match", [], 2), discovery(), reply(outline), reply({ units })][n - 1]!);
    await result;
    const queries = calls.slice(0, 2).map(c => dataOf(c).queries as string[]);
    expect(dataOf(calls[0]!).courseLeads).toHaveLength(0);
    expect(queries[0]).toContainEqual(expect.stringContaining(title));
    expect(queries[1]!.some(q => q.includes("enamel finishing") && !q.includes("Clock"))).toBe(true);
    expect(queries[1]!.every(q => !queries[0]!.some(first => q.includes(first)))).toBe(true);
    expect(calls[0]!.max_tool_calls! + calls[1]!.max_tool_calls!).toBe(10);
  });

  it("is invariant to a job rename given identical skill and evidence inputs", async () => {
    const compare = async (role: string) => {
      const { outline, units } = drafts();
      const { result, calls } = runSynthetic(role, (_, n) => [discovery(), reply(outline), reply({ units })][n - 1]!);
      const done = await result;
      return { stats: done.searchStats, usage: done.usage, content: done.candidate,
        system: calls.map(c => c.messages[0]!.content), assignments: dataOf(calls[2]!).assignments };
    };
    expect(await compare("Scientific illustrator")).toEqual(await compare("Unlisted job 731"));
  });
});
describe("evidence, structure and recovery boundaries", () => {
  it.each(["reference", "limited", "mixed aliases"])("requires a teaching result when search returns only %s", async mode => {
    const sample = validAnnotations[3]!;
    const trial = { ...sample, title: "Course with free trial" };
    const refs = mode === "reference" ? [validAnnotations[0]!] : mode === "limited" ? [trial] :
      [sample, { ...trial, url: sample.url + "?utm_source=duplicate" }];
    const { result, calls } = runSynthetic("Theatre production", () => reply("No teaching proof", refs, 1));
    await expect(result).rejects.toMatchObject({ draftFailure: "no-approved-sources", retryable: false,
      usage: { costMicros: 20000 }, searchStats: { firstPass: { search: false } } });
    expect(calls.map(c => c.tool_choice)).toEqual(["required", "required"]);
  });

  it("can use a confirmed supplemental course and keeps original access warnings", async () => {
    const { outline, units } = drafts();
    const warning = { ...validAnnotations[3]!, title: "Free for 7 days" };
    const { result, calls } = runSynthetic("Industrial planning", (_, n) =>
      [reply("Temporary access", [warning], 1), discovery(), reply(outline), reply({ units })][n - 1]!);
    const done = await result;
    expect(done.annotations).toContainEqual(warning);
    expect(done.candidate?.resources.some(r => r.url === warning.url)).toBe(false);
    expect(done.searchStats?.firstPass?.search).toBe(false);
    expect(calls.map(c => c.max_tool_calls)).toEqual([7, 3, undefined, undefined]);
    expect(validateResearchCandidate(done.candidate, done.annotations, context).ready).toBe(true);
  });

  it("keeps the existing fallback ceiling and does not call lessons with unverified evidence", async () => {
    const { result, calls } = runSynthetic("Field methods", () => reply("Reference only", [validAnnotations[0]!], 1, 1.85));
    await expect(result).rejects.toMatchObject({ code: "balance", usage: { costMicros: 1850000 } });
    expect(calls).toHaveLength(1);
  });

  it("keeps an exact shared course while collapsing identical edges and within-stage repetitions", async () => {
    const { outline, units } = drafts();
    outline.prerequisiteEdges.push({ ...outline.prerequisiteEdges[0]! });
    outline.stages[0]!.skillIds.push(outline.stages[0]!.skillIds[0]!);
    outline.skills[2]!.resourceIds.push("ref-3");
    for (const u of units) if (u.skillId === outline.skills[2]!.id) u.primaryResourceId = "ref-3";
    const { result } = runSynthetic("Text analysis", (_, n) =>
      [discovery(), reply(outline), reply({ units })][n - 1]!);
    const done = await result;
    expect(done.candidate!.prerequisiteEdges).toEqual(outline.prerequisiteEdges.slice(0, -1));
    expect(done.candidate!.resources.find(r => r.id === "ref-3")!.skillIds).toEqual(outline.skills.slice(1).map(s => s.id));
    expect(validateResearchCandidate(done.candidate, done.annotations, context).ready).toBe(true);
  });

  it.each(["case collision", "unknown endpoint", "cycle", "cross-stage", "title injection", "reference ID", "duplicate key",
    "duplicate cost", "spelling collision", "wrong units", "unknown authority"])("fails closed on %s", async failure => {
    const { outline } = drafts();
    const first = outline.skills[0]!;
    if (failure === "case collision") outline.skills[1]!.id = first.id.toUpperCase();
    if (failure === "unknown endpoint") outline.prerequisiteEdges[0]!.skillId = "Missing_node";
    if (failure === "cycle") outline.prerequisiteEdges.push({ skillId: first.id, prerequisiteSkillId: first.id });
    if (failure === "cross-stage") outline.stages[1]!.skillIds.push(first.id);
    if (failure === "title injection") first.id = "<script>unsafe</script>";
    if (failure === "reference ID") first.resourceIds[0] = "REF_1";
    if (failure === "spelling collision") Object.assign(first, { mastery_criteria: first.masteryCriteria });
    if (failure === "wrong units") Object.assign(outline.resources[0]!, { estimatedMinutes: "2h" });
    if (failure === "unknown authority") Object.assign(outline.resources[0]!, { sourceTier: "famous" });
    let raw = JSON.stringify(outline);
    if (failure === "duplicate key") raw = raw.replace('"role":', '"role":{},"role":');
    if (failure === "duplicate cost") raw = raw.replace('"cost":', '"cost":"paid","cost":');
    const { result, calls } = runSynthetic("New field", (_, n) => n === 1 ? discovery() : reply(raw));
    await expect(result).rejects.toMatchObject({ retryable: false, usage: { costMicros: 20000 } });
    expect(calls).toHaveLength(2);
  });

  it("maps explicit aliases throughout the outline without fabricating a new field", async () => {
    const { outline, units } = drafts();
    const raw = JSON.stringify(outline).replaceAll('"resourceIds":', '"resource_ids":')
      .replaceAll('"masteryCriteria":', '"mastery_criteria":').replaceAll('"skillId":', '"skill_id":')
      .replaceAll('"prerequisiteSkillId":', '"prerequisite_skill_id":').replaceAll('"skillIds":', '"skill_ids":')
      .replaceAll('"estimatedMinutes":', '"estimated_minutes":').replaceAll('"sourceTier":', '"source_tier":');
    const { result } = runSynthetic("Wildlife illustrator", (_, n) =>
      [discovery(), reply(raw), reply({ units })][n - 1]!);
    expect((await result).candidate?.skills).toEqual(outline.skills);
  });
});

describe("unassigned teaching evidence", () => {
  function unlinked(mode: "omitted" | "unlinked" | "price" | "no match" | "unknown" | "unverified" | "alias") {
    const { role, outline, citations } = scenario(fields[17], 17);
    const existing = outline.resources[0]!;
    outline.skills[0]!.resourceIds = [];
    if (mode === "omitted" || mode === "no match") outline.resources = [];
    if (mode === "unknown") existing.id = "ref-55";
    if (mode === "unverified") citations[0]!.url = validAnnotations[0]!.url;
    if (mode === "price") existing.cost = "paid";
    if (mode === "alias") existing.sourceTier = "community";
    const patch = { additions: mode === "no match" ? [] : [
      { skillId: outline.skills[0]!.id, resource: { ...existing, cost: "free", sourceTier: "institutional" } },
    ] };
    return runSynthetic(role, (b, n) => {
      if (n === 1) return reply("Lesson evidence", citations, 2);
      if (n === 2) return reply(outline);
      if (n === 3) return reply(patch);
      if (b.tools) return reply("No further matches", [], 1);
      const tasks = dataOf(b).assignments as Assignment[];
      return reply({ units: Object.fromEntries(tasks.map(a => [a.key, {
        title: "Spacing " + a.kind, objective: "Adjust spacing on a specimen", whyNow: "Evaluate the rhythm of a title.",
        steps: [{ label: "Compare titles", minutes: 30 }], buildTask: "Provide two annotated variants",
        completionCriteria: ["Both use the same text."], proofRequirement: "Submit the pair of specimens.",
        rubric: ["Explain an adjustment using a specific pair of letters."],
      }])) });
    });
  }

  it.each(["omitted", "unlinked"] as const)("requires explicit matching for %s resources", async mode => {
    const { result, calls } = unlinked(mode);
    const done = await result;
    expect(calls.map(b => b.response_format?.json_schema.name)).toEqual([undefined, "arc_outline", "arc_course_links", "arc_units"]);
    expect(calls[2]!.tools).toBeUndefined();
    if (mode === "unlinked") expect(dataOf(calls[2]!).fixedResources).toMatchObject([{ id: "ref-1", estimatedMinutes: 1200 }]);
    expect(done.candidate?.resources).toHaveLength(1);
    expect(done.candidate!.evidence).toHaveLength(1);
    expect(done.candidate!.resources[0]!.estimatedMinutes).toBe(1200);
    expect(done.searchStats?.firstPass?.outline).toBe(false);
    expect(validateResearchCandidate(done.candidate, done.annotations, context).ready).toBe(true);
  });
  it.each(["price", "unknown", "alias", "unverified", "no match"] as const)("blocks %s before lessons", async mode => {
    const { result, calls } = unlinked(mode);
    await expect(result).rejects.toMatchObject({ retryable: false });
    expect(calls.some(c => c.response_format?.json_schema.name === "arc_units")).toBe(false);
    if (mode === "price") expect(calls).toHaveLength(3);
    expect(calls.filter(c => c.tools).length).toBeLessThanOrEqual(2);
    expect(calls.length).toBeLessThanOrEqual(4);
  });
});
