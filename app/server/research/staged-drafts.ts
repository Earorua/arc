import { z } from "zod";
import { researchCandidateResourceSchema, researchCandidateSchema, researchCandidateUnitStepSchema,
  researchCandidateUnitTemplateSchema, type ProviderCitationAnnotation, type ResearchCandidate, type ResearchLessonFailure,
  type ResearchCandidateUnitTemplate } from "../../contracts/research";
import { validateRoleBlueprint } from "../../lib/intelligence-validation";
import { lookupLearningPublisher } from "./source-authority";
import { auditResearchSources, canonicalizePublicCitationUrl, hasConditionalFreeOffer, readBoundedResearchJson } from "./source-audit";
import { extractResearchJson } from "./research-content";

// The model chooses from numbered search results. It cannot supply a publisher,
// change the target of a citation, or invent the reverse links or evidence.
// Only the intermediate outline can have an empty link list for a skill.
// The final candidate, graph, access and publisher checks still apply.
type Sources = ReturnType<typeof citedMaterials>;

// Three units per skill, each skill stays together. The upper bound also
// constrains the generated schema, before any lesson calls can run.
export const LESSON_BATCH_SIZE = 9;
export const MAX_LESSON_BATCHES = 6;

export function outlineRequestSchema(sources?: Sources) {
  const ref = sources ? z.enum(sources.map(s => s.id)) : researchCandidateResourceSchema.shape.id;
  const resourceLimit = Math.min(sources?.length ?? 50, 50);
  return researchCandidateSchema.pick({ role: true, prerequisiteEdges: true, stages: true }).extend({
    skills: researchCandidateSchema.shape.skills.element.extend({
      resourceIds: z.array(ref).max(Math.min(resourceLimit, 32)),
    }).array().min(1).max(MAX_LESSON_BATCHES * LESSON_BATCH_SIZE / 3),
    resources: z.array(researchCandidateResourceSchema.omit({ url: true, provider: true, skillIds: true })
      .extend({ id: ref })).min(1).max(resourceLimit),
  });
}
// Keep parsing independent of provider enforcement. Check every returned ID
// against the actual citations and the graph, even with strict output enabled.
const outlineSchema = outlineRequestSchema();
const courseSchema = outlineSchema.shape.resources.element.extend({
  purpose: z.enum(["primary"]), sourceTier: z.enum(["primary", "institutional"]),
  format: z.enum(["course", "guide", "practice"]),
});
export function courseRequestSchema(input?: RepairInputs) {
  const skillId = input ? z.enum(input.skills.map(s => s.id)) : researchCandidateSchema.shape.skills.element.shape.id;
  const resource = input ? courseSchema.extend({ id: z.enum(input.sources.map(s => s.id)) }) : courseSchema;
  return z.object({
    additions: z.array(z.object({ skillId, resource }).strict()).max(input?.skills.length ?? 64),
  }).strict();
}
const courseAddition = courseRequestSchema().shape.additions.element;
const courseLinksSchema = z.object({ additions: z.array(z.unknown()).max(64) }).strict();

const lessonSchema = researchCandidateUnitTemplateSchema.omit({
  id: true, alternativeResourceIds: true, checkpoints: true, estimatedMinutes: true, steps: true,
}).extend({ steps: z.array(researchCandidateUnitStepSchema.omit({ id: true })
  .extend({ minutes: z.number().int().min(1).max(60) })).min(1).max(12) });
const envelope = z.object({ units: z.array(z.unknown()).max(192) }).strict();
const slotSchema = lessonSchema.pick({ skillId: true, kind: true });
type Slot = z.infer<typeof slotSchema>;
type Outline = Omit<ResearchCandidate, "unitTemplates">;

