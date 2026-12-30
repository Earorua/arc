import { z } from "zod";
import { searchStatsSchema } from "../../app/server/research/search-signals";
import { providerCitationAnnotationSchema, providerUsageSchema } from "../../app/contracts/research";
import { RESEARCH_PROVIDER_LIMITS, type ProviderResearchResult } from "../../app/server/research/provider";
import { MAX_RESEARCH_CALLS, ProgressUnavailable, StepSaved, type StagedProgress } from "../../app/server/research/staged-provider";

// Workflow step results contain only a continuation flag. Drafts stay in the
// executor's private bucket and are never imported as completed packages.
const prefix = "research-progress/v8/";
const encoder = new TextEncoder();
const maxBytes = RESEARCH_PROVIDER_LIMITS.responseBytes * 2;
const resultSchema = z.object({
  content: z.string().min(1).max(RESEARCH_PROVIDER_LIMITS.contentBytes),
  annotations: z.array(providerCitationAnnotationSchema).max(256),
  actualModel: z.string().min(1).max(128),
  usage: providerUsageSchema,
  searchStats: searchStatsSchema.optional(),
}).strict();
const createOnly = { onlyIf: { etagDoesNotMatch: "*" } };

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function researchProgress(bucket: R2Bucket, id: string, hash: string, startedAt: number, turn: number,
  alreadyClaimed: boolean): StagedProgress & { clear(): Promise<void> } {
  const base = prefix + startedAt + "/" + id + "/" + hash + "/";
  const key = (index: number) => base + index + ".json";
  const identity = async (index: number, body: string) => digest(base + index + "\n" + body);
  async function read(index: number, signature: string, expected?: string): Promise<ProviderResearchResult | null> {
    const saved = await bucket.get(key(index));
    if (!saved) return null;
    if (saved.size > maxBytes) throw new ProgressUnavailable();
    const bytes = await saved.text();
    if ((expected !== undefined && bytes !== expected)
      || saved.customMetadata?.digest !== await digest(signature + "\n" + bytes)) throw new ProgressUnavailable();
    // Only bounded provider fields are restored. Outline, citation, slot,
    // cost and final package checks run again in the original order.
    return { ...resultSchema.parse(JSON.parse(bytes)), candidate: null };
  }
  return {
    startedAt,
    async load(index, body) {
      if (index > turn) throw new StepSaved();
      try {
        const signature = await identity(index, body);
        const result = await read(index, signature);
        if (result) return result;
        // Neither a lost response nor a skipped step authorizes fresh spend.
        // The fence survives draft cleanup to cover overlapping workers.
        if (index !== turn || (turn === 0 && alreadyClaimed)
          || !await bucket.put(base + index + ".claim", signature, createOnly)) throw new ProgressUnavailable();
        return null;
      } catch { throw new ProgressUnavailable(); }
    },
    async save(index, body, result) {
      const { content, annotations, actualModel, usage } = result;
      const bytes = JSON.stringify(resultSchema.parse({ content, annotations, actualModel, usage, searchStats: result.searchStats }));
      if (encoder.encode(bytes).byteLength > maxBytes) throw new ProgressUnavailable();
      const signature = await identity(index, body);
      const checksum = await digest(signature + "\n" + bytes);
      try {
        const saved = await bucket.put(key(index), bytes, { ...createOnly, customMetadata: { digest: checksum } });
        if (saved) return;
      } catch { /* Reconcile an ambiguous write without repeating a model call. */ }
      if (!await read(index, signature, bytes)) throw new ProgressUnavailable();
    },
    async clear() {
      await bucket.delete(Array.from({ length: turn + 1 }, (_, index) => key(index)));
    },
  };
}

// Bound storage for interrupted runs. Time-ordered keys let future sweeps
// advance even when a single page cannot cover a busy day.
export async function sweepResearchProgress(bucket: R2Bucket, now: number) {
  if (!Number.isSafeInteger(now) || typeof bucket.list !== "function") return;
  const page = await bucket.list({ prefix, limit: 500 });
  const expired: string[] = [];
  for (const { key } of page.objects) {
    const match = /^(\d{13})\/[0-9a-f-]{36}\/[0-9a-f]{64}\/(\d+)\.(json|claim)$/u.exec(key.slice(prefix.length));
    if (match && Number(match[2]) < MAX_RESEARCH_CALLS && Number(match[1]) + 86_400_000 <= now) expired.push(key);
  }
  if (expired.length) await bucket.delete(expired);
}
