import { z } from "zod";
import { researchCandidateResourceSchema, researchCandidateSchema, researchCandidateUnitStepSchema,
  researchCandidateUnitTemplateSchema, type ProviderCitationAnnotation, type ResearchCandidate,
  type ResearchCandidateUnitTemplate } from "../../contracts/research";
import { validateRoleBlueprint } from "../../lib/intelligence-validation";
import { lookupLearningPublisher } from "./source-authority";
import { auditResearchSources, canonicalizePublicCitationUrl, readBoundedResearchJson } from "./source-audit";
import { extractResearchJson } from "./research-content";

// The model chooses from numbered search results. It cannot supply a publisher,
// change the target of a citation, or invent the reverse links or evidence.
export const outlineSchema = researchCandidateSchema.pick({
  role: true, skills: true, prerequisiteEdges: true, stages: true,
}).extend({
  resources: z.array(researchCandidateResourceSchema.omit({ url: true, provider: true, skillIds: true })).min(1).max(50),
});

const lessonSchema = researchCandidateUnitTemplateSchema.omit({
  id: true, alternativeResourceIds: true, checkpoints: true, estimatedMinutes: true, steps: true,
}).extend({ steps: z.array(researchCandidateUnitStepSchema.omit({ id: true })
  .extend({ minutes: z.number().int().min(1).max(60) })).min(1).max(12) });
export const lessonsSchema = z.object({ units: z.array(lessonSchema).min(1).max(192) }).strict();
const envelope = z.object({ units: z.array(z.unknown()).max(192) }).strict();
const slotSchema = lessonSchema.pick({ skillId: true, kind: true });
type Slot = z.infer<typeof slotSchema>;
type Outline = Omit<ResearchCandidate, "unitTemplates">;

export class DraftError extends Error {
  constructor(readonly reason: "no-sources" | "citation" | "authority" | "graph"
    | "unverified-free-access" | "missing-free-alternative"
    | "incomplete" | "unexpected-slot" | "invalid-patch") { super("Research draft rejected"); }
}

export function citedMaterials(annotations: ProviderCitationAnnotation[]) {
  readBoundedResearchJson(annotations);
  const seen = new Set<string>();
  return annotations.flatMap(annotation => {
    const url = canonicalizePublicCitationUrl(annotation.url);
    const publisher = lookupLearningPublisher(url);
    if (!publisher || seen.has(url)) return [];
    seen.add(url);
    return [{ id: "ref-" + seen.size, url, title: annotation.title, ...publisher }];
  });
}

// Unwrap only a single named envelope. Inspect the entire value first. Never
// select between alternatives, discard siblings, flatten nested skills or invent fields.
function parseDraft<T extends z.ZodType>(content: string, schema: T, kind: "outline" | "units"): z.output<T> {
  const raw = readBoundedResearchJson(JSON.parse(extractResearchJson(content)));
  let value = raw;
  let shape = "non-object";
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const keys = Object.keys(raw);
    const wrappers = kind === "outline" ? ["outline", "arc_outline"] : ["arc_units"];
    if (keys.length === 1 && [...wrappers, "result", "data", "output"].includes(keys[0]!)) {
      value = (raw as Record<string, unknown>)[keys[0]!];
      shape = "wrapped";
    } else if (keys.includes("properties") || keys.includes("json_schema") || keys.includes("$schema")) {
      shape = "schema-like";
    } else if (keys.some(key => ["targetRole", "sources", "notes", "slots"].includes(key))) {
      shape = "input-like";
    } else {
      shape = keys.length === 0 ? "empty" : "object";
    }
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new DraftSchemaError(shape, parsed.error);
  return parsed.data;
}

export class DraftSchemaError extends Error {
  constructor(readonly shape: string, readonly validation: z.ZodError) { super("Invalid research draft structure"); }
}

