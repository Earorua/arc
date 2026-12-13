import { materialSelfAssessmentAdoptionSchema, VERBATIM_MATERIAL_REVIEW_PROJECTION, type ConfirmedMaterialItem } from "../../contracts/documents";
import type { RoleBlueprint } from "../../contracts/intelligence";
import type { UnitRegistry, SkillSelfLevel } from "../../contracts/planning";
import { validateUnitRegistry } from "../planning/registry-validation";
import { createContextualSkillMatcher } from "./contextual-skill-mapping";
import { isContextualTestingObject } from "./course-relation-scope";
import { isCurrentFlagshipCourseCatalog } from "./course-task-coverage";
import { supportsMaterialExperience } from "./experience-evidence";
import { containsMaterialSkillLabel, normalizeMaterialSkillLabel } from "./skill-labels";
import { findMaterialSkillMention, findVerbatimMaterialSkillMention, groundMaterialSkillMentions } from "./grounded-skill-terms";
export const MATERIAL_MAPPING_VERSION = "2026.12.1" as const;
const aliasVersions = ["2026.11.2", "2026.11.3", "2026.11.4", "2026.11.5", "2026.11.6", "2026.11.7", "2026.11.8", "2026.11.9", MATERIAL_MAPPING_VERSION] as const;
export type MaterialSkillMapping = {
    itemId: string;
    status: "mapped" | "ambiguous" | "uncovered" | "non-learning";
    skillIds: string[];
    labels: string[];
};
export type MaterialTermMapping = {
    itemId: string;
    term: string;
    status: MaterialSkillMapping["status"] | "omitted";
    skillIds: string[];
    basis: "literal" | "contextual" | "manual" | null;
};
export type MappingOptions = {
    userMappings?: Record<string, string[]>;
    termMappings?: Record<string, { skillLabel: string; skillIds: string[] }[]>;
    learningIntentItemIds?: readonly string[];
    aliases?: Readonly<{
        version: typeof aliasVersions[number];
        skills: Record<string, string[]>;
    }>;
};
/** Reviewed literal vocabulary for one published catalog; Research never inherits another role's aliases. */
const FLAGSHIP_ALIASES: NonNullable<MappingOptions["aliases"]> = {
    version: MATERIAL_MAPPING_VERSION,
    skills: {
        "web-platform": ["JavaScript", "网页基础", "浏览器基础"],
        typescript: ["类型脚本"],
        react: ["React.js", "ReactJS"],
        "design-systems": ["design system", "设计系统", "无障碍设计", "WAI-ARIA"],
        "http-apis": ["REST API", "RESTful API", "接口设计", "HTTP接口"],
        "edge-runtime": ["Cloudflare Workers", "边缘运行时", "边缘计算"],
        sql: ["SQLite", "PostgreSQL", "MySQL", "关系数据库", "关系型数据库"],
        "object-storage": ["对象存储", "Cloudflare R2", "Amazon S3"],
        testing: [],
        security: ["应用安全", "OWASP", "访问控制"],
        "cloud-delivery": ["持续部署", "持续交付", "CI/CD"],
        observability: ["可观测性"],
        "llm-contracts": ["结构化模型输出", "结构化大模型输出", "LLM schema"],
        retrieval: ["RAG", "检索增强生成", "证据检索"],
        "product-thinking": ["产品思维"],
        "proof-of-work": ["作品证据", "作品集证明"],
    }
};
type MaterialExperienceTarget = Parameters<typeof supportsMaterialExperience>[0]["target"];
type ResolvedMaterialTerm = MaterialTermMapping & {
    labels: string[];
    practiceEvidence: ReadonlyMap<string, readonly MaterialExperienceTarget[]>;
};

