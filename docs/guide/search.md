# 文档库、索引与搜索

> 适用于 devdock 0.3.x。示例文档库见 [docs/sample/](../sample/README.md)，代理见 [proxy.md](./proxy.md)，GitHub/Gitea 仓库导入见 [docs-import.md](./docs-import.md)。

devdock 把一组本地 Markdown 目录索引进 SQLite，提供中文可用的全文搜索。**索引与搜索全部在本机完成**，不调用外部服务，也不需要把文档上传到任何地方。

## 1. 三分钟上手

```bash
# 1) 重新索引（服务运行中时优先调用 API）
pnpm devdock index

# 2) 查看索引状态与错误
curl -s http://127.0.0.1:3001/api/v1/docs/stats

# 3) 搜索（未配置 apiToken 且在本机访问时无需鉴权）
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索&pageSize=5'
```

也可以在 Web 管理台：

- `/` 文档库：搜索框（输入后 250ms 防抖）、分类标签页、目录/标签过滤、分页；
- `/docs/<文档ID>`：正文、目录（TOC）、元信息；
- `/index`（索引）：文档数、标签数、目录分布、索引错误、重建按钮。

> 搜索框为空时页面展示文档列表，不会请求搜索接口。只有输入非空查询才调用 `GET /api/v1/search`。

## 2. 文档如何进入索引

### 2.1 配置的文档根

`docs.roots` 中每个 `{ name, path }` 是一个文档根：

```yaml
docs:
  roots:
    - name: sample
      path: /home/you/devdock/docs/sample
  watch: true
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
```

- `name` 是文档 ID 的第一段，只能包含字母、数字、点、下划线、连字符，最大 40 字符，且不区分大小写唯一；
- `path` 可以是绝对路径、`~` 或相对配置文件所在目录的路径；
- `pnpm devdock init` 默认把仓库的 `docs/sample`（存在时）登记为名为 `sample` 的根；
- `pnpm devdock docs add <url>` 会把 GitHub / Gitea 仓库内的 `docs` 子目录 sparse-checkout 到 `<dataDir>/repos/<rootName>/<subdir>`，以 `{name, path: <repoDir>/<subdir>}` 追加到 `docs.roots`；详见 [从 GitHub / Gitea 导入 docs](./docs-import.md)。

### 2.2 扫描规则

| 规则       | 行为                                                                                                                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 扩展名     | 只索引 `.md` 与 `.markdown`（不区分大小写）                                                                                                                                                                             |
| 忽略目录   | `ignore` 列表按**路径段**匹配；默认忽略 `.git`、`.obsidian`、`.trash`、`node_modules`、`dist`、`coverage`；任何以 `.` 开头的路径段也会被跳过                                                                            |
| 文件大小   | `size > docs.maxFileBytes` 的文件不解析，并记录一条索引错误（同时移除该文档的旧索引）                                                                                                                                   |
| 符号链接   | `realpath` 后必须仍位于 `realpath(root)` 内；越界链接跳过；根内 symlink 文件可跟随；根内 symlink 目录仅在其真实目标尚未被规范路径遍历时跟随（规范 relPath 优先、防环/防重复，如 `linked-dir -> research` 不会重复索引） |
| 根目录缺失 | 记录一条 root 级错误（id 为根名称），不阻塞其他根；该根的旧文档会被清理                                                                                                                                                 |
| 错误隔离   | 单个文件解析失败只影响该文件，其它文件继续索引；错误信息截断到 1000 字符以内                                                                                                                                            |

### 2.3 文档 ID 与目录

```text
文档 ID  = <rootName>/<相对 POSIX 路径>
目录     = 文档 ID 的 dirname（不含文件名）
```

示例：`docs/sample/research/project-alpha.md` 在根 `sample` 下得到 ID `sample/research/project-alpha.md`，目录 `sample/research`。

文档 ID 允许中文与空格；API 路径与页面路由按 `/` 分段做 `encodeURIComponent` 编码。例如：

```text
/docs/sample/literature/%E6%96%87%E7%8C%AE%E5%8D%A1%E7%89%87%E6%A8%A1%E6%9D%BF.md
```

> 示例库特意包含中文文件名与中文图片名，用于验证这条路径的编码处理。

