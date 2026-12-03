<div align="center">

# DSHRSI

**让 Agent 在下一次任务里，真正用上这一次学会的工具。**

DeepSeek Harness 的项目级递归自改进插件 · TypeScript · QuickJS WASM

[工作原理](#工作原理) · [实验结果](#实验结果) · [安装](#安装) · [English guide](docs/PLUGIN.md)

</div>

---

## 工作原理

这里发布的是**一个项目里供 Actor 使用的资源**，包括提示词、工具代码及其依赖，以及工具检索和回执交付配置。比如，当前工具能算单个区域的面积，Agent 可以在草稿里新增一个批量工具，复用已有的面积函数。

Actor 完成练习后，Verifier 独立检查任务结果。Actor 再从**当前已发布的资源**开一份草稿，写入这次学到的改动。宿主让当前版和候选版做同一批题，检查候选修好了哪些题、又把哪些原本正确的题做错了。

```mermaid
flowchart TD
    S["当前已发布的项目资源"]
    V["练习结果经 Verifier 独立验收"]
    S -->|复制为草稿| A["Actor 在草稿中修改提示词或工具"]
    V -->|提供学习依据| A
    S -->|提供当前版| G{"宿主用同一批题比较两个版本"}
    A -->|提交候选版| G
    G -->|通过发布条件| F["安装候选版，供后续会话使用"]
    G -->|未通过发布条件| P["拒绝本次改动，后续会话继续用当前版"]
    classDef stage fill:#e4f3f1,stroke:#16796d,color:#133f3a
    classDef gate fill:#fff2d4,stroke:#ac7619,color:#533c13
    class S,V,A,F,P stage
    class G gate
```

| 工程问题 | 插件怎样处理 |
| :--- | :--- |
| 谁能修改经验？ | Actor 在学习阶段写草稿。Verifier 在独立上下文验收。项目评分器按目标、保留与边界案例逐项比较当前版和候选版。 |
| 模型生成的代码如何复用？ | 已发布函数可以声明依赖。每次执行创建独立的 QuickJS WASM 实例，限制内存、栈和运行时间。 |
| 新工具怎样进入真实会话？ | DSH 认领用户消息时按描述和 JSON 类型选择首步工具。显式回执任务可直接绑定输入，由宿主交付工具结果。 |

## 实验结果

同一 DeepSeek 模型、相同四级工具库，每题最多四步。在 **12 个新生成的表格批量回执任务**上配对运行真实 DSH AgentLoop。测试宿主向模型展示项目工具和发现入口。

| 同一插件的两套冻结配置 | 正确交付 | 模型请求 | 工具结果 | 消耗 tokens |
| :--- | ---: | ---: | ---: | ---: |
| 按描述检索工具，模型撰写最终回执 | 1 / 12 | 45 | 262 | 143,652 |
| **检索加入 JSON 类型，显式回执可由工具直接交付** | **12 / 12** | **13** | **13** | **17,747** |

另一批 12 题做了六组消融。类型检索配旧提示词也能全部通过，需要 24 次模型请求。完整组合用 12 次请求完成同样的 12 题。题目从公开工作簿区域派生，成绩衡量显式回执任务中的交付能力。[实验设计与六组消融](docs/EVALUATION.md) · [逐题数据](evidence/native-panel.csv)

## 安装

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
