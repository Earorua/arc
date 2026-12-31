import { z } from "zod";
import { LESSON_BATCH_SIZE, MAX_LESSON_BATCHES, lessonBatchSize, splitPractice } from "./lesson-planning";
import { lessonFields, type ActivityCounts } from "./search-signals";
import { researchCandidateResourceSchema, researchCandidateSchema, researchCandidateUnitStepSchema,
  researchCandidateUnitTemplateSchema, type ProviderCitationAnnotation, type ResearchCandidate, type ResearchLessonFailure,
  type ResearchCandidateUnitTemplate } from "../../contracts/research";
import { deterministicId } from "../../lib/planning/fingerprint";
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
export { MAX_LESSON_BATCHES, LESSON_BATCH_SIZE };

export function outlineRequestSchema(sources?: Sources) {
  const ref = sources ? z.enum(sources.map(s => s.id)) : researchCandidateResourceSchema.shape.id;
  const resourceLimit = Math.min(sources?.length ?? 50, 50);
  return researchCandidateSchema.pick({ role: true, prerequisiteEdges: true, stages: true }).extend({
    skills: researchCandidateSchema.shape.skills.element.extend({
      resourceIds: z.array(ref).max(Math.min(resourceLimit, 32)),
    }).array().min(1).max(MAX_LESSON_BATCHES * LESSON_BATCH_SIZE / 3),
    resources: z.array(researchCandidateResourceSchema.omit({ url: true, provider: true, skillIds: true })
      .extend({ id: ref })).max(resourceLimit),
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
  .extend({ minutes: z.number().int().min(1).max(480) })).min(1).max(12) });
const envelope = z.object({ units: z.union([z.array(z.unknown()).max(192), z.record(z.string(), z.unknown())]) }).strict();
const slotSchema = lessonSchema.pick({ skillId: true, kind: true });
type Slot = z.infer<typeof slotSchema>;
type Outline = Omit<ResearchCandidate, "unitTemplates">;

export class DraftError extends Error {
  constructor(readonly reason: "no-sources" | "citation" | "authority" | "graph"
    | "missing-primary" | "outline-repair" | "supplement-unconfirmed"
    | "unverified-free-access" | "missing-free-alternative"
    | "incomplete" | ResearchLessonFailure, readonly skill?: string) { super("Research draft rejected"); }
}

function restrictedUrls(annotations: ProviderCitationAnnotation[]) {
  return new Set(annotations.filter(a => hasConditionalFreeOffer(a.title)).map(a => canonicalizePublicCitationUrl(a.url)));
}