export class DraftError extends Error {
  constructor(readonly reason: "no-sources" | "citation" | "authority" | "graph"
    | "missing-primary" | "outline-repair" | "supplement-unconfirmed"
    | "unverified-free-access" | "missing-free-alternative"
    | "incomplete" | ResearchLessonFailure, readonly skill?: string) { super("Research draft rejected"); }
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

const outlineFields = Object.keys(outlineSchema.shape);
const outlineNames = new Map(outlineFields.map(name => [name.toLowerCase(), name]));
outlineNames.set("prerequisite_edges", "prerequisiteEdges");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Only change the spelling of a complete, one-to-one set of top-level names.
// Leave missing, duplicate or extra fields intact for the strict validator.
function normalizeOutlineFields(value: unknown) {
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  if (keys.length !== outlineFields.length || outlineFields.every(name => Object.hasOwn(value, name))) return value;
  const normalized: Record<string, unknown> = {};
  for (const key of keys) {
    const name = /^[a-zA-Z_]+$/u.test(key) && outlineNames.get(key.toLowerCase());
    if (!name || Object.hasOwn(normalized, name)) return value;
    normalized[name] = value[key];
  }
  return normalized;
}

// Missing properties and wrong types both produce invalid_type. Summarize
// only the failed root and never include untrusted names or draft content.
function outlineRootDiagnostic(value: unknown) {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  const recognized = keys.filter(key => outlineFields.includes(key)).length;
  const child = keys.length === 1 && !recognized ? value[keys[0]!] : undefined;
  const singleChild = child === undefined ? "none" : Array.isArray(child) ? "array"
    : !isRecord(child) ? "scalar"
    : outlineFields.every(name => Object.hasOwn(child, name)) ? "outline-fields" : "object";
  return { recognized, extra: keys.length - recognized, singleChild };
}

// Unwrap only a single named envelope. Inspect the entire value first. Never
// select between alternatives, discard siblings, flatten nested skills or invent fields.
function parseDraft<T extends z.ZodType>(content: string, schema: T, kind: "outline" | "units" | "courses"): z.output<T> {
  const raw = readBoundedResearchJson(JSON.parse(extractResearchJson(content)));
  let value = raw;
  let shape = "non-object";
  if (isRecord(raw)) {
    const keys = Object.keys(raw);
    const key = keys[0];
    const named = kind === "outline" ? key && /^(?:arc_?)?outline$/i.test(key)
      : key === (kind === "courses" ? "arc_course_links" : "arc_units");
    if (keys.length === 1 && key && (named || ["result", "data", "output"].includes(key))) {
      value = raw[key];
      shape = "wrapped";
    } else if (keys.includes("properties") || keys.includes("json_schema") || keys.includes("$schema")) {
      shape = "schema-like";
    } else if (keys.some(key => ["targetRole", "sources", "notes", "slots"].includes(key))) {
      shape = "input-like";
    } else {
      shape = keys.length === 0 ? "empty" : "object";
    }
  }
  if (kind === "outline") value = normalizeOutlineFields(value);
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new DraftSchemaError(shape, parsed.error,
    kind === "outline" ? outlineRootDiagnostic(value) : undefined);
  return parsed.data;
}

export class DraftSchemaError extends Error {
  constructor(readonly shape: string, readonly validation: z.ZodError,
    readonly outlineRoot?: ReturnType<typeof outlineRootDiagnostic>) { super("Invalid research draft structure"); }
}

// A source can be shared. Remove only links that cannot be used for this
// particular skill. Never promote a reference, copy a link or change a price.
function filterAccess(skills: Outline["skills"], resources: Outline["resources"], restricted: ReadonlySet<string>) {
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  if (byId.size !== resources.length) throw new DraftError("graph");
  const accessGaps = new Map<string, "unverified-free-access" | "missing-free-alternative">();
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
      if (linked.some(r => r.purpose !== "reference" && restricted.has(r.id))) accessGaps.set(skill.id, "unverified-free-access");
      else if (usable.length !== remaining.length) accessGaps.set(skill.id, "missing-free-alternative");
    }
    return { ...skill, resourceIds: remaining.map(r => r.id) };
  });
  const used = resources.flatMap(resource => {
    const skillIds = kept.filter(s => s.resourceIds.includes(resource.id)).map(s => s.id);
    return skillIds.length ? [{ ...resource, skillIds }] : [];
  });
  return { skills: kept, resources: used, accessGaps };
}

type Draft = z.infer<typeof outlineSchema>;

