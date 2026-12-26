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
  sha256: "c0f377b62ee0397e879f5f40e8d5196b13a2654bd24bfd1112f6d3a63bdb6501" };
const currentFile = { path: native + "/v4-offline-20261213.json",
  sha256: "384a1cbd4a356613f6a934f86d9959f02902ec8726e8e97733c9e737e64dc548" };
const mappingFiles = ["app/lib/materials/course-relation-scope.ts", "app/lib/materials/course-task-coverage.ts",
  "app/lib/materials/skill-mapper.ts"];
const admissionFile = { path: "docs/verification/materials-quality-next/kimi-v4/provider-admission-review.json", sha256: "6b98ce69df708613785e0598b7c7ba796128f69b29b21782d23a8f02d6cb9a30" };
const retryFile = { path: "docs/verification/materials-quality-next/kimi-v4/receipt-retry-review.json", sha256: "9e5f51316f62b6704f53168bb972b05fe0bf929c0b63ada62f87efc4249c53e2" };
const nominationFile = { path: "docs/verification/materials-quality-next/kimi-v4/nomination-review.json", sha256: "c853f9e683d9e18bccdbe979b6dd2fd1350b8452b9db0ecc72bdf7c82c159ad6" };
const taskPhraseFile = { path: "docs/verification/materials-quality-next/kimi-v4/task-phrase-review.json", sha256: "91eb00c3ea9680cd7357bbf97dbab7799efbf5be0bc12104d2dd5b82bf0be7ec" };
const clauseFile = { path: "docs/verification/materials-quality-next/kimi-v4/clause-coverage-review.json", sha256: "4831afef0b110b41cfb465ce620fe910ee0520798ed8bb73cc904e5e37f5e027" };
const decoderFile = { path: "docs/verification/materials-quality-next/kimi-v4/clause-decoding-review.json", sha256: "2c305673a42cd2b2ce8074a7cc794b3046e7f291d90b3098a5eca4d8a8343933" };
const contributionFile = { path: "docs/verification/materials-quality-next/kimi-v4/contribution-scope-review.json", sha256: "4ab6f0a38a9269f68ebd733320c786836cba9cd11bc016d5e5d635b5d32fbcf9" };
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

// Keep verifying the reviewed product, including both original Smoke files, against
// its Git objects. Derive the only permitted public copies from those exact bytes.
// Inventory checks and subsequent drift checks then cover the public bytes too.
function publicSmokeTemplate(file, commit) {
  const match = /^worker\/research-executor-smoke\/wrangler\.(site|executor)\.jsonc$/u.exec(file.path);
  if (!match) return file;
  const role = match[1];
  const config = JSON.parse(committed(commit, file));
  config.account_id = "f".repeat(32);
  config.name = "arc-example-smoke-" + role;
  config.vars.BETTER_AUTH_URL = "https://arc-example-smoke-site.arc-fixture.workers.dev";
  config.vars.ARC_AI_RESEARCH_EXECUTOR_URL = "https://arc-example-smoke-executor.arc-fixture.workers.dev";
  config.vars.ARC_AI_RESEARCH_SITE_TO_EXECUTOR_KEY_ID = "smoke-site-example";
  config.vars.ARC_AI_RESEARCH_EXECUTOR_TO_SITE_KEY_ID = "smoke-executor-example";
  config.d1_databases[0].database_name = config.name + "-db";
  if (role === "site") {
    config.vars.SMOKE_CONTROL_KEY_ID = "smoke-control-example";
    config.d1_databases[0].database_id = "11111111-1111-4111-8111-000000000007";
    config.services[0].service = "arc-example-smoke-executor";
  } else {
    config.d1_databases[0].database_id = "11111111-1111-4111-8111-000000000008";
    config.services[0].service = "arc-example-smoke-site";
    config.r2_buckets[0].bucket_name = "arc-example-smoke-receipts";
    config.workflows[0].name = "arc-example-smoke-workflow";
  }
  return { path: file.path, sha256: hash(JSON.stringify(config, null, 2) + "\n") };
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
  // Preserve the original UI identity embedded in the historical worker and its cases.
  // A separately pinned report differs only in the machine-dependent Vitest filename.
  const ui = json("english-ui.json", receipt.publicUiReportSha256);
  assert.equal(ui.testResults.length, 1);
  assert.equal(ui.testResults[0].name, receipt.ui.uiTestPath);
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
  if (receipt.mappingVersion) {
    assert.equal(manifest.workingTree, "");
    assert.equal(firstCheck.checkerSha256, receipt.sourceAgreement.recheckedCheckerSha256);
    checkBytes(byName.get("check-planning.mjs"), { path: "check-planning.mjs", sha256: firstCheck.checkerSha256 });
    checkBytes(byName.get("verify-english-native-source.mjs"), receipt.sourceAgreement.verifier);
    const contexts = new Set();
    for (const { caseId } of rechecked.results) {
      for (const snapshot of JSON.parse(byName.get(caseId + ".json")).snapshots) {
        for (const row of snapshot.tables.material_context_versions) {
          const key = caseId + "/" + row.id;
          const stored = JSON.parse(row.snapshot_json);
          if (caseId === "delete-material" && contexts.has(key) && Object.keys(stored).length === 0) continue;
          assert.equal(stored.mappingVersion, receipt.mappingVersion);
          contexts.add(key);
        }
      }
    }
    assert.equal(contexts.size, receipt.distinctNativeContexts);
  }
  assert.deepEqual(rechecked.results.map(row => {
    assert.ok(row.checks.every(group => group.status === "passed"));
    assert.equal(hash(byName.get(row.caseId + ".json")), row.artifactSha256);
    return { id: row.caseId, layer: row.layer, status: row.status, assertionGroups: row.checks.length, resultSha256: row.artifactSha256 };
  }), result.cases);
  assert.equal(result.cases.reduce((total, row) => total + row.assertionGroups, 0), 66);
  return manifest;
}

