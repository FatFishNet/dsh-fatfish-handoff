# 关键决策与踩过的坑

> 用途：记录本项目**为什么这样做**、事故经过与决策理由。行为规则见 [../AGENTS.md](../AGENTS.md)，当前待办见 [TODO.md](TODO.md)。
>
> 新增决策追加到末尾，不删除历史条目。历史行号不作为定位手段——定位当前代码请按符号名搜索。

---

## 项目定位与上游关系

- 本项目是 `dsh-fatfish-handoff` 的开源 fork，上游为 Arid-G1FT/anti-derailment-engineering（旧名 ctx-handoff-sentinel，MIT）。只保留 `/handoff`、压缩后行为自检与压缩后恢复。
- 上游的核心思路全部保留并致谢：A/B/C 三问、证据只在硬矛盾时覆盖模型自评、fork 子代理后台自检、压缩后恢复参考、由模型执笔的交接单、外部压缩骤降检测。本 fork 只做精简与局部扩展。
- 有意裁掉的上游能力：旧 `/guard` 命令与 `pin`/`unpin`/`verdict`/`reset`/`show` 子命令、客户端 half 与面板、advice 注入、行为核验台账接线。裁掉调用方后，相关实现大多在 2026-12-31 的审查中一并清理（见下文）。
- 后果：本插件只有宿主侧一半，只注册 `/handoff` 命令与会话投影 `fatfishHandoff`，不提供面板、GUI 或侧边栏入口。LICENSE 保留上游版权行。

## 设计取舍

### 判定看行为，不看压缩次数

- 压缩次数只是时间戳，不参与评分；结论来自 A/B/C 三问的答案与本地证据。
- 证据只在硬矛盾时覆盖模型自评：复述的约束与固定禁令冲突、写入多个文件却一个不报、完全没有下一步等。少量漏报与诚实的「不确定」只记备注，不降级。
- 理由：压缩次数与上下文实际丢失程度没有稳定关系，按次数判红会过度矫正；反过来，模型自评也可能漏报，所以保留硬矛盾兜底。

### 不依赖 git

- 不执行 git 命令、不要求安装 git、不读取工作区改动状态；`projectScope`（`lib/project-scope.js`）为确定作用域只读取 `.git` 目录/文件、`HEAD` 的当前分支与 standard linked-worktree 指针等元数据，非 git 目录退回目录身份。
- 代价：shell、补丁或编辑工具的写入插件观察不到，需要模型在交接单第 5/11 节凭上下文补录并注明来源；「git 是否 push」这类外部状态只能人工确认。

### 自动自检有计费保护

- 同一证据版本的自动自检只自动发起一次；压力与步数触发受冷却限制。
- 后台自检超时、取消或解析失败一律不写判定，留待下次；失败会释放该证据版本的预算，允许后续重试（见 H4）。
- 理由：自动自检会调用模型，重复触发就是重复计费；失败不落判定、不消耗证据版本，是为了避免「一次失败后该版本永久没有自检」（审查发现的 H4 问题）。

### 审稿只看当前任务范围

- 审稿输入取写单前当前任务范围内的用户原话（最多 24 条）；新任务边界会清空审稿输入，防止旧授权给新稿背书。
- 确认语不清空；写单前最后一条只是确认语（如「好的，重装一次」）时，回退到上一组任务消息，避免因为只拿到 1 条非任务消息而误判稿件。
- 有撤回记录时跳过审稿，提示手动核对（`scope`/`scopeAndWithdrawal` 仅为历史事件/回执兼容保留，见下文「H11/H15 测试补齐与 `scopePending` 清理」）。

### 草稿与锁定后的写单只给当前主会话

- `/handoff draft` 只接受当前主会话里显式输入的调用，拒绝子代理、访客与跨作用域调用。
- `/handoff` 在任务边界锁定后同样要求主会话、非访客且当前任务仍匹配；未锁定时不受此限。
- `/handoff check` 在作用域待核验或非主会话时会被拒绝并提示。
- 理由：把写入或跨作用域调用限制在当前主会话，避免子代理、访客或历史会话拿旧授权生成/审阅交接单。

### 兼容旧会话与旧标记

- 会话投影名改为 `fatfishHandoff`；状态从会话事件日志折叠，可重放，旧会话自动重建。任务原话与审稿材料只留在内存，不进投影。
- 结束标记使用 `<!-- dsh-fatfish-handoff-end:<8位> -->`；`inspectHandoff` 按调用方传入的 `marker` 前缀定位结束行，唯一性检查同时识别旧标记 `<!-- ctx-guard-end:<8位> -->` 与 `<!-- dsh-fatfish-handoff-end:<8位> -->`（函数级兼容，传入旧前缀时旧文件仍可校验）；当前生产写后核验只传本次 `/handoff` 生成的新 `marker`，不会回验旧交接单。
- 代价：旧会话中以 `/guard` 记录的命令事件不再参与折叠；`pin`/`unpin` 等子命令已移除，历史会话中的固定约束不会随重放保留。这两条在文档中明确写出，不再承诺「沿用旧状态」。