function resolveMaterialTerms(items: readonly ConfirmedMaterialItem[], blueprint: RoleBlueprint, registry: UnitRegistry, options: MappingOptions): ResolvedMaterialTerm[] {
    const valid = blueprint.status === "ready" && validateUnitRegistry(registry, blueprint).valid;
    const matchContextual = createContextualSkillMatcher(blueprint, registry);
    const aliases = options.aliases ?? (blueprint.id === "ai-native-full-stack-engineer" && blueprint.version === "2026.08.1" ? FLAGSHIP_ALIASES : undefined);
    const reviewed = aliases && aliasVersions.includes(aliases.version) ? aliases.skills : {};
    const vocabulary = blueprint.skills.map(skill => ({ id: skill.id, name: skill.name, words: [
        skill.id, skill.name, ...(reviewed[skill.id] ?? [])
    ] }));
    return items.flatMap((item): ResolvedMaterialTerm[] => {
        if (item.kind === "constraint" && !options.learningIntentItemIds?.includes(item.id)) {
            return (item.skillLabels ?? [item.text]).map(term => ({
                itemId: item.id, term, status: "non-learning", skillIds: [], basis: null, labels: [], practiceEvidence: new Map(),
            }));
        }
        const manual = options.userMappings && Object.hasOwn(options.userMappings, item.id) ? options.userMappings[item.id] : undefined;
        const termMappings = options.termMappings && Object.hasOwn(options.termMappings, item.id) ? options.termMappings[item.id] : undefined;
        // A present list is the user's reviewed vocabulary, including an intentionally empty list.
        // Manual and older facts have only their confirmed text.
        const terms = manual ? [item.text] : item.skillLabels ?? [item.text];
        return terms.map((term): ResolvedMaterialTerm => {
            // Exact retained-label membership is intentional. Deleted and legacy terms cannot be restored by an override.
            const termMapping = !manual && item.skillLabels ? termMappings?.find(mapping => mapping.skillLabel === term) : undefined;
            if (termMapping && termMapping.skillIds.length === 0) return {
                itemId: item.id, term, status: "omitted", skillIds: [], basis: "manual", labels: [], practiceEvidence: new Map(),
            };
            const selected = manual ?? termMapping?.skillIds;
            // An administrative responsibility is not a learning capability. Keep
            // mixed phrases intact so an unknown responsibility cannot disappear.
            if (!selected && /^(?:taking )?meeting notes$/u.test(normalizeMaterialSkillLabel(term))
              && findMaterialSkillMention(item.text, term) !== null) return {
                itemId: item.id, term, status: "non-learning", skillIds: [], basis: null, labels: [], practiceEvidence: new Map(),
            };
            const verbatim = item.skillLabelProjection === VERBATIM_MATERIAL_REVIEW_PROJECTION && item.skillLabels !== undefined;
            const termTarget: MaterialExperienceTarget = { kind: "terms", terms: [term], verbatim };
            const practiceEvidence = new Map<string, MaterialExperienceTarget[]>();
            let matches = vocabulary.filter(skill => {
                if (selected) {
                    if (!selected.includes(skill.id)) return false;
                    // The public compatibility API retains legacy whole-item choices.
                    // New practice cannot use them to bypass reviewed term membership.
                    practiceEvidence.set(skill.id, manual
                        ? item.skillLabels === undefined ? [{ kind: "confirmed-whole-fact" }] : []
                        : [termTarget]);
                    return true;
                }
                const words = skill.words.filter(word => item.skillLabels
                    ? normalizeMaterialSkillLabel(term) === normalizeMaterialSkillLabel(word)
                    : containsMaterialSkillLabel(term, word));
                if (!words.length) return false;
                // Several vocabulary words may name the same course. Keep each
                // actual source match as alternative evidence for that relation.
                practiceEvidence.set(skill.id, item.skillLabels ? [termTarget] : words.map(word => ({ kind: "terms", terms: [word] })));
                return true;
            });
            if (!selected && !matches.length && valid && verbatim) {
                // Match a reviewed source form only to vocabulary supplied by this catalog.
                // The retained wording remains the public term, override key and practice target.
                const source = findVerbatimMaterialSkillMention(item.text, term);
                const [canonical] = source ? groundMaterialSkillMentions(source, [source]) : [];
                if (canonical && normalizeMaterialSkillLabel(canonical) !== normalizeMaterialSkillLabel(term)) {
                    matches = vocabulary.filter(skill => skill.words.some(word =>
                        normalizeMaterialSkillLabel(word) === normalizeMaterialSkillLabel(canonical)));
                    for (const skill of matches) practiceEvidence.set(skill.id, [termTarget]);
                }
            }
            let basis: MaterialTermMapping["basis"] = selected ? "manual" : valid && matches.length ? "literal" : null;
            let explicitConjunction = false;
            if (!selected && !matches.length && valid && item.skillLabels) {
                const parts = term.split(/\s+(?:and|or)\s+|[和及或]/iu);
                if (parts.length > 1 && parts.length <= 8) {
                    const members = parts.map(part => {
                        // Only a small explicit topic-list grammar may compose courses.
                        // Preserve the original matched word as this relation's target.
                        const label = normalizeMaterialSkillLabel(part.trim()).replace(/^(?:(?:i|we|my colleague|another team) )?(?:(?:have never |never )?used|use|wrote|write|built|build) /u, "");
                        return vocabulary.flatMap(skill => skill.words.filter(word =>
                            (label === normalizeMaterialSkillLabel(word) || label === `${normalizeMaterialSkillLabel(word)} queries`)
                            && findMaterialSkillMention(item.text, word) !== null).map(word => ({ skill, word })));
                    });
                    if (members.every(member => new Set(member.map(value => value.skill.id)).size === 1)) {
                        const ids = new Set(members.flat().map(member => member.skill.id));
                        matches = vocabulary.filter(skill => ids.has(skill.id));
                        for (const skill of matches) practiceEvidence.set(skill.id, members.flat().filter(member => member.skill.id === skill.id)
                            .map(member => ({ kind: "terms", terms: [member.word] })));
                        explicitConjunction = !/\bor\b|或/iu.test(term);
                        basis = "contextual";
                    }
                }
            }
            if (!selected && !matches.length && valid && item.skillLabels) {
                const contextualIds = matchContextual(term, item.text, verbatim);
                matches = vocabulary.filter(skill => contextualIds.includes(skill.id));
                for (const skill of matches) practiceEvidence.set(skill.id, [termTarget]);
                // A language/framework plus its testing task is an explicit
                // composition. Competing interpretations (e.g. form labels) are not.
                explicitConjunction = contextualIds.includes("testing")
                  && (contextualIds.includes("typescript") || contextualIds.includes("react"));
                if (matches.length) basis = "contextual";
            }
            const status = !valid || !matches.length ? "uncovered" : !selected && matches.length > 1 && !explicitConjunction ? "ambiguous" : "mapped";
            // A learner can implement the object somebody else tested. Both an
            // inferred and a chosen testing relation need the learner's own action.
            if (!manual && practiceEvidence.has("testing") && isContextualTestingObject(term)
              && (basis === "contextual" || termMapping && isCurrentFlagshipCourseCatalog(blueprint, registry))) {
                practiceEvidence.set("testing", [{ ...termTarget,
                    matchesScope: scope => matchContextual(term, scope, verbatim).includes("testing") }]);
            }
            return { itemId: item.id, term, status, skillIds: valid ? matches.map(skill => skill.id) : [], basis,
                labels: matches.length && (valid || !item.skillLabels) ? matches.map(skill => skill.name) : [term.slice(0, 100)], practiceEvidence };
        });
    });
}

