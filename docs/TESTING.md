# 测试与验证指南

本文说明 `dsh-fatfish-handoff` 的正式测试体系：怎么运行、各层守什么、哪些仍只能人工核对。流程与备份/回退见 [`维护手册.md`](维护手册.md)，红线见 [`../AGENTS.md`](../AGENTS.md)，已知坑见 [`踩坑清单.md`](踩坑清单.md)。

## 1. 现状与入口

- **正式测试在仓库根 `test/`**（在 `dsh-fatfish-handoff/` npm 包之外，不随包分发、不改 `package.json`）。
- **不需要 DSH 在运行、不联网、不调用模型、不引入第三方依赖**；只使用 Node 内置模块、ESM。
- 当前**没有 CI**（仅本地命令）；`1.0.1` 已于 2027-01-01 发布到 npm（`dsh-fatfish-handoff@1.0.1`）；git 提交、`v1.0.1` tag 与 GitHub Release 待维护者补。
- 脚本清单的唯一真相是 `test/run-all.mjs` 的 `SCRIPTS` 数组；本文不再手抄完整清单，避免清单过期。
- 若 `node` 不在 PATH，可用 DSH 自带的 Node 运行时（在 DSH 安装目录 `resources/runtime/` 下找 `dependencies/node/bin/node.exe`，路径以当时环境为准），下面命令里的 `node` 换成该可执行文件即可。注意 `DSH_NODE_EXECUTABLE` 环境变量可能指向 DSH 应用本身的 exe（GUI 子系统，调用立即返回、拿不到退出码），不能当 Node 用。

## 2. 运行方式

以下命令都在**仓库根目录**执行：

```powershell
# 全量：语法守卫 + 单元测试 + 集成测试 + 文档/地图/包/EOL 守卫 + 变异锚点 dry-run
node test/run-all.mjs

# 看每个脚本的完整输出
node test/run-all.mjs --verbose

# 只跑指定 id（见 --list）
node test/run-all.mjs --only unit:core,guard:docs

# 看有哪些脚本
node test/run-all.mjs --list
```

`run-all` 的结果语义必须分开看：

| 结果 | 含义 |
| --- | --- |
| `PASS` | 子脚本退出码 0 |
| `FAIL` | 子脚本真的运行并以非 0 退出（断言失败） |
| `ERROR` | 子进程没能正常启动或没有正常退出；本轮结果无效，先查环境/脚本，不要当成产品失败 |

一个子脚本只要正常完成，就会打印唯一汇总行 `[<label>] PASS=N FAIL=M` 并设置退出码；子脚本若在打印汇总前崩溃（语法错误/导入失败/未捕获异常），`run-all` 会把它记为 `FAIL`/`ERROR` 并附上输出，便于区分「断言红了」与「脚本没跑起来」。

### 变异测试（独立命令，不在日常 `run-all` 全量中）

```powershell
# 只校验变异锚点：不改任何文件，全部锚点必须唯一匹配
node test/meta-mutation-test.mjs --dry-run

# 全量变异（在系统临时目录的源码副本里注入，不修改仓库源码）
node test/meta-mutation-test.mjs

# 调试单个变异
node test/meta-mutation-test.mjs --only=h1-edit-tool-guard
```

`run-all` 只包含 `--dry-run`（锚点校验，保证变异清单没有随源码漂移）；全量变异在改关键防线、合并/发布前跑。判据见 §6。

## 3. 目录与分层

