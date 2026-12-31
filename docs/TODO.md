# TODO

当前待办。**做完即删，不留已修历史**；已完成事项见 [`DECISIONS.md`](DECISIONS.md) 与 [`../CHANGELOG.md`](../CHANGELOG.md)。

> 最后整理：2026-12-31。本地临时清单（含审查修复收尾记录）保留在工作区 `temp/`（不入开源仓库）。

## 待决策


## 未测完（真实会话缺口）

- [ ] **仅假 ctx 冒烟覆盖**：H4 失败重试、H5 注册拒绝告警、H6 非法布尔配置告警、H9 `readState` 兜底继承计数。
- [ ] **仅单测级**：H10（反斜杠路径）、H11（冒号启发式，合成 pairs 键）、H13（progress 文本搜索；仓内无调用方）、H8 裸 JSON 拒绝（带标记路径在真实 `/handoff check` 已走通）。

## 已接受不人工触发（2026-12-31 用户确认：触发条件苛刻、成本高）

- **H1 自动修复 `repaired`**：仅假 ctx 自动测试覆盖；真实会话里写后核验出现过 `verified`（新会话）与 `pending/detail=workspace`，尚未触发 repair 分支。
- **edit 审批 / 策略 / fs 版本配合的深层自动修复路径**：仅假 ctx 覆盖，未在真实会话跑到。
- **压缩触发相关**：压缩后自动自检、压缩后恢复参考、外部压缩骤降检测；仅假 ctx / 纯逻辑测试覆盖，未在真实环境触发。

以上为已接受的未覆盖项，不再作为待办追踪；验收与审查描述仍须如实写明「未在真实会话验证」。

## 已知取舍（决定是否后续处理）

- [ ] **H11 残留**：删除 `split(':')` 启发式后顺带失去重复键拒绝（`JSON.parse` 取最后值）；现有 ID/枚举格式难触发。
- [ ] **H4 残留**：失败释放预算后，原生压缩（`compaction`）与外部压缩骤降（`compression-drop`）的强制触发会立即重试，可能重复计费；压力/步数触发仍受 `cooldownMs`（默认 10 分钟）限制。
- [ ] **H6 残留**：只识别字符串 `'0'/'off'/'no'` 等假值 token；数字 `0`、`null` 仍 fail-safe fallback + warn。
- [ ] **H8 收紧**：`parseCompleteReport` 必须有 `DSH_GUARD_JSON:` 标记或整段 ```json 围栏，裸 JSON 不再接受（预期收紧）。
- [ ] **H7 后续**：`isOwner()` 伪门禁已删除；将来宿主若在插件 ctx 提供真实 principal，需重新实现真实主会话校验。

## 残留清理项

- [ ] `lib/session-card.js` 搜索结果里的「当前取消序号」后缀仍在（pins 恒空，实际不会显示）。
- [ ] `lib/natural-facts.js` 的「机主」正则有意保留（解析用户口语的备选词，非用户可见文案）。
- [ ] `guard*`/`DSH_GUARD_JSON`/`PROBE_MARKER` 历史 wire 名只加注释未改名（改名破坏已持久化日志）。
- [ ] 旧会话在新投影键 `fatfishHandoff` 下的重折叠未逐个核验。

## 流程与发布

- [ ] **1.0.1 的 git 收尾**：npm 已发布 `dsh-fatfish-handoff@1.0.1`（2027-01-01，npm 包 15 个文件与源码哈希一致）；待维护者执行 git 提交、打 `v1.0.1` tag 并在 GitHub 补 Release。注意：A2 将 `STATE_VERSION` 从 19 升至 20（移除 `pins`/`userVerdict`/`dockEpoch`），升级后旧投影 checkpoint 会因 `stateVersion` 不匹配失效并从会话事件日志重放，发布说明中需写明。

> 测试体系已于 2026-12-31 落地：`node test/run-all.mjs`（语法/单元/集成/守卫/变异锚点 dry-run）与 `node test/meta-mutation-test.mjs`（全量变异）；详见 [`TESTING.md`](TESTING.md)。真实宿主/模型行为仍需按该文件 §9 人工核对；CI 暂不配置（用户确认仅本地命令）。
