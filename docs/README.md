# devdock 文档

本目录包含面向使用者的中文指南与示例文档库；项目总览、功能、架构、完整命令表与验证结果在仓库根目录的 [README](../README.md)。

## 用户指南

| 文档                                                  | 内容                                                                                                                                                                         |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [安装与快速开始](./guide/installation.md)             | 前置条件、安装、`init` 向导、首次启动验证、WSL/Linux/macOS/Windows 注意事项                                                                                                  |
| [配置参考](./guide/configuration.md)                  | 配置文件位置与优先级、所有字段/默认值、环境变量、TLS、修改配置流程                                                                                                           |
| [反向代理与路由](./guide/proxy.md)                    | 路由字段、匹配优先级、轮询、健康检查、SSE/WS、请求头、错误码、SSRF 白名单                                                                                                    |
| [文档库、索引与搜索](./guide/search.md)               | 文档根与扫描规则、frontmatter/分类、相对链接与资源、增量索引、FTS5 trigram 与 LIKE 回退                                                                                      |
| [从 GitHub / Gitea 导入 docs](./guide/docs-import.md) | sparse-checkout 导入原理、URL 形式（GitHub `/tree`、Gitea `/src/branch\|tag`、`/gitea` 前缀）、`docs add/sync/list`、`repos/` 与 source 元数据、私有仓库认证、失败回滚与清理 |
| [Docker 部署：Gitea 与 Runner](./guide/docker.md)     | Compose 生成规则、三种暴露模式、管理员、runner token、可选 Postgres（`gitea.database`）、`dockerJobs` 风险、备份与清理                                                       |
| [故障排查](./guide/troubleshooting.md)                | Docker socket、端口、502/504、Web 未构建、runner 未上线、索引错误、重置清理                                                                                                  |
| [安全边界](./guide/security.md)                       | 威胁模型、token/TLS/CORS、Markdown 清洗、SSRF、Docker 风险、明确不做范围                                                                                                     |

## 示例文档库

[docs/sample/](./sample/README.md) 是一套可直接被 devdock 索引的中文示例库（13 篇 Markdown）：

- 科研项目：`research/`（项目进度、参考文献、IDEA、实验记录）
- 课程笔记：`course/`（本科两篇 + 研究生一篇，含中文文件名）
- 文献库：`literature/`（Attention、RAG 文献卡片与卡片模板）
- 图书章节：`book/`（DDIA、D2L、统计学习方法阅读笔记）
- 本地资源：`assets/` 下两张安全 SVG（含一个中文文件名，用于验证路径编码）

示例文档包含 GFM 表格、任务列表、代码块、引用、相对 `.md` 互链与本地图片；所有示例日期为 2026 年，frontmatter 字段为 `title` / `tags` / `date` / `category` / `description`。

快速自检：

```bash
node scripts/check-docs.mjs          # 检查 frontmatter、相对链接、图片与四类覆盖
node scripts/check-docs.mjs --verbose
```

> 该脚本是轻量静态检查（不依赖第三方包）；真正的 YAML 校验、渲染、清洗与索引由 `@devdock/core` 及真实运行验证。

## 内部实现文档

- [engineering-contract.md](./engineering-contract.md)：并行开发的内部接口约定（包结构、模块契约、验收命令）。它是实现依据，不是用户指南；若与最终实现有出入，以实际代码与用户指南为准。

## 常用入口

- 首次使用：从 [安装与快速开始](./guide/installation.md) 开始，或直接阅读 [README 的快速开始](../README.md#快速开始3-步)
- 只想写文档：看 [文档库、索引与搜索](./guide/search.md) 与 [示例库导览](./sample/README.md)
- 想直接从 GitHub / Gitea 仓库导入 `docs`：看 [从 GitHub / Gitea 导入 docs](./guide/docs-import.md)
- 8080 网关有问题：看 [proxy.md](./guide/proxy.md) 与 [故障排查](./guide/troubleshooting.md)
- Web 顶栏右侧可切换三态主题（浅色 / 深色 / 跟随系统）；排错见 [主题切换 / 深色模式不生效](./guide/troubleshooting.md#主题切换--深色模式不生效)
- 想了解安全边界：看 [security.md](./guide/security.md)
