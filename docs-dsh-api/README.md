# DSH API docs (0.4.0-rc.2)

本目录只收录**当前精简版插件实际依赖**的 DSH API 文档，来源：

- 仓库：`deepseek-ai/deepseek-harness`
- Tag：`dsh-v0.4.0-rc.2`（commit `29eacede0b60be1d4943f53ab40854d55a207ffd`）
- 拉取方式：raw.githubusercontent.com 上该 tag 的原始文件，保持 `docs/` 与 `packages/` 的相对路径；文件内容未修改。

## 当前插件用到的 API → 文档

| 插件用到的 API | 先看 |
| --- | --- |
| 插件入口 `apply(ctx, config)`、`name`、`inject`、`ctx.get/on/effect/logger` | `cordis-primer.md`、`cordis-api/context.md`、`cordis-api/events.md`、`cordis-api/service.md`、`cordis-api/fiber.md`、`cordis-api/registry.md` |
| `package.json` 的 `dsh.bundle.patch`、profile/bundle 层 | `architecture.md`、`defensive-patterns/package-surface.md` |
| `ctx.commands.register`、`/handoff` 命令、`command/run` / `command/done` | `subsystems/commands.md`、`packages/interaction/commands/README.md` |
| `ctx.sessionProjections.register` / `stateOf`、`fatfishHandoff` 投影 | `subsystems/session-projection.md`、`packages/session/session-projection/README.md` |
| Session 对象（`id` / `header` / `seq` / `eventAt` / `inheritedEventCount`）、`session/event` 与事件类型 | `subsystems/session.md`、`packages/core/session/README.md` |
| `agent/pre-step`、`agent/inbox/discarded`、`agent.followup` / `agent.inject`、`agent.inbox`、`agent.model`、`ctx.agents` | `agent-lifecycle.md`、`subsystems/core.md`、`packages/core/agent/README.md` |
| 后台自检 `subagents.startActivation`（fork 子代理） | `subsystems/subagent.md`、`packages/subagent/subagent/README.md` |
| `ctx.tokenMeter.measure`、`contextPressure` 投影 | `subsystems/token-meter.md`、`packages/llm/token-meter/README.md` |
| `ctx.get('fs')`、`fs/edit-intent`、`fs/observed`、`fs.processPath/stat/readBytes` | `subsystems/filesystem.md`、`packages/fs/fs/README.md` |
| `ctx.get('tools').execute`、`tools/post-execute`、`toolSet`、`tool/call` / `tool/result` | `subsystems/tools.md`、`tool-execution-pipeline.md`、`packages/core/tools/README.md` |
| `write` / `edit` 工具参数（`file_path` / `content` / `old_string` / `new_string`） | `packages/fs/tool-fs/README.md` |
| `ctx.get('llm').prepareCall/stream`、消息内容块（`UserMessage` / `ToolResultMessage`） | `subsystems/llm-streaming.md`、`packages/llm/llm/README.md` |
| `compaction/end` / `compaction/summary` 事件 | `subsystems/compaction.md` |
| 会话/投影的防御规则、`createUserMessage` 形态 | `defensive-patterns/conversation-and-session.md` |

## 改动前注意

- `ctx.sessionProjections.stateOf(session, key)` 在 0.4.0-rc.2 里是**遗留兼容接口**（可用，但会打一次 deprecation warning）；新代码优先 `await register(definition)` 后使用 handle 的 `stateOf(session)`。见 `packages/session/session-projection/README.md` 的 “Register and read / Deprecated plugin compatibility”。
- `ctx.get(name, false)` 是声明无关的取服务方式；不要直接用 `ctx.<service>`，除非该服务在 `inject` 中声明。
- `engines.dsh` 的兼容门禁使用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`（本机 `dsh-app-boot` 实测），预发布版本参与区间匹配；该门禁不在这些 docs 内。
- 文档里指向 `docs/subsystems/*`、`packages/*` 的相对链接可能指向未收录的无关文件；只收录了当前插件依赖的部分。
- 升级 DSH 版本时，按新 tag 重新拉取这些文件；本目录不混用其他版本。

## 未收录（当前插件不依赖）

客户端 UI 插件 / slots、`webServer` 路由、远端 API（api-gateway）、项目记忆、transfer、task-card / final-delivery、Windows 原生审核、`config-catalog.md`、完整 `persistence-catalog.md`（事件类型以 `subsystems/session.md` 中的 `SessionEventMap` 为准）。
