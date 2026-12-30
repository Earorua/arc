// @vitest-environment node
import { D1AdminRepository } from "../../app/server/admin/d1-admin-repository";
import { expect, it, vi } from "vitest";
import { researchSuccessEnvelopeSchema } from "../../app/contracts/research";
import { createResearchPublicFixture } from "../helpers/research-public-fixture";
import { validAnnotations } from "../fixtures/research/valid-candidate";
import { discovery, drafts, reply } from "../fixtures/research/staged-responses";
import { sweepResearchProgress } from "../../worker/research-executor/research-progress";

async function fixture(alias = false, firstSearch = discovery(), partial = false) {
  const { outline, units } = drafts();
  const extra = { ...outline.skills[1]!, id: "measurement", name: "Measurement" };
  outline.skills.push(extra);
  outline.stages.at(-1)!.skillIds.push(extra.id);
  const final = units.filter(u => u.skillId === outline.skills[1]!.id)
    .map(u => ({ ...u, skillId: extra.id, title: "Measurement " + u.kind }));
  const { prerequisiteEdges, ...fields } = outline;
  const plan = alias ? { arcOutline: { ...fields, prerequisite_edges: prerequisiteEdges } } : outline;
  const pending = [...units.slice(1), ...final];
  const responses = partial ? [firstSearch, reply(plan), reply({ units: units.slice(0, 1) }), reply({ units: [] }),
    reply({ units: pending.slice(0, 9) }), reply({ units: pending.slice(9) })]
    : [firstSearch, reply(plan), reply({ units }), reply({ units: final })];
  const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift()!);
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { role: "Data Product Manager", locale: "en-US", mutationId: "checkpoint-job-01" };
    const queued = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await queued.json());
    const { jobId } = await f.ownedJob("owner-a", run.id);
    const step = (turn: number) => f.runWorkflowStep(jobId, turn);
    const list = async () => (await f.bucket.list({ prefix: "research-progress/v8/" })).objects;
    return { f, fetch, mutation, step, jobId, list };
  } catch (error) { await f.dispose(); throw error; }
}

it("filters mixed citations before saving and resumes without repeating the search", async () => {
  const bad = { ...validAnnotations[0]!, title: "Excluded marker", url: "http://ocw.mit.edu/courses/excluded/" };
  const { f, fetch, step, list } = await fixture(false, reply(bad.url, [bad, ...validAnnotations], 2));
  try {
    expect(await step(0)).toBe("saved-v8");
    const saved = (await list()).find(o => o.key.endsWith(".json"))!.key;
    const stored = await (await f.bucket.get(saved))!.text();
    expect(stored).not.toMatch(/excluded/i);
    expect(JSON.parse(stored).annotations).toEqual(validAnnotations);
    f.setWallNow(f.wallNow() + 1500);
    await f.reopen();
    expect(await step(1)).toBe("saved-v8");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body)).response_format.json_schema.name).toBe("arc_outline");
  } finally { await f.dispose(); }
}, 30000);

it.each([false, true])("recovers a verified outline and first lesson batch across restarts, settling each stage once (alias %s)", async alias => {
  const { f, fetch, step, jobId, list, mutation } = await fixture(alias);
  try {
    for (let turn = 0; turn < 3; turn++) {
      expect(await step(turn)).toBe("saved-v8");
      expect(fetch).toHaveBeenCalledTimes(turn + 1);
      expect(f.businessCounts()).toMatchObject({ research_executor_results: 0, research_packages: 0 });
      const files = await list();
      expect(files.filter(o => o.key.endsWith(".json"))).toHaveLength(turn + 1);
      const stored = await (await f.bucket.get(files.find(o => o.key.endsWith(".json"))!.key))!.text();
      expect(stored).not.toMatch(/synthetic-private-key|Bearer |"messages":|OPENROUTER/u);
      f.setWallNow(f.wallNow() + 1500);
      await f.reopen();
    }
    // Re-enter an already persisted step. A successful result is never bought again.
    expect(await step(2)).toBe("saved-v8");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await step(3)).toMatchObject({ state: "recorded", jobId });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(JSON.parse(JSON.parse(String(fetch.mock.calls[3]![1]!.body)).messages[1].content).skills)
      .toMatchObject([{ id: "measurement" }]);
    expect((await list()).filter(o => !o.key.endsWith(".claim"))).toHaveLength(0);
    expect(await step(3)).toMatchObject({ state: "recorded" });
    await f.runCron();
    const restored = await f.dispatch(f.request("/api/intelligence/research/recover", { kind: "start", ...mutation }), "owner-a");
    expect(researchSuccessEnvelopeSchema.parse(await restored.json()).run.state).toBe("ready");
    expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
      .toEqual({ status: "settled", settled_micros: 40000 });
    expect(f.businessCounts()).toMatchObject({ research_packages: 1, research_executor_results: 1 });
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally { await f.dispose(); }
}, 45000);

