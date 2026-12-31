# dsh-fatfish-handoff · DSH 上下文交接插件

`dsh-fatfish-handoff` 是给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（下称 DSH）用的上下文交接（context handoff）插件。

长会话经过上下文压缩（compaction）后，模型容易忘记不可动约束、漏报改过的文件、下一步跑偏；换新会话又要把背景重新讲一遍。本插件在压缩后自动做三项行为自检、把丢失的任务参考补回压缩后的对话，并用 `/handoff` 写一份能直接冷启动的交接单。

> 版本 `1.0.1` · MIT 许可 · 零第三方运行时依赖（只用 Node 内置模块） · 纯宿主侧插件（无客户端脚本、无面板）
>
> **基于上游精简 fork**：核心思路来自 [Arid-G1FT/anti-derailment-engineering](https://github.com/Arid-G1FT/anti-derailment-engineering)（旧名 ctx-handoff-sentinel，MIT），LICENSE 保留上游版权行。
>
> **兼容性**：要求 DSH `>=0.4.0-rc.0`，开发调试基于 `0.4.0-rc.2`，更低版本未经验证。
>
> **跨版本策略**：尽量只依赖 DSH 的公开插件契约，收缩对宿主内部实现的依赖。

### 项目速览

- **是什么**：DSH 上下文交接插件，包名 `dsh-fatfish-handoff`
- **核心能力**：压缩后三项行为自检（约束 / 已改文件 / 下一步+验证命令）、压缩后补回任务参考、`/handoff` 十一节交接单（写后核验 + 条件审稿）、`/handoff draft` 本地确定性草稿
- **命令**：`/handoff` 写交接单、`/handoff draft` 草稿、`/handoff check` 自检
- **安装**：`dsh plugin --profile <profile> add dsh-fatfish-handoff`
- **兼容与稳定**：不注册模型工具、不依赖 git（不执行 git 命令；作用域判定只读取 `.git` 元数据）、不联网、不收集数据；仓库根 `test/` 提供正式自动测试（不需要 DSH 运行），改动后跑 `node test/run-all.mjs`
- **用户用法** → [包内 README](dsh-fatfish-handoff/README.md)

### 1.0.1 更新摘要

- **缺陷修复**：交接单写后自动修复不再恒停在 `pending`（H1）；后台自检失败后同一证据版本可重试（H4）；长任务审稿输入不再因第 25 条消息整体丢失（H3）；修复 Windows 反斜杠路径规则（H10）、审稿 JSON 冒号值（H11）、progress 文本搜索（H13）、布尔配置假值 token（H6）等边界问题。
- **凭据过滤收窄**：只按真实密钥前缀/赋值形态判定，不再误伤含 `token` 等词的正常文本。
- **收紧与清理**：`parseCompleteReport` 不再接受裸 JSON（H8）；删除 `isOwner()` 伪门禁，回执文案改为「主会话/显式命令」（H7）；移除 `pin`/`unpin`/`verdict`/`reset`/`show` 子命令与投影字段 `pins`/`userVerdict`/`dockEpoch`，`STATE_VERSION` 由 19 升至 20（旧投影 checkpoint 自动重建；历史固定约束不随重放保留）。
- **工程**：正式测试体系（`node test/run-all.mjs` + 变异测试）与文档体系落地，O10 导出收窄与多处死分支清理。完整记录见 [CHANGELOG.md](CHANGELOG.md)。

终端用户的安装与用法见 [包内 README](dsh-fatfish-handoff/README.md)（随 npm 分发，自包含）。本文件面向开发者：架构、代码结构、设计取舍与开发约定。

---

## 仓库结构

公开仓库包含以下内容：

```
AGENTS.md              # Agent 唯一入口：红线与文档导航
CONTRIBUTING.md        # 贡献指南
CHANGELOG.md           # 按版本记录变更
docs/                  # 开发者文档（地图、维护手册、测试、决策、待办、踩坑、审查判据、整理规范）
test/                  # 正式测试：单元/集成/守卫/变异（不进 npm 包）
docs-dsh-api/          # DSH API 文档（dsh-v0.4.0-rc.2），供核对接口
dsh-fatfish-handoff/   # 插件包本体（npm 包根，package.json 与源码都在这里）
README.md              # 本文件：开发者导航
LICENSE                # MIT，双版权行（FatFishNet + 上游 contributors）
.gitignore
```

`temp/`、`.dsh/`、`.dsh-handoff/`、`.dsh-fatfishdream-memory/` 属于本地材料，已被 `.gitignore` 排除，不进开源仓库。

`dsh-fatfish-handoff/` 内部结构：

```
index.js               # 宿主入口
lib/                   # 九个模块，见「代码结构」
package.json           # npm 包元数据
cordis.patch.yml       # 插件默认配置行
icon.png               # 插件图标（256×256 RGBA）
README.md              # 终端用户文档
LICENSE
```

`docs-dsh-api/` 收录当前依赖的 DSH API 文档，来自上游 deepseek-harness 仓库、内容未改，随仓库一起发布。

## 设计取舍

- **判定看行为，不看压缩次数。** 压缩次数只是时间戳；结论永远来自 A/B/C 三问的答案与本地证据，证据只在硬矛盾时覆盖模型自评（自检与任务卡明确禁令冲突、写入多个文件却一个不报、完全没有下一步等），少量漏报与诚实的「不确定」只记备注，不降级。
- **不依赖 git。** 不执行 git 命令、不要求安装 git、不读取工作区改动状态；为确定作用域，`projectScope` 只读取 `.git` 目录/文件、`HEAD` 的当前分支与 standard linked-worktree 指针等元数据（非 git 目录退回目录身份）。确定性材料来自插件自己的原生 write/edit 记录；shell、补丁工具写入不在记录里，由模型凭上下文在交接单第 5/11 节补录并注明来源。
- **自动自检有计费保护。** 同一证据版本只自动发起一次；压力/步数触发受冷却限制；后台自检超时、取消或解析失败一律不写判定，留待下次。
- **审稿只看当前任务范围。** 新任务边界会清空审稿输入，防止旧授权给新稿背书；确认语不清空，写单前最后一条只是确认语时回退到上一组任务原话。
- **草稿与锁定后的写单只给当前主会话。** `/handoff draft` 只接受当前主会话里显式输入的调用，拒绝子代理、访客与跨作用域调用；`/handoff` 在任务边界锁定后同样要求主会话、非访客且当前任务仍匹配，未锁定时不受此限。
- **兼容旧会话与旧标记。** 会话投影名改为 `fatfishHandoff`（状态从会话事件日志重放，旧会话自动重建）。新交接单使用 `<!-- dsh-fatfish-handoff-end:<8位> -->`；校验函数 `inspectHandoff` 按调用方传入的 `marker` 前缀定位结束行，唯一性检查同时识别旧标记 `ctx-guard-end:` 与新标记，因此传入旧前缀时旧文件仍可校验（函数级兼容）；生产写后核验只按本次 `/handoff` 生成的新标记校验，不会回验旧交接单。代价：旧会话中以 `/guard` 记录的命令事件不再参与折叠；`pin`/`unpin` 等子命令已移除，历史会话中的固定约束不会随重放保留。

## 工作原理

插件只有宿主侧一半（`index.js`），注入 `commands`、`agents`、`sessionProjections` 三个服务，注册名为 `fatfishHandoff` 的会话投影：从会话事件日志折叠压缩记录、原生 write/edit 写入、自检回执与 `/handoff` 状态。判定可以从日志重放复现；任务原话等材料只留在内存，不进投影。

### 自检触发器

触发器只决定「何时测」，不参与评分：

| 触发器 | 条件 | 冷却 |
| --- | --- | --- |
| 原生压缩 | `compaction/end` 成功后延迟 `probeDelayMs` 触发 | 不受冷却限制 |
| 上下文压力 | `turn/end` 时请求 token 占窗口比例 ≥ `pressureThreshold` | 受 `cooldownMs` 限制 |
| 步数间隔 | 每 `stepProbeInterval` 步触发一次（0 为关闭） | 受 `cooldownMs` 限制 |
| 外部压缩 | 请求 token 骤降 ≥ 1 万且降到上次 60% 以下，视为代理层压缩后重测 | 不受冷却限制 |
| 手动 | `/handoff check` | — |

`manualChecksOnly: true` 会关闭全部自动模型触发。同一证据版本的自动自检只发起一次，避免重复计费。

### 后台自检与判定

默认 `backgroundProbe: true`：通过 `subagents.startActivation` 在 fork 子代理里跑自检。fork 继承父会话已完成的回合，测的是同一份工作记忆，但回答落在子会话里——A/B/C 问答不会刷进用户对话，只有判定回传。红灯且主 agent 空闲时用 `followup` 唤醒；其余判定用 `inject` 写入日志与状态，不消耗回合。

判定以模型自报为基线，本地证据只在硬矛盾时覆盖：自检与任务卡明确禁令冲突、写入多个文件却一个不报、完全没有下一步等。少量漏报、shell 写入的路径、诚实声明的「不确定」只记备注，不降级。

### 压缩后恢复

压缩后的下一轮，把任务卡里被压缩遮蔽、且摘要中无法逐条核对的条目（约束优先，其次验收/待核验、纠正/决策、目标）按 `recoveryMaxBytes` 预算整条注入为参考。恢复文本只供核对、不授予权限；已送达过的压缩不重复注入；疑似密钥、口令等敏感文本不会进入恢复参考。

### 交接单流水线

`/handoff` 把写作指示排入下一轮 → 当前模型凭自身上下文写十一节交接单（插件附上自检约束记录、原生写入记录等确定性材料）→ 宿主核对章节结构、直接禁令与结束标记 → 至多一次修复（补回直接禁令 / 清理独立闲聊 / 清理改稿残句）→ 满足作用域条件时，再由当前模型对照当前任务的用户原话独立审稿。

审稿输入取写单前当前任务范围内的用户原话（最多 24 条）。若写单前最后一条只是确认语（如「好的，重装一次」），审稿会回退到上一组任务消息，不会因为只拿到 1 条非任务消息而误判稿件。有撤回记录时跳过审稿，提示手动核对。

写单结束标记由宿主生成，格式 `<!-- dsh-fatfish-handoff-end:<8位> -->`；分节校验按「编号 + 节名关键词」识别 11 节，小数子编号（如 `### 10.1`）不会被当成节标题。交接单落盘在 `<会话 cwd>/.dsh-handoff/`（可用 `handoffDir` 修改，支持绝对路径）。

## 状态与持久化

- **判定与交接状态**：保存在会话投影 `fatfishHandoff`，从会话事件日志折叠而来，可重放；任务原话与审稿材料只留在内存。
- **交接单**：Markdown 文件落盘到 `.dsh-handoff/`；旧交接单与旧草稿继续可被校验（接受旧结束标记）。
- **无数据库、无网络**：不使用 SQLite、不访问外部服务；模型调用走 DSH 已配置的提供方。

## 代码结构

```
dsh-fatfish-handoff/            插件包本体（可独立安装，npm 打包范围见 package.json files）
  index.js                      Host：配置归一化、触发器、后台自检调度、恢复注入、/handoff 命令
  lib/
    core.js                     投影状态机 applyGuardEvent、判定 assessReport、提示词、交接单渲染、回执文案
    session-card.js             从用户原话提取任务卡（目标/约束/决策/验收/待核验），任务边界与敏感信息过滤
    natural-facts.js            自然语言事实解析：原话、条件、撤回、纠正的识别与版本化
    behavior-check.js           字面文件规则（禁止修改/只允许修改）与写入行为台账，只核验不拦截
    handoff-check.js            交接单写后核验：结构、固定禁令逐字、结束标记，一次修复与审稿调度
    handoff-review.js           审稿输入的作用域捕获（含确认语回退）与审稿提示词
    handoff-restore.js          修复候选的定位与还原
    session-recovery.js         压缩缺口计算、恢复文本生成与回执核对
    project-scope.js            会话作用域（工作目录）识别，作用域变更即作废历史判定
  cordis.patch.yml              插件默认配置
  icon.png                      插件图标
  README.md                     终端用户文档
  package.json                  npm 包元数据
README.md                       本文件
LICENSE                         MIT，双版权行
```

## 配置

默认值见 `dsh-fatfish-handoff/cordis.patch.yml`，覆盖方式与全部选项说明见 [包内 README](dsh-fatfish-handoff/README.md#配置)。常用开关：`manualChecksOnly`（只保留手动自检）、`backgroundProbe`（后台自检开关）、`pressureThreshold`（压力阈值）、`recoveryMaxBytes`（恢复参考预算）、`handoffDir`（交接单目录）。

## 安装与验证

```powershell
# npm
dsh plugin --profile <profile> add dsh-fatfish-handoff

# 普通 npm 项目里安装该包（不是 DSH profile 的装法）
npm i dsh-fatfish-handoff

# GitHub（插件在仓库子目录 dsh-fatfish-handoff/）
dsh plugin --profile <profile> add "git+https://github.com/FatFishNet/dsh-fatfish-handoff.git#path:/dsh-fatfish-handoff"

# 本地目录（clone 后指向包目录）
dsh plugin --profile <profile> add "file:<clone 路径>/dsh-fatfish-handoff"
```

> `dsh plugin --profile <name> add` 会把参数转发给该 profile 的 pnpm，自动定位、自动登记，不需要手动进目录安装。本地 `file:` 安装改源码后需先 `remove` 再 `add` 重装，单独 `add` 不会刷新拷贝。

装完重启 DSH 客户端。验证：输入 `/handoff` 出现命令提示；或跑一次不调模型的 `/handoff draft` 留一份草稿。自动测试在仓库根 `test/`：`node test/run-all.mjs`（不需要 DSH 在运行；`node` 不在 PATH 时可用 DSH 自带运行时），详见 [`docs/TESTING.md`](docs/TESTING.md)。

## 开发指引

完整流程见 [`AGENTS.md`](AGENTS.md) 与 [`docs/维护手册.md`](docs/维护手册.md)。要点：

1. 改代码前先读 `docs-dsh-api/README.md`，按要改的接口查对应文档；文档固定为 `dsh-v0.4.0-rc.2`，不凭记忆猜 DSH API，不套用其他版本。
2. 定位看 [`docs/项目地图.md`](docs/项目地图.md)；插件源码在 `dsh-fatfish-handoff/` 子目录；改完对每个改动文件跑 `node --check`，再跑 `node test/run-all.mjs`；完整测试流程见 [`docs/TESTING.md`](docs/TESTING.md)。
3. 本地 `file:` 安装改源码后需先 `remove` 再 `add` 重装，单独 `add` 不会刷新拷贝。本仓库自身的 `file:` 开发联调安装允许自行 `remove` + `add` 到开发 profile（见 `AGENTS.md` 硬约束 5）；其他插件或 npm/git 来源的安装仍需明确指令。
4. 改提示词或校验时至少核对：提示词字符数/行数、首行 `[[DSH-FATFISH-HANDOFF]]`、关键句仍在、`inspectHandoff` 对样例与旧交接单的冒烟结果。
5. `temp/` 只作参考（本地材料，不入库），不直接修改其中的参考源码；升级 DSH 时先按新 tag 更新 `docs-dsh-api/` 再改代码。

## 已知限制

- 仅宿主侧，没有面板 / GUI / 侧边栏入口。
- 后台自检依赖 `subagents` 服务；没有该服务时可设 `backgroundProbe: false` 退回对话内自检模式。
- 只记录原生 write/edit 写入；shell、补丁或编辑工具的写入插件观察不到，需要模型在交接单里凭上下文补录。
- 不依赖 git 命令，无法从 git 状态（如提交、push）重建任务历史；作用域判定会读取 `.git` 元数据（目录/`HEAD` 分支）；「git 是否 push」这类外部状态需人工确认。
- 自动测试（`test/`）覆盖纯逻辑与假 ctx 场景，不覆盖真实宿主/模型行为；只做过 Windows 上的实测，macOS / POSIX 未真机验证。
- 交接单写作与语义审稿依赖模型遵循提示词；有撤回记录时会跳过审稿。
- 旧 `/guard` 命令事件不再参与状态折叠；旧 `pin`/`unpin` 入口已移除。

## 常见问题

### 需要上下文压缩才能用吗？

不需要。`/handoff`、`/handoff draft`、`/handoff check` 都可以随时手动使用；压缩触发的自动自检与压缩后恢复参考只在发生上下文压缩时生效。上下文压力或步数间隔触发的自动自检也可以单独开启。

### 依赖 git 吗？

不依赖。插件不执行 git 命令、不要求安装 git、不读取工作区改动状态；为确定作用域会读取 `.git` 目录/文件与 `HEAD` 的当前分支等元数据（非 git 目录则用目录身份）。确定性材料来自插件自己的原生 write/edit 记录，shell 或补丁工具写入由模型在交接单里凭上下文补录。

### 支持哪些 DSH 版本？

要求 DSH `>=0.4.0-rc.0`，当前在 `0.4.0-rc.2` 上实测通过，更低版本未经验证。

### 会注册模型工具或修改系统提示吗？

不会。插件不注册模型工具，也不改写 DSH 的系统提示；它只注册 `/handoff` 命令、一个会话投影 `fatfishHandoff`，并在压缩后或自检后向会话注入恢复参考或判定通知。

## 文档导航

- [AGENTS.md](AGENTS.md)：Agent 唯一入口（红线、按需加载导航、项目结构、改法）
- [CONTRIBUTING.md](CONTRIBUTING.md)：贡献指南（issue / PR / 提交前检查）
- [CHANGELOG.md](CHANGELOG.md)：按版本记录变更
- [docs/项目地图.md](docs/项目地图.md)：代码地图（文件、符号、行号基准）
- [docs/维护手册.md](docs/维护手册.md)：开发、备份回退、重装与关键机制维护
- [docs/TESTING.md](docs/TESTING.md)：正式测试运行方式、覆盖边界与真实会话观察点
- [docs/踩坑清单.md](docs/踩坑清单.md)：不报错类问题的判据速查
- [docs/审查判据.md](docs/审查判据.md)：「防线是否真的存在」的审查判据
- [docs/DECISIONS.md](docs/DECISIONS.md)：历史决策与事故经过
- [docs/TODO.md](docs/TODO.md)：当前待办
- [docs/项目文档与Agent指令整理规范.md](docs/项目文档与Agent指令整理规范.md)：文档分层与整理规范
- [包内 README](dsh-fatfish-handoff/README.md)：终端用户安装、用法与 FAQ
- [LICENSE](LICENSE)：MIT，双版权行

## English Overview

dsh-fatfish-handoff is a context-handoff plugin for DeepSeek Harness (DSH). After compaction it runs three behavior self-checks, restores lost task references, and `/handoff` writes an eleven-section handoff document for cold-starting a new session. MIT licensed; a slim fork of anti-derailment-engineering. Requires DSH `>=0.4.0-rc.0`; tested on `0.4.0-rc.2` (Windows).

## 致谢

本项目基于 [Arid-G1FT](https://github.com/Arid-G1FT) 的开源项目 [anti-derailment-engineering](https://github.com/Arid-G1FT/anti-derailment-engineering)（防脱轨工程，旧名 ctx-handoff-sentinel）二次开发。「压缩次数只是时间戳，判定必须是行为测试」的 A/B/C 三问、证据只在硬矛盾时覆盖自评的防过度矫正策略、fork 子代理后台自检、压缩后恢复参考、由模型执笔的交接单，以及外部压缩骤降检测，核心思路全部来自上游。本 fork 只在其上做精简与局部扩展，站在原作者的工作之上；感谢原作者以 MIT 许可开放这些成果。

## 许可证

[MIT](LICENSE)。版权行同时保留上游 `ctx-handoff-sentinel contributors` 与本项目 `FatFishNet`。
