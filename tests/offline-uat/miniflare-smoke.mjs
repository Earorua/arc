import { Miniflare } from "miniflare";
import { applyMigrations, loadCurrentMigrations } from "./retained-storage.mjs";
import { createOfflineVite } from "./server.mjs";

const runtime = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('Offline D1 smoke'); } };",
  compatibilityDate: "2026-05-22", d1Databases: ["DB"], d1Persist: false,
  outboundService: () => new Response("Offline worker blocks outbound", { status: 403 }),
});
let vite;
try {
  const db = await runtime.getD1Database("DB");
  await applyMigrations(db, await loadCurrentMigrations());
  vite = await createOfflineVite();
  const { verifyOfflineStorage, verifyBasicGoalArchive, verifyAtomicSetupGuards } = await vite.ssrLoadModule("/tests/offline-uat/storage-smoke.ts");
  const flow = await verifyOfflineStorage(db);
  const archive = await verifyBasicGoalArchive(db);
  const atomic = await verifyAtomicSetupGuards(db);
  console.log(JSON.stringify({ runtime: "Actual isolated Miniflare/workerd D1", persistent: false, migrations: "0000–0013", flow, archive, atomic, provider: "Fake only; no live evidence" }, null, 2));
} finally { await vite?.close(); await runtime.dispose(); }
