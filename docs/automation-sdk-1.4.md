# 自动化 SDK 1.4：步骤进度上报与焦点舞台运行页

## 升级概览

1. **运行页流程区升级（分段光条 + 焦点舞台）**：
   - 将原占 62.5% 宽度的左侧点阵节点画布替换为顶部紧凑的**分段进度光条 + 当前焦点步骤舞台**，把下方全宽区域完整释放给结果表格与运行日志。
   - 焦点舞台展示当前执行中（或用户选中）步骤的序号、名称、类型、迭代次数、耗时、分支连线提示以及实时摘要；点击「查看 I/O」在结果区右侧按需展开该步骤的输入/输出 JSON 与执行历史切换器。
   - 支持「跟随执行 / 恢复跟随」、上下步快速切换、10 步以上的横向滚动分段光条，以及窄屏自适应布局；等待用户回答或浏览器授权时的协助面板保持非模态可见，不阻断原生浏览器侧栏。
2. **可选运行时接口 `ctx.progress(message, detail?)`**：
   - 应用在 `ctx.step(...)` 内可调用 `await ctx.progress("正在采集第 12/18 个计划", { current: 12, total: 18 })`，实时更新焦点舞台上的步骤摘要与行内细进度条。
   - 无需新增 `capabilities`，也不修改 `plugin.json` / `ui.json` / `workflow.json` 的 `schemaVersion: 1` 结构。
3. **已有 `workflow.nodes[].description` 生效展示**：
   - 节点声明中原本支持的可选 `description` 字段现在会直接展示在焦点舞台摘要位；当存在实时进度或节点日志时优先展示运行态信息。

## 边界与向后兼容

- **100% 兼容已安装插件与历史运行记录**：
  - 未升级脚本、未调用 `ctx.progress`、或 `workflow.json` 未填写 `description` 的旧应用及市场插件均可直接运行与回看，焦点舞台会自动回退展示步骤类型、最新节点日志、运行状态及根据真实事件时间戳计算的耗时。
  - `ctx.progress` 写入独立事件类型 `kind: "progress"`，不影响现有依赖 `kind: "node"` 的步骤驱动、日志筛选与历史记录读取。
- **限额保护**：单条进度消息超过 200 字符自动截短；每轮运行最多记录 200 次进度事件（`limits.progressEvents: 200`），超出后静默忽略，不会因高频上报触发 2500 条总事件上限而中断业务。
- **不涉及原生桌面重编译**：本次改动均为 Web UI、Node 运行时与 SDK 契约/文档更新，重启本机开发服务刷新即可生效。

## 修改范围

| 范围 | 主要文件 |
| --- | --- |
| 运行时与契约 | `features/automation/runtime/automation-app-run.ts`、`features/automation/runtime/automation-app-worker.ts`、`features/automation/runtime/automation-app-runtime.ts`、`features/automation/sdk/automation-sdk-contract.json` |
| Haze 导出 | `integrations/haze/automation-sdk-contract.json`、`integrations/haze/manifest.json`、`integrations/haze/README.md` |
| 参考文档 | `features/automation/sdk/automation-sdk-reference.json`、`docs/automation-sdk-reference.md`、`docs/automation-run-workspace.md` |
| 焦点舞台界面 | `features/automation/ui/AutomationApplication.tsx`、`features/automation/ui/AutomationApplication.module.css`、`lib/i18n/messages/zh-CN.ts`、`lib/i18n/messages/en.ts` |
