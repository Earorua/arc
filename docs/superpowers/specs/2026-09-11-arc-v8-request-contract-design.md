# Arc v8 Research 请求中的完整契约说明


实施完成记录：Task1、追加Task2及count4来源/教学覆盖均通过先规格后质量双审，最终独立整合READY；Root773项回归及最后受影响57项复核、类型/lint/build通过，见 `../../operations/v8-request-contract-validation-2026-09-11.md`。本地设计已落实，不代表真实成功或发布门槛通过；下文设计阶段的未来时描述保留为要求。

## 问题与证据边界


同次返回搜索计数4，高于当时约定2；历史结果和原因未知状态保留，不把旧失败改写为成功。用户现已主动选择更广泛搜索，因此新候选允许1..10次，4次不再是新策略的拒绝理由；这不证明远端旧限额异常已经解决，也不改变第十次候选 schema-rejected 的结果。计数和费用始终按可信回执原值保存。

证据与官方来源见 `../../operations/v8-tenth-response-result-2026-09-11.md`。既有响应兼容双审/771 项测试不替代本次新行为的验证。

## 方案比较与建议

| 方案 | 收益 | 成本及限制 |
| --- | --- | --- |
| A：在可信系统消息中同步展开完整输出契约（建议） | 消除消息仅泛指 schema 的说明缺口；改动有限，可离线证明消息/参数同源 | 增加输入 token；不能保证模型遵从，也不证明搜索计数问题已解决 |
| B：由应用控制检索，再单独生成结构化候选 | 应用可逐步控制搜索和生成契约 | 需要新的多步骤调用、取消、预算、来源传递和线上执行架构；超出当前单次 POST 方案 |
| C：固定经验证的原生 strict endpoint | 可能提升结构保证 | 尚无本次 endpoint 及其具体能力证据；不能直接猜名称切换或靠反复付费试验 |


## A 的精确行为

1. 保持现有 `researchCandidateSchema` 为唯一契约来源。由同一份 `CANDIDATE_JSON_SCHEMA` 生成一个 JSON 文本块，附在可信 Research 系统消息中；response_format 仍引用完全相同的完整 schema、strict true 和现有名称。不手工维护第二份字段表，不删减嵌套教学定义或枚举。
2. 在该块前明确：返回一个契约实例，不能返回 schema 本身；输入 role 是待研究岗位名称，输出 role 必须符合契约的对象类型；所有必需字段、嵌套对象、ID、枚举及引用均按该块生成。保留既有不可信输入/来源隔离、证据、免费替代、完整 learn/calibrate/reinforce 教学要求。不得用空壳或编造内容凑齐必需字段。
3. 在 `provider.ts` 导出冻结 `RESEARCH_SEARCH_POLICY`，包含 policyId `openrouter-web-search-exa-fast-v2`、engine exa、mode fast、maxUses10、maxResults5、maxTotalResults50、maxCharacters2000。提示中的最多搜索数、请求 max_uses/max_tool_calls、结果参数、工厂/本地 fingerprint 及最终验收最大值全部读取这一份配置。最多10次不是要求一定用满10次；达到上限后不继续搜索。提示和参数不能替代远端实际遵从证据，不新增插件、并行开关或停止条件参数。
4. 新契约块只加入 Research 系统提示，作用于共享执行器的标准 Research 和固定 Kimi 本地 Research。Repair 的 `REPAIR_POLICY`、模型、工具禁用状态和拒绝策略保持原状，不带新增契约块。promptVersion 从 `research-prompt-v1` 升为 `research-prompt-v2`；追加搜索策略使 modelConfigVersion 从 `research-model-config-v1` 升为 `research-model-config-v2`。共用标准 Repair 的 user 版本元数据同步更新；input/output/quality 版本不变。`service-factory.ts` 的 POLICY.tool 使用新 policyId，并纳入完整 search 配置；本地 `validation.ts` fingerprint 同样使用它。不沿用旧2次策略的缓存身份，不改线上实际配置。
5. 固定 Kimi profile 仍是 `kimi-low-bounded-v1`，low、600/660/720 秒、12000 max_tokens、一次 GET + 一次 Research POST、Repair 0。profile 标识记录模型/推理/超时策略；提示和搜索变化分别由 promptVersion、modelConfigVersion/搜索 policyId 识别。USD5预留/专用Key限制不变，搜索更多可能增加耗时及费用，不承诺与旧请求相同。
6. 增加的系统消息必须计入既有整个请求 262144 bytes 上限。超过上限时仍在 fetch 之前拒绝，不截断契约。实施后记录标准/本地正常请求的 UTF-8 字节数以及相对旧版本增量；字节数不等于 token 数，不能用上次费用保证新请求费用。
7. 候选解析、字段诊断投影、来源/教学质量、用量双路径、结算、存储、公开旗标不变。通用 usage 现已支持0..10，无需扩展；完整本地验收改为1..10，超过10或非法计数沿用现有拒绝/保守持留行为，不裁剪或推定费用。不读取/记录真实正文，不启用 Response Healing 或 Repair，不把字符串 role 转为对象或生成缺失教学材料。