```text
test/
  run-all.mjs                  # 唯一入口与 SCRIPTS 清单；--verbose / --only / --list
  meta-mutation-test.mjs       # 变异测试（临时副本、dry-run、KILLED/SURVIVED/SKIP/ERROR）
  lib/
    harness.mjs                # createChecks / waitFor / sleep / 汇总行约定
    target.mjs                 # 被测包路径解析（默认 dsh-fatfish-handoff/，TEST_PACKAGE_ROOT 覆盖）
    fake-ctx.mjs               # 假 ctx / 假 session / 假 agent / 假 subagents 工厂
    spawn-capture.mjs          # 受限沙箱安全的子进程输出捕获（借相邻项目思路）
    source.mjs                 # stripComments / countOccurrences（源码断言先剥注释）
  unit/                        # 纯逻辑：不驱动 apply，不写仓库文件
    core.test.mjs              # 状态折叠 / 判定 / 解析 / 提示词 / 渲染
    session-card.test.mjs      # 任务卡、用户原话、隐私/授权过滤、来源查询
    behavior-check.test.mjs    # 字面文件规则与下一步冲突（含 Windows 反斜杠）
    handoff-check.test.mjs     # inspectHandoff / 边界 / workspaceLine / safeBan
    handoff-review.test.mjs    # reviewScope 上限 / 确认语回退 / directBan / isolatedAside
    handoff-restore.test.mjs   # restoration / alignments
    session-recovery.test.mjs  # compaction / noticeReport / recoveryText 预算与过滤
    project-scope.test.mjs     # 作用域识别（临时目录内构造 .git 元数据）
  integration/                 # 假 ctx 驱动 apply() / 命令 / 写后流水线 / 触发与调度
    config.test.mjs            # 布尔假值 token、非法值告警、enabled 早退、数值夹取
    triggers.test.mjs          # 压缩/压力/步数/骤降触发、冷却、autoAttempts、H4 重试
    projection.test.mjs        # H5 register 拒绝、H7 源码断言、H9 兜底、投影注册定义
    commands.test.mjs          # /handoff、/handoff draft、/handoff check、未知子命令
    handoff-pipeline.test.mjs  # H1 写后核验/自动修复、fail-closed、至多一次修复
    recovery.test.mjs          # 压缩后恢复参考的集成链路（可测部分，见文件头说明）
  guards/                      # 文档与仓库守卫（只读，不改任何文件）
    verify-syntax.mjs          # 包内 10 个 JS 模块 node --check
    verify-docs.mjs            # AGENTS 体积/锚点、文档清单存在性、相对链接、孤岛、绝对路径
    verify-map-anchors.mjs     # docs/项目地图.md 的「符号 + 行号」引用
    verify-package.mjs         # package.json files ↔ 包内实际文件；测试不混入发布包
    verify-eol.mjs             # 公共文本文件 LF 行尾与无 BOM
```

分层原则：

- **单元测试**只 import `dsh-fatfish-handoff/lib/*.js` 的纯函数（通过 `loadPackage`），用固定时间戳/固定 seq；不启动 `apply`、不读真实用户目录。
- **集成测试**用 `test/lib/fake-ctx.mjs` 的 `createEnv()` 驱动真实 `index.js` 的 `apply()`；只模拟插件依赖的最小服务（`commands`、`agents`、`sessionProjections`、`logger`、`subagents`、`tokenMeter` 等），不启动 DSH、不调用模型。
- **守卫**只读仓库文件；需要写文件系统的用例一律用 `os.tmpdir()` 临时目录，并在 `finally` 清理。
- 测试通过 `test/lib/target.mjs` 的 `loadPackage(rel)` / `readPackageSource(rel)` 访问被测包，检查器可通过环境变量 `TEST_PACKAGE_ROOT` 指向临时源码副本（变异测试用）。

## 4. 关键防线覆盖速览

| 关键行为/防线 | 对应测试（当前） |
| --- | --- |
| H1 写后核验 / 自动修复 fail-closed / 至多一次修复 | `integration/handoff-pipeline.test.mjs`、`unit/handoff-check.test.mjs` |
| H2 `durableInbox` 读 `queues` 形状（`guardDraftSeq` / `guardInbox`） | `integration/commands.test.mjs` |
| H3 审稿输入 24 条上限边界（`<` 不是 `<=`） | `unit/handoff-review.test.mjs` |
| H4 `autoAttempts` 失败释放预算 / 成功不重复 | `integration/triggers.test.mjs` |
| H5 `sessionProjections.register` 拒绝被观察 | `integration/projection.test.mjs` |
| H6 布尔假值 token / 非法值 fail-safe + warn | `integration/config.test.mjs` |
| H7 `isOwner` 伪门禁已删除（源码断言） | `integration/projection.test.mjs` |
| H8 裸 JSON 拒绝 / 标记或整段围栏接受 | `unit/core.test.mjs` |
| H9 `readState` 兜底传 `inheritedEventCount` | `integration/projection.test.mjs`、`unit/core.test.mjs` |
| H10 Windows 反斜杠路径规则 | `unit/behavior-check.test.mjs` |
| H11 审稿 JSON 冒号值不再被误拒 | `unit/handoff-review.test.mjs`：回复值含英文冒号且枚举非法时返回 `format`（合法协议值不含冒号；旧的 `split(':')` 启发式已删除） |
| H13 progress 行纳入文本搜索 | `unit/session-card.test.mjs` |
| H15 `candidate` 分支 | `integration/handoff-pipeline.test.mjs`：单条用户直接禁令被改写 → 审稿返回 `restore` → 一次原生 edit → 复审通过 → `repaired/verbatim`（覆盖 candidate+restore 分支；`unresolved = false` 本身为行为不变改动） |
| 工作区绝对路径拦截（`workspaceLine`） | `unit/handoff-check.test.mjs`、`integration/handoff-pipeline.test.mjs` |
| 恢复参考的预算 / 优先级 / 隐私过滤 / 同压缩去重 | `unit/session-recovery.test.mjs`、`integration/recovery.test.mjs` |
| 作用域识别与 `.git` 元数据 | `unit/project-scope.test.mjs` |
| pin / 孤儿清理与旧子命令拒绝 | `unit/core.test.mjs`（旧子命令拒绝）+ 变异 `parse-pin-unknown`；`unit/handoff-restore.test.mjs` 覆盖修复候选函数 |

