# dsh-fatfish-handoff · DSH 上下文交接插件

`dsh-fatfish-handoff` 是给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（下称 DSH）用的上下文交接（context handoff）插件。

让长会话在上下文压缩（compaction）后不丢约束、已改文件和下一步；换新会话时用 `/handoff` 写一份十一节交接单，直接冷启动接手。

> 版本 `1.0.1` · MIT 许可 · 零第三方运行时依赖（只用 Node 内置模块）
>
> **兼容性**：要求 DSH `>=0.4.0-rc.0`，**更低版本未经验证**；当前在 DSH `0.4.0-rc.2` 上实测通过。
>
> **基于上游**：精简 fork 自 [Arid-G1FT/anti-derailment-engineering](https://github.com/Arid-G1FT/anti-derailment-engineering)（旧名 ctx-handoff-sentinel，MIT），LICENSE 保留上游版权行。

### 项目速览

- **是什么**：DeepSeek Harness（DSH）的上下文交接插件，包名 `dsh-fatfish-handoff`
- **核心能力**：压缩后三项行为自检、压缩后补回任务参考、`/handoff` 十一节交接单（写后核验 + 条件审稿）
- **命令**：`/handoff` 写交接单、`/handoff draft` 草稿、`/handoff check` 自检
- **安装**：`dsh plugin --profile <profile> add dsh-fatfish-handoff`
- **兼容性**：要求 DSH `>=0.4.0-rc.0`，当前在 `0.4.0-rc.2` 上实测通过
- **源码仓库** → [FatFishNet/dsh-fatfish-handoff](https://github.com/FatFishNet/dsh-fatfish-handoff)

### 1.0.1 更新内容

- 交接单写后自动修复不再恒停在待核验；后台自检失败后可再次触发。
- 长任务审稿输入不再因消息超过 24 条而整体丢失。
- 凭据过滤不再误伤含 `token` 等词的正常文本。
- 收紧 `DSH_GUARD_JSON` 报告：不再接受裸 JSON，需带标记或整段 `json` 围栏。
- 移除已废弃的 `pin`/`unpin`/`verdict`/`reset`/`show` 子命令；投影状态 `STATE_VERSION` 升至 20，旧会话自动重放重建（历史固定约束不随重放保留）。
- 界面文案中的「所有者/机主」统一改为「主会话/显式命令」；修复 Windows 反斜杠路径、审稿 JSON 含冒号值、progress 文本搜索、布尔配置假值等边界问题。

---

## 它能做什么

- **压缩后行为自检**：压缩后自动让模型回答三个问题——A 还能复述不可动约束吗？B 能按文件列出改动和原因吗？C 能给出下一步和可运行的验证命令吗？宿主用本地证据核对答案，判定 🟢🟡🔴 并写回会话状态。
- **压缩后补回参考**：压缩后的下一轮，把任务卡里被压缩遮蔽的目标、约束、决策等按字节预算（`recoveryMaxBytes`）补回为参考，减少信息丢失。
- **交接单**：`/handoff` 让当前模型按十一节框架写完整交接单，插件核验写入结果；`/handoff draft` 不调模型，本地生成确定性草稿。
- **后台自检不刷屏**：默认在 fork 子代理里做 A/B/C 问答，只有判定回传主会话。
- **全本地**：不联网、不收集数据，不依赖 git（不执行 git 命令；作用域判定只读取 `.git` 元数据）；模型调用走 DSH 已配置的提供方。

## 安装

要求 DSH ≥ 0.4.0-rc.0（开发调试基于 0.4.0-rc.2，更低版本未经验证）。三种安装方式任选其一：

```powershell
# 从 npm 安装
dsh plugin --profile <profile> add dsh-fatfish-handoff

# 普通 npm 项目里安装该包（不是 DSH profile 的装法）
npm i dsh-fatfish-handoff

# 从 GitHub 仓库安装（插件在仓库子目录 dsh-fatfish-handoff/）
dsh plugin --profile <profile> add "git+https://github.com/FatFishNet/dsh-fatfish-handoff.git#path:/dsh-fatfish-handoff"

# 从本地目录安装（clone 后指向包目录）
dsh plugin --profile <profile> add "file:<clone 路径>/dsh-fatfish-handoff"
```

> `dsh plugin --profile <profile> add ...` 会以 `<profile>` 对应的 profile 目录为工作目录转发给 pnpm，自动定位、自动登记，不需要手动进目录安装。本地 `file:` 安装改源码后需先 `remove` 再 `add` 重装，单独 `add` 不会刷新拷贝。

装完**重启 DSH 客户端**。验证方式：输入 `/handoff` 能看到命令提示；或跑一次不调模型的 `/handoff draft` 确认插件已加载。

## 命令速查

| 命令 | 作用 | 调用模型 |
| --- | --- | --- |
| `/handoff` | 让当前模型基于上下文写完整交接单（十一节），写入后自动核验，满足条件时再由模型审稿 | 是，可能计费；审稿可能另行计费 |
| `/handoff draft` | 本地生成确定性草稿（任务卡、写入记录、上下文压力等），仅限当前主会话，拒绝子代理、访客与跨作用域调用 | 否 |
| `/handoff check` | 立即做一次三项行为自检，返回判定、理由和证据计数；任务原话范围待核验或非主会话时会被拒绝并提示 | 是，可能计费 |

### 自检判定 🟢🟡🔴 的含义

- 🟢 绿灯：仅在当前授权内继续。
- 🟡 黄灯：先补核受影响的步骤，其他已授权工作可继续。
- 🔴 红灯：暂停相关操作，先核对约束和受影响步骤。

判定以模型自报为基线，本地证据只在硬矛盾时降级（如自检与任务卡明确禁令冲突、写入多个文件却一个不报）；少量漏报和诚实声明的「不确定」只记备注，不降级。压缩次数本身不参与评分。

### 自动自检的触发时机

- 原生压缩成功后（延迟 `probeDelayMs`，不受冷却限制）。
- 上下文压力达到 `pressureThreshold`（默认 70%）。
- 每 `stepProbeInterval` 步（默认 0，关闭）。
- 检测到外部压缩：请求 token 骤降时视为代理层压缩（如 billion-context），自动重测。
- 设 `manualChecksOnly: true` 可关闭全部自动触发，只保留 `/handoff check`。

默认在 fork 子代理里后台自检：A/B/C 问答不会出现在你的对话里，只有判定回传；红灯会唤醒主 agent 处理，其余判定静默记录、不消耗回合。搭配 billion-context 等代理层压缩器（默认 75% 触发压缩）时，默认 0.70 的压力阈值能在压缩前先拿到一次判定，判红时仍有余量决定是否交接。

## 交接单怎么用

1. 输入 `/handoff`，等模型写完并看到核验回执。
2. 打开生成的文件（默认在会话工作目录的 `.dsh-handoff/HANDOFF-<时间戳>-<编号>.md`），核对目标、约束与文件清单。`/handoff draft` 的草稿文件名不同，为 `<sessionId>-<ISO时间戳>.md`，同样落在该目录。
3. 把完整正文粘贴给新会话即可冷启动接手。

交接单固定十一节：任务来源与授权边界 / 目标与完成标准 / 进度盘点 / 关键决策与理由 / 涉及文件清单 / 已知坑与失败尝试 / 当前卡点与未完成项 / 下一步 / 约束 / 复跑命令与结果 / **代码状态快照**。

- 第 1 节只写仍生效的直接禁令与写入依据，任务目标和过程归入第 2、4 节，避免授权边界被任务历史淹没。
- 第 10 节每行写完整命令与结果，只有结果没有命令的注明「仅结果」；第 11 节记录交接那一刻最后一次构建/测试的命令与结果、哪些改动已验证（含验证方式）、哪些未验证，可核验时附文件哈希或行数。
- 第 10、11 节记录的命令结果是交接时已核实的事实，新会话直接引用即可，不需要为冷启动复跑。
- 开头的「当前最重要的事实」不超过 5 条，只写接手人必须知道的事实；旧交接单的状态与回执不写进头部。
- 交接单结尾的结束标记由宿主自动附上（`<!-- dsh-fatfish-handoff-end:<8位> -->`）；旧标记 `ctx-guard-end:` 在 `inspectHandoff` 函数级兼容（按调用方传入的 `marker` 前缀校验），生产写后核验只按本次生成的新标记校验。

写入后插件会核对章节结构、直接禁令和结束标记，至多修复一次；满足作用域条件时再由当前模型对照当前任务的用户原话独立审稿（可能另行计费）。若写单前最后一条消息只是确认语，审稿会回退到上一组任务原话，不会因为输入不足而误判。回执会明确区分「稿件有歧义」和「送审消息不足」两种待核验原因。有撤回记录时会跳过审稿，请手动核对。

## 配置

插件的 `cordis.patch.yml` 已带默认配置，装完即用。要覆盖时，在 profile 的 `cordis.patch.yml` 中修改 `id: dsh-fatfish-handoff` 那一项：

```yaml
- id: dsh-fatfish-handoff
  name: 'dsh-fatfish-handoff'
  config:
    enabled: true                # 总开关
    manualChecksOnly: false      # true: 只在显式 /handoff check 时自检，关闭全部自动模型触发
    autoProbe: true              # 原生压缩后的后续流程：压缩后自检 + 压缩后恢复参考（关掉不影响压力/步数/外部压缩骤降/手动检查）
    backgroundProbe: true        # true: 在 fork 子代理里跑自检，只回传判定；false: 在对话里回答 A/B/C
    probeProvider: 'fork'        # 'fork' 继承已完成回合；'spawn' 全新启动（不是记忆测试）
    probeTimeoutMs: 120000       # 后台自检超时，5000–600000
    probeDelayMs: 1200           # 压缩后延迟触发，0–60000
    cooldownMs: 600000           # 压力/步数触发的冷却，0–86400000；压缩触发不受限
    pressureProbe: true          # 上下文压力触发
    pressureThreshold: 0.7       # 压力阈值，0.1–0.95
    stepProbeInterval: 0         # 每 N 步触发一次，0 为关闭，上限 1000
    rootsOnly: true              # 只在根会话生效
    recoveryMaxBytes: 1600       # 压缩后恢复参考的预算（字节），384–12000
    handoffDir: '.dsh-handoff'   # 交接单落盘目录（相对会话 cwd；支持绝对路径）
```

## 数据存在哪

- **交接单**：明文 Markdown，写在会话工作目录的 `.dsh-handoff/`（可用 `handoffDir` 修改，支持绝对路径）。
- **判定与交接状态**：存在会话投影里，从会话事件日志折叠而来，可重放；任务原话与审稿材料只留在内存。
- **无数据库、无外部服务**：插件不使用 SQLite，也不访问外部服务；模型调用走 DSH 已配置的提供方。
- 疑似密钥、口令、验证码等敏感文本不会进入任务卡与恢复参考。

## 计费与隐私

- **会调用模型（可能计费）的操作**：`/handoff`（满足条件时的审稿可能另行计费）、`/handoff check`、自动自检。自动自检对同一证据版本只发起一次，压力/步数触发受冷却限制，避免重复花费。
- **完全本地、不调模型的操作**：`/handoff draft`、判定计算、恢复参考生成。
- 插件本身不联网、不收集数据。

## 常见问题

### 压缩后模型忘了约束怎么办？

插件会在压缩后自动自检并给出 🟢🟡🔴 判定，同时把任务卡里丢失的约束、目标等按预算补回为参考。看到 🟡 先补核受影响步骤，看到 🔴 暂停相关操作、核对用户原话；也可以随时 `/handoff check` 手动复查。

### 需要上下文压缩才能用吗？

不需要。`/handoff`、`/handoff draft`、`/handoff check` 随时可以手动使用；压缩触发的自动自检与压缩后恢复参考只在发生上下文压缩时生效，也可以改用上下文压力或步数间隔触发自动自检。

### 会注册模型工具或修改系统提示吗？

不会。插件不注册模型工具，也不改写 DSH 的系统提示；它只注册 `/handoff` 命令、一个会话投影，并在压缩后或自检后向会话注入恢复参考或判定通知。

### 自检的问答会刷进我的对话吗？

默认不会。自检在 fork 子代理的独立会话里回答，只有判定回传主会话；红灯会唤醒主 agent 处理，其余判定静默记录。设 `backgroundProbe: false` 才会退回旧的「在对话里回答 A/B/C」模式。

### 哪些操作会计费？怎么只用手动模式？

`/handoff`、`/handoff check` 和自动自检会调用模型，可能计费；`/handoff draft` 完全本地。设 `manualChecksOnly: true` 后，只有显式 `/handoff check` 才会触发自检。

### /handoff 和 /handoff draft 有什么区别？

`/handoff` 让当前模型凭上下文写完整交接单，包含只有模型记得的决策理由、失败尝试，写入后自动核验；`/handoff draft` 不调模型，由插件本地导出确定性材料（任务卡、写入记录等），适合快速留档或模型不可用时兜底。

### 交接单存在哪里？怎么在新会话使用？

默认在会话工作目录的 `.dsh-handoff/` 下（可用 `handoffDir` 修改，支持绝对路径）。核对正文后，把完整交接单粘贴给新会话即可；第 10、11 节已核实的命令结果直接引用，不需要复跑。

### 为什么 shell 改的文件不在写入记录里？

插件只记录原生 write/edit 工具的写入，shell、补丁或编辑工具的写入观察不到。交接单提示词已要求模型凭上下文逐个补录这些改动并注明来源；自检也不会因为这类路径缺失而降级。

### 回执说「待核验」是稿件有问题吗？

不一定。回执会区分三种情况：结构或直接禁令未通过（需要补齐副本）；模型审稿认为原意或授权可能有偏差（对照原话核对指定行）；送审消息不足（写单前只有 1 条非任务消息，语义审稿未完成，请对照原会话原话手动核对）。只有前两种是稿件本身的问题。

### 结束标记为什么是 `dsh-fatfish-handoff-end`？旧交接单还能用吗？

新交接单使用 `<!-- dsh-fatfish-handoff-end:<8位> -->` 作为结束标记。校验函数 `inspectHandoff` 按调用方传入的 `marker` 前缀定位结束行，唯一性检查同时识别 `ctx-guard-end:` 与 `dsh-fatfish-handoff-end:` 两种前缀，因此传入旧前缀时旧交接单/旧草稿仍可通过函数校验；当前 `/handoff` 的写后核验只使用本次请求生成的新标记，不会回验旧文件。

### 交接单里写了 `### 10.1` 这样的子标题会被拒吗？

不会。分节校验只把「编号 + 节名关键词」的标题当作 11 节的节标题，`10.1` 这类小数子编号按子标题/正文处理；缺节或节名不对仍会被拒。

### 支持哪些 DSH 版本？没有 subagents 服务怎么办？

需要 DSH ≥ 0.4.0-rc.0，开发调试基于 0.4.0-rc.2，更低版本未经验证。后台自检依赖 `subagents` 服务；当前组合没有加载时，设 `backgroundProbe: false` 可退回对话内自检模式。

### 和上游 anti-derailment-engineering 是什么关系？

本项目是它的精简 fork（MIT），基于其核心思路做了精简与局部扩展。旧版 `/guard` 命令和 `pin`/`unpin` 子命令不再识别；历史会话中的固定约束不会随重放保留。

## 卸载

```powershell
dsh plugin --profile <profile> remove dsh-fatfish-handoff
```

并从 profile 的 `cordis.patch.yml` 删除 `id: dsh-fatfish-handoff` 项。

## 已知限制

- 仅宿主侧插件，没有面板 / GUI / 侧边栏入口。
- 后台自检依赖 `subagents` 服务；没有时可设 `backgroundProbe: false` 退回对话内自检。
- 只记录原生 write/edit 写入；shell、补丁或编辑工具的写入插件观察不到。
- 自动测试在仓库根 `test/`（不随 npm 包分发，需要 Node，不需要 DSH 在运行）；只做过 Windows 实测，macOS / POSIX 未真机验证。
- 不依赖 git 命令（作用域判定只读取 `.git` 元数据）；「git 是否 push」这类外部状态需人工确认。
- 交接单写作与语义审稿依赖模型遵循提示词；有撤回记录时会跳过审稿。
- 旧 `/guard` 命令与 `pin`/`unpin` 子命令不再识别。
- 自动自检会调用模型，可能产生费用。

## English Overview

dsh-fatfish-handoff is a context-handoff plugin for DeepSeek Harness (DSH). After compaction it runs three behavior self-checks (constraints / changed files / next step), restores lost task references, and `/handoff` writes an eleven-section handoff document for cold-starting a new session. MIT licensed; a slim fork of anti-derailment-engineering. Requires DSH `>=0.4.0-rc.0`; tested on DSH `0.4.0-rc.2`.

## 致谢

本插件基于 [Arid-G1FT](https://github.com/Arid-G1FT) 的开源项目 [anti-derailment-engineering](https://github.com/Arid-G1FT/anti-derailment-engineering)（防脱轨工程，旧名 ctx-handoff-sentinel）二次开发。「用行为自检而非压缩次数判断上下文状态」的核心思路、A/B/C 三项测试、后台自检与交接单机制都来自原作者的工作；本项目只做精简与局部扩展。感谢原作者以 MIT 许可开放源码，LICENSE 中完整保留了上游版权行。

## 许可证

[MIT](LICENSE) —— 版权行同时保留上游 `ctx-handoff-sentinel contributors` 与本项目 `FatFishNet`。
