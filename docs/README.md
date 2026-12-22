# devdock 文档

本目录包含面向使用者的中文指南与示例文档库；项目总览、功能、架构、完整命令表与验证结果在仓库根目录的 [README](../README.md)。

## 用户指南（7 篇）

| 文档                                                  | 内容                                                                                                                                                                                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [安装与快速开始](./guide/installation.md)             | 前置条件（Node/pnpm；git 仅 docs 导入可选）、`init` 向导、首次启动验证、主题、WSL/Linux/macOS/Windows 注意事项                                                                                     |
| [配置参考](./guide/configuration.md)                  | 配置文件位置与优先级、v0.3.0 全部字段/默认值、环境变量、TLS、从 v0.2.x 升级、修改配置流程                                                                                                          |
| [反向代理与路由](./guide/proxy.md)                    | 通用路由字段、匹配优先级、轮询、健康检查、SSE/WS、请求头、错误码、SSRF 白名单；Gitea 等仅作为外部 upstream 示例                                                                                    |
| [文档库、索引与搜索](./guide/search.md)               | 文档根与扫描规则、frontmatter/分类、相对链接与资源、增量索引、FTS5 trigram 与 LIKE 回退、GitHub/Gitea 文档导入                                                                                     |
| [从 GitHub / Gitea 导入 docs](./guide/docs-import.md) | sparse-checkout 导入原理、URL 形式（GitHub `/tree`、Gitea `/src/branch\|tag`、部署前缀）、`docs add/sync/list`、`repos/` 与 source 元数据、私有仓库认证、失败回滚与清理（Gitea 由你自行部署/托管） |
| [故障排查](./guide/troubleshooting.md)                | 端口、代理 502/504/403/404/503、Web 未构建、主题切换、索引/搜索、配置与启动、日志、v0.2 升级/旧 Docker 资源、重置清理                                                                              |
| [安全边界](./guide/security.md)                       | 威胁模型、token/TLS/CORS、Markdown 清洗、SSRF、本机限制、docs-import Git 凭据、明确不做范围                                                                                                        |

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

## 常用入口

- 首次使用：从 [安装与快速开始](./guide/installation.md) 开始，或直接阅读 [README 的快速开始](../README.md#快速开始3-步)
- 只想写文档：看 [文档库、索引与搜索](./guide/search.md) 与 [示例库导览](./sample/README.md)
- 想直接从 GitHub / Gitea 仓库导入 `docs`：看 [从 GitHub / Gitea 导入 docs](./guide/docs-import.md)
- 8080 网关有问题：看 [proxy.md](./guide/proxy.md) 与 [故障排查](./guide/troubleshooting.md)
- Web 顶栏右侧可切换三态主题（浅色 / 深色 / 跟随系统）；排错见 [主题切换 / 深色模式不生效](./guide/troubleshooting.md#主题切换--深色模式不生效)
- 从 v0.2.x（含 Docker/Gitea 部署）升级：看 [配置参考 §7](./guide/configuration.md#7-从-v02x-升级到-v030) 与 [故障排查：从 v0.2 升级](./guide/troubleshooting.md#从-v02-升级--docker-移除)
- 想了解安全边界：看 [security.md](./guide/security.md)

## 说明

- **v0.3.0 已移除 Docker/Gitea/runner/Postgres 部署**：devdock 现在是纯本机的文档库 + 搜索 + 通用代理 + 文档导入工具，不再需要 Docker，也不再提供 `up/down/restart/logs` 命令、`gitea.*`/`runner.*` 配置、自动 `gitea` 路由、Web `/services` 页面或 `/api/v1/docker/*` 接口。
- 旧 v0.2.x 的 `gitea`/`runner` 配置段会被自动忽略（`init --yes` 重写后移除）；旧 Docker 容器/卷/数据不在 devdock 管理范围，请自行评估清理。
- 用户指南共 7 篇；示例库 13 篇 + 2 张 SVG；文档自检结果以 `node scripts/check-docs.mjs` 实际输出为准。
