// @vitest-environment node
import { expect, it, vi } from "vitest";
import { D1AdminRepository } from "../../app/server/admin/d1-admin-repository";
import { researchSuccessEnvelopeSchema } from "../../app/contracts/research";
import { createResearchPublicFixture } from "../helpers/research-public-fixture";
import { drafts, reply } from "../fixtures/research/staged-responses";
import { validAnnotations } from "../fixtures/research/valid-candidate";
import { searchStatsSchema } from "../../app/server/research/search-signals";

it("validates a bounded set of stages and never accepts private fields or impossible counters", () => {
  const record = { stage: "outline", stages: ["search", "outline"], seen: 3, removed: 1, repair: false };
  expect(searchStatsSchema.safeParse(record).success).toBe(true);
  const lessonStats = { ...record, stage: "lessons", stages: ["search", "outline", "lessons"] };
  const lessons = { expected: 12, accepted: 1, matched: 4, requested: 0 };
  expect(searchStatsSchema.safeParse({ ...lessonStats, lessons }).success).toBe(true);
  for (const update of [{ matched: 13 }, { matched: 0 }, { accepted: 5 }, { requested: 12 },
    { requested: 1 }, { expected: 13 }, { expected: 57 }, { title: "private" }]) {
    expect(searchStatsSchema.safeParse({ ...lessonStats, lessons: { ...lessons, ...update } }).success).toBe(false);
  }
  for (const invalid of [{ removed: 4 }, { seen: 513 }, { url: "private" }, { stage: "private" },
    { stages: [] }, { stages: ["search"] }, { stages: ["outline", "outline"] }]) {
    expect(searchStatsSchema.safeParse({ ...record, ...invalid }).success).toBe(false);
  }
});

it("rejects impossible first-pass totals and unapproved field labels", () => {
  const counts = { adjusted: 1, rescheduled: 1, missing: 1, format: 1, timing: 0, resource: 0, fields: { rubric: 1 } };
  const sample = (activities: unknown) => ({ stage: "lessons", stages: ["search", "outline", "lessons"],
    seen: 1, removed: 0, repair: false, lessons: { expected: 3, accepted: 1, matched: 2, requested: 0 },
    firstPass: { search: true, outline: true, activities } });
  expect(searchStatsSchema.safeParse(sample(counts)).success).toBe(true);
  for (const change of [{ adjusted: 2 }, { missing: 2 }, { format: 0 }, { fields: { rubric: 2 } },
    { fields: { privateLabel: 1 } }, { timing: 1 }, { rescheduled: 2 }]) {
    expect(searchStatsSchema.safeParse(sample({ ...counts, ...change })).success).toBe(false);
  }
});

it.each(["ready", "failed"] as const)("counts a %s job once across workflow restarts, without private data", async state => {
  const { outline, units } = drafts();
  const bad = { ...validAnnotations[0]!, url: "http://ocw.mit.edu/courses/excluded/" };
  const responses = state === "ready"
    ? [reply("notes", [bad, ...validAnnotations], 1), reply(outline), reply({ units: units.slice(1) }), reply({ units: units.slice(0, 1) })]
    : [reply("nothing", [bad], 1), reply("nothing", [bad], 1)];
  const calls = responses.length;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift()!);
  const f = await createResearchPublicFixture({ stagedFetch: fetch });
  try {
    const mutation = { role: "Data Product Manager", locale: "en-US", mutationId: "quality-sample-001" };
    const queued = await f.dispatch(f.request("/api/intelligence/research", mutation), "owner-a");
    const { run } = researchSuccessEnvelopeSchema.parse(await queued.json());
    const { jobId } = await f.ownedJob("owner-a", run.id);
    const metrics = async (at = f.wallNow()) => (await new D1AdminRepository(f.siteDb as unknown as D1Database,
      () => new Date(at)).getHealthSnapshot()).researchQuality!;
    expect(await metrics()).toMatchObject({ total: 0, ready: 0, seen: 0, attempts: 0 });
    for (let turn = 0; turn < calls; turn++) {
      const value = await f.runWorkflowStep(jobId, turn);
      if (turn < calls - 1) expect(value).toBe("saved-v8");
      else expect(value).toMatchObject({ state: "recorded" });
      f.setWallNow(f.wallNow() + 1500);
      await f.reopen();
    }
    await f.runCron();
    await f.runCron();
    const report = await metrics();
    const ok = state === "ready" ? 1 : 0;
    expect(report).toMatchObject({ total: 1, ready: ok, measured: 1, attempts: 1, repaired: ok,
      seen: ok ? 7 : 2, removed: ok ? 1 : 2, costs: 1, spentMicros: calls * 10000, timed: 1 });
    expect(report.firstPass).toMatchObject({ runs: 1, found: ok, outlines: ok, covered: ok,
      direct: 0, activities: ok * 9, accepted: ok * 8, adjusted: ok * 8, requested: ok,
      missing: ok, format: 0, resource: 0, timing: 0, rescheduled: 0, fields: {} });
    expect(report.durationMs).toBeGreaterThanOrEqual(1500);
    expect(report.stages).toContainEqual({ stage: "search", reached: 1, failed: 0 });
    if (ok) {
      expect(report.stages).toContainEqual({ stage: "completion", reached: 1, failed: 0 });
      expect(report.stages).toContainEqual({ stage: "validation", reached: 1, failed: 0 });
      expect(report.reasons).toEqual([]);
    } else {
      expect(report.stages).toContainEqual({ stage: "supplement", reached: 1, failed: 1 });
      expect(report.reasons).toEqual([{ reason: "no-approved-sources", count: 1 }]);
    }
    expect(JSON.stringify(report)).not.toMatch(/private|owner-a|Data Product|https?:|ref-|role|@/i);
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect((await metrics(f.wallNow() + 8 * 86400000)).total).toBe(0);
  } finally { await f.dispose(); }
}, 45000);
