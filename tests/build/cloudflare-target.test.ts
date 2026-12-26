// @vitest-environment node
import "../helpers/cloudflare-identity.mjs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCloudflareConfig, loadCloudflareTarget, parseRemoteTarget } from "../../build/cloudflare-target";

// Synthetic identities are used only to exercise offline validation.
const shadow = () => ({
  stage: "shadow",
  accountId: "ffffffffffffffffffffffffffffffff",
  workerName: "arc-v8-migration-shadow-test",
  runtimeOrigin: "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev",
  d1: { databaseId: "11111111-1111-4111-8111-000000000009", databaseName: "arc-v8-migration-test-db" },
  r2: { bucketName: "arc-v8-migration-test-proofs", public: false },
});
const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("standalone Cloudflare target", () => {
  it("wires the isolated local document service and five-minute recovery without remote resources",async()=>{
    const config=createCloudflareConfig(await loadCloudflareTarget());
    expect(config.services).toEqual([{binding:"DOCUMENT_EXECUTOR",service:"arc-document-executor-local",entrypoint:"DocumentExecutorEntrypoint"}]);
    expect(config.triggers).toEqual({crons:["*/5 * * * *"]});
    expect(config.vars).toMatchObject({ARC_DOCUMENT_ANALYSIS_ENABLED:"false"});
    expect(createCloudflareConfig(parseRemoteTarget(shadow()))).not.toHaveProperty("services");
  });
  it("builds a shadow SSR worker with assets, separate storage and closed AI", () => {
    const config = createCloudflareConfig(parseRemoteTarget(shadow()));
    expect(config).toMatchObject({
      name: shadow().workerName,
      account_id: shadow().accountId,
      main: "./worker/index.ts",
      assets: { binding: "ASSETS" },
      workers_dev: true,
      preview_urls: false,
      d1_databases: [{ binding: "DB", database_name: shadow().d1.databaseName, database_id: shadow().d1.databaseId }],
      r2_buckets: [{ binding: "PROOF_ASSETS", bucket_name: shadow().r2.bucketName }],
      vars: { ARC_ENVIRONMENT: "production", BETTER_AUTH_URL: shadow().runtimeOrigin, ARC_AI_ENABLED: "false", ARC_AI_RESEARCH_ENABLED: "false" },
    });
    expect(config.secrets).toEqual({ required: [
      "BETTER_AUTH_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
    ] });
    expect(config).not.toHaveProperty("images");
    expect(config).not.toHaveProperty("routes");
  });

  it("creates a fresh required-name array for each shadow config", () => {
    const first = createCloudflareConfig(parseRemoteTarget(shadow()));
    const second = createCloudflareConfig(parseRemoteTarget(shadow()));
    expect(first.secrets).toEqual(second.secrets);
    expect(first.secrets).not.toBe(second.secrets);
    expect(first.secrets?.required).not.toBe(second.secrets?.required);
  });

  it.each([
    ["stage", "production"], ["stage", "local"], ["accountId", "00000000000000000000000000000000"],
    ["workerName", "arc-v8-migration-smoke-test"], ["workerName", "arc-v8-migration-shadow-"],
    ["routes", []], ["custom_domains", []], ["triggers", {}], ["services", []], ["workflows", []],
    ["OPENROUTER_API_KEY", "synthetic-secret"], ["vars", { ARC_AI_RESEARCH_ENABLED: "true" }],
    ["secrets", { required: ["BETTER_AUTH_SECRET"] }],
  ])("rejects invalid or unrecognized field %s", (key, value) => {
    expect(() => parseRemoteTarget({ ...shadow(), [key]: value })).toThrow();
  });

  it.each([
    "http://arc-v8-migration-shadow-test.arc-fixture.workers.dev",
    "https://arcmaps.net", "https://arc-v8-migration-shadow-other.arc-fixture.workers.dev",
    "https://arc-v8-migration-shadow-test.other.workers.dev",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev.evil.test",
    "https://user:password@arc-v8-migration-shadow-test.arc-fixture.workers.dev",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev/",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev/path",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev?x=1",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev#fragment",
    "https://arc-v8-migration-shadow-test.arc-fixture.workers.dev:443",
  ])("rejects non-exact shadow origin %s", (runtimeOrigin) => {
    expect(() => parseRemoteTarget({ ...shadow(), runtimeOrigin })).toThrow();
  });

  it.each([
    undefined,
    { databaseId: "not-a-uuid", databaseName: "arc-v8-migration-test-db" },
    ...["00000000-0000-4000-8000-000000000000", "11111111-1111-4111-8111-000000000007", "11111111-1111-4111-8111-000000000008"]
      .map((databaseId) => ({ databaseId, databaseName: "arc-v8-migration-test-db" })),
    { databaseId: shadow().d1.databaseId, databaseName: "site-creator-d1" },
    { databaseId: shadow().d1.databaseId, databaseName: "arc-v8-migration-smoke-db" },
    { ...shadow().d1, binding: "OTHER_DB" },
    { ...shadow().d1, token: "synthetic-secret" },
  ])("rejects missing, reused or extended database identity %#", (d1) => {
    expect(() => parseRemoteTarget({ ...shadow(), d1 })).toThrow();
  });

  it.each([
    undefined, { bucketName: "site-creator-r2", public: false },
    { bucketName: "arc-v8-migration-smoke-proofs", public: false },
    { ...shadow().r2, public: true }, { ...shadow().r2, accessKey: "synthetic-secret" },
  ])("rejects missing, reused, public or extended bucket identity %#", (r2) => {
    expect(() => parseRemoteTarget({ ...shadow(), r2 })).toThrow();
  });

  it("defaults only to an unmistakably local inventory that remote validation refuses", async () => {
    const local = await loadCloudflareTarget();
    expect(local.stage).toBe("local");
    expect(() => parseRemoteTarget(local)).toThrow();
    const config = createCloudflareConfig(local);
    expect(config.name).toBe("arc-local-only");
    expect(config.workers_dev).toBe(false);
    expect(config).not.toHaveProperty("account_id");
    expect(config).not.toHaveProperty("secrets");
    expect(config.vars).toMatchObject({ ARC_ENVIRONMENT: "development", ARC_AI_ENABLED: "false", ARC_AI_RESEARCH_ENABLED: "false" });
  });

  it("loads an explicit non-secret shadow JSON, with no fallback for any invalid file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arc-target-test-"));
    temporaryDirectories.push(directory);
    const targetPath = join(directory, "target.json");
    await expect(loadCloudflareTarget({ targetPath })).rejects.toThrow();
    await expect(loadCloudflareTarget({ targetPath: "" })).rejects.toThrow();
    await writeFile(targetPath, "invalid JSON");
    await expect(loadCloudflareTarget({ targetPath })).rejects.toThrow();
    await writeFile(targetPath, JSON.stringify({ ...shadow(), secret: "synthetic-secret" }));
    await expect(loadCloudflareTarget({ targetPath })).rejects.toThrow();
    await writeFile(targetPath, JSON.stringify(await loadCloudflareTarget()));
    await expect(loadCloudflareTarget({ targetPath })).rejects.toThrow();
    await writeFile(targetPath, JSON.stringify(shadow()));
    await expect(loadCloudflareTarget({ targetPath })).resolves.toEqual(shadow());
  });
});

