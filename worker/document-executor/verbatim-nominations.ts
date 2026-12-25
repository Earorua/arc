import { MAX_MATERIAL_SKILL_LABELS_PER_ITEM, type DocumentCandidate, type DocumentCandidateReviewPoint } from "../../app/contracts/documents";
import { findVerbatimMaterialSkillMention } from "../../app/lib/materials/grounded-skill-terms";
import { instructionalFragmentStart } from "../../app/lib/materials/personal-assertion-scopes";
import { maskQuotes } from "../../app/lib/materials/quotation-evidence";
import { hasPersonalCapabilityQuestion, hasPersonalPracticeNeed, supportsMaterialSelfLevelHint } from "../../app/lib/materials/self-assessment-evidence";

type Fact = Pick<DocumentCandidate, "kind" | "source" | "skillLabels" | "requirementLevel" | "selfLevelHint">;

// Keep the task in the quote. Only shorten a grounded nomination if its
// object still names a complete topic and can be located in the same place.
function taskTopic(quote: string, label: string) {
  const topic = label
    .replace(/^把(?!握|控|关|手)\s*(?=[^，,；;。]{1,50}(?:写入|加入|导入|存入|转换为|整理成)\s*\S)/u, "")
    .replace(/^(?:维护|设置|编写)了?\s*(?=[A-Za-z][\w.+#-]*\s+\p{sc=Han}{2,12}$)/u, "")
    .replace(/^[Bb]uilt\s+(?=[A-Z]{2,12}(?:\s+(?!(?:and|or|with|for|using)\b)[a-z]+){1,3}$)/u, "");
  if (topic === label || quote.indexOf(topic) !== quote.lastIndexOf(topic)) return label;
  return findVerbatimMaterialSkillMention(quote, topic) ?? label;
}

// Each side must be part of the nomination itself. Re-check both against
// the entire quote so that a short term cannot move to another occurrence.
function splitToolAndTask(quote: string, labels: string[]) {
  const topics = new Set<string>();
  for (const label of labels) {
    const match = /^(?:使用|用)\s+([A-Z][\w.+#-]*)\s+((?:清洗|自动化|校验|验证|分析|处理|生成)\p{sc=Han}{1,18})$/u.exec(label)
      ?? /^(?:使用|用)\s+([A-Z][\w.+#-]*)\s+(?:写|编写|实现|开发)[过了]?\s+([a-z-]+(?:\s+[a-z-]+){1,3})$/u.exec(label)
      ?? /^((?:compared|analy[sz]ed|tested|validated|processed|measured)(?:\s+[\w-]+){1,5})\s+using\s+(?:an?\s+)?([A-Z][\w.+#-]+|[a-z]+-test)$/u.exec(label);
    const parts = match?.slice(1);
    if (parts && !additionalScope.test(label) && parts.every(part =>
      quote.indexOf(part) === quote.lastIndexOf(part) && findVerbatimMaterialSkillMention(quote, part))) {
      for (const part of parts) topics.add(part);
    } else topics.add(label);
  }
  return topics.size <= MAX_MATERIAL_SKILL_LABELS_PER_ITEM ? [...topics] : labels;
}

function taskLabels(quote: string, labels: string[]) {
  const topics = splitToolAndTask(quote, [...new Set(labels.map(label => taskTopic(quote, label)))]);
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
const workAction = /^(?:曾|独立)?(?:负责|开展|进行|执行|完成|实施|实现|操作|参与|做过|部署|配置|管理|设计|开发|编写|使用)|^(?:yet\s+)?(?:independently\s+)?(?:responsible for|configured?|managed?|conduct(?:ed)?|perform(?:ed)?|completed?|deploy(?:ed)?|r[au]n|design(?:ed)?|implement(?:ed)?|used?|write|written)\b/iu;
const additionalScope = /[，,；;？?]|(?:但|并|而且|同时|希望|打算|计划|准备|想要|想学|负责过|也曾|转而|尚未|没有|从未|不曾)|\b(?:and|or|but|while|then|want|would|hope|plan|never|not)\b/iu;

// Prefer a stated practice target only when the two nominations exactly
// account for the denied action and the distinct goal. Keep the entire fact.
function practiceTarget(quote: string, labels: string[]) {
  if (labels.length !== 2 || !hasPersonalPracticeNeed(quote, maskQuotes(quote))) return labels;
  const pair = /^I (?:have|had) not (?:yet )?([^,;.!?]+) and (?:(?:do|still|now) )?(?:want|need|would like) (?:more )?practice (?:with|in) ([^,;.!?]+)[.!]?$/iu.exec(quote);
  if (!pair) return labels;
  const action = pair[1]!, goal = pair[2]!;
  if (!labels.includes(action) || !labels.includes(goal) || additionalScope.test(action) || additionalScope.test(goal)
    || action.toLowerCase().includes(goal.toLowerCase()) || goal.toLowerCase().includes(action.toLowerCase())) return labels;
  return [goal];
}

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

// Do not choose a duplicate by position. Both rows must cite the same full
// claim and its single excluded duty. Keep the denial in the user's quote.
export function reconcileVerbatimClaims(items: Fact[], clauseReviews: readonly DocumentCandidateReviewPoint[]): Fact[] | null {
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
      || !claim.skillLabels.length) return null;
    const quote = claim.source.quote;
    const labels = [...claim.skillLabels, ...limit.skillLabels];
    if (!labels.every(label => findVerbatimMaterialSkillMention(quote, label))) return null;
    const split = splitKnowledge(quote, labels);
    if (!split || !claim.skillLabels.every(label => split.positive.includes(label))) return null;
    if (!limit.skillLabels.length) {
      // Without an explicit excluded term, require a reviewed conceptual
      // claim, a single concrete duty, and no overlap between the two.
      if (claim.selfLevelHint !== "conceptual" || !clauseReviews.some(point => point.code === "confirm-self-assessment"
        && point.source.segmentId === claim.source.segmentId && point.source.quote === quote)
        || !/^[\p{L}\p{N}][\p{L}\p{N} .+#-]{1,59}$/u.test(split.excluded)
        || /[或及与和也又]|以及|同时|后来|然后|\b(?:also|plus|except|before|after)\b/iu.test(split.excluded)) return null;
    } else if (limit.skillLabels.length !== 1 || limit.skillLabels[0] !== split.excluded
      || !split.negative.includes(split.excluded)) return null;
    facts.push(claim);
  }
  return facts;
}

// Narrow fallback for an omitted suggestion. Require a personal exercise
// that already warrants review independently of any suggested level.
function guidedExercise(quote: string, labels: string[]) {
  if (!labels.length || maskQuotes(quote) !== quote || additionalScope.test(quote)
    || /\b(?:without|independently|later|planned|instead|before|after|only|colleagues?|teammates?|mentors?|others?|someone|they|we)\b/iu.test(quote)) return false;
  const direct = /^I ((?:wrote|built|implemented|tested|configured|debugged|deployed|created|validated) .+) (?:using|following) (?:a |an |the )?(?:(?:supplied|provided) )?(?:examples?|tutorials?|runbooks?)[.!]?$/iu.exec(quote);
  const fragment = quote.replace(/^I /iu, "");
  const start = instructionalFragmentStart(fragment);
  const task = direct?.[1] ?? (start === null ? undefined : fragment.slice(start).split(/\s+to\s+/iu, 2)[1]);
  // The skill belongs to what was practised, not the instructional material.
  return !!task && labels.every(label => findVerbatimMaterialSkillMention(task, label))
    && hasPersonalCapabilityQuestion(quote, quote, true, true)
    && supportsMaterialSelfLevelHint({ kind: "experience", text: quote, labels, level: "guided", sourceMentions: "verbatim" });
}

// The two nominated spans must account for a single tool and task carried
// out by the speaker. A different actor or activity cannot share this level.
function followedFeedback(quote: string, labels: string[]) {
  if (labels.length !== 2 || maskQuotes(quote) !== quote
    || /\b(?:never|not|no|without|independently|only|instead|before|after|later|others?|someone|myself|they|we|while|but|or)\b/iu.test(quote)) return false;
  const match = /^I used ([\w.+#-]+(?: [\w-]+){0,3}) to ([\w-]+(?: [\w-]+){1,5}), following (?:the )?review notes[.!]?$/iu.exec(quote);
  if (!match) return false;
  const tool = match[1]!, task = match[2]!;
  if (!labels.includes(tool) || !labels.includes(task) || /\b(?:and|to)\b/iu.test(tool)
    || !/^(?:analy[sz]e|check|clean|compare|contrast|filter|join|measure|process|reconcile|test|validate|verify) /iu.test(task)) return false;
  // Permit paired objects only for comparisons. Reject action conjunctions.
  if (/\band\b/iu.test(task) && (!/^(?:compare|contrast|reconcile) [\w-]+ and [\w-]+ [\w-]+$/iu.test(task)
    || / and (?:add|build|check|clean|configure|create|delete|deploy|document|export|filter|load|process|remove|run|test|use|validate|verify|write) /iu.test(task))) return false;
  return hasPersonalCapabilityQuestion(quote, quote, true, true)
    && supportsMaterialSelfLevelHint({ kind: "experience", text: quote, labels, level: "guided", sourceMentions: "verbatim" });
}

function personalLimit(item: Fact) {
  const quote = item.source.quote;
  if (item.selfLevelHint !== null || item.skillLabels.length !== 1 || maskQuotes(quote) !== quote || additionalScope.test(quote)
    || !hasPersonalCapabilityQuestion(quote, quote, true, true)) return false;
  const scope = /^I (?:cannot|can['’]t)(?: yet)? (.+) (?:myself|independently|on my own)[.!]?$/iu.exec(quote);
  return scope?.[1] === item.skillLabels[0];
}

function unresolvedAuthorship(item: Fact) {
  const quote = item.source.quote;
  if (item.skillLabels.length !== 1 || maskQuotes(quote) !== quote) return false;
  const action = /(?:^|[;；])\s*(?:我|本人)是否(?:亲自|独立)?((?:编写|完成|实现|配置|设计|测试|部署)[^，,；;。]{1,60})(?:待确认|未确认|未明确)[。.]?$/u.exec(quote);
  return !!action && action[1] === item.skillLabels[0] && !additionalScope.test(action[1]!)
    && quote.indexOf(action[1]!) === quote.lastIndexOf(action[1]!);
}

export function verbatimFact(item: Fact, checks: {
  allGrounded: boolean; resumeAssessment: boolean; resume: boolean; clauses: boolean; missingInformation: boolean;
}): Fact {
  const quote = item.source.quote;
  if (item.kind === "requirement") return { ...item, skillLabels: splitToolAndTask(quote, item.skillLabels) };
  if (item.kind === "constraint" && checks.allGrounded) {
    if (checks.clauses && checks.resumeAssessment && personalLimit(item)) return { ...item, kind: "skill-claim" };
    if (checks.clauses && checks.resume && checks.missingInformation && unresolvedAuthorship(item)) return { ...item, skillLabels: [] };
    return { ...item, skillLabels: practiceTarget(quote, item.skillLabels) };
  }
  if (item.kind === "experience") {
    const skillLabels = taskLabels(quote, item.skillLabels);
    if (checks.resume && checks.allGrounded && item.selfLevelHint === null
      && (guidedExercise(quote, item.skillLabels) || (checks.clauses && followedFeedback(quote, item.skillLabels)))) {
      return { ...item, skillLabels, selfLevelHint: "guided" };
    }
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
  // A separately denied duty need not itself be nominated as a skill.
  const propose = item.selfLevelHint === null && checks.resumeAssessment && split.excluded.length > 0;
  return { ...item, skillLabels: split.positive, selfLevelHint: propose ? "conceptual" : item.selfLevelHint };
}