## 本地验收与审查


- RED：截获注入 fetch 的合成请求，要求可信消息中的契约 JSON 与 response_format 及导出契约深度相等；覆盖根字段、role 对象、技能枚举、完整 units、required 和本地 refs。当前提示没有该块，应由这一行为断言失败，而非测试导入错误。
- GREEN：实现同源契约文本和 v2；恶意岗位文本、来源内容、合成秘密哨兵不得进入可信契约块；实际输入仍只在独立 user 数据消息中。Task1只做该部分；Task2的RED必须证明旧请求2/10不符合新10/50，旧验收拒绝合法4次。随后把提示、参数、fingerprint、验收统一到共享策略；隐私参数不变。标准 Repair 保留原系统提示、没有新契约块，版本元数据同步新版本；Kimi本地Repair仍在fetch前拒绝。
- 版本/缓存：覆盖标准工厂与临时验证的版本/fingerprint一致性，证明旧提示v1身份、新提示v2但旧搜索2/10身份均不能作为最终新搜索10/50的缓存命中依据。保留合法同版本缓存与既有审计内容；更新相关期望，不迁移或删除真实缓存。
- 边界/负例：完整 schema 不截断；请求大小拒绝仍在 fetch 前；缺失 role 与字符串 role 均被原严格校验拒绝，不伪称能区分本次真实坏值。保留 unknown keys、错误技能枚举及缺教学/来源内容的拒绝。
- 完整合成流程：合法原候选 + details count2、4、10均须Ready/结算/隔离/激活/规划/销毁并passed，计数原值保留；0、11及非法计数不能passed。第十次候选错误的合成类型负例即便count4符合新范围也必须拒绝。保持最终次数门槛的位置，不宣称新增了前置远端限额。
- 新鲜验证：两项实现分别TDD/规格后质量安全双审，再运行合并回归、非增量类型、受影响文件lint、本地build；Task2获准新增编辑service-factory/validation，其他保护文件不解锁。冻结最终候选指纹并核对第八/九/十次安全Summary原字节不变。审查须确认仅按用户新范围增加搜索额度，未放宽内容质量、伪造账单或增加客户端POST数。

## 完成定义与下一阶段

本地完成仅意味着契约同源、消息明确、版本一致与回归通过，不表示真实 Research 已成功。本次无需用户提供 Key，不交付付费运行命令。

下一次真实候选必须另外列明源码、一次客户端Research、USD5、最多10次搜索/50结果的新用户选择，以及旧计数异常尚未解释的局限，并取得具体许可。不能把本地配置当作远端限额已验证。完整通过仍需候选/来源/教学、Ready、usage/结算、owner隔离和规划全部通过。

线上长任务、真实登录、存储/恢复、最终公开发布仍按原发布门槛另行推进；本设计不提前开启 Research。过去第十次许可已消耗。

## 设计审阅记录

- Root 自审：契约与消息同源；假设、真实证据及本地可验证结论分开；搜索问题保留独立阻碍；无付费/生产实施范围扩张。
- 独立设计审查：`request_contract_design_review` READY，无 P1/P2/P3 实质问题；审查已完整阅读设计/真实结果和四个相关源码文件。两项非阻断澄清已纳入：Repair 系统策略不变但共用版本同步 v2；明确保护第八、第九和新增第十次 Summary。未运行测试或实际调用。
- 用户审阅：2026-09-11明确“批准”，随后明确选择10次/50结果/USD5/仅本地；实施计划为 `../plans/2026-09-11-arc-v8-request-contract.md`。不重复询问这些已确认范围。追加搜索范围的Root自审已覆盖请求/提示/缓存/验收一致性和历史证据不变，独立实现审查随后执行。
