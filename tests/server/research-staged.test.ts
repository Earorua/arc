// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { researchSuccessEnvelopeSchema, type ProviderCitationAnnotation } from "../../app/contracts/research";
import { validateResearchCandidate } from "../../app/server/research/package-validator";
import { RESEARCH_PROVIDER_VERSIONS } from "../../app/server/research/provider";
import { createExecutionRuntime } from "../../worker/research-executor/runtime";
import type { ExecutorEnvironment } from "../../worker/research-executor/environment";
import { TEST_BRIDGE_ENVIRONMENT } from "../helpers/research-bridge-fixture";
import { prepareSiteImport } from "../../app/server/research/site-import-validation";
import { readResearchPolicyConfiguration } from "../../app/server/research/production-policy";
import { TEST_PRODUCTION_ENVIRONMENT } from "../helpers/research-bridge-fixture";
import { createSiteImportFixture, validReceipt } from "../helpers/site-import-fixture";
import { createResearchPublicFixture } from "../helpers/research-public-fixture";
import { discovery, drafts, reply } from "../fixtures/research/staged-responses";
import { validAnnotations } from "../fixtures/research/valid-candidate";

const model = "moonshotai/kimi-k3";
const request = { role: "Data Product Manager", locale: "en-US" } as const;
const context = { ...RESEARCH_PROVIDER_VERSIONS, packageId: "staged-package", blueprintVersion: "2026.09.1",
  registryVersion: "2026.09.1", templateVersion: "2026.09.1", observedAt: "2026-12-29", expiresAt: "2027-01-29" };

function harness(responses: Array<Response | Error>, monoNow = () => 0, maximumMicros?: string) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const next = responses.shift();
    if (!next || next instanceof Error) throw next ?? new Error("Unexpected call");
    return next;
  });
  const environment = { ...TEST_BRIDGE_ENVIRONMENT, ARC_AI_RESEARCH_MAX_COST_MICROS: maximumMicros, OPENROUTER_API_KEY: "synthetic-staged-key",
    EXECUTOR_DB: { prepare: vi.fn() }, EXECUTOR_RECEIPTS: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
  } as unknown as ExecutorEnvironment;
  const { provider } = createExecutionRuntime(environment, { providerFetch: fetch, bridgeFetch: vi.fn(), monoNow });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  return { run: (role: string = request.role, locale: "en-US" | "zh-CN" = request.locale) => provider.research({ role, locale }), fetch, warn,
    bodies: () => fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body))) };
}