it("rebuilds the same v12 assignments after a restart, then counts direct and adjusted activities separately", async () => {
  const { outline, units } = drafts();
  for (const skill of outline.skills) skill.masteryCriteria.push("Explain the decision in a review.", "Check an alternative example.");
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.tools) return discovery();
    if (body.response_format.json_schema.name === "arc_outline") return reply(outline);
    const { assignments } = JSON.parse(body.messages[1].content);
    const result: Record<string, unknown> = {};
    for (const a of assignments) {
      const u = units.find(x => x.skillId === a.skillId && x.kind === a.kind)!;
      const { title, objective, whyNow, steps, buildTask, completionCriteria, proofRequirement, rubric } = u;
      result[a.key] = { title, objective, whyNow, steps: a.key === "activity_01" ? [{ label: "Document", minutes: 95 }] : steps,
        buildTask, completionCriteria, proofRequirement, rubric: a.key === "activity_02" && !body.messages[1].content.includes('"corrections":') ? [] : rubric };
    }
    return reply({ units: result });
  });
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { role: "Digital Archivist", locale: "en-US", mutationId: "v12-resume-01" };
    const response = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await response.json());
    const { jobId } = await f.ownedJob("owner-a", run.id);
    for (let step = 0; step < 4; step++) {
      expect(await f.runWorkflowStep(jobId, step)).toBe("saved-v8");
      f.setWallNow(f.wallNow() + 1000);
      await f.reopen();
      expect(await f.runWorkflowStep(jobId, step)).toBe("saved-v8");
      expect(fetch).toHaveBeenCalledTimes(step + 1);
    }
    expect(await f.runWorkflowStep(jobId, 4)).toMatchObject({ state: "recorded" });
    const batches = fetch.mock.calls.slice(2).map(([, init]) => JSON.parse(JSON.parse(String(init?.body)).messages[1].content).assignments);
    expect(batches.map(b => b.length)).toEqual([6, 3, 1]);
    expect(batches[2][0]).toEqual(batches[0][1]);
    await f.runCron();
    await f.runCron();
    const report = (await new D1AdminRepository(f.siteDb as unknown as D1Database,
      () => new Date(f.wallNow())).getHealthSnapshot()).researchQuality!;
    expect(report).toMatchObject({ total: 1, ready: 1, attempts: 1, repaired: 1, spentMicros: 50000,
      firstPass: { runs: 1, direct: 0, found: 1, outlines: 1, covered: 1, activities: 9, adjusted: 1, accepted: 8,
        requested: 1, missing: 0, resource: 0, timing: 0, format: 1, rescheduled: 1, fields: { rubric: 1 } } });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(f.businessCounts()).toMatchObject({ research_packages: 1 });
    expect(JSON.stringify(report)).not.toMatch(/Digital Archivist|owner-a|activity_01|Document|https:/);
  } finally { await f.dispose(); }
}, 45000);

it("resumes between two disjoint lesson corrections and settles the six calls once", async () => {
  const { f, fetch, step, jobId, mutation } = await fixture(false, discovery(), true);
  try {
    for (let turn = 0; turn < 5; turn++) {
      expect(await step(turn)).toBe("saved-v8");
      f.setWallNow(f.wallNow() + 1500);
    }
    await f.reopen();
    expect(await step(4)).toBe("saved-v8");
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(await step(5)).toMatchObject({ state: "recorded", jobId });
    expect(await step(5)).toMatchObject({ state: "recorded" });
    await f.runCron();
    const response = await f.dispatch(f.request("/api/intelligence/research/recover", { kind: "start", ...mutation }), "owner-a");
    expect(researchSuccessEnvelopeSchema.parse(await response.json()).run.state).toBe("ready");
    expect(f.siteDb.database.prepare("SELECT status,settled_micros FROM ai_budget_reservations").get())
      .toEqual({ status: "settled", settled_micros: 60000 });
    const counters = f.siteDb.database.prepare(
      "SELECT json_extract(receipt_metadata_json, '$.outcome.searchStats.lessons') AS details FROM research_site_imports").get();
    expect(JSON.parse(String(counters?.details))).toEqual({ expected: 12, accepted: 1, matched: 1, requested: 11 });
    expect(fetch).toHaveBeenCalledTimes(6);
  } finally { await f.dispose(); }
}, 45000);

it.each(["missing", "changed", "skip", "ambiguous"])("blocks dispatch after %s progress without guessing the charge", async mode => {
  const { f, fetch, step, list } = await fixture();
  try {
    expect(await step(0)).toBe("saved-v8");
    const saved = (await list()).find(o => o.key.endsWith(".json"))!.key;
    if (mode === "missing" || mode === "ambiguous") await f.bucket.delete(saved);
    if (mode === "changed") await f.bucket.put(saved, "{}");
    const turn = mode === "skip" ? 2 : mode === "ambiguous" ? 0 : 1;
    expect(await step(turn)).toMatchObject({ state: "unavailable" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(f.businessCounts()).toMatchObject({ research_executor_results: 0, research_packages: 0 });
    const marker = await f.bucket.put("unrelated/receipt", "keep");
    await sweepResearchProgress(f.bucket, f.wallNow());
    expect((await list()).length).toBeGreaterThan(0);
    await sweepResearchProgress(f.bucket, f.wallNow() + 86_400_001);
    expect(await list()).toEqual([]);
    expect((await f.bucket.get(marker!.key))!.size).toBe(4);
  } finally { await f.dispose(); }
}, 30000);

it("shares a deadline across steps and settles all earlier usage without another request", async () => {
  const { f, fetch, step } = await fixture();
  try {
    expect(await step(0)).toBe("saved-v8");
    expect(await step(1)).toBe("saved-v8");
    f.setWallNow(f.wallNow() + 1_200_001);
    expect(await step(2)).toMatchObject({ state: "recorded" });
    expect(fetch).toHaveBeenCalledTimes(2);
    await f.runCron();
    expect(f.siteDb.database.prepare("SELECT settled_micros FROM ai_budget_reservations").get())
      .toEqual({ settled_micros: 20000 });
  } finally { await f.dispose(); }
}, 30000);

it("fences two workers trying the same step", async () => {
  const { f, step, fetch } = await fixture();
  try {
    expect(await step(0)).toBe("saved-v8");
    const results = await Promise.all([step(1), step(1)]);
    expect(results).toContain("saved-v8");
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { await f.dispose(); }
}, 30000);
