import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

// Audited synthetic fixtures only. A changed archive requires fresh member review.
const archives = new Map([
  ["docs/verification/materials-native-acceptance/native-evidence/native-planning-20261119-matrix-01.zip", "2bec4137c78732ac708023091b65015d859b966966a97dadfeb37b74bd3554ed"],
  ["docs/verification/materials-native-acceptance/native-evidence/native-planning-20261204-v4.zip", "d6bd9c4bbac942417e1044814ab8305734ec10943f92f0880e5e780acfd98597"],
  ["docs/verification/materials-native-acceptance/native-evidence/native-planning-20261213-v4.zip", "156af3c18654a6cff372e20d79c0354fd20adff130cd42003c5c1e606e41f576"],
]);
// These JSON diagnostics are part of the locked, synthetic course manifest.
// Check their bytes before accepting the historical filename, then scan all text.
const reports = new Map([
  ["docs/verification/materials-course-relations-20261119/native-evidence/raw/course-relations-native-20261119-check-run-01.log.txt", "a715318b89b4c7f5d2b75ccfdaf0c27fc1be982c8ffb8386a385553ef7bce245"],
  ["docs/verification/materials-course-relations-20261119/native-evidence/raw/course-relations-native-20261119-check-run-02.log.txt", "62a4a90da6fa3cdd17dcad3e976d71f44a65816346999b4a92553dc94b28250b"],
  ["docs/verification/materials-course-relations-20261119/native-evidence/raw/course-relations-native-20261119-collect-run-01.log.txt", "d9ae04e08ccf9367387d1661505e27a350c7117ba65d7618325de82aef3c9896"],
]);
// Match only the exact lines that exercise secret rejection in offline tests.
// A new value, another file or any other rule still reports a finding.
const inertLines = new Map([
  ["tests/offline-uat/legacy-fixture.mjs", "260c24cafeaa7b15945312e2265bc01b6c424f8eee84f84409279ac01ae0739a"],
  ["tests/server/document-production-admission.test.ts", "7356215f1a7a40f3a761825685567e7e3f4d8fc39fb2b224293787806aae3fae"],
  ["tests/server/research-package-validator.test.ts", "8426b1020005ed68c9689c407005544d99dab4085d569d9dfe3f7c1558267cbb"],
  ["tests/server/research-request-contract.test.ts", "ba01d13e5f6379b1ddfbaf1f854d02ae579a4162251f33fb2e5cd8a4a8018fdf"],
]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const privateFile = /(?:^|\/)(?:\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|id_(?:rsa|ed25519)|[^/]*\.(?:pem|p12|pfx|key|log|log\.txt|har|sqlite3?|db|jsonl)|(?:work|private|outputs|\.wrangler|\.codex|\.arc-materials)\/.*)$/i;
const operatorPacket = /^docs\/verification\/materials-quality-next\/kimi-v4\/(?:proposal|operator-check|source-manifest)-[^/]+\.json$/i;
const archiveFile = /\.(?:bundle|zip|7z|rar|tar|tgz|gz|xz|bz2|zst)$/i;
const tests = [
  ["cloudflare-identity", /\bdatabase_?id["']?\s*[:=]\s*["']?(?!00000000-0000-|11111111-1111-4111-8111-)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/i],
  ["cloudflare-identity", /\b(?:account_?id|ARC_CLOUDFLARE_ACCOUNT_ID)["']?\s*[:=]\s*["']?(?!f{32}\b|0{32}\b)[0-9a-f]{32}\b/i],
  ["cloudflare-identity", /\b[a-z0-9-]+\.(?!arc-fixture\.|other\.)[a-z0-9-]+\.workers\.dev\b/i],
  ["credential", /\b(?:sk-(?:or-v\d+-|proj-|ant-)?[a-zA-Z0-9_-]{32,}|github_pat_[\w]{42,}|gh[pousr]_[\w]{30,}|AIza[\w-]{32,}|(?:AKIA|ASIA)[A-Z\d]{16}|xox[baprs]-[\w-]{24,})|-----BEGIN (?:RSA |EC |ENCRYPTED |OPENSSH )?PRIVATE KEY-----/],
  ["credential", /(?:api[_-]?key|access[_-]?token|client[_-]?secret|auth[_-]?secret|password|private[_-]?key|refresh[_-]?token)["']?\s*[:=]\s*["']?[a-z0-9+/_-]{32,}/i],
  ["credential", /(?:\bBearer\s+[A-Za-z0-9+/_-]{36,}|\beyJ[\w-]{12,}\.eyJ[\w-]{10,}\.[\w-]{16,})/],
  ["personal-path", /(?:[a-z]:[\\/]+(?:users|codexscratch|codextemp)[\\/]|(?:^|[\s"'=(])\/(?:users|home)\/(?!runner\/)[^/\s]+\/|\.codex[\\/](?:worktrees|sessions|projects)|codex-clipboard[-])/i],
  ["account-data", /(?:creatorUserId|credentialSha256|credentialFingerprint|keyFingerprint|workspaceId|guardrailId)["']?\s*[:=]\s*["']?(?:user_[a-z0-9]{16,}|[a-f0-9-]{32,})/i],
  ["account-data", /\bgen-\d{9,}[-_][a-z0-9_-]{10,}/i],
  ["support-id", /\bT-\d{4,}\b/],
  ["balance", /(?:账户余额|已用金额|累计已用|余额读数|account balance|remaining credits|key usage).{0,36}\d+\.\d+/i],
  ["quoted-instruction", /(?:(?:用户(?:说|原话|回复|指示|要求|明确)?|user (?:explicitly )?(?:said|replied|answered|stated|asked)|下次直接说)\s*[：:]?\s*[“「"]|恢复(?:口令)|继续(?:口令)|<send_user_(?:message)|questionItem[I]d|request_user_input_(?:async)|assistant to[=])/i],
];
let errors = 0;
function report(file, line, kind) {
  errors++;
  // Only paths and locations. Never print the matched line or process output.
  if (errors <= 25) console.error("  " + JSON.stringify(file) + ":" + line + " [" + kind + "]");
}

function inspect(file, bytes) {
  if (/(?:^|\/)cloudflare\.(?:shadow|private|research-acceptance|materials-acceptance)\.jsonc?$/i.test(file)) {
    report(file, 1, "private-file");
  }
  if (operatorPacket.test(file)) report(file, 1, "operator-packet");
  if (privateFile.test(file) && file !== ".env.example" && reports.get(file) !== digest(bytes)) report(file, 1, "private-file");
  const prefix = bytes.subarray(0, 24).toString("latin1");
  if (archives.has(file) || archiveFile.test(file) || /^(?:PK\x03\x04|PK\x05\x06|# v\d+ git bundle|\x1f\x8b)/.test(prefix)) {
    if (archives.get(file) !== digest(bytes)) report(file, 1, "archive");
    return;
  }
  if (/^(?:\x89PNG|\xff\xd8\xff|GIF8|wOF2|wOFF)/.test(prefix)) return;
  if (bytes.includes(0)) return report(file, 1, "opaque-file");
  let number = 0;
  for (const line of bytes.toString("utf8").split("\n")) {
    number++;
    const decoded = line.replace(/%2f|%5c|\\u005c|\\u002f/gi, "/").replace(/%3a/gi, ":");
    for (const [kind, pattern] of tests) {
      if (!pattern.test(decoded)) continue;
      if (kind === "credential" && inertLines.get(file) === digest(line.replace(/\r$/, ""))) continue;
      report(file, number, kind);
    }
  }
}

function git(args, input) {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    input, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
  });
}
function inspectIndex() {
  const files = git(["ls-files", "--stage", "-z"]).toString("utf8").split("\0").filter(Boolean).map(line => {
    const split = line.indexOf("\t");
    const [mode, id, stage] = line.slice(0, split).split(" ");
    if (stage !== "0" || !/^100(644|755)$/.test(mode)) throw new Error("unexpected index entry");
    return { id, file: line.slice(split + 1) };
  });
  for (let i = 0; i < files.length; i += 100) {
    const batch = files.slice(i, i + 100);
    const data = git(["cat-file", "--batch"], batch.map(v => v.id + "\n").join(""));
    let offset = 0;
    for (const { file, id } of batch) {
      const start = data.indexOf(10, offset) + 1;
      const [object, type, length] = data.toString("ascii", offset, start - 1).split(" ");
      const end = start + Number(length);
      if (!start || id !== object || type !== "blob" || data[end] !== 10) throw new Error("incomplete index");
      inspect(file, data.subarray(start, end));
      offset = end + 1;
    }
    if (offset !== data.length) throw new Error("unexpected data");
  }
  console.log("Public file review: " + files.length + " entries, " + errors + " findings.");
  if (errors) process.exitCode = 1;
}
try {
  inspectIndex();
} catch {
  console.error("Could not read the complete Git index. Run from a clean repository root.");
  process.exitCode = 2;
}