afterEach(() => { vi.restoreAllMocks(); });
describe("production staged Research", () => {
  const excluded = { ...validAnnotations[0]!, title: "Excluded marker", url: "http://ocw.mit.edu/courses/excluded/" };

  it.each([excluded.url, "https://127.0.0.1/excluded/", "https://user:opaque@ocw.mit.edu/courses/excluded/"])(
    "isolates rejected URLs before assigning references without buying another search (%s)", async url => {
      const { outline, units } = drafts();
      const notes = "Keep this access note " + validAnnotations[0]!.url + "\nExcluded marker " + url;
      const h = harness([reply(notes, [{ ...excluded, url }, ...validAnnotations], 3), reply(outline), reply({ units })]);
      const result = await h.run();
      expect(h.fetch).toHaveBeenCalledTimes(3);
      expect(result.usage).toMatchObject({ costMicros: 30000, webSearchRequests: 3 });
      expect(result.annotations).toEqual(validAnnotations);
      expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
      expect(h.bodies()[1].messages[1].content).toContain("Keep this access note");
      expect(JSON.stringify(h.bodies().slice(1))).not.toMatch(/excluded|opaque/i);
      expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/excluded|opaque|https?:/i);
    });

  it("keeps access warnings on duplicate citations and only attributes notes to exact retained links", async () => {
    const { outline, units } = drafts();
    outline.resources[3]!.format = "course";
    const duplicate = { ...validAnnotations[3]!, url: validAnnotations[3]!.url + "?utm_source=demo", title: "Free trial" };
    const notes = [
      "Not the same page " + validAnnotations[0]!.url + "-unrelated",
      "Mixed line " + validAnnotations[0]!.url + " " + excluded.url,
      "Open notes [lesson](" + validAnnotations[1]!.url + ")",
    ].join("\n");
    const h = harness([reply(notes, [...validAnnotations, excluded, duplicate], 2), reply(outline), reply({ units })]);
    const result = await h.run();
    expect(JSON.parse(h.bodies()[1].messages[1].content).notes).toBe(notes.split("\n")[2]);
    expect(result.annotations).toEqual([...validAnnotations, duplicate]);
    expect(result.candidate!.resources.some(r => r.id === "ref-4")).toBe(false);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.warn).toHaveBeenCalledOnce();
    expect(JSON.parse(h.warn.mock.calls[0]![0])).toEqual({
      event: "arc.research.citations-filtered", stage: "search", received: validAnnotations.length + 2, dropped: 1,
    });
  });

  it("stops before the outline if neither search has eligible retained citations", async () => {
    const other = { ...validAnnotations[0]!, url: "https://ocw.mit.edu.example.com/courses/x/" };
    const h = harness([reply("notes", [excluded, other], 1), reply("no hits", [other], 1)]);
    await expect(h.run("GIS Analyst")).rejects.toMatchObject({
      draftFailure: "no-approved-sources", charged: true, retryable: false, usage: { costMicros: 20000 },
      searchStats: { seen: 3, removed: 3, repair: true, stage: "supplement" },
    });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/GIS Analyst|https?:|Excluded marker/);
  });

  it.each(["notes", "title"])("checks the whole %s payload before discarding a URL", async field => {
    const dangerous = "<script>unsafe</script>";
    const bad = field === "title" ? { ...excluded, title: dangerous } : excluded;
    const h = harness([reply(field === "notes" ? dangerous + bad.url : "notes", [bad, ...validAnnotations], 1)]);
    await expect(h.run()).rejects.toMatchObject({ charged: true, usage: { costMicros: 10000 } });
    expect(h.fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(h.warn.mock.calls)).toContain("unsafe-content");
  });

  it("isolates rejected supplemental links while preserving the original source references", async () => {
    const { outline, units, extra, patch } = gap();
    const h = harness([discovery(), reply(outline), reply(excluded.url, [excluded, extra], 2), reply(patch), reply({ units })]);
    const result = await h.run();
    expect(result.annotations).toEqual([...validAnnotations, extra]);
    expect(h.bodies()[3].messages[1].content).toContain(extra.url);
    expect(h.bodies()[3].messages[1].content).not.toContain(excluded.url);
    expect(result.usage).toMatchObject({ costMicros: 50000, webSearchRequests: 5 });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("requires real search before a verified outline and authored lessons, producing one valid receipt payload", async () => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(3);
    const [search, plan, lessons] = h.bodies();
    expect(search).toMatchObject({ tool_choice: "required", tools: [{ type: "openrouter:web_search",
      parameters: { engine: "exa", allowed_domains: expect.arrayContaining(["ocw.mit.edu", "learn.microsoft.com"]) } }] });
    expect(search.response_format).toBeUndefined();
    expect(search.messages[0].content).toContain("United States");
    for (const body of [plan, lessons]) {
      expect(body.tools).toBeUndefined();
      expect(body.response_format.json_schema.strict).toBe(true);
    }
    for (const body of h.bodies()) expect(body).toMatchObject({ model, stream: false, reasoning: { effort: "low" },
      provider: { require_parameters: true, data_collection: "deny", zdr: true } });
    expect(plan.messages[1].content).toContain(validAnnotations[0]!.url);
    expect(result.usage).toEqual({ promptTokens: 60, completionTokens: 90, totalTokens: 150, costMicros: 30000, webSearchRequests: 3 });
    expect(result.candidate?.resources.map(r => r.url)).toEqual(validAnnotations.map(a => a.url));
    expect(result.candidate?.evidence).toHaveLength(6);
    expect(result.candidate?.unitTemplates.find(u => u.kind === "learn")?.checkpoints).toHaveLength(2);
    expect(validateResearchCandidate(JSON.parse(result.content), result.annotations, context)).toMatchObject({ ready: true });
    expect(h.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["empty shell", () => reply({ role: { summary: "" }, skills: [], stages: [], resources: [], evidence: [], unitTemplates: [] }, [], 0)],
    ["claims citations with no searches", () => reply("notes", validAnnotations, 0)],
    ["real search but missing citations", () => reply("notes", [], 1)],
    ["unverified publisher", () => reply("notes", [{ ...validAnnotations[0]!, url: "https://www.woshipm.com/online/3569229.html" }], 1)],
    ["lookalike host", () => reply("notes", [{ ...validAnnotations[0]!, url: "https://ocw.mit.edu.example.com/courses/x/" }], 1)],
  ] as const)("stops before generating a plan for %s", async (_, first) => {
    const attempts = _ === "empty shell" || _ === "claims citations with no searches" ? 1 : 2;
    const h = harness([first(), reply("no suitable source", [], 1)]);
    await expect(h.run()).rejects.toMatchObject({ charged: true, retryable: false, usage: { costMicros: 10000 * attempts } });
    expect(h.fetch).toHaveBeenCalledTimes(attempts);
    expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/Data Product|https:|synthetic-staged-key/);
  });

  it.each(["unseen-id", "paid-only", "trial", "cycle", "empty", "injected-url", "untrusted-tier"] as const)(
    "rejects an invalid plan before lesson generation (%s)", async mutation => {
      const { outline } = drafts();
      const citations = structuredClone(validAnnotations) as ProviderCitationAnnotation[];
      if (mutation === "unseen-id") outline.resources[0]!.id = "ref-99";
      if (mutation === "paid-only") outline.resources[0]!.cost = outline.resources[1]!.cost = "paid";
      if (mutation === "trial") {
        outline.resources[2]!.format = "course";
        citations.push({ ...citations[2]!, title: "Free trial" });
      }
      if (mutation === "cycle") outline.prerequisiteEdges.push({ skillId: "data-modeling", prerequisiteSkillId: "experimentation" });
      if (mutation === "empty") outline.skills = [];
      if (mutation === "injected-url") Object.assign(outline.resources[0]!, { url: "https://example.com/injected" });
      if (mutation === "untrusted-tier") outline.resources[0]!.sourceTier = outline.resources[1]!.sourceTier = "community";
      const attempts = mutation === "paid-only" || mutation === "trial" ? 3 : 2;
      const h = harness([reply("notes", citations, 1), reply(outline), reply("no suitable match", [], 1)]);
      await expect(h.run()).rejects.toMatchObject({ charged: true, usage: { costMicros: 10000 * attempts } });
      expect(h.fetch).toHaveBeenCalledTimes(attempts);
    });

  it.each(["paid", "mixed"] as const)("removes an uncovered %s primary only from affected skills", async cost => {
    const { outline, units } = drafts();
    // The first skill has two primary materials, the second has a proper alternative.
    const shared = outline.resources[2]!;
    shared.cost = cost;
    outline.skills[0]!.resourceIds = ["ref-1", shared.id];
    outline.resources.splice(1, 1);
    const h = harness([discovery(), reply(outline), reply({ units })]);
    const result = await h.run();
    const candidate = result.candidate!;
    expect(h.fetch).toHaveBeenCalledTimes(3);
    expect(result.usage?.costMicros).toBe(30000);
    expect(candidate.skills[0]!.resourceIds).toEqual(["ref-1"]);
    expect(candidate.resources.find(r => r.id === shared.id)).toMatchObject({ cost, purpose: "primary", skillIds: ["product-analytics"] });
    expect(candidate.evidence.some(e => e.skillId === "data-modeling" && e.resourceId === shared.id)).toBe(false);
    expect(candidate.unitTemplates.filter(u => u.skillId === "product-analytics")
      .every(u => u.alternativeResourceIds.includes("ref-4"))).toBe(true);
    expect(validateResearchCandidate(candidate, result.annotations, context)).toMatchObject({ ready: true });
    const lessonInput = JSON.parse(h.bodies()[2].messages[1].content);
    expect(lessonInput.skills[0].resourceIds).toEqual(["ref-1"]);
    expect(lessonInput.resources.find((r: { id: string }) => r.id === shared.id).skillIds).toEqual(["product-analytics"]);
  });

  it("drops a redundant trial with duplicate citation titles and preserves the full audit trail", async () => {
    const { outline, units } = drafts();
    outline.resources[3]!.format = "course";
    const annotations = [...validAnnotations, { ...validAnnotations[3]!, url: validAnnotations[3]!.url + "?utm_source=test", title: "Free trial" }];
    const h = harness([reply("grounded notes", annotations, 2), reply(outline), reply({ units })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(3);
    expect(result.annotations).toHaveLength(annotations.length);
    expect(result.candidate!.resources.some(r => r.id === "ref-4")).toBe(false);
    expect(result.candidate!.skills[1]!.resourceIds).toEqual(["ref-3"]);
    expect(result.candidate!.evidence).toHaveLength(5);
    expect(h.bodies()[2].messages[1].content).not.toContain("ref-4");
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it.each(["conditional", "no-alternative", "trial-alternative", "unlinked", "reference"] as const)(
    "retains the access failure after one unsuccessful targeted search (%s)", async problem => {
      const { outline } = drafts();
      const source = outline.resources[2]!;
      const other = outline.resources[3]!;
      source.cost = "mixed";
      if (problem === "conditional") Object.assign(source, { title: "Private course — free for 7 days", format: "course", cost: "free" });
      if (problem === "trial-alternative") Object.assign(other, { title: "Private course — free trial", format: "practice" });
      if (problem === "no-alternative") other.cost = "paid";
      if (problem === "reference") other.purpose = "reference";
      if (problem === "unlinked") {
        outline.skills[1]!.resourceIds = [source.id];
        outline.skills[0]!.resourceIds.push(other.id);
      }
      const h = harness([discovery(), reply(outline), reply("no eligible matches", [], 2)]);
      const detail = problem === "conditional" || problem === "trial-alternative" ? "unverified-free-access" : "missing-free-alternative";
      await expect(h.run()).rejects.toMatchObject({ draftFailure: detail, retryable: false, charged: true, usage: { costMicros: 30000 } });
      expect(h.fetch).toHaveBeenCalledTimes(3);
      expect(JSON.parse(String(h.warn.mock.calls[0]![0]))).toMatchObject({ stage: "supplement", reason: detail, calls: 3 });
      expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/Private course|https:|product-analytics|ref-3/);
    });

  it("never repairs away the only core authority or an unknown source", async () => {
    for (const mutation of ["core", "unseen", "duplicate"]) {
      const { outline } = drafts();
      Object.assign(outline.resources[3]!, { purpose: "primary", cost: "paid", sourceTier: "institutional" });
      if (mutation === "core") outline.resources[2]!.sourceTier = "practitioner";
      if (mutation === "unseen") outline.skills[1]!.resourceIds.push("ref-99");
      if (mutation === "duplicate") outline.resources.push({ ...outline.resources[3]! });
      const h = harness([discovery(), reply(outline)]);
      await expect(h.run()).rejects.toMatchObject({ retryable: false, usage: { costMicros: 20000 } });
      expect(h.fetch).toHaveBeenCalledTimes(2);
    }
  });

  function gap() {
    const { outline, units } = drafts();
    const skill = outline.skills[1]!;
    const primary = outline.resources[2]!;
    primary.purpose = "reference";
    const resource = { ...primary, purpose: "primary" as const, id: "ref-7", title: "Product analytics fundamentals", format: "course" as const };
    const extra: ProviderCitationAnnotation = { ...validAnnotations[2]!, title: resource.title,
      url: "https://ocw.mit.edu/courses/synthetic-product-analytics/" };
    for (const unit of units) if (unit.skillId === skill.id) unit.primaryResourceId = resource.id;
    return { outline, units, skill, extra, resource, patch: { additions: [{ skillId: skill.id, resource }] } };
  }

  it.each([
    ["Geospatial cartography", "11-205-introduction-to-spatial-analysis"],
    ["交互设计师", "user-interface-design"],
    ["Cloud architecture", "cloud"],
    ["SQL engineer", "cs50.harvard.edu/sql"],
    ["Machine learning engineer", "machine-learning"],
  ])("selects reviewed course leads by topic without turning them into citations (%s)", async (role, page) => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units })]);
    const result = await h.run(role);
    const [search, plan] = h.bodies();
    const leads = JSON.parse(search.messages[1].content).courseLeads;
    expect(leads.length).toBeLessThanOrEqual(6);
    expect(JSON.stringify(leads)).toContain(page);
    expect(JSON.parse(plan.messages[1].content).sources.map((s: { url: string }) => s.url).sort())
      .toEqual(validAnnotations.map(a => a.url).sort());
    expect(result.annotations).toEqual(validAnnotations);
    expect(result.searchStats).toEqual({ seen: 6, removed: 0, repair: false, stage: "lessons", stages: ["search", "outline", "lessons"],
      lessons: { expected: 9, accepted: 9, matched: 9, requested: 0 },
      firstPass: { search: true, outline: true, activities: { adjusted: 9, rescheduled: 0, missing: 0,
        resource: 0, timing: 0, format: 0, fields: {} } } });
  });

  it("prefers matching teaching pages by authority without changing original reference IDs", async () => {
    const { outline, units } = drafts();
    const extra = ["https://edu.alibabacloud.com/course/767", "https://cs50.harvard.edu/sql/",
      "https://ocw.mit.edu/courses/11-205-introduction-to-spatial-analysis-fall-2019/"].map(url => ({ ...validAnnotations[1]!, url }));
    const h = harness([reply("notes", [...validAnnotations, ...extra], 3), reply(outline), reply({ units })]);
    await h.run("Data Analyst");
    const plan = JSON.parse(h.bodies()[1].messages[1].content);
    expect(plan.suggestedIds).toEqual(["ref-8", "ref-4", "ref-7"]);
    expect(plan.sources[8].url).toBe(extra[2]!.url);
    expect(plan.sources.map((s: { id: string }) => s.id)).toEqual(Array.from({ length: 9 }, (_, i) => "ref-" + (i + 1)));
  });

  it("can replace a bad local match via one targeted search without resending rejected content", async () => {
    const { outline, extra, units, patch } = gap();
    const unused = { ...extra, url: "https://ocw.mit.edu/courses/another-course/" };
    const invalid = { additions: [{ ...patch.additions[0], resource: { ...patch.additions[0]!.resource, id: "ref-99" } }] };
    patch.additions[0]!.resource.id = "ref-8";
    for (const u of units) if (u.primaryResourceId === "ref-7") u.primaryResourceId = "ref-8";
    const h = harness([reply("notes", [...validAnnotations, unused], 1), reply(outline), reply(invalid),
      reply("course", [extra], 1), reply(patch), reply({ units })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(h.bodies().slice(3))).not.toContain("ref-99");
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("uses a single fallback search after an unusable batch, never repeating the first query", async () => {
    const { outline, units } = drafts();
    const h = harness([reply("private notes", [excluded], 4), discovery(), reply(outline), reply({ units })]);
    const result = await h.run("Spatial data analyst");
    const [search, fallback, plan] = h.bodies();
    expect(fallback.tool_choice).toBe("required");
    expect(fallback.messages[0].content).toContain("broader subject");
    expect(fallback.messages[1].content).not.toMatch(/private notes|excluded/);
    expect(JSON.parse(fallback.messages[1].content).queries).not.toEqual(JSON.parse(search.messages[1].content).queries);
    expect(fallback.max_tool_calls + search.max_tool_calls).toBe(10);
    expect(plan.response_format.json_schema.name).toBe("arc_outline");
    expect(result.searchStats).toEqual({ seen: 7, removed: 1, repair: true, stage: "lessons", stages: ["search", "supplement", "outline", "lessons"],
      lessons: { expected: 9, accepted: 9, matched: 9, requested: 0 },
      firstPass: { search: false, outline: true, activities: { adjusted: 9, rescheduled: 0, missing: 0,
        resource: 0, timing: 0, format: 0, fields: {} } } });
    expect(result.usage).toMatchObject({ costMicros: 40000, webSearchRequests: 7 });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(4);
  });

  it("never funds a second fallback or accepts a supplemental batch without confirmed search", async () => {
    const { outline } = gap();
    const h = harness([reply("none", [], 1), discovery(), reply(outline)]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: "missing-primary", usage: { costMicros: 30000 } });
    expect(h.fetch).toHaveBeenCalledTimes(3);
    const noSearch = harness([reply("none", [], 1), reply("notes", validAnnotations, 0)]);
    await expect(noSearch.run()).rejects.toMatchObject({ draftFailure: "supplement-unconfirmed" });
    expect(noSearch.fetch).toHaveBeenCalledTimes(2);
    const budget = harness([reply("none", [], 1, 1.9)], () => 0, "3000000");
    await expect(budget.run()).rejects.toMatchObject({ code: "balance", usage: { costMicros: 1900000 } });
    expect(budget.fetch).toHaveBeenCalledOnce();
  });

  it.each(["paid", "trial"])("repairs an unusable %s primary with a new open course only for that skill", async mode => {
    const { outline, units, skill, extra, patch } = gap();
    Object.assign(outline.resources[2]!, { purpose: "primary", cost: mode === "trial" ? "free" : "paid",
      format: "course", title: mode === "trial" ? "Free trial" : "Subscription" });
    outline.resources[3]!.purpose = "reference";
    const h = harness([discovery(), reply(outline), reply("verified", [extra], 2), reply(patch), reply({ units })]);
    const result = await h.run();
    const search = JSON.parse(h.bodies()[2].messages[1].content);
    expect(search.skills).toMatchObject([{ id: skill.id, hasFreeAlternative: false }]);
    expect(search.courseLeads.length).toBeGreaterThan(0);
    expect(search.skills[0].queries.length).toBeGreaterThan(1);
    expect(result.candidate!.skills[0]!.resourceIds).toEqual(outline.skills[0]!.resourceIds);
    expect(result.candidate!.skills[1]!.resourceIds).toEqual(["ref-4", "ref-7"]);
    expect(result.candidate!.resources.some(r => r.id === "ref-3")).toBe(false);
    expect(result.searchStats).toMatchObject({ repair: true });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(5);
  });

  it("isolates a bad sibling correction while looking up only the remaining gap", async () => {
    const { outline, units, extra, patch, resource } = gap();
    outline.resources[0]!.purpose = "reference";
    const second = { ...extra, url: "https://learn.microsoft.com/en-us/training/modules/synthetic-modeling/", title: "Data modeling" };
    const bad = { skillId: "data-modeling", resource: { ...resource, id: "ref-99" } };
    for (const u of units) if (u.skillId === bad.skillId) u.primaryResourceId = "ref-8";
    const h = harness([reply("notes", [...validAnnotations, extra], 4), reply(outline),
      reply({ additions: [...patch.additions, bad] }), reply("more", [second], 1),
      reply({ additions: [{ skillId: bad.skillId, resource: { ...resource, id: "ref-8", title: second.title } }] }), reply({ units })]);
    const result = await h.run();
    expect(JSON.parse(h.bodies()[3].messages[1].content).skills).toMatchObject([{ id: bad.skillId }]);
    expect(h.bodies()[3].messages[1].content).not.toContain("ref-99");
    expect(result.candidate!.resources.slice(6).map(r => r.skillIds)).toEqual([["product-analytics"], ["data-modeling"]]);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("preserves complete course estimates without changing lesson time or evidence", async () => {
    const { outline, units } = drafts();
    const estimates = [721, 720, 2400, null, 1, 60];
    outline.resources.forEach((resource, i) => { resource.estimatedMinutes = estimates[i] ?? null; });
    const h = harness([discovery(), reply({ arc_outline: outline }), reply({ units })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(3);
    const schema = h.bodies()[1].response_format.json_schema.schema.properties.resources.items;
    expect(schema.required).toContain("estimatedMinutes");
    expect(schema.properties.estimatedMinutes.anyOf[0].maximum).toBeGreaterThanOrEqual(2400);
    expect(h.bodies()[1].messages[0].content).toContain("full course duration");
    const candidate = result.candidate!;
    expect(candidate.resources.map(r => r.estimatedMinutes)).toEqual(estimates);
    expect(candidate.resources.map(r => r.url)).toEqual(validAnnotations.map(a => a.url));
    expect(candidate.unitTemplates).toHaveLength(units.length);
    for (const { skillId, kind, steps } of units) {
      const lesson = candidate.unitTemplates.find(u => u.skillId === skillId && u.kind === kind);
      expect(lesson?.estimatedMinutes).toBe(steps.reduce((sum, step) => sum + step.minutes, 0));
    }
    const checked = validateResearchCandidate(candidate, result.annotations, context);
    expect(checked.ready && checked.package.blueprint.resources.map(r => r.estimatedMinutes)).toEqual(estimates);
  });

  it("keeps a verified course patch with an oversized course estimate without another search", async () => {
    const { outline, units, extra, patch, resource } = gap();
    resource.estimatedMinutes = 1200;
    const h = harness([reply("grounded notes", [...validAnnotations, extra], 3), reply(outline),
      reply({ arc_course_links: patch }), reply({ units })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(4);
    expect(result.candidate?.resources.find(r => r.id === resource.id)).toMatchObject({ estimatedMinutes: 1200, url: extra.url });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it.each([0, -1, 721.5, "1440", Number.MAX_SAFE_INTEGER + 1, undefined])(
    "still rejects malformed course estimates (%s)", async estimatedMinutes => {
      const { outline } = drafts();
      Object.assign(outline.resources[0]!, { estimatedMinutes });
      const h = harness([discovery(), reply(outline)]);
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "outline-format" });
      expect(h.fetch).toHaveBeenCalledTimes(2);
    });

  it("repairs only an uncovered skill from the existing search, then completes only missing lessons", async () => {
    const { outline, units, skill, extra, patch } = gap();
    const citations = [...validAnnotations, extra];
    const h = harness([reply("grounded notes", citations, 3), reply(outline), reply(patch),
      reply({ units: units.slice(1) }), reply({ units: units.slice(0, 1) })]);
    const result = await h.run();
    expect(result.usage).toMatchObject({ costMicros: 50000, webSearchRequests: 3 });
    expect(h.fetch).toHaveBeenCalledTimes(5);
    const repair = h.bodies()[2];
    expect(repair.tools).toBeUndefined();
    expect(repair.response_format.json_schema).toMatchObject({ name: "arc_course_links", strict: true });
    const payload = JSON.parse(repair.messages[1].content);
    expect(payload.skills.map((s: { id: string }) => s.id)).toEqual([skill.id]);
    expect(payload.sources).toMatchObject([{ id: "ref-7", url: extra.url }]);
    const c = result.candidate!;
    expect(c.skills[0]).toEqual(outline.skills[0]);
    expect(c.skills[1]).toEqual({ ...skill, resourceIds: [...skill.resourceIds, "ref-7"] });
    expect(c.skills[2]).toEqual(outline.skills[2]);
    expect(c.stages).toEqual(outline.stages);
    expect(c.resources.slice(0, 6)).toMatchObject(outline.resources);
    expect(c.resources[6]).toMatchObject({ url: extra.url, provider: "MIT", skillIds: [skill.id] });
    expect(result.annotations).toEqual(citations);
    expect(validateResearchCandidate(c, result.annotations, context).ready).toBe(true);
  });

  it("targets missing primary courses only and preserves original citation indices across searches", async () => {
    const { outline, units, extra, patch } = gap();
    const extraCitations = [validAnnotations[1]!, { ...extra, url: "https://www.woshipm.com/online/3569229.html" }, extra];
    const h = harness([discovery(), reply(outline), reply("new open material", extraCitations, 2), reply(patch), reply({ units })]);
    const result = await h.run();
    const [search, , targeted, repair] = h.bodies();
    expect(targeted).toMatchObject({ tool_choice: "required", max_tool_calls: 3, tools: [{ type: "openrouter:web_search",
      parameters: { max_uses: 3, max_total_results: 15, allowed_domains: search.tools[0].parameters.allowed_domains } }] });
    expect(search.max_tool_calls + targeted.max_tool_calls).toBeLessThanOrEqual(10);
    expect(search.tools[0].parameters.max_total_results + targeted.tools[0].parameters.max_total_results).toBeLessThanOrEqual(50);
    expect(targeted.messages[1].content).toContain("Product analytics");
    expect(targeted.messages[1].content).not.toMatch(/experiment|modeling|ref-1/i);
    expect(targeted.messages[0].content).toContain("United States");
    expect(repair.tools).toBeUndefined();
    expect(repair.messages[1].content).not.toContain("woshipm");
    expect(result.annotations).toEqual([...validAnnotations, ...extraCitations]);
    expect(result.usage).toMatchObject({ costMicros: 50000, webSearchRequests: 5 });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("keeps the first accepted correction and searches only for unresolved gaps", async () => {
    const { outline, units, extra, patch, resource } = gap();
    outline.resources[0]!.purpose = "reference";
    for (const u of units) if (u.skillId === "data-modeling") u.primaryResourceId = "ref-8";
    const second = { ...extra, url: "https://learn.microsoft.com/en-us/training/modules/synthetic-modeling/", title: "Data modeling" };
    const h = harness([reply("notes", [...validAnnotations, extra], 4), reply(outline), reply(patch),
      reply("more", [second], 1), reply({ additions: [{ skillId: "data-modeling", resource: { ...resource, id: "ref-8", title: second.title } }] }),
      reply({ units })]);
    const result = await h.run();
    expect(h.bodies()[3].messages[1].content).not.toContain("Product analytics");
    expect(h.bodies()[4].messages[1].content).not.toContain("ref-7");
    expect(result.candidate!.resources.slice(6).map(r => r.skillIds)).toEqual([["product-analytics"], ["data-modeling"]]);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it.each(["overwrite", "invent", "url", "duplicate", "relabel", "extra", "tier", "reference-only", "trial", "paid", "no-change"] as const)(
    "never widens an outline correction or retries invalid evidence (%s)", async kind => {
      const { outline, extra, patch, resource } = gap();
      const entry = patch.additions[0]!;
      if (kind === "overwrite") entry.skillId = "data-modeling";
      if (kind === "invent") resource.id = "ref-8";
      if (kind === "url") Object.assign(resource, { url: extra.url });
      if (kind === "duplicate") patch.additions.push(entry);
      if (kind === "relabel") resource.id = "ref-3";
      if (kind === "extra") Object.assign(patch, { stages: [] });
      if (kind === "reference-only") Object.assign(resource, { purpose: "reference" });
      if (kind === "tier") resource.sourceTier = "community";
      if (kind === "trial") resource.title = "Private course free for 7 days";
      if (kind === "paid") {
        resource.cost = "paid";
        outline.resources[3]!.purpose = "reference";
      }
      if (kind === "no-change") patch.additions = [];
      const h = harness([discovery(), reply(outline), reply("notes", [extra], 1), reply(patch)]);
      await expect(h.run()).rejects.toMatchObject({ charged: true, retryable: false, usage: { costMicros: 40000 },
        draftFailure: kind === "no-change" ? "missing-primary" : "outline-repair" });
      expect(h.fetch).toHaveBeenCalledTimes(4);
      expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/Product analytics|Private course|https:|ref-7/);
    });

  it.each(["no-hit", "limited", "unapproved", "duplicate", "no-search", "duplicate-trial"] as const)(
    "stops after one fruitless supplemental search (%s)", async kind => {
      const { outline, extra } = gap();
      const found = kind === "no-hit" ? [] : kind === "limited" ? [{ ...extra, title: "Free trial" }]
        : kind === "unapproved" ? [{ ...extra, url: "https://www.woshipm.com/online/3569229.html" }]
        : kind === "duplicate" ? [validAnnotations[0]!] : kind === "duplicate-trial"
        ? [extra, { ...extra, url: extra.url + "?utm_source=new", title: "Free trial" }] : [extra];
      const h = harness([discovery(), reply(outline), reply("notes", found, kind === "no-search" ? 0 : 2)]);
      await expect(h.run()).rejects.toMatchObject({ charged: true, retryable: false, usage: { costMicros: 30000 },
        draftFailure: kind === "no-search" ? "supplement-unconfirmed" : "missing-primary", failureSkill: "Product analytics" });
      expect(h.fetch).toHaveBeenCalledTimes(3);
    });

  it("checks the graph and shared spending limit before paying for supplemental search", async () => {
    const { outline } = gap();
    const h = harness([discovery(), reply(outline, [], 0, 2.1)]);
    await expect(h.run()).rejects.toMatchObject({ code: "balance", usage: { costMicros: 2110000 } });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    outline.prerequisiteEdges.push({ skillId: "data-modeling", prerequisiteSkillId: "experimentation" });
    const cyclic = harness([discovery(), reply(outline)]);
    await expect(cyclic.run()).rejects.toMatchObject({ draftFailure: "outline-skills" });
    expect(cyclic.fetch).toHaveBeenCalledTimes(2);
  });

  it("lets an intermediate skill omit unverifiable links and requires real coverage before lesson generation", async () => {
    const { outline, skill, units, patch, extra } = gap();
    outline.resources = outline.resources.filter(r => !skill.resourceIds.includes(r.id));
    skill.resourceIds = [];
    const h = harness([discovery(), reply(outline), reply({ additions: [] }), reply("supplement", [extra], 2),
      reply(patch), reply({ units: units.slice(1) }), reply({ units: units.slice(0, 1) })]);
    const result = await h.run();
    const [, plan, local, search, update, lessons, fix] = h.bodies();
    const ids = plan.response_format.json_schema.schema.properties.skills.items.properties.resourceIds;
    expect(ids.minItems ?? 0).toBe(0);
    expect(plan.messages[0].content).toContain("empty resourceIds");
    expect(JSON.parse(local.messages[1].content).skills).toHaveLength(1);
    expect(search.tool_choice).toBe("required");
    for (const [body, refs] of [[local, ["ref-3", "ref-4"]], [update, ["ref-7"]]]) {
      expect(body.response_format.json_schema).toMatchObject({ name: "arc_course_links", strict: true });
      const additions = body.response_format.json_schema.schema.properties.additions;
      expect(additions.maxItems).toBe(1);
      expect(additions.items.properties.skillId.enum).toEqual([skill.id]);
      expect(additions.items.properties.resource.properties.id.enum).toEqual(refs);
    }
    expect(JSON.parse(lessons.messages[1].content).skills[1].resourceIds).toEqual(["ref-7"]);
    expect(JSON.parse(fix.messages[1].content).slots).toHaveLength(1);
    expect(result.candidate!.skills[1]!.resourceIds).toEqual(["ref-7"]);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(result.usage).toMatchObject({ costMicros: 70000, webSearchRequests: 5 });
    expect(h.fetch).toHaveBeenCalledTimes(7);
  });

  it.each([false, true])("recovers a missing UX Designer primary using Stanford CS147 (lesson correction %s)", async repair => {
    const { outline, units, skill, extra, patch, resource } = gap();
    const role = "UX Designer";
    outline.role = { id: "ux-designer", name: role, summary: "Design and evaluate accessible, usable interfaces with observed evidence." };
    skill.name = "Usability testing";
    skill.why = "Observed task completion helps designers find interaction problems.";
    skill.masteryCriteria = ["Write a neutral task prompt for a participant.", "Classify observed difficulties by severity."];
    extra.url = "https://hci.stanford.edu/courses/cs147/2026/au/lectures/14-usability-testing.pdf";
    extra.title = resource.title = "CS147 Usability Testing";
    const uxReply = (data: unknown) => reply(JSON.stringify(data).replaceAll(skill.id, "usability-testing"));
    const first = structuredClone(units);
    const target = units.findIndex(u => u.skillId === skill.id && u.kind === "learn");
    if (repair) first[target]!.steps = [{ label: "Test", minutes: 475 }, { label: "Report", minutes: 10 }];
    const h = harness([discovery(), uxReply(outline), reply("A Stanford lecture", [extra], 1), uxReply(patch),
      uxReply({ units: first }), ...(repair ? [uxReply({ units: [units[target]] })] : [])]);
    const result = await h.run(role);
    const targeted = JSON.parse(h.bodies()[2].messages[1].content);
    expect(targeted).toMatchObject({ role, skills: [{ id: "usability-testing", name: skill.name }] });
    expect(h.fetch).toHaveBeenCalledTimes(repair ? 6 : 5);
    if (repair) {
      const correction = JSON.parse(h.bodies()[5].messages[1].content);
      expect(correction.corrections).toEqual([{ skillId: "usability-testing", kind: "learn", reason: "lesson-timing",
        allowedPrimaryIds: [resource.id] }]);
      expect(correction.resources).toMatchObject([{ id: resource.id, purpose: "primary", provider: "Stanford University" }]);
      expect(result.candidate!.unitTemplates.map(u => u.title).sort()).toEqual(units.map(u => u.title).sort());
    }
    expect(result.candidate!.role).toEqual(outline.role);
    expect(result.candidate!.resources.at(-1)).toMatchObject({
      provider: "Stanford University", url: extra.url, skillIds: ["usability-testing"], purpose: "primary",
    });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("permits paid company training only alongside the verified free alternative on this skill", async () => {
    const { outline, units, extra, patch, resource } = gap();
    resource.cost = "paid";
    extra.url = "https://www.skills.google/paths/128";
    const h = harness([discovery(), reply(outline), reply("notes", [extra], 1), reply(patch), reply({ units })]);
    const result = await h.run();
    expect(result.candidate!.resources[6]).toMatchObject({ cost: "paid", provider: "Google" });
    expect(result.candidate!.unitTemplates.filter(u => u.skillId === "product-analytics")
      .every(u => u.alternativeResourceIds.includes("ref-4"))).toBe(true);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("does not remove a verified course after conflicting access evidence in a later citation", async () => {
    const { outline, extra } = gap();
    outline.resources[5]!.format = "course";
    const conflict = { ...validAnnotations[5]!, title: "Limited time free" };
    const h = harness([discovery(), reply(outline), reply("more", [conflict, extra], 1)]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: "outline-repair", usage: { costMicros: 30000 } });
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });

  it("won't reuse a supplemental citation after missing usage, exceed tool limits, or leak an unsafe skill label", async () => {
    const { outline, extra, patch } = gap();
    const h = harness([discovery(), reply(outline), reply("more", [extra], undefined), reply(patch)]);
    await expect(h.run()).rejects.toMatchObject({ charged: true, usage: null, billedMicros: 30000 });
    expect(h.fetch).toHaveBeenCalledTimes(3);
    const tooMany = harness([discovery(), reply(outline), reply("more", [extra], 4), reply(patch)]);
    await expect(tooMany.run()).rejects.toMatchObject({ charged: true, usage: { costMicros: 30000 } });
    expect(tooMany.fetch).toHaveBeenCalledTimes(3);
    outline.skills[1]!.name = "https://private.example";
    const unsafe = harness([discovery(), reply(outline), reply("none", [], 1)]);
    const err = await unsafe.run().catch(error => error);
    expect(err.draftFailure).toBe("missing-primary");
    expect(err.failureSkill).toBeUndefined();
    expect(JSON.stringify(unsafe.warn.mock.calls)).not.toContain("private.example");
  });

  it("imports the new course and the original evidence once through workflow recovery", async () => {
    const { outline, extra, patch, units } = gap();
    const replies = [discovery(), reply(outline), reply("supplement", [extra], 1), reply(patch), reply({ units })];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => replies.shift()!);
    const f = await createResearchPublicFixture({ stagedFetch: fetch });
    try {
      const mutation = { ...request, mutationId: "supplement-success-01" };
      const start = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
      const { run } = researchSuccessEnvelopeSchema.parse(await start.json());
      const job = await f.ownedJob("owner-a", run.id);
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.reopen();
      await f.runCron();
      const recover = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
      const restored = researchSuccessEnvelopeSchema.parse(await (await f.dispatch(recover, "owner-a")).json()).run;
      expect(restored).toMatchObject({ state: "ready", id: run.id });
      expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
        .toEqual({ status: "settled", settled_micros: 50000 });
      const saved = f.siteDb.database.prepare("SELECT canonical_url FROM research_source_audits").all();
      expect(saved).toHaveLength(7);
      expect(saved).toContainEqual({ canonical_url: extra.url });
      expect(f.businessCounts()).toMatchObject({ research_packages: 1, research_runs: 1, research_site_imports: 1 });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(f.workflowCreates()).toBe(1);
    } finally { await f.dispose(); }
  }, 30000);

  it("recovers a safe missing skill label only for the owner and new clients, settling the searches once", async () => {
    const { outline } = gap();
    const replies = [discovery(), reply(outline), reply("no matches", [], 2)];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => replies.shift()!);
    const f = await createResearchPublicFixture({ stagedFetch: fetch });
    try {
      const mutation = { ...request, mutationId: "outline-supplement-01" };
      const start = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
      const { run } = researchSuccessEnvelopeSchema.parse(await start.json());
      const job = await f.ownedJob("owner-a", run.id);
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.reopen();
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.runCron();
      for (const version of ["4", "3", "2", "1", "unknown"]) {
        const recovery = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
        recovery.headers.set("x-arc-research-draft-detail", version);
        const body = await (await f.dispatch(recovery, "owner-a")).json();
        const restored = researchSuccessEnvelopeSchema.parse(body).run;
        expect(restored).toMatchObject({ state: "failed", failureCategory: "invalid-result", retryable: false, id: run.id });
        if (version === "4" || version === "3") expect(restored).toMatchObject({ failureDetail: "missing-primary", failureSkill: "Product analytics" });
        else {
          expect(restored).not.toHaveProperty("failureSkill");
          if (version === "unknown") expect(restored).not.toHaveProperty("failureDetail");
          else expect(restored).toMatchObject({ failureDetail: "source-evidence" });
        }
        expect(JSON.stringify(body)).not.toMatch(/ref-4|grounded notes|usage|https:|invalid-transport/);
      }
      const other = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
      other.headers.set("x-arc-research-draft-detail", "3");
      expect((await (await f.dispatch(other, "owner-b")).text())).not.toContain("Product analytics");
      expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
        .toEqual({ status: "settled", settled_micros: 30000 });
      expect(f.businessCounts()).toMatchObject({ research_packages: 0, research_runs: 1, research_site_imports: 1 });
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally { await f.dispose(); }
  }, 30000);

  // Exercise actual catalog paths through discovery, missing-source repair,
  // lesson authoring and final validation. Search results and prices are fixtures.
  it.each([
    ["Statistician", "Regression", "Penn State", "https://online.stat.psu.edu/stat501/Lesson01", "en-US"],
    ["系统工程师", "计算机系统", "Carnegie Mellon University", "https://www.cs.cmu.edu/~213/labs.html", "zh-CN"],
    ["Illustrator", "Drawing", "Adobe", "https://www.adobe.com/learn/illustrator/web/drawing-tools-basics", "en-US"],
    ["业务分析师", "业务流程", "Salesforce", "https://trailhead.salesforce.com/content/learn/modules/business-process-mapping", "zh-CN"],
    ["Mobile Engineer", "Compose", "Google", "https://developer.android.com/courses/android-basics-compose/course", "en-US"],
    ["Content Strategist", "Campaigns", "HubSpot", "https://academy.hubspot.com/courses/content-marketing", "en-US"],
    ["Web Engineer", "Accessibility", "Google", "https://web.dev/learn/accessibility/", "en-US"],
    ["Cloud Architect", "Deployment", "Amazon Web Services", "https://docs.aws.amazon.com/hands-on/latest/host-static-website/host-static-website.html", "en-US"],
  ] as const)("restores cited teaching material for %s across roles", async (role, topic, publisher, url, locale) => {
    const { outline, units, skill, extra, patch, resource } = gap();
    outline.role = { id: "sample-role", name: role, summary: "Solve practical problems in " + topic + " using checked evidence." };
    skill.name = topic;
    skill.why = "Practice " + topic + " in a real project.";
    skill.masteryCriteria = locale === "zh-CN"
      ? ["独立完成一次" + topic + "的案例分析并提交记录。", "解释选择的理由并指出一个潜在的风险。"]
      : ["Apply " + topic + " to a new case.", "Justify the chosen approach."];
    extra.title = resource.title = "Applied " + topic;
    extra.url = url;
    const h = harness([discovery(), reply(outline), reply("targeted evidence", [extra], 1), reply(patch), reply({ units })]);
    const result = await h.run(role, locale);
    const [search, , supplement] = h.bodies();
    expect(search.tools[0].parameters.allowed_domains).toContain(new URL(url).hostname);
    expect(h.bodies()[1].messages[0].content).toContain("at least 12 characters");
    expect(JSON.parse(search.messages[1].content)).toMatchObject({ role, locale });
    expect(JSON.parse(supplement.messages[1].content).skills).toMatchObject([{ id: skill.id, name: topic }]);
    expect(result.candidate?.resources.find(r => r.id === "ref-7")).toMatchObject({ provider: publisher, url, skillIds: [skill.id] });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(5);
  });

  // Exercise different skill graphs and citation counts without calling a model.
  it.each([
    { role: "Operations Director", topics: ["Strategy", "Planning", "Forecasting", "Quality", "Finance", "Staffing",
      "Negotiation", "Analysis", "Delivery", "Inventory", "Suppliers", "Contracts", "Processes", "Reporting",
      "Performance", "Coaching", "Continuity", "Improvement"] },
    { role: "Copy Editor", topics: ["Style", "Fact checking"] },
    { role: "Financial Controller", topics: ["Closing", "Audit", "Reports"] },
    { role: "市场策划", topics: ["定位", "创意", "渠道", "复盘"] },
    { role: "Sales Operations", topics: ["Process", "Forecast", "CRM", "Targets", "Metrics", "Coaching"] },
    { role: "Science Teacher", topics: ["Planning", "Experiments", "Observation", "Safety", "Analysis", "Feedback", "Assessment"] },
    { role: "Logistics Planner", topics: ["Demand", "Lead times", "Stock", "Routing", "Dispatch"] },
    { role: "云平台工程师", topics: ["Networks", "Access", "Storage", "Compute", "Costs", "Monitoring", "Backups", "Recovery"] },
  ])("bounds the first draft to the actual skills and citations for $role", async ({ role, topics }) => {
    const seed = drafts();
    const skills = topics.map((name, i) => ({
      ...seed.outline.skills[0]!, id: "skill-" + (i + 1), name, category: "foundations",
      why: "Apply " + name + " to a realistic assignment.",
      masteryCriteria: ["Explain a trade-off in " + name, "Evaluate an example of " + name],
      resourceIds: ["ref-" + (i + 1)],
    }));
    const resources = skills.map(s => ({ ...seed.outline.resources[0]!, id: s.resourceIds[0],
      format: "course", title: s.name + " in practice" }));
    const citations = resources.map(r => ({ ...validAnnotations[0]!, title: r.title,
      url: "https://ocw.mit.edu/courses/synthetic-" + r.id + "/" }));
    const outline = {
      role: { id: "sample-role", name: role, summary: "Practice the core tasks of a " + role + " independently." },
      skills, resources,
      prerequisiteEdges: skills.slice(1).map((s, i) => ({ skillId: s.id, prerequisiteSkillId: skills[i]!.id })),
      stages: [{ id: "practice", name: "Practice", weeks: skills.length, outcome: "Demonstrate all skills in one project.",
        skillIds: skills.map(s => s.id) }],
    };
    const units = skills.flatMap(s => (["learn", "calibrate", "reinforce"] as const).map(kind => {
      const task = kind + " " + s.name + " in a case study";
      return { skillId: s.id, kind, title: task, primaryResourceId: s.resourceIds[0], objective: task, whyNow: s.why,
        steps: [{ minutes: 40, label: task }], buildTask: task, completionCriteria: s.masteryCriteria,
        proofRequirement: "Submit the annotated case study.", rubric: ["Shows and justifies the decision."] };
    }));
    const chunks = Array.from({ length: Math.ceil(skills.length / 3) }, (_, i) => units.slice(i * 9, (i + 1) * 9));
    const h = harness([reply("Course notes", citations, 2), reply(outline), ...chunks.map(batch => reply({ units: [...batch].reverse() }))]);
    const result = await h.run(role);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(2 + chunks.length);
    expect(result.usage?.costMicros).toBe(10000 * (2 + chunks.length));
    const [search, plan, ...batches] = h.bodies();
    expect(JSON.parse(search.messages[1].content).role).toBe(role);
    expect(search.messages[0].content).not.toContain(role);
    const refs = resources.map(r => r.id);
    const fields = plan.response_format.json_schema.schema.properties;
    expect(fields.resources.items.properties.id.enum).toEqual(refs);
    expect(fields.skills.items.properties.resourceIds.items.enum).toEqual(refs);
    batches.forEach((lessons, i) => {
      const part = skills.slice(i * 3, i * 3 + 3);
      const size = chunks[i]!.length;
      const contract = lessons.response_format.json_schema.schema.properties.units;
      const assignments = JSON.parse(lessons.messages[1].content).assignments;
      expect(contract.type).toBe("object");
      expect(contract.additionalProperties).toBe(false);
      expect(contract.required).toHaveLength(size);
      expect(contract.required).toEqual(assignments.map((a: { key: string }) => a.key));
      expect(assignments).toEqual(chunks[i]!.map(u => expect.objectContaining({
        skillId: u.skillId, kind: u.kind, primaryResourceId: u.primaryResourceId,
      })));
      expect(JSON.parse(lessons.messages[1].content).skills).toMatchObject(
        part.map(s => ({ id: s.id, allowedPrimaryIds: s.resourceIds })));
      expect(lessons.max_tokens).toBeLessThanOrEqual(32768 - 30 * (i + 2) - (units.length - i * 9 - size) * 320);
    });
    if (chunks.length > 1) {
      // One bad slot per batch. An earlier valid slot cannot be overwritten by a later response.
      const stray = { ...units[1]!, title: "foreign overwrite" };
      const partial = harness([reply("Notes", citations, 1), reply(outline),
        ...chunks.map((batch, i) => reply({ units: i ? [stray, ...batch.slice(1)] : batch.slice(1) })),
        reply({ units: chunks.map(batch => batch[0]) })]);
      const repaired = await partial.run(role);
      expect(repaired.candidate).toEqual(result.candidate);
      expect(JSON.parse(partial.bodies().at(-1).messages[1].content).slots).toEqual(
        chunks.map(batch => ({ kind: "learn", skillId: batch[0]!.skillId })));
      expect(partial.fetch).toHaveBeenCalledTimes(chunks.length + 3);
      if (units.length >= 21) {
        const large = harness([reply("Notes", citations, 1), reply(outline),
          ...chunks.map((_, i) => reply({ units: i ? [] : [units[0]] }))]);
        await expect(large.run(role)).rejects.toMatchObject({ draftFailure: "lesson-content",
          searchStats: { repair: false, lessons: { expected: units.length, accepted: 1, requested: 0 } } });
        expect(large.fetch).toHaveBeenCalledTimes(chunks.length + 2);
      }
      if (chunks.length === 2) {
        // A damaged envelope invalidates this batch only. The earlier lessons survive.
        const malformed = harness([reply("Notes", citations, 2), reply(outline),
          reply({ units: chunks[0] }), reply('{"units":['), reply({ units: chunks[1] })]);
        const recovered = await malformed.run(role);
        expect(recovered.candidate).toEqual(result.candidate);
        expect(recovered.usage?.costMicros).toBe(50000);
        expect(JSON.parse(malformed.bodies().at(-1).messages[1].content).slots)
          .toEqual(chunks[1]!.map(({ skillId, kind }) => ({ skillId, kind })));
      }
    }
  });

  it("searches for accessible teaching and makes free alternatives explicit for each skill", async () => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units })]);
    await h.run();
    const [search, plan] = h.bodies();
    expect(search.tools[0].parameters.allowed_domains).toContain("hci.stanford.edu");
    expect(search.messages[0].content).toContain("hci.stanford.edu");
    expect(plan.messages[0].content).toContain("hci.stanford.edu");
    expect(search.messages[0].content).toContain("free trials");
    expect(search.messages[0].content).not.toMatch(/For UX|Stanford CS147|MIT OpenCourseWare 6\.831/iu);
    expect(search.messages[0].content).toContain("synonyms");
    expect(plan.messages[0].content).toContain("purpose=alternative");
    expect(plan.messages[0].content).toContain("cost=free");
    expect(plan.messages[0].content).toContain("same skill");
  });

  it("supplies each generation with its exact output contract, including a partial lesson patch", async () => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units: units.slice(1) }), reply({ units: units.slice(0, 1) })]);
    await h.run();
    const [search, plan, lessons, patch] = h.bodies();
    const marker = "\nOUTPUT_CONTRACT_JSON:\n";
    expect(search.messages[0].content).not.toContain(marker);
    for (const body of [plan, lessons, patch]) {
      const system = body.messages[0].content as string;
      const parts = system.split(marker);
      expect(parts.length).toBe(2);
      expect(JSON.parse(parts[1]!)).toEqual(body.response_format.json_schema.schema);
      expect(system).not.toContain(request.role);
      expect(body.response_format.json_schema.strict).toBe(true);
      expect(body.tools).toBeUndefined();
    }
    expect(JSON.parse(plan.messages[1].content)).toMatchObject({ targetRole: request.role, locale: request.locale });
    expect(JSON.parse(plan.messages[1].content)).not.toHaveProperty("role");
    expect(plan.messages[0].content).toContain("role is an object");
    expect(plan.messages[0].content).toContain("stages[].skillIds");
    const schema = plan.response_format.json_schema.schema;
    expect(schema.required.sort()).toEqual(["prerequisiteEdges", "resources", "role", "skills", "stages"]);
    expect(schema.properties.role.type).toBe("object");
    expect(schema.properties.stages.items.properties.skillIds.type).toBe("array");
    expect(schema.properties.resources.items.properties).not.toHaveProperty("url");
    expect(lessons.response_format.json_schema.schema.required).toEqual(["units"]);
    const first = lessons.response_format.json_schema.schema.properties.units;
    const input = JSON.parse(lessons.messages[1].content);
    expect(first.required).toHaveLength(9);
    expect(first.additionalProperties).toBe(false);
    expect(input.assignments.map((a: { key: string }) => a.key)).toEqual(first.required);
    expect(input.skills[0].allowedPrimaryIds).toEqual(["ref-1"]);
    expect(input.assignments[0]).toEqual({ key: "activity_01", skillId: units[0]!.skillId,
      kind: units[0]!.kind, primaryResourceId: units[0]!.primaryResourceId });
    const contract = first.properties.activity_01;
    expect(contract.additionalProperties).toBe(false);
    expect(contract.required.sort()).toEqual(["buildTask", "completionCriteria", "objective", "proofRequirement",
      "rubric", "steps", "title", "whyNow"]);
    const repaired = patch.response_format.json_schema.schema.properties.units;
    expect(repaired.required).toEqual(["activity_01"]);
    expect(repaired.properties.activity_01.required.sort()).toEqual(contract.required);
    expect(JSON.parse(patch.messages[1].content).assignments).toEqual([input.assignments[0]]);
  });

  it.each(["outline", "arc_outline", "result", "data", "output"])("accepts a single %s envelope only after validating all content", async wrapper => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply({ [wrapper]: outline }), reply({ arc_units: { units } })]);
    const result = await h.run();
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(result.usage).toMatchObject({ costMicros: 30000, webSearchRequests: 3 });
    expect(h.fetch).toHaveBeenCalledTimes(3);
    expect(h.bodies()[1].messages[0].content).toContain('{"role":{"id":');
  });

  it.each(["arcOutline", "ArcOutline", "ARC_OUTLINE", "Outline"])(
    "accepts a single %s spelling of the outline contract without another model call", async wrapper => {
      const { outline, units } = drafts();
      outline.resources[0]!.estimatedMinutes = 2400;
      const h = harness([discovery(), reply({ [wrapper]: outline }), reply({ units })]);
      const result = await h.run();
      expect(h.fetch).toHaveBeenCalledTimes(3);
      expect(result.usage).toMatchObject({ costMicros: 30000, webSearchRequests: 3 });
      expect(result.candidate?.resources[0]?.estimatedMinutes).toBe(2400);
      expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    });

  it("accepts lossless outline field casing changes without guessing missing fields", async () => {
    const { outline, units } = drafts();
    const input = { Role: outline.role, Skills: outline.skills, Prerequisite_Edges: outline.prerequisiteEdges,
      Stages: outline.stages, Resources: outline.resources };
    const h = harness([discovery(), reply(input), reply({ units })]);
    const result = await h.run();
    expect(result.candidate?.role).toEqual(outline.role);
    expect(result.candidate?.prerequisiteEdges).toEqual(outline.prerequisiteEdges);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });

  it("separates missing fields, unexpected containers and wrong types without logging their contents", async () => {
    const { outline } = drafts();
    const bogus = { role: false, skills: {}, prerequisiteEdges: 1, resources: null, stages: false };
    for (const [input, root] of [
      [{ "private-key": outline }, { recognized: 0, extra: 1, singleChild: "outline-fields" }],
      [{ "private-key": { summary: "private-text" } }, { recognized: 0, extra: 1, singleChild: "object" }],
      [{ ...bogus, "private-key": 0 }, { recognized: 5, extra: 1, singleChild: "none" }],
    ] as const) {
      const h = harness([discovery(), reply(input)]);
      h.warn.mockClear();
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "outline-format", retryable: false, usage: { costMicros: 20000 } });
      expect(h.fetch).toHaveBeenCalledTimes(2);
      const line = String(h.warn.mock.calls[0]![0]);
      expect(line).not.toMatch(/private-|Data Product|https:|synthetic-staged-key/);
      expect(JSON.parse(line)).toMatchObject({ shape: "object", outlineRoot: root,
        diagnostic: { truncated: false, issues: [{ path: "$", code: "unrecognized-keys" },
          ...["prerequisiteEdges", "resources", "role", "skills", "stages"].map(path => ({ path, code: "invalid-type" }))] } });
    }
  });

  it("never merges outline aliases, drops siblings or fabricates missing sections", async () => {
    const { outline } = drafts();
    for (const input of [{ arcOutline: outline, status: "failed" }, { arcOutline: { outline } },
      { arcOutline: { ...outline, resources: undefined } }, { ...outline, Role: outline.role },
      { ...outline, role: undefined, Role: outline.role, Prerequisite_Edges: [] },
      { ...outline, role: undefined, "r_o_l_e": outline.role }, { ...outline, role: undefined, ROLE: "private" },
      { arcOutline: { ...outline, skills: [] } }, { arcOutline: { ...outline, unknown: 1 } },
      { arcOutline: { ...outline, role: { ...outline.role, name: "<script>unsafe</script>" } } }]) {
      const h = harness([discovery(), reply(input)]);
      await expect(h.run()).rejects.toMatchObject({ code: "invalid-transport", retryable: false, usage: { costMicros: 20000 } });
      expect(h.fetch).toHaveBeenCalledTimes(2);
    }
  });

  it.each(["citation", "access", "graph"] as const)("checks %s after normalizing a complete outline", async reason => {
    const { outline } = drafts();
    if (reason === "citation") outline.resources[0]!.id = "ref-99";
    if (reason === "access") outline.resources[0]!.cost = outline.resources[1]!.cost = "paid";
    if (reason === "graph") outline.prerequisiteEdges.push({ skillId: "data-modeling", prerequisiteSkillId: "experimentation" });
    const { prerequisiteEdges, ...fields } = outline;
    const h = harness([discovery(), reply({ arcOutline: { ...fields, prerequisite_edges: prerequisiteEdges } }), reply("none", [], 1)]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: reason === "graph" ? "outline-skills"
      : reason === "access" ? "missing-free-alternative" : "source-citation", retryable: false, usage: { costMicros: reason === "access" ? 30000 : 20000 } });
    expect(h.fetch).toHaveBeenCalledTimes(reason === "access" ? 3 : 2);
  });

  it("distinguishes a schema echo from an empty outline without logging untrusted keys", async () => {
    const invalid = { type: "object", properties: { "private-extra": { type: "string" } }, required: ["private-extra"] };
    const h = harness([discovery(), reply(invalid)]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: "outline-format", retryable: false,
      usage: { costMicros: 20000, webSearchRequests: 3 } });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    const warning = String(h.warn.mock.calls[0]![0]);
    expect(warning).not.toContain("private-extra");
    expect(JSON.parse(warning)).toMatchObject({ stage: "outline", shape: "schema-like",
      diagnostic: { truncated: false, issues: [{ path: "$", code: "unrecognized-keys" },
        ...["prerequisiteEdges", "resources", "role", "skills", "stages"].map(path => ({ path, code: "invalid-type" }))] } });
  });

  it("rejects ambiguous, unknown, recursive, incomplete and unsafe envelopes before lesson generation", async () => {
    const { outline } = drafts();
    for (const input of [{ result: outline, error: "refused" }, { unknown: outline }, { result: { outline } },
      { data: [outline] }, { outline: { ...outline, skills: [] } }, { outline, ...outline },
      { outline: { ...outline, role: { ...outline.role, name: "<script>unsafe</script>" } } }]) {
      const h = harness([discovery(), reply(input)]);
      await expect(h.run()).rejects.toMatchObject({ code: "invalid-transport", retryable: false, usage: { costMicros: 20000 } });
      expect(h.fetch).toHaveBeenCalledTimes(2);
    }
  });

  it.each(["citation", "access", "graph", "lessons"] as const)("preserves %s checks inside envelopes with a safe failure hint", async reason => {
    const { outline } = drafts();
    if (reason === "citation") outline.resources[0]!.id = "ref-99";
    if (reason === "access") outline.resources[0]!.cost = outline.resources[1]!.cost = "paid";
    if (reason === "graph") outline.prerequisiteEdges.push({ skillId: "data-modeling", prerequisiteSkillId: "experimentation" });
    const h = harness([discovery(), reply({ outline }), reason === "access" ? reply("none", [], 1) : reply({ units: [] })]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: reason === "graph" ? "outline-skills"
      : reason === "access" ? "missing-free-alternative" : reason === "lessons" ? "lesson-content" : "source-citation", retryable: false });
    expect(h.fetch).toHaveBeenCalledTimes(reason === "lessons" || reason === "access" ? 3 : 2);
  });

  it("identifies a mirrored role and nested skills without logging content or paying for another call", async () => {
    const { outline } = drafts();
    const nested = {
      role: request.role, locale: request.locale, summary: "Synthetic private summary",
      stages: [{ id: "first", title: "Draft", summary: "Notes", skills: [{ slug: "one", name: "Example" }] }],
      resources: [{ id: "ref-1", url: validAnnotations[0]!.url, publisher: "Example", kind: "guide", cost: "free" }],
      coverageGaps: [], "unknown-private-field": "never-log",
    };
    const h = harness([discovery(), reply(nested), reply(outline)]);
    await expect(h.run()).rejects.toMatchObject({
      code: "invalid-transport", charged: true, retryable: false, usage: { costMicros: 20000, webSearchRequests: 3 },
    });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.warn).toHaveBeenCalledOnce();
    const line = String(h.warn.mock.calls[0]![0]);
    expect(line).not.toMatch(/Data Product|https:|synthetic-staged-key|coverageGaps|private|never-log|slug/);
    expect(JSON.parse(line)).toMatchObject({ event: "arc.research.stage-rejected", calls: 2, stage: "outline",
      reason: "invalid-structure", diagnostic: { reason: "schema-rejected", issues: expect.arrayContaining([
        { path: "role", code: "invalid-type" }, { path: "skills", code: "invalid-type" },
        { path: "prerequisiteEdges", code: "invalid-type" }, { path: "stages[].skillIds", code: "invalid-type" },
        { path: "resources[]", code: "unrecognized-keys" },
      ]) } });
  });

  describe("bounded lesson recovery", () => {
    function twoBatches() {
      const { outline, units } = drafts();
      const extra = { ...outline.skills[1]!, id: "measurement", name: "Measurement" };
      outline.skills.push(extra);
      outline.stages.at(-1)!.skillIds.push(extra.id);
      const last = units.filter(u => u.skillId === outline.skills[1]!.id)
        .map(u => ({ ...u, skillId: extra.id, title: "Measurement " + u.kind }));
      return { outline, units, last };
    }

    it("repairs a gap spanning two batches, preserving earlier valid lessons", async () => {
      const { outline, units, last } = twoBatches();
      const kept = { ...units[0]!, title: "Keep this verified lesson" };
      const missing = [...units.slice(1), ...last];
      const h = harness([discovery(), reply(outline), reply({ units: [kept] }), reply({ units: [] }),
        reply({ units: missing.slice(0, 9) }), reply({ units: missing.slice(9) })]);
      const result = await h.run();
      expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
      expect(result.candidate?.unitTemplates[0]?.title).toBe(kept.title);
      expect(result.searchStats).toMatchObject({ repair: true, stages: ["search", "outline", "lessons", "completion"],
        lessons: { expected: 12, accepted: 1, matched: 1, requested: 11 } });
      const patches = h.bodies().slice(4);
      expect(patches).toHaveLength(2);
      expect(patches.flatMap(p => JSON.parse(p.messages[1].content).slots))
        .toEqual(outline.skills.flatMap(s => ["learn", "calibrate", "reinforce"].map(kind => ({ skillId: s.id, kind })))
          .filter(s => s.skillId !== kept.skillId || s.kind !== kept.kind));
      expect(patches.every(p => !p.tools && p.response_format.json_schema.schema.properties.units.required.length <= 9)).toBe(true);
      expect(JSON.stringify(patches)).not.toContain(kept.title);
      expect(result.usage).toMatchObject({ costMicros: 60000, webSearchRequests: 3 });
    });

    it("repairs known slots even when every matched activity failed field validation", async () => {
      const { outline, units, last } = twoBatches();
      const damage = (batch: typeof units) => reply({ units: batch.map(u => ({ ...u, rubric: [], title: "private rejected text" })) });
      const h = harness([discovery(), reply(outline), damage(units), damage(last), reply({ units }), reply({ units: last })]);
      const result = await h.run();
      expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
      const patches = h.bodies().slice(4);
      expect(patches).toHaveLength(2);
      expect(result.searchStats?.lessons).toEqual({ expected: 12, accepted: 0, matched: 12, requested: 12 });
      expect(JSON.stringify(patches)).not.toContain("private rejected text");
      const fixes = patches.flatMap(p => JSON.parse(p.messages[1].content).corrections);
      expect(fixes).toHaveLength(12);
      for (const fix of fixes) expect(fix).toMatchObject({ reason: "lesson-format", fields: ["rubric"] });
    });

    it("does not resend empty batches and reports counts without rejected content", async () => {
      const { outline } = twoBatches();
      const h = harness([discovery(), reply(outline), reply({ units: [] }), reply({ units: [] })]);
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-content",
        searchStats: { repair: false, stage: "lessons", lessons: { expected: 12, accepted: 0, requested: 0 } } });
      expect(h.fetch).toHaveBeenCalledTimes(4);
    });

    it("stops on a bad first patch without dispatching the second or hiding the original charge", async () => {
      const { outline, units } = twoBatches();
      const h = harness([discovery(), reply(outline), reply({ units: units.slice(0, 1) }), reply({ units: [] }),
        reply({ units: [units[0]] })]);
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-slot", usage: { costMicros: 50000 },
        searchStats: { repair: true, stage: "completion", lessons: { expected: 12, accepted: 1, requested: 9 } } });
      expect(h.fetch).toHaveBeenCalledTimes(5);
    });

    it("never buys a full replacement for unrecognized or empty first drafts", async () => {
      const { outline, units } = twoBatches();
      const unrelated = units.map(u => ({ ...u, skillId: "unrelated" }));
      for (const batch of [unrelated, [units[0], ...unrelated].map(u => ({ ...u, rubric: [] })),
        units.map(({ skillId, kind }) => ({ skillId, kind }))]) {
        const h = harness([discovery(), reply(outline), reply({ units: batch }), reply({ units: [] })]);
        await expect(h.run()).rejects.toMatchObject({ retryable: false, searchStats: { repair: false,
          lessons: { expected: 12, accepted: 0, requested: 0 } } });
        expect(h.fetch).toHaveBeenCalledTimes(4);
      }
    });

    it("keeps the final one-activity correction above the provider minimum", async () => {
      const { outline, units, last } = twoBatches();
      const first = await discovery().json() as { usage: { completion_tokens: number; total_tokens: number } };
      first.usage.completion_tokens = 32768 - 6500 - 30;
      first.usage.total_tokens = first.usage.completion_tokens + 20;
      const missing = outline.skills.flatMap(s => ["learn", "calibrate", "reinforce"].map(kind =>
        [...units, ...last].find(u => u.skillId === s.id && u.kind === kind)!)).filter(u => !units.slice(0, 2).includes(u));
      const initial = await reply({ units: units.slice(0, 2) }).json() as typeof first;
      initial.usage.completion_tokens = 3070;
      initial.usage.total_tokens = 3090;
      const h = harness([Response.json(first), reply(outline), Response.json(initial), reply({ units: [] }),
        reply({ units: missing.slice(0, 9) }), reply({ units: missing.slice(9) })]);
      const result = await h.run();
      expect(result.searchStats?.lessons?.requested).toBe(10);
      expect(h.bodies()[4].max_tokens).toBe(3400 - 512);
    });

    it("reserves generation room for the entire repair before sending any part of it", async () => {
      const { outline, units } = twoBatches();
      const first = await discovery().json() as { usage: { completion_tokens: number; total_tokens: number } };
      first.usage.completion_tokens = 32768 - 6500 - 30;
      first.usage.total_tokens = first.usage.completion_tokens + 20;
      const initial = await reply({ units: units.slice(0, 1) }).json() as typeof first;
      initial.usage.completion_tokens = 3380;
      initial.usage.total_tokens = 3400;
      const h = harness([Response.json(first), reply(outline), Response.json(initial), reply({ units: [] })]);
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-content",
        searchStats: { repair: false, lessons: { expected: 12, accepted: 1, requested: 0 } } });
      expect(h.fetch).toHaveBeenCalledTimes(4);
    });

    it("does not retry an outline-sized set of bare labels", async () => {
      const { outline, units } = drafts();
      const h = harness([discovery(), reply(outline), reply({ units: units.map(({ skillId, kind }) => ({ skillId, kind })) })]);
      await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-content", searchStats: {
        repair: false, lessons: { accepted: 0, expected: 9, matched: 9, requested: 0 },
      } });
      expect(h.fetch).toHaveBeenCalledTimes(3);
    });

    it("rechecks the shared three-dollar budget before a second correction", async () => {
      const { outline, units, last } = twoBatches();
      const h = harness([discovery(), reply(outline), reply({ units: units.slice(0, 1) }), reply({ units: [] }),
        reply({ units: [...units.slice(1), last[0]] }, [], 0, 2.95)]);
      await expect(h.run()).rejects.toMatchObject({ code: "balance", usage: { costMicros: 2990000 } });
      expect(h.fetch).toHaveBeenCalledTimes(5);
    });
  });

  it("directs the one correction at failed lessons with safe reasons and skill-specific approved resources", async () => {
    const { outline, units } = drafts();
    // First draft has one impossible split, one unrelated source, one missing lesson and one malformed rubric.
    const broken = structuredClone(units);
    broken[0]!.steps = [{ label: "private-first-step", minutes: 478 }, { label: "private-tail", minutes: 7 }];
    broken[1]!.primaryResourceId = "ref-5";
    broken[3]!.rubric = [];
    broken.splice(2, 1);
    const h = harness([discovery(), reply(outline), reply({ units: broken }), reply({ units: units.slice(0, 4) })]);
    const result = await h.run();
    const [, , original, patch] = h.bodies();
    const data = JSON.parse(patch.messages[1].content);
    expect(data.corrections).toHaveLength(4);
    for (const [index, reason] of ["lesson-timing", "lesson-resource", "lesson-missing", "lesson-format"].entries()) {
      const { skillId, kind, primaryResourceId } = units[index]!;
      expect(data.corrections).toContainEqual(expect.objectContaining({ skillId, kind, reason, allowedPrimaryIds: [primaryResourceId] }));
    }
    expect(data.corrections.find((c: { reason: string }) => c.reason === "lesson-format").fields).toEqual(["rubric"]);
    expect(patch.messages[1].content).not.toMatch(/private-first-step|private-tail/);
    expect(patch.messages[0].content).toContain("allowedPrimaryIds");
    expect(patch.messages[0].content).toContain("corrections");
    expect(patch.messages[0].content).not.toEqual(original.messages[0].content);
    expect(patch.tools).toBeUndefined();
    expect(patch.response_format.json_schema.schema.properties.units.required).toHaveLength(4);
    expect(h.fetch).toHaveBeenCalledTimes(4);
    expect(result.usage).toMatchObject({ costMicros: 40000, webSearchRequests: 3 });
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it.each(["lesson-missing", "lesson-format", "lesson-resource", "lesson-timing", "lesson-slot"] as const)(
    "diagnoses a rejected lesson correction (%s) without logging returned content or repeating payment", async detail => {
      const { outline, units } = drafts();
      const first = { ...units[0]!, title: "private-lesson" };
      if (detail === "lesson-format") first.rubric = [];
      if (detail === "lesson-resource") first.primaryResourceId = "ref-4";
      if (detail === "lesson-timing") first.steps = [{ label: "private-lesson", minutes: 475 }, { label: "private-tail", minutes: 10 }];
      if (detail === "lesson-slot") first.skillId = "unrequested-private-skill";
      const h = harness([discovery(), reply(outline), reply({ units: units.slice(1) }),
        reply({ units: detail === "lesson-missing" ? [] : [first] })]);
      const error = await h.run().catch(e => e);
      expect(error).toMatchObject({ code: "invalid-transport", draftFailure: detail, retryable: false, charged: true,
        usage: { costMicros: 40000, webSearchRequests: 3 } });
      if (detail !== "lesson-slot") expect(error.failureSkill).toBe("Data modeling");
      else expect(error.failureSkill).toBeUndefined();
      expect(h.warn).toHaveBeenCalledOnce();
      const line = String(h.warn.mock.calls[0]![0]);
      expect(JSON.parse(line)).toMatchObject({ stage: "completion", reason: detail, calls: 4,
        lesson: { accepted: 8, expected: 9, requested: 1 } });
      if (detail === "lesson-format") expect(JSON.parse(line).lesson.fields).toEqual(["rubric"]);
      expect(line).not.toMatch(/Data modeling|ref-4|private|https:|synthetic-staged-key/);
      expect(h.fetch).toHaveBeenCalledTimes(4);
    });

  it("allows each lesson to use only its own skill's course when several lessons need correction", async () => {
    const { outline, units } = drafts();
    const [a, b] = units;
    const swapped = [{ ...a, primaryResourceId: b!.primaryResourceId }, { ...b, primaryResourceId: a!.primaryResourceId }];
    const h = harness([discovery(), reply(outline), reply({ units: units.slice(2) }), reply({ units: swapped })]);
    await expect(h.run()).rejects.toMatchObject({ draftFailure: "lesson-resource", failureSkill: "Data modeling", retryable: false });
    expect(h.fetch).toHaveBeenCalledTimes(4);
  });

  it("labels a malformed lesson correction envelope without displaying a guessed skill", async () => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units: units.slice(1) }), reply({ units: "private-content" })]);
    const error = await h.run().catch(e => e);
    expect(error).toMatchObject({ draftFailure: "lesson-format", retryable: false, usage: { costMicros: 40000 } });
    expect(error.failureSkill).toBeUndefined();
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain("private-content");
    expect(h.fetch).toHaveBeenCalledTimes(4);
  });

  it("keeps a repeated lesson failure scoped to its owner and settles the original job once", async () => {
    const { outline, units } = drafts();
    const bad = { ...units[0]!, steps: [{ label: "Observe", minutes: 474 }, { label: "Review", minutes: 11 }] };
    const replies = [discovery(), reply(outline), reply({ units: [bad, ...units.slice(1)] }), reply({ units: [bad] })];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => replies.shift()!);
    const f = await createResearchPublicFixture({ stagedFetch: fetch });
    try {
      const mutation = { ...request, mutationId: "lesson-failure-recovery-01" };
      const start = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
      const { run } = researchSuccessEnvelopeSchema.parse(await start.json());
      const job = await f.ownedJob("owner-a", run.id);
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.reopen();
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.runCron();
      for (const version of ["4", "3", "2", "1", "unknown"]) {
        const recovery = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
        recovery.headers.set("x-arc-research-draft-detail", version);
        const restored = researchSuccessEnvelopeSchema.parse(await (await f.dispatch(recovery, "owner-a")).json()).run;
        expect(restored).toMatchObject({ state: "failed", failureCategory: "invalid-result", retryable: false, id: run.id });
        if (version === "4") expect(restored).toMatchObject({ failureDetail: "lesson-timing", failureSkill: "Data modeling" });
        else {
          expect(restored).not.toHaveProperty("failureSkill");
          if (version === "unknown") expect(restored).not.toHaveProperty("failureDetail");
          else expect(restored).toMatchObject({ failureDetail: "lesson-content" });
        }
      }
      const other = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
      other.headers.set("x-arc-research-draft-detail", "4");
      expect(await (await f.dispatch(other, "owner-b")).text()).not.toContain("Data modeling");
      expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
        .toEqual({ status: "settled", settled_micros: 40000 });
      expect(f.businessCounts()).toMatchObject({ research_packages: 0, research_runs: 1, research_site_imports: 1 });
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(f.workflowCreates()).toBe(1);
    } finally { await f.dispose(); }
  }, 30000);

  it("discards an off-outline first draft lesson without losing the verified lessons", async () => {
    const { outline, units } = drafts();
    const stray = { ...units[0], skillId: "stray-skill", title: "Untrusted off-outline lesson" };
    const h = harness([discovery(), reply(outline), reply({ units: [stray, ...units.slice(1)] }),
      reply({ units: [units[0]] })]);
    const result = await h.run();
    expect(h.fetch).toHaveBeenCalledTimes(4);
    const correction = h.bodies()[3].messages[1].content;
    expect(correction).not.toMatch(/stray-skill|off-outline/);
    expect(JSON.parse(correction).slots).toEqual([{ skillId: units[0]!.skillId, kind: units[0]!.kind }]);
    expect(result.candidate!.unitTemplates.map(u => u.title).sort()).toEqual(units.map(u => u.title).sort());
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("stops without a paid correction when no lesson belongs to the outline", async () => {
    const { outline, units } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units: units.map(u => ({ ...u, skillId: "stray" })) })]);
    await expect(h.run()).rejects.toMatchObject({ code: "invalid-transport", charged: true, retryable: false });
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps the first valid authored slot and only requests the missing one after a duplicate", async () => {
    const { outline, units } = drafts();
    const input = [units[0], { ...units[0], title: "Do not overwrite" }, ...units.slice(2)];
    const h = harness([discovery(), reply(outline), reply({ units: input }), reply({ units: [units[1]] })]);
    const result = await h.run();
    expect(JSON.parse(h.bodies()[3].messages[1].content).slots).toEqual([{ skillId: units[1]!.skillId, kind: units[1]!.kind }]);
    expect(result.candidate?.unitTemplates[0]?.title).toBe(units[0]!.title);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
  });

  it("counts accumulated search turns against the shared output allowance", async () => {
    const { outline, units } = drafts();
    const first = await discovery().json() as { usage: { completion_tokens: number; total_tokens: number } };
    first.usage.completion_tokens = 9600;
    first.usage.total_tokens = 9620;
    const h = harness([Response.json(first), reply(outline), reply({ units })]);
    const result = await h.run();
    expect(h.bodies()[2].max_tokens).toBe(32768 - 9600 - 30);
    expect(result.usage?.completionTokens).toBe(9660);
    first.usage.completion_tokens = 32769;
    first.usage.total_tokens = 32789;
    const overflow = harness([Response.json(first)]);
    await expect(overflow.run()).rejects.toMatchObject({ usage: { completionTokens: 32769 }, retryable: false });
    expect(overflow.fetch).toHaveBeenCalledOnce();
  });

  it("requests only failed slots once and preserves every valid lesson and every original citation", async () => {
    const { outline, units } = drafts();
    const broken = structuredClone(units);
    broken[0]!.steps = [{ label: "Impossible split", minutes: 481 }];
    broken.splice(1, 1);
    const h = harness([discovery(), reply(outline), reply({ units: broken }), reply({ units: units.slice(0, 2) })]);
    const result = await h.run();
    const patch = h.bodies()[3];
    expect(JSON.parse(patch.messages[1].content).slots).toEqual(units.slice(0, 2).map(({ skillId, kind }) => ({ skillId, kind })));
    expect(patch.tools).toBeUndefined();
    expect(patch.messages[1].content).not.toContain("Impossible split");
    expect(result.usage?.costMicros).toBe(40000);
    expect(result.annotations).toEqual(validAnnotations);
    expect(result.candidate?.unitTemplates).toHaveLength(9);
    expect(validateResearchCandidate(result.candidate, result.annotations, context).ready).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(4);
  });

  it.each(["overwrite", "missing", "unlinked", "new-citation"] as const)("does not retry or widen a bad patch (%s)", async mutation => {
    const { outline, units } = drafts();
    const patch = mutation === "missing" ? [] : mutation === "overwrite" ? units.slice(0, 2)
      : mutation === "unlinked" ? [{ ...units[0], primaryResourceId: "ref-4" }] : [units[0]];
    const h = harness([discovery(), reply(outline), reply({ units: units.slice(1) }),
      reply({ units: patch }, mutation === "new-citation" ? validAnnotations : [])]);
    await expect(h.run()).rejects.toMatchObject({ retryable: false, usage: { costMicros: 40000 } });
    expect(h.fetch).toHaveBeenCalledTimes(4);
  });

  it("never reruns a whole malformed generation or starts another stage past the shared clock", async () => {
    const { outline } = drafts();
    const h = harness([discovery(), reply(outline), reply({ units: [] })]);
    await expect(h.run()).rejects.toMatchObject({ charged: true, usage: { costMicros: 30000 } });
    expect(h.fetch).toHaveBeenCalledTimes(3);
    let now = 0;
    const late = harness([discovery()], () => now);
    const result = late.run();
    now = 1_200_001;
    await expect(result).rejects.toMatchObject({ code: "timeout", usage: { costMicros: 10000 } });
    expect(late.fetch).toHaveBeenCalledOnce();
  });

  it("shares a three-dollar staged ceiling between site and executor and refuses larger settings", async () => {
    const site = { ...TEST_PRODUCTION_ENVIRONMENT, ARC_AI_RESEARCH_PIPELINE: "staged-v1", ARC_AI_RESEARCH_MAX_COST_MICROS: "3000000" };
    expect(readResearchPolicyConfiguration(site)?.configuration.budget.maximumMicros).toBe(3_000_000);
    expect(readResearchPolicyConfiguration({ ...site, ARC_AI_RESEARCH_MAX_COST_MICROS: "3000001" })).toBeNull();
    const high = harness([discovery()], () => 0, "3000001");
    await expect(high.run()).rejects.toMatchObject({ code: "unavailable", charged: false });
    expect(high.fetch).not.toHaveBeenCalled();
    for (const limit of [undefined, "3000000"]) {
      const stopped = harness([reply("notes", validAnnotations, 1, 2.99)], () => 0, limit);
      await expect(stopped.run()).rejects.toMatchObject({ code: "balance", charged: true, usage: { costMicros: 2_990_000 } });
      expect(stopped.fetch).toHaveBeenCalledOnce();
    }
  });

  it("stops at the spending threshold and retains prior costs on explicit downstream rejection", async () => {
    const expensive = harness([reply("notes", validAnnotations, 1, 3.5)]);
    await expect(expensive.run()).rejects.toMatchObject({ charged: true, usage: { costMicros: 3500000 } });
    expect(expensive.fetch).toHaveBeenCalledOnce();
    const missing = harness([discovery(), Response.json({ error: { code: 402 } }, { status: 402 })]);
    await expect(missing.run()).rejects.toMatchObject({ code: "balance", charged: true, usage: { costMicros: 10000 } });
    expect(missing.fetch).toHaveBeenCalledTimes(2);
  });

  const generation = { id: "gen-12345-abcXYZ", model, cancelled: false, is_byok: false,
    usage: 0.00231, total_cost: 0.00231 };
  const incomplete = (id = generation.id) => Response.json({ id, model,
    choices: [{ finish_reason: "stop", message: { content: "notes" } }] });

  it("aborts a stalled billing lookup within the job deadline and never books only previous work", async () => {
    vi.useFakeTimers();
    try {
      const h = harness([discovery(), incomplete()]);
      let signal: AbortSignal | null | undefined;
      const respond = h.fetch.getMockImplementation()!;
      h.fetch.mockImplementation(async (url, init) => {
        if (init?.method !== "GET") return respond(url, init);
        signal = init.signal;
        return new Promise<Response>(() => {});
      });
      const wait = h.run().catch(e => e);
      await vi.advanceTimersByTimeAsync(3001);
      const failure = await wait;
      expect(failure).toMatchObject({ charged: "unknown", retryable: false, usage: null });
      expect(failure.billedMicros).toBeUndefined();
      expect(signal?.aborted).toBe(true);
      expect(h.fetch).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("does not convert an unverified zero-cost parent into a free completed call", async () => {
    const h = harness([reply("No evidence", [], undefined, 0)]);
    const err = await h.run().catch(e => e);
    expect(err).toMatchObject({ charged: "unknown", usage: null });
    expect(err.billedMicros).toBeUndefined();
    expect(h.fetch).toHaveBeenCalledOnce();
  });

  it("checks a missing charge once by the same generation and never repeats inference", async () => {
    const h = harness([discovery(), incomplete(), Response.json({ data: generation })]);
    await expect(h.run()).rejects.toMatchObject({ charged: true, usage: null, billedMicros: 12310, retryable: false });
    expect(h.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "POST", "GET"]);
    const [url, init] = h.fetch.mock.calls[2]!;
    expect(url).toBe("https://openrouter.ai/api/v1/generation?id=" + generation.id);
    expect(init?.redirect).toBe("manual");
    expect(init?.body).toBeUndefined();
    expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/gen-12345|synthetic-staged-key/);
  });

  it.each([{ id: "gen-other" }, { model: "other/provider" }, { cancelled: true }, { is_byok: true },
    { usage: 0.5 }, { total_cost: 0, usage: 0 }, { total_cost: "0.02" }])("leaves ambiguous bills pending %j", async patch => {
    const h = harness([incomplete(), Response.json({ data: { ...generation, ...patch } })]);
    const error = await h.run().catch(e => e);
    expect(error).toMatchObject({ charged: "unknown", usage: null });
    expect(error.billedMicros).toBeUndefined();
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects bad IDs and untrusted bill responses without accepting a partial amount", async () => {
    const bad = harness([incomplete("gen-/redirect?token=hidden")]);
    await expect(bad.run()).rejects.toMatchObject({ charged: "unknown", usage: null });
    expect(bad.fetch).toHaveBeenCalledOnce();
    for (const failed of [new Error("offline"), new Response("{}", { status: 302 }), new Response("x".repeat(65537)),
      new Response("invalid", { status: 200 }), new Response("{}", { status: 404 })]) {
      const h = harness([discovery(), incomplete(), failed]);
      const err = await h.run().catch(e => e);
      expect(err).toMatchObject({ charged: "unknown", usage: null, retryable: false });
      expect(err.billedMicros).toBeUndefined();
      expect(h.fetch).toHaveBeenCalledTimes(3);
    }
  });

  it("accounts for an incomplete response without treating a price as proof of search", async () => {
    const h = harness([reply("No search evidence", [], undefined, 0.001234567)]);
    await expect(h.run()).rejects.toMatchObject({ usage: null, billedMicros: 1235, charged: true, retryable: false });
    expect(h.fetch).toHaveBeenCalledOnce();
    const bad = Response.json({ model, usage: { cost: 0.002 } });
    const later = harness([discovery(), bad]);
    await expect(later.run()).rejects.toMatchObject({ usage: null, billedMicros: 12000, charged: true });
    expect(later.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps charges unknown after an uncertain transport, never settles partial usage as the total", async () => {
    const h = harness([discovery(), new Error("Private diagnostic")]);
    await expect(h.run()).rejects.toMatchObject({ usage: null, retryable: false });
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });
});