/** Resolve only confirmed retained terms, preserving their raw wording and the mapping basis. */
export function mapMaterialItemTerms(items: readonly ConfirmedMaterialItem[], blueprint: RoleBlueprint, registry: UnitRegistry, options: MappingOptions = {}): MaterialTermMapping[] {
    return resolveMaterialTerms(items, blueprint, registry, options).map(({ itemId, term, status, skillIds, basis }) => ({
        itemId, term, status, skillIds, basis,
    }));
}

/** Compatibility projection: omitted terms are visible only in the per-term API. */
export function mapMaterialItems(items: readonly ConfirmedMaterialItem[], blueprint: RoleBlueprint, registry: UnitRegistry, options: MappingOptions = {}): MaterialSkillMapping[] {
    const resolved = resolveMaterialTerms(items, blueprint, registry, options);
    return items.flatMap((item): MaterialSkillMapping[] => {
        if (item.kind === "constraint" && !options.learningIntentItemIds?.includes(item.id))
            return [{ itemId: item.id, status: "non-learning", skillIds: [], labels: [] }];
        const groups = new Map<MaterialSkillMapping["status"], MaterialSkillMapping>();
        for (const mapping of resolved.filter(mapping => mapping.itemId === item.id)) {
            if (mapping.status === "omitted") continue;
            const group = groups.get(mapping.status) ?? { itemId: item.id, status: mapping.status, skillIds: [], labels: [] };
            group.skillIds.push(...mapping.skillIds);
            group.labels.push(...mapping.labels);
            groups.set(mapping.status, group);
        }
        return [...groups.values()].map(group => ({ ...group, skillIds: [...new Set(group.skillIds)], labels: [...new Set(group.labels)] }));
    });
}

/** A course match contributes practice only through its own confirmed source evidence. */
export function mapMaterialPracticeSkills(items: readonly ConfirmedMaterialItem[], blueprint: RoleBlueprint, registry: UnitRegistry, options: MappingOptions = {}): { itemId: string; skillId: string }[] {
    const byId = new Map(items.map(item => [item.id, item]));
    const seen = new Map<string, Set<string>>();
    const practices: { itemId: string; skillId: string }[] = [];
    for (const relation of resolveMaterialTerms(items, blueprint, registry, options)) {
        if (relation.status !== "mapped") continue;
        const item = byId.get(relation.itemId)!;
        if (item.kind !== "experience" && item.kind !== "skill-claim") continue;
        const skills = seen.get(item.id) ?? new Set<string>();
        for (const skillId of relation.skillIds) {
            if (skills.has(skillId) || !relation.practiceEvidence.get(skillId)?.some(target =>
                supportsMaterialExperience({ kind: item.kind, text: item.text, target }))) continue;
            practices.push({ itemId: item.id, skillId });
            skills.add(skillId);
        }
        seen.set(item.id, skills);
    }
    return practices;
}
/** Called only by a separate, explicit user adoption action; fact confirmation never calls this. */
export function adoptMaterialSelfAssessments(existing: Record<string, SkillSelfLevel>, adoption: unknown, blueprint: RoleBlueprint): Record<string, SkillSelfLevel> {
    if (adoption === null)
        return { ...existing };
    const parsed = materialSelfAssessmentAdoptionSchema.parse(adoption), next = { ...existing };
    for (const decision of parsed.decisions) {
        if (!blueprint.skills.some(skill => skill.id === decision.skillId))
            throw new Error("UNKNOWN_SKILL");
        next[decision.skillId] = decision.level;
    }
    return next;
}