function checkOutline(draft: Draft, sources: Sources, annotations: ProviderCitationAnnotation[], observedAt: string) {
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
  const { skills, resources, accessGaps } = filterAccess(proposed, resolved, audit.unverifiedFreeResourceIds);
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
  const gaps: Outline["skills"] = [];
  for (const skill of skills) {
    const linked = resources.filter(r => skill.resourceIds.includes(r.id));
    if (!linked.some(r => r.purpose === "primary")) {
      gaps.push(skill);
      continue;
    }
    if (skill.importance === "core" && !linked.some(r => r.sourceTier === "primary" || r.sourceTier === "institutional")) {
      throw new DraftError("authority");
    }
  }
  return { outline: { ...draft, skills, resources, evidence }, gaps, accessGaps };
}

type Gap = Pick<Outline["skills"][number], "id" | "name" | "masteryCriteria"> & { hasFreeAlternative: boolean };
type RepairInputs = { skills: Gap[]; sources: Sources; notes: unknown };
type RepairCallbacks = {
  choose: (input: RepairInputs) => Promise<string>;
  search?: (skills: Gap[]) => Promise<{ annotations: ProviderCitationAnnotation[]; content: string }>;
};

// A patch only appends links from unused teaching citations. A resource's
// original price, purpose and skill links cannot be rewritten by the model.
function appendCourses(draft: Draft, gaps: Outline["skills"], options: Sources, content: string, allowEmpty: boolean) {
  const { additions } = parseDraft(content, courseLinksSchema, "courses");
  if (additions.length > gaps.length) throw new DraftError("outline-repair");
  const pending = new Map(gaps.map(s => [s.id, s]));
  const allowed = new Set(options.map(s => s.id));
  const links = new Map<string, string>();
  const added = new Map<string, z.infer<typeof courseSchema>>();
  // Validate each proposal in isolation. Only unambiguous corrections for
  // known gaps can survive. Contradictory edits to the same item still fail.
  const addressed = new Set<string>();
  for (const value of additions) {
    const parsed = courseAddition.safeParse(value);
    if (!parsed.success) continue;
    const { skillId, resource } = parsed.data;
    if (addressed.has(skillId)) throw new DraftError("outline-repair");
    addressed.add(skillId);
    const skill = pending.get(skillId);
    const previous = added.get(resource.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(resource)) throw new DraftError("outline-repair");
    if (!skill || !allowed.has(resource.id)
      || hasConditionalFreeOffer(resource.title)
      || (resource.cost !== "free" && !draft.resources.some(r => skill.resourceIds.includes(r.id)
        && r.purpose === "alternative" && r.cost === "free"))) continue;
    links.set(skillId, resource.id);
    added.set(resource.id, resource);
  }
  if (additions.length && !links.size && !allowEmpty) throw new DraftError("outline-repair");
  return outlineSchema.parse({ ...draft, resources: [...draft.resources, ...added.values()],
    skills: draft.skills.map(skill => {
      const id = links.get(skill.id);
      return id ? { ...skill, resourceIds: [...skill.resourceIds, id] } : skill;
    }),
  });
}

