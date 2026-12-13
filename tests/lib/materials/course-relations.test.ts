import { describe, expect, it } from "vitest";
import { VERBATIM_MATERIAL_REVIEW_PROJECTION, type ConfirmedMaterialItem } from "../../../app/contracts/documents";
import { flagshipBlueprint } from "../../../app/data/flagship-blueprint";
import { flagshipUnitRegistry } from "../../../app/data/flagship-unit-registry";
import { createCourseTaskCoverageEvaluator } from "../../../app/lib/materials/course-task-coverage";
import { confirmationItemsForReview } from "../../../app/lib/materials/skill-labels";
import { mapMaterialItemTerms, mapMaterialPracticeSkills } from "../../../app/lib/materials/skill-mapper";

const evaluate = createCourseTaskCoverageEvaluator(flagshipBlueprint, flagshipUnitRegistry);
function confirmedExperience(text: string, skillLabels: string[]) {
  return confirmationItemsForReview({ reviewProjection: VERBATIM_MATERIAL_REVIEW_PROJECTION, items: [{
    id: "fact", kind: "experience", origin: "extracted", text, skillLabels, requirementLevel: null,
    sourceRef: { documentId: "doc", documentVersionId: "version", textVersionId: "text", start: 0, end: text.length },
  }] })[0]!;
}

function relation(text: string, term: string, otherTerms: string[] = []) {
  const item: ConfirmedMaterialItem = { id: "fact", kind: "experience", origin: "user", sourceRef: null,
    requirementLevel: null, text, skillLabels: [term, ...otherTerms] };
  const detail = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry)[0]!;
  return { item, detail, coverage: evaluate(detail, item) };
}