// A source can be shared. Remove only links that cannot be used for this
// particular skill. Never promote a reference, copy a link or change a price.
function filterAccess(skills: Outline["skills"], resources: Outline["resources"], restricted: ReadonlySet<string>) {
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  if (byId.size !== resources.length) throw new DraftError("graph");
  const kept = skills.map(skill => {
    const linked = skill.resourceIds.map(id => {
      const resource = byId.get(id);
      if (!resource) throw new DraftError("citation");
      return resource;
    });
    const usable = linked.filter(r => !restricted.has(r.id));
    const hasAlternative = usable.some(r => r.purpose === "alternative" && r.cost === "free");
    const remaining = usable.filter(r => r.purpose !== "primary" || r.cost === "free" || hasAlternative);
    if (!remaining.some(r => r.purpose === "primary")) {
      if (linked.some(r => r.purpose !== "reference" && restricted.has(r.id))) throw new DraftError("unverified-free-access");
      if (usable.length !== remaining.length) throw new DraftError("missing-free-alternative");
      throw new DraftError("incomplete");
    }
    return { ...skill, resourceIds: remaining.map(r => r.id) };
  });
  const used = resources.flatMap(resource => {
    const skillIds = kept.filter(s => s.resourceIds.includes(resource.id)).map(s => s.id);
    return skillIds.length ? [{ ...resource, skillIds }] : [];
  });
  return { skills: kept, resources: used };
}

export function readOutline(content: string, sources: ReturnType<typeof citedMaterials>,
  annotations: ProviderCitationAnnotation[], observedAt: string): Outline {
  const draft = parseDraft(content, outlineSchema, "outline");
  const byId = new Map(sources.map(item => [item.id, item]));
  const proposed = draft.skills.map(s => ({ ...s, resourceIds: [...new Set(s.resourceIds)] }));
  const resolved = draft.resources.map(resource => {
    const source = byId.get(resource.id);
    if (!source) throw new DraftError("citation");
    const skillIds = proposed.filter(s => s.resourceIds.includes(resource.id)).map(s => s.id);
    return researchCandidateResourceSchema.parse({ ...resource, provider: source.publisher, url: source.url, skillIds });
  });
  // Resolve and audit every proposed source first, including duplicate citation
  // titles. Only access issues can be recovered by removing redundant links.
  const audit = auditResearchSources({ ...draft, resources: resolved, evidence: [], unitTemplates: [] }, annotations, observedAt);
  if (audit.unverifiedSourceAuthority) throw new DraftError("authority");
  const { skills, resources } = filterAccess(proposed, resolved, audit.unverifiedFreeResourceIds);
  const evidence = skills.flatMap(s => s.resourceIds.map(resourceId => ({ skillId: s.id, resourceId })))
    .map((pair, i) => ({ ...pair, id: "evidence-" + (i + 1) }));
  const ids = new Set(skills.map(s => s.id));
  const coverage = draft.stages.flatMap(stage => stage.skillIds);
  if (evidence.length > 512 || coverage.length !== skills.length || new Set(coverage).size !== skills.length
    || draft.prerequisiteEdges.some(e => !ids.has(e.skillId) || !ids.has(e.prerequisiteSkillId))) throw new DraftError("graph");
  const graph = validateRoleBlueprint({
    ...draft.role, version: "2026.09.1", status: "ready", updatedAt: observedAt, languagePolicy: "english-first",
    skills: skills.map(s => ({ ...s, confidence: 0.75,
      prerequisiteIds: draft.prerequisiteEdges.filter(e => e.skillId === s.id).map(e => e.prerequisiteSkillId) })),
    resources: resources.map(r => ({ ...r, lastVerifiedAt: observedAt })), phases: draft.stages,
  });
  if (graph.issues.some(issue => issue.code === "free-alternative-required")) throw new DraftError("missing-free-alternative");
  if (graph.issues.some(issue => issue.code === "missing-resource")) throw new DraftError("citation");
  if (!graph.valid) throw new DraftError("graph");
  for (const skill of skills) {
    const linked = resources.filter(r => skill.resourceIds.includes(r.id));
    if (skill.importance === "core" && !linked.some(r => r.sourceTier === "primary" || r.sourceTier === "institutional")) {
      throw new DraftError("authority");
    }
  }
  return { ...draft, skills, resources, evidence };
}