it.each(["unverified-free-access", "missing-free-alternative"] as const)(
  "preserves %s on recovery and downgrades safely for older clients", async detail => {
    const { outline } = drafts();
    if (detail === "unverified-free-access") {
      Object.assign(outline.resources[2]!, { title: "Synthetic trial — free for 7 days", format: "course" });
    } else {
      outline.resources[0]!.cost = "paid";
      outline.resources[1]!.purpose = "reference";
    }
    const responses = [discovery(), reply(outline), reply("no matches", [], 1)];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift()!);
    const f = await createResearchPublicFixture({ stagedFetch: fetch });
    try {
      const mutation = { ...request, mutationId: "source-access-summary-01" };
      const start = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
      const { run } = researchSuccessEnvelopeSchema.parse(await start.json());
      const job = await f.ownedJob("owner-a", run.id);
      expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
      await f.reopen();
      await f.runCron();
      for (const version of ["2", "1", "unrecognized"]) {
        const recovery = f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
        recovery.headers.set("x-arc-research-draft-detail", version);
        const body = await (await f.dispatch(recovery, "owner-a")).json();
        const restored = researchSuccessEnvelopeSchema.parse(body).run;
        expect(restored).toMatchObject({ state: "failed", failureCategory: "invalid-result", retryable: false, id: run.id });
        if (version === "unrecognized") expect(restored).not.toHaveProperty("failureDetail");
        else expect(restored).toMatchObject({ failureDetail: version === "2" ? detail : "source-evidence" });
        expect(JSON.stringify(body)).not.toMatch(/Synthetic trial|invalid-transport|usage|ref-3/);
      }
      expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
        .toEqual({ status: "settled", settled_micros: 30000 });
      expect(f.businessCounts()).toMatchObject({ research_packages: 0, ai_runs: 1, research_runs: 1, research_site_imports: 1 });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(f.workflowCreates()).toBe(1);
    } finally { await f.dispose(); }
  }, 30000);