### 无数据库、无网络、不注册模型工具

- 不使用 SQLite、不访问外部服务、不收集数据；只使用 Node 内置模块，零第三方运行时依赖。
- 不注册模型工具，也不改写 DSH 的系统提示；只注册 `/handoff` 命令、会话投影，并在压缩后或自检后注入恢复参考或判定通知。
- 模型调用走 DSH 已配置的提供方。`/handoff draft`、判定计算与恢复参考生成完全本地，不调模型；`/handoff`、`/handoff check` 与自动自检可能计费。

---

## 2026-12-31 全量审查与六批修复

### 审查组织与问题基数

- 采用「4 个子代理并行只读审查 + 主代理复核、去重、判级」：子代理分别负责孤儿代码、孤儿文档、`index.js`/`lib/core.js` 的隐性失效、其余 lib 模块的隐性失效。审查阶段未改动任何源码、文档或配置，审查报告保存在本地临时审查记录（不入库）。
- 合并后的问题基数为 **P0 × 1、P1 × 7、P2 × 22（含 2 条备注级）**。唯一 P0 是 H1：交接单自动修复整条路径因引用不存在的 `exec.toolSet` 而永远返回 `pending`。
- 主代理复核时修正了一处子代理结论：原「注册窗口竞态」不成立（官方文档写明 definitions install synchronously），予以撤回，只保留「注册被拒时静默回退」并降级为 P2 加固（H5）。
- 修复也交子代理、主代理验收：按六批推进，先把「有行为变化」与「无行为变化」的改动分开，再按批做「先红后绿」的临时冒烟（跑完保留在本地临时目录，不进包）。用户拍板的关键决策：pin 选 A1；H3 取统一最小改法；H7 先说明后果再确认删除；H6 同意 fail-safe + 常见假值 token + 告警。
- 问题编号 H1～H15、O1～O12、Doc-1～Doc-3 沿用审查合并报告；没有 O13 条目。

### 第 1 批：H1 自动修复守卫

- **问题**：`lib/handoff-check.js` 从 `tools/post-execute` 的 `exec` 解构 `toolSet`，但当前 DSH 接口的 `ToolExecution` 没有该字段，`tools.execute` 也不接受它。可选链短路后守卫恒真，任何修复计划都无条件返回 `pending`，没有日志。
- **决定**：改用真实可用的 API 判断 edit 工具可见性（`editTool` 守卫），`tools.execute` 去掉无效的 `toolSet` 字段；判断不通过时仍返回 `pending`，保持 fail-closed。首次实现曾因新变量与同函数后文的 `const edit = row?.result` 重名导致语法错误，改名 `editTool` 后通过。
- **后果**：交接单的自动修复（补回固定禁令、清理尾注溢出、语义修复写回）从「永远 pending」恢复为可达；失败原因与 edit 可见性有关时仍保守挂起。`repaired` 状态与 `fs/edit-intent` 守卫等此前连带成为死代码的路径重新接上。

### 第 2 批：H2 / H3 / H4

- **H2 · `durableInbox` 读错 inbox 投影形状**：原来读 `inbox['next-turn']` / `inbox['next-step']`，实际形状是 `inbox.queues['next-turn']` / `inbox.queues['next-step']`，导致 `durableInbox()` 恒 false。决定改读 `queues` 下的队列。后果：后台判定回执的 `source.guardInbox`、写单请求的 `source.guardDraftSeq` 重新写入，写单槽位跟踪与对应折叠分支恢复；此前这两个增强在默认配置下 100% 静默旁路。
- **H3 · 审稿输入 24/25 条上限错位**：推送守卫用 `<=` 可积到 25 行，捕获端却按 `> MAX_REVIEW_MESSAGES` 直接返回空数组，第 25 条消息后语义审稿整体丢失并错误归因为 `privacy`。决定采用**统一最小改法**：把 `lib/handoff-review.js` 的 `<=` 改成 `<`，最多保留 24 条；不做「超限时滚动保留最近 24 条」。用户明确选择该方案。后果：长任务不再因为第 25 条消息而失去审稿输入；若以后需要「保留最新 24 条」是新的语义变更，另行决定。
- **H4 · 后台自检失败后同证据版本永不重试**：`autoAttempts` 在激活前就记账，失败/异常路径不回滚，导致一次失败（fork 容量满、超时、子代理未完成、报告不可解析等）后同一证据版本永远跳过。决定在失败/异常分支释放预算（`releaseBudget`），允许下一次触发重试；成功路径保持「同 revision 只发起一次」，防重复计费。已知残留：失败释放后，`compaction` 与 `compression-drop` 的强制触发（`force=true`）不受 `cooldownMs` 限制，可立即重试，可能重复计费；压力/步数触发仍受冷却限制。

