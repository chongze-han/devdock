# 文档库、索引与搜索

> 适用于 sciwork 0.8.x（原 devdock）。示例文档见 [docs/sample/](../sample/README.md)；导入 GitHub / Gitea 仓库见 [docs-import.md](./docs-import.md)；代理见 [proxy.md](./proxy.md)；Docker 部署见 [README 的 Docker 章节](../../README.md#docker-部署推荐--可选v080) 与 [`dockers/README.md`](../../dockers/README.md)。

sciwork 把 **GitHub / Gitea 文档仓库**中选定的文件夹检出到本机，再索引进 SQLite，提供中文可用的全文搜索。**索引与搜索全部在本机完成**，不调用外部搜索服务，也不会上传文档。v0.4.0 起文档来源只有仓库，不再索引本地 Markdown 目录、没有 `docs.roots`/`docs.watch`、没有文件 watcher。

## 1. 文档来源与数据流

```text
sciwork docs discover/add（Web「添加仓库」同理）
        ↓ POST /api/v1/docs/repos
server RepoManager：git sparse clone → <dataDir>/repos/<name>/<folder>
        ↓ 登记 doc_repos
DocIndexer：扫描该 folder → frontmatter + markdown-it + highlight.js + sanitize-html
        ↓ upsert
SQLite docs / docs_fts（触发器同步）/ index_errors / doc_repos
        ↓
GET /api/v1/docs · /docs/* · /search · /assets/* · Web 页面
```

- **Web 入口（v0.7.0）**：网关工作台 `http://localhost/devdock/`（或服务器 `http://<域名>/devdock/`；根 `/` 是导航门户），本机直连 `http://127.0.0.1:3001/` 仍可用；配置 `apiToken` 后需在右上角「API 令牌」填入；未配置 token 时经网关 `/devdock/api/*` 返回 403 `WORKBENCH_TOKEN_REQUIRED`（`/devdock/api/v1/health` 除外）。CLI `docs` 命令自动读取配置中的 token；
- **只支持仓库来源**：文档通过 `docs add` 或 Web「添加仓库」导入；`docs/sample/` 只是示例文件，不会被自动索引（需放到 GitHub/Gitea 仓库再导入）；
- 服务端用系统 git（建议 ≥2.25）克隆/检出；`docs sync` 执行 fetch+reset 后重索引；`docs remove` 删除该仓库 docs/错误/检出/登记；
- 没有本地目录扫描或自动监听；`index` 只重建 DB 中 `doc_repos` 的索引；上游更新后必须 `docs sync`；
- **仓库卡片**：Web `/` 默认按卡片展示（一卡 = 一个 `doc_repos`：仓库 + 所选文件夹；同一仓库可多卡）。**Web 不自动轮询（v0.6.1）**：统计/仓库列表/路由健康只在首次加载或点击 `刷新仓库`（同时取 repos+stats）/`刷新统计`/`刷新`/API 状态 pill 时更新；搜索仍按输入 250ms 防抖；详见 [刷新策略](../../README.md#刷新策略v061仅手动刷新)。卡片保留 docs 根内任意深度文件夹树（`folders` 含 `name/parent/docCount/directDocs`，`rootDocs` 顶层直接文档数）；搜索框非空时才切换到文档级结果（带仓库 badge、`<mark>` snippet），清空恢复卡片；仓库详情 `/repos/:name` 桌面端为 **全局左栏 | 主内容 | 右侧文件夹树**（v0.6.0；`.repo-sidebar` sticky 236px，≤1024px 折叠为内容上方 toggle、打开后在内容下方），主内容展示面包屑 + 直接子文件夹 tiles + 直接文档行。

## 2. 配置（只有 `ignore` / `maxFileBytes`）

```yaml
docs:
  ignore: ['.git', '.obsidian', '.trash', 'node_modules', 'dist', 'coverage']
  maxFileBytes: 2097152
```

| 字段                | 默认               | 说明                                                                     |
| ------------------- | ------------------ | ------------------------------------------------------------------------ |
| `docs.ignore`       | 上述 6 项          | 最多 100 条；在仓库检出文件夹内按路径段匹配；以 `.` 开头的段总是跳过     |
| `docs.maxFileBytes` | `2097152`（2 MiB） | 1024–52428800；超过的单文件不解析并写入 `index_errors`（同时移除旧索引） |

- 修改后需重启 `serve`，再 `pnpm sciwork index`（或 Web `/index` 重建）；
- **没有** `docs.roots` / `docs.watch`：旧 v0.3 这两个键会被 core loader 忽略，`init --yes` 重写后移除；本地文档目录不再被读取。

## 3. 扫描规则

- 索引对象为 `doc_repos` 中每个仓库的检出文件夹 `<dataDir>/repos/<name>/<folder>`；只取 `.md` / `.markdown`（不区分大小写）；
- `docs.ignore` 按路径段匹配；任意以 `.` 开头的路径段跳过；`maxFileBytes` 超出则不解析并记录错误；
- 符号链接：`realpath` 必须仍在**该仓库检出文件夹**内；越界链接跳过；根内 symlink 文件可跟随；根内 symlink 目录仅在真实目标尚未被规范路径遍历时跟随（防环、不重复索引）；
- 每个文档的 ID 为 `<repoName>/<相对检出文件夹的 POSIX 路径>`；`directory` 为包含 repoName 的目录路径（如 `handbook/docs/research`）；
- 文档删除/移出（`docs sync` 后或 `docs remove`）会自动清理 `docs` 与 FTS 中的旧行；
- 单个文件解析/校验失败不会阻塞其它文件；错误写入 `index_errors` 并出现在 `docs stats`、Web `/index` 与仓库详情（错误截断到 1000 字符）；
- 后台索引任务串行执行；`index` API 优先，服务未运行时 CLI 可本地回退（只读 DB `doc_repos` 与检出目录；不读本地文档目录）。

### 3.1 增量索引

- 对同一仓库检出内文件：`mtimeMs` + `size` 都没变 → 默认跳过（不读内容）；另比较 inode `ctime` 作为安全网——若 `ctime > 已记录 mtime`，进入 `sha256` 复核；
- 否则 `sha256` 与 `contentHash` 比对：相同只更新 mtime/size（计 `unchanged`），不同则重新渲染 + upsert（单文件事务）；
- **没有 watcher**：不会因为你手工改检出文件或 `git pull` 自动重索引；请用 `docs sync`（服务端会 fetch+reset）或 `pnpm sciwork index` 手动重建；不要手工改 `repos/`（`sync` 会覆盖）；
- `docs sync` 失败时服务端**保留旧 docs/索引**，把脱敏 `syncError` 写入仓库，`docs list` 可见；修复后重试 `docs sync <name>` 可清除；
- 输出字段：`{indexed, unchanged, removed, errors, total, durationMs, completedAt}`；
- 入口：Web `/index`、`POST /api/v1/docs/reindex`、`pnpm sciwork index`（API 优先；服务未运行时本地 DocIndexer 按 DB `doc_repos` 回退）；**`index --watch` 已移除**。

### 3.2 状态

`GET /api/v1/docs/stats`（`status` 也用它）主要字段：

- `totalDocs`、`totalTags`、`byCategory`、`byDirectory`、`tags`、`dbSizeBytes`、`fts`；
- `lastIndexedAt`、`indexing`、`errors`、`repos: [{name, title, docCount}]`；
- **没有** `roots` / `watching`（v0.4.0 移除）；仓库列表与同步状态用 `GET /api/v1/docs/repos` / `docs list`；
- 过滤：`GET /api/v1/docs?repo=<name>&folder=<相对目录>`（`folder` 必须同时给 `repo`；`folder=''` = 所选 docs 根，只列该目录直接文档、不递归）；`GET /api/v1/search?...&repo=<name>` 按仓库限定；Web 仓库详情使用这些参数展示直接子文件夹/直接文档。

## 4. 文档内容：frontmatter、分类与渲染

### 4.1 frontmatter

- `title`：1–200 字符；缺失回退首个 `h1`，再回退文件名（去扩展名）；空字符串视为缺失；
- `tags`：字符串数组，或逗号/空白分隔的字符串；≤40 个、每个 ≤60；不区分大小写去重（保留首次出现）；
- `date`：字符串；YAML 日期应写成 ISO 字符串（如 `2026-12-22` 或 `2026-12-22T10:00:00Z`）；可为 null；长度 ≤40；
- `category`：≤30 字符；支持中英文别名归一化（如 `科研项目`→`research`、`课程笔记`→`course`、`文献库`/`论文`→`literature`、`图书`/`书籍`→`book`、`其他`→`other`）；识别不了 → `other`；
- `description`：≤4000 字符；空视为 null；
- YAML 语法错误（缩进、未加引号的冒号、Tab）会使该文件进入 `index_errors`，不索引；修正后重建即可。

### 4.2 分类推断

1. 有合法 `category` → 使用之；
2. 否则按**检出文件夹内的相对路径段**找 `research` / `course` / `literature` / `book` 或中文别名/关键字；都不匹配 → `other`。

文档 ID/目录包含仓库 name 前缀（例如仓库 `handbook`、folder `docs`、文件 `research/project-alpha.md` → ID `handbook/research/project-alpha.md`、directory `handbook/research`）；分类按相对 folder 的路径段推断。

### 4.3 渲染与清洗

- `gray-matter` 解析 frontmatter → `markdown-it`（`html:true`、表格、删除线、任务列表、自动链接、标题锚点、自定义数学行内/块级规则）→ `highlight.js`（同步高亮）+ KaTeX（数学）→ `sanitize-html`（数学结果以随机占位符保留，sanitize 后注入 KaTeX 输出）；
- 代码块：`<pre class="hljs" data-language="…"><code class="hljs language-…">…</code></pre>`；未知语言也安全转义；标题锚点中文友好，重复标题自动去重；TOC 从标题 tokens 提取；
- 支持白名单原生 HTML：`details`/`summary`、`kbd`、`sup`/`sub`、`figure`/`figcaption` 等；**数学公式由 KaTeX 渲染**（见 §4.4）；**不渲染** Mermaid、自定义容器（按文本/代码显示）；
- 清洗：禁止 `script/style/iframe/object/embed/form/svg/link/meta/base`、`on*`、`style`、`javascript:`/`data:`/`vbscript:`、协议相对 URL；外链强制 `target="_blank"` + `rel="noopener noreferrer"`；**原始用户 HTML 的 `<math>` 也被清洗**，只有 `$`/`$$` 的 KaTeX 可信输出在 sanitize 后以占位符注入（详见 §4.4 与 [安全边界](./security.md#35-数学公式katex的信任边界)）；

### 4.4 数学公式（KaTeX）

- **语法**：行内 `$...$`；块级 `$$...$$`（多行/单行/带空格均可）；段落中的 `$$...$$` 也按 display 渲染；行内 `\begin{aligned}...\end{aligned}` 同样 display。行内 `$` 要求：开 `$` 后非空白、闭 `$` 前非空白且其后不能紧跟数字；`\$` 转义；货币金额（`价格 $5 和 $10`）不解析；未闭合 `$`/`$$` 保持原文（`$$` 严格匹配闭合，不会吞到文末）；code span / 围栏代码块中的 `$`/`$$` 不解析；**不支持** `\(...\)`/`\[...\]`。
- **输出**：KaTeX 0.16.47 生成 KaTeX HTML + MathML（`<math>`/`<annotation encoding="application/x-tex">`；`katex-mathml` + `katex-html`）；块级 `<span class="math-block"><span class="katex-display">…`，行内 `<span class="katex">…`；不支持的 TeX 命令显示红色错误文本（`errorColor #cc0000`/`.math-error`），不抛错、不影响其它内容或索引。
- **资源**：`apps/web/src/main.tsx` 导入 `katex/dist/katex.min.css`；KaTeX 字体（woff2/woff/ttf）由 Vite 本地打包、同源提供，无 CDN/外链；主题继承 `currentColor`；v0.6.0 的 36 张 light/dark QA 截图包含含 KaTeX 的文档（`/tmp/devdock-v06-shots/` 不提交；真实后端 light 截图已目检）。
- **安全**：原始用户 HTML 的 `<math>`/`<svg>`/`<script>` 等仍被 sanitize-html 清洗；KaTeX 输出在 sanitize **之后**用随机占位符注入（只来自 KaTeX）；`trust:false`（`\href`/`\url`/`\htmlStyle`/`\htmlId` 等不生效）、`strict:'ignore'`、`throwOnError:false`、`maxExpand:1000`、`maxSize:20`；异常/`\text{<script>...}` 等被转义为 `math-error`，不产生真实 script/img/on*；详见 [安全边界](./security.md#35-数学公式katex的信任边界)。
- **索引/搜索/标题**：`bodyText`/摘要是公式的 **TeX 源串**（如 `E = mc^2`、`\int_0^1 x^2 dx = \frac{1}{3}`），不是 MathML/渲染 HTML，因此可用公式文本进行 FTS/LIKE 搜索；`snippet` 显示 TeX；标题/TOC 文本也使用 TeX（`# 公式 $E = mc^2$` → TOC 文本 `公式 E = mc^2`，TOC id 由含 TeX 的标题文本生成）；MathML 不重复进入 `bodyText`。
- **示例**：[凸优化笔记.md](../sample/course/graduate/凸优化笔记.md) 含 2 个 `$$` 块与 3 个行内 `$...$`（`\theta_{k+1}`、`f(\theta_k)`、`\eta`、`L`）；导入示例库为仓库文件夹后可在 Web/搜索中看到。

## 5. 相对链接、图片与资源

| 原内容                                                                | 重写                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `[标题](./experiment-log.md)`、`../literature/rag-lewis-2020.md#方法` | `/docs/<分段编码后的 targetId>`，保留 `?query#hash`；目标不存在时点击后 404，索引阶段不报错 |
| `![图](../assets/research-loop.svg)` 等相对资源                       | `/api/v1/assets/<编码后的 targetId>`                                                        |
| 以 `/`、`#`、`http(s):`、`mailto:`、`//` 开头                         | 不重写（协议由清洗器校验）                                                                  |
| 越出**检出文件夹**的相对路径（如 `../../etc/passwd`）                 | 链接 `href` → `#`；图片移除 `src`                                                           |

- `targetId = <repoName> + '/' + normalize(posix.join(dirname(relPath), URL 解码后的路径))`；中文/空格按 `/` 分段 `encodeURIComponent`；
- `/api/v1/assets/*`：只提供仓库检出文件夹内普通文件；扩展名白名单（`.png .jpg .jpeg .gif .webp .avif .bmp .ico .svg .pdf .mp3 .wav .ogg .mp4 .webm .woff .woff2 .ttf .otf .txt .csv .json`）；`realpath` 必须在检出文件夹内；拒绝 `..`、反斜杠、NUL、symlink 越界与其它扩展名；`Content-Type`、`Content-Length`、`Cache-Control: private, max-age=60`、`nosniff`；SVG 额外 `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`；不存在 → 404；
- 资源接口受 `apiToken` 守卫；Web 对图片自动带 token fetch→blob；外部客户端需自带 token；非图片资源直接链接在启用 token 时可能 401（已知限制）。

## 6. 搜索：FTS5 trigram + LIKE 回退

查询 `q` trim 后为空 → `mode:"empty"`、空结果（Web 空查询时显示文档/仓库列表，不请求搜索）。否则按**空白**拆 token：

| 条件                                                       | 路径          | 行为                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **所有** token 按 Unicode 字符（`Array.from`）长度 **≥ 3** | `mode:"fts"`  | FTS5 trigram MATCH：每个 token 安全转义为双引号短语（`"`→`""`），token 间 AND；`bm25(docs_fts, 0, 8, 4, 2, 1)`（doc_id 权重 0；**title 8 / tags 4 / path 2 / body 1**）；`score = -bm25`（正数，越大越相关）；SQL 分页；过滤 category/tag/directory |
| 任一 token < 3 字符（如两字中文、1–2 字母英文）            | `mode:"like"` | SQL 先做 category/tag/directory 过滤 + title/tags/id/body_text 的转义 `LIKE` 预过滤；按 `indexed_at DESC, id ASC` 取最多 **5000** 行；JS 再做大小写不敏感 AND 复核、内存分页；`total` 为复核后真实命中数；`score` = 命中次数（≥1）                  |

- **中文 ≥3 字才能走 FTS**：trigram 以连续 3 个字符为索引单元；`语义检索`（4 字）走 FTS，`复制`（2 字）走 LIKE；LIKE 回退最多扫描 5000 行，文档多时较旧文档可能漏召回；优先 3 字以上关键词或加过滤；
- 查询是**整 token 子串匹配**（不做中文分词/同义词/拼写纠错）；FTS5 运算符（`OR`/`NEAR`/`*`/引号等）不会被当作运算符，也不会导致 SQLite 语法错误；`%`、`_`、`\` 在 LIKE 中安全转义；
- 过滤：`category` 五类之一；`tag` 精确标签（SQL `lower()` 比较，不区分大小写）；`directory` 为前缀匹配（包含子目录）；`page` ≥1；`pageSize` 1–100 默认 20；`q` ≤200 字符；
- **公式搜索**：公式在 `bodyText`/摘要中保存 TeX 源串（不是 MathML）；可用 `E = mc^2`、`\int_0^1 x^2 dx` 等公式文本进行 FTS/LIKE 搜索；标题/TOC 同样保留 TeX 文本；
- **snippet 安全**：`snippet()` 只对正文列生成；先 HTML 转义，再把控制标记替换为 `<mark>`/`</mark>`；仅标题/标签/路径命中时由 JS 从 `bodyText` 生成同样先转义的高亮摘要；snippet 是唯一允许含 `<mark>` 的响应字段；
- 响应字段：`query, mode, items[{id,title,category,tags,date,directory,snippet,score}], total, page, pageSize, totalPages, tookMs`；`tookMs` 为非负整数毫秒；
- 文档列表（非搜索）：`GET /api/v1/docs?page&pageSize&directory&tag&category&repo&folder`，按 `directory, title, id` 稳定排序；Web 空搜索时展示仓库卡片（`GET /api/v1/docs/repos`），非空搜索用 `/search`（可带 `repo`）；仓库详情用 `repo`+`folder` 取直接文档。

```bash
curl -s 'http://127.0.0.1:3001/api/v1/search?q=语义检索'        # FTS（需已导入含该词的文档仓库）
curl -s 'http://127.0.0.1:3001/api/v1/search?q=复制'            # 2 字 → LIKE 回退
curl -s 'http://127.0.0.1:3001/api/v1/search?q=rag%20retrieval' # 多 token AND
curl -s 'http://127.0.0.1:3001/api/v1/search?q=transformer&category=literature'
```

## 7. 相关阅读

- [GitHub / Gitea 文档仓库导入](./docs-import.md)（`docs discover/add/list/sync/remove`、`repos/`、`doc_repos`）
- [配置参考](./configuration.md)（`docs.ignore`、`maxFileBytes`、环境变量）
- [反向代理与路由](./proxy.md)
- [故障排查](./troubleshooting.md)
- [安全边界](./security.md)
- [示例库导览](../sample/README.md)（示例文件，不自动索引）
- [README](../../README.md)
