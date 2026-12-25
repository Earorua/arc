import { MAX_MATERIAL_SKILL_LABELS_PER_ITEM, type DocumentCandidate } from "../../app/contracts/documents";
import { findVerbatimMaterialSkillMention } from "../../app/lib/materials/grounded-skill-terms";

type Role = DocumentCandidate["kind"];

// Keep the full action and its qualifications in the fact. For review chips
// expose complete technical objects only inside an already grounded nomination.
function topics(kind: Role, label: string, quote: string, multiple: boolean): string[] {
  if (kind === "skill-claim") {
    const contrast = /^(?:the )?difference between an? ([\w+-]+(?: [\w+-]+)?) and an? ([\w+-]+(?: [\w+-]+)?)$/iu.exec(label);
    if (contrast) return contrast.slice(1);
    if (/^explained (?!how |why |that |whether |the |a |an |to )[\w-]+(?: [\w-]+){1,2}$/iu.test(label)
      && !/\b(?:and|or|not|but|nor|with|by|in|for)\b/iu.test(label)) return [label.slice("explained ".length)];
    if (/^独立(?:完成|编写|设计|实现)\p{sc=Han}{2,10}$/u.test(label)) return [label.slice(2)];
  }
  if (kind === "requirement") {
    const tool = /^((?:build|create|prepare|produce) [\w-]+) (?:in|using|with) an? ([\w-]+(?: [\w-]+)? (?:tool|editor|framework|library))$/iu.exec(label);
    if (tool) return tool.slice(1);
    // A modifier can apply to both coordinated nouns, so keep their shared scope.
    if (/^document [\w-]+ [\w-]+ and [\w-]+$/iu.test(label)) return [label.slice("document ".length)];
    const deliverable = /^(?:write|build|create) ((?:[a-z-]+ )?[A-Z]{2,12} [a-z-]+)$/u.exec(label);
    if (deliverable && !/\b(?:and|or|no|not|without|in|for|to)\b/iu.test(label)) return [deliverable[1]!];
    if (/^[a-zA-Z-]+(?: [a-zA-Z-]+){1,3} (?:协作|阅读)$/u.test(label)
      && (label.endsWith("协作") ? multiple : quote.includes(label + "经验"))) return [label.slice(0, -3)];
  }
  if (kind === "requirement" || kind === "experience") {
    const object = /^(?:设计|编写|整理|维护|实现)了?\s+([A-Za-z][\w+#.-]* (?:\p{sc=Han}{2,12}|[\w-]+(?: [\w-]+){0,2}))$/u.exec(label);
    if (object && !/\b(?:and|or|with|not|for|using|in|to)\b|[和及并或]/iu.test(label)) return [object[1]!];
  }
  if (kind === "experience" && multiple && quote.includes(label + "中") && /^[A-Z]{2,12} 练习$/u.test(label)) {
    return [label.slice(0, -3)];
  }
  if (kind === "constraint") {
    const goal = /^(?:理解|了解|掌握) (([A-Z]{2,12}) 的(\p{sc=Han}{2,12}))$/u.exec(label);
    if (goal && !/[及并或与和]/u.test(goal[3]!)) {
      // A specific failure mode can be reviewed separately from its tool.
      return /^.{2,}(?:问题|故障|错误|异常|瓶颈)$/u.test(goal[3]!) ? [goal[2]!, goal[3]!] : [goal[1]!];
    }
  }
  return [label];
}

export function clauseTopics(kind: Role, quote: string, labels: string[]) {
  const result = new Set<string>();
  for (const label of labels) {
    const parts = topics(kind, label, quote, labels.length > 1);
    if (parts.every(part => label.includes(part) && quote.indexOf(part) === quote.lastIndexOf(part)
      && findVerbatimMaterialSkillMention(quote, part) === part)) {
      for (const part of parts) result.add(part);
    } else result.add(label);
  }
  return result.size <= MAX_MATERIAL_SKILL_LABELS_PER_ITEM ? [...result] : labels;
}
