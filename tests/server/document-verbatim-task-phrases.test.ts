// @vitest-environment node
import { expect, it } from "vitest";
import { documentExtractionSchema, type DocumentCandidate } from "../../app/contracts/documents";
import { validateDocumentExtraction } from "../../app/server/documents/extraction-validator";
import { KIMI_VERBATIM_TERMS_POLICY_ID } from "../../app/server/documents/policy";
import { readSourceSpanExtraction, sourceSpanPolicy } from "../../worker/document-executor/source-span-extraction";
import { createMaterialMentionReviewFixture } from "../helpers/material-mention-review-fixture";
import { materialContextRequest } from "../helpers/material-planning";

type Options = {
  kind?: DocumentCandidate["kind"];
  document?: "resume" | "jd" | "supplement";
  level?: DocumentCandidate["selfLevelHint"];
  ask?: boolean;
  legacy?: boolean;
};
function extract(text: string, terms: readonly string[], options: Options = {}) {
  const kind = options.kind ?? "experience";
  const source = { segmentId: "segment-1", quote: text };
  const input = { text, kind: options.document ?? "resume", segments: [{ id: source.segmentId, start: 0, end: text.length }] };
  const content = JSON.stringify({ format: "source-spans-v3", items: [{
    kind, source, requirementLevel: kind === "requirement" ? "must" : null, skillTerms: terms, selfLevelHint: options.level ?? null,
  }], reviewPoints: options.ask ? [{ code: "confirm-self-assessment", source }] : [] });
  const result = readSourceSpanExtraction({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] },
    input, undefined, options.legacy ? "source-spans-v3" : sourceSpanPolicy(KIMI_VERBATIM_TERMS_POLICY_ID)!);
  expect(result.extractionRead).toBe("parsed");
  const draft = documentExtractionSchema.parse(result.candidate);
  const fact = draft.items[0]!;
  expect(fact.text).toBe(text);
  expect(fact.source).toEqual(source);
  if (!options.legacy) {
    const projected = validateDocumentExtraction(draft, "owner", { ...input, ownerId: "owner", lifecycle: "active",
      documentId: "doc", documentVersionId: "version", textVersionId: "text" }, KIMI_VERBATIM_TERMS_POLICY_ID);
    expect(projected.items[0]?.skillLabels).toEqual(fact.skillLabels);
    expect(projected.items[0]?.sourceRef).toMatchObject({ start: 0, end: text.length });
    expect(projected.selfAssessmentHints.map(h => h.level)).toEqual(fact.selfLevelHint ? fact.skillLabels.map(() => fact.selfLevelHint) : []);
    for (const label of fact.skillLabels) expect(terms.some(t => t.includes(label))).toBe(true);
  }
  return { ...fact, reviews: (draft.reviewPoints ?? []).map(q => q.code) };
}

it.each([
  ["我编写了 GraphQL 查询语句。", "编写了 GraphQL 查询语句", ["GraphQL 查询语句"]],
  ["I built HTML email templates.", "built HTML email templates", ["HTML email templates"]],
  ["我使用 Ruby 清洗重复行。", "使用 Ruby 清洗重复行", ["Ruby", "清洗重复行"]],
  ["用 Kotlin 写过 csv reader。", "用 Kotlin 写过 csv reader", ["Kotlin", "csv reader"]],
  ["I compared three samples using a rank-test.", "compared three samples using a rank-test", ["compared three samples", "rank-test"]],
  ["I analyzed trends using Python.", "analyzed trends using Python", ["analyzed trends", "Python"]],
] as const)("keeps only exact topic spans inside the nominated work phrase in %s", (text, phrase, expected) => {
  expect(extract(text, [phrase]).skillLabels).toEqual(expected);
});

it("applies the same tool split to a JD without changing requirement priority or adding a rating", () => {
  const result = extract("加分：使用 Kotlin 自动化接口测试。", ["使用 Kotlin 自动化接口测试"], { kind: "requirement", document: "jd" });
  expect(result).toMatchObject({ skillLabels: ["Kotlin", "自动化接口测试"], requirementLevel: "preferred", selfLevelHint: null });
});

it("de-duplicates the tool while keeping the full quote and any separately nominated topic", () => {
  const result = extract("我使用 Ruby 清洗重复行，并记录来源。", ["Ruby", "使用 Ruby 清洗重复行", "记录来源"]);
  expect(result.skillLabels).toEqual(["Ruby", "清洗重复行", "记录来源"]);
});

