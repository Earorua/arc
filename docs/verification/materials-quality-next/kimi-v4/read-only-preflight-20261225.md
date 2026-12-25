# Kimi V4 多主题提取 · B2 只读预审

> 此页保留授权前的核对记录。该轮已获批、完成 30 份采集并封存，未通过质量验收。[以本轮实测结果为准](result-20261225-r1.md)，不要重复执行。

2026 年 12 月 25 日，北京时间。**未授权，未启动，真实回执 0/30，新增费用 0 美元。** 审阅单编号 `kimi-v4-clauses-modal-quality-20261225-r1`。本轮只核对外部条件并准备审阅材料。没有调额、充值、部署、执行远程迁移或发送资料。

## 候选和证据范围

保留候选 `9a9c45a20ea6b71360e2abdf719c962ee2388f9a` 的 `clause-coverage-v1`。预审时分支提交 `f975d76` 相对候选没有文档目录以外的差异。[当日离线核查](operator-check-20261225.md)已核对 1,046 个源码与配置文件、14 个运行附件和 30 份请求。复用原生规划 14/14、英文界面 6/6 和已封存回放，无需重复测试。

| 已冻结的文件 | SHA-256 |
| --- | --- |
| [未签发方案](proposal-20261217-clauses.json) | `61ef9ba91e59ee18b76db6afbb4d0ebc3be795d4e3ea52971e6609e15ded3c1d` |
| [新提示的请求清单](clause-request-bindings.json) | `5952a7527738549526c4e0d38a8213d240db499204ee920fde7289d8ff511ad7` |

[12 月 13 日 R2](result-20261213-r2.md)已结清 10 笔。旧回复离线复测仍有一份漏提，另 20 份当时未发。新提示改变了发送内容，完整验收需同版本新采集 24＋6 份，包含曾计费的 10 份。不得续跑历史包、复用旧授权或将旧回执计入新成绩。本次只读查看本机补充组账本，正在采集或挂起的运行均为 0，既有 6 笔尝试全部结清。

## 路由和价格

