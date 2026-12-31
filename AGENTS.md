# dsh-fatfish-handoff

DeepSeek Harness（下称 DSH）上下文交接插件 `dsh-fatfish-handoff` 的开源 fork（上游 `Arid-G1FT/anti-derailment-engineering`，只保留 `/handoff`、压缩后行为自检与恢复）。本文件是**唯一入口**：只放每次会话都要用的红线与导航，细节按触发条件读 `docs/`。

## 按需加载：什么时候读哪份文件

| 当你… | 读这个 | 为什么不在本文件 |
|---|---|---|
| 要改任何代码 | [`docs/项目地图.md`](docs/项目地图.md)、[`docs/维护手册.md`](docs/维护手册.md) | 文件/符号/行号定位与开发流程 |
| 要查或核对 DSH API | [`docs-dsh-api/README.md`](docs-dsh-api/README.md) | 固定 `dsh-v0.4.0-rc.2`，按接口查对应文档 |
| 要跑测试 / 验证改动 | [`docs/TESTING.md`](docs/TESTING.md) | 正式测试（`test/`）与验证边界 |
| 要排障 / 遇到「不报错但行为不对」 | [`docs/踩坑清单.md`](docs/踩坑清单.md) | 判据速查 |
| 要判断「这条防线真的存在吗」/ 做审查 | [`docs/审查判据.md`](docs/审查判据.md) | 审查判据与清单 |
| 要知道某个决定/事故的来历 | [`docs/DECISIONS.md`](docs/DECISIONS.md) | 历史决策经过 |
| 要找还有什么没做 | [`docs/TODO.md`](docs/TODO.md) | 当前待办（做完即删） |
| 要整理文档 / 判断文档该放哪 | [`docs/项目文档与Agent指令整理规范.md`](docs/项目文档与Agent指令整理规范.md) | 分层与执行流程 |
| 要提 issue / PR / 贡献 | [`CONTRIBUTING.md`](CONTRIBUTING.md) | 面向贡献者的规矩 |
| 要查版本变更 | [`CHANGELOG.md`](CHANGELOG.md) | 按版本的变更记录 |
| 要写或查终端用户用法 | [`dsh-fatfish-handoff/README.md`](dsh-fatfish-handoff/README.md) | 包内 README，随 npm 分发 |
| 犹豫时 | `Get-ChildItem docs\*.md` + 搜关键词 | 先搜再读，别猜 |

> 每个 `docs/` 文件都必须在这里有一行触发条件 —— 新增文档时同步加行。

## 这个项目是什么

纯宿主侧 DSH 插件（无客户端脚本、无面板），提供：

- **压缩后行为自检**：A/B/C 三问（约束、已改文件、下一步+验证命令），判定看行为不看压缩次数。
- **压缩后恢复参考**：把被压缩遮蔽、摘要无法逐条核对的任务卡条目按预算补回。
- **`/handoff`**：写十一节结构化交接单，宿主做写后核验（结构、固定禁令逐字、结束标记）、至多一次修复、条件审稿。
- **`/handoff draft`**：本地确定性草稿；**`/handoff check`**：手动自检。
- **技术属性**：不注册模型工具、不依赖 git、不联网、无数据库、零第三方运行时依赖；纯 ESM JavaScript；要求 DSH `>=0.4.0-rc.0`，开发与验证基于 `0.4.0-rc.2`。

## 硬约束

**只放「违反就会出事」的规矩；编号稳定，永远不要重排或改号。**

1. **改代码前先读 [`docs-dsh-api/README.md`](docs-dsh-api/README.md)，按要改的接口查对应文档。** 不凭记忆猜 DSH API，不套用其他版本的文档；升级 DSH 时先按新 tag 更新 `docs-dsh-api/` 再改代码。
2. **插件源码与包文件都在 `dsh-fatfish-handoff/` 子目录**（npm 包根）；`package.json` 的 `files` 是 npm 打包范围。不要把源码移到子目录外。
3. **不注册模型工具、不改写 DSH 系统提示。** 只注册 `/handoff` 命令、会话投影 `fatfishHandoff`，并在压缩后/自检后注入恢复参考或判定通知。
4. **不依赖 git、不跑外部命令、不联网、不引入第三方运行时依赖。** 只使用 Node 内置模块；不要引入数据库或常驻外部服务。作用域判定只读取 `.git` 目录/文件与 `HEAD` 元数据，不执行 git 命令、不读取工作区改动状态。
5. **安装/卸载 profile 插件的边界**：本仓库自身的 `file:` 开发联调安装（将本仓库 `dsh-fatfish-handoff/` 目录安装到本机开发 profile）允许 Agent 自行执行 `remove` + `add` 重装，无需逐次询问；**其他插件，或本仓库的 npm/git 来源安装/卸载，仍需用户明确指令**。本地 `file:` 安装改源码后必须先 `remove` 再 `add`（单独 `add` 不会刷新拷贝），装完需重启客户端生效。
6. **改代码前先备份**到本地 `temp/backup-*` 或快照（`temp/` 不进开源仓库）；回退可用 `temp/backup-pre-fix/`、`temp/snapshots/after-batch*`。**不要修改 `temp/anti-derailment-engineering-main/`**（最早参考源码，只读）。
7. **改动后对每个改动 JS 文件跑 `node --check`，并跑 `node test/run-all.mjs`（见 [`docs/TESTING.md`](docs/TESTING.md)）；改关键防线时再跑 `node test/meta-mutation-test.mjs`。** 自动测试只覆盖纯逻辑与假 ctx 场景，不覆盖真实宿主/模型行为；不要用「已测试」描述未验证的内容。
8. **改提示词、校验或用户可见文案时核对**：提示词首行标识 `[[DSH-FATFISH-HANDOFF]]`、关键句仍在、`inspectHandoff` 对样例与旧交接单的行为、文案与 `dsh-fatfish-handoff/README.md` 一致。
9. **会话投影键保持 `fatfishHandoff`；旧结束标记 `ctx-guard-end:` 仍须兼容（函数级）；历史 wire 名 `guard*`/`DSH_GUARD_JSON`/`PROBE_MARKER` 不改名。** 状态字段或折叠语义变更必须同步 bump `STATE_VERSION`（当前 20；A2 已移除恒空字段 `pins`/`userVerdict`/`dockEpoch`），不擅自回退。
10. **`temp/`、`.dsh/`、`.dsh-handoff/`、`.dsh-fatfishdream-memory/` 属于本地材料，不进开源仓库**（见 `.gitignore`）；不要删除 `temp/` 中的审查记录与快照。
11. **git 提交与 npm 发布由维护者负责**，Agent 不做 git 写操作；版本号只在维护者明确要求时升。
12. **公开文件（README、docs/、CHANGELOG、CONTRIBUTING、AGENTS）不写本机绝对路径、账号或机器专属信息。** README 不配图、不写项目内部进度或 changelog，也不写与上游的实现差异对比。
13. **不确定的事实不要编造**：命令、路径、行号、符号、测试结果都要以当前代码或实测为准；拿不准写 `TODO(需人工确认)`。

