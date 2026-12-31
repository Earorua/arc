// @vitest-environment node
import { build } from "esbuild";
import { Miniflare, type Request as WorkerRequest, Response as WorkerResponse } from "miniflare";
import { expect, it } from "vitest";

it("sends both learning requests in Workers and never follows a provider redirect", async () => {
  // Exercise the native fetch receiver and redirect modes. A Node fetch mock accepts both invalid calls.
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { OpenRouterAgentProvider } from "./app/server/agents/openrouter-provider";
        export default {
          async fetch(request) {
            const provider = new OpenRouterAgentProvider({
              apiKey: "synthetic-only", plannerModel: "test/planner", tutorModel: "test/tutor",
              inputMicrosPerToken: 13, outputMicrosPerToken: 50,
            });
            try {
              if (new URL(request.url).pathname === "/plan") {
                return Response.json(await provider.startPlanner("plan", request.signal));
              }
              const chunks = [];
              const result = await provider.tutor("task", [], false, text => chunks.push(text), request.signal);
              return Response.json({ ...result, chunks });
            } catch {
              return new Response("Provider failed", { status: 502 });
            }
          }
        };
      `,
    },
    bundle: true, write: false, format: "esm", target: "es2022",
  });
  const advice = { summary: "Read", rationale: "Start small", milestones: [
    { title: "Basics", unitIds: ["u1"], successCriteria: "Explain it" }], unitOrder: ["u1"] };
  const calls: string[] = [];
  let redirect = false;
  const runtime = new Miniflare({
    modules: true, script: bundle.outputFiles[0].text, cf: false,
    compatibilityDate: "2026-05-15", compatibilityFlags: ["nodejs_compat"],
    async outboundService(request: WorkerRequest) {
      calls.push(request.url);
      if (redirect) return new WorkerResponse(null, { status: 307, headers: { Location: "https://other.invalid/" } });
      const { model } = await request.json() as { model: string };
      const text = model === "test/planner" ? JSON.stringify(advice) : "Example";
      const events = [
        { type: "response.output_text.delta", delta: text },
        { type: "response.completed", response: { id: "synthetic", status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text }] }],
          usage: { input_tokens: 2, output_tokens: 3 } } },
      ];
      return new WorkerResponse(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
        { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  try {
    const tutor = await runtime.dispatchFetch("https://arc.invalid/tutor");
    expect(tutor.status).toBe(200);
    expect(await tutor.json()).toEqual({ text: "Example", chunks: ["Example"], usage: { inputTokens: 2, outputTokens: 3 } });
    const planner = await runtime.dispatchFetch("https://arc.invalid/plan");
    expect(await planner.json()).toMatchObject({ status: "completed", advice });
    redirect = true;
    const rejected = await runtime.dispatchFetch("https://arc.invalid/tutor");
    expect(rejected.status).toBe(502);
    expect(calls).toEqual(Array(3).fill("https://openrouter.ai/api/v1/responses"));
  } finally {
    await runtime.dispose();
  }
}, 30_000);
