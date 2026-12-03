<div align="center">

# DSHRSI

**让 Agent 在下一次任务里，真正用上这一次学会的工具。**

DeepSeek Harness 的项目级递归自改进插件 · TypeScript · QuickJS WASM

[工作原理](#工作原理) · [实验结果](#实验结果) · [安装](#安装) · [English guide](docs/PLUGIN.md)

</div>

---

## 工作原理

当 Agent 在工作表任务里反复算错区域面积，它可以把坐标解析写成函数，再让新工具调用旧函数。课程负责出题，Actor 提交包含指令、代码和依赖的候选版本，独立 Verifier 检查任务结果。宿主在相同输入上比较候选和父版本，记录挽回与退步，再决定是否发布。之后的会话从冻结快照加载工具。

```mermaid
flowchart LR
    C["课程 · 从失败选题"] --> A["Actor · 编写工具"]
    A --> V["Verifier · 独立验收任务"]
    V --> G{"宿主 · 父子配对"}
    G -->|通过| F["冻结版本"]
    G -->|退步| P["保留父版"]
    F --> R["新会话 · 检索与执行"]
    classDef stage fill:#e4f3f1,stroke:#16796d,color:#133f3a
    classDef gate fill:#fff2d4,stroke:#ac7619,color:#533c13
    class C,A,V,F,R,P stage
    class G gate
```

| 工程问题 | 插件怎样处理 |
| :--- | :--- |
| 谁能修改经验？ | Actor 在学习阶段写草稿。Verifier 在独立上下文验收。项目评分器按目标、保留与边界案例逐项比较父子版本。 |
| 模型生成的代码如何复用？ | 已发布函数可以声明依赖。每次执行创建独立的 QuickJS WASM 实例，限制内存、栈和运行时间。 |
| 新工具怎样进入真实会话？ | DSH 认领用户消息时按描述和 JSON 类型选择首步工具。显式回执任务可直接绑定输入，由宿主交付工具结果。 |

## 实验结果

同一 DeepSeek 模型、相同四级工具库，每题最多四步。在 **12 个新生成的表格批量回执任务**上配对运行真实 DSH AgentLoop。测试宿主向模型展示项目工具和发现入口。

| 冻结配置 | 正确交付 | 模型请求 | 工具结果 | 消耗 tokens |
| :--- | ---: | ---: | ---: | ---: |
| 父版 | 1 / 12 | 45 | 262 | 143,652 |
| **发布版** | **12 / 12** | **13** | **13** | **17,747** |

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