## 3. frontmatter 与分类

顶部使用 YAML frontmatter（`---` 包起来）。示例：

```yaml
---
title: '项目 Alpha：面向个人知识库的语义检索'
tags: ['科研', '语义检索', '项目进度', 'RAG']
date: '2026-03-18'
category: 'research'
description: '一句话摘要，会出现在文档卡片里。'
---
```

| 字段          | 类型与限制                                                                                      | 缺省 / 回退                                       |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `title`       | 字符串，1–200 字符（trim 后）                                                                   | 第一个 `h1` 的纯文本；再退回文件名（去扩展名）    |
| `tags`        | 字符串数组（也接受逗号/中文逗号/空白分隔的字符串），每个 ≤60 字符、最多 40 个，不区分大小写去重 | 空数组                                            |
| `date`        | 字符串（≤50 字符）；YAML 日期会被规范成 ISO 字符串                                              | `null`                                            |
| `category`    | 字符串（≤30 字符），按别名归一化                                                                | 由路径推断；仍无法推断则为 `other`                |
| `description` | 字符串，≤4000 字符；纯空白视为未提供                                                            | `null`；列表卡片显示 `excerpt`（正文前约 200 字） |

frontmatter 解析失败、YAML 非法、`category` 非法或标签不合法时，该文件会出现在索引错误中，不会进入文档库。`---js` 之类的非 YAML/JSON frontmatter 也会明确报错。

### 3.1 分类

固定五类：

| `category` 值 | 中文标签 | 路径推断关键字（目录名）                                                      |
| ------------- | -------- | ----------------------------------------------------------------------------- |
| `research`    | 科研项目 | `research`、`科研`、`科研项目`、`项目`、`project`                             |
| `course`      | 课程笔记 | `course`、`courses`、`课程`、`课程笔记`、`本科`、`研究生`、`lecture`、`notes` |
| `literature`  | 文献库   | `literature`、`文献`、`文献库`、`paper`、`papers`、`references`               |
| `book`        | 图书     | `book`、`books`、`图书`、`书籍`、`reading`                                    |
| `other`       | 其他     | 以上都没有匹配到                                                              |

规则要点：

1. **frontmatter 的 `category` 优先**，支持中文别名（如 `科研项目`、`课程笔记`、`文献库`、`图书`、`其他`）；
2. 否则按**目录段**推断：从最外层开始逐段检查；先精确命中别名，再做关键字包含匹配；都不命中则为 `other`；
3. 文件本身的名字不参与推断——`research/`、`course/`、`literature/`、`book/` 是示例库使用的四类目录名，最稳妥；
4. 目录可以嵌套，例如 `course/graduate/凸优化笔记.md` 由 `course` 段判为 `course`；`book/reading-notes/...` 同理。

## 4. Markdown 渲染

渲染管线：`gray-matter` 解析 frontmatter → `markdown-it`（`html: true`、表格、删除线、任务列表、自动链接、标题锚点）→ `highlight.js` 代码高亮 → `sanitize-html` 白名单清洗。

支持：

- GFM 表格、删除线、任务列表（只读复选框）、自动链接；
- 标题锚点与目录提取（中文标题、重复标题去重）；
- 围栏代码块高亮（未知语言也会安全转义并标注 `data-language`）；
- 相对 `.md` 链接与相对图片重写（见下）；
- 白名单内的原生 HTML：`details`/`summary`、`kbd`、`sup`/`sub`、`figure`/`figcaption` 等。

**不做**：math/LaTeX 渲染、Mermaid 图表渲染、目录嵌入、自定义容器语法。这些内容会按普通文本或代码块显示。

### 4.1 相对链接与图片

只重写**相对路径**（不以 `/`、`#`、协议或 `//` 开头）：

| 原链接                                                        | 重写结果                                          |
| ------------------------------------------------------------- | ------------------------------------------------- |
| `./experiment-log.md`、`../literature/rag-lewis-2020.md#方法` | `/docs/<编码后的目标文档 ID>`，保留 `?query#hash` |
| `../assets/research-loop.svg`                                 | `/api/v1/assets/<编码后的目标资源 ID>`            |
| `https://…`、`mailto:…`、`/docs/…`、`#anchor`                 | 保持不变（交给清洗器检查协议）                    |