it("recovers the exact outline failure for opted-in clients and settles once without retrying", async () => {
  const responses = [discovery(), reply({ targetRole: "Private echo", locale: "en-US", notes: "Private diagnostic" })];
  const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift()!);
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { ...request, mutationId: "malformed-outline-1" };
    const start = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await start.json());
    const job = await f.ownedJob("owner-a", run.id);
    expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
    await f.reopen();
    await f.runCron();
    const recover = () => f.request("/api/intelligence/research/recover", { kind: "start", ...mutation });
    const old = recover();
    old.headers.set("x-arc-research-startup-detail", "1");
    const legacy = researchSuccessEnvelopeSchema.parse(await (await f.dispatch(old, "owner-a")).json());
    expect(legacy.run).toMatchObject({ state: "failed", failureCategory: "invalid-result", retryable: false });
    expect(legacy.run).not.toHaveProperty("failureDetail");
    const current = recover();
    current.headers.set("x-arc-research-draft-detail", "1");
    const body = await (await f.dispatch(current, "owner-a")).json();
    expect(researchSuccessEnvelopeSchema.parse(body).run).toMatchObject({ state: "failed", failureDetail: "outline-format",
      failureCategory: "invalid-result", id: run.id, retryable: false });
    expect(JSON.stringify(body)).not.toMatch(/Private|invalid-transport|usage|targetRole|notes/);
    expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
      .toEqual({ status: "settled", settled_micros: 20000 });
    expect(f.businessCounts()).toMatchObject({ research_packages: 0, research_runs: 1, ai_runs: 1, research_site_imports: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(f.workflowCreates()).toBe(1);
  } finally { await f.dispose(); }
}, 30000);