### 第 3 批：pin 方案 A1 清理

- **背景**：`/handoff` 入口解析器只可能返回 `handoff | check | unknown`，`pin`/`unpin`/`verdict`/`reset`/`show` 分支整体不可达；`pinReceipts` 只有读和删、没有写，`trustedPins` 恒空。README 已声明这些子命令移除，但实现仍保留死分支。
- **决定（用户选 A1）**：删除 pin/verdict/reset/show 死分支、`pinReceipts` 收据链、`approvedPins`/`restorablePins`、`MAX_PINS`/`MAX_PIN_LENGTH`、不可达的 `/handoff unpin` 提示文本等；**不动** `pins`/`userVerdict`/`dockEpoch` 状态字段与 `STATE_VERSION`，彻底移除当时留给 A2 单独决策（注：已于 2026-12-31 完成 A2，见下文「A2 与 O10 收口」）。README 中「历史固定约束沿用现有状态」同步改为「历史会话中的固定约束不会随重放保留」。
- **后果**：投影中约六十行永久不执行的命令逻辑与其下游恒空分支被清除；旧会话日志中的 pin 事件经重放仍解析为 `unknown`，历史固定约束不会保留，与文档一致。H12（pin 标签被标成「登记记录」）在 `pins` 恒空时本不可达，随 pin 清理不再有可达路径，不单独修。

### 第 4 批：P2 加固（9 项）

