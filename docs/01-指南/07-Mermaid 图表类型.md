# Mermaid 图表类型

> 适用于 sciwork **0.10.x**。相关：[文档库、索引与搜索 §8.2](./03-文档库索引与搜索.md#82-mermaid-mindmap-思维导图) · [安全边界](./06-安全边界.md#3-文档markdown-与资源安全) · [Mermaid 官方文档](https://mermaid.js.org/)。

sciwork 在文档详情页按需渲染 [Mermaid](https://mermaid.js.org/) 图表（当前依赖 **Mermaid 13.0.0**）。服务端只输出转义后的源码占位 `<pre class="mermaid">`，客户端加载 Mermaid 并以 `securityLevel: 'strict'` 生成 SVG；渲染失败或加载失败时回退显示原始源码。

## 1. 围栏写法

````markdown
```mermaid
mindmap
  root((中心主题))
    分支 A
      子节点
    分支 B
```
````

- **`mermaid` 围栏**：完整 Mermaid 语法，支持下面列出的全部类型。
- **`mindmap` 围栏**：简写，如果首行没有 `mindmap` 关键字会自动补上。
- **`mindmp` 围栏**：`mindmap` 的兼容别名（同样自动补关键字）。

示例：`docs/02-文档示例/00-支持的文档语法.md` 中的「Mermaid mindmap 思维导图」段落。

> Markdown 渲染版本（`MARKDOWN_RENDER_VERSION`）变化时，下次重建索引/同步会自动强制重渲染该仓库文档；手动修改内容后重建索引也会重新生成占位 HTML。

## 2. 支持的图表类型总览

以下为当前 Mermaid 13.0.0 实际注册的类型（首行关键字不区分大小写；带 `-beta` 的类型语法可能随 Mermaid 版本变化）：

| 类型               | 首行关键字 / 检测规则                                                                                                                              | 中文说明                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 思维导图           | `mindmap`                                                                                                                                          | 树形层级思维导图                 |
| 流程图             | `graph` / `flowchart` / `flowchart-elk`                                                                                                            | 流程图、子图、ELK 布局           |
| 泳道流程图         | `swimlane` / `swimlane-beta`                                                                                                                       | 以泳道布局渲染的流程图           |
| 时序图             | `sequenceDiagram`                                                                                                                                  | 参与者之间的消息时序             |
| 类图               | `classDiagram`                                                                                                                                     | 类、属性、方法与关系             |
| 状态图             | `stateDiagram` / `stateDiagram-v2`                                                                                                                 | 状态与状态转换                   |
| 实体关系图         | `erDiagram`                                                                                                                                        | 实体、属性与基数关系             |
| 甘特图             | `gantt`                                                                                                                                            | 任务排期与进度                   |
| 饼图               | `pie`                                                                                                                                              | 占比分布                         |
| 用户旅程图         | `journey`                                                                                                                                          | 用户步骤与体验评分               |
| Git 图             | `gitGraph`                                                                                                                                         | 分支、提交与合并                 |
| 时间线             | `timeline`                                                                                                                                         | 按时间排列的事件                 |
| 象限图             | `quadrantChart`                                                                                                                                    | 二维象限定位                     |
| 需求图             | `requirementDiagram` / `requirement`                                                                                                               | 需求、风险与验证方式             |
| C4 架构图          | `C4Context` / `C4Container` / `C4Component` / `C4Dynamic` / `C4Deployment` / `c4-beta`                                                             | 系统上下文、容器、组件等 C4 视图 |
| 架构图             | `architecture` / `architecture-beta`                                                                                                               | 云/服务架构与分组                |
| 块图               | `block` / `block-beta`                                                                                                                             | 列式块布局                       |
| 看板               | `kanban`                                                                                                                                           | 看板列与任务卡片                 |
| 桑基图             | `sankey` / `sankey-beta`                                                                                                                           | 流量分配                         |
| 数据包图           | `packet` / `packet-beta`                                                                                                                           | 协议字段位范围                   |
| XY 图表            | `xychart` / `xychart-beta`                                                                                                                         | 柱状/折线坐标图                  |
| 雷达图             | `radar` / `radar-beta`                                                                                                                             | 多维度评分对比                   |
| 树图               | `treemap` / `treemap-beta`                                                                                                                         | 层级面积占比                     |
| 维恩图             | `venn` / `venn-beta`                                                                                                                               | 集合与交集大小                   |
| 石川图（因果图）   | `ishikawa` / `ishikawa-beta`                                                                                                                       | 问题原因分析                     |
| Wardley 图         | `wardley` / `wardley-beta`                                                                                                                         | 战略地图                         |
| Cynefin 框架       | `cynefin` / `cynefin-beta`                                                                                                                         | 复杂性与决策域                   |
| 用例图             | `usecase` / `usecase-beta`                                                                                                                         | 参与者与用例关系                 |
| 树视图             | `treeView` / `treeView-beta`                                                                                                                       | 文件/层级树视图                  |
| 事件建模           | `eventmodeling`                                                                                                                                    | 命令、事件与读模型               |
| Agent 流程图       | `agentflow` / `agentflow-beta`                                                                                                                     | Agent 任务、工具与决策流         |
| ZenUML 时序图      | `zenuml`                                                                                                                                           | ZenUML 风格时序图                |
| 铁路图             | `railroad` / `railroad-beta`、`railroad-ebnf` / `railroad-ebnf-beta`、`railroad-abnf` / `railroad-abnf-beta`、`railroad-peg` / `railroad-peg-beta` | 语法铁路图（多种记号）           |
| JSON / YAML 可视化 | `json` / `json-beta`、`yaml` / `yaml-beta`                                                                                                         | 结构化数据展示                   |
| 信息图             | `info`                                                                                                                                             | Mermaid 版本/信息页              |

> Mermaid 13 还包含内部检测器（如 `error`、`---`），不属于用户编写的图表类型；无效语法会在页面回退显示源码。

## 3. 常用示例

### 思维导图

````markdown
```mermaid
mindmap
  root((中心主题))
    分支 A
      子节点
    分支 B
```
````

也支持省略关键字：

````markdown
```mindmap
root((中心主题))
  A
  B
```
````

### 流程图与游泳道

````markdown
```mermaid
flowchart LR
  A[开始] --> B{判断}
  B -->|是| C[结束]
```
````

````markdown
```mermaid
swimlane-beta LR
  A[用户] --> B[系统]
```
````

### 时序图、类图、状态图、ER 图

```mermaid
sequenceDiagram
  Alice->>Bob: 你好
  Bob-->>Alice: 收到
```

```mermaid
classDiagram
  class Doc {
    +string id
    +render()
  }
  Doc --> Renderer
```

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Busy : start
  Busy --> [*]
```

```mermaid
erDiagram
  DOC ||--o{ TAG : has
  DOC {
    string id
  }
```

### 甘特图、饼图、旅程图、Git 图、时间线

```mermaid
gantt
  title 计划
  dateFormat YYYY-MM-DD
  section 阶段
  任务一 :a1, 2026-01-01, 3d
```

```mermaid
pie title 分布
  "A" : 60
  "B" : 40
```

```mermaid
journey
  title 使用旅程
  section 开始
    打开页面: 5: 用户
```

```mermaid
gitGraph
  commit
  branch feature
  checkout feature
  commit
  checkout main
  merge feature
```

```mermaid
timeline
  title 历史
  2020 : 事件一
  2021 : 事件二
```

### 象限图与需求图

```mermaid
quadrantChart
  title 优先级
  x-axis 低 --> 高
  y-axis 低 --> 高
  quadrant-1 高优先
  A: [0.7, 0.8]
```

```mermaid
requirementDiagram
  requirement test_req {
    id: 1
    text: "测试需求"
    risk: high
    verifymethod: test
  }
```

### 架构图、C4、块图、看板

```mermaid
architecture-beta
  group api(cloud)[API]
  service db(database)[Database] in api
  service server(server)[Server] in api
  db:L -- R:server
```

```mermaid
C4Context
  Person(user, "用户")
  System(sys, "系统")
  Rel(user, sys, "使用")
```

```mermaid
block-beta
  columns 2
  A["左"] B["右"]
```

```mermaid
kanban
  todo[待办]
    t1[任务一]
  done[完成]
    t2[任务二]
```

### 数据图表：桑基、数据包、XY、雷达、树图、维恩

```mermaid
sankey-beta
  A,B,10
  B,C,5
```

```mermaid
packet-beta
  0-7: "type"
  8-15: "length"
```

```mermaid
xychart-beta
  title "销售"
  x-axis ["一月", "二月"]
  y-axis "数量" 0 --> 100
  bar [30, 50]
```

```mermaid
radar-beta
  title 能力
  axis A, B, C
  curve plan {A: 3, B: 4, C: 5}
```

```mermaid
treemap-beta
  "根"
    "A": 10
    "B": 20
```

```mermaid
venn-beta
set A: 10
set B: 20
union A, B: 5
```

### 因果图、Wardley、Cynefin、用例图

```mermaid
ishikawa-beta
  title 问题
  Cause --> A --> B
```

```mermaid
wardley-beta
  title 地图
  anchor user [0.95, 0.4]
  component svc [0.6, 0.5]
  user -> svc
```

```mermaid
cynefin-beta
complex --> complicated : "学习"
```

```mermaid
usecase-beta
actor user
user --> login
```

### 树视图、事件建模、Agent 流程、ZenUML、铁路图、JSON/YAML、信息图

```mermaid
treeView-beta
  root
    child
```

```mermaid
eventmodeling title 订单
  tf 01 evt OrderCreated
```

```mermaid
agentflow-beta
  A --> B
```

```mermaid
zenuml
  Alice->Bob: 你好
```

```mermaid
railroad-beta
expr = sequence(nonterminal("term"), terminal("+"))
;
```

```mermaid
json-beta
{"a": 1}
```

```mermaid
yaml-beta
a: 1
```

```mermaid
info
```

## 4. 排障

- **看不到图**：确认围栏语言为 `mermaid` / `mindmap` / `mindmp`；已有文档需要重建索引或同步（渲染版本变化会自动触发）；打开浏览器控制台确认 Mermaid chunk 是否加载成功。
- **渲染失败回退源码**：检查首行关键字与 Mermaid 13 语法是否匹配；带 `-beta` 的类型请以对应关键字（如 `venn-beta`、`radar-beta`）开头；错误提示会保留在页面上。
- **主题**：Mermaid 会跟随当前浅色/深色主题渲染；切换主题后图表会重新渲染。
- **安全**：服务端只输出转义源码，Mermaid 以严格模式运行；详见 [安全边界](./06-安全边界.md#3-文档markdown-与资源安全)。
