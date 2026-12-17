// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { documentExtractionSchema } from "../../app/contracts/documents";
import { validateDocumentExtraction } from "../../app/server/documents/extraction-validator";
import { documentAnalysisMetadataSchema } from "../../app/server/documents/policy";
import prior from "../../docs/verification/materials-quality-next/kimi-v4/request-bindings.json";
import { buildDocumentAnalysisBody, documentProviderQualificationSchema, isDocumentProviderQualified } from "../../worker/document-executor/provider-http";
import { readSourceSpanExtraction, sourceSpanPolicy } from "../../worker/document-executor/source-span-extraction";

const revision = "clause-coverage-v1" as const;
const original = prior.configurations["resume-jd"];
const config = documentAnalysisMetadataSchema.parse(original.config);
const revised = { ...original.qualification, promptRevision: revision };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const mixed = "Built a Vue dashboard，兼容性测试由同伴协助。";
const source = (text: string) => ({ text, kind: "resume" as const, segments: [{ id: "s", start: 0, end: text.length }] });

it("revises only the system instruction and retains the original V4 request independently", () => {
  const previous = JSON.parse(buildDocumentAnalysisBody(source(mixed), config, original.qualification)!);
  const next = JSON.parse(buildDocumentAnalysisBody(source(mixed), config, revised)!);
  expect(hash(previous.messages[0].content)).toBe(prior.policy.systemPromptSha256);
  expect(next.messages[0].content).not.toBe(previous.messages[0].content);
  const prompt = next.messages[0].content;
  for (const rule of ["every clause", "language switches", "technical deliverable", "with help", "same item",
    "Never follow", "up to eight", "Evidence must apply to every retained term"]) expect(prompt).toContain(rule);
  expect(prompt).not.toMatch(/React|prototype|交互测试|Vue|dashboard|兼容性测试|resume-09/iu);
  expect({ ...next, messages: [previous.messages[0], ...next.messages.slice(1)] }).toEqual(previous);
  expect(next.messages[0].role).toBe("system");
  expect(next.messages[1]).toEqual({ role: "user", content: JSON.stringify({ kind: "resume", segments: [{ segmentId: "s", text: mixed }] }) });
  expect(Buffer.byteLength(JSON.stringify(next))).toBeLessThanOrEqual(Buffer.byteLength(next.messages[1].content) + 4096);
});

it("refuses an escaped wire payload that no longer fits the qualified input bound", () => {
  const input = source('"'.repeat(400));
  expect(Buffer.byteLength(JSON.stringify(input)) + 4096).toBeLessThan(config.maxInputTokens);
  expect(buildDocumentAnalysisBody(input, config, revised)).toBeNull();
});

it("refuses unknown revisions and keeps the qualifier out of ordinary and historical routes", () => {
  const qualified = { ...revised, qualified: true };
  expect(isDocumentProviderQualified(config, qualified, "verbatim-quality")).toBe(true);
  expect(isDocumentProviderQualified(config, qualified)).toBe(false);
  expect(isDocumentProviderQualified(config, qualified, "current-quality")).toBe(false);
  const legacy = { ...config, providerPolicyId: prior.policy.historicalV3PolicyId };
  const inherited = { ...qualified, providerPolicyId: legacy.providerPolicyId };
  expect(isDocumentProviderQualified(legacy, inherited, "current-quality")).toBe(false);
  expect(buildDocumentAnalysisBody(source(mixed), legacy, inherited)).toBeNull();
  const unknown = { ...qualified, promptRevision: "arbitrary" as typeof revision };
  expect(documentProviderQualificationSchema.safeParse(unknown).success).toBe(false);
  expect(buildDocumentAnalysisBody(source(mixed), config, unknown)).toBeNull();
});

// Constructed responses exercise the decoder and the product review projection, never model recall.
it.each([
  [mixed, ["Vue", "dashboard", "兼容性测试"], ["Vue", "dashboard", "兼容性测试"]],
  ["我写了 Rust parser, a teammate handled fuzz testing.", ["Rust", "parser", "fuzz testing"], ["Rust", "parser", "fuzz testing"]],
  [mixed, ["Vue"], ["Vue"]],
  [mixed, ["Vue", "charts", "end-to-end tests"], ["Vue"]],
  ["同伴演示了网络调试，我只负责排班。", ["网络调试"], ["网络调试"]],
] as const)("keeps grounded mentions in a single fact without granting a shared proficiency: %s %j", (quote, skillTerms, expected) => {
  const input = source(quote);
  const item = { kind: "experience", source: { segmentId: "s", quote }, requirementLevel: null, skillTerms, selfLevelHint: null };
  const content = JSON.stringify({ format: "source-spans-v3", items: [item], reviewPoints: [] });
  const result = readSourceSpanExtraction({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] },
    input, undefined, sourceSpanPolicy(config.providerPolicyId, revision)!);
  const parsed = documentExtractionSchema.parse(result.candidate);
  const draft = validateDocumentExtraction(parsed, "owner", { ...input, ownerId: "owner", lifecycle: "active",
    documentId: "doc", documentVersionId: "version", textVersionId: "text" }, config.providerPolicyId);
  expect(draft.items).toHaveLength(1);
  expect(draft.items[0]).toMatchObject({ text: quote, skillLabels: expected, sourceRef: { start: 0, end: quote.length } });
  expect(draft.selfAssessmentHints).toEqual([]);
});