目标 ID 按「当前文档所在目录 + 相对路径」规范化后拼接根名称。如果目标越出文档根（例如根内的 `../../etc/passwd`），为避免越界访问：

- 链接的 `href` 被置为 `#`；
- 图片的 `src` 被移除（不会发出越界请求）。

相对链接的**目标是否存在**不在索引阶段判断；点击后由文档/资源接口返回 404，或由前端展示相应状态。示例库的相对链接可以运行 `node scripts/check-docs.mjs` 自检。

### 4.2 清洗与安全

- 只允许白名单标签与属性；`script`、`style`、`iframe`、`object`、`embed`、`form`、`svg`、`math`、`link`、`meta`、`base` 等一律移除；
- 移除所有 `on*` 事件属性与 `style` 属性；`javascript:`、`data:`、`vbscript:` 协议被拒绝；不允许协议相对 URL；
- 外部链接强制 `rel="noopener noreferrer"` 并加 `target="_blank"`；站内链接不加 `target`；
- 标题只保留白名单内的 `id`；代码类名只允许 `hljs`、`language-*`、任务列表相关类；
- `bodyText` 由清洗后的 HTML 去标签并解码实体得到，用于索引与摘要。

> 示例文档里没有 XSS 载荷；恶意输入的清洗由 `@devdock/core` 的单元测试覆盖。更多安全边界见 [security.md](./security.md)。

## 5. 本地资源（图片/附件）

相对资源会被重写到 `GET /api/v1/assets/<文档根内的目标路径>`。资源接口只提供**文档根内**的普通文件：

- 允许扩展名：`.png` `.jpg` `.jpeg` `.gif` `.webp` `.avif` `.bmp` `.ico` `.svg` `.pdf` `.mp3` `.wav` `.ogg` `.mp4` `.webm` `.woff` `.woff2` `.ttf` `.otf` `.txt` `.csv` `.json`；
- 解析 `realpath` 后必须仍在 `realpath(root)` 内，拒绝 `..`、反斜杠、NUL、符号链接越界与不在白名单的扩展名；
- 返回正确的 MIME、`Content-Length`、`Cache-Control: private, max-age=60`、`X-Content-Type-Options: nosniff`；
- SVG 额外返回 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`，避免 SVG 内脚本在站点源下执行；
- 不存在或不允许 → 404。

> 图片、PDF、音视频等只是被浏览器直接加载的资源，不会被解析或索引为文档。示例库的 `assets/` 下是两张安全 SVG 小图。

## 6. 增量索引与 watching

`reindex()` 的流程（并发调用会在进程内串行排队）：

1. 扫描全部根的 `.md` / `.markdown` 文件；
2. 若 `mtimeMs` 与 `size` 都没变，默认跳过（不读文件内容）；另做一次 `stat` 比较 inode `ctime` 作为安全网：若工具「重写内容后把 mtime 回写为原值」导致 `ctime > 已记录的 mtime`，则进入 `sha256` 复核（内容变了仍会重解析，没变仍计 `unchanged`）；
3. 否则计算文件 `sha256`，与已存 `contentHash` 比较：相同则只更新 `mtime/size`；否则重新渲染并 upsert；
4. 删除已不存在的文档及其 FTS 行（由触发器同步）；
5. 失败文件写入 `index_errors` 并移除其旧文档；成功的文件清除其错误；
6. 返回 `{ indexed, unchanged, removed, errors, total, durationMs, completedAt }`。

服务启动后，若 `docs.watch: true`，`chokidar` 会监听所有根：文件新增/修改/删除、目录删除等事件约 100ms 去抖后触发一次增量扫描。watcher 不阻塞其他工作；`/index` 页面会显示 watching/indexing 状态。

```bash
# 服务运行中：通过 API 重建（推荐；会 await 本次 reindex）
pnpm devdock index

# 服务未运行：本地直接打开 DB + indexer 做一次性索引
pnpm devdock index