describe("independent Cloudflare identity checks", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(["ARC_CLOUDFLARE_ACCOUNT_ID", "ARC_CLOUDFLARE_WORKERS_SUBDOMAIN"])(
    "rejects an explicit target without %s while keeping the local default usable", async key => {
      vi.stubEnv(key, undefined);
      expect(() => parseRemoteTarget(shadow())).toThrow("Invalid shadow");
      expect((await loadCloudflareTarget()).stage).toBe("local");
    });
  it("requires both pins to match an independently configured account", () => {
    const accountId = "a".repeat(32);
    const runtimeOrigin = "https://arc-v8-migration-shadow-test.other.workers.dev";
    const target = { ...shadow(), accountId, runtimeOrigin };
    expect(() => parseRemoteTarget(target)).toThrow();
    vi.stubEnv("ARC_CLOUDFLARE_ACCOUNT_ID", accountId);
    expect(() => parseRemoteTarget(target)).toThrow();
    vi.stubEnv("ARC_CLOUDFLARE_WORKERS_SUBDOMAIN", "other");
    expect(parseRemoteTarget(target)).toEqual(target);
    expect(() => parseRemoteTarget(shadow())).toThrow();
  });
  it("rejects malformed pins even if the inventory repeats them", () => {
    const invalidLabel = "other.evil";
    vi.stubEnv("ARC_CLOUDFLARE_WORKERS_SUBDOMAIN", invalidLabel);
    expect(() => parseRemoteTarget({ ...shadow(), runtimeOrigin:
      "https://arc-v8-migration-shadow-test." + invalidLabel + ".workers.dev" })).toThrow();
    vi.stubEnv("ARC_CLOUDFLARE_WORKERS_SUBDOMAIN", "arc-fixture");
    vi.stubEnv("ARC_CLOUDFLARE_ACCOUNT_ID", "invalid");
    expect(() => parseRemoteTarget({ ...shadow(), accountId: "invalid" })).toThrow();
  });
});
