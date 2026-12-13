import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unzipSync } from "fflate";

const defaultRoot = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const native = "docs/verification/materials-native-acceptance";
const scorers = "docs/verification/materials-quality-v2";
const reviewedModules = [
  ...["candidate-common", "candidate-input", "candidate-source", "candidate-course", "capture-course-reference"].map(name => scorers + "/" + name + ".mjs"),
  native + "/verify-integrated-course-binding.mjs", native + "/verify-english-native-source.mjs",
];
const reviewedCommit = "eb5f7f149be306f2e18e02e770146bb49ca4d953";
const receiptFile = { path: native + "/v4-offline-20261204.json",
  sha256: "d3a80f0361d6b2dc83c369f94efd62da458e7a756ad4aaec6d905b5cba03d9cc" };
const admissionFile = { path: "docs/verification/materials-quality-next/kimi-v4/provider-admission-review.json", sha256: "6b98ce69df708613785e0598b7c7ba796128f69b29b21782d23a8f02d6cb9a30" };
const retryFile = { path: "docs/verification/materials-quality-next/kimi-v4/receipt-retry-review.json", sha256: "9e5f51316f62b6704f53168bb972b05fe0bf929c0b63ada62f87efc4249c53e2" };
const nominationFile = { path: "docs/verification/materials-quality-next/kimi-v4/nomination-review.json", sha256: "bfdb185196e47544cff1400726d028c3918bbdc91e45b2eab65a09dfb7b3a484" };
const verified = new WeakMap();
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const git = args => execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], { cwd: defaultRoot, windowsHide: true,
  maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" } });
const productPath = name => /^(app|worker)\//u.test(name);
const migrationPath = name => /^\d{4}_.+\.sql$/u.test(name) && Number(name.slice(0, 4)) <= 15;

function checkBytes(bytes, file) {
  assert.equal(hash(bytes), file.sha256, "V4 reference bytes differ: " + file.path);
  return bytes;
}
const checked = async (root, file) => checkBytes(await readFile(path.join(root, file.path)), file);
const committed = (commit, file) => checkBytes(git(["show", commit + ":" + file.path]), file);

// Use Git objects from the UI-tested commit. Cross-check all application bytes against
// the separate V4 replay, which used the application revision recorded in the receipt.
function reviewedApplication(receipt) {
  const helpers = ["scripts/materials-qualification-inputs.ts", "vitest.config.ts", "tests/setup.ts", "tests/mocks/cloudflare-workers.ts",
    "tests/helpers/material-planning.ts", "tests/helpers/materials-d1.ts", "tests/helpers/sqlite-d1.ts"];
  const zipped = git(["archive", "--format=zip", receipt.ui.acceptedSource, "--", "app", "worker", ...helpers]);
  const contents = unzipSync(zipped, { filter: file => !file.name.endsWith("/") });
  const files = Object.keys(contents).sort().map(file => ({ path: file, sha256: hash(contents[file]) }));
  const product = files.filter(file => productPath(file.path)).map(file => [file.path, file.sha256]);
  assert.deepEqual({ files: product.length, sha256: hash(JSON.stringify(product)) }, receipt.replay.source);
  return files;
}

function verifyIsolatedChange(files, manifest, review, paths, baseline, previousProduct) {
  assert.equal(review.baseline, baseline);
  const changes = review.changes ?? [review.change];
  assert.deepEqual(changes.map(change => change.path), paths);
  assert.deepEqual(review.previousProduct, previousProduct);
  const diff = git(["diff", "--no-renames", "--name-only", "-z", review.baseline, review.commit, "--", "app", "worker"]);
  assert.deepEqual(diff.toString().split("\0").filter(Boolean), paths);
  const updated = new Map(files.map(file => [file.path, file]));
  for (const { path, beforeSha256, afterSha256 } of changes) {
    assert.ok(!manifest.sourceClosure.some(file => file.path === path), "Change overlaps native planning sources");
    if (beforeSha256 === null) {
      assert.ok(!updated.has(path));
      assert.equal(git(["ls-tree", review.baseline, "--", path]).length, 0);
    } else {
      assert.equal(updated.get(path)?.sha256, beforeSha256);
      committed(review.baseline, { path, sha256: beforeSha256 });
    }
    committed(review.commit, { path, sha256: afterSha256 });
    updated.set(path, { path, sha256: afterSha256 });
  }
  const current = [...updated.keys()].sort().map(key => updated.get(key));
  const product = current.filter(file => productPath(file.path)).map(file => [file.path, file.sha256]);
  assert.deepEqual(review.product, { files: product.length, sha256: hash(JSON.stringify(product)) });
  return current;
}

async function checkInventory(root, files) {
  const names = files.map(file => file.path);
  const product = await Promise.all(["app", "worker"].map(async group => {
    const entries = await readdir(path.join(root, group), { recursive: true, withFileTypes: true });
    return entries.filter(entry => !entry.isDirectory()).map(entry =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
  }));
  assert.deepEqual(product.flat().sort(), names.filter(productPath).sort(), "V4 application source inventory differs");
  const migrations = (await readdir(path.join(root, "drizzle"))).filter(migrationPath).sort().map(name => "drizzle/" + name);
  assert.deepEqual(migrations, names.filter(name => name.startsWith("drizzle/")).sort(), "V4 native migration inventory differs");
}

async function recheck(root, files) {
  // A copied root is useful for offline drift probes. The scorer and its imports
  // still execute here, so both trees must match the independently reviewed bytes.
  for (const actual of new Set([defaultRoot, root])) {
    // tsx can select an .mts sibling even for an explicit .mjs import.
    const mismatches = reviewedModules.filter(file => {
      const url = pathToFileURL(path.join(actual, file)).href;
      return import.meta.resolve(url) !== url;
    });
    assert.equal(mismatches.length, 0, "V4 reference module resolution differs: " + mismatches.join(", "));
    await Promise.all([checkInventory(actual, files), ...files.map(file => checked(actual, file))]);
  }
}

function nativeObservations(receipt, archive, rechecked) {
  const entries = unzipSync(archive);
  assert.deepEqual(Object.keys(entries).sort(), receipt.archive.entries.map(file => file.path).sort());
  const byName = new Map(receipt.archive.entries.map(file => [
    path.posix.basename(file.path), Buffer.from(checkBytes(entries[file.path], file)),
  ]));
  assert.equal(byName.size, receipt.archive.entries.length);
  const json = (name, sha256) => JSON.parse(checkBytes(byName.get(name), { path: name, sha256 }));
  const result = receipt.native;
  const manifest = json("manifest.json", result.manifestSha256);
  const collection = json("collection.json", result.indexSha256);
  const firstCheck = json("check.json", result.checkSha256);
  const ui = json("english-ui.json", receipt.ui.resultSha256);
  assert.deepEqual(JSON.parse(byName.get("ui-binding.json")), receipt.ui);
  assert.ok(ui.success && ui.numTotalTests === 6 && ui.numPassedTests === 6);
  assert.deepEqual(manifest.inputDocument, json("planning-inputs.json", result.inputSha256));
  assert.equal(manifest.sourceClosureDigest, result.sourceClosureSha256);
  assert.equal(hash(JSON.stringify(manifest.sourceClosure, null, 2) + "\n"), result.sourceClosureSha256);
  assert.equal(hash(byName.get("worker.mjs")), result.workerBundleSha256);
  assert.equal(collection.manifestSha256, result.manifestSha256);
  assert.deepEqual(collection.sourceDrift, []);
  assert.equal(collection.outboundAttempts, 0);
  assert.equal(rechecked.manifestSha256, result.manifestSha256);
  assert.equal(rechecked.checkerSha256, receipt.sourceAgreement.recheckedCheckerSha256);
  assert.equal(rechecked.status, "passed");
  assert.deepEqual(rechecked.counts, { passed: 14, failed: 0, notCollected: 0 });
  assert.deepEqual(rechecked.results, firstCheck.results);
  assert.deepEqual(rechecked.results.map(row => {
    assert.ok(row.checks.every(group => group.status === "passed"));
    assert.equal(hash(byName.get(row.caseId + ".json")), row.artifactSha256);
    return { id: row.caseId, layer: row.layer, status: row.status, assertionGroups: row.checks.length, resultSha256: row.artifactSha256 };
  }), result.cases);
  assert.equal(result.cases.reduce((total, row) => total + row.assertionGroups, 0), 66);
  return manifest;
}

/** Load independent scoring gold plus the bounded, already-executed V4 native and UI evidence. */
export async function loadV4ReviewedReferences(root = defaultRoot) {
  if (typeof root !== "string" || !root) throw new Error("v4-reference-integrity: root must be a local path");
  root = path.resolve(root);
  const files = new Map();
  function add({ path: name, sha256 }) {
    assert.ok(!files.has(name) || files.get(name) === sha256, "Conflicting V4 reference: " + name);
    files.set(name, sha256);
    return { path: name, sha256 };
  }
  const read = file => checked(root, add(file));
  const json = async file => JSON.parse(await read(file));

  const receipt = await json(receiptFile);
  const agreement = receipt.sourceAgreement;
  // The initial generator and the corrected one have different bytes. Their
  // historical Git objects remain verifiable as subsequent run tools evolve.
  committed(agreement.originalReceipt.commit, agreement.originalReceipt);
  committed(receipt.harnessPreparer.sourceCommit, receipt.harnessPreparer);
  committed(reviewedCommit, agreement.generator);
  committed(reviewedCommit, agreement.regressionTests);
  add(agreement.verifier);

  const manifest = nativeObservations(receipt, await read(receipt.archive), await json(agreement.recheckedResult));
  const [admission, retry, nominations] = await Promise.all([json(admissionFile), json(retryFile), json(nominationFile)]);
  const admitted = verifyIsolatedChange(reviewedApplication(receipt), manifest, admission,
    ["worker/document-executor/provider-http.ts"], receipt.applicationCommit, receipt.replay.source);
  const retried = verifyIsolatedChange(admitted, manifest, retry, ["worker/document-executor/generation-receipt.ts"],
    admission.commit, admission.product);
  verifyIsolatedChange(retried, manifest, nominations, ["worker/document-executor/source-span-extraction.ts",
    "worker/document-executor/verbatim-nominations.ts"], retry.commit, retry.product).forEach(add);
  committed(retry.commit, { path: retry.verification.testPath, sha256: retry.verification.testSha256 });
  committed(nominations.commit, add({ path: nominations.verification.testPath, sha256: nominations.verification.testSha256 }));
  add({ path: "docs/verification/materials-quality-next/kimi-v4/request-bindings.json", sha256: nominations.verification.requestBindingsSha256 });
  manifest.sourceClosure.filter(file => !file.path.startsWith("work/")).forEach(add);
  manifest.migrations.forEach(add);
  add(manifest.evidenceReuse.currentFile);

  const binding = await json(receipt.course.binding);
  const prior = await json(binding.previous.binding);
  const review = await json(receipt.course.review);
  const snapshot = await json(receipt.course.snapshot);
  for (const change of [admission.change, retry.change, ...nominations.changes]) {
    assert.ok(!snapshot.dependencies.some(file => file.path === change.path), "Change overlaps course dependencies");
  }
  assert.equal(review.bindingId, binding.id);
  assert.equal(review.result, "reviewed-integrated-display-only-binding");
  assert.ok(review.checks.specificationReview === "PASS" && review.checks.codeQualityReview === "PASS");
  Object.values(binding.previous).forEach(add);
  review.files.forEach(file => add({ path: native + "/" + file.path, sha256: file.sha256 }));
  snapshot.dependencies.forEach(add);
  // materials-product-observations/observation-verification.json pins the installed resolver metadata.
  add({ path: "node_modules/zod/package.json", sha256: "c630bd10b52dcf71c112a2bf78dbf2734b9db58d62de663b8d86c2ec2c8cda2e" });
  prior.frozenInputs.forEach(add);
  const asset = name => ({ path: prior.frozenAssetDirectory + "/" + name, sha256: prior.frozenAssetHashes[name] });
  Object.keys(prior.frozenAssetHashes).forEach(name => add(asset(name)));
  const integrityFiles = [...files].map(([path, sha256]) => ({ path, sha256 })).sort((a, b) => a.path.localeCompare(b.path));
  await recheck(root, integrityFiles);

  const { verifyEnglishNativeSource, checkerForEnglishUI } = await import("../../materials-native-acceptance/verify-english-native-source.mjs");
  assert.deepEqual(verifyEnglishNativeSource(manifest, receipt.ui), { commit: agreement.sameCommit,
    productFiles: agreement.nativeApplicationAndWorkerFiles, migrations: agreement.localMigrationFiles });
  const originalChecker = git(["show", receipt.ui.acceptedSource + ":" + native + "/check-planning.mjs"]).toString("utf8");
  assert.equal(hash(checkerForEnglishUI(originalChecker, receipt.ui, agreement.verifier.sha256)), agreement.recheckedCheckerSha256);
  const { verifyIntegratedCourseBinding } = await import("../../materials-native-acceptance/verify-integrated-course-binding.mjs");
  const { valid, frozenAssetsChecked, frozenInputsChecked, dependencies, teachingUnits } = await verifyIntegratedCourseBinding({ root });
  const integratedCourse = { valid, frozenAssetsChecked, frozenInputsChecked, dependencies, teachingUnits };
  assert.deepEqual(integratedCourse, { valid: true, frozenAssetsChecked: 26, frozenInputsChecked: 5, dependencies: 85, teachingUnits: 48 });

  const [source, course, sourceReview, courseReview] = await Promise.all(["annotations.draft.json", "course-annotations.draft.json",
    "source-review-verification.json", "course-review-verification.json"].map(name => json(asset(name))));
  assert.ok(sourceReview.sourceReviewPassed && sourceReview.annotationToolsQualityReviewPassed);
  assert.equal(sourceReview.annotationSha256, prior.frozenAssetHashes["annotations.draft.json"]);
  assert.ok(courseReview.independentReviews.specification.passed && courseReview.independentReviews.codeQuality.passed);
  assert.equal(courseReview.sourceAnnotationSha256, sourceReview.annotationSha256);
  assert.equal(courseReview.filesSha256["course-annotations.draft.json"], prior.frozenAssetHashes["course-annotations.draft.json"]);
  const inputs = await Promise.all(source.inputHashes.slice(0, 2).map(json));
  const corpora = inputs.flatMap(input => input.documents)
    .map(({ id, documentVersionId, textVersionId, text, segments, kind }) => ({ id, documentVersionId, textVersionId, text, segments, kind }));
  const { verifySourceLedger } = await import("../../materials-quality-v2/candidate-source.mjs");
  verifySourceLedger(source, corpora);
  const { deepFreeze } = await import("../../materials-quality-v2/candidate-common.mjs");
  const references = { schemaVersion: "materials-v4-reviewed-references-v1", source, course, corpora, snapshot,
    skillIds: snapshot.inventory.blueprintSkillIds, integratedCourse,
    nativeBehaviorReuse: { status: "accepted-v4-offline-native-planning", newExecution: false,
      applicationCommit: receipt.applicationCommit, acceptedSource: receipt.ui.acceptedSource, sourceClosureDigest: manifest.sourceClosureDigest,
      nativeCasesPassed: receipt.native.counts.passed, assertionGroups: receipt.native.assertionGroups, uiCasesPassed: receipt.ui.uiCases,
      matrixRuns: receipt.native.collectionRuns, sourceAgreement: agreement },
    digests: { assets: prior.frozenAssetHashes, frozenInputs: prior.frozenInputs, integratedBinding: receipt.course.binding.sha256,
      integratedReview: receipt.course.review.sha256, currentCapture: receipt.course.snapshot.sha256, v4OfflineReceipt: receiptFile.sha256,
      englishUiTest: receipt.ui.testSha256, englishUiResult: receipt.ui.resultSha256, nativeArchive: receipt.archive.sha256,
      nativeManifest: receipt.native.manifestSha256, nativeCheck: receipt.native.checkSha256, nativeSourceCheck: agreement.recheckedResult.sha256,
      replayProduct: receipt.replay.source, admittedProduct: admission.product, receiptRetryProduct: retry.product,
      candidateProduct: nominations.product, nominationReview: nominationFile.sha256,
      providerAdmission: admissionFile.sha256, receiptRetry: retryFile.sha256 }, integrityFiles };
  deepFreeze(references);
  verified.set(references, root);
  return references;
}

export const isV4ReviewedReferences = references => verified.has(references);
export async function assertV4ReviewedReferences(references) {
  if (!verified.has(references)) throw new Error("v4-reference-unverified");
  await recheck(verified.get(references), references.integrityFiles);
}
