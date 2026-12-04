// Run from this checkout with a new evidence label. The fixed native collector
// and scenario worker run unchanged in the resulting local harness directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const original = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(original, "../../..");
const label = process.argv[2];
assert.equal(process.argv.length, 3, "Pass one new run label");
assert.match(label, /^[a-z0-9][a-z0-9-]{0,60}$/);
const harness = path.join(root, "work/grounded-verification", "english-ui-" + label);
const matrixName = "native-planning-20261119-" + label;
assert.ok(!existsSync(path.join(root, "work/grounded-verification", matrixName)), "Matrix output already exists");

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => execFileSync("git", args, { cwd: root, windowsHide: true });
const save = (name, value) => writeFileSync(path.join(harness, name), value, { flag: "wx" });
const json = value => JSON.stringify(value, null, 2) + "\n";
const accepted = readFileSync(path.join(original, "planning-acceptance-receipt.json"));
assert.equal(digest(accepted), "443ed4d3d35034c100487a9d5d6331e8caa3ec5835d9b087a649e6ef68c3fc3c");
const reviewedFiles = JSON.parse(accepted).files;
function reviewedBytes(name) {
  const bytes = readFileSync(path.join(original, name));
  assert.equal(digest(bytes), reviewedFiles.find(file => file.path === name)?.sha256, name);
  return bytes;
}

const historicalInputs = JSON.parse(reviewedBytes("planning-inputs.json"));
const originalChecker = reviewedBytes("check-planning.mjs").toString("utf8");
const uiTest = historicalInputs.reuse.uiTestPath;
const testSha256 = "ff808ea97a5da3c82eee05709243345a977f950062d5df79aa773ee64b9cfbdc";
const commit = git("rev-parse", "HEAD").toString().trim();
const checkedPaths = ["app", "worker", "tests", "drizzle", "package.json", "package-lock.json", "vitest.config.ts"];
function verifyTestSource() {
  assert.equal(git("status", "--porcelain", "--untracked-files=all", "--", ...checkedPaths).length, 0, "UI test source differs from the recorded commit");
  assert.equal(digest(git("show", commit + ":" + uiTest)), testSha256);
  assert.equal(digest(readFileSync(path.join(root, uiTest))), testSha256);
}
verifyTestSource();
mkdirSync(harness); // Exclusive run, including its UI JSON. Never replace earlier observations.
const resultName = "english-ui.json";
const reportPath = path.join(harness, resultName);
const startedAt = new Date();
execFileSync(process.execPath, [path.join(root, "node_modules/vitest/vitest.mjs"), "run", uiTest,
  "--reporter=json", "--outputFile", reportPath], { cwd: root, windowsHide: true, stdio: "inherit" });
const reportBytes = readFileSync(reportPath);
const report = JSON.parse(reportBytes);
const suite = report.testResults[0];
const expectedTitles = [
  "hides bulk independent with selected materials and retains explicit individual choice",
  ...["grounded-skill-labels-v2", "source-skill-mentions-v3"].map(projection =>
    "keeps " + projection + " adoption optional and persists the explicit audit after a manual override and remount"),
  "offers adoption only for a retained hint with one current skill match",
  "persists an adopted guided level with the existing public project evidence reference",
  "clears prior skill review and acknowledgment when explicitly restarting the role audit",
];
assert.equal(report.success, true);
assert.equal(report.testResults.length, 1);
assert.equal(path.resolve(suite.name), path.join(root, uiTest));
assert.equal(suite.status, "passed");
assert.equal(report.numTotalTests, expectedTitles.length);
assert.equal(report.numPassedTests, expectedTitles.length);
assert.ok(suite.assertionResults.every(test => test.status === "passed"));
assert.deepEqual(suite.assertionResults.map(test => test.title).sort(), expectedTitles.sort());
verifyTestSource();
const reuse = {
  acceptedDate: startedAt.toISOString().slice(0, 10), acceptedSource: commit, uiTestPath: uiTest,
  uiCases: report.numPassedTests, testSha256, resultSha256: digest(reportBytes),
  description: "Current English UI suite executed locally before this native collection.",
};
save("ui-binding.json", json(reuse));
save("planning-inputs.json", json({ ...historicalInputs, reuse }));
for (const name of ["collect-planning.mjs", "planning-worker.ts"]) save(name, reviewedBytes(name));
for (const name of ["planning-protocol.md", "planning-protocol-review.md"]) save(name, readFileSync(path.join(original, name)));

// Replace only the two historical UI citations in a separate checker. Each
// native behavior assertion is preserved. Bind these citations to the actual
// test report, including its source revision and exact bytes.
function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, "Historical checker citation changed: " + before);
  return source.replace(before, () => after);
}
const checkUI = "assert.deepEqual(result.evidenceReuse, verifiedEnglishUI);";
let checker = replaceOnce(originalChecker, "export function checkCase(result) {",
  "const verifiedEnglishUI = " + JSON.stringify(reuse) + ";\n" +
  'assert.equal(sha256(readFileSync(new URL("./english-ui.json", import.meta.url))), verifiedEnglishUI.resultSha256);\n' +
  "export function checkCase(result) {");
checker = replaceOnce(checker,
  'assert.equal(result.evidenceReuse.acceptedDate, "2026-11-09"); assert.equal(result.evidenceReuse.uiCases, 5);', checkUI);
checker = replaceOnce(checker, "assert.equal(result.evidenceReuse.uiCases, 5); unchanged(before, after);",
  checkUI + " unchanged(before, after);");
save("check-planning.mjs", checker);
console.log(JSON.stringify({ harness: path.relative(root, harness), matrixName, reuse }));