it("settles a cost-only error through the actual workflow once without publishing unverified sources", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => reply("missing search count", [], undefined, 0.001234567));
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { ...request, mutationId: "incomplete-usage-01" };
    const response = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await response.json());
    const job = await f.ownedJob("owner-a", run.id);
    expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
    await f.reopen();
    expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
    await f.runCron();
    const restored = await f.dispatch(f.request("/api/intelligence/research/recover", { kind: "start", ...mutation }), "owner-a");
    const body = await restored.json();
    expect(researchSuccessEnvelopeSchema.parse(body).run).toMatchObject({ state: "failed", id: run.id });
    expect(JSON.stringify(body)).not.toMatch(/billedMicros|gen-|usage|missing search count/);
    expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
      .toEqual({ status: "settled", settled_micros: 1235 });
    expect(f.siteDb.database.prepare("SELECT reserved_micros,settled_micros FROM ai_budget_buckets").all())
      .toEqual(Array(2).fill({ reserved_micros: 0, settled_micros: 1235 }));
    expect(f.businessCounts()).toMatchObject({ research_packages: 0, research_runs: 1, research_site_imports: 1 });
    expect(fetch).toHaveBeenCalledOnce();
    expect(f.siteKeyReads()).toBe(0);
    f.setWallNow(f.wallNow() + 60_001);
    const next = await f.dispatch(f.request("/api/intelligence/research", { ...mutation, mutationId: "retry-allowed-02" }), "owner-a");
    expect(researchSuccessEnvelopeSchema.parse(await next.json()).run.state).toBe("queued");
  } finally { await f.dispose(); }
}, 30000);

