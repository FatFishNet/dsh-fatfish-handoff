# 贡献指南

谢谢你看这个项目。它本来是为个人使用写的，欢迎 issue 与 PR，但请先读完下面几行 —— 这里有几条**不是风格偏好，是真踩过坑**的规矩。

先读三份：[`README.md`](README.md)（项目是什么、怎么装、架构）、[`AGENTS.md`](AGENTS.md)（工程约定全集，硬约束都在那里）与 [`docs/维护手册.md`](docs/维护手册.md)（开发流程）。

---

## 提 Issue

写清楚三件事，能省掉一整轮来回：

1. **你在做什么**（装了插件？改代码？只是想用某个功能？）
2. **发生了什么**（报错原文、界面截图、或「什么都没发生」）
3. **期望什么**

**报错一定要贴原文**，不要转述。这个项目里不少问题的特征是「没有报错」—— 静默失败比崩溃多，所以任何一条日志或回执文本都可能是关键。

**先自己核对一下**：

- 是否按 README 的说明安装、重启了 DSH？
- 把 `/handoff draft` 的输出、写后核验回执（`guardHandoff` 的 `status` / `detail`）以及相关配置贴出来，但**先脱敏**（见下）。

### 安全提醒

贴日志、交接单或配置片段之前**先脱敏**：`.dsh-handoff/` 里的交接单、会话记录与日志可能包含你的项目名、本机路径、对话原文、文件路径。不要把你不想公开的整份交接单或会话日志传到公开 issue 里。

---

## 提 PR

### 三条硬规矩（违反会被要求重做）

1. **不注册模型工具、不改写 DSH 系统提示。** 插件只注册 `/handoff` 命令、会话投影 `fatfishHandoff`，并在压缩后/自检后注入恢复参考或判定通知。改变请求的 `tools` 或系统提示可能影响兼容性。
2. **不引入第三方运行时依赖、不依赖 git、不跑外部命令、不联网、不使用数据库。** 只用 Node 内置模块；这是插件的设计前提。作用域判定只读取 `.git` 元数据，不执行 git 命令、不读取工作区改动状态。
3. **改了会移动代码行数的文件，必须同步 `docs/项目地图.md` 里的行号。** 地图是快照，行号引用一律带符号锚点（如 `` `symbol`（L123）``），按符号名核对并重算，不要只写裸行号；改完要人工抽查几处。

### 提交前跑一遍

**需要 Node，不需要 DSH 在运行**；测试只用 Node 内置模块，位于仓库根 `test/`（不进 npm 包）：

```powershell
# 语法 + 单元/集成测试 + 文档/地图/包守卫 + 变异锚点 dry-run
node test/run-all.mjs

# 调试时只跑指定项；--verbose 看完整输出
node test/run-all.mjs --only unit:core --verbose
```

改关键防线（投影折叠、判定、触发器、写后核验/修复、审稿、恢复参考、配置解析等）时，再跑变异测试确认测试真的会红：`node test/meta-mutation-test.mjs`（先 `--dry-run`，再全量）。完整说明、覆盖边界与真实会话观察点见 [`docs/TESTING.md`](docs/TESTING.md)。

- 改动核心逻辑时，**必须**在 `test/` 补对应测试（正面与负面路径），并在改前代码/快照上确认它会失败、改后通过；临时材料放 `temp/`（已被忽略），不要提交。
- 不要写恒真断言；源码文本断言先剥注释；测试只在 `os.tmpdir()` 临时目录里写文件，不碰仓库 `.dsh-handoff/` 或真实用户目录。
- 改了提示词、校验或用户可见文案时，按 [`AGENTS.md`](AGENTS.md) 硬约束 8 核对。
- 改了 Host 代码（`index.js` / `lib/*.js`）后，本地 `file:` 安装要**先 `remove` 再 `add`** 并重启客户端才会加载新拷贝；只看插件列表或日志里出现 `apply` 不能证明新代码生效，要按行为验证。
- 新增/修改文档时遵守 [`docs/项目文档与Agent指令整理规范.md`](docs/项目文档与Agent指令整理规范.md)：所有 `docs/` 文档必须在 `AGENTS.md` 有触发条件入口，公开文件不写本机绝对路径、账号或机器专属信息。

### 代码风格

- **注释用中文，解释「为什么」而不是「做了什么」。** 不显然的决定附上日期或判断依据。
- 没有构建步骤、没有第三方依赖；纯 ESM JavaScript。
- 提交信息用中文一句话说清「改了什么、为什么」，不要只写 `update` / `fix`。
- 不要顺手重构无关代码；一次提交只做一件事。

---

## 开发环境

```bash
git clone https://github.com/FatFishNet/dsh-fatfish-handoff.git
cd dsh-fatfish-handoff

# 装进你的 DSH（插件在子目录里，用 #path: 指定）
dsh plugin --profile <你的profile> add "git+https://github.com/FatFishNet/dsh-fatfish-handoff.git#path:/dsh-fatfish-handoff"
```

或已 clone 到本地时，直接指向包目录：

```bash
dsh plugin --profile <你的profile> add "<clone 路径>/dsh-fatfish-handoff"
```

**运行要求**：DSH `>=0.4.0-rc.0`（开发与验证基于 `0.4.0-rc.2`）；不需要额外安装依赖。改动后可用 DSH 自带的 Node 运行时跑 `node --check`。

改动前先读 [`docs-dsh-api/README.md`](docs-dsh-api/README.md)，按要改的接口查对应文档；文档固定为 `dsh-v0.4.0-rc.2`，不要凭记忆猜 DSH API。

---

## 许可

提交 PR 即表示你同意以本项目的 [MIT 许可](LICENSE) 发布你的贡献。LICENSE 同时保留了上游 `ctx-handoff-sentinel contributors` 的版权行。