# 前台持续监听（适合 server 未运行时单独维护索引）
pnpm devdock index --watch
```

> CLI 优先调用运行中的 API；API 不可达时才直接写 `<dataDir>/devdock.db`。**一般不需要在 server 已开启 watcher 时再跑 `index --watch`**：数据不会坏（WAL + `busy_timeout=5000`），但会重复扫描并可能偶发 `SQLITE_BUSY`。详见 [README 的多进程访问策略](../../README.md#cli-与-server-的多进程访问策略)。

## 7. 搜索：FTS5 trigram + LIKE 回退

### 7.1 查询如何被拆分

`q` 先 trim：

- 为空 → `mode: "empty"`、`items: []`、`total: 0`，不报错；
- 否则按空白拆成若干 token（查询最长 200 字符）。

**所有** token 按 Unicode 字符（`Array.from`）计长度 **≥ 3** 时走 FTS5；只要有一个 token 少于 3 个字符，整条查询回退到 LIKE。注意这不是「逐 token 混合」：`语义检索 的` 因为第二个 token 只有 1 个字符，会整条走 LIKE。

### 7.2 FTS5 trigram 路径（`mode: "fts"`）

- 虚拟表 `docs_fts` 使用 SQLite FTS5 的 **trigram** 分词器，列为 `doc_id UNINDEXED, title, tags, path, body`，由 `docs` 表的写入/更新/删除触发器自动同步——不需要、也不应该手工写 FTS 表；
- 每个 token 被安全转义为双引号短语（`"` → `""`），多个 token 之间是 AND；
- 排序：`bm25(docs_fts, 0, 8, 4, 2, 1)`（`doc_id` 为 0，**title 8 / tags 4 / path 2 / body 1**）；`score = -bm25`，是正数，越大越相关；
- 过滤：`category`、`tag`（`json_each(d.tags)`）、`directory`（前缀匹配，包含子目录）；过滤在 SQL 中完成；
- 分页：`LIMIT/OFFSET`，`total` 为总命中数，`totalPages = ceil(total / pageSize)`。

**中文为什么是 ≥3 字？** trigram 把连续 3 个字符作为一个索引单元。对 `语义检索` 这种 4 字词，可以匹配到包含该连续片段的文档；但两字词 `语义` 无法组成三元组，因此必须回退。英文同理：`rag` 可走 FTS，`ai` 或 `go` 只能走 LIKE。trigram 是字符级索引，**不做中文分词、同义词或拼写纠错**。

### 7.3 LIKE 回退（`mode: "like"`）

- 在 SQL 中先按 `category` / `tag` / `directory` 过滤，并对 `title`、`tags`、`id`、`body_text` 做每 token 的 `LIKE '%token%' ESCAPE '\'` 预过滤（`%` `_` `\` 已转义，按字面量匹配）；
- 按 `indexed_at DESC, id ASC` 取最多 **5000** 行（`searchFallbackRowsMax`）；
- 再在 JS 里做大小写不敏感的 AND 复核与内存分页，因此 `total` 是复核后的真实命中数；`score` 为命中次数（正整数）；
- 短查询/长尾文档超过 5000 行扫描上限时可能漏召回——这是有意的成本上限。

### 7.4 摘要（snippet）与高亮安全

- FTS 路径用 `snippet(docs_fts, 4, char(1), char(2), '…', 24)` 只对 `body` 列生成摘要；
- LIKE 路径与「仅标题/标签/路径命中」的情况，由 JS 从 `bodyText` 中截取窗口；
- **任何路径都先做 HTML 转义，再把控制标记换成 `<mark>` / `</mark>`**；snippet 是唯一允许出现 `<mark>` 的响应字段，不会出现 `<script>` 或其它真实标签；
- 搜索 UI 对 snippet 的渲染依赖这一保证；`title` 等字段仍是纯文本，由前端转义。

### 7.5 查询参数

`GET /api/v1/search`：

| 参数        | 说明                                                           | 默认 / 范围                       |
| ----------- | -------------------------------------------------------------- | --------------------------------- |
| `q`         | 查询文本                                                       | 必填，≤200 字符；空白等价于空查询 |
| `page`      | 页码                                                           | 1，≥1                             |
| `pageSize`  | 每页条数                                                       | 20，1–100                         |
| `category`  | `research` / `course` / `literature` / `book` / `other`        | 可选                              |
| `directory` | 目录前缀（如 `sample/research`，包含子目录）                   | 可选                              |
| `tag`       | 精确标签（SQL `lower()` 比较，不区分大小写；中文无大小写差异） | 可选                              |

响应示例（截断）：

```json
{
  "query": "语义检索",
  "mode": "fts",
  "items": [
    {
      "id": "sample/research/project-alpha.md",
      "title": "项目 Alpha：面向个人知识库的语义检索",
      "category": "research",
      "tags": ["科研", "语义检索", "项目进度", "RAG"],
      "date": "2026-03-18",
      "directory": "sample/research",
      "snippet": "…面向个人知识库的<mark>语义检索</mark>…",
      "score": 4.21
    }
  ],
  "total": 2,
  "page": 1,
  "pageSize": 20,
  "totalPages": 1,
  "tookMs": 3
}
```

> `score` 与 `tookMs` 的具体数值随语料与机器变化；上面的数字仅作字段格式示意。

### 7.6 查询示例

```bash
# 中文 ≥3 字：走 FTS，标题命中权重最高
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'

