<div align="center">

# DSHRSI

**让 DeepSeek Harness 从做过的任务中学习，在新会话里复用经过验证的工具。**

[工作流程](#工作流程) · [评测](#评测) · [快速开始](#快速开始) · [English guide](docs/PLUGIN.md)

</div>

## 它解决什么问题

一张工作表里可能有两个“收入”列，分别属于“本年”和“上年”。Agent 在当前对话里改对一次，换张表时，单靠“注意区分年份”这句经验，仍可能选错列。DSHRSI 可以把这次失败变成专项练习，检验一种能识别分组表头和合并单元格的列定位方法，再把通过验证的方法交给后续会话调用。

DSHRSI 是一个免训练的 DSH 插件。它将**项目经验、Actor 提示词和可执行工具**保存在项目自己的版本中。用户可以在日常任务结束后让 Agent 学习，也可以启动自动课程，从多道练习中寻找反复出现的问题。

## 工作流程

```mermaid
flowchart TD
    U["用户任务"] --> A["Actor 用当前项目经验和工具执行"]
    C["Curriculum 出练习题"] --> A
    A --> V["Verifier 独立检查任务结果"]
    V --> L["Actor 根据反馈编写经验、提示词或工具草稿"]
    L --> G{"宿主在同一批案例上检验改动"}
    G -->|达到发布条件| F["安装通过验证的项目资源"]
    G -->|已有能力退步| K["保留当前资源"]
    F --> N["新会话检索并调用工具"]
    K --> N
```

- **怎么学？** 课程先让 Actor 探索不同任务，再围绕薄弱点安排练习。Verifier 根据用户要求和实际产物判定结果，独立于 Actor 的自检。
- **学到了什么？** 除了文字经验，Actor 还能提交 JavaScript 函数，声明对已有工具的依赖。例如批量汇总可以直接调用区域面积函数。每次调用都在独立的 QuickJS WASM 实例中运行。
- **什么能留下？** 对配置了行为评分器的项目，宿主在相同输入上检验改动解决了哪些失败、破坏了哪些已有行为。通过的资源按版本原子安装，后续会话可以冻结并复用同一份快照。[插件架构](docs/ARCHITECTURE.md) · [原生会话集成测试](test/dsh-integration.test.ts)

## 评测

### 学到的技能能用在新表上吗？

使用微软 **HiTab** 的 540 张留出表，给每种方法相同的表头、合并区域和目标标签路径，要求返回对应的物理列；路径有歧义时应拒答。共 4,390 次查询。这里测的是已知路径的列定位，HiTab 原任务还包括自然语言问答。[公开数据](https://github.com/microsoft/HiTab) · [完整结果与各组定义](docs/EVALUATION.md#hitab-column-addressing)

| 方法 | 判定正确 / 4,390 | 整张表所有查询均正确 / 540 |
| :--- | ---: | ---: |
| 按末级标签查找唯一匹配 | 1,419 | 170 |
| 按完整标签路径查找，读取原始表头 | 1,879 | 84 |
| **DSHRSI 根据已验证的失败选出并冻结技能** | **4,327** | **522** |
| 人工预先指定完整的合并表头规则 | 4,327 | 522 |

这个实验里，插件从六种预定义程序中选择，最终选中了人工完整规则。它展示的是**从失败中选出合适的工具行为，并迁移到留出表**。也有失败案例：较早选出的程序在另一批 538 张表上只答对 207/4,411 次，低于简单末级匹配的 520 次。[两批实验复算方法](docs/EVALUATION.md#hitab-column-addressing)

### 在公开 Agent 基准上处于什么位置？

**AppWorld test-normal** 要求 Agent 通过应用 API 完成任务，由官方评分器检查模拟世界的最终状态。下表使用整题通过率 TGC。DSHRSI 项目的这组实验由单独的 Python 控制器运行，复用历史执行轨迹；插件在 DSH 原生 AgentLoop 中的表现另有专项测试。

| 设置 | test-normal 整题通过率 |
| :--- | ---: |
| FlashRSI 作者报告 · 初始 Claude Code 宿主 | 64.88% |
| FlashRSI 作者报告 · RRSI 优化后 | 92.86% |
| 本项目 · 每题固定取第一条轨迹 | 137/168（81.55%） |
| 本项目 · 优先取首条已提交轨迹 | 143/168（85.12%） |
| 本项目 · 多轨迹一致性选择 | 143/168（85.12%） |

本项目三行在同一批候选轨迹上比较。检查是否提交挽回了 6 题，一致性选择与提交优先逐题打平。FlashRSI 的宿主、推理预算和轨迹生成方式不同，两项作者成绩仅用于定位公开水平。[FlashRSI 作者结果](https://github.com/RUC-NLPIR/FlashRSI/tree/42d2a30d36e307ed8dee9ebedefeb22b0f651362#overall-results) · [本项目评测口径](docs/EVALUATION.md#appworld-test-normal)

### 直接交付工具结果能省多少模型调用？

在另一个有明确回执格式的表格应用里，给两组相同的工具库、模型、输入和输出预算。**类型检索配原有提示词**和**完整交付策略**都完成了 12/12 题。前者用 24 次模型请求、18,680 tokens；后者直接交付已校验格式的工具结果，用 12 次请求、10,194 tokens。这是六组消息协议消融中的强对照。另有独立的 12 题原生 AgentLoop 配对，附逐题数据。[六组消融与原生测试](docs/EVALUATION.md#native-dsh-sessions)

## 快速开始

使用 Node.js 22.19+ 的 22.x 版本或 Node.js 24+，以及 pnpm 10。探索模式使用 DSH 0.2.1-alpha.2。

```bash
git clone https://github.com/exIncognitor/DSHRSI.git
cd DSHRSI
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add "$PWD"
```

**从哪里读代码**　[角色与课程](src/engine/lineage.ts) · [工具沙箱与依赖](src/engine/host-resources.ts) · [DSH 会话接入](src/host/project-resources.ts) · [版本存储与发布](src/memory/store.ts) · [原生集成测试](test/dsh-integration.test.ts)

[Apache License 2.0](LICENSE)