it("imports a repaired Research job exactly once through the durable workflow, recovery and public API", async () => {
  const { outline, units } = drafts();
  const replies = [discovery(), reply(outline), reply({ units: units.slice(1) }), reply({ units: units.slice(0, 1) })];
  const fetch = vi.fn<typeof globalThis.fetch>(async () => replies.shift()!);
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { ...request, mutationId: "staged-original-1" };
    const response = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await response.json());
    const job = await f.ownedJob("owner-a", run.id);
    expect(run.state).toBe("queued");
    expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
    await f.reopen();
    expect((await f.runWorkflowBody(job.jobId)).state).toBe("recorded");
    await f.runCron();
    const restored = await f.dispatch(f.request("/api/intelligence/research/recover", { kind: "start", ...mutation }), "owner-a");
    expect(researchSuccessEnvelopeSchema.parse(await restored.json()).run).toMatchObject({ state: "ready", id: run.id });
    expect(f.businessCounts()).toMatchObject({ research_runs: 1, research_site_imports: 1, ai_budget_reservations: 1,
      research_executor_jobs: 1, research_executor_results: 1, ai_runs: 1, research_packages: 1 });
    expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
      .toEqual({ status: "settled", settled_micros: 40000 });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(f.workflowCreates()).toBe(1);
    expect(f.siteKeyReads()).toBe(0);
    const repeated = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    expect(researchSuccessEnvelopeSchema.parse(await repeated.json()).run.id).toBe(run.id);
    expect(f.workflowCreates()).toBe(1);
    f.setWallNow(f.wallNow() + 60_001);
    const next = await f.dispatch(f.request("/api/intelligence/research", { ...mutation, mutationId: "fresh-owner-b" }), "owner-b");
    expect(next.status).toBe(200);
    expect(researchSuccessEnvelopeSchema.parse(await next.json()).run.state).toBe("queued");
    expect(f.workflowCreates()).toBe(2);
    expect(job.validationContext.promptVersion).toBe("research-staged-v13");
  } finally { await f.dispose(); }
}, 30000);