| 编号 | 问题与风险 | 决定与后果 |
| --- | --- | --- |
| H5 | `sessionProjections.register` 的拒绝无人观察；注册被拒后读取状态会反复回退初始状态、功能静默降级 | 观察注册结果并记录错误日志；不改变注册语义。竞态说法已撤回，只保留拒绝可见性 |
| H6 | 非布尔假值配置（如 `manualChecksOnly: 0` / `'off'`）会被当成 fallback，静默反转语义 | 保持 fail-safe 方向，识别常见假值字符串 token，并对非法显式值告警；数字 `0`、`null` 等仍走 fallback + warn |
| H7 | `isOwner()` 读插件 `ctx` 上的 `invocation?.peer?.principal`，该字段在插件 ctx 上恒 `undefined`，门禁恒真 | 用户要求先解释后果后确认：删除伪门禁并注明宿主不提供 principal；`guestTurns`/`isMainSession` 等真实门禁保留。用户可见回执文案中的「所有者/机主」改为「主会话/显式命令」。将来宿主若提供真实 principal，需重新实现真实主会话校验 |
| H8 | `parseCompleteReport` 无标记时接受整段裸 JSON，可能误收模型自拟的其他 JSON | 要求 `DSH_GUARD_JSON:` 标记或整段 `json` 围栏，裸 JSON 不再接受。这是预期收紧；带标记路径已在真实 `/handoff check` 走通，裸 JSON 拒绝只有单元级验证 |
| H9 | `readState` 的兜底状态丢 `inheritedEventCount`，fork 种子事件可能被当成本会话事件折叠 | 兜底时传入 `session.inheritedEventCount ?? 0` |
| H10 | `literalFileRule` 不识别 Windows 反斜杠路径，禁令静默不登记 | 在匹配值上把 `\` 归一化为 `/`；仅用于匹配，不改变路径语义 |
| H11 | `ask()` 的 `split(':').length !== 4` 启发式会拒收值里含英文冒号的合法审稿结论 | 删除该启发式，保留后面的 keys 排序校验。残留：顺带失去重复键拒绝（`JSON.parse` 取最后值），现有 ID/枚举格式下难触发 |
| H13 | `lookupSession` 文本搜索漏掉 progress 行 | 文本搜索改用 `searchItems`（包含 `card.progress`）；按 id 直读仍走原 `cardItems`。这是保护性偏离，主代理复核认可；仓内目前无文本搜索调用方，按导出 API 单测验证 |
| H15 | `candidate` 分支引用 `batch.unresolved`（当时只是碰巧为 false） | 该分支显式写 `unresolved = false`，行为不变，避免日后重构变成 TypeError |

### 第 5 批：孤儿清理与注释

- **删除（按 O 编号）**：O3 `session-recovery.js` 的面板函数群（`availableRules`/`recoveryStatus`/`renderPanel`/`firstReportAndRecovery`/`repeatedConflict`）；O4 `makeBehaviorLedger`（H14 的「去重只认 clause 1」本不可达，随删除一并消失，不单独修）；O5 `matchesPin`/`previewText`/`buildAdviceMessage`/`ADVICE_MARKER`；O6 未使用的导入（`MAX_PINS`/`MAX_PIN_LENGTH`/`success`）；O7 `project-scope.js` 的 `withBranch` 选项与分支；O8 `installHandoffCheck` 的 `observeRead` 参数；O9 `session-card.js` 不可达的 `/handoff unpin` 提示文本。O1/O2 已在第 3 批处理。
- **注释**：O11 修正 5 处误导注释（不存在的 `dsh-context` 协作关系、断句残片、悬空 JSDoc、不存在的 status command、无测试却称可单元测试）。
- **不改（当时决定）**：O10 导出收窄**暂缓**——当时认为本地冒烟脚本依赖这些导出（注：2026-12-31 复核后已完成收窄，见下文「A2 与 O10 收口」）；O12 历史 wire 名（`guard*` source 字段、`DSH_GUARD_JSON`、`PROBE_MARKER`）**不改名**，只在注释说明为历史兼容命名，因为改名会破坏已持久化日志与重放语义。
- **后果**：本批为纯删除/收窄，不改变运行行为。`session-recovery.js` 254 → 129 行、`behavior-check.js` 114 → 52 行；被删符号全仓 grep 归零（有意保留的兼容说明除外）。

### 第 6 批：文档与文案对齐

- H7 删除伪门禁后，同步修改 `index.js` 三处用户可见回执文案：把「所有者/机主」改为「主会话/显式命令」。
- Doc-1：包内 README 补明 `/handoff draft` 的草稿文件名是 `<会话ID>-<时间戳>.md`，与正式交接单 `HANDOFF-*.md` 不同。
- Doc-2：根 README 改正「模型写单路径不受影响」的不准确表述，补明模型写单在任务边界锁定后同样要求主会话、非访客；包内 README 命令表补 `/handoff check` 的主会话限制。
- Doc-3：配置说明补明 `handoffDir` 支持绝对路径。
- README 中的 pin 表述随第 3 批结论同步，保证文档描述的是最终行为。

### 保留、暂缓与已知取舍

- ~~O10 导出收窄 / pin A2~~：原暂缓/待决策项，已于 2026-12-31 经用户确认完成（见下文「A2 与 O10 收口（2026-12-31）」）。
- **历史 wire 名**：`guard*`/`DSH_GUARD_JSON`/`PROBE_MARKER` 只加注释未改名；`ctx-guard-end:` 兼容保留。
- **`lib/natural-facts.js` 的「机主」正则**：有意保留——它用于解析用户口语，不是用户可见文案。
- **`session-card.js` 搜索的「当前取消序号」后缀**：保留；pins 恒空时不会显示。
- **`HANDOFF_SCOPE_NOTICE`**：仍被 `scope`/`scopeAndWithdrawal` 引用但路径基本不可达，暂留（`DRAFT_PIN_NOTICE` 已随 A2 删除）；后于 2026-12-31 简化 `checkWrite` 的 `job.scopePending` 一半并保留 core 字段兼容，见下文「H11/H15 测试补齐与 `scopePending` 清理」。
- **正式测试套件**：审查修复收尾时用户说明后续再建，当时只保留本地临时冒烟（随后于 2026-12-31 建立 `test/`，见下文「测试体系建立」）。
- **git 提交与 npm 发版**：由维护者负责。`v1.0.0` 已于 2026-12-31 在 GitHub Release 与 npm 发布；本轮审查修复与文档体系改动发生在该版本之后，尚未提交/发版（后由维护者确认版本号改为 `1.0.1`，见下文「版本 1.0.1 发版准备」）。
- **已知残留**：H11 失去重复键拒绝；H4 失败释放后，压缩/外部压缩骤降的强制触发不受冷却限制，可立即重试并可能重复计费；H6 只识别字符串假值 token；H8 是预期收紧；H7 的伪门禁删除后，真实主会话校验依赖 `isMainSession`/`guestTurns`，不是 principal。

---

## 验证结论与未验证范围

### 已验证

- **静态**：六批修复完成后，10 个 JS 文件（`index.js` + 9 个 lib 模块）`node --check` 0 失败。
- **临时冒烟**：8 套冒烟脚本全部 exit 0；其中多个批次做了「先红后绿」对照，pin 清理与孤儿清理以行为等价/回归通过验收。冒烟脚本保留在本地临时目录，不进包。
- **变更范围**：相对改动前备份仅 10 个文件变更（`index.js`、7 个 lib 模块、两份 README），无新增/缺失；包内文件仍 15 个。
- **真实会话**：当前会话 `/handoff draft`、`/handoff check` 与裸 `/handoff` 三条命令均成功；当前会话写后核验为 `pending`、`detail=workspace`（交接单第 8 行含本机工作目录，属预期拦截）；新会话写后核验为 `verified`、`detail=reviewed`。
- **安装**：本轮获授权重装 profile 后，安装副本与源码逐文件哈希一致（0 不一致），重启后加载新代码；此后代码未改动。

### 未验证

- H1 自动修复 `repaired` 路径未在真实会话触发（仅假 ctx 冒烟）；edit 审批、策略、fs 版本参与的深层自动修复也未在真实会话跑到。
- 压缩触发相关路径未在真实环境触发：压缩后自动自检、压缩后恢复参考、外部压缩骤降检测。
- H4 失败重试、H5 注册拒绝告警、H6 非法布尔配置告警、H9 兜底继承计数仅在假 ctx 冒烟中验证。
- H10 反斜杠路径、H11 冒号值、H13 progress 文本搜索为单元级验证；H13 在仓内没有调用方。H8 裸 JSON 拒绝只有单元级验证。
- 旧会话在新投影键 `fatfishHandoff` 下的重折叠未逐个核验。
- 审查修复收尾时仓库没有正式测试套件（当日稍后建立 `test/`，见下文「测试体系建立」）；只做过 Windows 实测，macOS / POSIX 未真机验证。
- `v1.0.0` 已发布（GitHub Release 与 npm，2026-12-31）；当时本轮（六批修复与文档体系）改动尚未做 git 提交与 npm 发版（后随 1.0.1 发布，见下文）。

---

## 文档系统建立（2026-12-31）

- 参考相邻项目的《项目文档与Agent指令整理规范》（只借结构，不照搬无关内容），把文档体系正式化：AGENTS.md 作为唯一入口（红线与导航），细节按触发条件放进 `docs/` 分层；CONTRIBUTING.md 与 CHANGELOG.md 面向贡献者和版本记录。
- 本轮新增/整理：AGENTS.md 入口、CONTRIBUTING.md、CHANGELOG.md，以及 `docs/` 系列文档（项目地图、维护手册、测试、决策、待办、踩坑清单、审查判据、文档整理规范）。分工原则：行为规则写 AGENTS.md，过程与「为什么」写 docs，当前待办写 [TODO.md](TODO.md)。
- 为什么单独立一份 DECISIONS：审查与修复里有很多「删了但看起来像功能」「文档说 A、实现是 B」的历史决策；只写规则会再次踩坑，所以把判断依据、被否决的方案和已知残留集中留存。

## 测试体系建立（2026-12-31）

- 参考相邻项目 `dsh-fatfishdream-memory` 的踩坑清单/详录、`_dbpreview/` 的 runner 与 `verify-*` 守卫、故障注入（`faultinject-*`）与变异测试（`meta-mutation-test`），提炼出适用于本仓库的判据：测试全绿≠有守卫、断言必须能失败、源码断言先剥注释、变异 SKIP 算失败、锚点必须唯一、测试不碰真实用户状态、子进程用 `process.execPath` 且受限沙箱捕获输出走降级 helper、不测模型行为、不依赖当前时间。
- 用户确认三项选择：① 自写轻量 harness + `node test/run-all.mjs`（`SCRIPTS` 为唯一脚本清单）；② 首批就建变异测试；③ 仅本地命令，不配置 CI。
- 结构：`test/lib/`（harness、target、fake-ctx、spawn-capture、source）、`test/unit/`（纯逻辑）、`test/integration/`（假 ctx 驱动 `apply()` 与流水线）、`test/guards/`（语法、文档、地图锚点、包文件、行尾）、`test/meta-mutation-test.mjs`（变异测试）。`test/` 在仓库根、位于 npm 包之外，不进 `package.json files`。
- 变异测试只在 `os.tmpdir()` 的源码副本上注入，**不修改仓库源码**；`KILLED` 必须来自 `FAIL>0` 的断言汇总，`SURVIVED`/`SKIP`/`ERROR` 都算失败；`--dry-run` 校验锚点唯一且不写文件。`run-all` 只含 dry-run，全量变异在改关键防线、合并或发布前跑。
- 8 套本地临时冒烟脚本（`temp/`，不入库）保留为历史参考与红跑对照；其有效断言迁入 `test/`。真实宿主/模型行为（安装、命令往返、压缩触发等）仍需按 `docs/TESTING.md` §9 人工核对，自动测试不宣称覆盖这些。
- 验收：`node test/run-all.mjs` 全绿、`node test/meta-mutation-test.mjs` 全量 KILLED；测试体系、守卫与变异测试的维护规则写入 `docs/TESTING.md`、`docs/踩坑清单.md` 与 `docs/项目文档与Agent指令整理规范.md`。

## 待决策与后续

- 当前待办统一维护在 [TODO.md](TODO.md)，不在本文件重复。
- 主要待决策/后续项：旧会话在新投影键下的重折叠与 `STATE_VERSION` 20 checkpoint 重建核验、H1 `repaired` 真实触发与压缩触发路径的真实环境验证、git 提交与 npm 发版。

## 待确认项收口（2026-12-31）

- **`autoProbe` 语义（确认现状为预期，不改代码）**：`autoProbe: false` 时 `finishRecovery`（`index.js` L493）提前返回、`captured.ready` 不置真，压缩后自动自检与压缩后恢复参考一起停用；压力/步数/外部压缩骤降/手动 `/handoff check` 不受 `autoProbe` 影响，`manualChecksOnly` 才是关闭全部自动触发的总闸。理由：上游参考源码（`finishRecovery` 与 `captured.ready` 初始化）同构，改语义会触及关键防线并需新测试/变异；恢复参考仍属「压缩后后续流程」。已同步两份 README、维护手册 §4.2/§4.4 与项目地图 §2.5/§4。
- **git 元数据表述（只改文档）**：插件不执行 git 命令、不要求安装 git、不读取工作区改动状态；为确定作用域会读取 `.git` 目录/文件、`HEAD` 当前分支与 linked-worktree 指针（非 git 目录退回目录身份）。已同步根 README、包内 README、AGENTS 硬约束 4、维护手册 §4.7 与项目地图 §3.9 的角色说明。
- **`probeProvider` 校验（保持非空字符串，不加白名单）**：`probeProvider` 是 `subagents` 服务 provider 注册表里的名字（`startActivation` 的 `provider: string`），注册表可被其他插件扩展；写死 `fork`/`spawn` 枚举会拒绝合法的第三方 provider。未知 provider 由 `startActivation` 在发起时拒绝，后台自检按失败处理（记 warn、释放预算）。已写入维护手册 §4.3。
- **旧结束标记 `ctx-guard-end:`（保留函数级兼容，文案改准确）**：`inspectHandoff` 按调用方传入的 `marker` 前缀定位结束行，唯一性检查同时识别两种前缀；生产路径 `/handoff` 写后核验只传本次生成的新 `marker`，不会回验旧文件。函数行为与现有测试保留，两份 README、维护手册 §4.5/§4.8、踩坑清单与项目地图 §6 已改为准确表述。

## profile 重装边界放宽（2026-12-31）

- **维护者授权**：维护者批准将硬约束 5 从「没有明确指令不安装/卸载 profile 插件」收窄为：本仓库自身的 `file:` 开发联调安装允许 Agent 自行 `remove` + `add` 重装到开发 profile，无需逐次询问；其他插件、或本仓库的 npm/git 来源安装/卸载仍需明确指令（重启客户端仍由用户手动执行或单独授权）。
- **同步文件**：`AGENTS.md` 硬约束 5、根 `README.md` 开发流程第 3 条、`docs/维护手册.md` 第 3 节第 7 步已同步该口径。

## 敏感词凭据过滤收窄（2026-12-31）

- **起因**：真实 `/handoff` 交接单因正文出现「Web token」字样与 `包名@file:...` 被 `reviewDraft` 的 `privacy` 分支拦截未送审；用户指出「token 这个词并不敏感」。核查确认 `containsCredential` 共用的 `privateCapture` 继承自上游、裸匹配无词边界的 `token`（连 `tokenMeter`/`tokens` 也命中），误伤任务边界识别、任务卡/恢复参考过滤与送审隐私门（用户经选项确认「按赋值/真实密钥格式收窄」）。
- **决定与实现**：仅修改 `lib/session-card.js` 的正则常量（`containsCredential` 行号 L39 → L43），`core.js` 投影折叠不调用该函数，**不改 `STATE_VERSION`（仍为 20）、不影响投影重放**。新判据只匹配：真实密钥前缀/PEM 块（`sk-`/`ghp_`/`gh[porsu]_`/`AKIA` 12 位以上、`-----BEGIN ... PRIVATE KEY-----`）、英文/环境变量赋值（关键词后 `[:=]` 与 ≥3 字符非类型词值）、中文凭据词加「是/为/`[:=]`/空格」值（排除长度/管理等后缀）、PIN 码与标准邮箱形状；不再匹配裸 `token`/`tokens`/`tokenMeter`/`token: string`。已知保留取舍：代码中的赋值表达式（如 `token = this.token`）仍可能按赋值形态被保守拦截（fail-closed 方向）。
- **测试与变异**：`unit/session-card.test.mjs` 更新正例（去掉裸 `请带上 token`）并新增 14 个反例（裸 token 技术词/类型注解/密码长度/邮箱误伤）与 2 条任务边界/任务卡保留断言（75 PASS）；`meta-mutation-test.mjs` 新增第 14 个变异 `credential-bare-token-overreach`，全量变异 14/14 KILLED。`docs/项目地图.md` 相关行号与锚点已同步。改前备份在本地 `temp/snapshots/pre-cred-regex-20261231/`。
- **真实会话验证（2026-12-31 按新硬约束 5 自行 `remove` + `add` 重装并重启后）**：用户发送真实目标句 `目标：验证 token 预算不再被任务卡误过滤`（日志 seq 1415），随后执行 `/handoff draft` 返回 `success`；生成草稿第 1 节完整包含条目 `[u1415-1] 验证 token 预算不再被任务卡误过滤`（无凭据过滤丢弃、无 `DRAFT_PIN_NOTICE` 残留）。证明真实宿主下含 `token` 的目标句可正常进入任务边界与任务卡并写入草稿。

## A2 与 O10 收口（2026-12-31）

- **pin A2（彻底移除，用户确认）**：删除投影状态中的恒空字段 `pins`/`userVerdict`/`dockEpoch` 及其下游死分支（`assessReport` 固定禁令比对与 `pins`/`pinsMatched` 计数、`effectiveVerdict` 的 user 分支、`buildView` 的 `dockEpoch`/`pins`、`buildStatusText`/`buildHandoffInstruction`/`buildHandoffMarkdown` 的 pin 分支、`index.js` 的 `userVerdict` 过滤与 `scopePending` 死路径）。随之删除只服务于这些死分支的 `DRAFT_PIN_NOTICE`、`guardDraftScopePending` 写入与不可达的 `pinsOmitted` 提示；清理了 `requestHandoff` 中因 `active` 恒空而不再清空的 `report.verify`（原 `verify: pending.scopePending ? [] : state.report.verify` 简化为保留原 `verify`）。
- **`STATE_VERSION` 19 → 20**：按 `docs-dsh-api/subsystems/session-projection.md`（`stateVersion` 变更需 bump 使持久化缓存失效），字段移除后 bump 到 20；旧会话的事件日志不变，重放时不再恢复历史固定约束（与 A1 起「pin 子命令不再折叠」一致），无需手工迁移。
- **O10 导出收窄（用户确认方案）**：以下 8 个仅本文件使用的函数去掉 `export` 改为模块内部函数——`core.js` 的 `normalizePath`、`displayPath`、`writeFromToolCall`、`extractBalancedJson`、`effectiveVerdict`、`adviceFor`、`verdictLabel`，以及 `session-card.js` 的 `fileClause`。`inspectHandoff`、`workspaceLine` 保留 `export`（正式单测/集成测试与本地冒烟直接消费）。单测对 `effectiveVerdict`/`verdictLabel`/`adviceFor` 的验证改经公开出口 `buildView`/`buildStatusText`/`buildVerdictNotice` 断言；未为此扩大改动其他函数。
- **历史边界说明**：`temp/smoke-batch5-orphans.mjs` 中「当前 vs after-batch4 快照」的 `buildHandoffInstruction`/`buildView`/`buildStatusText` 对照样本手工塞了 `pins`，A2 后当前实现忽略该字段且 `view.v` 为 20，因此这几项快照对照预期不一致，属预期差异而非回归；`temp/` 历史脚本与快照按红线不改动，正式回归以 `test/` 为准。
- **备份与验证**：改前快照在本地 `temp/snapshots/pre-a2-20261231/`；改动后对改动 JS 跑 `node --check`、`node test/run-all.mjs`（20/20 PASS，含重算后的地图行号与上下文锚点守卫）与全量变异 `node test/meta-mutation-test.mjs`（13/13 KILLED）。
- **真实会话验证（2026-12-31，重装 `desktop` profile 并重启客户端后）**：`/handoff check` 返回 `kind: "success"`，真实 fork 子代理完成自检并送达回执（`subagent/catalog` → `agent/inbox/spliced` → `command/done` seq 918–921），回执含 `- 判定：YELLOW（来源：report）`、无「固定约束」行；模型自报 `green` 被本地写入证据（漏报 8/9 文件）按硬矛盾规则覆盖为 `YELLOW`。将 `session.v4.jsonl` 前 921 条真实事件用新代码 `applyGuardEvent` 离线重放，得到 `state.v = 20`、不含 `pins`/`userVerdict`/`dockEpoch`，且 `buildStatusText(state)` 与真实 `command/done` 回执文本**逐字节一致**。随后真实 `/handoff draft` 亦返回 `kind: "success"`，生成 `<sessionId>-<ISO时间戳>.md` 草稿恰为 7 节并附「新对话开场白」，草稿与回执均不含 `**[固定]**`、`人工备注` 或 `DRAFT_PIN_NOTICE` 文案（`DRAFT_PIN_NOTICE` 已随 A2 删除）。

## H11/H15 测试补齐与 `scopePending` 清理（2026-12-31）

- **核查结论**：两项 TODO 所指路径都真实存在。H11 的 `split(':')` 启发式已删除，但 `unit/handoff-review.test.mjs` 确无「回复值含英文冒号」用例；H15 的 `checkWrite` `candidate` 分支真实可达（单条用户直接禁令可无歧义还原且审稿返回 `restore`），原测试只覆盖尾行旁白修复；`handoff-check.js` 的 `job.scopePending` 无写入方，故 `detail=scope`/`scopeAndWithdrawal` 在新代码中不可达，但 `job.withdrawalPending` 仍是活路径，且历史事件可能带 `guardDraftScopePending`。
- **用户确认的处理**：H11 只加断言；H15 补假 ctx 集成场景；`HANDOFF_SCOPE_NOTICE` 只简化 `checkWrite` 的 `job.scopePending` 一半，保留 core 字段做历史兼容，不升 `STATE_VERSION`。
- **H11**：`test/unit/handoff-review.test.mjs` 新增断言「回复值含英文冒号的非法枚举返回 `format`」。审稿协议合法值只能是枚举字符串或 `u1`/`d1`/`v1` 编号，不会出现冒号；该断言固定的是解析与 schema 拒绝行为，不宣称恢复了已删除的启发式。
- **H15**：`test/integration/handoff-pipeline.test.mjs` 新增 candidate+restore 场景（改写第 9 节禁令 → 审稿返回 `restore` → 一次原生 `edit` 还原 → 复审 `consistent` → `repaired/verbatim`）；测试假 LLM 增加 `answers` 数组支持，以区分首审与复审。`unresolved = false` 本身仍是行为不变改动，此场景固定的是 candidate 分支端到端结果。
- **清理**：`lib/handoff-check.js` 的 `if (job.scopePending || job.withdrawalPending)` 简化为 `if (job.withdrawalPending)`（`job.detail = 'withdrawal'`）；`core.js` 的 `state.handoff.scopePending` 读取、`HANDOFF_SCOPE_NOTICE`、`handoffDetails.scope`/`scopeAndWithdrawal` 与 `buildStatusText` 分支保留给历史事件/回执重放兼容。`state.handoff` schema 未变，`STATE_VERSION` 保持 20。
- **同步与验证**：`test/guards/verify-map-anchors.mjs` 上下文锚点、`docs/TESTING.md`、`docs/维护手册.md`、`docs/踩坑清单.md`、`docs/项目地图.md`、`docs/TODO.md`、`CHANGELOG.md` 已同步；改前备份在本地 `temp/backup-pre-cleanup-20261231/`。`node test/run-all.mjs` 20/20 PASS（`unit/handoff-review` 51、`integration/handoff-pipeline` 94）；`node test/meta-mutation-test.mjs` 14/14 KILLED。

## 版本 1.0.1 发版准备（2027-01-01）

- **维护者指令**：把版本号改为 `1.0.1` 并准备走发版流程。
- **已做**：`dsh-fatfish-handoff/package.json` 的 `version` 由 `1.0.0` 改为 `1.0.1`；两份 README 版本横幅与「1.0.1 更新内容」摘要、`CHANGELOG.md`（`## 1.0.1（待发布）` 与「1.0.1 更新摘要」，保留 1.0.0 已发布记录）、`docs/TODO.md`、`docs/TESTING.md`、`docs/维护手册.md`、`docs/项目地图.md`、`docs/审查判据.md`、`docs/踩坑清单.md`、`docs/项目文档与Agent指令整理规范.md` 的版本/发布状态表述同步；README 中「作用域待核验时跳过审稿」的旧表述一并改为仅撤回记录时跳过。
- **npm 发布与核验（2027-01-01）**：维护者发布 `dsh-fatfish-handoff@1.0.1` 后，registry 核对 `latest=1.0.1`、`files=15`、tarball shasum `f4ca2134db0a73505489c79afed793cac3187089`；用 WorkBuddy 自带 npm `pack` 下载的包解包后，15 个文件与本地源码 SHA-256 全部一致、无缺失或多余文件，包内 README 含「1.0.1 更新内容」。
- **git 与 GitHub Release 补齐（2027-01-01）**：维护者提交 commit `8701519a6382402b484a9ba10ca6afe901a9cbab`（v1.0.1 更新摘要）并推送到 `origin/master`，打 `v1.0.1` tag；GitHub Release `v1.0.1` 页面可访问，正文含 1.0.1 更新摘要与 `STATE_VERSION` 19→20 说明。`STATE_VERSION` 仍为 20；CHANGELOG、TODO 与各文档发布状态已同步为已发布。
- **备份与验证**：改前备份在本地 `temp/backup-pre-release-101-20270101/`；`node test/run-all.mjs` 20/20 PASS、`node test/meta-mutation-test.mjs` 14/14 KILLED。