20:01 保存 OpenRouter 公开响应，用[正式目录校验器](../../../../scripts/materials-current-quality-operator.ts)的 `verbatim-quality` 分支核对两份目录。Kimi 已发布面向高吞吐任务的 K3.2 Flash。这次模型目录与严格 ZDR 目录均未找到该版本，保留已冻结的 K3.1 Pro 同步标准路由。未切换为浮动别名、批处理或其他服务商。[Kimi 官方说明](https://platform.kimi.ai/docs/guide/kimi-k3-2-flash-quickstart) · [OpenRouter 模型目录](https://openrouter.ai/api/v1/models)

- 模型 `moonshotai/kimi-k3.1-pro`，服务商 Modal，限定 `modal/mxfp4`。普通与严格 ZDR 目录中的目标组合各唯一匹配一条，均为标准层级、MXFP4、状态码 0。严格目录的 `safety_retention` 为 `false`。两者均有 `reasoning`、`response_format`、`max_tokens`，支持候选所需的 16,000 输入与 4,096 输出上限。[普通目录](https://openrouter.ai/api/v1/models/moonshotai/kimi-k3.1-pro/endpoints) · [严格 ZDR 目录](https://openrouter.ai/api/v1/endpoints/zdr)
- 模型页中，预期端点 `42406f15-f64c-4bae-95b7-d03877cfff58` 对应 `Modal | moonshotai/kimi-k3.1-pro-20261023`。端点标有 `verifiedZdr`，训练、平台训练、保留提示、公开提示和安全保留均为关闭。实际处理端点仍须在后续批准的首份配对回执中核实。[模型页](https://openrouter.ai/moonshotai/kimi-k3.1-pro)
- 两个目录和 Modal 费率一致。每百万 token 输入、缓存读取、输出分别为 **2.00、0.20、10.00 美元**。按所有输入都未命中缓存计算，每份最高预留为 (16,000 × 2 + 4,096 × 10) ÷ 1,000,000 = 0.072960 美元，低于单份 0.075 美元限额。[Modal 价格](https://modal.com/library/moonshot/kimi-k3-1-pro)

| 组别 | 份数 | 按 token 上限预留（美元） | 待审预算上限（美元） |
| --- | ---: | ---: | ---: |
| 合成简历和 JD 各 12 份 | 24 | 1.751040 | 2.00 |
| 合成补充资料 | 6 | 0.437760 | 0.45 |
| 合计 | 30 | **2.188800** | **2.45** |

按实际用量计费。入口要求账户 Credits 整美元下界和专用 key 有效余额都覆盖 **2.45 美元**，不能用较低的预留额代替。确认后也不能把未用预算换成额外请求。

| 本机保留的公开响应 | SHA-256 |
| --- | --- |
| `models.json` | `ca18c3b7dbabd82e788ce4a893dd8996321cc34aedd6a248ecfcd971c39bf8bc` |
| `standard.json` | `923544ffbb40c53375ebb9e34b8b38e0c79d74252aa6cca2ee11103982ca39b5` |
| `strict-zdr.json` | `dc1add2e05c24f156c3c97b17242b4ac1d7d397b148345967404496406fb5cc7` |
| `model-public.html` | `107db45d442b4eaadf5e69c66228157f02114e57a91ec59328b737c86a86f1bc` |

以上摘要用于复核这次响应。目录会动态更新，启动时按字段重新核验。

## 隐私与账户

20:04 至 20:05 登录控制台只读核对。专用工作区只有一把密钥，已绑定 `materials-b2-zdr`。账户默认未对所有模型强制 ZDR，允许能训练的免费端点。专用规则对 Kimi 所属的 “All other models” 开启 “ZDR only”，禁止 Safety Retention，禁止付费及免费训练、公开提示词。该规则没有限定单一服务商，实际由[冻结的请求代码](../../../../worker/document-executor/provider-http.ts)限定 Modal、拒绝数据收集、要求 ZDR 并禁止回退。

- 账户数据折扣、工作区输入输出日志均关闭，没有追踪目的地。Modal BYOK 未配置，强制 BYOK 关闭，工作区没有预设。冻结请求没有启用平台响应缓存的请求头或预设。单独设置 `provider.zdr` 无法排除该缓存。[平台响应缓存](https://openrouter.ai/docs/guides/features/response-caching)
- Modal 声明默认不存储请求及回复。两份目录均标明支持隐式缓存。ZDR 允许上游在内存中复用提示内容，本次查阅的公开资料未给出此端点的最长缓存时限。[Modal 数据处理](https://modal.com/products/model-apis) · [OpenRouter ZDR](https://openrouter.ai/docs/guides/features/zdr)
- OpenRouter 保留用量、延迟等非正文元数据，可能抽样交由具备 ZDR 政策的模型分类。在未同意平台使用输入输出时，分类结果匿名保存。ZDR 流量也适用 CSAM 在途筛查，标记内容可能被保留供人工复核、报告及依法保存。[数据收集政策](https://openrouter.ai/docs/guides/privacy/data-collection) · [筛查和法定保留](https://openrouter.ai/blog/announcements/csam-screening/)

**专用 key 已核实，待持有人单独决定调额及两组验收。** 北京时间 20:20:58，持有人完成一次 `GET /api/v1/key`。密钥指纹和账户归属均与 12 月 13 日基准一致。回读列出一项预算，有效余额下界与累计上限减已用金额相符。已用金额同时与旧 R2 启动前用量加 10 笔结算费用相符。控制台的 Credits 整美元下界足够，工作区无额外预算上限。专用 key 有效余额比 2.45 美元少 **0.062178 美元**。按已用金额加整轮预算向上取整到美分，拟将累计上限从 **3.78 调至 3.85 美元**，增加 **0.07 美元**。无需充值。

预审仍返回 `insufficient-funds` 和 `key-readback`。通用只读入口在未绑定授权上限时默认检查累计限额不超过 3.00 美元。当前 3.78 美元足以触发后者，汇总记录不能排除其他限制。正式入口需用明确批准的 `approvedKeyLimitMicroUsd` 重读身份、限额和全部预算，保留所有策略检查。控制台记录已超过启动所需的 15 分钟时效，后续若获批须重新核验。[正式核验入口](../../../../scripts/materials-current-quality-operator.ts)

公开响应、控制台记录与持有人审阅单保存在本机 `%USERPROFILE%/.arc-materials/gate-1b/materials-b2/quality-preflight/20261225/`。仓库不保存账户标识、密钥指纹或私有回读。没有生成可运行的授权包或占用启动名额。

### 预审文件保护

20:15 复核。本轮新目录最初继承了两条额外的读写权限。收到专用 key 回读前，已将本轮目录的访问范围收紧为当前用户、SYSTEM 和管理员，未改动上级目录和历史批次。逐项核对 7 个文件的权限、链接和内容摘要，均为独立文件，内容未变。已核对本机补充账本与上次已知账本身份相符。未使用旧授权。

后续新建批次时先核对目录所有者、权限继承和访问范围，再放入隐藏输入脚本或保存账户记录。仅把文件放在相同的上级目录下，无法保证沿用上一批次的访问权限。

## 后续操作边界

1. 仅在专用 key 的精确回读和预算复核完成后，向持有人一次说明实际调额、两组费用、接收方和上述隐私条款，单独取得明确授权。当前没有计时。批准后最长两小时内可发起推理，过期停发。范围只含冻结的 30 份合成资料。
2. 启动前刷新 15 分钟内的账户与隐私证据，复核专用 key 身份、授权的累计上限、全部有效预算、端点、价格、源码、附件及账本。两组 `qualification.promptRevision` 和主组 `authorization.promptRevision` 均须绑定 `clause-coverage-v1`。补充组授权使用本版配置摘要。主组与补充组分别签发、分别记账。
3. 每份最多 1 次推理和 3 次只读回执查询。首份 `resume-01` 计入主组，须核实 chat 和 generation 的请求标识、端点、型号、用量及费用后再继续。主组 24 笔均已配对且结清、未决为零，再核对剩余额度与路由，方可开始补充组。无额外付费探针。发生回执不符、费用不明、重复、超时、额度或路由异常时停发，保留记录，不重发推理。
4. 对 30 笔唯一、已结算的同版回执执行[独立原文和课程验收](operator-check-20261225.md)，保留旧初筛和失败明细。采集完整不代表质量通过。B2 之外的真人资料处理、云端验收、迁移和公开发布均不在本单范围。
