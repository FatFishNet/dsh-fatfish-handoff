# dsh-fatfish-handoff · DSH 上下文交接插件

`dsh-fatfish-handoff` 是给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（下称 DSH）用的上下文交接（context handoff）插件。

长会话经过上下文压缩（compaction）后，模型容易忘记不可动约束、漏报改过的文件、下一步跑偏；换新会话又要把背景重新讲一遍。本插件在压缩后自动做三项行为自检、把丢失的任务参考补回压缩后的对话，并用 `/handoff` 写一份能直接冷启动的交接单。

> 版本 `1.0.0` · MIT 许可 · 零第三方运行时依赖（只用 Node 内置模块） · 纯宿主侧插件（无客户端脚本、无面板）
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
- **兼容与稳定**：不注册模型工具、不依赖 git、不联网、不收集数据；仓库暂无正式测试套件，改动后用 `node --check` 与临时冒烟验证
- **用户用法** → [包内 README](dsh-fatfish-handoff/README.md)

终端用户的安装与用法见 [包内 README](dsh-fatfish-handoff/README.md)（随 npm 分发，自包含）。本文件面向开发者：架构、代码结构、设计取舍与开发约定。

---

## 仓库结构

公开仓库只包含以下内容：

```
docs-dsh-api/          # DSH API 文档（dsh-v0.4.0-rc.2），供核对接口
dsh-fatfish-handoff/   # 插件包本体（npm 包根，package.json 与源码都在这里）
README.md              # 本文件：开发者导航
LICENSE                # MIT，双版权行（FatFishNet + 上游 contributors）
.gitignore
```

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

- **判定看行为，不看压缩次数。** 压缩次数只是时间戳；结论永远来自 A/B/C 三问的答案与本地证据，证据只在硬矛盾时覆盖模型自评（复述的约束与固定禁令冲突、写入多个文件却一个不报、完全没有下一步等），少量漏报与诚实的「不确定」只记备注，不降级。
- **不依赖 git。** 不读 git 状态、不跑外部命令；确定性材料来自插件自己的原生 write/edit 记录。shell、补丁工具写入不在记录里，由模型凭上下文在交接单第 5/11 节补录并注明来源。
- **自动自检有计费保护。** 同一证据版本只自动发起一次；压力/步数触发受冷却限制；后台自检超时、取消或解析失败一律不写判定，留待下次。
- **审稿只看当前任务范围。** 新任务边界会清空审稿输入，防止旧授权给新稿背书；确认语不清空，写单前最后一条只是确认语时回退到上一组任务原话。
- **草稿只给当前主会话的所有者。** `/handoff draft` 拒绝子代理、访客与跨作用域调用；模型写单路径不受影响。
- **兼容旧会话与旧标记。** 会话投影名改为 `fatfishHandoff`（状态从会话事件日志重放，旧会话自动重建）；旧结束标记 `ctx-guard-end:` 仍被校验器接受：新交接单使用 `<!-- dsh-fatfish-handoff-end:<8位> -->`，旧交接单/草稿继续可识别。代价：旧会话中以 `/guard` 记录的命令事件不再参与折叠；`pin`/`unpin` 等子命令已移除，历史固定约束沿用现有状态。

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

判定以模型自报为基线，本地证据只在硬矛盾时覆盖：复述的约束与固定禁令冲突、写入多个文件却一个不报、完全没有下一步等。少量漏报、shell 写入的路径、诚实声明的「不确定」只记备注，不降级。

### 压缩后恢复

压缩后的下一轮，把任务卡里被压缩遮蔽、且摘要中无法逐条核对的条目（约束优先，其次验收/待核验、纠正/决策、目标）按 `recoveryMaxBytes` 预算整条注入为参考。恢复文本只供核对、不授予权限；已送达过的压缩不重复注入；疑似密钥、口令等敏感文本不会进入恢复参考。

### 交接单流水线

`/handoff` 把写作指示排入下一轮 → 当前模型凭自身上下文写十一节交接单（插件附上固定禁令、原生写入记录等确定性材料）→ 宿主核对章节结构、固定禁令原文与结束标记 → 至多一次修复（补回直接禁令 / 清理独立闲聊 / 清理改稿残句）→ 满足作用域条件时，再由当前模型对照当前任务的用户原话独立审稿。

审稿输入取写单前当前任务范围内的用户原话（最多 24 条）。若写单前最后一条只是确认语（如「好的，重装一次」），审稿会回退到上一组任务消息，不会因为只拿到 1 条非任务消息而误判稿件。作用域待核验或有撤回记录时跳过审稿，提示手动核对。

