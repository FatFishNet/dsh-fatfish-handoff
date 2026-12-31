# 更新日志

> **约定**
>
> - 按版本记录。**已发布的段落不再改写**——历史记录保留当时的现场，不追平后续变化。
> - 行号不是准绳。历史条目里的行号是当时的快照；定位当前代码请**按符号名搜索**。
> - 版本号与发布日期由维护者决定。`package.json` 的版本号对应最近一次发布；工作树中尚未发布的改动记在「未发布」。
> - 已发布版本：`1.0.0`（2026-12-31，GitHub Release `v1.0.0` 与 npm `dsh-fatfish-handoff@1.0.0`，tag 指向 commit `43a7f6d7`）；`1.0.1`（2027-01-01，GitHub Release [`v1.0.1`](https://github.com/FatFishNet/dsh-fatfish-handoff/releases/tag/v1.0.1) 与 npm `dsh-fatfish-handoff@1.0.1`，tag 指向 commit `8701519a6382402b484a9ba10ca6afe901a9cbab`）。

## 1.0.1（2027-01-01 发布）

> 本段对应 `package.json` 版本 `1.0.1`：GitHub Release [`v1.0.1`](https://github.com/FatFishNet/dsh-fatfish-handoff/releases/tag/v1.0.1)（tag 指向 commit `8701519a6382402b484a9ba10ca6afe901a9cbab`）与 npm `dsh-fatfish-handoff@1.0.1`（[npm 页面](https://www.npmjs.com/package/dsh-fatfish-handoff/v/1.0.1)），2027-01-01 发布。本版本包含投影状态 schema 变更（A2）：`STATE_VERSION` 从 19 升至 20，移除恒空字段 `pins`/`userVerdict`/`dockEpoch`；无手工数据迁移要求，宿主会因 `stateVersion` 变化使旧投影 checkpoint 失效并从会话事件日志重新折叠（历史固定约束不随重放恢复，与 pin 子命令移除一致）。

> 相对 1.0.0 的行为变化：旧 `/guard` 命令事件不再参与状态折叠；`pin`/`unpin` 等子命令已移除，历史会话中的固定约束不随重放保留；`parseCompleteReport` 不再接受裸 JSON；用户可见回执中的「所有者/机主」改为「主会话/显式命令」。

### 1.0.1 更新摘要（相对 1.0.0）

- **缺陷修复**：交接单写后自动修复不再恒停在 `pending`（H1）；后台自检失败后同一证据版本可重试（H4）；长任务审稿输入不再因第 25 条消息整体丢失（H3）；修复 Windows 反斜杠路径规则（H10）、审稿 JSON 冒号值（H11）、progress 文本搜索（H13）、布尔配置假值 token（H6）等边界问题。
- **安全与收紧**：凭据过滤只按真实密钥前缀/赋值形态判定，不再误伤含 `token` 等词的正常文本；`parseCompleteReport` 不再接受裸 JSON（H8）；删除 `isOwner()` 伪门禁，回执文案改为「主会话/显式命令」（H7）。
- **兼容性变更**：移除 `pin`/`unpin`/`verdict`/`reset`/`show` 子命令与投影字段 `pins`/`userVerdict`/`dockEpoch`；`STATE_VERSION` 由 19 升至 20，旧投影 checkpoint 自动重建，旧 `/guard` 命令事件不再参与状态折叠。
- **工程**：正式测试体系（`test/run-all.mjs` + 变异测试）与文档体系落地；O10 导出收窄与 `scopePending` 等死分支清理。

### 版本号 1.0.1（2027-01-01，发版准备）

- 维护者要求将 `package.json` 的 `version` 由 `1.0.0` 改为 `1.0.1` 并准备发版；同步两份 README 的版本横幅与 1.0.1 更新内容摘要、各处发布状态表述。未改源码，`STATE_VERSION` 仍为 20。

### 2026-12-31 审查修复

2026-12-31 完成一轮全量代码审查：4 个子代理并行只读审查（孤儿代码 / 孤儿文档 / 核心隐性失效 / 其余 lib 隐性失效），主代理复核、去重、判级；合并后 **P0 × 1、P1 × 7、P2 × 22（含 2 条备注级）**。修复按六批推进，先修运行中静默失效的行为 bug，再做加固、pin 清理、孤儿清理与文档/文案对齐。审查报告、修复计划与临时冒烟脚本保存在本地临时审查记录（不入库）。

#### 关键用户可见变化

- 交接单的自动修复不再永远停在 `pending`（H1）。
- 后台自检一次失败后，同一证据版本可以再次触发（H4）。
- 长任务的审稿输入不再因为第 25 条消息而整体丢失（H3）。
- `parseCompleteReport` 不再接受裸 JSON，必须有 `DSH_GUARD_JSON:` 标记或整段 `json` 围栏（H8，预期收紧）。
- 删除了 `isOwner()` 伪门禁；回执文案中的「所有者/机主」改为「主会话/显式命令」（H7）。
- `pin`/`unpin`/`verdict`/`reset`/`show` 子命令及对应死代码移除；历史会话中的固定约束不随重放保留（pin 方案 A1）。
- Windows 反斜杠路径的文件规则现在能被识别（H10）；审稿结论字符串值中的英文冒号不再被误拒（H11）；会话卡文本搜索可命中 progress 行（H13）；配置里的常见假值 token（如 `'0'`/`'off'`/`'no'`）会被正确识别（H6）。

#### 自动修复、自检与状态（H1、H2、H4、H5、H9、H15）

- **H1（P0）**：修复 `exec.toolSet` 不存在导致自动修复路径恒返回 `pending` 的问题。改用真实可用的 API 做 `editTool` 可见性守卫，`tools.execute` 不再传无效的 `toolSet`；判断不通过时仍 fail-closed 返回 `pending`。
- **H2**：`durableInbox` 改读 inbox 投影的 `queues` 形状；后台判定回执的 `guardInbox` 与写单请求的 `guardDraftSeq` 恢复写入，写单槽位跟踪恢复。
- **H4**：后台自检失败/异常时释放 `autoAttempts` 预算，允许后续触发重试；成功路径仍按同一证据版本只发起一次。已知残留：失败释放后，`compaction` 与 `compression-drop` 的强制触发（`force=true`）不受 `cooldownMs` 限制，可立即重试，可能重复计费；压力/步数触发仍受冷却限制。
- **H5**：观察 `sessionProjections.register` 的拒绝并记录错误日志；注册语义不变。
- **H9**：`readState` 兜底时传入 `inheritedEventCount`，避免 fork 种子事件被当成本会话事件折叠。
- **H15**：`candidate` 分支显式写 `unresolved = false`，替代对 `batch.unresolved` 的脆弱依赖，行为不变。

#### 审稿与交接单校验（H3、H8、H11）

- **H3**：`lib/handoff-review.js` 的审稿输入推送守卫由 `<=` 改为 `<`（统一最小改法），超过 24 条后不再出现「捕获端返回空数组、审稿整体丢失」；不做滚动窗口。
- **H8**：`parseCompleteReport` 要求 `DSH_GUARD_JSON:` 标记或整段 `json` 围栏；裸 JSON 不再接受。带标记路径已在真实 `/handoff check` 走通，裸 JSON 拒绝只有单元级验证。
- **H11**：删除 `ask()` 的 `split(':').length !== 4` 冒号启发式，保留 keys 排序校验。残留：顺带失去重复键拒绝（`JSON.parse` 取最后值），现有 ID/枚举格式下难触发。

#### 配置、门禁与路径（H6、H7、H10）

- **H6**：布尔配置保持 fail-safe，识别字符串假值 token（`'0'`/`'off'`/`'no'` 等）并对非法显式值告警；数字 `0`、`null` 等仍走 fallback + warn。
- **H7**：删除 `isOwner()` 伪门禁（插件 ctx 的 `ctx.invocation` 恒 `undefined`，删除后行为不变）；`guestTurns`/`isMainSession` 等真实门禁保留；3 条用户可见回执文案同步改为「主会话/显式命令」。将来宿主若提供真实 principal，需重新实现真实主会话校验。
- **H10**：`literalFileRule` 在匹配值上把 `\` 归一化为 `/`，Windows 反斜杠路径的禁令不再静默丢失。

#### 会话卡与搜索（H13）

- **H13**：`lookupSession` 的文本搜索改用 `searchItems`（包含 `card.progress`），按 id 直读仍走原 `cardItems`；progress 行可按内容搜索。仓内目前无文本搜索调用方，按导出 API 单测验证。

#### pin 方案 A1 清理

- 删除 `pin`/`unpin`/`verdict`/`reset`/`show` 的不可达分支、`pinReceipts` 收据链、`approvedPins`/`restorablePins`、`MAX_PINS`/`MAX_PIN_LENGTH` 及相关导入、不可达的 `/handoff unpin` 提示文本。
- `pins`/`userVerdict`/`dockEpoch` 状态字段与 `STATE_VERSION` 在 A1 批次**保持不动**（A2 待决策；后续已在下文「A2 与 O10 收口」中移除并升版本）；H12（pin 标签误导）在 `pins` 恒空时本不可达，随 pin 清理不再有可达路径，不单独修。
- README 中的「历史固定约束沿用现有状态」改为「历史会话中的固定约束不会随重放保留」。

#### 孤儿清理与注释（O3～O9、O11）

- 删除 `session-recovery.js` 的面板函数群（`availableRules`/`recoveryStatus`/`renderPanel`/`firstReportAndRecovery`/`repeatedConflict`）、`makeBehaviorLedger`（H14 本不可达，随删除一并消失）、`matchesPin`/`previewText`/`buildAdviceMessage`/`ADVICE_MARKER`、未使用导入、`withBranch` 选项、`observeRead` 参数与不可达的 `/handoff unpin` 提示。O1/O2 已随 pin 清理处理。
- 修正 5 处误导注释（不存在的 `dsh-context` 协作关系、断句残片、悬空 JSDoc、不存在的 status command、无测试却称可单元测试）。
- **当时暂缓**：O10 导出收窄（当时认为本地冒烟依赖；后续已完成收窄，见下文「A2 与 O10 收口」）。
- **保留**：`guard*`/`DSH_GUARD_JSON`/`PROBE_MARKER` 历史 wire 名不改只加注释；`ctx-guard-end:` 兼容保留；`lib/natural-facts.js` 中解析用户口语的「机主」正则有意保留；`session-card.js` 搜索的「当前取消序号」后缀保留（pins 恒空时不显示）；`DRAFT_PIN_NOTICE`（后于 A2 删除）与 `HANDOFF_SCOPE_NOTICE` 当时仍保留。

#### 文案与 README 对齐

- 同步修复 H7 涉及的三处用户可见回执文案。
- 两份 README：pin 表述与实现对齐；区分 `/handoff draft` 草稿文件名与正式交接单文件名；补全模型写单在任务边界锁定后的主会话限制与 `/handoff check` 的主会话限制；补明 `handoffDir` 支持绝对路径。

### A2 与 O10 收口（2026-12-31）

- **A2（移除 pin 残留状态）**：移除投影状态中的 `pins`/`userVerdict`/`dockEpoch` 字段与所有下游恒空分支（含 `assessReport` 固定禁令红线、`effectiveVerdict` 的 user 分支、`buildView`/`buildStatusText`/`buildHandoffInstruction`/`buildHandoffMarkdown` 的 pin 渲染与 `DRAFT_PIN_NOTICE` 提示），`STATE_VERSION` 由 19 升至 20。移除不再需要的 `requestHandoff` 中 `scopePending` 死路径（顺带不再清空报告 `verify`）。
- **O10（导出收窄）**：`core.js` 的 `normalizePath`、`displayPath`、`writeFromToolCall`、`extractBalancedJson`、`effectiveVerdict`、`adviceFor`、`verdictLabel` 与 `session-card.js` 的 `fileClause` 去掉 `export` 改为内部函数；`inspectHandoff`、`workspaceLine` 保留导出供测试/冒烟调用。单测改为经 `buildView`/`buildStatusText`/`buildVerdictNotice` 验证判定与建议文案。
- **同步**：`test/unit/core.test.mjs`、`docs/项目地图.md` 行号与 `test/guards/verify-map-anchors.mjs` 上下文锚点、AGENTS 硬约束 9、维护手册/测试/决策/审查判据/踩坑清单已同步。改前快照保存在本地临时目录（不入库）。

#### 敏感词凭据过滤收窄（2026-12-31）

- 修复继承自上游的凭据过滤裸词误伤：`containsCredential` 原先匹配无词边界的裸 `token`（连 `tokenMeter`/`tokens` 也命中），会把含 `token` 的用户目标句误判为未知任务边界、从任务卡与压缩恢复参考中滤掉含 `token` 的正常条目，并使 `/handoff` 正文出现 `token` 或 `包名@file:...` 时以 `privacy` 拦截不送审。
- 现只按真实密钥前缀/PEM 块、键值赋值形态（含中文「密码是 …」等）、PIN 与标准邮箱形状判定凭据；不改变 `STATE_VERSION`（仍为 20，不影响投影重放）。单测与第 14 个变异点 `credential-bare-token-overreach` 已补齐，全量测试与全量变异均通过。

- **profile 重装边界（维护者 2026-12-31 授权）**：本仓库自身的 `file:` 开发联调安装允许自行 `remove` + `add` 重装到开发 profile；其他插件及 npm/git 来源安装仍需明确指令（AGENTS 硬约束 5、README、维护手册已同步）。

### 后续清理与测试补齐（2026-12-31）

- **H11 冒号值**：`test/unit/handoff-review.test.mjs` 新增断言——回复值含英文冒号且枚举非法时返回 `format`（审稿协议合法值不含冒号，旧的 `split(':')` 启发式早已删除）。
- **H15 `candidate` 分支**：`test/integration/handoff-pipeline.test.mjs` 新增假 ctx 集成场景——单条用户直接禁令被改写、审稿返回 `restore` 时，经一次原生 `edit` 还原并复审通过后返回 `repaired/verbatim`；测试假 LLM 支持按调用次序返回 `answers`。
- **`scopePending` 残留清理**：`lib/handoff-check.js` 的 `checkWrite` 只保留 `withdrawalPending` 跳过审稿分支（`detail=withdrawal`）；`core.js` 的 `scopePending` 字段、`HANDOFF_SCOPE_NOTICE`、`scope`/`scopeAndWithdrawal` 详情与 `buildStatusText` 分支保留以兼容历史事件/回执重放。`state.handoff` schema 未变，`STATE_VERSION` 保持 20。

### 文档

- **文档体系（本轮建立）**：新增 AGENTS.md（Agent 唯一入口：红线与导航）、CONTRIBUTING.md（贡献指南）、CHANGELOG.md（本文件）与 `docs/` 系列文档——`docs/项目地图.md`、`docs/维护手册.md`、`docs/TESTING.md`、`docs/DECISIONS.md`、`docs/TODO.md`、`docs/踩坑清单.md`、`docs/审查判据.md`、`docs/项目文档与Agent指令整理规范.md`。分工原则：行为规则写 AGENTS.md，过程与决策理由写 `docs/`，当前待办写 `docs/TODO.md`。
- 参考相邻项目的《项目文档与Agent指令整理规范》组织文档分层，只借鉴结构，不照搬无关内容。
- 本轮同时为 `docs/DECISIONS.md` 与 `CHANGELOG.md` 新增约定：行号不作为准绳，历史条目按版本保留。
- **待确认项收口（2026-12-31，仅文档，未改源码）**：① `autoProbe: false` 同时停用压缩后自检与压缩后恢复参考（确认现状为预期语义）；② git 表述统一为「不执行 git 命令、不要求安装 git，作用域判定只读取 `.git` 元数据」；③ `probeProvider` 保持非空字符串校验、不加 `fork`/`spawn` 白名单（subagents provider 注册表可扩展）；④ 旧结束标记 `ctx-guard-end:` 保留函数级兼容，生产写后核验只按本次新标记校验、不回验旧文件。结论见 `docs/DECISIONS.md`「待确认项收口（2026-12-31）」，对应 `docs/TODO.md` 四项待决策已移出。

### 测试与验证

- **正式测试体系（本轮建立）**：仓库根 `test/` 新增单元测试（纯逻辑）、假 ctx 集成测试（配置、触发器/冷却/H4、投影/注册、命令、写后核验/修复、恢复参考）与文档/仓库守卫（语法、文档、地图锚点、包文件、行尾）；统一入口 `test/run-all.mjs`，其 `SCRIPTS` 为唯一脚本清单；`test/` 不进 npm 包。
- **变异测试**：新增 `test/meta-mutation-test.mjs`，首批 13 个变异覆盖 H1/H2/H3/H4/H6/H8/H10/H13/H7、`workspaceLine`、恢复回执去重、结束标记唯一计数、旧 `pin` 子命令拒绝等；只在系统临时目录的源码副本中注入，不修改仓库源码；`KILLED`/`SURVIVED`/`SKIP`/`ERROR` 严格分类，SKIP 算失败，`--dry-run` 校验锚点唯一。
- **测试纪律**：断言必须能失败；源码断言先剥注释；不测模型行为、不联网、不需要 DSH 在运行；文件系统用例只写 `os.tmpdir()` 临时目录并清理；子进程使用 `process.execPath`，受限沙箱下输出捕获自动降级。
- 参考相邻项目 `dsh-fatfishdream-memory` 的踩坑清单/详录、回归 runner、文档守卫、故障注入与变异测试经验；8 套本地临时冒烟脚本保留在 `temp/` 作为历史参考，其有效断言迁入 `test/`。
- 未配置 CI（仅本地命令）；`node test/run-all.mjs` 与 `node test/meta-mutation-test.mjs` 的运行方式、覆盖边界与真实会话观察点见 `docs/TESTING.md`。

### 验证状态与已知限制（针对 1.0.1）

- **已验证（六批修复后）**：10 个 JS 文件 `node --check` 0 失败；8 套临时冒烟脚本全部 exit 0（多个批次做过「先红后绿」对照，pin 清理与孤儿清理以行为等价/回归通过验收）；相对改动前备份仅 10 个文件变更，包内文件仍 15 个。真实会话中 `/handoff draft`、`/handoff check` 与裸 `/handoff` 三条命令均成功；当前会话写后核验为 `pending`、`detail=workspace`（交接单第 8 行含本机工作目录，属预期拦截），新会话写后核验为 `verified`、`detail=reviewed`。获授权重装后安装副本与源码哈希一致，重启后加载新代码。
- **未验证**：H1 自动修复 `repaired` 路径未在真实会话触发（仅假 ctx 冒烟），edit 审批/策略/fs 版本参与的深层自动修复也未在真实会话跑到；压缩触发相关路径（压缩后自动自检、压缩后恢复参考、外部压缩骤降检测）未在真实环境触发；H4 失败重试、H5 注册拒绝告警、H6 非法布尔配置告警、H9 兜底继承计数仅在假 ctx 冒烟中验证；H10、H11、H13 为单元级验证（H13 仓内无调用方）；H8 裸 JSON 拒绝只有单元级验证；旧会话在新投影键 `fatfishHandoff` 下的重折叠未逐个核验。
- **已知限制**：仅宿主侧插件，没有面板 / GUI / 侧边栏入口；后台自检依赖 `subagents` 服务，没有时可设 `backgroundProbe: false` 退回对话内自检；只记录原生 write/edit 写入，shell、补丁或编辑工具的写入需要模型在交接单里凭上下文补录；不执行 git 命令（作用域判定读取 `.git` 元数据），「git 是否 push」等外部状态需人工确认；交接单写作与语义审稿依赖模型遵循提示词，有撤回记录时会跳过审稿；自动自检会调用模型，可能产生费用。
- **测试与平台**：正式测试位于仓库根 `test/`（`node test/run-all.mjs`，本地命令、无 CI），覆盖纯逻辑与假 ctx 场景；真实宿主/模型行为仍需按 `docs/TESTING.md` 人工核对。本地临时冒烟脚本与审查记录不进 npm 包。只做过 Windows 实测，macOS / POSIX 未真机验证。
- **发布状态**：`package.json` 版本 `1.0.1`，GitHub Release [`v1.0.1`](https://github.com/FatFishNet/dsh-fatfish-handoff/releases/tag/v1.0.1)（tag 指向 commit `8701519a6382402b484a9ba10ca6afe901a9cbab`）与 npm `dsh-fatfish-handoff@1.0.1` 均已发布（2027-01-01）。

## 1.0.0（2026-12-31 发布）

> 首个公开版本：GitHub Release [`v1.0.0`](https://github.com/FatFishNet/dsh-fatfish-handoff/releases/tag/v1.0.0)（tag 指向 commit `43a7f6d7c7a4eafe20a3f38b59cc1be60250ee9c`）与 npm `dsh-fatfish-handoff@1.0.0`。

### 功能

- **压缩后行为自检**：回答 A 约束 / B 已改文件+原因 / C 下一步+验证命令，宿主核对证据后给出 🟢🟡🔴 判定，默认在 fork 子代理中后台运行。
- **压缩后恢复**：按预算把被压缩遮蔽的约束、目标、决策补回为参考。
- **`/handoff`**：模型执笔十一节交接单（含「代码状态快照」），写后核验、至多修复一次，条件满足时再由模型对照原话审稿。
- **`/handoff draft`** 本地确定性草稿（不调模型）；**`/handoff check`** 手动三项自检。
- 仅宿主侧、零第三方运行时依赖、不依赖 git、不联网。

### 安装

要求 DSH `>=0.4.0-rc.0`（实测 `0.4.0-rc.2`），装完重启 DSH 客户端。
