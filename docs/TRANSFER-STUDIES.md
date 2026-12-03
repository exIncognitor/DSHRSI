# Transfer studies

## 软件依赖版本排序

给发布机器人一份包的历史版本，它需要区分正式版、预发行版，以及仅构建标识不同而优先级相同的版本。实验用模型生成比较函数，放入 DSHRSI 的项目资源草稿。宿主用开发案例评估候选，只有通过门控的 JavaScript 函数才能随项目快照发布。评分期间从快照加载函数，在 QuickJS WASM 中运行，逐次核对 npm 的 `semver.compare`。这是工具学习、发布和执行实验。

**公开样例。** 比较 npm/node-semver 官方优先级与等价测试。68 行中有 48 行显式指定了选项，本实验覆盖默认参数的 20 对输入。数字感知的自然排序正确 **11/20**，冻结工具 **19/20**，参考库 **20/20**。每对只计一次，按固定哈希交换部分输入的顺序。免费通道首个回复没有可执行源码，下一次传输中断。随后一个付费候选未通过编译检查，另一个通过了全部 12 个开发案例，相对自然排序修复 5 项、退步 0 项。[样例来源](https://github.com/npm/node-semver/tree/b37b033b585ad5e575afeccadb426ea41bc6cea4/test/fixtures) · [门控复核](../evidence/semver-order-gate-v1.json) · [官方样例成绩](../evidence/semver-order-results-v1.json)

**真实发布记录。** 官方样例评分结束后，固定同一函数，事先列出 12 个 npm 包。每包取公开注册表中 2025 年 1 月 1 日 UTC 之前最后发布的 64 个有效版本，包含预发行版。按发布时间取全部相邻对，再对每个窗口的 64 个版本完整排序。两个检验都用 npm `semver@7.8.5` 的优先级作答案。比如 Vite 先发布 `5.3.0-beta.2`，再发布 `5.3.0`；自然排序把后者排在前面。

| 比较器 | 相邻对判定正确 / 756 | 整包顺序完全一致 / 12 |
| --- | ---: | ---: |
| 通用自然排序，启用数字比较 | 739 | 2 |
| DSHRSI 冻结的模型生成工具 | 756 | 12 |
| npm semver 7.8.5 | 756 | 12 |

复查发现 Vue 的一个相邻对恰好也出现在开发案例中。剔除该对后，冻结工具 **755/755**，自然排序 **739/755**。完整包顺序对单个错位就很敏感，同一包内的版本对也相互关联。[窗口与取样规则](../evidence/npm-release-order-plan-v1.json) · [版本与发布时间](../evidence/npm-release-order-inputs-v1.json) · [逐包结果](../evidence/npm-release-order-results-v1.json) · [重叠复核](../evidence/npm-release-order-overlap-v1.json)

**复杂规则的失败案例。** 先前测过另一项任务：判断一个版本是否满足完整 npm 范围表达式。三次付费草稿中，最后一份在 24 个开发案例上修复 12 项，但损害 3 项原有行为。宿主拒绝了全部草稿。171 个互不重复、采用默认参数且版本为字符串的官方用例中，系统保留的字面相等策略正确 78 个，首份模型草稿正确 79 个，参考库正确 171 个。版本排序是随后单独冻结的较小任务，未修改这个结果。[范围用例](../evidence/semver-transfer-results-v1.json) · [三次门控决定](../evidence/semver-transfer-gate-v1.json)

### 离线复算

先在项目根目录运行 `pnpm install --frozen-lockfile` 和 `pnpm run build`。以下命令复算快照及已保存的注册表记录，不调用模型。首次复算官方用例时会读取固定提交的公开测试文件并校验 SHA-256。

```bash
node bench/npm_release_order.mjs
node bench/semver_transfer.mjs audit
python bench/semver_fixtures.py
DSHRSI_SEMVER_SUITE=order node bench/semver_transfer.mjs audit
DSHRSI_SEMVER_SUITE=order python bench/semver_fixtures.py
```

在 PowerShell 中，最后两条先设置 `$env:DSHRSI_SEMVER_SUITE='order'`。工具源码、门控和外部用例的通过数可以分别检查。[生成的比较器和发布记录](../evidence/semver-order-candidates-v1.json)
