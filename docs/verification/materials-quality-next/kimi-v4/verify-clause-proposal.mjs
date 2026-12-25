// Local verification of an unsigned draft only. No grant, credential, ledger or startup slot.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { inspectDiagnosticPilotSourceManifest } from "../../../../scripts/materials-diagnostic-pilot-host.ts";
import { readCurrentApproval } from "../../../../scripts/materials-current-quality-operator.ts";
import { loadVerbatimQualityRuntime, verbatimRuntimeFiles } from "../../../../scripts/materials-current-quality-runtime.ts";
import { clauseRequests, contributionRequests, readVerbatimRequests, revisionForRequestDigest } from "../../../../scripts/materials-verbatim-bindings.ts";
import { freezeClauseRequests, freezeContributionRequests } from "./freeze-clause-requests.mjs";

globalThis.fetch = async () => { throw new Error("Network disabled while verifying the unsigned draft"); };
const root = new URL("../../../../", import.meta.url);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === "--contribution"));
const contribution = args.length === 1;
const proposal = contribution ? "./proposal-20261225-contributions.json" : "./proposal-20261217-clauses.json";
const raw = await readFile(new URL(proposal, import.meta.url), "utf8");
const packetHash = contribution ? "c81a7635dfdf9071f1cc178314484d3ffdc0cb2ab49640b41342ca26995574ce"
  : "f701b35a5c6d5ee842ff333db9d045ff8404358bf2070855a8da48fd8dc4a107";
assert.equal(hash(raw), packetHash);
const plan = JSON.parse(raw);
assert.equal(plan.status, "NOT_AUTHORIZED");
assert.ok(!plan.inferenceAllowed && !plan.ownerApproval && !plan.credentialSha256 && !plan.approvedAt && !plan.packetId);
assert.throws(() => readCurrentApproval(raw, packetHash, new Date()), error => error.name === "ZodError");
assert.deepEqual(plan.requestDraft, contribution ? contributionRequests : clauseRequests);
assert.equal(plan.requestDraftSha256, plan.requestDraft.sha256);
assert.equal(plan.promptRevision, revisionForRequestDigest(plan.requestDraftSha256));
assert.deepEqual(plan.attachments.map(file => file.path), [
  ...verbatimRuntimeFiles, "docs/verification/materials-quality-next/kimi-v4/provider-admission-review.json",
]);
const pins = [plan.sourceManifest, plan.requestDraft, ...plan.attachments, ...plan.transitiveReferences,
  plan.historicalPriceEvidence, plan.offline.partialDiagnostic, plan.offline.nativeAndUi];
const [bytes, source, requests] = await Promise.all([
  Promise.all(pins.map(async file => {
    const data = await readFile(new URL(file.path, root));
    assert.equal(hash(data), file.sha256, file.path);
    return data;
  })),
  inspectDiagnosticPilotSourceManifest(fileURLToPath(root), plan.candidateCommit),
  contribution ? freezeContributionRequests() : freezeClauseRequests(),
]);
assert.deepEqual(source, JSON.parse(bytes[0]));
assert.equal(source.candidateTree, plan.candidateTree);
assert.equal(source.files.length, plan.offline.sourceFiles);
assert.deepEqual(requests, readVerbatimRequests(plan.promptRevision));
assert.equal(requests.policy.systemPromptSha256, plan.systemPromptSha256);
assert.equal(requests.records[0].documentId, plan.firstReceiptDocumentId);
assert.equal(plan.offline.newPromptActualResponses, 0);
assert.equal(plan.priorReceiptsCountedForNewRun, 0);
for (const [i, key] of ["qualification", "supplement"].entries()) {
  const corpus = requests.sources.corpora[i], settings = requests.configurations[corpus.group], scope = plan[key];
  assert.ok(!scope.issuance && !scope.authorizationId && !scope.runId && !settings.qualification.qualified);
  assert.equal(scope.corpusSha256, corpus.sha256);
  assert.equal(scope.configurationSha256, settings.operatorConfigurationSha256IfQualified);
  assert.equal(scope.maxRequests, corpus.count);
  assert.equal(scope.budgetMicroUsd, settings.fullGroupBudgetCeilingMicroUsd);
  assert.equal(settings.qualification.promptRevision, plan.promptRevision);
  assert.deepEqual(settings.qualification.receiptRoute, plan.receiptRoute);
  assert.equal(settings.config.maxJobMicroUsd, plan.perRequestCapMicroUsd);
}
assert.equal(plan.totalBudgetMicroUsd, plan.qualification.budgetMicroUsd + plan.supplement.budgetMicroUsd);
assert.equal(plan.totalReservationMicroUsd, requests.records.reduce((sum, row) => sum + row.reservationMicroUsd, 0));
const runtime = await loadVerbatimQualityRuntime();
const refs = await runtime.loadV4ReviewedReferences(fileURLToPath(root));
const prior = JSON.parse(bytes.at(-2));
if (contribution) {
  assert.deepEqual(refs.digests.clauseDecoderProduct, prior.product);
  assert.equal(prior.revision, plan.offline.diagnosticPrompt);
  assert.notEqual(prior.revision, plan.promptRevision);
  assert.equal(prior.documents.length, plan.offline.pairedSyntheticReplays);
  assert.deepEqual(prior.replay.course, [plan.offline.courseObservationsMatched, plan.offline.courseObservations]);
  assert.ok(!prior.gateApproved && !plan.priorGrantReusable && !plan.conditionalKeyLimit.changeAuthorized);
  assert.equal(plan.approvedKeyLimitMicroUsd, null);
  assert.equal(plan.conditionalKeyLimit.proposedMicroUsd, null);
  assert.equal(plan.includesPreviouslySentFixtures, 30);
  const change = JSON.parse(await readFile(new URL("./contribution-scope-review.json", import.meta.url)));
  assert.deepEqual(refs.digests.candidateProduct, change.product);
  assert.equal(change.commit, requests.sources.applicationCommit);
  assert.equal(plan.requestDraftSha256, change.verification.requestBindingsSha256);
} else assert.deepEqual(refs.digests.taskPhraseProduct, prior.product);
assert.equal(refs.digests.currentNativeReceipt, plan.offline.nativeAndUi.sha256);
console.log(JSON.stringify({ status: "offline-draft-verified", candidate: source.candidateCommit, revision: plan.promptRevision,
  files: source.files.length, attachments: plan.attachments.length, requestsRebuilt: requests.records.length,
  inferenceRequests: 0, signed: false, gateApproved: false }));
