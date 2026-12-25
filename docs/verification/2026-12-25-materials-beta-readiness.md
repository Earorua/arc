# 公开 Beta 的首发差距与证据

2026 年 12 月 25 日。以资料开发分支 `f55f114` 的现有源码核对[公开 Beta 交付计划](../superpowers/plans/2026-12-25-materials-public-beta.md)。当前尚未对普通用户开放。只读核对已有证据，另在内存中调用供应方配置与生产策略的判断函数。未更改源码、资格、授权、额度、数据库或已发布环境。

## 如何处理两个已知漏项

[旧提示的实测](materials-quality-next/kimi-v4/result-20261225-r1.md)有 15/30 份通过原文检查。[修复后的离线回放](materials-quality-next/kimi-v4/offline-20261225.md)是 28/30。两份失败样本都报告 `missing-term-group`，这个错误码本身无法区分风险。

| 合成样本 | 旧响应回放中的差异 | Beta 处理方式 |
| --- | --- | --- |
| `resume-11` | 原句提到本人审阅清单和做会议记录，漏标后一个动作 | 如果仍能看到完整原文，团队成果没有归给个人，未推断独立实施能力，漏标也没有改变课程或顺序，则可列为上线后优化 |
| `resume-12` | 原句提到导师提供 SQL、本人只改日期参数。遗漏 SQL 标签 | 核对实际呈现的归属、未决提示、自评和规划。若出现独立编写、自动提高等级或误改任务，阻止上线。只漏标签且证实无上述影响时才可延期 |

[本机浏览器验证](materials-contribution-browser-preparation/browser/README.md)已证明可以从原句补录 SQL，切换主 JD 后简历仍保留，第一版计划的历史展示相同。没有验证第二次正式保存，也没有测量新提示的真实表现。新版 `contribution-scope-v1` 暂无真实响应。两份历史差异仅用来说明审阅方法，不预先豁免任何样本。

## 生产配置为何还不能直接开放

| 在内存中核对的配置 | 合成质量用途 | 默认应用用途 | 生产策略读取 |
| --- | --- | --- | --- |
| 项目内的旧生产测试样例 | 不适用 | 接受 | 接受 |
| 新版 Modal 简历与 JD 测试样例 | 接受 | 拒绝 | 拒绝 |
| 新版 Modal 补充资料测试样例 | 接受 | 拒绝 | 拒绝 |

上表为离线判断函数的结果，不能证明任何线上端点已获生产资格。实测传输调用为零。使用[现有测试辅助函数](../../tests/helpers/document-production.ts)在内存中构造对照。原[请求清单](materials-quality-next/kimi-v4/contribution-request-bindings.json)中两组资格均为 `false`。只在临时对象中模拟资格成立，分别检查两层限制，未向任何系统写入授权。

- [HTTP 适配器](../../worker/document-executor/provider-http.ts#L64)目前只允许该 V4 策略进入专用质量评测。生产侧须有独立用途和授权。保留 B2 凭据、登记和预算不能进入生产的反例。
- [生产策略](../../worker/document-executor/production-policy.ts#L43)限定旧 Moonshot 端点。新配置需要将实际处理方、端点、模型、提示版本、价格和额度一起核对。[站点](../../app/server/documents/runtime-policy.ts)与[执行器](../../worker/document-executor/runtime.ts)都依赖这些校验。
- [浏览器候选](materials-contribution-browser-preparation/README.md)用于隔离验收，未合入应用。[生产包](../../scripts/lib/materials-production-package.mjs#L143)的关闭模式会同时关闭资料、分析与规划。须独立核实仅停分析时手工路径仍可用。不能把关闭全部功能的回退当作手工兜底验证。

## 离线复核

以下命令仅用于复核上述基线。从具有相同依赖和文档的资料工作树根目录运行。若后续改变策略，保留历史结果并核对新策略对生产和验收凭据的隔离。它不请求密钥，不创建授权文件。

```powershell
@'
import {readFileSync} from "node:fs"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
let external=0
globalThis.fetch=async()=>{external++; throw Error("offline")}
const read=p=>readFileSync(p,"utf8")
const load=async p=>{const m=await import(p);return m.default??m}
const { isDocumentProviderQualified,calculateDocumentReservation }=await load('./worker/document-executor/provider-http.ts')
const { readDocumentProductionRelease }=await load('./worker/document-executor/production-policy.ts')
const { readDocumentSitePolicy }=await load('./app/server/documents/policy.ts')
const { productionFixtureSettings }=await load('./tests/helpers/document-production.ts')
const { documentAcceptanceConfigurationDigest }=await load('./worker/document-executor/acceptance-policy.ts')
const dir='docs/verification/materials-quality-next/kimi-v4/'
const raw=read(dir+"contribution-request-bindings.json")
assert.equal(createHash("sha256").update(raw).digest("hex"),"dbb3cc70b68908a4ec5df835c33b193eff201d7d53abffd491edbb0259697ba4")
const bindings=JSON.parse(raw)
const fixture=await productionFixtureSettings()
const {analysis:oldConfig}=readDocumentSitePolicy(fixture.environment)
const oq=fixture.qualification
const fixtureAccepted=isDocumentProviderQualified(oldConfig,oq)&&!!readDocumentProductionRelease(fixture.environment,oldConfig,oq,calculateDocumentReservation(oldConfig,oq))
assert.ok(fixtureAccepted)
const observed=[]
for(const [group,{config,qualification}] of Object.entries(bindings.configurations)){
  assert.equal(qualification.qualified,false)
  const q={...qualification,qualified:true}
  const env={ARC_DOCUMENT_PRODUCTION_AUTHORIZATION:JSON.stringify({...fixture.authorization,configurationSha256:await documentAcceptanceConfigurationDigest(config,q)})}
  const synthetic=isDocumentProviderQualified(config,q,"verbatim-quality")
  const defaultSite=isDocumentProviderQualified(config,q)
  const releaseMetadata=!!readDocumentProductionRelease(env,config,q,calculateDocumentReservation(config,q))
  assert.deepEqual([synthetic,defaultSite,releaseMetadata],[true,false,false])
  observed.push({group,synthetic,defaultSite,releaseMetadata})
}
const replay=JSON.parse(read(dir+"replay-20261225-clauses.json"))
const exceptions=replay.documents.filter(d=>d.replayStatus!=="passed").map(({documentId,sourceIssues})=>({documentId,sourceIssues}))
assert.deepEqual(exceptions.map(r=>r.documentId),['resume-11','resume-12'])
assert.equal(external,0)
console.log(JSON.stringify({fixtureAccepted,observed,exceptions,external}))
'@ | node --import tsx --input-type=module -
```

预期旧测试样例 `fixtureAccepted=true`，两组新样例均为 `synthetic=true`、`defaultSite=false`、`releaseMetadata=false`，`external=0`。前者代表在旧测试样例下可以构造生产策略对象，不表示已执行生产就绪握手。
