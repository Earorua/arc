import type { DocumentCandidate } from "../../app/contracts/documents";
import { findVerbatimMaterialSkillMention } from "../../app/lib/materials/grounded-skill-terms";
import { maskQuotes } from "../../app/lib/materials/quotation-evidence";
import { supportsMaterialSelfLevelHint } from "../../app/lib/materials/self-assessment-evidence";

type Fact = Pick<DocumentCandidate, "kind" | "source" | "skillLabels" | "requirementLevel" | "selfLevelHint">;

// Keep the task in the quote. Only shorten a grounded nomination if its
// object still names a complete topic and can be located in the same place.
function taskTopic(quote: string, label: string) {
  const topic = label
    .replace(/^把(?!握|控|关|手)\s*(?=[^，,；;。]{1,50}(?:写入|加入|导入|存入|转换为|整理成)\s*\S)/u, "")
    .replace(/^(?:维护|设置)了?\s*(?=[A-Za-z][\w.+#-]*\s+\p{sc=Han}{2,12}$)/u, "");
  if (topic === label || quote.indexOf(topic) !== quote.lastIndexOf(topic)) return label;
  return findVerbatimMaterialSkillMention(quote, topic) ?? label;
}

function taskLabels(quote: string, labels: string[]) {
  const topics = [...new Set(labels.map(label => taskTopic(quote, label)))];
  // Participation in an event sets the scene. Supervision of the subsequent
  // concrete task does not imply a level for the entire event.
  const setting = /^(?:我|本人)?(?:参与|参加)[^，,；;。]{1,80}(?:演练|培训|工作坊)[，,]\s*/u.exec(quote);
  if (!setting || topics.length < 2) return topics;
  const task = quote.slice(setting[0].length);
  const focused = topics.filter(term => !/(?:演练|培训|工作坊)$/u.test(term) || !setting[0].includes(term) || task.includes(term));
  return focused.length && focused.length < topics.length && supportsMaterialSelfLevelHint({
    kind: "experience", text: task, labels: focused, level: "guided", sourceMentions: "verbatim",
  }) ? focused : topics;
}

// A denial of separate work can qualify an explicit statement of knowledge.
// Other negative mentions, including learning goals, remain discoverable.
const denial = /(?:[，,；;]\s*(?:但(?:是)?)?|但(?:是)?)(?:我|本人)?(?:并|尚|还|从|仍)?(?:未(?!来)|没有|不曾)|(?:[,;]\s*(?:but\s+)?|\s+but\s+)(?:I\s+)?(?:(?:have|had|did|was)\s+(?:not|never)|(?:have|had|did|was)n['’]t|never)\s+/iu;
const workAction = /^(?:曾|独立)?(?:负责|开展|进行|执行|完成|实施|操作|参与|做过|部署|配置|管理|设计|开发|编写|使用)|^(?:yet\s+)?(?:independently\s+)?(?:responsible for|configured?|managed?|conduct(?:ed)?|perform(?:ed)?|completed?|deploy(?:ed)?|r[au]n|design(?:ed)?|implement(?:ed)?|used?|write|written)\b/iu;
const additionalScope = /[，,；;？?]|(?:但|并|而且|同时|希望|打算|计划|准备|想要|想学|负责过|也曾|转而|尚未|没有|从未|不曾)|\b(?:and|or|but|while|then|want|would|hope|plan|never|not)\b/iu;

function splitKnowledge(quote: string, labels: string[]) {
  const masked = maskQuotes(quote);
  const separator = denial.exec(masked);
  if (!separator) return undefined;
  const knowledge = quote.slice(0, separator.index).trim(), work = quote.slice(separator.index + separator[0].length).trim();
  const action = workAction.exec(work);
  if (!action || masked !== quote || additionalScope.test(knowledge) || additionalScope.test(work)) return null;
  const excluded = work.slice(action[0].length).trim();
  const positive: string[] = [], negative: string[] = [];
  for (const label of labels) {
    const before = findVerbatimMaterialSkillMention(knowledge, label) !== null;
    const after = findVerbatimMaterialSkillMention(excluded, label) !== null;
    if (before === after) return null;
    (before ? positive : negative).push(label);
  }
  if (!positive.length || !supportsMaterialSelfLevelHint({
    kind: "skill-claim", text: knowledge, labels: positive, level: "conceptual", sourceMentions: "verbatim",
  })) return null;
  return { positive, negative, excluded: excluded.replace(/^(?:a|an|the)\s+/iu, "").replace(/[.。!]$/u, "").trim() };
}

// Do not choose a duplicate by position. The only redundant row we can
// account for is a constraint naming precisely the work excluded by the
// claim's own full quotation. All other duplicate locations remain errors.
export function reconcileVerbatimClaims(items: Fact[]): Fact[] | null {
  const groups = new Map<string, Fact[]>();
  for (const item of items) {
    const key = JSON.stringify([item.source.segmentId, item.source.quote]);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const facts: Fact[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      facts.push(group[0]!);
      continue;
    }
    const claim = group.find(item => item.kind === "skill-claim");
    const limit = group.find(item => item.kind === "constraint");
    if (group.length !== 2 || !claim || !limit || claim.requirementLevel !== null || limit.requirementLevel !== null
      || limit.selfLevelHint !== null || (claim.selfLevelHint !== null && claim.selfLevelHint !== "conceptual")
      || !claim.skillLabels.length || !limit.skillLabels.length) return null;
    const quote = claim.source.quote;
    const labels = [...claim.skillLabels, ...limit.skillLabels];
    if (!labels.every(label => findVerbatimMaterialSkillMention(quote, label))) return null;
    const split = splitKnowledge(quote, labels);
    if (!split || !claim.skillLabels.every(label => split.positive.includes(label))
      || limit.skillLabels.length !== 1 || limit.skillLabels[0] !== split.excluded
      || !split.negative.includes(split.excluded)) return null;
    facts.push(claim);
  }
  return facts;
}

export function verbatimFact(item: Fact, checks: { allGrounded: boolean; resumeAssessment: boolean }): Fact {
  const quote = item.source.quote;
  if (item.kind === "experience") {
    const skillLabels = taskLabels(quote, item.skillLabels);
    const separator = item.selfLevelHint && denial.exec(maskQuotes(quote));
    if (separator) {
      const work = quote.slice(0, separator.index), excluded = quote.slice(separator.index);
      if (!skillLabels.length || skillLabels.some(term => excluded.includes(term))
        || !supportsMaterialSelfLevelHint({ kind: item.kind, text: work, labels: skillLabels, level: item.selfLevelHint, sourceMentions: "verbatim" })) {
        return { ...item, skillLabels, selfLevelHint: null };
      }
    }
    return { ...item, skillLabels };
  }
  if (item.kind !== "skill-claim") return item;
  const split = splitKnowledge(quote, item.skillLabels);
  if (split === undefined) return item;
  if (!split || !checks.allGrounded) return { ...item, selfLevelHint: null };
  // Only fill a missing conceptual suggestion for an explicit model review
  // request on this exact mixed claim. The full statement still has to pass
  // the ordinary hint, review-point and document-wide quotation checks.
  const propose = item.selfLevelHint === null && checks.resumeAssessment && split.negative.length > 0;
  return { ...item, skillLabels: split.positive, selfLevelHint: propose ? "conceptual" : item.selfLevelHint };
}