写单结束标记由宿主生成，格式 `<!-- dsh-fatfish-handoff-end:<8位> -->`；分节校验按「编号 + 节名关键词」识别 11 节，小数子编号（如 `### 10.1`）不会被当成节标题。交接单落盘在 `<会话 cwd>/.dsh-handoff/`（可用 `handoffDir` 修改）。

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

装完重启 DSH 客户端。验证：输入 `/handoff` 出现命令提示；或跑一次不调模型的 `/handoff draft` 留一份草稿。仓库无正式测试套件，开发时对改动文件跑 `node --check`（本机 `node` 不在 PATH 时可用 DSH 自带运行时），需要端到端检查时用临时冒烟脚本，跑完即删。

## 开发指引

1. 改代码前先读 `docs-dsh-api/README.md`，按要改的接口查对应文档；文档固定为 `dsh-v0.4.0-rc.2`，不凭记忆猜 DSH API，不套用其他版本。
2. 插件源码在 `dsh-fatfish-handoff/` 子目录；改完对每个改动文件跑 `node --check`。仓库没有正式测试套件，冒烟脚本即用即删。
3. 本地 `file:` 安装改源码后需先 `remove` 再 `add` 重装，单独 `add` 不会刷新拷贝；没有明确指令不安装到 profile。
4. 改提示词或校验时至少核对：提示词字符数/行数、首行 `[[DSH-FATFISH-HANDOFF]]`、关键句仍在、`inspectHandoff` 对样例与旧交接单的冒烟结果。
5. `temp/` 只作参考，不直接修改；升级 DSH 时先按新 tag 更新 `docs-dsh-api/` 再改代码。

## 已知限制

- 仅宿主侧，没有面板 / GUI / 侧边栏入口。
- 后台自检依赖 `subagents` 服务；没有该服务时可设 `backgroundProbe: false` 退回对话内自检模式。
- 只记录原生 write/edit 写入；shell、补丁或编辑工具的写入插件观察不到，需要模型在交接单里凭上下文补录。
- 不依赖 git，无法从 git 状态重建任务历史；「git 是否 push」这类外部状态需人工确认。
- 无正式测试套件；只做过 Windows 上的实测，macOS / POSIX 未真机验证。
- 交接单写作与语义审稿依赖模型遵循提示词；作用域待核验或有撤回记录时会跳过审稿。
- 旧 `/guard` 命令事件不再参与状态折叠；旧 `pin`/`unpin` 入口已移除。

## 常见问题

### 需要上下文压缩才能用吗？

不需要。`/handoff`、`/handoff draft`、`/handoff check` 都可以随时手动使用；压缩触发的自动自检与压缩后恢复参考只在发生上下文压缩时生效。上下文压力或步数间隔触发的自动自检也可以单独开启。

### 依赖 git 吗？

不依赖。插件不读 git 状态、不跑外部命令；确定性材料来自插件自己的原生 write/edit 记录，shell 或补丁工具写入由模型在交接单里凭上下文补录。

### 支持哪些 DSH 版本？

要求 DSH `>=0.4.0-rc.0`，当前在 `0.4.0-rc.2` 上实测通过，更低版本未经验证。

### 会注册模型工具或修改系统提示吗？

不会。插件不注册模型工具，也不改写 DSH 的系统提示；它只注册 `/handoff` 命令、一个会话投影 `fatfishHandoff`，并在压缩后或自检后向会话注入恢复参考或判定通知。

## 文档导航

- [包内 README](dsh-fatfish-handoff/README.md)：终端用户安装、用法与 FAQ
- [LICENSE](LICENSE)：MIT，双版权行

## English Overview

dsh-fatfish-handoff is a context-handoff plugin for DeepSeek Harness (DSH). After compaction it runs three behavior self-checks, restores lost task references, and `/handoff` writes an eleven-section handoff document for cold-starting a new session. MIT licensed; a slim fork of anti-derailment-engineering. Requires DSH `>=0.4.0-rc.0`; tested on `0.4.0-rc.2` (Windows).

## 致谢

本项目基于 [Arid-G1FT](https://github.com/Arid-G1FT) 的开源项目 [anti-derailment-engineering](https://github.com/Arid-G1FT/anti-derailment-engineering)（防脱轨工程，旧名 ctx-handoff-sentinel）二次开发。「压缩次数只是时间戳，判定必须是行为测试」的 A/B/C 三问、证据只在硬矛盾时覆盖自评的防过度矫正策略、fork 子代理后台自检、压缩后恢复参考、由模型执笔的交接单，以及外部压缩骤降检测，核心思路全部来自上游。本 fork 只在其上做精简与局部扩展，站在原作者的工作之上；感谢原作者以 MIT 许可开放这些成果。

## 许可证

[MIT](LICENSE)。版权行同时保留上游 `ctx-handoff-sentinel contributors` 与本项目 `FatFishNet`。