> 表格是导航，不是断言计数；某个文件的具体断言以脚本自身输出为准。断言数会随新增用例变化，本文不写死。

## 5. 文档与仓库守卫判据

- **`verify-docs.mjs`**：显式列出公开文档清单，清单内文件缺失即失败；AGENTS.md 字节阈值暂定 **16000 B 警告 / 24000 B 硬失败**（下限 5000 B 防删空）；必备章节锚点 `## 按需加载`、`## 硬约束` 等；Markdown 相对链接（含 `../`）必须解析到现有文件；`docs/*.md` 必须都在 `AGENTS.md` 中有入口行（孤岛检查）；公开文件不得出现本机盘符路径/账号信息模式。
- **`verify-map-anchors.mjs`**：校验 `docs/项目地图.md` 中的「符号 + 行号」引用；打印引用总数、覆盖率与无法锚定的 allowlist（局部变量/字面量示例逐条列出）；不允许大面积静默跳过。
- **`verify-package.mjs`**：`package.json` 的 `files` 条目存在；包内实际文件集合 = `files` + `package.json` + `LICENSE`（当前 15 个文件）；`test/` 不在包内、不进入 `files`；入口/默认配置存在。
- **`verify-eol.mjs`**：公共文本文件（根公开文件、`docs/`、`test/`、包内文本文件）必须是 LF、无 BOM；排除 `.git/`、`temp/`、`docs-dsh-api/` 等本地/上游目录。
- **`verify-syntax.mjs`**：包内 10 个 JS 模块逐个 `node --check`。

守卫当前**未覆盖**的方面（不要把它们当成已经守住了）：地图片段里的非 `L####` 行号写法若超出解析范围、`踩坑清单.md` 条目字段完整性、文档标题引用、`docs-dsh-api/` 内部一致性、CI 集成。需要时按 `docs/项目文档与Agent指令整理规范.md` §9 补检查并同步文档。

## 6. 变异测试：测试真的会红吗

`test/meta-mutation-test.mjs` 对每个变异点：**复制** `dsh-fatfish-handoff/` 到系统临时目录 → 在副本中注入一处语义改变 → 用 `TEST_PACKAGE_ROOT` 指向副本运行目标测试 → 清理副本。**不修改仓库源码**，因此没有原地改坏源码/`.mutbak` 残留的风险。

| 结果 | 含义 | 处理 |
| --- | --- | --- |
| `KILLED` | 测试进程非 0 且汇总行 `FAIL>0` | 该变异被测试抓住 |
| `SURVIVED` | 测试进程 exit 0 | **测试盲区**：补测试或修测试/变异定义 |
| `SKIP` | 锚点在当前源码中不唯一或不匹配 | **算失败**：更新 `MUTATIONS` 或去掉失效变异 |
| `ERROR` | 进程未启动 / 崩溃且没有断言汇总 | 本轮结果无效：先查测试或变异（例如注入导致语法/导入错误） |

- 新增/修改变异时，`from` 必须在目标文件中**恰好出现 1 次**；`to` 不得含写死的盘符绝对路径（防止测试副作用污染真实磁盘）。
- 当前 14 个变异（见文件内 `MUTATIONS`）覆盖 H1/H2/H3/H4/H6/H8/H10/H13/H7、`workspaceLine`、恢复回执去重、结束标记唯一计数、旧 `pin` 子命令拒绝，以及凭据过滤退回裸 `token` 词匹配（`credential-bare-token-overreach`）等。当前全部要求 `KILLED` 且 `--dry-run` 全部匹配。
- 全量变异不在 `run-all` 中；改这些防线、合并或发布前跑。新增防线时优先补变异点；修 bug 时先确认现有变异清单仍全部 KILLED。