describe("bounded current-course relations", () => {
  it.each([
    ["按评审反馈修复键盘焦点顺序。", "修复键盘焦点顺序"],
    ["与设计师协作拆分按钮状态，交付组件说明。", "拆分按钮状态"],
    ["与设计师协作拆分按钮状态，交付组件说明。", "交付组件说明"],
    ["我检查键盘焦点顺序。", "检查键盘焦点顺序"],
    ["我定义按钮状态。", "定义按钮状态"],
    ["我编写组件说明。", "编写组件说明"],
  ])("matches a retained action and object to the taught keyboard task: %s / %s", (text, term) => {
    const item = confirmedExperience(text, [term]);
    const [detail] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect(detail).toEqual({ itemId: item.id, term, status: "mapped", skillIds: ["design-systems"], basis: "contextual" });
    expect(evaluate(detail!, item)).toEqual({ status: "full", support: ["component-keyboard"], remaining: null });
  });

  it.each(["WCAG 的表单标签说明", "表单标签说明", "WCAG 关于表单标签"])(
    "leaves both taught parts of the attached %s unresolved", term => {
      const text = term.startsWith("WCAG 关于") ? "读过 WCAG 关于表单标签的说明。" : "读过 WCAG 的表单标签说明，未进行审计。";
      const item = confirmedExperience(text, [term]);
      const [detail] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
      expect(detail).toMatchObject({ term, status: "ambiguous", skillIds: ["web-platform", "design-systems"], basis: "contextual" });
      expect(evaluate(detail!, item)).toMatchObject({ status: "partial", support: ["semantic-form", "component-audit"] });
      expect(mapMaterialPracticeSkills([item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
    });

  it.each([
    ["我未修复键盘焦点顺序。", "修复键盘焦点顺序"],
    ["我没有交付组件说明。", "交付组件说明"],
    ["我尚未独立拆分按钮状态。", "拆分按钮状态"],
    ["我没有读过 WCAG 的表单标签说明。", "WCAG 的表单标签说明"],
    ["查阅了 WCAG，但表单标签说明由其他人撰写。", "表单标签说明"],
    ["阅读过 WCAG 的无障碍审计报告。", "WCAG 的无障碍审计报告"],
    ["我修复键盘焦点顺序。", "修复键盘焦点"],
  ])("does not infer a UI task from unsupported context: %s", (text, term) => {
    const item = confirmedExperience(text, [term]);
    const [detail] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect(detail).toMatchObject({ status: "uncovered", skillIds: [] });
    expect(evaluate(detail!, item).status).toBe("none");
    expect(mapMaterialPracticeSkills([item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
  });

  it("keeps extra work outside full coverage and respects removing the suggested relation", () => {
    const term = "修复键盘焦点顺序";
    const item = confirmedExperience("我修复键盘焦点顺序并审核所有图像。", [term]);
    const [mapped] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect(evaluate(mapped!, item)).toMatchObject({ status: "partial", support: ["component-keyboard"] });
    const options = { termMappings: { fact: [{ skillLabel: term, skillIds: [] }] } };
    const [omitted] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry, options);
    expect(omitted).toMatchObject({ status: "omitted", skillIds: [] });
    expect(mapMaterialPracticeSkills([item], flagshipBlueprint, flagshipUnitRegistry, options)).toEqual([]);
  });

  it.each(["unit tests", "UNIT TESTS"])("maps each verbatim testing label and its task in the same sentence (%s)", english => {
    const labels = [english, "单元测试"];
    const item = confirmedExperience(`I wrote ${english} and 单元测试.`, labels);
    const details = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect.soft(details).toEqual(labels.map(term => ({ itemId: "fact", term, status: "mapped", skillIds: ["testing"], basis: "contextual" })));
    expect.soft(details.map(detail => evaluate(detail, item))).toEqual(labels.map(() =>
      ({ status: "partial", support: ["behavior-tests"], remaining: "unassessed-scope" })));
    expect(mapMaterialPracticeSkills([item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([{ itemId: "fact", skillId: "testing" }]);
  });

  it.each(["My colleague wrote", "I never wrote"])("keeps practice attached to the retained occurrence in '%s unit tests'", prefix => {
    const item = confirmedExperience(`${prefix} unit tests, but I wrote 单元测试.`, ["unit tests", "单元测试"]);
    for (const omit of item.skillLabels!) {
      const options = { termMappings: { fact: [{ skillLabel: omit, skillIds: [] }] } };
      const details = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry, options);
      for (const detail of details) {
        const omitted = detail.term === omit;
        expect.soft(detail, detail.term).toMatchObject({ status: omitted ? "omitted" : "mapped", skillIds: omitted ? [] : ["testing"] });
        expect.soft(evaluate(detail, item), detail.term).toMatchObject({ status: omitted ? "not-applicable" : "partial",
          support: omitted ? [] : ["behavior-tests"] });
      }
      expect.soft(mapMaterialPracticeSkills([item], flagshipBlueprint, flagshipUnitRegistry, options), omit)
        .toEqual(omit === "单元测试" ? [] : [{ itemId: "fact", skillId: "testing" }]);
    }
  });

  it.each([
    ["I build React component tests while my colleague archives 组件测试.", "component tests", "组件测试", "full"],
    ["I build React component tests and they archive 组件测试.", "component tests", "组件测试", "full"],
    ["I build React component tests and the team archives 组件测试.", "component tests", "组件测试", "full"],
    ["I build React component tests and the maintainer archives 组件测试.", "component tests", "组件测试", "partial"],
    ["I build React component tests, subject to additional requirements, whereas they archive 组件测试.", "component tests", "组件测试", "partial"],
    ["我维护 React 组件测试，但同事归档 component tests。", "组件测试", "component tests", "full"],
  ] as const)("keeps a chosen task within its verbatim label's clause in %s", (text, ownTerm, otherTerm, coverage) => {
    const item = confirmedExperience(text, [ownTerm, otherTerm]);
    const [own, other] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect.soft(own).toMatchObject({ term: ownTerm, status: "mapped", skillIds: ["react", "testing"] });
    expect.soft(evaluate(own!, item)).toMatchObject({ status: coverage, support: ["react-form", "behavior-tests"] });
    expect.soft(other).toMatchObject({ term: otherTerm, status: "uncovered", skillIds: [] });
    const chosen = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry,
      { termMappings: { fact: [{ skillLabel: otherTerm, skillIds: ["testing"] }] } })[1]!;
    expect.soft(chosen).toMatchObject({ term: otherTerm, status: "mapped", skillIds: ["testing"], basis: "manual" });
    expect(evaluate(chosen, item)).toMatchObject({ status: "none", support: [] });
  });

  it.each([" but never archive", " but not", ", not", " rather than", " excluding"])("keeps testing evidence out of a '%s' clause", contrast => {
    const item = confirmedExperience(`I build React component tests${contrast} 组件测试.`, ["组件测试"]);
    const [chosen] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry,
      { termMappings: { fact: [{ skillLabel: "组件测试", skillIds: ["testing"] }] } });
    expect(evaluate(chosen!, item)).toMatchObject({ status: "none", support: [] });
    const affirmative = { ...item, skillLabels: ["component tests"] };
    const [mapped] = mapMaterialItemTerms([affirmative], flagshipBlueprint, flagshipUnitRegistry);
    expect(evaluate(mapped!, affirmative)).toMatchObject({ status: "partial", support: ["react-form", "behavior-tests"] });
  });

  it.each([
    ["the team's dashboard", ["component tests"]], ["the team dashboard", ["component tests"]],
    ["the team's 组件测试 dashboard", ["component tests", "组件测试"]], ["the team 组件测试 dashboard", ["component tests", "组件测试"]],
  ] as const)("retains the extra object '%s' when assessing a verbatim task", (object, labels) => {
    const item = confirmedExperience(`I build React component tests and ${object}.`, [...labels]);
    const [detail] = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry);
    expect(evaluate(detail!, item)).toMatchObject({ status: "partial", support: ["react-form", "behavior-tests"] });
  });

  it("keeps canonical confirmations bound to one unambiguous source form", () => {
    const legacy = relation("I wrote 单元测试.", "unit testing");
    expect.soft(legacy.detail).toMatchObject({ status: "mapped", skillIds: ["testing"] });
    expect.soft(legacy.coverage).toMatchObject({ status: "partial", support: ["behavior-tests"] });
    const mixed = relation("I wrote unit tests and 单元测试.", "unit testing");
    expect.soft(mixed.detail).toMatchObject({ status: "uncovered", skillIds: [] });
    expect(mixed.coverage).toMatchObject({ status: "none", support: [] });
  });

  it("separates technical topics from unprovided query tasks", () => {
    for (const [text, term] of [
      ["按示例编写 SQL 汇总查询。", "汇总查询"], ["Use SQL CTE for a report.", "CTE"],
      ["使用 SQL 进行窗口计算。", "窗口计算"], ["练习 SQL 空值处理。", "空值处理"],
      ["所有 SQL 由导师提供，我只替换了日期参数。", "SQL"],
      ["Required: write tested SQL transformations.", "tested SQL transformations"],
      ["I have never used CTE.", "CTE"],
    ]) {
      const result = relation(text!, term!);
      expect.soft(result.detail, text).toMatchObject({ status: "mapped", skillIds: ["sql"] });
      expect.soft(result.coverage, text).toMatchObject({ status: "none", support: [] });
    }
  });

  it("uses ordinary schema and JOIN teaching while preserving business scope", () => {
    for (const [text, term, status] of [
      ["任职必备：设计 SQL 数据模型。", "设计 SQL 数据模型", "full"],
      ["练习项目中，我跟随教程编写 SQL 查询。", "查询", "full"],
      ["必备：使用 SQL 联表并检查指标口径。", "联表", "full"],
      ["必备：使用 SQL 联表并检查指标口径。", "SQL", "partial"],
      ["I used SQL joins to reconcile trial and paid accounts, following review notes.", "SQL joins", "partial"],
      ["Essential: model warehouse tables with SQL.", "model warehouse tables", "partial"],
      ["学习目标是理解 JOIN 的重复行问题。", "重复行问题", "partial"],
    ]) {
      const result = relation(text!, term!, ["another-retained-term"]);
      expect.soft(result.detail, text).toMatchObject({ status: "mapped", skillIds: ["sql"] });
      expect.soft(result.coverage.status, text).toBe(status);
    }
  });

  it("keeps recognized actor and guidance wrappers separate from narrow UI tasks", () => {
    for (const [text, term, skill] of [
      ["在交互社维护 React 表单，按评审反馈修复键盘焦点顺序。", "表单", "react"],
      ["在交互社维护 React 表单，按评审反馈修复键盘焦点顺序。", "键盘焦点顺序", "design-systems"],
      ["与设计师协作拆分按钮状态，交付组件说明。", "按钮状态", "design-systems"],
      ["与设计师协作拆分按钮状态，交付组件说明。", "组件说明", "design-systems"],
      ["必须掌握键盘可访问性的基本检查。", "键盘可访问性的基本检查", "design-systems"],
      ["Required: React 组件状态设计。", "组件状态设计", "react"],
      ["Must be able to build semantic HTML forms.", "HTML", "web-platform"],
    ]) {
      const result = relation(text!, term!, ["other"]);
      expect.soft(result.detail, text).toMatchObject({ status: "mapped", skillIds: [skill], basis: "contextual" });
      expect.soft(result.coverage.status, text).toBe("full");
    }
  });

  it("limits broad UI and software methods to their actually taught subset", () => {
    for (const [text, term, skills] of [
      ["Must use TypeScript to implement UI logic.", "implement UI logic", ["typescript"]],
      ["Implemented a React prototype.", "prototype", ["react"]],
      ["In Figma I maintain UI tokens.", "UI tokens", ["design-systems"]],
      ["在同事指导下设置 dbt 测试。", "测试", ["testing"]],
      ["使用 Python 并把清洗规则写入测试。", "清洗规则写入测试", ["testing"]],
      ["Required: define product metrics and investigate retention cohorts.", "define product metrics", ["product-thinking"]],
      ["My contribution was reviewing the migration checklist and taking meeting notes.", "reviewing the migration checklist", ["cloud-delivery"]],
      ["我个人只记录回滚步骤，没有操作集群。", "记录回滚步骤", ["cloud-delivery"]],
    ] as const) {
      const result = relation(text, term);
      expect.soft(result.detail, text).toMatchObject({ status: "mapped", skillIds: skills, basis: "contextual" });
      expect.soft(result.coverage.status, text).toBe("partial");
    }
  });

  it("requires the current token-fix content for UI-token task support", () => {
    const { item, detail } = relation("In Figma I maintain UI tokens.", "UI tokens");
    const changed = structuredClone(flagshipUnitRegistry);
    changed.tracks.find(track => track.skillId === "design-systems")!.templates
      .find(unit => unit.id === "design-systems-calibrate-01")!.rubric[2] = "Discuss a component name.";
    expect(createCourseTaskCoverageEvaluator(flagshipBlueprint, changed)(detail, item))
      .toEqual({ status: "none", support: [], remaining: "unverified-content" });
  });

  it("relates WCAG only through its attached form-label task", () => {
    const attached = relation("阅读过 WCAG 的表单标签说明，尚未独立开展无障碍审计。", "WCAG");
    expect.soft(attached.detail).toMatchObject({ status: "ambiguous", skillIds: ["web-platform", "design-systems"], basis: "contextual" });
    expect.soft(attached.coverage).toMatchObject({ status: "partial", support: ["semantic-form", "component-audit"] });
    for (const text of ["I read WCAG.", "I conduct full WCAG audits.",
      "I read WCAG while another team writes form labels.", "阅读过 WCAG，但表单标签由同事完成。",
      "I read WCAG guidance, not form labels.", "我没有阅读 WCAG 的表单标签说明。"])
      expect.soft(relation(text, "WCAG").detail, text).toMatchObject({ status: "uncovered", skillIds: [] });
  });

  it("relates date parameters to directly provided SQL without claiming SQL practice", () => {
    const attached = relation("项目说明：所有 SQL 由导师提供，我只替换了日期参数。", "替换了日期参数", ["SQL"]);
    expect.soft(attached.detail).toMatchObject({ status: "mapped", skillIds: ["sql"], basis: "contextual" });
    expect.soft(attached.coverage).toMatchObject({ status: "none", support: [] });
    expect.soft(mapMaterialPracticeSkills([attached.item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
    for (const text of ["我只替换了日期参数。", "同事编写 SQL，我只替换了日期参数。",
      "所有 SQL 由导师提供，同事替换了日期参数。", "所有 SQL 由导师提供。我只替换了日期参数。",
      "所有 SQL 没有由导师提供，我只替换了日期参数。"])
      expect.soft(relation(text, "替换了日期参数").detail, text).toMatchObject({ status: "uncovered", skillIds: [] });
  });

  it("does not turn an independent analytics term into an SQL capability", () => {
    expect(relation("Required：SQL analytics。", "analytics", ["SQL"]).detail)
      .toMatchObject({ status: "uncovered", skillIds: [] });
    const explicit = relation("Required：SQL analytics。", "SQL analytics");
    expect(explicit.detail).toMatchObject({ status: "mapped", skillIds: ["sql"], basis: "contextual" });
    expect(explicit.coverage).toMatchObject({ status: "none", support: [] });
  });

  it("gives composite testing tasks only the evidence each course actually teaches", () => {
    const async = relation("Must test asynchronous TypeScript behavior.", "test asynchronous TypeScript behavior");
    expect(async.detail).toMatchObject({ status: "mapped", skillIds: ["typescript", "testing"], basis: "contextual" });
    expect(async.coverage).toMatchObject({ status: "partial", support: ["behavior-tests"] });
    const component = relation("有 React 组件测试经验者优先。", "组件测试");
    expect(component.detail).toMatchObject({ status: "mapped", skillIds: ["react", "testing"] });
    expect(component.coverage).toMatchObject({ status: "full", support: ["react-form", "behavior-tests"] });
    expect(relation("I wrote unit tests for a TypeScript date formatter.", "TypeScript").coverage.status).toBe("none");
  });

  it.each([
    ["使用 Python 清洗空值记录，并把清洗规则写入测试。", "测试", ["testing"], "behavior-tests"],
    ["使用 JavaScript 校验输入，并将校验规则写进测试，额外遵守项目安全要求。", "测试", ["testing"], "behavior-tests"],
    ["Cloud Fern 实习：followed a runbook to inspect API error logs.", "inspect API error logs", ["observability"], "software-signals"],
    ["I inspected API logs for a custom payment gateway.", "inspected API logs", ["observability"], "software-signals"],
    ["Must test asynchronous TypeScript behavior.", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["Must test asynchronous TypeScript behavior , then document the result.", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["Must test asynchronous TypeScript behavior when requests time out.", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["Must test asynchronous TypeScript behavior during shutdown.", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["Must test asynchronous TypeScript behavior across runtimes.", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["Must test asynchronous TypeScript behavior (including timeouts).", "asynchronous TypeScript behavior", ["typescript", "testing"], "behavior-tests"],
    ["We tested the async TypeScript behaviours for a custom scheduler.", "async TypeScript behaviours", ["typescript", "testing"], "behavior-tests"],
  ] as const)("relates the retained wording to the supported task subset in %s", (text, term, skillIds, support) => {
    const result = relation(text, term);
    expect.soft(result.detail).toEqual({ itemId: "fact", term, status: "mapped", skillIds, basis: "contextual" });
    expect(result.coverage).toEqual({ status: "partial", support: [support], remaining: "unassessed-scope" });
  });

  it.each([
    ["使用 Python 清洗空值记录，我同事把清洗规则写入测试。", "测试"],
    ["使用 Python 清洗空值记录。并把清洗规则写入测试。", "测试"],
    ["使用 Python 发送邮件，并把清洗规则写入测试。", "测试"],
    ["没有使用 Python 清洗空值记录，并把清洗规则写入测试。", "测试"],
    ["没用 Python 清洗空值记录，并把清洗规则写入测试。", "测试"],
    ["未通过 Python 清洗空值记录，并把清洗规则写入测试。", "测试"],
    ["使用 Python 清洗空值记录，并没有把清洗规则写入测试。", "测试"],
    ["用清洁剂清洗器材，并把清洗规则写入测试。", "测试"],
    ["使用 Python 安排培训，并把安排规则写入测试。", "测试"],
    ["使用 Python 清洗空值记录，并把清洗规则写入测试计划。", "测试"],
    ["I archive API error logs.", "archive API error logs"],
    ["I inspect paper logs while my colleague handles API errors.", "inspect paper logs"],
    ["I didn't inspect API error logs.", "inspect API error logs"],
  ])("withholds an unattached, denied or differently scoped task in %s", (text, term) => {
    const result = relation(text!, term!);
    expect.soft(result.detail).toMatchObject({ status: "uncovered", skillIds: [] });
    expect(result.coverage).toMatchObject({ status: "none", support: [] });
  });

  it.each([
    "Must document asynchronous TypeScript behavior.",
    "I test UI forms and my colleague documents asynchronous TypeScript behavior.",
    "I test asynchronous TypeScript behavior documentation.",
    "I review asynchronous TypeScript behavior while they test the API.",
    "I never test asynchronous TypeScript behavior.",
    "It is forbidden to test asynchronous TypeScript behavior.",
    "The team prohibited testing asynchronous TypeScript behavior.",
  ])("only grants testing for the directly tested TypeScript object in %s", text => {
    const result = relation(text, "asynchronous TypeScript behavior");
    expect(result.detail.skillIds).not.toContain("testing");
    expect(result.coverage.support).toEqual([]);
  });

  it("requires the active catalog's task content even for a recognized action and object", () => {
    const research = { ...flagshipBlueprint, id: "research-methods" };
    const otherRegistry = { ...flagshipUnitRegistry, blueprintId: research.id };
    const changed = structuredClone(flagshipUnitRegistry);
    changed.tracks.find(track => track.skillId === "testing")!.templates
      .find(unit => unit.id === "testing-learn-01")!.buildTask = "Prepare a checklist.";
    for (const [text, term] of [
      ["Must test asynchronous TypeScript behavior.", "asynchronous TypeScript behavior"],
      ["使用 Python 清洗空值记录，并把清洗规则写入测试。", "测试"],
    ]) {
      const { item, detail } = relation(text!, term!);
      expect.soft(mapMaterialItemTerms([item], research, otherRegistry)[0]).toMatchObject({ status: "uncovered", skillIds: [] });
      expect.soft(createCourseTaskCoverageEvaluator(flagshipBlueprint, changed)(detail, item))
        .toEqual({ status: "none", support: [], remaining: "unverified-content" });
    }
    const otherActor = relation("My colleague tested asynchronous TypeScript behavior.", "asynchronous TypeScript behavior");
    expect(otherActor.detail.skillIds).toEqual(["typescript", "testing"]);
    expect(mapMaterialPracticeSkills([otherActor.item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
  });

  it("keeps testing practice attached to the tested object and its actor across repeated mentions", () => {
    const term = "asynchronous TypeScript behavior";
    const shared = relation("My colleague tested asynchronous TypeScript behavior. I implemented asynchronous TypeScript behavior.", term);
    expect(shared.detail).toMatchObject({ status: "mapped", skillIds: ["typescript", "testing"] });
    expect.soft(mapMaterialPracticeSkills([shared.item], flagshipBlueprint, flagshipUnitRegistry))
      .toEqual([{ itemId: "fact", skillId: "typescript" }]);
    const contrast = relation("I implemented asynchronous TypeScript behavior, but my colleague tested asynchronous TypeScript behavior.", term);
    const selected = { termMappings: { fact: [{ skillLabel: term, skillIds: ["typescript", "testing", "react"] }] } };
    expect.soft(mapMaterialPracticeSkills([contrast.item], flagshipBlueprint, flagshipUnitRegistry).map(entry => entry.skillId))
      .toEqual(["typescript"]);
    expect.soft(mapMaterialPracticeSkills([contrast.item], flagshipBlueprint, flagshipUnitRegistry, selected).map(entry => entry.skillId))
      .toEqual(["typescript", "react"]);
    expect.soft(mapMaterialPracticeSkills([contrast.item], flagshipBlueprint, flagshipUnitRegistry,
      { userMappings: { fact: ["testing"] } })).toEqual([]);
    const personal = relation("I tested asynchronous TypeScript behavior.", term);
    expect.soft(mapMaterialPracticeSkills([personal.item], flagshipBlueprint, flagshipUnitRegistry).map(entry => entry.skillId))
      .toEqual(["typescript", "testing"]);
    const rule = relation("同事使用 Python 清洗空值记录，并把清洗规则写入测试。我使用测试练习听力。", "测试");
    expect(rule.detail).toMatchObject({ status: "mapped", skillIds: ["testing"] });
    expect.soft(mapMaterialPracticeSkills([rule.item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
    const ownRule = relation("使用 Python 清洗空值记录，并把清洗规则写入测试。", "测试");
    expect.soft(mapMaterialPracticeSkills([ownRule.item], flagshipBlueprint, flagshipUnitRegistry))
      .toEqual([{ itemId: "fact", skillId: "testing" }]);
    const independent = relation("同事使用 Python 清洗空值记录，并把清洗规则写入测试。我设置了 dbt 测试。", "测试");
    expect(mapMaterialPracticeSkills([independent.item], flagshipBlueprint, flagshipUnitRegistry))
      .toEqual([{ itemId: "fact", skillId: "testing" }]);
  });

  it("keeps candidate choice independent from union coverage and recomputes explicit choices", () => {
    const { item, detail, coverage } = relation("Required: write accessible form labels.", "accessible form labels");
    expect(detail).toMatchObject({ status: "ambiguous", skillIds: ["web-platform", "design-systems"] });
    expect(coverage.status).toBe("full");
    const selected = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry,
      { termMappings: { fact: [{ skillLabel: detail.term, skillIds: ["react"] }] } })[0]!;
    expect(evaluate(selected, item)).toMatchObject({ status: "none", support: [] });
    const selectedDesign = mapMaterialItemTerms([item], flagshipBlueprint, flagshipUnitRegistry,
      { termMappings: { fact: [{ skillLabel: detail.term, skillIds: ["design-systems"] }] } })[0]!;
    expect(evaluate(selectedDesign, item).support).not.toContain("semantic-form");
  });

  it("keeps tracing topics apart from practice and from parser implementation", () => {
    for (const [text, term, status] of [
      ["I have not used distributed tracing.", "distributed tracing", "partial"],
      ["With a mentor, I traced one failed request using OpenTelemetry.", "traced one failed request", "partial"],
      ["I can explain the difference between a trace and a log.", "trace", "full"],
      ["用 Python 写过 log parser。", "log parser", "none"],
    ]) {
      const result = relation(text!, term!);
      expect.soft(result.detail, text).toMatchObject({ status: "mapped", skillIds: ["observability"], basis: "contextual" });
      expect.soft(result.coverage.status, text).toBe(status);
    }
    const denied = relation("I have not used distributed tracing.", "distributed tracing");
    expect(mapMaterialPracticeSkills([denied.item], flagshipBlueprint, flagshipUnitRegistry)).toEqual([]);
  });

  it("does not transfer coverage across terms, actors, denied qualifiers, or soft wraps", () => {
    for (const [text, term] of [
      ["I built CSS grid layouts.", "CSS"], ["I inspected paper logs, not API telemetry.", "logs"],
      ["I inspect logs and my colleague owns API telemetry.", "logs"], ["In Figma I maintain UI tokens.", "Figma"],
    ]) expect.soft(relation(text!, term!).detail, text).toMatchObject({ status: "uncovered", skillIds: [] });
    const unrelated = relation("Write SQL window queries and design SQL entities, keys, ownership and delete behavior.", "SQL window queries", ["SQL entities"]);
    expect(unrelated.coverage).toMatchObject({ status: "none", support: [] });
    expect(relation("Build semantic HTML forms\nfor a WebGPU simulation.", "HTML", ["WebGPU"]).coverage.status).toBe("partial");
    expect.soft(relation("Build semantic HTML forms, following HIPAA requirements.", "HTML").coverage)
      .toEqual({ status: "partial", support: ["semantic-form"], remaining: "unassessed-scope" });
    expect.soft(relation("Build semantic HTML forms, following review notes.", "HTML").coverage)
      .toEqual({ status: "full", support: ["semantic-form"], remaining: null });
    for (const text of [
      "构建带标签的语义HTML表单，按HIPAA要求。",
      "构建带标签的语义HTML表单，按评审反馈和HIPAA要求。",
      "构建带标签的语义HTML表单，没有HIPAA审计证据。",
      "Build semantic HTML forms but subject to HIPAA requirements.",
      "Build semantic HTML forms whereas HIPAA approval is pending.",
      "Build semantic HTML forms while subject to HIPAA requirements.",
    ]) expect.soft(relation(text, "HTML").coverage, text)
      .toEqual({ status: "partial", support: ["semantic-form"], remaining: "unassessed-scope" });
    expect.soft(relation("构建带标签的语义HTML表单，按评审反馈。", "HTML").coverage)
      .toEqual({ status: "full", support: ["semantic-form"], remaining: null });
  });

  it("distinguishes bare topics, broad requirement subsets, and administrative roles", () => {
    expect(relation("SQL", "SQL").coverage).toEqual({ status: "none", support: [], remaining: "unspecified-task" });
    expect(relation("SQL is required.", "SQL").coverage.status).toBe("partial");
    expect(relation("TypeScript is preferred for this role.", "TypeScript").coverage.status).toBe("partial");
    expect(relation("SQL window queries are required.", "SQL").coverage.status).toBe("none");
    expect.soft(relation("同一份补充说明同时写着 SQL 必备和 SQL 仅加分。", "SQL").coverage.status).toBe("partial");
    expect.soft(relation("SQL 必备，另需窗口计算。", "SQL").coverage.status).toBe("none");
    expect(relation("My contribution was taking meeting notes.", "taking meeting notes").detail.status).toBe("non-learning");
    expect(relation("Review a release checklist and take meeting notes.", "release checklist").coverage.status).toBe("partial");
  });
});
