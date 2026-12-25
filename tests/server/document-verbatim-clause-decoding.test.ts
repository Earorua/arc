// @vitest-environment node
import { expect, it } from "vitest";
import { flagshipBlueprint } from "../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../app/data/flagship-unit-registry";
import { mapMaterialItemTerms } from "../../app/lib/materials/skill-mapper";
import { createMaterialMentionReviewFixture } from "../helpers/material-mention-review-fixture";
import { materialContextRequest } from "../helpers/material-planning";
import { documentExtractionSchema, type DocumentCandidate } from "../../app/contracts/documents";
import { KIMI_VERBATIM_TERMS_POLICY_ID } from "../../app/server/documents/policy";
import { validateDocumentExtraction } from "../../app/server/documents/extraction-validator";
import { readSourceSpanExtraction, sourceSpanPolicy } from "../../worker/document-executor/source-span-extraction";

const policy = sourceSpanPolicy(KIMI_VERBATIM_TERMS_POLICY_ID, "clause-coverage-v1")!;
const prior = sourceSpanPolicy(KIMI_VERBATIM_TERMS_POLICY_ID)!;
type Source = { text: string; kind: "jd" | "resume" | "supplement"; segments: { id: string; start: number; end: number }[] };
function source(text: string, kind: Source["kind"] = "resume"): Source {
  return { text, kind, segments: [{ id: "main", start: 0, end: text.length }] };
}
function item(quote: string, kind: DocumentCandidate["kind"], skillTerms: string[], selfLevelHint: DocumentCandidate["selfLevelHint"] = null) {
  return { kind, source: { segmentId: "main", quote }, requirementLevel: kind === "requirement" ? "must" : null, skillTerms, selfLevelHint };
}
function assessment(quote: string) {
  return { code: "confirm-self-assessment", source: { segmentId: "main", quote } };
}
function decode(input: Source, items: unknown[], reviewPoints: unknown[] = [], selected = policy) {
  const content = JSON.stringify({ format: "source-spans-v3", items, reviewPoints });
  return readSourceSpanExtraction({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] },
    input, undefined, selected);
}
function review(input: Source, items: unknown[], points: unknown[] = []) {
  const result = decode(input, items, points);
  expect(result.extractionRead).toBe("parsed");
  const parsed = documentExtractionSchema.parse(result.candidate);
  const draft = validateDocumentExtraction(parsed, "owner", { ...input, ownerId: "owner", lifecycle: "active",
    documentId: "doc", documentVersionId: "version", textVersionId: "text" }, KIMI_VERBATIM_TERMS_POLICY_ID);
  return { parsed, draft };
}

const mixed = "我了解缓存原理，未负责集群维护。";
const statements = (quote: string) => [item(quote, "skill-claim", ["缓存原理"], "conceptual"), item(quote, "constraint", [])];
it.each([false, true])("retains the complete reviewed claim when the denied work has no nomination, reverse=%s", reverse => {
  const pair = statements(mixed);
  const rows = reverse ? pair.reverse() : pair;
  const { parsed, draft } = review(source(mixed), rows, [assessment(mixed)]);
  expect(parsed.items).toHaveLength(1);
  expect(parsed.items[0]).toMatchObject({ kind: "skill-claim", text: mixed, skillLabels: ["缓存原理"], selfLevelHint: "conceptual" });
  expect(draft.selfAssessmentHints).toMatchObject([{ skillLabel: "缓存原理", level: "conceptual" }]);
  expect(decode(source(mixed), rows, [assessment(mixed)], prior).candidate).toBeNull();
});
it.each(["我了解缓存原理，负责集群维护。", "我了解缓存原理，未负责。", "我了解缓存原理，未负责缓存原理培训。",
  "同事了解缓存原理，未负责集群维护。", "我了解缓存原理，未负责集群维护或系统升级。", "我了解缓存原理，未负责集群维护但想学升级。"])(
  "rejects unsupported or ambiguous duplicate exclusions in %s", text => {
    expect(decode(source(text), statements(text), [assessment(text)]).candidate).toBeNull();
  });
it("requires full and unambiguous review evidence for an unlabelled duplicate constraint", () => {
  const [claim, limit] = statements(mixed);
  expect(decode(source(mixed), [claim, limit]).candidate).toBeNull();
  for (const bad of [[claim, limit, limit], [claim, { ...limit, selfLevelHint: "guided" }],
    [claim, { ...limit, skillTerms: ["集群"] }], [{ ...claim, selfLevelHint: null }, limit]]) {
    expect(decode(source(mixed), bad, [assessment(mixed)]).candidate).toBeNull();
  }
});

