import { researchCandidateSchema, type ProviderCitationAnnotation } from "../../../app/contracts/research";
import { validAnnotations, validResearchCandidate } from "./valid-candidate";

const model = "moonshotai/kimi-k3";
export function drafts() {
  const candidate = researchCandidateSchema.parse(validResearchCandidate);
  const ref = (id: string) => "ref-" + (candidate.resources.findIndex(r => r.id === id) + 1);
  const outline = {
    role: candidate.role, stages: candidate.stages, prerequisiteEdges: candidate.prerequisiteEdges,
    skills: candidate.skills.map(skill => ({ ...skill, resourceIds: skill.resourceIds.map(ref) })),
    resources: candidate.resources.map(r => ({ id: ref(r.id), title: r.title, cost: r.cost, format: r.format,
      estimatedMinutes: r.estimatedMinutes, sourceTier: r.sourceTier, purpose: r.purpose, language: r.language })),
  };
  const units = candidate.unitTemplates.map(u => ({ skillId: u.skillId, kind: u.kind, title: u.title,
    objective: u.objective, whyNow: u.whyNow, primaryResourceId: ref(u.primaryResourceId),
    steps: u.steps.map(({ label, minutes }) => ({ label, minutes })), buildTask: u.buildTask,
    completionCriteria: u.completionCriteria, proofRequirement: u.proofRequirement, rubric: u.rubric }));
  return { outline, units };
}

export function reply(content: unknown, annotations: ProviderCitationAnnotation[] = [], searches?: number, cost = 0.01) {
  return Response.json({ model, choices: [{ finish_reason: "stop", message: {
    content: typeof content === "string" ? content : JSON.stringify(content),
    annotations: annotations.map(({ url, title }) => ({ type: "url_citation", url_citation: { url, title } })),
  } }], usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50, cost,
    ...(searches === undefined ? {} : { server_tool_use_details: { web_search_requests: searches } }) } });
}
export const discovery = () => reply("Verified course notes for the requested skills.", validAnnotations, 3);

export function stagedResponses() {
  const { outline, units } = drafts();
  return [discovery(), reply(outline), reply({ units })];
}