it.each([
  ["使用 Ruby 清洗重复行，Ruby 也用于别的任务。", "使用 Ruby 清洗重复行"],
  ["I built automated regression tests.", "built automated regression tests"],
  ["I compared results using a public report.", "compared results using a public report"],
  ["I compared results using a t-test tutorial.", "compared results using a t-test tutorial"],
  ["I built API clients and adapters.", "built API clients and adapters"],
  ["用 Ruby 清洗数据并整理记录。", "用 Ruby 清洗数据并整理记录"],
] as const)("leaves ambiguous or nontechnical phrases intact in %s", (text, phrase) => {
  expect(extract(text, [phrase]).skillLabels).toEqual([phrase]);
});

it("keeps all original nominations if splitting would exceed the eight-topic limit", () => {
  const labels = ["使用 Ruby 清洗重复行", "Kotlin", "Java", "Rust", "Swift", "HTML", "Scala", "CSS"];
  expect(extract(labels.join("，") + "。", labels).skillLabels).toEqual(labels);
});

it("never expands an absent or partial nomination or modifies historical policies", () => {
  const text = "I built HTML email templates，性能测试由同事协助。";
  expect(extract(text, ["HTML"]).skillLabels).toEqual(["HTML"]);
  expect(extract(text, []).skillLabels).toEqual([]);
  expect(extract(text, ["built HTML email templates"], { legacy: true }).skillLabels).toEqual(["built HTML email templates"]);
  expect(extract("使用 Kotlin 自动化接口测试。", ["使用 Rust 自动化接口测试"]).skillLabels).toEqual([]);
});

it("separates a directly denied task from a distinct, explicitly requested practice goal", () => {
  const text = "I have not deployed a live service and want practice with release planning.";
  for (const terms of [["deployed a live service", "release planning"], ["release planning", "deployed a live service"]]) {
    expect(extract(text, terms, { kind: "constraint" })).toMatchObject({
      skillLabels: ["release planning"], selfLevelHint: null, reviews: ["confirm-self-assessment"],
    });
  }
});

it.each([
  ["I have not deployed a live service.", ["deployed a live service"]],
  ["I have not deployed a live service and want practice with release planning.", ["deployed a live service"]],
  ["I have not deployed a live service and want practice with service.", ["deployed a live service", "service"]],
  ["I have not deployed a live service and do not want practice with release planning.", ["deployed a live service", "release planning"]],
  ["I have not deployed a live service and want practice with release planning and logging.", ["deployed a live service", "release planning", "logging"]],
  ["They have not deployed a live service and want practice with release planning.", ["deployed a live service", "release planning"]],
  ["I have not deployed Kafka and want practice with monitoring.", ["Kafka", "monitoring"]],
] as const)("retains ambiguous constraints and unpaired negative mentions in %s", (text, terms) => {
  expect(extract(text, terms, { kind: "constraint" })).toMatchObject({ skillLabels: terms, selfLevelHint: null });
});

it("honours a reviewed knowledge claim when the model named only the reading, never the excluded work", () => {
  const text = "阅读过缓存协议的说明，尚未独立开展性能调优。";
  const terms = ["缓存协议"];
  expect(extract(text, terms, { kind: "skill-claim", ask: true })).toMatchObject({
    skillLabels: terms, selfLevelHint: "conceptual", reviews: ["confirm-self-assessment"],
  });
  expect(extract(text, terms, { kind: "skill-claim" }).selfLevelHint).toBeNull();
  expect(extract(text, terms, { kind: "skill-claim", ask: true, document: "supplement" }).selfLevelHint).toBeNull();
  expect(extract(text, [...terms, "unmatched"], { kind: "skill-claim", ask: true }).selfLevelHint).toBeNull();
});

it("keeps a proposed reading level when a separate implementation is explicitly excluded", () => {
  const opts = { kind: "skill-claim", level: "conceptual", ask: true } as const;
  expect(extract("只读过 queue design 文档，尚未实现调度器。", ["queue design"], opts))
    .toMatchObject({ skillLabels: ["queue design"], selfLevelHint: "conceptual" });
  expect(extract("只读过 queue design 文档，尚未实现 queue design。", ["queue design"], opts).selfLevelHint).toBeNull();
  expect(extract("同事只读过 queue design 文档，尚未实现调度器。", ["queue design"], opts).selfLevelHint).toBeNull();
});

it.each([
  ["I wrote integration tests for a Scala parser using supplied examples.", ["integration tests", "Scala parser"]],
  ["Maple Cloud 实习：followed a runbook to configure Redis.", ["Redis"]],
  ["I tested the queue following a tutorial.", ["queue"]],
] as const)("suggests guided only for an evidenced personal instructional exercise in %s", (text, terms) => {
  const draft = extract(text, terms);
  expect(draft).toMatchObject({ skillLabels: terms, selfLevelHint: "guided", reviews: ["confirm-self-assessment"] });
});

