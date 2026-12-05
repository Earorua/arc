# Kimi V4 只读联网核验

2026 年 12 月 5 日，资料开发分支按持有人授权核对 B2 候选。候选源码为 `efa0ee75b08aff8aef30670b6f3651243be95502`，30 份冻结请求的清单摘要为 `01b782ce9e6a306bf8df9cf07bf919a0ce12a743d8d492626340cba526d18981`。本次授权范围是读取端点、条款和账户设置。V4 真实采集仍待独立授权。[候选与验收范围](quality-preparation.md)

## 端点和价格

OpenRouter 当日的公开模型目录中，MoonshotAI 最近收录的 Kimi 版本是 10 月 23 日的 K3.1 Pro，另有同版本的批处理入口。本候选使用同步标准端点。[OpenRouter 模型目录](https://openrouter.ai/api/v1/models) · [Kimi 官方发布说明](https://www.kimi.ai/blog/kimi-k3-1-pro)

北京时间 22:57，V4 正式目录核验命令成功。23:01 再用同一校验器读取并保存两个公开目录的原始响应。两次核对均匹配模型 `moonshotai/kimi-k3.1-pro` 和路由 `modal/mxfp4`。两份已保存目录各有一条匹配，均显示 `Modal | moonshotai/kimi-k3.1-pro-20261023`、标准层级、MXFP4 和可用状态。严格目录的 `safety_retention` 为 `false`。校验器实查了 `max_tokens`、`response_format` 和 `reasoning`。上下文为 1,048,576 token，单次输出上限为 943,718 token，覆盖候选所需的 16,000 输入和 4,096 输出。两份目录未返回成功端点 UUID，正式采集时仍需用首份资料的成对回执核对实际执行端点。[普通端点目录](https://openrouter.ai/api/v1/models/moonshotai/kimi-k3.1-pro/endpoints) · [严格 ZDR 目录](https://openrouter.ai/api/v1/endpoints/zdr)

23:08 保存的 OpenRouter 模型页同时列出 `modal/mxfp4` 的配置和按端点汇总的用量，两处都指向候选预期的 UUID `42406f15-f64c-4bae-95b7-d03877cfff58`。该端点的训练、平台训练、提示词存储、允许发布、安全保留五项政策字段均为 `false`。模型页原始响应 SHA-256 为 `bcbc84cf62aa232456b980a47cb4e06fa3a50033175fe26be405b00f3199d1bc`。[OpenRouter 模型页](https://openrouter.ai/moonshotai/kimi-k3.1-pro)

两份目录和 Modal 模型页的费率一致，每百万 token 输入 2.00 美元、缓存读取 0.20 美元、输出 10.00 美元。按输入全价预留，每份最多 0.072960 美元，前 24 份 1.751040 美元，后 6 份 0.437760 美元，合计 **2.188800 美元**。拟议费用上限为每份 0.075 美元、分组 2.00 和 0.45 美元、合计 2.45 美元。本次推理请求 0，推理费用 0。[Modal 模型价格](https://modal.com/library/moonshot/kimi-k3-1-pro)

| 23:01 保存的目录 | 原始响应 SHA-256 |
| --- | --- |
| 普通模型端点 | `107b45eb5c7ded1bf4e3f186a632e473a1479eb2a162d4c098dff137fe90c8e2` |
| 严格 ZDR 端点 | `866fbf1baf57dc0ed84bc6d4afbd0fa99517145ce18466547b50f6a87fc3ffad` |

两份响应及字段摘要保存在本机 `%USERPROFILE%/.arc-materials/gate-1b/materials-b2/quality-preflight/20261205/route-20261205T150103665Z/`。后续重新读取动态目录时应对照模型、路由、价格和隐私字段。

## 公开隐私边界

Modal 声明由其自身承载推理，默认不存储输入输出，也不以资料训练模型。Modal 会复用 KV 缓存。OpenRouter 的 ZDR 允许上游隐式内存缓存。所查公开页面未给出该端点缓存的最长保留时间。OpenRouter 的政策还列明在途 CSAM 筛查、对被标记内容的人工复核、报告及依法保留例外。上述边界需要在本轮合成资料授权中确认。[Modal Model APIs](https://modal.com/products/model-apis) · [OpenRouter ZDR 政策](https://openrouter.ai/docs/guides/features/zdr)

## 账户核验

北京时间 23:04 完成已登录 OpenRouter 控制台回读。Credits 和专用工作区均属于当前 Personal 账户。金额依照验收器规则只取界面显示值的整美元下界，这个下界已覆盖拟申请的 2.45 美元。工作区未设额外预算。Keys 页面列出的唯一专用 key 采用累计额度，页面显示的剩余空间不足以容纳这轮预算。界面显示金额与核验时间保存在本机受控目录，密钥仅通过持有人的本机隐藏输入使用。

| 核验位置 | 实际观察 |
| --- | --- |
| `materials-b2-zdr` 的指派表和配置 | 目标为 `materials-b2`。All other models 已启用 ZDR，选中 ZDR only，Allow Safety Retention 已关闭。付费训练、免费训练和免费发布提示词三项均关闭。 |
| 账户 Privacy | 工作区的 1% 数据折扣授权关闭。账户允许免费训练端点，专用 key 的护栏进一步排除了这些端点。 |
| 工作区 Observability | 正文输入输出日志关闭。Traces 显示尚待选择第一个目的地，外部追踪目的地为 0。 |
| 工作区 BYOK、Presets | Modal 显示未配置，强制 BYOK 关闭，工作区没有预设。 |
| 平台响应缓存 | 冻结请求没有缓存指令或预设，发送入口只设置内容类型与鉴权头。OpenRouter 平台响应缓存要求显式请求头。上游 KV 缓存边界仍适用。[平台响应缓存](https://openrouter.ai/docs/guides/features/response-caching) · [发送入口](../../../../worker/document-executor/provider-http.ts) |

**23:07 完成专用 key 的精确回读。** 一次 `GET /api/v1/key` 返回的 key 指纹、持有人、组织字段和工作区均与 11 月 22 日保存的原记录一致。只有一项有效预算，预检唯一未满足项是专用 key 剩余额度不足。按实际累计用量加 2.45 美元，向上取整到美分，所需累计上限为 **3.75 美元**。调整幅度为 **0.75 美元**。账户 Credits 足够，本轮无需充值。[正式验收入口](../../../../scripts/materials-current-quality-operator.ts)

## 下一次独立授权

待持有人决定的授权单编号为 `kimi-v4-modal-quality-20261205-r1`。本机受控目录保存当日回读、精确计算和持有人审阅单，仓库内的候选草案保持未签发。下一步是单独批准专用 key 调额和两组合成资料验收。批准后两小时内可启动推理，启动时需有 15 分钟内的账户与隐私读数并复核最新端点。首份配对回执通过后继续同组。30 份实际回执仍待采集，现有资料不能证明 V4 已通过模型质量验收。[待授权草案](proposal.json) · [冻结范围和费用分组](quality-preparation.md)
