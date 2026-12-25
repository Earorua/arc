# 新版贡献提取与浏览器验收的离线兼容性

2026 年 12 月 25 日。**[候选补丁](prepared.patch.txt)保存在文档中，尚未合入应用。** 本次在 `c19aef1` 的独立副本中复现、修正并核对了浏览器验收所需的配置、模拟服务、授权登记和英文同意界面。没有取用账户密钥、调用模型、登记有效授权、执行远程迁移或部署。B2 仍以[未签发的候选](../materials-quality-next/kimi-v4/contribution-scope-20261225.md)和[当前预审](../materials-quality-next/kimi-v4/read-only-preflight-20261225-contributions.md)为准。此次不产生模型质量、云端或发布证明。

## 变更依据

[前一版补丁](../materials-clause-browser-preparation/README.md)依赖单一的 `CLAUSE_COVERAGE_REVISION`。当前候选在 `provider-http.ts` 中改为用 `VERBATIM_REVISIONS` 识别新旧两版，直接检查旧补丁会在该文件第 9 行失败。在隔离副本中只调整补丁上下文，保留当前校验器和解码修复，其余 17 个文件与旧补丁的摘要一致。

在这个基础上换入[新请求清单](../materials-quality-next/kimi-v4/contribution-request-bindings.json)进行测试，先得到 5 项失败。旧版本仍能用于浏览器配置，新版本却无法完成配置、登记或模拟。数据库还允许用无名称的默认额度登记新版配置。另有 1 项界面测试表明，外发前的说明缺少用量元数据和匿名分类。

## 修订内容

- 将浏览器验收限定为 `contribution-scope-v1` 及主组 24 份冻结合成简历和 JD。旧版继续支持 B2 历史证据核对，不能用于新浏览器模式。普通流量、生产模式及另外 6 份补充资料不能通过此入口。
- 对外验收配置固定到 OpenRouter 和 Modal，策略版本 `2026.11.22`。登记工具、本地数据库约束和执行器都要求匹配 `b4-kimi-k31-pro-modal-contributions-v1` 及对应配置摘要。不能借用默认额度、旧计划或 B2 的授权。执行仍须匹配用户、资料版本、授权时段和单次发送许可，核对每笔回执。
- 私有模拟服务固定使用 `.invalid` 地址及独立的内部策略版本 `2026.12.25`。模拟与外发切换会清除页面勾选，模拟同意记录无法授权外发。外发勾选前的英文说明包括接收方、严格 ZDR、未明确时长的内存缓存、用量元数据、匿名分类及筛查与依法保留的例外。[OpenRouter 数据处理说明](https://openrouter.ai/docs/guides/privacy/data-collection)
- 此补丁和其他浏览器候选共用迁移序号 `0006`，只应选择与通过验收的候选匹配的一份。没有把任何浏览器补丁叠加到当前应用。正式整合前须审阅目标库当前版本及已存在登记。

## 核对结果

| 检查 | 本次证据 |
| --- | --- |
| 产品分段与请求 | 私有模拟和本地拦截的验收路径各覆盖同一组 24 份合成资料，按顺序捕获的请求体摘要一致。每份 4,033 至 4,117 字节。页面分段编号与 B2 的评测分段不同，24 个请求体摘要均与 B2 不同 |
| 运行和费用控制 | 在本地构造 24 对成功回执。拒绝未登记、错版、改文、改分段、无发送许可、默认额度登记及重复提交。私有模拟服务打包后对 24 份均返回有原文定位的候选 |
| 临时 D1 | 在 Miniflare 核对新建与升级路径。保留 3 份历史登记、72 条用例、1 条回执、1 条暂停记录、原有触发器及生产登记。冲突回滚，外键违规和外部请求均为零 |
| 相关测试 | [清单](manifest.json)记录的 14 个 Vitest 套件合计 224 项通过，按套件去重。覆盖新旧版本隔离、预算、持久化和重启、撤销、同意界面和手工兜底 |
| 静态检查和补丁 | 17 个变更的 TypeScript 文件及其依赖通过类型检查，ESLint 零错误、零警告。用另一临时索引从相同基线应用补丁，Git 树和 18 个文件的 SHA-256 均与测试副本一致 |

首次运行 Miniflare 时，沙箱临时目录下的 SQLite 返回 `SQLITE_CANTOPEN`。保留拦截并使用普通本机临时目录，私有模拟服务 15 项、持久化运行时 13 项及本地 D1 升级检查通过。两个套件均计入上表一次。初次定向类型检查遗漏了仓库的环境声明和测试初始化，纳入 `worker-configuration.d.ts` 与 `tests/setup.ts` 后通过。

主组的模拟核账返回空提取，私有模拟服务只选取一段可定位的引文。以上均不能证明模型能正确识别个人分工。没有重复执行原生规划 14 场景、全仓测试或历史 Chromium 回放。[此前的 Chromium 结果](../materials-clause-browser-preparation/browser/README.md)只说明旧候选的行为。

后续[本地浏览器复核](browser/README.md)已在同一隔离副本中完成。使用三份已封存的旧版合成响应，验证简历补正、切换主 JD、保存第一版计划和重新读取历史。独立记录于[浏览器结果](browser/result.json)，上表的兼容性检查清单保持原样。新版模型质量与云端验证仍待完成。

## 复核方法

从仓库根目录只读核对补丁适用性。

```powershell
git apply --check --whitespace=error docs/verification/materials-contribution-browser-preparation/prepared.patch.txt
```

[清单](manifest.json)含基线和补丁摘要、测试路径及浏览器请求摘要。请求摘要将每份正文的 UTF-8 字节做 SHA-256，再按照语料顺序对十六进制摘要数组的紧凑 JSON 做 SHA-256。需要重现时仅在独立测试副本应用该补丁，使用清单中的测试路径。将[本地 D1 检查](verify-local-contribution-upgrade.mjs.source.txt)放在副本根目录后以 Node 和 `tsx` 运行。全部用例均为模拟。对外验收和部署须另行授权。