const task = "Must prepare monthly accounts.";
const jd = (separator: string): Source => ({ text: task + separator, kind: "jd", segments: [
  { id: "main", start: 0, end: task.length }, { id: "spacer", start: task.length, end: task.length + separator.length },
] });
const requirements = [item(task, "requirement", ["monthly accounts"])];
const gap = { code: "missing-information", source: { segmentId: "spacer", quote: "" } };
it("discards only redundant missing information notices for pure layout gaps", () => {
  const input = jd(" \r\n");
  const { parsed, draft } = review(input, requirements, [gap]);
  expect(parsed.reviewPoints).toEqual([]);
  expect(draft.items[0]).toMatchObject({ text: task, sourceRef: { start: 0, end: task.length } });
  expect(decode(input, requirements, [gap], prior).candidate).toBeNull();
});
it("never accepts a fabricated, substantive, duplicate or malformed empty citation", () => {
  for (const content of ["", "\nX", "\u200B", " \t."]) expect(decode(jd(content), requirements, [gap]).candidate).toBeNull();
  for (const points of [[gap, gap], [{ ...gap, code: "prompt-injection" }], [{ ...gap, another: true }],
    [{ ...gap, source: { ...gap.source, extra: 0 } }], [{ ...gap, source: { ...gap.source, segmentId: "unknown" } }],
    [{ ...gap, source: { ...gap.source, segmentId: "main" } }], [gap, assessment("missing")]]) {
    expect(decode(jd("\n"), requirements, points).candidate).toBeNull();
  }
  expect(decode(jd("\n"), [], [gap]).candidate).toBeNull();
  expect(decode(jd("\n"), [{ ...requirements[0], source: gap.source }], [gap]).candidate).toBeNull();
});

it("recovers guidance only for personal practice explicitly following feedback on that task", () => {
  const text = "I used Python scripts to compare old and new reports, following review notes.";
  const rows = [item(text, "experience", ["Python scripts", "compare old and new reports"])];
  const { draft } = review(source(text), rows);
  expect(draft.selfAssessmentHints.map(h => [h.skillLabel, h.level])).toEqual([
    ["Python scripts", "guided"], ["compare old and new reports", "guided"],
  ]);
  expect(decode(source(text), rows, [], prior).candidate).toMatchObject({ items: [{ selfLevelHint: null }] });
  for (const kind of ["jd", "supplement"] as const) {
    expect(decode(source(text, kind), rows).candidate).toMatchObject({ items: [{ selfLevelHint: null }] });
  }
});
it.each([
  "I used Python to build a report, without following review notes.",
  "I used Python to build a report independently, following review notes.",
  "I used Python to build a report and deploy the app, following review notes.",
  "I used Python to build a report while others were following review notes.",
  "I used Python to build a report, my colleague was following review notes.",
  "I used Python to help someone else test a report, following review notes.",
  "They used Python to build a report, following review notes.",
  "I have not used Python to build a report, following review notes.",
])("does not transfer guidance from a separate, attributed or unsupported activity in %s", text => {
  expect(review(source(text), [item(text, "experience", ["Python"])]).draft.selfAssessmentHints).toEqual([]);
});

it("distinguishes a reviewed independent-work limitation from a planning constraint", () => {
  const text = "I cannot yet deploy a web service myself.";
  const rows = [item(text, "constraint", ["deploy a web service"])];
  const { parsed, draft } = review(source(text), rows, [assessment(text)]);
  expect(parsed.items[0]).toMatchObject({ kind: "skill-claim", text, skillLabels: ["deploy a web service"], selfLevelHint: null });
  expect(parsed.reviewPoints).toEqual([assessment(text)]);
  expect(draft.selfAssessmentHints).toEqual([]);
  for (const [kind, ask] of [["resume", false], ["supplement", true], ["jd", true]] as const) {
    expect(decode(source(text, kind), rows, ask ? [assessment(text)] : []).candidate).toMatchObject({ items: [{ kind: "constraint" }] });
  }
});
it.each([
  "I can deploy a web service myself.", "We cannot deploy a web service independently.",
  "I cannot yet deploy a web service myself and want training.", "Someone said “I cannot yet deploy a web service myself.”",
])("keeps nonpersonal or compound constraints out of skill claims in %s", text => {
  const { parsed, draft } = review(source(text), [item(text, "constraint", ["deploy a web service"])], [assessment(text)]);
  expect(parsed.items[0]?.kind).toBe("constraint");
  expect(draft.selfAssessmentHints).toEqual([]);
});