// These files are part of native planning. Require an actual new native run,
// the same case inputs and a Git diff restricted to the three mapping files.
function verifyMappingChange(files, baseline, previous, manifest, current) {
  assert.equal(current.applicationCommit, current.ui.acceptedSource);
  assert.equal(current.mappingVersion, "2026.12.1");
  assert.deepEqual(manifest.inputDocument, { ...previous.inputDocument, reuse: current.ui });
  assert.deepEqual(manifest.migrations, previous.migrations);
  assert.deepEqual(manifest.runtime, previous.runtime);
  const diff = git(["diff", "--no-renames", "--name-only", "-z", baseline, current.applicationCommit, "--", "app", "worker"]);
  assert.deepEqual(diff.toString().split("\0").filter(Boolean), mappingFiles);
  const updated = reviewedApplication(current);
  assert.deepEqual(updated.map(file => file.path), files.map(file => file.path));
  assert.deepEqual(updated.filter((file, i) => file.sha256 !== files[i].sha256).map(file => file.path), mappingFiles);
  const closure = record => record.sourceClosure.filter(file => !file.path.startsWith("work/"));
  const before = closure(previous);
  const after = closure(manifest);
  assert.deepEqual(after.map(file => file.path), before.map(file => file.path));
  assert.deepEqual(after.filter((file, i) => file.sha256 !== before[i].sha256).map(file => file.path), mappingFiles);
  return updated;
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

  const [receipt, current] = await Promise.all([json(receiptFile), json(currentFile)]);
  const historical = receipt.sourceAgreement;
  const agreement = current.sourceAgreement;
  assert.deepEqual(current.course, receipt.course);
  assert.deepEqual(agreement.verifier, historical.verifier);
  assert.deepEqual(agreement.generator, historical.generator);
  // The initial generator and the corrected one have different bytes. Their
  // historical Git objects remain verifiable as subsequent run tools evolve.
  committed(historical.originalReceipt.commit, historical.originalReceipt);
  committed(receipt.harnessPreparer.sourceCommit, receipt.harnessPreparer);
  // Check the historical generator independently. The public generator must be
  // identical except for the hash of the path-sanitized planning receipt.
  const reviewedGenerator = committed(reviewedCommit, agreement.generator).toString("utf8");
  const originalPin = "443ed4d3d35034c100487a9d5d6331e8caa3ec5835d9b087a649e6ef68c3fc3c";
  assert.equal(reviewedGenerator.split(originalPin).length, 2);
  const publicReceipt = await read({ path: native + "/planning-acceptance-receipt.json",
    sha256: "4eccab2bcc6ba7bab3bc87862ddbd39d6eab5c3130b84101b43911c9cf855dea" });
  const publicGenerator = reviewedGenerator.replace(originalPin, hash(publicReceipt));
  await read({ path: agreement.generator.path, sha256: hash(publicGenerator) });
  committed(reviewedCommit, historical.regressionTests);
  add(agreement.verifier);

  const [priorZip, priorCheck, zip, check, admission, retry, nominations, phrases, clauses, decoder, contribution] = await Promise.all([
    read(receipt.archive), json(historical.recheckedResult), read(current.archive), json(agreement.recheckedResult),
    json(admissionFile), json(retryFile), json(nominationFile), json(taskPhraseFile), json(clauseFile), json(decoderFile), json(contributionFile),
  ]);
  const previous = nativeObservations(receipt, priorZip, priorCheck);
  const manifest = nativeObservations(current, zip, check);
  const admitted = verifyIsolatedChange(reviewedApplication(receipt), previous, admission,
    ["worker/document-executor/provider-http.ts"], receipt.applicationCommit, receipt.replay.source);
  const retried = verifyIsolatedChange(admitted, previous, retry, ["worker/document-executor/generation-receipt.ts"],
    admission.commit, admission.product);
  const nominated = verifyIsolatedChange(retried, previous, nominations, ["worker/document-executor/source-span-extraction.ts",
    "worker/document-executor/verbatim-nominations.ts"], retry.commit, retry.product);
  // Preserve the exact application and course mapping used for the native run.
  // Apply the later decoder diff only after verifying that historical snapshot.
  const mapped = verifyMappingChange(nominated, nominations.commit, previous, manifest, current);
  const decoded = verifyIsolatedChange(mapped, manifest, phrases, ["worker/document-executor/source-span-extraction.ts",
    "worker/document-executor/verbatim-nominations.ts"], current.applicationCommit, current.replay.source);
  const prompted = verifyIsolatedChange(decoded, manifest, clauses, ["worker/document-executor/provider-http.ts",
    "worker/document-executor/source-span-extraction.ts"], phrases.commit, phrases.product);
  const bounded = verifyIsolatedChange(prompted, manifest, decoder, ["worker/document-executor/clause-topics.ts",
    "worker/document-executor/source-span-extraction.ts", "worker/document-executor/verbatim-nominations.ts"],
    clauses.commit, clauses.product);
  verifyIsolatedChange(bounded, manifest, contribution, ["worker/document-executor/provider-http.ts",
    "worker/document-executor/source-span-extraction.ts"], decoder.commit, decoder.product)
    .forEach(file => add(publicSmokeTemplate(file, contribution.commit)));
  assert.equal(contribution.verification.priorRequestBindingsSha256, decoder.verification.requestBindingsSha256);
  assert.equal(contribution.verification.nativeSources, manifest.sourceClosure.length);
  committed(contribution.commit, add({ path: contribution.verification.testPath, sha256: contribution.verification.testSha256 }));
  add({ path: "docs/verification/materials-quality-next/kimi-v4/contribution-request-bindings.json",
    sha256: contribution.verification.requestBindingsSha256 });
  assert.equal(decoder.verification.requestBindingsSha256, clauses.verification.clauseRequestsSha256);
  assert.equal(decoder.verification.priorRequestBindingsSha256, clauses.verification.originalRequestsSha256);
  assert.equal(decoder.verification.nativeSources, manifest.sourceClosure.length);
  committed(decoder.commit, add({ path: decoder.verification.testPath, sha256: decoder.verification.testSha256 }));
  assert.equal(clauses.verification.originalRequestsSha256, phrases.verification.requestBindingsSha256);
  add({ path: "docs/verification/materials-quality-next/kimi-v4/clause-request-bindings.json", sha256: clauses.verification.clauseRequestsSha256 });
  for (const file of clauses.verification.files) committed(clauses.commit, add(file));
  assert.equal(phrases.verification.requestBindingsSha256, nominations.verification.requestBindingsSha256);
  committed(phrases.commit, add({ path: phrases.verification.testPath, sha256: phrases.verification.testSha256 }));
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
  assert.equal(decoder.verification.courseDependencies, snapshot.dependencies.length);
  assert.equal(contribution.verification.courseDependencies, snapshot.dependencies.length);
  for (const change of [admission.change, retry.change, ...nominations.changes, ...phrases.changes,
    ...clauses.changes, ...decoder.changes, ...contribution.changes, ...mappingFiles.map(path => ({ path }))]) {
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
  for (const [observed, evidence] of [[previous, receipt], [manifest, current]]) {
    const { ui, sourceAgreement: proof } = evidence;
    assert.deepEqual(verifyEnglishNativeSource(observed, ui), { commit: proof.sameCommit,
      productFiles: proof.nativeApplicationAndWorkerFiles, migrations: proof.localMigrationFiles });
    const originalChecker = git(["show", ui.acceptedSource + ":" + native + "/check-planning.mjs"]).toString("utf8");
    assert.equal(hash(checkerForEnglishUI(originalChecker, ui, proof.verifier.sha256)), proof.recheckedCheckerSha256);
  }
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
      applicationCommit: current.applicationCommit, acceptedSource: current.ui.acceptedSource, sourceClosureDigest: manifest.sourceClosureDigest,
      nativeCasesPassed: current.native.counts.passed, assertionGroups: current.native.assertionGroups, uiCasesPassed: current.ui.uiCases,
      matrixRuns: current.native.collectionRuns, sourceAgreement: agreement },
    digests: { assets: prior.frozenAssetHashes, frozenInputs: prior.frozenInputs, integratedBinding: receipt.course.binding.sha256,
      integratedReview: receipt.course.review.sha256, currentCapture: receipt.course.snapshot.sha256, v4OfflineReceipt: receiptFile.sha256,
      currentNativeReceipt: currentFile.sha256,
      englishUiTest: current.ui.testSha256, englishUiResult: current.ui.resultSha256, nativeArchive: current.archive.sha256,
      nativeManifest: current.native.manifestSha256, nativeCheck: current.native.checkSha256, nativeSourceCheck: agreement.recheckedResult.sha256,
      replayProduct: receipt.replay.source, admittedProduct: admission.product, receiptRetryProduct: retry.product,
      nominationProduct: nominations.product, mappingProduct: current.replay.source, nominationReview: nominationFile.sha256,
      taskPhraseProduct: phrases.product, taskPhraseReview: taskPhraseFile.sha256,
      clauseProduct: clauses.product, clauseReview: clauseFile.sha256,
      clauseDecoderProduct: decoder.product, clauseDecoderReview: decoderFile.sha256,
      candidateProduct: contribution.product, contributionReview: contributionFile.sha256,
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