function minutes(steps: { minutes: number }[]) {
  return steps.reduce((total, s) => total + s.minutes, 0);
}

// A greedy 60-minute cut can strand a short tail. Only split at authored
// step boundaries, without changing the work or inventing extra minutes.
function checkpoints(id: string, steps: ResearchCandidateUnitTemplate["steps"]) {
  if (minutes(steps) <= 60) return [];
  const groups = new Map<number, ResearchCandidateUnitTemplate["checkpoints"]>([[0, []]]);
  for (let end = 1; end <= steps.length; end++) {
    for (let start = 0; start < end; start++) {
      const previous = groups.get(start);
      if (!previous || previous.length >= 8) continue;
      const group = steps.slice(start, end);
      const total = minutes(group);
      if (total < 30 || total > 60) continue;
      groups.set(end, [...previous, { id: id + "-check-" + end, label: group[group.length - 1]!.label,
        stepIds: group.map(s => s.id), estimatedMinutes: total }]);
      break;
    }
  }
  return groups.get(steps.length);
}

function buildUnit(value: unknown, outline: Outline, index: number): ResearchCandidateUnitTemplate | null {
  const parsed = lessonSchema.safeParse(value);
  if (!parsed.success) return null;
  const lesson = parsed.data;
  const linked = outline.resources.filter(r => r.skillIds.includes(lesson.skillId));
  const primary = linked.find(r => r.id === lesson.primaryResourceId && r.purpose === "primary");
  if (!primary) return null;
  const alternatives = linked.filter(r => r.purpose === "alternative" && r.cost === "free");
  if (primary.cost !== "free" && !alternatives.length) return null;
  const id = "unit-" + (index + 1) + "-" + lesson.kind;
  const steps = lesson.steps.map((s, i) => ({ ...s, id: id + "-step-" + (i + 1) }));
  const blocks = checkpoints(id, steps);
  if (!blocks) return null;
  return { ...lesson, id, steps, checkpoints: blocks, estimatedMinutes: minutes(steps),
    alternativeResourceIds: alternatives.slice(0, 8).map(r => r.id),
    completionCriteria: [...new Set(lesson.completionCriteria)], rubric: [...new Set(lesson.rubric)] };
}

const key = (slot: Slot) => slot.skillId + "/" + slot.kind;

export async function authorUnits(outline: Outline,
  generate: (slots: Slot[], patch: boolean) => Promise<string>): Promise<ResearchCandidateUnitTemplate[]> {
  const all = outline.skills.flatMap(skill => (["learn", "calibrate", "reinforce"] as const)
    .map(kind => ({ skillId: skill.id, kind })));
  const indices = new Map(all.map((slot, index) => [key(slot), index]));
  const accepted = new Map<string, ResearchCandidateUnitTemplate>();
  async function fill(slots: Slot[], patch: boolean) {
    const pending = new Set(slots.map(key));
    const content = await generate(slots, patch);
    const { units } = parseDraft(content, envelope, "units");
    for (const raw of units) {
      const slot = slotSchema.strip().safeParse(raw);
      if (!slot.success) {
        if (patch) throw new DraftError("invalid-patch");
        continue;
      }
      const identity = key(slot.data);
      // The initial batch can duplicate a slot in place of another. Keep its
      // first valid unit. Patches are strictly limited to the outstanding slots.
      if (!patch && accepted.has(identity)) continue;
      if (!pending.has(identity)) throw new DraftError("unexpected-slot");
      const unit = buildUnit(raw, outline, indices.get(identity)!);
      if (unit) {
        accepted.set(identity, unit);
        pending.delete(identity);
      } else if (patch) throw new DraftError("invalid-patch");
    }
  }
  await fill(all, false);
  const missing = all.filter(slot => !accepted.has(key(slot)));
  if (!accepted.size) throw new DraftError("incomplete");
  if (missing.length) await fill(missing, true);
  if (accepted.size !== all.length) throw new DraftError("invalid-patch");
  return all.map(slot => accepted.get(key(slot))!);
}
