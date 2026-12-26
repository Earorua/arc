import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as api from "./references.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const native = "docs/verification/materials-native-acceptance";
const segmenter = "scripts/materials-qualification-inputs.ts";
const receiptPath = native + "/v4-offline-20261204.json";
const currentPath = native + "/v4-offline-20261213.json";
const [reviewed, current] = await Promise.all([receiptPath, currentPath].map(async file => JSON.parse(await readFile(path.join(root, file)))));
let loaded;
function references() {
  return loaded ??= api.loadV4ReviewedReferences();
}

test("binds the historical gold and actual course to the corrected December native and English UI observations", async () => {
  const refs = await references();
  assert.equal(refs.schemaVersion, "materials-v4-reviewed-references-v1");
  assert.equal(refs.source.documents.length, 30);
  assert.equal(refs.corpora.length, 30);
  assert.equal(refs.corpora.some(doc => Object.hasOwn(doc, "fields")), false);
  assert.ok(refs.course && refs.skillIds.includes("testing"));
  assert.deepEqual(refs.skillIds, refs.snapshot.inventory.blueprintSkillIds);
  assert.deepEqual(refs.integratedCourse, { valid: true, frozenAssetsChecked: 26, frozenInputsChecked: 5, dependencies: 85, teachingUnits: 48 });
  assert.equal(refs.nativeBehaviorReuse.nativeCasesPassed, 14);
  assert.equal(refs.nativeBehaviorReuse.assertionGroups, 66);
  assert.equal(refs.nativeBehaviorReuse.uiCasesPassed, 6);
  assert.equal(refs.nativeBehaviorReuse.acceptedSource, current.ui.acceptedSource);
  assert.equal(refs.nativeBehaviorReuse.sourceClosureDigest, current.native.sourceClosureSha256);
  assert.deepEqual(refs.nativeBehaviorReuse.sourceAgreement, current.sourceAgreement);
  assert.notEqual(current.native.sourceClosureSha256, reviewed.native.sourceClosureSha256);
  assert.equal(current.mappingVersion, "2026.12.1");
  assert.equal(current.distinctNativeContexts, 24);
  assert.equal(refs.nativeBehaviorReuse.newExecution, false);
  assert.deepEqual(refs.digests.replayProduct, reviewed.replay.source);
  const admission = JSON.parse(await readFile(new URL("./provider-admission-review.json", import.meta.url)));
  const retry = JSON.parse(await readFile(new URL("./receipt-retry-review.json", import.meta.url)));
  const nominations = JSON.parse(await readFile(new URL("./nomination-review.json", import.meta.url)));
  assert.equal(retry.baseline, admission.commit);
  assert.deepEqual(retry.previousProduct, admission.product);
  assert.deepEqual(refs.digests.admittedProduct, admission.product);
  assert.deepEqual(refs.digests.receiptRetryProduct, retry.product);
  assert.equal(nominations.baseline, retry.commit);
  assert.deepEqual(nominations.previousProduct, retry.product);
  assert.deepEqual(refs.digests.nominationProduct, nominations.product);
  assert.deepEqual(refs.digests.mappingProduct, current.replay.source);
  assert.notEqual(refs.digests.mappingProduct.sha256, nominations.product.sha256);
  const phrases = JSON.parse(await readFile(new URL("./task-phrase-review.json", import.meta.url)));
  assert.equal(phrases.baseline, current.applicationCommit);
  assert.deepEqual(phrases.previousProduct, current.replay.source);
  assert.deepEqual(refs.digests.taskPhraseProduct, phrases.product);
  const clauses = JSON.parse(await readFile(new URL("./clause-coverage-review.json", import.meta.url)));
  assert.equal(clauses.baseline, phrases.commit);
  assert.deepEqual(clauses.previousProduct, phrases.product);
  assert.deepEqual(refs.digests.clauseProduct, clauses.product);
  const decoder = JSON.parse(await readFile(new URL("./clause-decoding-review.json", import.meta.url)));
  assert.equal(decoder.baseline, clauses.commit);
  assert.deepEqual(decoder.previousProduct, clauses.product);
  assert.deepEqual(refs.digests.clauseDecoderProduct, decoder.product);
  const scope = JSON.parse(await readFile(new URL("./contribution-scope-review.json", import.meta.url)));
  assert.equal(scope.baseline, decoder.commit);
  assert.deepEqual(scope.previousProduct, decoder.product);
  assert.deepEqual(refs.digests.candidateProduct, scope.product);
  assert.equal(scope.product.files, decoder.product.files);
  assert.equal(scope.verification.priorRequestBindingsSha256, decoder.verification.requestBindingsSha256);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/contribution-scope-review.json"))?.sha256, refs.digests.contributionReview);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/contribution-request-bindings.json"))?.sha256, scope.verification.requestBindingsSha256);
  assert.equal(refs.integrityFiles.find(file => file.path === scope.verification.testPath)?.sha256, scope.verification.testSha256);
  assert.deepEqual(scope.changes.map(change => change.beforeSha256), [clauses.changes[0].afterSha256, decoder.changes[1].afterSha256]);
  for (const change of scope.changes) {
    assert.notEqual(change.beforeSha256, change.afterSha256);
    assert.equal(refs.integrityFiles.find(file => file.path === change.path)?.sha256, change.afterSha256);
  }
  assert.equal(decoder.product.files, clauses.product.files + 1);
  assert.equal(decoder.verification.requestBindingsSha256, clauses.verification.clauseRequestsSha256);
  assert.equal(decoder.verification.priorRequestBindingsSha256, clauses.verification.originalRequestsSha256);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/clause-decoding-review.json"))?.sha256, refs.digests.clauseDecoderReview);
  assert.equal(refs.integrityFiles.find(file => file.path === decoder.verification.testPath)?.sha256, decoder.verification.testSha256);
  assert.deepEqual(decoder.changes.map(change => change.beforeSha256),
    [null, clauses.changes[1].afterSha256, phrases.changes[1].afterSha256]);
  for (const change of decoder.changes) {
    assert.notEqual(change.beforeSha256, change.afterSha256);
    const next = scope.changes.find(file => file.path === change.path);
    assert.equal(next?.beforeSha256 ?? refs.integrityFiles.find(file => file.path === change.path)?.sha256, change.afterSha256);
  }
  assert.notEqual(clauses.product.sha256, phrases.product.sha256);
  assert.equal(clauses.product.files, phrases.product.files);
  assert.equal(clauses.verification.originalRequestsSha256, phrases.verification.requestBindingsSha256);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/clause-coverage-review.json"))?.sha256, refs.digests.clauseReview);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/clause-request-bindings.json"))?.sha256, clauses.verification.clauseRequestsSha256);
  for (const artifact of clauses.verification.files) assert.deepEqual(refs.integrityFiles.find(file => file.path === artifact.path), artifact);
  for (const [i, change] of clauses.changes.entries()) {
    const prior = [admission.change, phrases.changes[0]][i];
    assert.equal(change.path, prior.path);
    assert.equal(change.beforeSha256, prior.afterSha256);
    assert.notEqual(change.afterSha256, change.beforeSha256);
    const next = [...decoder.changes, ...scope.changes].find(file => file.path === change.path);
    assert.equal(next?.beforeSha256 ?? refs.integrityFiles.find(file => file.path === change.path)?.sha256, change.afterSha256);
  }
  assert.notEqual(phrases.product.sha256, current.replay.source.sha256);
  assert.equal(phrases.product.files, current.replay.source.files);
  assert.deepEqual(phrases.changes.map(change => change.path), nominations.changes.map(change => change.path));
  assert.equal(phrases.verification.requestBindingsSha256, nominations.verification.requestBindingsSha256);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/task-phrase-review.json"))?.sha256, refs.digests.taskPhraseReview);
  assert.equal(refs.integrityFiles.find(file => file.path === phrases.verification.testPath)?.sha256, phrases.verification.testSha256);
  assert.equal(nominations.product.files, retry.product.files + 1);
  assert.deepEqual(nominations.changes.map(change => change.beforeSha256 === null), [false, true]);
  for (const [index, change] of phrases.changes.entries()) {
    assert.equal(change.beforeSha256, nominations.changes[index].afterSha256);
    assert.notEqual(change.afterSha256, change.beforeSha256);
    const subsequent = [...clauses.changes, ...decoder.changes].find(next => next.path === change.path);
    const observed = subsequent?.beforeSha256 ?? refs.integrityFiles.find(file => file.path === change.path)?.sha256;
    assert.equal(observed, change.afterSha256);
  }
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/nomination-review.json"))?.sha256, refs.digests.nominationReview);
  assert.equal(refs.integrityFiles.find(file => file.path === nominations.verification.testPath)?.sha256, nominations.verification.testSha256);
  assert.equal(refs.integrityFiles.find(file => file.path === retry.change.path)?.sha256, retry.change.afterSha256);
  assert.equal(refs.integrityFiles.find(file => file.path.endsWith("/receipt-retry-review.json"))?.sha256, refs.digests.receiptRetry);
  assert.notEqual(refs.digests.candidateProduct.sha256, refs.digests.replayProduct.sha256);
  assert.equal(clauses.changes[0].beforeSha256, admission.change.afterSha256);
  // Both public templates are pinned independently of the historical product.
  assert.equal(refs.integrityFiles.find(file => file.path === "worker/research-executor-smoke/wrangler.site.jsonc")?.sha256,
    "8792936f218483e128aab9271d822c63d28257077bbae391a528c5bda89dd13d");
  assert.equal(refs.integrityFiles.find(file => file.path === "worker/research-executor-smoke/wrangler.executor.jsonc")?.sha256,
    "73a5771a87ff39f1a076feffd717b92a6ad2a0f4abfb73ca9caa8cdc2b209f28");
  assert.equal(refs.digests.v4OfflineReceipt, "c0f377b62ee0397e879f5f40e8d5196b13a2654bd24bfd1112f6d3a63bdb6501");
  assert.equal(refs.integrityFiles.find(file => file.path === currentPath)?.sha256, refs.digests.currentNativeReceipt);
  assert.equal(refs.digests.nativeArchive, current.archive.sha256);
  assert.equal(refs.digests.nativeManifest, current.native.manifestSha256);
  assert.equal(refs.digests.nativeCheck, current.native.checkSha256);
  assert.equal(refs.digests.nativeSourceCheck, current.sourceAgreement.recheckedResult.sha256);
  assert.equal(refs.digests.englishUiTest, current.ui.testSha256);
  assert.equal(refs.digests.englishUiResult, current.ui.resultSha256);
  assert.equal(Object.keys(refs.digests.assets).length, 26);
  assert.equal(refs.digests.frozenInputs.length, 5);
  assert.equal(refs.integrityFiles.find(file => file.path === segmenter)?.sha256,
    "0027b1ae7873e19f01567b54f0afab4488fbaa00b9a754990cb7f10715072100");
  assert.ok(Object.isFrozen(refs.source.documents[0]) && Object.isFrozen(refs.nativeBehaviorReuse.sourceAgreement));
  assert.ok(api.isV4ReviewedReferences(refs));
  await api.assertV4ReviewedReferences(refs);
});

