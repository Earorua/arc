import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyEnglishNativeSource } from "./verify-english-native-source.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const old = "3e486069cdd904661a7dd45979e0711bc8386c3e";
const current = "a48b9a8f8bfcd0a123d14d6423602b2927d23a6b";
function file(path, commit = current) {
  const bytes = execFileSync("git", ["show", commit + ":" + path], { cwd: root, windowsHide: true });
  return { path, sha256: createHash("sha256").update(bytes).digest("hex") };
}
const ui = file("tests/components/material-adoption-persistence.test.tsx");
const mapper = file("app/lib/materials/skill-mapper.ts");
const worker = file("worker/document-executor/source-span-extraction.ts");
const reuse = { acceptedSource: current, uiTestPath: ui.path, testSha256: ui.sha256 };
const migrations = execFileSync("git", ["ls-tree", "--name-only", current + ":drizzle"], { cwd: root, encoding: "utf8" })
  .split("\n").filter(name => /^\d{4}_.+\.sql$/.test(name) && Number(name.slice(0, 4)) <= 15).sort().map(name => file("drizzle/" + name));
const manifest = { head: current, input: { path: "work/grounded-verification/english-ui-test/planning-inputs.json" },
  sourceClosure: [mapper, worker], migrations,
  inputDocument: { reuse }, evidenceReuse: { acceptedFileSha256: ui.sha256, currentFile: ui } };

test("accepts native application and migration bytes from the exact UI-tested commit", () => {
  assert.deepEqual(verifyEnglishNativeSource(manifest, reuse), { commit: current, productFiles: 2, migrations: 16 });
});
test("rejects another commit even when its English UI test has identical bytes", () => {
  assert.equal(file(ui.path, old).sha256, ui.sha256);
  assert.throws(() => verifyEnglishNativeSource({ ...manifest, head: old }, reuse), /native commit differs/);
});
test("rejects a different captured mapper even when both stages name the same commit", () => {
  const staleMapper = file(mapper.path, old);
  assert.notEqual(staleMapper.sha256, mapper.sha256);
  assert.throws(() => verifyEnglishNativeSource({ ...manifest, sourceClosure: [staleMapper, worker] }, reuse), /skill-mapper/);
});
test("rejects a migration removed before collection even when all remaining bytes match", () => {
  const shortened = migrations.filter(row => row.path !== "drizzle/0006_research_health_indexes.sql");
  assert.equal(shortened.length, migrations.length - 1);
  assert.throws(() => verifyEnglishNativeSource({ ...manifest, migrations: shortened }, reuse), /migration inventory/);
});
