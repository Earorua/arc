// @vitest-environment node
import { expect, it } from "vitest";
import { documentExtractionSchema, type DocumentCandidate } from "../../app/contracts/documents";
import { validateDocumentExtraction } from "../../app/server/documents/extraction-validator";
import { KIMI_VERBATIM_TERMS_POLICY_ID } from "../../app/server/documents/policy";
import { readSourceSpanExtraction, sourceSpanPolicy } from "../../worker/document-executor/source-span-extraction";
import { createMaterialMentionReviewFixture } from "../helpers/material-mention-review-fixture";
import { materialContextRequest } from "../helpers/material-planning";

type Nomination = {
  kind: DocumentCandidate["kind"];
  skillTerms: readonly string[];
  selfLevelHint?: DocumentCandidate["selfLevelHint"];
};
const policy = sourceSpanPolicy(KIMI_VERBATIM_TERMS_POLICY_ID)!;
function read(text: string, nominations: Nomination[], ask = false, version: typeof policy | "source-spans-v3" = policy,
  kind: "resume" | "jd" | "supplement" = "resume") {
  const source = { segmentId: "segment-1", quote: text };
  const input = { text, kind, segments: [{ id: source.segmentId, start: 0, end: text.length }] };
  const content = JSON.stringify({ format: "source-spans-v3",
    items: nominations.map(item => ({ requirementLevel: item.kind === "requirement" ? "must" : null, selfLevelHint: null, ...item, source })),
    reviewPoints: ask ? [{ code: "confirm-self-assessment", source }] : [] });
  return readSourceSpanExtraction({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] }, input, undefined, version);
}

function review(text: string, nominations: Nomination[], ask = false) {
  const output = read(text, nominations, ask);
  expect(output.extractionRead).toBe("parsed");
  const extraction = documentExtractionSchema.parse(output.candidate);
  expect(extraction.items).toHaveLength(1);
  expect(extraction.items[0]).toMatchObject({ id: "candidate-1", text, source: { segmentId: "segment-1", quote: text } });
  const projected = validateDocumentExtraction(extraction, "owner", { text, ownerId: "owner", lifecycle: "active",
    documentId: "doc", documentVersionId: "v", textVersionId: "t", segments: [{ id: "segment-1", start: 0, end: text.length }] },
  KIMI_VERBATIM_TERMS_POLICY_ID);
  expect(projected.items[0]!.skillLabels).toEqual(extraction.items[0]!.skillLabels);
  expect(projected.items[0]!.sourceRef).toMatchObject({ start: 0, end: text.length });
  return { fact: extraction.items[0]!, hints: projected.selfAssessmentHints, points: projected.reviewPoints };
}

it.each([
  ["我整理了记录，并把校验规则写入文档。", ["把校验规则写入文档"], ["校验规则写入文档"]],
  ["维护 Vue 组件，修复焦点样式。", ["维护 Vue 组件", "修复焦点样式"], ["Vue 组件", "修复焦点样式"]],
  ["我维护 Svelte 表单。", ["维护 Svelte 表单", "Svelte 表单"], ["Svelte 表单"]],
  ["我设置了 Postgres 索引。", ["设置了 Postgres 索引"], ["Postgres 索引"]],
  ["把控质量，设置超时。", ["把控质量", "设置超时"], ["把控质量", "设置超时"]],
  ["我维护 Redis 服务。", ["设置 Redis 服务"], []],
  ["我写了接口，并把规则写入测试。", ["把规则写入测试", "把规则写入"], ["规则写入测试", "把规则写入"]],
] as const)("narrows grounded task nominations without rewriting the source: %s", (text, skillTerms, expected) => {
  expect(review(text, [{ kind: "experience", skillTerms }]).fact.skillLabels).toEqual(expected);
});

it("only removes a participation setting when a specific guided task follows it", () => {
  const text = "参与项目组的运维演练，在老师指导下设置 Nginx 日志。";
  const { fact, hints } = review(text, [{ kind: "experience", skillTerms: ["运维演练", "设置 Nginx 日志"], selfLevelHint: "guided" }]);
  expect(fact.skillLabels).toEqual(["Nginx 日志"]);
  expect(hints).toMatchObject([{ skillLabel: "Nginx 日志", level: "guided" }]);
  expect(review("我参与运维演练。", [{ kind: "experience", skillTerms: ["运维演练"] }]).fact.skillLabels).toEqual(["运维演练"]);
});

it("keeps concrete tasks separate and leaves JD, older policies and unrestricted practice alone", () => {
  const text = "维护 Vue 组件。";
  const skillTerms = ["维护 Vue 组件"];
  expect(review(text, [{ kind: "requirement", skillTerms }]).fact.skillLabels).toEqual(skillTerms);
  expect(read(text, [{ kind: "experience", skillTerms }], false, "source-spans-v3").candidate)
    .toMatchObject({ items: [{ skillLabels: skillTerms }] });
  const work = ["修复 Vue 组件", "配置缓存"];
  expect(review("修复 Vue 组件并配置缓存。", [{ kind: "experience", skillTerms: work }]).fact.skillLabels).toEqual(work);
});

