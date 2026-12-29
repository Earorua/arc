import { OpenRouterResearchProvider } from "../../app/server/research/openrouter-provider";

// Fault-injection fixtures time one synthetic response. Keep their exact wire
// contract separate from the live sequence. Only the injected transport runs.
export function singleResponseFixture(fetch: typeof globalThis.fetch) {
  if (typeof fetch !== "function") throw new Error("Missing fixture transport");
  const adapter = new OpenRouterResearchProvider({ OPENROUTER_API_KEY: "synthetic-fixture",
    ARC_AI_MODEL_RESEARCH: "moonshotai/kimi-k3", researchProfile: "kimi-low-output32k-v3",
    researchTimeoutMs: 1_200_000 }, { fetch });
  return Object.freeze({ research: adapter.research.bind(adapter) });
}