## 7. 测试纪律（从踩坑中固化）

- **断言必须能失败**：不得 `check(name, true)` 这类恒真断言；没断言可写时只打印说明。每条行为尽量同时覆盖正例与反例。
- **源码文本断言先剥注释**（`stripComments`）；不要只断言「符号还在文件里」—— 那证明不了行为；源码断言仅用于确有必要处（如 H7/H9）。
- **不要依赖当前时间**：用固定时间戳、固定 seq、注入的 `time`；异步等待用 `waitFor` 轮询条件，不写长固定睡眠。
- **不测模型行为/提示词效果**：模型输出与真实宿主交互由人工真实会话核对（§9）；自动测试只测确定性逻辑与假 ctx 下的插件代码。
- **不读写真实用户状态**：不碰仓库 `.dsh-handoff/`、用户目录、真实 `memory.db`（本插件本来就没有库）；需要文件系统时用 `os.tmpdir()` 临时目录并清理。
- **子进程用 `process.execPath`**，不写死字面量 `node`；受限沙箱下捕获子进程输出走 `test/lib/spawn-capture.mjs`，区分「没启动（ERROR）」和「断言失败（FAIL）」。
- **变异锚点唯一、SKIP 算失败、变异值不含写死盘符**；变异在临时副本中跑。
- **红→绿证据**：改行为时先在改动前代码/本地备份快照上确认新断言失败（红），再在改动后确认通过（绿）；不要只看到绿就认为测试有效。
- 测试文件本身也是公开仓库内容：不写本机绝对路径/账号；中文说明简洁；新增文件记得加入 `test/run-all.mjs` 的 `SCRIPTS`。

## 8. 改动与验收流程

1. 改动前：`node test/run-all.mjs` 基线全绿（若不绿先弄清原因，不要带着红基线改）。
2. 改代码：同步在 `test/unit/*` 或 `test/integration/*` 补/改测试；在改前代码上确认断言会红（可用本地备份/快照或先写失败断言），改后确认绿。
3. 本地验收：`node --check`（改动 JS）+ `node test/run-all.mjs`（语法/单元/集成/全部守卫/变异锚点 dry-run）。
4. 改关键防线或合并/发布前：`node test/meta-mutation-test.mjs` 全量通过（KILLED=总数，SURVIVED/SKIP/ERROR=0）。
5. 文档/地图/README 变更：`run-all` 里的守卫通过；文档导航、`AGENTS.md`、`TODO.md`、`CHANGELOG.md` 按 [`项目文档与Agent指令整理规范.md`](项目文档与Agent指令整理规范.md) 同步。
6. 宿主/模型行为（安装、命令往返、压缩触发等）：按 §9 在**获得安装/重启授权后**做真实会话核对；自动套件不覆盖这些，验收描述中不要把它们写成「已测试」。

## 9. 真实会话验证点（仍需人工，基于 2026-12-31 记录）

以下观察点来自 2026-12-31 的本地真实会话核对；它们验证的是当时那套代码与配置，换版本/环境后需要重新观察。观察方式：查看命令回执、会话事件日志或交接单核验回执中的 `source` 字段；目前没有把它们自动化。

前置条件：仅在获得明确授权后重装 profile 并重启 DSH 客户端；确认 `/handoff` 命令可用；在真实会话（工作目录在当前仓库）中操作。涉及后台自检的观察点要求当时配置了 `backgroundProbe: true` 且 `subagents` 服务可用。

1. **`/handoff draft` 命名与回执**：命令成功；回执包含写入路径；草稿文件名为 `<sessionId>-<ISO时间戳>.md`（位于 `<cwd>/.dsh-handoff/` 或配置的 `handoffDir`），不是正式交接单的 `HANDOFF-<时间戳>-<8位>.md`。
2. **`/handoff check` 判定通知**：命令返回判定（本地记录为 YELLOW）；判定通知消息的 `source` 带 `guardInbox`（持久收件箱可用时）；A/B/C 问答不刷进用户对话。
3. **裸 `/handoff` 的写单请求**：写单请求消息的 `source` 带 `guardDraftSeq`（等于请求当时的会话 seq）与 `guardDraft`/`guardDraftPath`。
4. **写后核验回执**：`guardHandoff.status` / `detail` / `review` / `reviewedMessages`；本地记录：新会话写单为 `verified`、`detail=reviewed`、`reviewedMessages=1`；正文含本机工作目录路径时为 `pending`、`detail=workspace`、`review.line=N`（预期拦截）。**`status=repaired` 尚未在真实会话触发过（只有假 ctx 自动测试）**，不要写成真实会话已验证。