it.each([
  ["读过 CSS 规范，尚未独立开展样式审查。", "CSS 规范", "样式审查"],
  ["我了解容器网络，但没有负责网关部署。", "容器网络", "网关部署"],
  ["I have only read about routing, but I have never configured a firewall.", "routing", "firewall"],
] as const)("keeps an explicit knowledge check separate from a denied responsibility: %s", (text, positive, denied) => {
  for (const selfLevelHint of [null, "conceptual"] as const) {
    const { fact, hints, points } = review(text, [{ kind: "skill-claim", skillTerms: [positive, denied], selfLevelHint }], true);
    expect(fact.skillLabels).toEqual([positive]);
    expect(hints).toMatchObject([{ skillLabel: positive, level: "conceptual" }]);
    expect(points.map(point => point.code)).toEqual(["confirm-self-assessment"]);
  }
});

it("never introduces a hint from an unrequested assessment, an ungrounded term or a claim without a stated level", () => {
  const text = "我了解日志采集，未负责故障排查。";
  const claim = { kind: "skill-claim", skillTerms: ["日志采集", "故障排查"] } as const;
  expect(review(text, [claim]).hints).toEqual([]);
  expect(review(text, [{ ...claim, skillTerms: [...claim.skillTerms, "Kotlin"] }], true).hints).toEqual([]);
  expect(review("我整理了日志采集，未负责故障排查。", [claim], true).hints).toEqual([]);
  expect(review(text, [{ ...claim, selfLevelHint: "uncertain" }], true).hints).toEqual([]);
  expect(review(text, [{ ...claim, skillTerms: ["故障排查"], selfLevelHint: "conceptual" }], true).hints).toEqual([]);
});

it.each([
  ["了解网络原理，未负责服务器部署，计划学习负载均衡。", ["网络原理", "服务器部署", "负载均衡"]],
  ["了解网络原理，未负责网络原理的讲解。", ["网络原理"]],
  ["我了解监控工具，尚未独立开展告警配置并希望学习告警规则。", ["监控工具", "告警配置", "告警规则"]],
  ["I am familiar with CSS, but I have never configured a proxy and want to learn TLS.", ["CSS", "proxy", "TLS"]],
] as const)("keeps ambiguous or additional learning topics with no collective level: %s", (text, skillTerms) => {
  const { fact, hints } = review(text, [{ kind: "skill-claim", skillTerms, selfLevelHint: "conceptual" }], true);
  expect(fact.skillLabels).toEqual(skillTerms);
  expect(hints).toEqual([]);
});

it("keeps a standalone negative topic and an explicit practice wish discoverable", () => {
  const skillTerms = ["Rust"];
  const negative = review("I have never used Rust.", [{ kind: "skill-claim", skillTerms, selfLevelHint: "conceptual" }]);
  expect(negative.fact.skillLabels).toEqual(skillTerms);
  expect(negative.hints).toEqual([]);
  const goal = review("我还没有使用 Rust，希望学习 Rust。", [{ kind: "constraint", skillTerms }]);
  expect(goal.fact.skillLabels).toEqual(skillTerms);
  expect(goal.hints).toEqual([]);
});

it.each(["jd", "supplement"] as const)("does not introduce a personal assessment from an apparent résumé phrase in %s", kind => {
  const claim = { kind: "skill-claim", skillTerms: ["SQL", "Python"] } as const;
  const result = read("了解 SQL，未负责 Python 部署。", [claim], true, policy, kind);
  expect(result.candidate).toMatchObject({ items: [{ selfLevelHint: null }] });
});

const knowledge = { kind: "skill-claim", skillTerms: ["索引原理"], selfLevelHint: "conceptual" } as const;
const limit = { kind: "constraint", skillTerms: ["数据库迁移"] } as const;
const mixed = "我了解索引原理，未负责数据库迁移。";

it.each([false, true])("resolves a repeated citation only for the same claim and its excluded duty, reversed=%s", reversed => {
  const pair = reversed ? [limit, knowledge] : [knowledge, limit];
  const { fact, hints, points } = review(mixed, pair, true);
  expect(fact).toMatchObject({ kind: "skill-claim", skillLabels: knowledge.skillTerms, selfLevelHint: "conceptual" });
  expect(hints).toMatchObject([{ skillLabel: "索引原理", level: "conceptual" }]);
  expect(points.map(point => point.code)).toEqual(["confirm-self-assessment"]);
  expect(read(mixed, pair, true, "source-spans-v3").extractionRead).toBe("invalid-shape");
});

