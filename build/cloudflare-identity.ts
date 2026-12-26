import { createHash } from "node:crypto";
import { z } from "zod";

// The trust settings come from the operator, never from the target being checked.
// Read at validation time so the local default works without any cloud settings.
export const cloudflareAccount = z.string().regex(/^[a-f0-9]{32}$/)
  .refine(id => !/^0+$/.test(id) && id === process.env.ARC_CLOUDFLARE_ACCOUNT_ID);

export function matchesWorkerOrigin(origin: string, workerName: string) {
  const suffix = process.env.ARC_CLOUDFLARE_WORKERS_SUBDOMAIN;
  return !!suffix && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(suffix)
    && origin === "https://" + workerName + "." + suffix + ".workers.dev";
}

// Preserve the historical D1 exclusions without publishing resource UUIDs.
// Match case-insensitively and keep each stage's original protection boundary.
const smokeDatabases = new Set([
  "791e7ec5c55a566d34b5eb3e37ad5c4c0164eb1a30f1153de3f0bf92770dae0e",
  "7df9789a1d0767dc02926d23a6128b5b4ad0de261ec4fc81ad2f3776efca23c3",
  // Reserved UUIDs used by offline tests.
  "763bc9c87524a585142f04ef7d0af8ce5cca260609bf7a02075036e7c2b8e98d",
  "8bd8a137e573040f7497e03f778cdd0ed5a0185a6543bb74554c4a64ccb7f856",
]);
const researchExclusions = new Set([
  "601245aca0017207ef915052005667c800660478018d4cbf0f8d839d33dcd649",
  "e9d041b3b0c8c06de3efbed8976eed4783f9f2ef0deff256b9f6fcd779f7596e",
  "9df7b156e1827724545c7f4c09a88aa6c485737913a69c880b2bfa4e7160191f",
  "c997038b839e710866f9d5594c45e9feeefeff6c38b310837277f26246c01c75",
  "9937ee0015c2e3be4cc844b0ee1e7b276ff268facf5b67a46ecab5c2b42cb4e4",
  "aa3e952ffca3297889d9fcd6c5059120c37ae8fa6ec25610c7f6a12956b4b0c2",
  // Reserved UUIDs used by offline tests.
  "6612ebf9471db52743be3c8ec154b55861877c3b21d818adceda332514072156",
  "6efa1e45ff37b67d9276925addafa7428c5e9f233207250468aebd0a1b105b65",
  "555dfdd0e2574103fc55697fa1cc1d3e371728313ed449a07c1aeb13350158e0",
  "6991cd3e272808983f4cd376e3ffa627d8e42c2013623293616ac3a74c77bf64",
  "d7af535ca2649b8c25bcb0926028d817d00793c23430580781c6483a3223fc72",
  "8c2a47ef0a3e1b83787e3a9b1303ab65ba234fd5cf217de6fdecddd361755277",
]);
const materialsExclusions = new Set([
  "74a846bd83b84bf99c65cccc665f93ca5bbdf30b2e867e1a7e9c8163f7796aff",
  "af16785cab34225b1e15dbbe8ec4e03d3dd1236416d577db8b53bc10e22bbbc5",
  "a400881c4ea41937be4413ff1307e5359f7e082bd1f94c9a75e82113cc45d603",
  // Reserved UUIDs used by offline tests.
  "9c4cb34f93bd3af76dd28c02cc37f052ecf5d3e70b0b895dfd268d8349423afd",
  "0b8f5d954cb94b9ffb7b7107b1f41a5126e273726bca1eabf26e45428bfe41a1",
  "fb38dfa0b23766b151fa3517d7ccfdc43560e4429108c5f60e5bea27edd0932d",
]);

export function protectedDatabase(id: string, stage: "shadow" | "research" | "materials") {
  const value = id.toLowerCase();
  if (value === "00000000-0000-4000-8000-000000000000") return true;
  const digest = createHash("sha256").update(value).digest("hex");
  return smokeDatabases.has(digest)
    || (stage !== "shadow" && researchExclusions.has(digest))
    || (stage === "materials" && materialsExclusions.has(digest));
}