it("isolates staged jobs from legacy cache identities and rejects unknown pipeline settings", () => {
  const legacy = readResearchPolicyConfiguration(TEST_PRODUCTION_ENVIRONMENT)!;
  const staged = readResearchPolicyConfiguration({ ...TEST_PRODUCTION_ENVIRONMENT, ARC_AI_RESEARCH_PIPELINE: "staged-v1", ARC_AI_RESEARCH_MAX_COST_MICROS: "3000000" })!;
  expect(staged.configuration.configFingerprint).not.toBe(legacy.configuration.configFingerprint);
  expect(readResearchPolicyConfiguration({ ...TEST_PRODUCTION_ENVIRONMENT, ARC_AI_RESEARCH_PIPELINE: "typo" })).toBeNull();
});

it.each(["research-staged-v1", "research-staged-v2", "research-staged-v3", "research-staged-v4", "research-staged-v5", "research-staged-v6", "research-staged-v7", "research-staged-v8", "research-staged-v9", "research-staged-v10", "research-staged-v11", "research-staged-v12", "research-staged-v13"])("keeps Site search checks for %s and legacy receipt recovery", async promptVersion => {
  const f = await createSiteImportFixture();
  try {
    const receipt = validReceipt(f.execution);
    expect(prepareSiteImport(f.execution, receipt).decision.kind).toBe("ready");
    const job = { ...f.execution, validationContext: { ...f.execution.validationContext, promptVersion } };
    expect(prepareSiteImport(job, receipt)).toMatchObject({ decision: { kind: "failed" }, settlement: { kind: "actual" } });
    expect(prepareSiteImport(job, { ...receipt, outcome: { ...receipt.outcome, usage: null } }))
      .toMatchObject({ decision: { kind: "failed" }, settlement: { kind: "unknown" } });
    receipt.outcome.usage.webSearchRequests = 1;
    expect(prepareSiteImport(job, receipt).decision.kind).toBe("ready");
  } finally { f.db.database.close(); }
});
