import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// The English UI file can stay identical across commits that change planning.
// Independently bind the bytes actually bundled for native execution to Git.
export function verifyEnglishNativeSource(manifest, ui) {
  assert.match(ui.acceptedSource, /^[0-9a-f]{40}$/);
  assert.equal(manifest.head, ui.acceptedSource, "native commit differs from the UI-tested commit");
  assert.deepEqual(manifest.inputDocument.reuse, ui, "native inputs cite different UI evidence");
  assert.equal(manifest.evidenceReuse.currentFile.path, ui.uiTestPath);
  assert.equal(manifest.evidenceReuse.currentFile.sha256, ui.testSha256);
  assert.equal(manifest.evidenceReuse.acceptedFileSha256, ui.testSha256);
  const fixturePaths = [manifest.input.path, path.posix.join(path.posix.dirname(manifest.input.path), "planning-worker.ts")];
  const product = manifest.sourceClosure.filter(file => !file.path.startsWith("node_modules/") && !fixturePaths.includes(file.path));
  assert.ok(product.some(file => file.path.startsWith("app/")) && product.some(file => file.path.startsWith("worker/")));
  // The collector enumerates through 0015. Pin its entire ordered inventory,
  // including files a dirty worktree could have deleted before collection.
  const migrationPaths = execFileSync("git", ["ls-tree", "-z", "--name-only", ui.acceptedSource + ":drizzle"],
    { cwd: root, windowsHide: true, encoding: "utf8" }).split("\0")
    .filter(name => /^\d{4}_.+\.sql$/.test(name) && Number(name.slice(0, 4)) <= 15)
    .sort().map(name => "drizzle/" + name);
  assert.deepEqual(manifest.migrations.map(file => file.path), migrationPaths, "native migration inventory differs from the UI-tested commit");
  for (const file of [manifest.evidenceReuse.currentFile, ...product, ...manifest.migrations]) {
    const bytes = execFileSync("git", ["show", ui.acceptedSource + ":" + file.path], { cwd: root, windowsHide: true });
    assert.equal(digest(bytes), file.sha256, "captured source differs from the UI-tested commit: " + file.path);
  }
  return { commit: ui.acceptedSource, productFiles: product.length, migrations: manifest.migrations.length };
}

// Adapt only UI evidence checks in the isolated historical checker.
export function checkerForEnglishUI(originalChecker, ui, verifierSha256) {
  function replaceOnce(source, before, after) {
    assert.equal(source.split(before).length, 2, "Historical checker citation changed: " + before);
    return source.replace(before, () => after);
  }
  const checkUI = "assert.deepEqual(result.evidenceReuse, verifiedEnglishUI);";
  let checker = replaceOnce(originalChecker, "export function checkCase(result) {",
    'import { verifyEnglishNativeSource } from "./verify-english-native-source.mjs";\n' +
    'assert.equal(sha256(readFileSync(new URL("./verify-english-native-source.mjs", import.meta.url))), ' + JSON.stringify(verifierSha256) + ');\n' +
    "const verifiedEnglishUI = " + JSON.stringify(ui) + ";\n" +
    'assert.equal(sha256(readFileSync(new URL("./english-ui.json", import.meta.url))), verifiedEnglishUI.resultSha256);\n' +
    "export function checkCase(result) {");
  const bindingCheck = '  assert.equal(manifest.bindingId, "materials-native-planning-20261119-v1");';
  checker = replaceOnce(checker, bindingCheck, bindingCheck + "\n  verifyEnglishNativeSource(manifest, verifiedEnglishUI);");
  checker = replaceOnce(checker,
    'assert.equal(result.evidenceReuse.acceptedDate, "2026-11-09"); assert.equal(result.evidenceReuse.uiCases, 5);', checkUI);
  return replaceOnce(checker, "assert.equal(result.evidenceReuse.uiCases, 5); unchanged(before, after);",
    checkUI + " unchanged(before, after);");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4, "Pass the collected manifest.json and the ui-binding.json");
  const manifest = JSON.parse(readFileSync(process.argv[2]));
  const ui = JSON.parse(readFileSync(process.argv[3]));
  assert.equal(digest(readFileSync(path.join(path.dirname(process.argv[3]), "english-ui.json"))), ui.resultSha256);
  console.log(JSON.stringify(verifyEnglishNativeSource(manifest, ui)));
}
