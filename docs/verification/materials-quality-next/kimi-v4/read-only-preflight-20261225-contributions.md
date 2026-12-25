# B2 个人贡献提取的只读预审

2026 年 12 月 25 日，北京时间。审阅编号 `kimi-v4-contributions-modal-quality-20261225-r1`。**未授权、未启动，新提示实测 0/30，新增费用为零。** 没有更改 key 上限、充值或发送合成资料。没有处理真人资料、执行远程迁移或发布。

## 为什么要区分两次验收

[上一轮实测](result-20261225-r1.md)的 30 份合成资料已经全部结清，共 0.1896128 美元，两个一次性名额都已用完。[修正解码后回放原始响应](offline-20261225.md)有 28/30 份通过原文核对，仍漏掉两处影响个人贡献判断的信息。其一是混合任务中的辅助工作，其二是由导师提供的 SQL。后者应保留工具来源，避免把调参当作独立写查询的能力。

[本次候选](contribution-scope-20261225.md)改用 `contribution-scope-v1`。30 份共用的系统提示均已变更，资料、参考答案、评分规则与接收方不变。**如获批准，30 份都会重新计费。** 之前的回执用于诊断，不能混入新成绩。两份定向检查无法验证其他 28 份是否出现回归。原生规划 14 场景和英文界面 6 项已核实不受变更影响，沿用已有结果。

- 候选提交 `b36e21b520c171e08907dee675bafb9f42c6dc35`。相对预审时的 `d060826`，文档目录以外没有变化。沿用已核对的 1,049 个源码和配置文件。本次核对方案、源码清单、请求清单、14 个运行附件与 11 个关联参考的摘要。
- 21:28:56 只读核对本机账本。四次历史主组启动均有结束记录，未决金额为零。补充账本与上次签发绑定的身份相符，两轮共 12 笔均已结算，没有采集中或挂起的运行。上一轮两组结果、主组流水、独立评分文件的摘要与原报告一致。
- [未签发方案](proposal-20261225-contributions.json) SHA-256 为 `720d1476ca618e9f4a98b6424b3cc71e2d725676cbdbf6895d99734977cbb1dc`。[请求清单](contribution-request-bindings.json) SHA-256 为 `dbb3cc70b68908a4ec5df835c33b193eff201d7d53abffd491edbb0259697ba4`。

## 接收方与报价