# 两字中文：走 LIKE 回退
curl -s 'http://127.0.0.1:3001/api/v1/search?q=复制'

# 多关键词（AND）；全部 token ≥3 字符
curl -s 'http://127.0.0.1:3001/api/v1/search?q=rag%20retrieval'

# 过滤组合
curl -s 'http://127.0.0.1:3001/api/v1/search?q=transformer&category=literature&tag=%E6%96%87%E7%8C%AE%E5%8D%A1%E7%89%87'

# 查看某目录下的文档列表（不搜索）
curl -s 'http://127.0.0.1:3001/api/v1/docs?directory=sample/literature&pageSize=50'
```

如果配置了 `server.apiToken`，在请求头中加 `-H 'x-api-token: <token>'` 或 `-H 'Authorization: Bearer <token>'`。

### 7.7 搜索技巧与限制

- **按空白分词，每个词是整词子串**：FTS 与 LIKE 都不会把 `语义检索` 自动拆成 `语义` + `检索`；想提高召回可试 `语义 检索`（两个 2 字 token → LIKE）。
- **不要依赖 FTS5 语法**：`OR`、`NEAR`、`*`、列前缀等不会被当成查询运算符，会被安全地当字面内容处理，通常不会带来额外命中；`"`、`'`、`-`、`(`、`)`、`:` 等也不会导致 SQLite 语法错误。
- **短查询有扫描上限**：LIKE 回退最多扫描 5000 行（按 `indexed_at DESC, id ASC`）；文档很多时，两个字的查询可能漏掉较旧文档。优先使用 3 字以上关键词或加分类/目录/标签过滤。
- **不加分词/同义词/向量语义**：例如搜 `长上下文成本` 不会自动命中只写 `注意力复杂度` 的段落；这是当前设计边界（见 [README 的已知限制](../../README.md#已知限制与下一步)）。
- 标题/tag/path 命中会被计分，但 snippet 只展示正文片段；正文没有命中时可能看到正文开头。
- 搜索结果随索引更新；刚保存的文件若 watcher 稍慢，可等待一两秒或手动 `pnpm devdock index`。

## 8. 索引状态与错误

`GET /api/v1/docs/stats`（Web `/index` 页面）返回：

- `totalDocs`、`totalTags`、`byCategory`、`byDirectory`、`tags`；
- `lastIndexedAt`（毫秒时间戳）、`watching`、`indexing`；
- `errors`（`id`、`error`、`failedAt`）、`roots`；
- `dbSizeBytes`；
- `fts: { tokenizer: "trigram", minMatchLength: 3, fallback: "like" }`。

常见错误与处理见 [故障排查](./troubleshooting.md#索引与搜索)。

## 9. 相关阅读

- [配置参考](./configuration.md)（`docs.*` 字段）
- [从 GitHub / Gitea 导入 docs](./docs-import.md)（`docs add / sync / list`、`repos/` 与来源元数据）
- [故障排查](./troubleshooting.md)
- [反向代理与路由](./proxy.md)
- [安全边界](./security.md)
- [README](../../README.md)
