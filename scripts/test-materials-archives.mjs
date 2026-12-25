// Replay checks that intentionally pin older application sources. No provider access is needed.
// Use the reviewed test files from this checkout, with the corresponding Git source in a temporary directory.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const verification = "docs/verification";
const probe = "materials-gate-1b-b1";
const groups = [
  ["b1", "7052aedd8a493a5fae2c1e4a6ecbf32e702eeeef", [
    probe + "/capture-probe-metadata", probe + "/replay-redacted-pair",
    probe + "/single-receipt-probe", probe + "/read-existing-receipt",
  ]],
  ["course", "28069c4b40e40e246155c12ff6f2e56aec2dc655", [
    "materials-quality-v2/candidate-evaluator", "materials-quality-v2/course-annotations",
  ]],
  ["binding", "3eeb5c3f203dd0ba9cf864fa2b7a48ce6a43bae6", ["materials-native-acceptance/verify-course-binding"]],
  ["quality", "0e24a3484172967974d45bc775591e500fb706a7", ["materials-quality-next/current-quality"]],
];

function sources(revision, target) {
  const args = ["--no-replace-objects", "archive", "--format=tar", revision, "--", "app", "worker", "scripts", "build", "drizzle", "package.json", "package-lock.json", "tsconfig.json"];
  const bytes = execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-"], { cwd: target, input: bytes });
}

function replay([name, revision, suites]) {
  console.log("Offline regression", name, revision);
  const dir = mkdtempSync(join(root, "work", "replay-"));
  try {
    sources(revision, dir);
    for (const path of ["docs/verification", "docs/superpowers/specs", "tests/fixtures", "tests/helpers", "node_modules/zod",
      "node_modules/esbuild", "node_modules/typescript", "node_modules/@esbuild", "node_modules/tsx"]) {
      cpSync(join(root, path), join(dir, path), { recursive: true });
    }
    if (name === "b1") {
      const runtime = join(dir, "work/kimi-b1-147bfe15");
      mkdirSync(join(dir, "work/receipt-accounting"), { recursive: true });
      mkdirSync(runtime);
      sources(revision, runtime);
      const fixtures = join(verification, probe);
      cpSync(join(root, fixtures), join(runtime, fixtures), { recursive: true });
    }
    const args = ["--import", "tsx", "--test", ...suites.map(file => verification + "/" + file + ".test.mjs")];
    const result = spawnSync(process.execPath, args, {
      cwd: dir, stdio: "inherit", env: { ...process.env, OPENROUTER_API_KEY: "", ARC_CLOUDFLARE_TARGET: "" },
    });
    if (result.status !== 0) process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const selected = groups.filter(([name]) => process.argv.length === 2 || process.argv.slice(2).includes(name));
if (process.argv.slice(2).some(name => !groups.some(([key]) => name === key))) throw new Error("Choose b1, course, binding or quality");
mkdirSync(join(root, "work"), { recursive: true });
for (const group of selected) replay(group);