it("keeps unconfirmed authorship visible for review without suggesting it as a skill", () => {
  const text = "个人职责未填写；我是否配置网关待确认。";
  const point = { ...assessment(text), code: "missing-information" };
  const rows = [item(text, "constraint", ["配置网关"])];
  const { parsed, draft } = review(source(text), rows, [point]);
  expect(parsed.items[0]).toMatchObject({ text, kind: "constraint", skillLabels: [] });
  expect(draft.selfAssessmentHints).toEqual([]);
  expect(parsed.reviewPoints).toEqual([point]);
  expect(decode(source(text), rows, [], prior).candidate).toMatchObject({ items: [{ skillLabels: ["配置网关"] }] });
});
it.each(["我想学习配置网关。", "我是否配置网关待确认，但希望学习认证。", "我是否配置网关并非待确认。", "我从未配置网关。"])(
  "keeps explicit study goals and separate negative mentions discoverable in %s", text => {
    const { parsed } = review(source(text), [item(text, "constraint", ["配置网关"])], [{ ...assessment(text), code: "missing-information" }]);
    expect(parsed.items[0]?.skillLabels).toEqual(["配置网关"]);
  });

it.each([
  ["jd", "requirement", "必备：设计 API 返回结构。", ["设计 API 返回结构"], ["API 返回结构"]],
  ["jd", "requirement", "必备：编写 reusable navigation components。", ["编写 reusable navigation components"], ["reusable navigation components"]],
  ["jd", "requirement", "Required: write validated JSON schemas.", ["write validated JSON schemas"], ["validated JSON schemas"]],
  ["jd", "requirement", "Must build accessible SVG diagrams.", ["build accessible SVG diagrams"], ["accessible SVG diagrams"]],
  ["jd", "requirement", "Preferred: build reports in a reporting tool.", ["build reports in a reporting tool"], ["build reports", "reporting tool"]],
  ["jd", "requirement", "Must document data ownership and lineage.", ["document data ownership and lineage"], ["data ownership and lineage"]],
  ["jd", "requirement", "需要 Blender texture mapping 协作。", ["Blender", "texture mapping 协作"], ["Blender", "texture mapping"]],
  ["jd", "requirement", "优先：service logs 阅读经验。", ["service logs 阅读"], ["service logs"]],
  ["resume", "experience", "用 Sketch 整理 SVG icons。", ["Sketch", "整理 SVG icons"], ["Sketch", "SVG icons"]],
  ["resume", "skill-claim", "I explained selection bias in a seminar.", ["explained selection bias"], ["selection bias"]],
  ["resume", "skill-claim", "熟悉 HTML，可独立完成页面。", ["HTML", "独立完成页面"], ["HTML", "完成页面"]],
  ["resume", "constraint", "目标是理解 API 的鉴权流程。", ["理解 API 的鉴权流程"], ["API 的鉴权流程"]],
  ["resume", "constraint", "希望了解 DNS 的解析故障。", ["了解 DNS 的解析故障"], ["DNS", "解析故障"]],
  ["resume", "constraint", "想了解 API 的限流问题。", ["了解 API 的限流问题"], ["API", "限流问题"]],
  ["resume", "constraint", "先学习 API，再理解 API 的限流问题。", ["理解 API 的限流问题"], ["理解 API 的限流问题"]],
  ["jd", "requirement", "Must build secure HTML forms and tables.", ["build secure HTML forms and tables"], ["build secure HTML forms and tables"]],
  ["supplement", "experience", "在 CSS 练习中遗漏了响应布局。", ["CSS 练习", "响应布局"], ["CSS", "响应布局"]],
  ["supplement", "skill-claim", "I can explain the difference between a stack and a queue.", ["difference between a stack and a queue"], ["stack", "queue"]],
] as const)("keeps the facts while exposing only complete verbatim topics in %s %s: %s", (kind, role, text, labels, expected) => {
  const input = source(text, kind);
  const items = [item(text, role, [...labels])];
  const { parsed, draft } = review(input, items);
  expect(parsed.items[0]).toMatchObject({ text, kind: role, skillLabels: expected, selfLevelHint: null });
  expect(draft.items[0]).toMatchObject({ text, skillLabels: expected, sourceRef: { start: 0, end: text.length } });
  for (const term of expected) expect(labels.some(label => label.includes(term))).toBe(true);
  expect(draft.selfAssessmentHints).toEqual([]);
  expect(decode(input, items, [], prior).candidate).toMatchObject({ items: [{ skillLabels: labels }] });
});

it.each([
  ["I explained how to fix a service.", "explained how to fix a service"],
  ["I explained model drift and bias.", "explained model drift and bias"],
  ["I explained model drift during a model drift workshop.", "explained model drift"],
  ["I can explain the difference between a process and a process.", "difference between a process and a process"],
  ["I can explain the difference between a file and a directory and a link.", "difference between a file and a directory and a link"],
] as const)("preserves ambiguous topic boundaries in %s", (text, label) => {
  expect(review(source(text), [item(text, "skill-claim", [label])]).parsed.items[0]?.skillLabels).toEqual([label]);
});