export function teachingSources(sources: Sources, annotations: ProviderCitationAnnotation[]) {
  const limited = restrictedUrls(annotations);
  return sources.filter(s => s.kind !== "official-reference" && !limited.has(s.url));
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

// Only the model's internal graph labels can be normalized. Resolve every
// reference by its exact declared spelling before assigning a safe ID.
// External course IDs are evidence and must pass through unchanged.
const localLabel = /^[\p{L}\p{N}]+(?:[ _-][\p{L}\p{N}]+)*$/u;
function localId(value: unknown, prefix: string): string | undefined {
  if (typeof value !== "string" || value.length > 256 || !localLabel.test(value)) return;
  const slug = value.toLowerCase().replace(/[ _]/g, "-");
  return /^[a-z0-9-]+$/.test(slug) ? slug : deterministicId(prefix, value);
}

function aliases(item: unknown, fields: readonly string[]) {
  if (!isRecord(item)) return item;
  const normalized = { ...item };
  for (const field of fields) {
    const snake = field.replace(/[A-Z]/g, c => "_" + c.toLowerCase());
    if (!Object.hasOwn(item, snake)) continue;
    if (Object.hasOwn(item, field)) return item;
    normalized[field] = item[snake];
    delete normalized[snake];
  }
  return normalized;
}

function normalizeGraph(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.skills) || !Array.isArray(value.stages)
    || !Array.isArray(value.resources) || !Array.isArray(value.prerequisiteEdges)) return value;
  const ids = new Map<string, string>();
  const skills = value.skills.map(raw => {
    const skill = aliases(raw, ["masteryCriteria", "resourceIds"]);
    if (!isRecord(skill) || typeof skill.id !== "string") return skill;
    const id = localId(skill.id, "skill");
    if (!id) return skill;
    ids.set(skill.id, id);
    return { ...skill, id };
  });
  // Unknown references must never match a newly assigned ID by coincidence.
  const exact = (ref: unknown) => typeof ref === "string" ? ids.get(ref) : undefined;
  const stages = value.stages.map(raw => {
    const stage = aliases(raw, ["skillIds"]);
    if (!isRecord(stage) || !Array.isArray(stage.skillIds)) return stage;
    return { ...stage, id: localId(stage.id, "stage") ?? stage.id, skillIds: stage.skillIds.map(exact) };
  });
  const prerequisiteEdges = value.prerequisiteEdges.map(raw => {
    const edge = aliases(raw, ["skillId", "prerequisiteSkillId"]);
    if (!isRecord(edge)) return edge;
    return { ...edge, skillId: exact(edge.skillId), prerequisiteSkillId: exact(edge.prerequisiteSkillId) };
  });
  const resources = value.resources.map(r => aliases(r, ["estimatedMinutes", "sourceTier"]));
  const role = isRecord(value.role) ? { ...value.role, id: localId(value.role.id, "role") ?? value.role.id } : value.role;
  return { ...value, role, skills, stages, prerequisiteEdges, resources };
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

// JSON.parse keeps only the last occurrence of a duplicate. Once syntax and
// size checks have passed, reject ambiguous object members, including escapes.
function checkUniqueMembers(json: string) {
  const stack: Set<string>[] = [];
  for (const token of json.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (token[0] === "{") stack.push(new Set());
    else if (token[0] === "}") stack.pop();
    else if (stack.length) {
      let end = token.index + token[0].length;
      while (/\s/.test(json.charAt(end))) end++;
      if (json[end] !== ":") continue;
      const name = JSON.parse(token[0]) as string;
      const members = stack[stack.length - 1]!;
      if (members.has(name)) throw new SyntaxError("Ambiguous draft field");
      members.add(name);
    }
  }
}

