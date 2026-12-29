import { KIMI_RESEARCH_EXECUTION_POLICY } from "./execution-policy";
import { creditsToMicros } from "./result-diagnostic";

type Reference = { id: string | null; micros: number | null };

const maxBytes = 65_536;

async function readDetails(response: Response, id: string): Promise<number | null> {
  if (response.status !== 200 || response.redirected || !response.body
    || Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
    const { data } = JSON.parse(text + decoder.decode());
    const model = KIMI_RESEARCH_EXECUTION_POLICY.model;
    if (!data || data.id !== id || data.is_byok !== false || data.cancelled !== false
      || typeof data.model !== "string" || (data.model !== model
        && !(data.model.startsWith(model + "-") && /^\d{8}$/u.test(data.model.slice(model.length + 1))))
      || (data.usage != null && data.usage !== data.total_cost)) return null;
    const amount = creditsToMicros(data.total_cost);
    // A server-tool parent can be zero with separately billed children.
    return amount !== null && amount > 0 ? amount : null;
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Only after failed parsing. Never reissue a completion or count earlier stages as a complete bill. */
export async function failedJobCost(reference: Reference, prior: number, deps: {
  fetch: typeof fetch; key?: string; remainingMs: () => number;
}): Promise<number | undefined> {
  let { micros } = reference;
  const { id } = reference;
  try {
    if (micros === null && id && /^gen-[A-Za-z0-9_-]{1,124}$/u.test(id) && deps.key) {
      const timeout = Math.min(3000, Math.floor(deps.remainingMs()));
      if (!Number.isFinite(timeout) || timeout < 1) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, timeout);
      });
      try {
        const lookup = deps.fetch("https://openrouter.ai/api/v1/generation?id=" + id, {
          method: "GET", redirect: "manual", signal: controller.signal,
          headers: { Authorization: "Bearer " + deps.key },
        }).then(response => readDetails(response, id));
        micros = await Promise.race([lookup, deadline]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (micros !== null && micros > 0 && Number.isSafeInteger(prior + micros)) return prior + micros;
  } catch { /* Retain the hold for manual reconciliation. */ }
  return undefined;
}
