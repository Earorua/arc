import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../../scripts/check-public-files.mjs", import.meta.url));

function staged(t) {
  const cwd = mkdtempSync(join(tmpdir(), "arc-public-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  const git = (...args) => execFileSync("git", args, { cwd, env, stdio: "pipe" });
  git("init", "-q");
  return {
    add(name, body) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), body);
      git("add", "--force", "--", name);
    },
    edit(name, body) { writeFileSync(join(cwd, name), body); },
    run() {
      const result = spawnSync(process.execPath, [checker], { cwd, env, encoding: "utf8" });
      return { code: result.status, output: result.stdout + result.stderr };
    },
  };
}

test("ordinary docs, inert examples and repository-relative paths pass", t => {
  const repo = staged(t);
  repo.add("README.md", "See [tests](tests/) and docs/setup.md. Use /api/users/me.");
  repo.add(".env.example", "OPENROUTER_API_KEY=\n");
  repo.add("例子.md", "支持并发测试。Synthetic: owner@example.test");
  assert.equal(repo.run().code, 0);
});

test("uses staged bytes and reports categories without reproducing private text", t => {
  const repo = staged(t);
  const marker = "private-sentinel";
  const fakeKey = ["sk", "or", "v1", "9".repeat(64)].join("-");
  repo.add("leak.md", ["title", "C:" + "\\Users\\" + marker + "\\notes.md",
    "/home/" + marker + "/notes", fakeKey, "user" + " said “" + marker + "”"].join("\n"));
  repo.edit("leak.md", "clean working copy");
  const result = repo.run();
  assert.equal(result.code, 1);
  assert.match(result.output, /personal-path/);
  assert.match(result.output, /credential/);
  assert.match(result.output, /quoted-instruction/);
  assert.match(result.output, /leak\.md":2\b/);
  assert.ok(!result.output.includes(marker) && !result.output.includes(fakeKey));
});

test("rejects operational records, local config and unreviewed binary archives", t => {
  const repo = staged(t);
  repo.add(".dev.vars", "x=1");
  repo.add("backup.bundle", Buffer.from("opaque"));
  repo.add("renamed.txt", Buffer.from([80, 75, 3, 4]));
  repo.add("output.json", JSON.stringify({ credentialSha256: "0".repeat(64) }));
  repo.add("note.md", "T-" + "12345" + "\n账户" + "余额 USD " + "123.45");
  const result = repo.run();
  assert.equal(result.code, 1);
  for (const category of ["private-file", "archive", "account-data", "support-id", "balance"]) {
    assert.ok(result.output.includes(category), category);
  }
});

test("rejects encoded machine paths and a staged token even on a long JSON line", t => {
  const repo = staged(t);
  repo.add("metadata.json", JSON.stringify({ file: ["file:///C%3A", "Users", "person", "file"].join("%2F") }));
  repo.add("long.json", JSON.stringify({ filler: "a".repeat(200000), apiKey: "9xQ".repeat(14) }));
  const result = repo.run();
  assert.equal(result.code, 1);
  assert.match(result.output, /personal-path/);
  assert.match(result.output, /credential/);
});

test("blocks historical approval quotes, scratch paths and new log captures", t => {
  const repo = staged(t);
  repo.add("notes.md", ["the user", "explicitly answered", "“private-sentinel”"].join(" "));
  repo.add("output.md", ["D:", "Codex" + "Temp", "private-sentinel"].join("/"));
  repo.add("diagnostic.log.txt", "{}");
  const result = repo.run();
  assert.equal(result.code, 1);
  for (const category of ["quoted-instruction", "personal-path", "private-file"]) assert.ok(result.output.includes(category));
  assert.ok(!result.output.includes("private-sentinel"));
});

test("private operator drafts remain blocked after force-adding them", t => {
  const repo = staged(t);
  const base = "docs/verification/materials-quality-next/kimi-v4/";
  for (const item of ["proposal", "source-manifest", "operator-check"]) repo.add(base + item + "-sample.json", "{}");
  repo.add(base + "request-bindings.json", "{}");
  const result = repo.run();
  assert.equal(result.code, 1);
  assert.equal(result.output.match(/operator-packet/g)?.length, 3);
  assert.ok(!result.output.includes("request-bindings.json"));
});

test("blocks private Cloudflare targets and identifiers even in renamed files", t => {
  const repo = staged(t);
  const id = "1a".repeat(16);
  repo.add("cloudflare.shadow.json", "{}");
  repo.add("private/cloudflare.json", "{}");
  repo.add("export.json", JSON.stringify({ account_id: id }));
  repo.add("database.json", JSON.stringify({ databaseId: [id.slice(0, 8), "bbbb", "4ccc", "8ddd", id.slice(0, 12)].join("-") }));
  repo.add("other.ts", "const accountId = '" + id + "';");
  repo.add("url.md", "https://example." + "private-account" + ".workers.dev");
  const { code, output } = repo.run();
  assert.equal(code, 1);
  for (const file of ["cloudflare.shadow.json", "private/cloudflare.json", "export.json", "database.json", "other.ts", "url.md"]) {
    assert.ok(output.includes(file), file);
  }
  assert.ok(!output.includes(id) && !output.includes("private-account"));
});