## 10. 未覆盖 / 未实测清单（真实环境缺口）

以下内容截至审查修复收尾（2026-12-31）仍未在真实环境验证，自动测试只能覆盖到假 ctx/纯逻辑层：

- **H1 自动修复 `repaired`（已接受不人工触发，2026-12-31 用户确认）**：真实会话未触达 repair 分支；edit 审批/策略/fs 版本参与的深层自动修复也未跑到。触发条件苛刻、成本高，暂不投入真实会话触发，仅保留假 ctx 自动测试覆盖；描述时仍不得写成已验证。
- **压缩触发相关（已接受不人工触发，2026-12-31 用户确认）**：压缩后自动自检、压缩后恢复参考、外部压缩骤降检测未在真实环境触发，同上仅假 ctx / 纯逻辑测试覆盖。
- **仅假 ctx 覆盖**：H4 失败重试、H5 注册拒绝告警、H6 非法布尔配置告警、H9 兜底继承计数（及大部分 H2/H3/H8/H10/H11/H13 的行为边界）。
- **旧会话重折叠**：旧会话在新投影键 `fatfishHandoff` 下的表现未逐个核验。
- **真实宿主的 `subagents` 行为**：fork 容量、超时、取消、未投递等只在假服务上模拟；真实环境未逐一触发。
- **平台**：仅 Windows 实测；macOS / POSIX 未真机验证。
- **CI**：未配置（按用户确认仅本地命令）。
- **已收口（2026-12-31）**：pin A2 已移除恒空字段 `pins`/`userVerdict`/`dockEpoch` 并将 `STATE_VERSION` 升至 20；O10 已把 8 个仅内部使用的函数改为非导出（清单见 `DECISIONS.md`）。
- **保留项**：历史兼容项（旧结束标记 `ctx-guard-end:` 的函数级兼容、`guard*` 等 wire 名）有意保留，不应顺手删除；`core.js` 的 `scopePending` 字段、`HANDOFF_SCOPE_NOTICE` 与 `scope`/`scopeAndWithdrawal` 详情仅保留给历史事件/回执重放兼容——`guardDraftScopePending` 写入方已随 A2 删除，`checkWrite` 也已不再读取 `job.scopePending`（只保留 `withdrawalPending` 跳过审稿）；保留期间不改变 `STATE_VERSION`。

## 11. 旧临时冒烟脚本（本地参考，不入库）

2026-12-31 审查修复期间在本地 `temp/` 留下了 8 套临时冒烟脚本（`smoke-batch1-h1.mjs`、`smoke-batch2-h2/h3/h4.mjs`、`smoke-batch3-pin.mjs`、`smoke-batch4a.mjs`、`smoke-batch4b.mjs`、`smoke-batch5-orphans.mjs`）及红跑用的 `backup-pre-fix/`、`snapshots/after-batch*`。它们**不在仓库里、不进 npm 包**，正式测试已把其中有效断言迁入 `test/`；这些本地脚本保留作历史参考与红跑对照。注意：`temp/smoke-batch5-orphans.mjs` 的「当前 vs after-batch4 快照」对照样本含手工 `pins`，A2 后 `buildHandoffInstruction`/`buildView`/`buildStatusText` 对照预期不一致（`STATE_VERSION` 19→20 且不再输出 pin 提示），以正式 `test/` 回归为准。`temp/verify-docs.mjs` 是文档守卫的前身，正式版在 `test/guards/verify-docs.mjs`。

## 12. 相关文档

- [`../AGENTS.md`](../AGENTS.md)：红线、文档导航、硬约束 7。
- [`维护手册.md`](维护手册.md)：改代码流程、备份回退、重装、关键机制维护。
- [`项目地图.md`](项目地图.md)：符号与行号基准。
- [`踩坑清单.md`](踩坑清单.md)：不报错类问题判据；[`审查判据.md`](审查判据.md)：审查方法。
- [`TODO.md`](TODO.md)：当前待办与未测项；[`../CHANGELOG.md`](../CHANGELOG.md)：版本变更。