test("report credentials cannot be obtained by cloning a reviewed object or passing reference data as a root", async () => {
  const refs = await references();
  const clone = structuredClone(refs);
  assert.equal(api.isV4ReviewedReferences(clone), false);
  await assert.rejects(api.assertV4ReviewedReferences(clone), /unverified/u);
  await assert.rejects(api.loadV4ReviewedReferences({ root, ...clone }), /root must be a local path/u);
});

test("rechecks actual files and inventories after loading, independently of later execution tooling", async t => {
  const refs = await references();
  const dir = await mkdtemp(path.join(tmpdir(), "arc-v4-references-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(tmpdir()));
    assert.match(path.basename(dir), /^arc-v4-references-/u);
    await rm(dir, { recursive: true, force: true });
  });
  for (const file of refs.integrityFiles) {
    const target = path.join(dir, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, file.path), target);
  }
  const copy = await api.loadV4ReviewedReferences(dir);
  for (const file of ["worker/research-executor-smoke/wrangler.site.jsonc",
    "worker/research-executor-smoke/wrangler.executor.jsonc",
    "worker/document-executor/source-span-extraction.ts", "worker/document-executor/provider-http.ts",
    "worker/document-executor/clause-topics.ts", "tests/server/document-verbatim-clause-decoding.test.ts",
    "docs/verification/materials-quality-next/kimi-v4/clause-decoding-review.json",
    "docs/verification/materials-quality-next/kimi-v4/contribution-scope-review.json",
    "docs/verification/materials-quality-next/kimi-v4/contribution-request-bindings.json",
    "tests/server/document-verbatim-contribution-scope.test.ts",
    "worker/document-executor/verbatim-nominations.ts", "docs/verification/materials-quality-next/kimi-v4/nomination-review.json",
    "tests/server/document-verbatim-task-phrases.test.ts", "docs/verification/materials-quality-next/kimi-v4/task-phrase-review.json",
    "tests/server/document-verbatim-clause-coverage.test.ts", "tests/server/document-verbatim-qualification.test.ts",
    "docs/verification/materials-quality-next/kimi-v4/clause-coverage-review.json", "scripts/materials-qualification-runner.ts",
    "docs/verification/materials-quality-next/kimi-v4/clause-request-bindings.json",
    "tests/server/document-verbatim-nominations.test.ts",
    "worker/document-executor/generation-receipt.ts", "docs/verification/materials-quality-next/kimi-v4/receipt-retry-review.json",
    "docs/verification/materials-quality-next/kimi-v4/provider-admission-review.json", "app/lib/materials/skill-mapper.ts",
    "app/lib/materials/course-relation-scope.ts", "app/lib/materials/course-task-coverage.ts",
    currentPath, current.archive.path, current.sourceAgreement.recheckedResult.path, current.sourceAgreement.generator.path,
    reviewed.ui.uiTestPath, "tests/helpers/material-planning.ts", "drizzle/0012_account_recovery.sql", segmenter,
    "docs/verification/materials-quality-v2/annotations.draft.json", "tests/fixtures/documents/supplement-quality-corpus.json",
    reviewed.course.snapshot.path, reviewed.archive.path, reviewed.sourceAgreement.verifier.path, reviewed.sourceAgreement.recheckedResult.path]) {
    const target = path.join(dir, file);
    const bytes = await readFile(target);
    await writeFile(target, Buffer.concat([bytes, Buffer.from("\n")]));
    await assert.rejects(api.assertV4ReviewedReferences(copy), error => error.message.includes(file), file);
    await writeFile(target, bytes);
  }
  for (const file of ["app/unreviewed-file.ts", "drizzle/0015_extra.sql"]) {
    const target = path.join(dir, file);
    await writeFile(target, "\n");
    await assert.rejects(api.assertV4ReviewedReferences(copy), /inventory/u);
    await rm(target);
  }
  await mkdir(path.join(dir, "scripts"), { recursive: true });
  await writeFile(path.join(dir, "scripts/materials-qualification-capture.ts"), "// A new capture tool has its own candidate binding.\n");
  await api.assertV4ReviewedReferences(copy);

  const { commit, path: file } = reviewed.sourceAgreement.originalReceipt;
  const original = execFileSync("git", ["show", commit + ":" + file], { cwd: root, windowsHide: true });
  await writeFile(path.join(dir, receiptPath), original);
  await assert.rejects(api.loadV4ReviewedReferences(dir), error => error.message.includes(receiptPath));
  await assert.rejects(api.assertV4ReviewedReferences(copy), error => error.message.includes(receiptPath));
  await copyFile(path.join(root, receiptPath), path.join(dir, receiptPath));

  await t.test("tsx must resolve the reviewed scoring and verification modules to their .mjs files", async () => {
    const { register } = await import("tsx/esm/api");
    const unregister = register();
    try {
      const scorer = "docs/verification/materials-quality-v2";
      const paths = [scorer + "/candidate-common", scorer + "/candidate-input", scorer + "/candidate-source", scorer + "/candidate-course",
        scorer + "/capture-course-reference", native + "/verify-integrated-course-binding", native + "/verify-english-native-source"];
      for (const name of paths) {
        const expected = pathToFileURL(path.join(dir, name + ".mjs")).href;
        const shadow = path.join(dir, name + ".mts");
        await writeFile(shadow, "export {};\n");
        assert.equal(import.meta.resolve(expected), pathToFileURL(shadow).href);
      }
      const mismatches = error => paths.every(name => error.message.includes(name + ".mjs"));
      await assert.rejects(api.assertV4ReviewedReferences(copy), mismatches);
      await assert.rejects(api.loadV4ReviewedReferences(dir), mismatches);
    } finally { await unregister(); }
  });
});