it.each([
  [mixed, [knowledge, knowledge]],
  [mixed, [knowledge, limit, limit]],
  [mixed, [knowledge, { ...limit, kind: "requirement" }]],
  [mixed, [knowledge, { ...limit, selfLevelHint: "conceptual" }]],
  [mixed, [{ ...knowledge, selfLevelHint: "uncertain" }, limit]],
  [mixed, [knowledge, { ...limit, skillTerms: [] }]],
  [mixed, [knowledge, { ...limit, skillTerms: ["索引原理"] }]],
  [mixed, [knowledge, { ...limit, skillTerms: ["数据库迁移", "无关内容"] }]],
  ["我了解索引原理，负责数据库迁移。", [knowledge, limit]],
  ["我了解索引原理，未负责数据库迁移，但想学习迁移。", [knowledge, limit]],
  ["我了解索引原理，未负责数据库迁移也想学接口测试。", [knowledge, limit]],
  ["我了解索引原理，未负责数据库迁移及后续监控。", [knowledge, limit]],
  ["同事了解索引原理，未负责数据库迁移。", [knowledge, limit]],
  ["有人说“我了解索引原理，未负责数据库迁移”。", [knowledge, limit]],
] as const)("rejects a duplicate that could lose information or change attribution: %s", (text, nominations) => {
  expect(read(text, [...nominations], true)).toEqual({ extractionRead: "invalid-shape", candidate: null });
});

it("keeps guidance specific to the only named task beside a different exclusion", () => {
  const text = "I tested SQL under supervision, but I never managed a server.";
  const { hints } = review(text, [{ kind: "experience", skillTerms: ["SQL"], selfLevelHint: "guided" }], true);
  expect(hints).toMatchObject([{ skillLabel: "SQL", level: "guided" }]);
});

it.each([
  ["阅读过 SQL 教程，未独立编写 Python 脚本。", "skill-claim"],
  ["了解 SQL 查询，尚未独立开展 Python 开发。", "experience"],
  ["了解 SQL，未负责 Python 部署并已完成配置。", "skill-claim"],
  ["阅读过 SQL 文档并完成 Python 项目，未负责网络运维。", "skill-claim"],
] as const)("does not spread a level to another task in ambiguous evidence: %s", (text, kind) => {
  const { hints } = review(text, [{ kind, skillTerms: ["SQL", "Python"], selfLevelHint: "conceptual" }], true);
  expect(hints.some(hint => hint.skillLabel === "Python")).toBe(false);
});

it("carries a mixed statement through review and confirmation without applying a hint or prioritizing excluded work", async () => {
  const f = createMaterialMentionReviewFixture();
  const text = "我了解 SQL，未负责 Python 部署。";
  try {
    const doc = await f.client.request("createDocument", { kind: "resume", displayName: "Experience", text, mutationId: "mixed-create" });
    const extraction = documentExtractionSchema.parse(read(text, [{ kind: "skill-claim", skillTerms: ["SQL", "Python"] }], true).candidate);
    expect((await f.deliver(doc, extraction.items, KIMI_VERBATIM_TERMS_POLICY_ID, extraction.reviewPoints)).disposition).toBe("initialized");
    const ref = { documentId: doc.documentId, textVersionId: doc.textVersionId };
    const initial = (await f.client.request("readDocumentReviewDraft", ref)).draft!;
    expect(initial.selfAssessmentHints).toMatchObject([{ skillLabel: "SQL", level: "conceptual" }]);
    const { draft } = await f.client.request("saveDocumentReviewDraft", { ...ref, extractionId: initial.extractionId,
      items: initial.items, selfAssessmentHints: initial.selfAssessmentHints, expectedRevision: initial.revision, mutationId: "mixed-save" });
    f.restart();
    expect((await f.client.request("readDocumentReviewDraft", ref)).draft).toEqual(draft);
    expect(draft.selfAssessmentHints).toEqual(initial.selfAssessmentHints);
    const confirmation = await f.client.request("createDocumentConfirmation", { ...ref, documentVersionId: doc.documentVersionId,
      items: draft.items, reviewRevision: draft.revision, expectedRevision: doc.revision, mutationId: "mixed-confirm" });
    const inputs = materialContextRequest();
    const selectionRef = await f.client.request("createMaterialSelection", { scope: inputs.scope, entries: [{ slot: "resume",
      documentId: doc.documentId, documentVersionId: doc.documentVersionId, confirmationId: confirmation.confirmationId }], mutationId: "mixed-select" });
    const context = await f.client.request("createMaterialContext", { ...inputs, selectionRef });
    expect(context.preview.confirmedItems).toMatchObject([{ text, skillLabels: ["SQL"], sourceRef: initial.items[0]!.sourceRef }]);
    expect(context.preview.mappingDetails?.flatMap(row => row.skillIds)).toEqual(["sql"]);
    expect(context.preview.priorities.some(row => row.skillId === "python")).toBe(false);
    const saved = f.db.database.prepare("SELECT snapshot_json FROM material_context_versions WHERE id=?").get(context.contextVersionId)!;
    expect(JSON.parse(String(saved.snapshot_json)).audit).toEqual(inputs.audit);
  } finally { f.dispose(); }
});
