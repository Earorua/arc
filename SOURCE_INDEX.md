# Arc 源码入口

| 工作范围 | 源码与说明 |
| --- | --- |
| 网站、界面与日常开发 | [master](https://github.com/Earorua/arc/tree/master)。从最新主线创建独立任务分支。 |
| 英文版历史发布 | 查看[发布基线和源码定位](docs/source/README.md)，区分发布版本与后续开发版本。 |
| 简历、JD 和补充资料 | [资料开发分支](https://github.com/Earorua/arc/tree/codex/materials-replan-recovery-20261106)。此功能尚未发布，使用该分支的技术检查点和验证工具。 |
| 品牌素材 | [源素材与导出说明](docs/brand/)及[网站资源](public/brand/)。 |

开始前检查工作区状态与远程分支差异。保留未提交修改，避免直接复制历史版本覆盖当前实现。每次提交的 Git 版本号标识对应源码快照。可用 `git log -- <路径>` 追溯已归档的方案和验证记录。历史记录用于追溯，不能作为操作授权。

```sh
git status --short --branch
git fetch origin
git rev-list --left-right --count origin/master...HEAD
```

开发流程见[贡献指南](CONTRIBUTING.md)。本地运行见[中文说明](README.zh-CN.md)和[English README](README.md)。安全问题请按[安全说明](SECURITY.md)私下报告。

[资料开发状态与已知限制](docs/source/materials.md) · [离线验证](docs/verification/README.md)