## 已知行为与限制（速览）

- 仅宿主侧，无面板 / GUI / 侧边栏入口。
- 后台自检依赖 `subagents` 服务；没有该服务时可设 `backgroundProbe: false` 退回对话内自检。
- 只记录原生 write/edit 写入；shell、补丁或编辑工具的写入需要模型在交接单里凭上下文补录并注明来源。
- 旧 `/guard` 命令事件不再参与状态折叠；`pin`/`unpin` 等子命令已移除。
- H1 自动修复的 `repaired` 路径与压缩触发相关路径**未在真实会话触发**（只有假 ctx 冒烟）；详见 [`docs/TODO.md`](docs/TODO.md) 与 [`docs/TESTING.md`](docs/TESTING.md)。
- 自动测试（`test/`）不需要 DSH 在运行，也不测模型行为；真实会话的观察点仍按 [`docs/TESTING.md`](docs/TESTING.md) 人工核对。

## 项目结构

```text
AGENTS.md                    # 本文件：唯一入口（红线 + 导航）
CONTRIBUTING.md              # 贡献指南（issue / PR / 提交前检查）
CHANGELOG.md                 # 按版本记录变更
README.md                    # 开发者导航（架构、结构、安装、FAQ）
docs/                        # 项目文档（地图、维护手册、测试、决策、待办、踩坑、审查判据、整理规范）
test/                        # 正式测试（unit / integration / guards + 变异测试；不进 npm 包）
docs-dsh-api/                # DSH API 文档（dsh-v0.4.0-rc.2），供核对接口，随仓库发布
dsh-fatfish-handoff/         # 插件包本体（npm 包根）：index.js、lib/、README.md、package.json、cordis.patch.yml、icon.png、LICENSE
LICENSE                      # MIT，双版权行
temp/                        # 本地临时材料与备份（.gitignore 排除，不进开源仓库）
.dsh-handoff/                # 交接单（本地，.gitignore 排除）
```

## 怎么改这个项目

1. 读 [`AGENTS.md`](AGENTS.md) 本页红线 → [`docs/项目地图.md`](docs/项目地图.md) 定位 → [`docs/维护手册.md`](docs/维护手册.md) 流程 → 按需查 [`docs-dsh-api/README.md`](docs-dsh-api/README.md)。
2. 备份当前文件到 `temp/backup-*`，再改。
3. 对改动文件跑 `node --check`，跑 `node test/run-all.mjs`（见 [`docs/TESTING.md`](docs/TESTING.md)），核对改动文件集合与哈希；改关键防线时补跑变异测试。
4. 本仓库 `file:` 开发联调按硬约束 5 自行 `remove` + `add` 重装，重启客户端后确认真实会话行为。
5. 同步文档：`docs/项目地图.md` 的行号（按符号锚点重算）、`AGENTS.md`、`docs/TODO.md`、`CHANGELOG.md`。

## 遇到不确定

- 先用 [`docs-dsh-api/README.md`](docs-dsh-api/README.md) 查接口；仍不明确时查本机已装插件源码或相邻项目实现（只读参考），不要凭记忆猜。
- 相邻项目 `dsh-fatfishdream-memory` 的 `docs/` 可作为文档组织方式的参考，但不要把它的插件细节照搬进本仓库。
- 结论无法核实时标 `TODO(需人工确认)`，不要写给读者。

## 文档与记忆的边界

跨会话必须一直生效的行为要求写进本文件；过程、案例、实测数字放 `docs/`；临时过程放本地 `temp/`。**对话记忆不是规范来源**：不要把长期规则只放在记忆或对话里。