it("preserves eight terms on overflow and cannot supply an unmentioned skill from another clause", () => {
  const terms = ["difference between a class and a method", "HTML", "CSS", "JSON", "Java", "Ruby", "Rust", "Scala"];
  const text = "I can explain the " + terms.join(", ") + ".";
  expect(review(source(text), [item(text, "skill-claim", terms)]).parsed.items[0]?.skillLabels).toEqual(terms);
  const mixed = "I demonstrated a Vue component, then my coworker ran the tests.";
  expect(review(source(mixed), [item(mixed, "experience", ["Vue"])]).parsed.items[0]?.skillLabels).toEqual(["Vue"]);
});

it("retains both sides of a comparison in the conceptual self-review", () => {
  const text = "I can explain the difference between a mutex and a semaphore.";
  const { draft } = review(source(text, "supplement"), [item(text, "skill-claim", ["difference between a mutex and a semaphore"], "conceptual")], [assessment(text)]);
  expect(draft.selfAssessmentHints.map(hint => [hint.skillLabel, hint.level])).toEqual([["mutex", "conceptual"], ["semaphore", "conceptual"]]);
});

// Use the real, local draft, confirmation and material-context APIs. An
// explicit correction is separate from the uncorrected model recall score.
it.each([
  ["I helped by checking rollout steps and taking meeting notes.", "checking rollout steps", "taking meeting notes", "non-learning"],
  ["导师提供了 SQL，我只修改了时间范围。", "修改了时间范围", "SQL", "mapped"],
])("persists a missing source term only after an owner edit: %s", async (text, nominated, addition, status) => {
  const fixture = createMaterialMentionReviewFixture();
  try {
    const { client } = fixture;
    const doc = await client.request("createDocument", { kind: "resume", displayName: "Project", text, mutationId: "doc" });
    const input = source(text);
    input.segments[0]!.id = "segment-1";
    const row = item(text, "experience", [nominated]);
    row.source.segmentId = input.segments[0]!.id;
    const decoded = documentExtractionSchema.parse(decode(input, [row]).candidate);
    expect(decoded.items[0]).toMatchObject({ skillLabels: [nominated], selfLevelHint: null });
    const accepted = await fixture.deliver(doc, decoded.items, KIMI_VERBATIM_TERMS_POLICY_ID, decoded.reviewPoints);
    expect(accepted.disposition).toBe("initialized");
    const ref = { documentId: doc.documentId, textVersionId: doc.textVersionId };
    const draft = (await client.request("readDocumentReviewDraft", ref)).draft!;
    const original = draft.items[0]!;
    expect(original.skillLabels).toEqual([nominated]);
    const updated = await client.request("saveDocumentReviewDraft", { ...ref, expectedRevision: draft.revision,
      extractionId: draft.extractionId, mutationId: "add", selfAssessmentHints: [],
      skillTermAddition: { itemId: original.id, sourceTerm: addition },
      items: [{ ...original, origin: "user", skillLabels: [nominated, addition] }] });
    fixture.restart();
    const restored = (await client.request("readDocumentReviewDraft", ref)).draft!;
    expect(restored).toEqual(updated.draft);
    expect(restored.selfAssessmentHints).toEqual([]);
    const confirmed = await client.request("createDocumentConfirmation", { ...ref, documentVersionId: doc.documentVersionId,
      items: restored.items, reviewRevision: restored.revision, expectedRevision: doc.revision, mutationId: "confirm" });
    const params = materialContextRequest();
    const selectionRef = await client.request("createMaterialSelection", { scope: params.scope, entries: [{ slot: "resume",
      documentId: doc.documentId, documentVersionId: doc.documentVersionId, confirmationId: confirmed.confirmationId }], mutationId: "select" });
    const { preview } = await client.request("createMaterialContext", { ...params, selectionRef });
    expect(preview.confirmedItems).toMatchObject([{ text, skillLabels: [nominated, addition], origin: "user" }]);
    const mappings = mapMaterialItemTerms(preview.confirmedItems, flagshipBlueprint, flagshipUnitRegistry);
    expect(mappings.find(m => m.term === addition)).toMatchObject({ status, skillIds: status === "mapped" ? ["sql"] : [] });
  } finally { fixture.dispose(); }
});

it.each([
  ["I used Python to test builds and deploy patches, following review notes.", ["Python", "test builds and deploy patches"]],
  ["I used Python and Rust to validate rows, following review notes.", ["Python and Rust", "validate rows"]],
])("does not spread review guidance across distinct tasks or tools: %s", (text, terms) => {
  expect(review(source(text), [item(text, "experience", terms)]).draft.selfAssessmentHints).toEqual([]);
});
it("does not remove repeated, explicitly stated learning goals from an unresolved authorship fact", () => {
  const text = "希望学习配置网关；我是否配置网关待确认。";
  const rows = [item(text, "constraint", ["配置网关"])];
  const point = { ...assessment(text), code: "missing-information" };
  expect(review(source(text), rows, [point]).parsed.items[0]?.skillLabels).toEqual(["配置网关"]);
});
