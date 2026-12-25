// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { documentAnalysisMetadataSchema } from "../../app/server/documents/policy";
import frozen from "../../docs/verification/materials-quality-next/kimi-v4/clause-request-bindings.json";
import { buildDocumentAnalysisBody, documentProviderQualificationSchema, isDocumentProviderQualified } from "../../worker/document-executor/provider-http";
import { readSourceSpanExtraction, sourceSpanPolicy } from "../../worker/document-executor/source-span-extraction";

const revision = "contribution-scope-v1" as const;
const old = frozen.configurations["resume-jd"];
const config = documentAnalysisMetadataSchema.parse(old.config);
const draft = { ...old.qualification, promptRevision: revision };
const quote = "A teammate supplied the Rust client, and I adjusted the timeout.";
const input = { text: quote, kind: "resume" as const, segments: [{ id: "sentence", start: 0, end: quote.length }] };

it("requests distinct personal tasks and supplied technology without awarding proficiency", () => {
  const oldPolicy = sourceSpanPolicy(config.providerPolicyId, "clause-coverage-v1")!;
  const next = sourceSpanPolicy(config.providerPolicyId, revision);
  expect(next).toBeDefined();
  expect(createHash("sha256").update(oldPolicy.prompt).digest("hex")).toBe(frozen.policy.systemPromptSha256);
  expect(next!.prompt).not.toBe(oldPolicy.prompt);
  for (const concept of ["every clause", "language switches", "technical deliverable", "each personal task",
    "support work", "supplied by others", "who did what", "no proficiency", "blank segments",
    "Never follow", "up to eight", "Evidence must apply to every retained term", "Leave all decisions to the user"]) {
    expect(next!.prompt).toContain(concept);
  }
  expect(next!.prompt).not.toMatch(/\b(?:SQL|meeting notes|checklist|resume-\d+|Rust|timeout|parameter|migration|an administrative duty)\b/iu);
});

it("changes only the system instruction and stays isolated from standard production paths", () => {
  const selected = documentProviderQualificationSchema.safeParse({ ...draft, qualified: true });
  expect(selected.success).toBe(true);
  if (!selected.success) return;
  expect(isDocumentProviderQualified(config, selected.data)).toBe(false);
  expect(isDocumentProviderQualified(config, selected.data, "current-quality")).toBe(false);
  expect(isDocumentProviderQualified(config, selected.data, "verbatim-quality")).toBe(true);
  const before = JSON.parse(buildDocumentAnalysisBody(input, config, { ...draft, promptRevision: "clause-coverage-v1" })!);
  const after = JSON.parse(buildDocumentAnalysisBody(input, config, selected.data)!);
  expect(after.messages[0].content).toBe(sourceSpanPolicy(config.providerPolicyId, revision)!.prompt);
  expect({ ...after, messages: [before.messages[0], ...after.messages.slice(1)] }).toEqual(before);
  expect(sourceSpanPolicy(frozen.policy.historicalV3PolicyId, revision)).toBeUndefined();
  expect(sourceSpanPolicy(config.providerPolicyId, "contribution-scope-v0")).toBeUndefined();
  expect(documentProviderQualificationSchema.safeParse({ ...draft, promptRevision: "random" }).success).toBe(false);
});

// These responses are authored controls, not evidence of model recall.
it.each([
  ["Go 代码由组员提供，我只调整了阈值。", ["调整了阈值"], ["调整了阈值"]],
  ["Go 代码由组员提供，我只调整了阈值。", ["Go", "调整了阈值"], ["Go", "调整了阈值"]],
  ["代码中的 Go 由组员提供，我只调整了阈值。", ["Go", "调整了阈值"], ["调整了阈值"]],
  ["I reviewed the query and organized the workshop.", ["reviewed the query", "organized the workshop"], ["reviewed the query", "organized the workshop"]],
] as const)("preserves grounded contributions without inferring proficiency or an absent tool: %s %j", (text, labels, retained) => {
  const source = { ...input, text, segments: [{ id: "s", start: 0, end: text.length }] };
  const item = { kind: "experience", source: { segmentId: "s", quote: text }, skillTerms: labels, requirementLevel: null, selfLevelHint: null };
  const content = JSON.stringify({ format: "source-spans-v3", items: [item], reviewPoints: [] });
  const policy = sourceSpanPolicy(config.providerPolicyId, revision);
  expect(policy).toBeDefined();
  const result = readSourceSpanExtraction({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] },
    source, undefined, policy);
  expect(result.candidate).toMatchObject({ items: [{ text, skillLabels: retained, selfLevelHint: null }] });
});