21:22:46 至 21:22:47 保存四份公开响应，21:23 用[正式入口的目录检查](../../../../scripts/materials-current-quality-operator.ts)校验普通与严格 ZDR 目录。Kimi 官方已发布 K3.2 Flash。此次 OpenRouter 模型目录及严格 ZDR 目录未找到该版本，继续使用已冻结的 K3.1 Pro 标准路由。[Kimi 型号说明](https://platform.kimi.ai/docs/guide/kimi-k3-2-flash-quickstart) · [模型目录](https://openrouter.ai/api/v1/models)

- OpenRouter 仅路由至 Modal，模型 `moonshotai/kimi-k3.1-pro`，限定 `modal/mxfp4`。两份目录各唯一命中一次，MXFP4、标准层、状态码 0，支持推理参数、结构化输出和所需 token 上限。严格目录标明不允许 Safety Retention。[普通目录](https://openrouter.ai/api/v1/models/moonshotai/kimi-k3.1-pro/endpoints) · [严格 ZDR 目录](https://openrouter.ai/api/v1/endpoints/zdr)
- [模型页](https://openrouter.ai/moonshotai/kimi-k3.1-pro)的端点 `42406f15-f64c-4bae-95b7-d03877cfff58` 对应 `Modal | moonshotai/kimi-k3.1-pro-20261023`，标注经验证的 ZDR，训练、平台训练、存储提示、发布和安全保留标志为否。后续仍需实际首份回执证明路由。
- [Modal 报价](https://modal.com/library/moonshot/kimi-k3-1-pro)与两份目录一致。每百万 token 全价输入 2.00 美元、缓存读取 0.20 美元、输出 10.00 美元。按每份 16,000 输入全部未命中缓存和 4,096 输出，预留 0.072960 美元。独立单份上限为 0.075 美元。

| 拟验收范围 | 份数 | 按 token 上限预留（美元） | 授权预算上限（美元） |
| --- | ---: | ---: | ---: |
| 合成简历与 JD 各 12 份 | 24 | 1.751040 | 2.00 |
| 合成补充资料 | 6 | 0.437760 | 0.45 |
| 合计 | **30** | **2.188800** | **2.45** |

费用按实际用量结算。入口要求账户 Credits 保守下界和 key 有效余额分别覆盖整轮 2.45 美元。两组独立核账，不将未花费的预算转作其他请求。

## 控制台与隐私边界

21:25 至 21:26 在已登录的 OpenRouter 控制台只读核对。账户默认未对所有模型强制 ZDR，并允许免费训练端点。专用工作区只有一把 key，绑定了更严格的 `materials-b2-zdr`。适用于 Kimi 的 “All other models” 已选 “ZDR only”，排除 Safety Retention、付费及免费训练与提示公开。该规则不限制单一服务商或地域。[请求实现](../../../../worker/document-executor/provider-http.ts)和冻结配置共同限定 Modal、强制 ZDR、拒绝数据收集且禁止回退。

- 账户数据折扣、工作区输入输出日志、保存自定义请求元数据均关闭。无追踪目的地、预设或 Modal BYOK，未强制 BYOK。请求未启用平台响应缓存。按请求指定 ZDR 本身不会禁用这类缓存。[平台响应缓存](https://openrouter.ai/docs/guides/features/response-caching)
- Modal 声明其模型 API 不存储提示或回答。目录显示支持上游隐式内存缓存，ZDR 允许这类缓存，所查公开资料未给出此端点最长缓存时间。[Modal 政策](https://modal.com/products/model-apis) · [OpenRouter ZDR](https://openrouter.ai/docs/guides/features/zdr)
- OpenRouter 会保留用量、延迟等非正文元数据。部分输入可能由零保留模型抽样分类，分类结果匿名保存。ZDR 流量同样受儿童性虐待材料（CSAM）在途筛查约束，标记内容可能被留存供人工复核、报告或依法保留。[数据收集](https://openrouter.ai/docs/guides/privacy/data-collection) · [筛查与法定保留](https://openrouter.ai/blog/announcements/csam-screening/)

## 账户与专用额度

账户 Credits 显示 **9.56 美元**，按整美元保守下界计为 9.00 美元，足以覆盖预算。工作区没有额外预算或预算规则。专用 key 页面仅显示已用约 1.58 美元和累计上限 3.85 美元。账户余额与 key 的可用额度分别核对。

**待完成结算后的只读查询，尚未确定申请额度。** 上一轮主组开始前累计用量为 1.392178 美元。加上已结算的 0.1896128 美元，推算累计用量为 1.5817908 美元。补充组启动时的读数 1.5571424 加该组费用 0.0246484 也得到相同结果。若没有后续用量和其他限制，剩余约 2.2682092 美元，距整轮预算差约 0.1817908 美元。此为对账推算，不能用于签发。

已准备只读 `inspect-account.ps1`。它仅通过 `GET /api/v1/key` 获取一次额度和归属，隐藏输入，不保存密钥。恢复时先在下方目录查看是否已有晚于本次控制台核验的 `key-inspection-*.json`。如有，先核验再决定是否需要重复输入。精确用量与上轮结算一致且预算下界确认后，再向上取整到美分确定所需上限，完成本机审阅单。

## 放行前提和停止规则

1. 先拿到结算后的专用 key 精确读数，核对指纹、持有人、工作区和全部预算下界。单独确认累计限额、两组支出和仅适用于本批合成资料的隐私条款。查询、保存或输入 key 均不会启动授权。不得沿用上一轮的同意或启动脚本。
2. 仅在另行批准后才可按批准范围调整额度和签发新包。批准起两小时内可发起推理。启动前刷新控制台证据，确保距启动不超过 15 分钟。正式入口重新核对账户身份、额度、有效预算、隐私、路由、报价、源码、附件和账本。两组配置与主组授权必须绑定 `contribution-scope-v1`，补充组授权须绑定该版配置摘要和既有账本。
3. 首份 `resume-01` 计入 24 份，每份最多一次推理及三次只读回执查询。核对 chat 与 generation 的请求标识、端点、模型、用量及费用后再继续。禁止额外付费试单或重复推理。主组 24 笔互异、完整配对、全部结清后，再核对路由和剩余额度，方可开始补充组。超时、重复、费用不明、版本、路由或隐私不符即停发并保留证据。
4. 收齐同版 30 份结算证据后，按[独立原文与课程契约](../../../superpowers/specs/2026-11-07-materials-quality-contract-v2.md)评分，保留原始失败项和旧初筛。收到全部回执不代表通过质量验收。真人资料、B3 云端验收、迁移、部署、公开发布均不在本单范围内。

## 证据存放

私有预审目录为 `%USERPROFILE%/.arc-materials/gate-1b/materials-b2/quality-preflight/20261225/contributions/`，访问范围仅限当前用户、SYSTEM 和管理员。控制台记录、密钥查询入口、账户证据和持有人审阅材料仅留本机。公开响应的时间、网址和摘要另见该目录的 `public-sources.json`。以下为当次快照的 SHA-256，启动时按实时字段重新核验。

| 文件 | SHA-256 |
| --- | --- |
| `models.json` | `1fc6b37b5573f1ba9edacf54b83a03017d3bc30b4bd6b7c6571f01223533bec4` |
| `standard.json` | `a5be493df525eac682604e2feb1150ad3ec980a1535fce56b693b882f8830511` |
| `strict-zdr.json` | `e8db04c3bffe1132e05fc1123a87647d5a4a2fb10d8cb04c7e9b4b03a22bf540` |
| `model-public.html` | `7b4b3ff2a64ffadf92c86fb035adfb3fbbf3f37f4ffb04cd3398e61ce4d52e9d` |
