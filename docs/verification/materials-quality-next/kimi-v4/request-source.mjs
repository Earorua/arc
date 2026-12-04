import { qualificationSegments } from "../../../../scripts/materials-qualification-inputs.ts";

export function documentRequestSource(doc) {
  const { kind, text, segments } = doc;
  if (!["resume", "jd", "supplement"].includes(kind)) throw new Error("Unknown synthetic document kind");
  return { kind, text, segments: kind === "supplement" ? segments : qualificationSegments(doc) };
}