// Unwrap only a single named envelope. Inspect the entire value first. Never
// select between alternatives, discard siblings, flatten nested skills or invent fields.
function parseDraft<T extends z.ZodType>(content: string, schema: T, kind: "outline" | "units" | "courses"): z.output<T> {
  const json = extractResearchJson(content);
  const raw = readBoundedResearchJson(JSON.parse(json));
  checkUniqueMembers(json);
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
  if (kind === "outline") value = normalizeGraph(normalizeOutlineFields(value));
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

// An unused citation may still need an explicit mapping. It may enter
// the source audit with no backlinks, but cannot enter a published package
// until the normal resource schema accepts its verified skill links.
const draftResource = researchCandidateResourceSchema.extend({
  skillIds: z.array(researchCandidateResourceSchema.shape.skillIds.element).max(64),
});

function checkOutline(draft: Draft, sources: Sources, annotations: ProviderCitationAnnotation[], observedAt: string) {
  const byId = new Map(sources.map(item => [item.id, item]));
  const proposed = draft.skills.map(s => ({ ...s, resourceIds: [...new Set(s.resourceIds)] }));
  const resolved = draft.resources.map(resource => {
    const source = byId.get(resource.id);
    if (!source) throw new DraftError("citation");
    const skillIds = proposed.filter(s => s.resourceIds.includes(resource.id)).map(s => s.id);
    return draftResource.parse({ ...resource, provider: source.publisher, url: source.url, skillIds });
  });
  // Resolve and audit every proposed source first, including duplicate citation
  // titles. Only access issues can be recovered by removing redundant links.
  const audit = auditResearchSources({ ...draft, resources: resolved, evidence: [], unitTemplates: [] }, annotations, observedAt);
  if (audit.unverifiedSourceAuthority) throw new DraftError("authority");
  // Conditional access remains conditional even when a course is labelled
  // as a guide. Check all canonical duplicates before accepting a free link.
  const restricted = restrictedUrls(annotations);
  const denied = new Set(audit.unverifiedFreeResourceIds);
  for (const r of resolved) {
    if (r.cost === "free" && (restricted.has(r.url) || hasConditionalFreeOffer(r.title))) denied.add(r.id);
  }
  const { skills, resources, accessGaps } = filterAccess(proposed, resolved, denied);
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
type RepairInputs = { skills: Gap[]; sources: Sources; notes: unknown; fixedResources?: Draft["resources"] };
type RepairCallbacks = {
  initial?: (covered: boolean) => void;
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
    const fixed = draft.resources.find(r => r.id === resource.id);
    if (fixed && allowed.has(resource.id) && JSON.stringify(courseSchema.parse(fixed)) !== JSON.stringify(resource)) {
      throw new DraftError("outline-repair");
    }
    const previous = added.get(resource.id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(resource)) throw new DraftError("outline-repair");
    if (!skill || !allowed.has(resource.id)
      || hasConditionalFreeOffer(resource.title)
      || (resource.cost !== "free" && !draft.resources.some(r => skill.resourceIds.includes(r.id)
        && r.purpose === "alternative" && r.cost === "free"))) continue;
    links.set(skillId, resource.id);
    if (!fixed) added.set(resource.id, resource);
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
  const parsed = parseDraft(content, outlineSchema, "outline");
  // Deduplicate identical declarations only after strict parsing. A skill
  // assigned to distinct stages, a repeated ID or a cycle is still invalid.
  const edges = new Map(parsed.prerequisiteEdges.map(e => [e.skillId + "/" + e.prerequisiteSkillId, e]));
  let draft = { ...parsed, prerequisiteEdges: [...edges.values()],
    stages: parsed.stages.map(s => ({ ...s, skillIds: [...new Set(s.skillIds)] })) };
  let annotations = citations;
  let sources = original;
  let checked = checkOutline(draft, sources, annotations, observedAt);
  repair.initial?.(!checked.gaps.length);
  const targets = () => checked.gaps.map(({ id, name, masteryCriteria, resourceIds }) => ({
    id, name, masteryCriteria, hasFreeAlternative: checked.outline.resources.some(r =>
      resourceIds.includes(r.id) && r.purpose === "alternative" && r.cost === "free"),
  }));
  async function fill(options: Sources, evidence: unknown, allowEmpty = false) {
    // Keep linked resources locked even if access filtering excluded them.
    // Only a cited, previously unassigned teaching resource can be matched
    // again, and the original metadata must be repeated exactly.
    const linked = new Set(draft.skills.flatMap(s => s.resourceIds));
    const fixedResources: Draft["resources"] = [];
    const available = teachingSources(options, annotations).filter(s => {
      if (linked.has(s.id)) return false;
      const fixed = draft.resources.find(r => r.id === s.id);
      if (!fixed) return draft.resources.length < 50;
      if (!courseSchema.safeParse(fixed).success || hasConditionalFreeOffer(fixed.title)) return false;
      fixedResources.push(fixed);
      return true;
    });
    if (!available.length) return;
    const patch = await repair.choose({ skills: targets(), sources: available, notes: evidence,
      ...(fixedResources.length && { fixedResources }) });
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

// Bind identity on the server after the source audit. Use the outline's
// course order for equally suitable primary materials. Never promote a link.
export type Assignment = Slot & { key: string; primaryResourceId: string };
function assign(outline: Outline, slot: Slot, index: number): Assignment {
  const allowed = primaryIds(outline, slot.skillId);
  const skill = outline.skills.find(s => s.id === slot.skillId)!;
  const courses = skill.resourceIds.filter(id => allowed.includes(id))
    .map(id => outline.resources.find(r => r.id === id)!);
  const rank = (r: typeof courses[number]) => (r.cost === "free" ? 0 : 4)
    + (r.format === "course" || r.format === "practice" ? 0 : 2)
    + (r.sourceTier === "primary" || r.sourceTier === "institutional" ? 0 : 1);
  const preference = (r: typeof courses[number]) => {
    const source = lookupLearningPublisher(r.url);
    if (source?.kind === "official-reference") return 2;
    return source?.publisherCountry === "US" ? 0 : 1;
  };
  const primary = courses.sort((a, b) => rank(a) - rank(b) || preference(a) - preference(b))[0];
  if (!primary) throw new DraftError("missing-primary", skill.name);
  return { ...slot, key: "activity_" + String(index + 1).padStart(2, "0"), primaryResourceId: primary.id };
}

const activitySchema = lessonSchema.omit({ skillId: true, kind: true, primaryResourceId: true });
export const workedExample = activitySchema.parse({
  title: "Reconcile a supply log", objective: "Identify why the closing count differs from the ledger.",
  whyNow: "A verified starting count is needed before ordering supplies.",
  steps: [{ label: "Total deliveries and withdrawals from a sample ledger", minutes: 20 },
    { label: "Reconcile the count and annotate a discrepancy", minutes: 15 }],
  buildTask: "Prepare a reconciliation sheet with the opening count and each change.",
  completionCriteria: ["The closing balance can be reproduced from the sheet."],
  proofRequirement: "Submit the annotated supply ledger with a balance formula.",
  rubric: ["Every difference is traced to a dated transaction or marked unresolved."],
});

export function lessonRequestSchema(assignments: Assignment[]) {
  const properties = Object.fromEntries(assignments.map(a => [a.key, activitySchema]));
  return z.object({ units: z.object(properties).strict() }).strict();
}

const fieldAliases = new Map(Object.keys(lessonSchema.shape).map(k => [k.toLowerCase(), k]));
const spelling = (key: string) => /^[a-zA-Z]+(?:[_-][a-zA-Z]+)*$/.test(key)
  ? fieldAliases.get(key.replace(/[_-]/g, "").toLowerCase()) : undefined;
const canonicalKey = (k: string) => /^activity[-_]\d{2}$/i.test(k) ? k.toLowerCase().replace("-", "_") : k;

function normalizedFields(raw: unknown) {
  if (!isRecord(raw)) return { value: raw, adjusted: false };
  const value: Record<string, unknown> = Object.create(null);
  let adjusted = false;
  for (const [name, input] of Object.entries(raw)) {
    const field = spelling(name);
    if (!field || Object.hasOwn(value, field)) return { value: raw, adjusted: false };
    if (field !== name) adjusted = true;
    // A single supplied criterion carries the same text in a one-item list.
    // Never split prose into inferred criteria or synthesize missing evidence.
    if ((field === "rubric" || field === "completionCriteria") && typeof input === "string") {
      adjusted = true;
      value[field] = [input];
      continue;
    }
    value[field] = input;
    if (!Array.isArray(input)) continue;
    if (field === "steps") value.steps = input.map(step => {
      if (isRecord(step) && typeof step.minutes === "string" && /^[1-9]\d{0,2}$/.test(step.minutes)) {
        adjusted = true;
        return { ...step, minutes: Number(step.minutes) };
      }
      return step;
    });
    if (field === "rubric" || field === "completionCriteria") {
      const unique = [...new Set(input)];
      if (unique.length !== input.length) adjusted = true;
      value[field] = unique;
    }
  }
  return { value, adjusted };
}

export class LessonError extends DraftError {
  constructor(readonly detail: ResearchLessonFailure, skill: string | undefined,
    readonly lesson: { accepted: number; expected: number; requested: number; kind?: Slot["kind"]; fields?: string[] }) {
    super(detail, skill);
  }
}

function buildUnit(value: unknown, outline: Outline, index: number, changes: { rescheduled: boolean }): ResearchCandidateUnitTemplate | LessonIssue {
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
  // A copied example is not evidence of work on the requested skill.
  if (lesson.title === workedExample.title || lesson.proofRequirement === workedExample.proofRequirement
    || lesson.buildTask === workedExample.buildTask) return { reason: "lesson-format" };
  const id = "unit-" + (index + 1) + "-" + lesson.kind;
  const numberSteps = (parts: typeof lesson.steps) => parts.map((s, i) => ({ ...s, id: id + "-step-" + (i + 1) }));
  let steps = numberSteps(lesson.steps);
  let blocks = checkpoints(id, steps);
  if (!blocks) {
    const parts = splitPractice(lesson.steps);
    if (!parts) return { reason: "lesson-timing" };
    steps = numberSteps(parts);
    blocks = checkpoints(id, steps);
    if (!blocks) return { reason: "lesson-timing" };
    changes.rescheduled = true;
  }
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
  generate: (slots: Assignment[], corrections: Correction[] | undefined, futureSlots: number) => Promise<string>,
  plan: (counts: { expected: number; accepted: number; matched: number }, activity: ActivityCounts) => boolean,
  remainingTokens: () => number): Promise<ResearchCandidateUnitTemplate[]> {
  const all = outline.skills.flatMap(skill => (["learn", "calibrate", "reinforce"] as const)
    .map(kind => ({ skillId: skill.id, kind })));
  if (all.length > LESSON_BATCH_SIZE * MAX_LESSON_BATCHES) throw new DraftError("incomplete");
  const indices = new Map(all.map((slot, index) => [key(slot), index]));
  const accepted = new Map<string, ResearchCandidateUnitTemplate>();
  const issues = new Map<string, LessonIssue>();
  const matched = new Set<string>();
  const grounded = new Set<string>();
  const assigned = all.map((slot, i) => assign(outline, slot, i));
  const stats: ActivityCounts = { adjusted: 0, rescheduled: 0, format: 0, resource: 0, missing: 0, timing: 0, fields: {} };
  async function fill(batch: Assignment[], futureSlots: number, corrections?: Correction[]) {
    const pending = new Set(batch.map(key));
    function reject(issue: LessonIssue, slot?: Slot): never {
      const name = slot && outline.skills.find(skill => skill.id === slot.skillId)?.name;
      throw new LessonError(issue.reason, name, { accepted: accepted.size, expected: all.length,
        requested: batch.length, kind: slot?.kind, fields: issue.fields });
    }
    const content = await generate(batch, corrections, futureSlots);
    let units: z.infer<typeof envelope>["units"];
    try { ({ units } = parseDraft(content, envelope, "units")); }
    catch (error) {
      if (corrections || !(error instanceof SyntaxError || error instanceof DraftSchemaError)) throw error;
      if (all.length === batch.length) {
        plan({ expected: all.length, matched: 0, accepted: 0 }, { ...stats, missing: all.length });
        throw error;
      }
      return;
    }
    function visit(item: unknown, expected?: Assignment, renamed = false) {
      const normalized = normalizedFields(item);
      let raw = normalized.value;
      // A named activity receives server-owned identifiers. Explicit, conflicting
      // metadata is never overwritten. Unkeyed legacy lists need exact identities.
      if (expected) {
        const value = isRecord(raw) ? raw : {};
        const identity = key(expected);
        const mismatched = (["kind", "skillId", "primaryResourceId"] as const)
          .find(k => Object.hasOwn(value, k) && value[k] !== expected[k]);
        if (mismatched) {
          const issue: LessonIssue = { reason: mismatched === "primaryResourceId" ? "lesson-resource" : "lesson-slot" };
          if (corrections) reject(issue, expected);
          if (issue.reason === "lesson-resource") {
            matched.add(identity);
            issues.set(identity, issue);
          }
          return;
        }
        if (["skillId", "kind", "primaryResourceId"].some(k => Object.hasOwn(value, k))) renamed = true;
        raw = { ...value, skillId: expected.skillId, kind: expected.kind, primaryResourceId: expected.primaryResourceId };
      }
      const slot = slotSchema.strip().safeParse(raw);
      const identity = slot.success ? key(slot.data) : "";
      if (!slot.success || !pending.has(identity)) {
        if (corrections) reject({ reason: "lesson-slot" });
        return;
      }
      if (!corrections) matched.add(identity);
      const changes = { rescheduled: false };
      const target = assigned[indices.get(identity)!]!;
      const result: ResearchCandidateUnitTemplate | LessonIssue =
        isRecord(raw) && Object.hasOwn(raw, "primaryResourceId") && raw.primaryResourceId !== target.primaryResourceId
          ? { reason: "lesson-resource" } : buildUnit(raw, outline, indices.get(identity)!, changes);
      if ("reason" in result) {
        if (corrections) reject(result, slot.data);
        const evidence = groundedLesson.safeParse(raw);
        if (evidence.success && evidence.data.primaryResourceId === target.primaryResourceId
          && evidence.data.title !== workedExample.title && evidence.data.proofRequirement !== workedExample.proofRequirement
          && isRecord(raw) && raw.buildTask !== workedExample.buildTask) {
          grounded.add(identity);
        }
        issues.set(identity, result);
      } else {
        if (!corrections && (changes.rescheduled || normalized.adjusted || renamed || !expected)) stats.adjusted++;
        if (!corrections && changes.rescheduled) stats.rescheduled++;
        accepted.set(identity, result);
        pending.delete(identity);
      }
    }
    if (Array.isArray(units)) {
      for (const item of units) visit(item);
    } else {
      const items = new Map<string, [unknown, boolean] | null>();
      for (const [id, item] of Object.entries(units)) {
        const normalized = canonicalKey(id);
        if (!batch.some(a => a.key === normalized) || items.has(normalized)) {
          if (corrections) reject({ reason: "lesson-slot" });
          items.set(normalized, null);
          continue;
        }
        items.set(normalized, [item, id !== normalized]);
      }
      for (const task of batch) {
        const entry = items.get(task.key);
        if (entry) visit(entry[0], task, entry[1]);
      }
    }
    if (corrections && pending.size) reject({ reason: "lesson-missing" }, batch.find(s => pending.has(key(s))));
  }
  for (let i = 0, turns = MAX_LESSON_BATCHES; i < all.length; turns--) {
    const size = lessonBatchSize(outline.skills.slice(i / 3), turns, remainingTokens());
    await fill(assigned.slice(i, i + size), all.length - i - size);
    i += size;
  }
  const missing = assigned.filter(slot => !accepted.has(key(slot)));
  for (const slot of missing) {
    const issue = issues.get(key(slot));
    if (!matched.has(key(slot))) stats.missing++;
    else if (issue?.reason === "lesson-resource") stats.resource++;
    else if (issue?.reason === "lesson-timing") stats.timing++;
    else {
      stats.format++;
      for (const f of lessonFields) if (issue?.fields?.includes(f)) stats.fields[f] = (stats.fields[f] ?? 0) + 1;
    }
  }
  const fits = plan({ expected: all.length, accepted: accepted.size, matched: matched.size }, stats);
  if (!fits || (!accepted.size && grounded.size !== all.length)) throw new DraftError("incomplete");
  // Freeze the gaps before correcting. No patch can overwrite an accepted
  // lesson, include another batch's activity or request an activity twice.
  for (let i = 0; i < missing.length; i += LESSON_BATCH_SIZE) {
    const slots = missing.slice(i, i + LESSON_BATCH_SIZE);
    await fill(slots, missing.length - i - slots.length, slots.map(slot => ({
      skillId: slot.skillId, kind: slot.kind, ...(issues.get(key(slot)) ?? { reason: "lesson-missing" as const }),
      allowedPrimaryIds: [slot.primaryResourceId],
    })));
  }
  return all.map(slot => accepted.get(key(slot))!);
}
