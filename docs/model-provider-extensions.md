# 扩展模型服务商

Eureka 的服务商列表和认证入口使用与聊天相同的 SDK 扩展注册机制。模型选择、凭证状态和服务商配置各有独立的读取入口。

## 全局扩展示例

以全局安装并启用的 `npm:pi-provider-workbuddy` 为例，该扩展可注册两个地区。

| 服务商 ID | 显示名称 | 认证 |
| --- | --- | --- |
| `workbuddy` | WorkBuddy (CN) | OAuth |
| `workbuddy-global` | WorkBuddy AI (Global) | OAuth |

它们来自已安装扩展，未硬编码进 SDK 内置服务商目录。其他已启用的全局扩展服务商也通过同一入口发现，分类继续依据实际 API Key／OAuth 能力。

在模型设置中点击“添加服务商”，搜索 WorkBuddy，选择对应地区并完成登录。两个地区分别保存 Pi 凭证，退出其中一个不会删除另一个地区的凭证。模型、上下文窗口、思考级别和额度倍率沿用扩展注册的信息，未复制固定模型清单。

## 实现

- `server/models/provider-model-runtime.ts` 创建不包含 AgentSession 的扩展模型运行时，加载安装目录的全局扩展，不授权项目本地扩展。
- 状态读取共用运行时，每次串行离线刷新凭证和 models.json；OAuth 登录使用独立实例。
- 模型缓存失效也会使扩展运行时重建；插件安装、更新、启停、删除和会话 reload 能刷新列表。
- API Key 读写及 OAuth 退出保留原来的凭证类型检查与文件锁，状态接口不返回密钥。
- 自动化 AI 判断同样可以使用扩展服务商作为默认模型。聊天与模型选择器原有的扩展加载流程继续使用 SDK 服务。
- Kimi 请求兼容和旧 Azure 服务商兼容继续保留；未改动 MCP 与自动化文件权限。

## 认证与配置

`server/models/provider-listing-runtime.ts` 将运行时能力交给 `server/models/provider-listing.ts`。API Key 和 OAuth 列表分别由 `GET /api/auth/all-providers` 和 `GET /api/auth/providers` 提供。依据 `auth.apiKey.login`、`auth.oauth` 和已存凭证类型判断可用入口及配置状态。支持两种方式的服务商可以提供两种登录入口，已配置列表只显示一次。不要按服务商 ID 硬编码分类。

`auth.json` 每个服务商只保存一种凭证。`DELETE /api/auth/api-key/[provider]` 和 `POST /api/auth/logout/[provider]` 调用 `removeStoredCredentialIfType()`，在同一个文件锁内比较类型并删除，避免误删另一种凭证。`ModelsConfig` 在认证变更后通过 `refreshAuthProviders()` 同时刷新两份列表。API Key 状态接口只返回状态，不回传原始密钥。

`GET /api/auth/login/[provider]` 通过 SSE 传递 OAuth 或设备码登录进度。手动输入使用同一路由的 POST，携带此次请求的 token 和 code。`globalThis.__piLoginCallbacks` 只用于等待中的回调，处理时校验所属服务商并移除令牌。

模型设置合并 `models.json` 和凭证状态。`/api/models-config` 支持 GET 读取、PUT 写入完整配置、PATCH 更新单个服务商。上游发现用 `POST /api/models-config/discover`，测试用 `POST /api/models-config/test`，价格预设用 `GET /api/models-config/catalog`。

## 模型范围与新会话

- `server/models/model-scope.ts` 调用 SDK 的 `resolveModelScopeWithDiagnostics()` 解析 `enabledModels`。支持 `provider/modelId` 或裸模型 ID 的 glob、非 glob 模糊匹配和可选 `:thinkingLevel` 后缀。没有匹配项时回退到全部可用模型并保留诊断。
- `GET /api/models` 返回选择器数据。`server/models/available-models.ts` 结合 Pi 设置中的默认值与可见范围计算 `defaultModel`，并提供 `thinkingLevelPins` 和可选 `modelScopeWarnings`。明确指定范围外的模型会报错。
- `startRpcSession()` 在构建会话时一起传入初始模型、思考级别和 SDK 的 `scopedModels`。用户明确选择的思考级别优先于范围给出的值。`server/agent/startup-preferences.ts` 只持久化明确选择且实际生效的偏好，不把隐式回退或范围限定值写为新默认值。避免重放 `set_model` 或 `set_thinking_level`，否则会重复追加记录并触发扩展事件。

## 验证记录（2026-11-09）

当时的 `/api/auth/providers` 返回了两个 WorkBuddy 服务商，扩展目录分别提供国内 16 个、国际 3 个模型。实际数量随账号和扩展更新变化。全新安装只有在启用相应 Pi 扩展包后才会显示扩展服务商。

25 项相关回归通过，包括 SDK 服务商能力、模拟 OAuth 登录事件流、凭证刷新、API Key 保存／删除、地区退出隔离、模型分派、缓存失效与原有兼容行为。未向真实 WorkBuddy 发送聊天请求，模拟调用不消耗真实额度。

回归时可先运行 `tests/models/provider-listing.test.mjs`、`tests/models/model-scope.test.mjs` 和 `tests/agent/startup-preferences.test.mjs`，分别检查认证分类、范围解析和启动偏好。