/** At most one pass over unused original courses and one search for remaining gaps. */
export async function completeOutline(content: string, original: Sources, citations: ProviderCitationAnnotation[],
  notes: unknown, observedAt: string, repair: RepairCallbacks) {
  let draft = parseDraft(content, outlineSchema, "outline");
  let annotations = citations;
  let sources = original;
  let checked = checkOutline(draft, sources, annotations, observedAt);
  const targets = () => checked.gaps.map(({ id, name, masteryCriteria, resourceIds }) => ({
    id, name, masteryCriteria, hasFreeAlternative: checked.outline.resources.some(r =>
      resourceIds.includes(r.id) && r.purpose === "alternative" && r.cost === "free"),
  }));
  async function fill(options: Sources, evidence: unknown, allowEmpty = false) {
    const used = new Set(draft.resources.map(r => r.id));
    const limited = new Set(annotations.filter(a => hasConditionalFreeOffer(a.title)).map(a => canonicalizePublicCitationUrl(a.url)));
    const available = options.filter(s => !used.has(s.id) && s.kind !== "official-reference" && !limited.has(s.url));
    if (!available.length || draft.resources.length >= 50) return;
    const patch = await repair.choose({ skills: targets(), sources: available, notes: evidence });
    try {
      draft = appendCourses(draft, checked.gaps, available, patch, allowEmpty);
      checked = checkOutline(draft, sources, annotations, observedAt);
    } catch {
      throw new DraftError("outline-repair", checked.gaps[0]?.name);
    }
  }
  if (checked.gaps.length) await fill(original, notes, !!repair.search);
  if (repair.search && checked.gaps.length && draft.resources.length < 50 && annotations.length < 256) {
    const label = checked.gaps[0]!.name;
    const more = await repair.search(targets());
    try {
      annotations = [...citations, ...more.annotations];
      if (annotations.length > 256) throw new DraftError("outline-repair");
      sources = citedMaterials(annotations);
      // A later duplicate with contradictory access evidence must not silently
      // remove a previously accepted resource or bypass the original audit.
      const reviewed = checkOutline(draft, sources, annotations, observedAt);
      if (JSON.stringify(reviewed.outline.skills) !== JSON.stringify(checked.outline.skills)) {
        throw new DraftError("outline-repair");
      }
    } catch {
      throw new DraftError("outline-repair", label);
    }
    await fill(sources.slice(original.length), readBoundedResearchJson(more.content));
  }
  if (checked.gaps.length) {
    const gap = checked.gaps[0]!;
    const reason = checked.accessGaps.get(gap.id);
    if (reason) throw new DraftError(reason);
    throw new DraftError("missing-primary", gap.name);
  }
  return { outline: checked.outline, annotations };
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

type LessonIssue = { reason: ResearchLessonFailure; fields?: string[] };
type Correction = Slot & LessonIssue & { allowedPrimaryIds: string[] };
const key = (slot: Slot) => slot.skillId + "/" + slot.kind;
export const primaryIds = (outline: Outline, skillId: string) => outline.resources
  .filter(r => r.purpose === "primary" && r.skillIds.includes(skillId)).map(r => r.id);

// Bound generation to the requested lesson count and known IDs. The server
// also checks each exact skill/kind/source combination before accepting it.
export function lessonRequestSchema(slots: Slot[], primaryResourceIds: string[]) {
  const items = lessonSchema.extend({
    skillId: z.enum([...new Set(slots.map(s => s.skillId))]),
    kind: z.enum([...new Set(slots.map(s => s.kind))]),
    primaryResourceId: z.enum([...new Set(primaryResourceIds)]),
  });
  return z.object({ units: z.array(items).length(slots.length) }).strict();
}

export class LessonError extends DraftError {
  constructor(readonly detail: ResearchLessonFailure, skill: string | undefined,
    readonly lesson: { accepted: number; expected: number; requested: number; kind?: Slot["kind"]; fields?: string[] }) {
    super(detail, skill);
  }
}

function buildUnit(value: unknown, outline: Outline, index: number): ResearchCandidateUnitTemplate | LessonIssue {
  const parsed = lessonSchema.safeParse(value);
  if (!parsed.success) {
    // Never forward rejected values or arbitrary object keys to logs or the next prompt.
    const fields = Object.keys(lessonSchema.shape).filter(field => parsed.error.issues.some(i => i.path[0] === field));
    return { reason: "lesson-format", fields };
  }
  const lesson = parsed.data;
  const linked = outline.resources.filter(r => r.skillIds.includes(lesson.skillId));
  const primary = linked.find(r => r.id === lesson.primaryResourceId && r.purpose === "primary");
  const alternatives = linked.filter(r => r.purpose === "alternative" && r.cost === "free");
  if (!primary || (primary.cost !== "free" && !alternatives.length)) return { reason: "lesson-resource" };
  const id = "unit-" + (index + 1) + "-" + lesson.kind;
  const steps = lesson.steps.map((s, i) => ({ ...s, id: id + "-step-" + (i + 1) }));
  const blocks = checkpoints(id, steps);
  if (!blocks) return { reason: "lesson-timing" };
  return { ...lesson, id, steps, checkpoints: blocks, estimatedMinutes: minutes(steps),
    alternativeResourceIds: alternatives.slice(0, 8).map(r => r.id),
    completionCriteria: [...new Set(lesson.completionCriteria)], rubric: [...new Set(lesson.rubric)] };
}

// Recognizable work may have invalid secondary fields or timing. An echoed
// slot, unknown course or empty response cannot justify a full correction.
const groundedLesson = lessonSchema.pick({
  title: true, objective: true, steps: true, proofRequirement: true, primaryResourceId: true,
}).strip();

export async function authorUnits(outline: Outline,
  generate: (slots: Slot[], corrections: Correction[] | undefined, futureSlots: number) => Promise<string>,
  plan: (counts: { expected: number; accepted: number; matched: number }) => boolean): Promise<ResearchCandidateUnitTemplate[]> {
  const all = outline.skills.flatMap(skill => (["learn", "calibrate", "reinforce"] as const)
    .map(kind => ({ skillId: skill.id, kind })));
  if (all.length > LESSON_BATCH_SIZE * MAX_LESSON_BATCHES) throw new DraftError("incomplete");
  const indices = new Map(all.map((slot, index) => [key(slot), index]));
  const accepted = new Map<string, ResearchCandidateUnitTemplate>();
  const issues = new Map<string, LessonIssue>();
  const matched = new Set<string>();
  const grounded = new Set<string>();
  async function fill(slots: Slot[], futureSlots: number, corrections?: Correction[]) {
    const pending = new Set(slots.map(key));
    function reject(issue: LessonIssue, slot?: Slot): never {
      const name = slot && outline.skills.find(skill => skill.id === slot.skillId)?.name;
      throw new LessonError(issue.reason, name, { accepted: accepted.size, expected: all.length,
        requested: slots.length, kind: slot?.kind, fields: issue.fields });
    }
    const content = await generate(slots, corrections, futureSlots);
    let units: unknown[];
    try { ({ units } = parseDraft(content, envelope, "units")); }
    catch (error) {
      // A broken first-pass envelope can be treated as one missing batch.
      // Never retry rejected safety checks or a malformed correction.
      if (corrections || all.length === slots.length
        || !(error instanceof SyntaxError || error instanceof DraftSchemaError)) throw error;
      for (const slot of slots) issues.set(key(slot), { reason: "lesson-format" });
      return;
    }
    for (const raw of units) {
      const slot = slotSchema.strip().safeParse(raw);
      if (!slot.success) {
        if (corrections) reject({ reason: "lesson-slot" });
        continue;
      }
      const identity = key(slot.data);
      // Ignore unknown or already accepted slots on the first pass. Nothing
      // from them is forwarded. Each real slot can enter at most one patch.
      if (!pending.has(identity)) {
        if (corrections) reject({ reason: "lesson-slot" });
        continue;
      }
      if (!corrections) matched.add(identity);
      const result = buildUnit(raw, outline, indices.get(identity)!);
      if ("reason" in result) {
        if (corrections) reject(result, slot.data);
        const evidence = groundedLesson.safeParse(raw);
        if (evidence.success && primaryIds(outline, slot.data.skillId).includes(evidence.data.primaryResourceId)) {
          grounded.add(identity);
        }
        issues.set(identity, result);
      } else {
        accepted.set(identity, result);
        pending.delete(identity);
      }
    }
    if (corrections && pending.size) reject({ reason: "lesson-missing" }, slots.find(slot => pending.has(key(slot))));
  }
  for (let i = 0; i < all.length; i += LESSON_BATCH_SIZE) {
    const batch = all.slice(i, i + LESSON_BATCH_SIZE);
    await fill(batch, all.length - i - batch.length);
  }
  const missing = all.filter(slot => !accepted.has(key(slot)));
  const fits = plan({ expected: all.length, accepted: accepted.size, matched: matched.size });
  if (!fits || (!accepted.size && grounded.size !== all.length)) throw new DraftError("incomplete");
  // Freeze the gaps before correcting. No patch can overwrite an accepted
  // lesson, include another batch's activity or request an activity twice.
  for (let i = 0; i < missing.length; i += LESSON_BATCH_SIZE) {
    const slots = missing.slice(i, i + LESSON_BATCH_SIZE);
    await fill(slots, missing.length - i - slots.length, slots.map(slot => ({
      ...slot, ...(issues.get(key(slot)) ?? { reason: "lesson-missing" as const }),
      allowedPrimaryIds: primaryIds(outline, slot.skillId),
    })));
  }
  return all.map(slot => accepted.get(key(slot))!);
}
