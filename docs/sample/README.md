---
title: 'sciwork 示例文档库导览'
tags: ['示例', '导航', 'sciwork']
date: '2026-03-20'
description: 'sciwork 示例文档库的导览：按主题组织的目录、frontmatter 写法、相对链接与本地图片约定。'
---

# sciwork 示例文档库导览

> 这是一套可直接作为 sciwork 文档仓库内容的中文示例文档库。v0.4.0 起文档只来自 GitHub / Gitea 仓库：请先把包含这些文件的仓库推送到 GitHub / Gitea，再用 Web 工作台「添加仓库」或 HTTP API（`POST /api/v1/docs/repos`）/ MCP `add_doc_repo` 导入；本地目录不会自动索引。**v0.9.x 无 CLI**（旧 `docs add` 命令已随 CLI 删除）。内容按主题组织为 `research/`、`course/`、`literature/`、`book/` 目录（**目录名只作内容组织**）；sciwork 的**仓库分类**是全局字典（导入时选择/之后在仓库详情设置，默认种子 科研仓库/软件仓库/课程笔记仓库），文档标签来自 frontmatter `tags` 并由所属仓库的标签字典解析。
> 示例中的 project Alpha 为虚构项目，人物、实验数字与内部材料仅用于演示，不代表真实研究结论。

## 这套示例演示了什么

| 能力                             | 在哪里可以看到                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------- |
| 按主题组织的示例目录             | `research/`、`course/`、`literature/`、`book/`（目录名仅作内容组织）            |
| 中文 frontmatter 与标签          | 每篇文档顶部的 `title`、`tags`、`date`、`description`                           |
| 相对 `.md` 互链                  | 下方导航全部是相对路径，重写后仍在站内跳转                                      |
| 本地图片与中文路径               | 科研文档引用 `assets/research-loop.svg`，文献卡片引用 `assets/文献阅读闭环.svg` |
| GFM 表格、任务列表、代码块、引用 | 各篇文档中均有使用                                                              |
| 数学公式 `$...$` / `$$...$$`     | `course/graduate/凸优化笔记.md`（2 个 `$$` 块 + 3 个行内 `$...$`；KaTeX）       |
| 中文文件名                       | `course/graduate/凸优化笔记.md`、`literature/文献卡片模板.md`                   |

## 内容导航（按主题目录）

### 科研项目

- [项目 Alpha：面向个人知识库的语义检索](./research/project-alpha.md) —— 阶段进度、里程碑、参考文献与 IDEA
- [IDEA：从链接网络到语义图谱](./research/idea-semantic-graph.md) —— 一个可证伪的研究设想
- [实验记录模板与 2026-W12 记录](./research/experiment-log.md) —— 实验留痕与复盘

### 课程笔记

- [操作系统：进程、线程与调度](./course/undergraduate/operating-systems.md) —— 本科课程复习笔记
- [数据库：事务与隔离级别](./course/undergraduate/databases.md) —— 本科课程复习笔记
- [凸优化笔记：梯度下降与收敛性](./course/graduate/凸优化笔记.md) —— 研究生课程专题整理

### 文献库

- [文献卡片：Attention Is All You Need](./literature/attention-is-all-you-need.md) —— Transformer 原始论文
- [文献卡片：Retrieval-Augmented Generation](./literature/rag-lewis-2020.md) —— RAG 原始论文
- [文献卡片模板与填写说明](./literature/文献卡片模板.md) —— 卡片怎么写、怎么连

### 图书章节

- [《数据密集型应用系统设计》第 5 章：复制](./book/reading-notes/ddia-ch05-replication.md)
- [《动手学深度学习》第 3 章：线性回归](./book/reading-notes/d2l-ch03-linear-regression.md)
- [《统计学习方法》第 2 章：感知机](./book/reading-notes/sl-perceptron-ch02.md)

## 怎么写一篇能被正确索引的文档

1. 文件放在 `docs/sample/` 的某个子目录下，扩展名为 `.md` 或 `.markdown`。
2. 顶部写 YAML frontmatter；当前支持的字段为 `title`、`tags`、`date`、`description`（都可选，但建议按示例填写）：

   ```yaml
   ---
   title: '文章标题'
   tags: ['标签一', '标签二']
   date: '2026-03-18'
   description: '一句话摘要，会出现在文档列表卡片里。'
   ---
   ```

   **`category` 字段已废弃并被索引器忽略**：不会出现在文档详情、列表或统计中，也不会影响搜索/标签；新文档不需要写。

3. `tags` 支持数组或字符串（逗号/空白分隔）；导入仓库后按所属仓库的活跃标签字典解析，未定义标签默认忽略（`autoRegisterTags=true` 时自动登记；关闭时忽略；已软删标签需显式恢复）。`category` 不是文档标签来源。
4. 正文用标准 GFM。相对 `.md` 链接会重写为站内文档地址；相对图片会重写为资源地址。
5. 不要用 `../` 跳出文档根目录；越界链接会被置为 `#`，越界图片会被清空。

## 图片

![研究闭环示意图](./assets/research-loop.svg)

> 图片来自本示例库的 `assets/` 目录，由 sciwork 的静态资源接口提供；SVG 会带沙箱 CSP 返回。

## 继续阅读

- 想了解如何运行/部署：回到仓库根目录阅读 `README.md`（方式一 Node 部署：`node scripts/init-config.mjs` → `pnpm build` → `node dist/server/index.js`；也支持 systemd 与可选 Docker）。
- 想了解导入/搜索：阅读 `docs/guide/docs-import.md` 与 `docs/guide/search.md`；配置与排错看 `docs/guide/installation.md`、`docs/guide/configuration.md` 与 `docs/guide/troubleshooting.md`。