it.each([
  ["My colleague wrote examples for Scala using supplied examples.", ["Scala"]],
  ["I tested Redis and my colleague tested Kafka using supplied examples.", ["Redis", "Kafka"]],
  ["I tested Redis independently and configured Kafka using supplied examples.", ["Redis"]],
  ["I tested Redis without using supplied examples.", ["Redis"]],
  ["I plan to configure Redis using supplied examples.", ["Redis"]],
  ["I read that I tested Redis using supplied examples.", ["Redis"]],
  ["I tested Redis using supplied examples, but Kafka is still unknown.", ["Redis", "Kafka"]],
  ["I tested Redis using supplied examples.", ["Redis", "absent topic"]],
  ["I tested Redis using supplied examples.", []],
  ["I used Redis to store examples.", ["Redis"]],
  ["I tested Redis using supplied examples of customer data.", ["Redis"]],
  ["I tested Redis using supplied examples for a future exercise.", ["Redis"]],
  ["I followed a runbook to observe a colleague configuring Redis.", ["Redis"]],
  ["I wrote instructions for a colleague testing Redis using supplied examples.", ["Redis"]],
  ["I tested Redis using supplied examples.", ["supplied examples"]],
  ["我维护 Vue 组件，交互测试由老师协助。", ["Vue 组件", "交互测试"]],
] as const)("does not manufacture guidance from another scope or partial evidence in %s", (text, terms) => {
  expect(extract(text, terms).selfLevelHint).toBeNull();
});

it("limits optional instructional suggestions to V4 résumé experience with no proposed rating", () => {
  const text = "I tested Redis using supplied examples.";
  for (const options of [{ document: "jd" }, { document: "supplement" }, { legacy: true }, { kind: "skill-claim" }, { level: "uncertain" }] as const) {
    expect(extract(text, ["Redis"], options).selfLevelHint).toBeNull();
  }
});

it("leaves missing topics for explicit correction and carries both edits through a reload into the confirmed plan", async () => {
  const fixture = createMaterialMentionReviewFixture();
  const text = "Built a Vue dashboard，兼容性测试由同伴协助。";
  const { reviews, ...item } = extract(text, ["Vue"]);
  expect(item.skillLabels).toEqual(["Vue"]);
  expect(item.selfLevelHint).toBeNull();
  expect(reviews).toEqual([]);
  try {
    const { client } = fixture;
    const doc = await client.request("createDocument", { kind: "resume", displayName: "Portfolio", text, mutationId: "make-doc" });
    expect((await fixture.deliver(doc, [item], KIMI_VERBATIM_TERMS_POLICY_ID)).disposition).toBe("initialized");
    const ref = { documentId: doc.documentId, textVersionId: doc.textVersionId };
    let draft = (await client.request("readDocumentReviewDraft", ref)).draft!;
    for (const sourceTerm of ["dashboard", "兼容性测试"]) {
      const current = draft.items[0]!;
      const updated = await client.request("saveDocumentReviewDraft", { ...ref, expectedRevision: draft.revision,
        extractionId: draft.extractionId, mutationId: "edit-" + draft.revision, selfAssessmentHints: [],
        skillTermAddition: { itemId: current.id, sourceTerm },
        items: [{ ...current, origin: "user", skillLabels: [...current.skillLabels!, sourceTerm] }] });
      fixture.restart();
      draft = (await client.request("readDocumentReviewDraft", ref)).draft!;
      expect(draft).toEqual(updated.draft);
    }
    expect(draft.selfAssessmentHints).toEqual([]);
    const confirmed = await client.request("createDocumentConfirmation", { ...ref, documentVersionId: doc.documentVersionId,
      items: draft.items, reviewRevision: draft.revision, expectedRevision: doc.revision, mutationId: "confirm" });
    const inputs = materialContextRequest();
    const selectionRef = await client.request("createMaterialSelection", { scope: inputs.scope, entries: [{ slot: "resume",
      documentId: doc.documentId, documentVersionId: doc.documentVersionId, confirmationId: confirmed.confirmationId }], mutationId: "select" });
    const { preview } = await client.request("createMaterialContext", { ...inputs, selectionRef });
    expect(preview.confirmedItems).toMatchObject([{ text, skillLabels: ["Vue", "dashboard", "兼容性测试"], origin: "user" }]);
  } finally { fixture.dispose(); }
});
