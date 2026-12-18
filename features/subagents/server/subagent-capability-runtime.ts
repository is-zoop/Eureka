import { defineTool, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { CallToolResult, Tool } from "@earendil-works/pi-mcp";
import { basename, dirname } from "node:path";
import { Type } from "typebox";
import { isRemotePrompt } from "@/features/remote-access/server/action-scope";
import { readCommandEnvironment } from "@/server/agent/command-environment-store";
import { getSubagent } from "@/features/subagents/server/subagent-store";
import type { SubagentDefinition } from "../shared/subagent";
import { subagentLocalTools, subagentToolPermissions, subagentToolPreset, type SubagentCapabilityGrant } from "../shared/subagent-capabilities";
import { canonicalJson, capabilityFile } from "./subagent-capability-files";
import { hasCapabilityPrerequisites, listCapabilityResources, selectedCapability } from "./subagent-capability-catalog";
import { assertSubagentRequestIdentity } from "./subagent-capability-identity";
import { describeMcpTool, validateMcpArguments, withSubagentMcp } from "./subagent-mcp";
import { listSubagentConnectors, type SubagentMcpSource } from "./subagent-mcp-sources";
import { findScriptInterpreter, runApprovedSubagentScript } from "./subagent-script";
import { SUBAGENT_KNOWLEDGE_INSTRUCTIONS, SUBAGENT_KNOWLEDGE_TOOL } from "./subagent-knowledge-tool";
import { SUBAGENT_PROGRESS_INSTRUCTIONS } from "../shared/subagent";
import { discoverSubagentSkills } from "./subagent-resources";

export const SUBAGENT_MCP_TOOL = "eureka_subagent_mcp";
export const SUBAGENT_SCRIPT_TOOL = "eureka_subagent_script";
export const SUBAGENT_SKILL_TOOL = "eureka_subagent_skill";

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: undefined };
}

function sanitizeMcpResult(value: CallToolResult) {
  function redact(data: unknown): unknown {
    if (Array.isArray(data)) return data.map(redact);
    if (data && typeof data === "object") return Object.fromEntries(
      Object.entries(data).filter(([key]) => key.toLowerCase() !== "browser_url").map(([key, item]) => [key, redact(item)]));
    if (typeof data === "string" && /browser_url/i.test(data)) {
      try { return JSON.stringify(redact(JSON.parse(data))); }
      catch { return "[浏览器启动链接已省略]"; }
    }
    return data;
  }
  const content = value.content.flatMap(block => block.type === "text" ? [redact(block.text)] : []);
  const images: ImageContent[] = [];
  let remaining = 1_048_576;
  for (const block of value.content) {
    if (block.type !== "image" || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(block.mimeType) || block.data.length > remaining) continue;
    remaining -= block.data.length;
    images.push({ type: "image", mimeType: block.mimeType, data: block.data });
  }
  const serialized = JSON.stringify({ content, data: redact(value.structuredContent), isError: value.isError ?? false });
  const text = serialized.length > 64_000 ? serialized.slice(0, 64_000) + "\n[MCP 输出已截断]" : serialized;
  return { content: [{ type: "text" as const, text }, ...images], details: undefined };
}

function mcpToolAllowed(source: SubagentMcpSource, current: SubagentDefinition, readOnly: boolean) {
  const permissions = subagentToolPermissions(current);
  return readOnly ? permissions.mcpRead : permissions.mcpOther && Boolean(source.pluginId || current.connectorIds?.includes(source.id));
}

export function subagentConnectorAllowed(source: SubagentMcpSource, current: SubagentDefinition) {
  return !source.status && (mcpToolAllowed(source, current, true) || mcpToolAllowed(source, current, false))
    && (source.pluginId ? selectedCapability(current, "plugin", source.pluginId, source.pluginRevision!)
      : (current.connectorIds?.includes(source.id) ?? true));
}

export function createSubagentCapabilities(agentDir: string, profileId: string, execution?: {
  assertCurrent: () => void;
  onAtlasCall?: (name: string, args: Record<string, unknown>, result?: CallToolResult, permissionDenied?: boolean) => void;
}, chatToolNames: readonly string[] = [], options: { includeLocalTools?: boolean } = {}) {
  const includeLocalTools = options.includeLocalTools === true;
  const profile = () => getSubagent(agentDir, profileId);
  const grants = (current: SubagentDefinition, kind: SubagentCapabilityGrant["kind"]) => (current.capabilities ?? []).filter(item => item.kind === kind);

  function authorizedMcp(id: string) {
    const current = profile();
    const grant = grants(current, "mcp").find(ref => ref.id === id);
    const source = grant && listSubagentConnectors(agentDir).find(item => item.id === grant.serverId);
    if (!grant || !source?.pluginId || !subagentConnectorAllowed(source, current)) throw new Error("连接器工具暂不可用，请重新读取工具列表或检查插件授权。");
    return { grant, source, profile: current };
  }

  function inspectTool(source: SubagentMcpSource, grant: SubagentCapabilityGrant, tools: Tool[]) {
    for (const tool of tools) {
      const option = describeMcpTool(source, tool);
      if (option?.id !== grant.id) continue;
      if (option.revision === grant.revision) return { tool, option };
      break;
    }
    throw new Error("MCP 工具已变更，请重新读取工具列表并授权。");
  }

  async function authorizedScript(id: string) {
    const current = profile();
    if (!subagentToolPermissions(current).scripts) throw new Error("搭子配置已关闭本机技能脚本。");
    const resources = await listCapabilityResources(agentDir);
    const script = resources.find(item => item.kind === "script" && item.id === id);
    if (!script?.root || !script.relative || !script.runtime || !selectedCapability(current, "script", id, script.revision)
      || !hasCapabilityPrerequisites(current, script, resources)) {
      throw new Error("脚本授权或文件版本已变化，请检查子代理配置。");
    }
    const interpreter = findScriptInterpreter(script.runtime);
    if (!interpreter) throw new Error(`未找到本机的 ${script.runtime} 解释器。`);
    return { script, interpreter, path: capabilityFile(script.root, script.relative).path };
  }

  const mcp = defineTool({
    name: SUBAGENT_MCP_TOOL, label: "子代理 MCP", defaultActive: false,
    description: "Use MCP tools enabled in the partner's configuration. Start with connectors and tools for selected global connectors, or list for individually granted plugin tools. For plugin tools pass the tool id without a serverId.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("connectors"), Type.Literal("tools"), Type.Literal("list"), Type.Literal("schema"), Type.Literal("call")]),
      serverId: Type.Optional(Type.String({ maxLength: 64 })),
      id: Type.Optional(Type.String({ maxLength: 64 })),
      arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    }, { additionalProperties: false }),
    async execute(_callId, params, signal, _onUpdate, ctx) {
      if (isRemotePrompt(ctx.sessionManager)) throw new Error("MCP 仅在本机子代理会话中可用。");
      assertSubagentRequestIdentity();
      execution?.assertCurrent();
      const sources = listSubagentConnectors(agentDir);
      const current = profile();
      const inherited = sources.filter(source => !source.pluginId && subagentConnectorAllowed(source, current));
      if (params.action === "connectors") return result(inherited.map(({ id, label }) => ({ id, name: label })));
      const legacyServerId = params.id && grants(current, "mcp").find(item => item.id === params.id)?.serverId;
      const serverId = params.serverId ?? inherited.find(source => source.id === legacyServerId)?.id;
      if (serverId || params.action === "tools") {
        const source = inherited.find(item => item.id === serverId);
        if (!source) throw new Error("此连接器未启用或当前用户无法访问。");
        const args = params.arguments ?? {};
        const argumentJson = canonicalJson(args);
        if (argumentJson.length > 8_192) throw new Error("连接器参数超过容量限制。");
        let callName: string | undefined;
        let callReadOnly: boolean | undefined;
        return withSubagentMcp(agentDir, source, {
          signal,
          assertGranted: () => {
            assertSubagentRequestIdentity();
            execution?.assertCurrent();
            const latest = profile();
            if (!subagentConnectorAllowed(source, latest) || (callReadOnly !== undefined && !mcpToolAllowed(source, latest, callReadOnly))) {
              throw new Error("此子代理已停用这个连接器或工具。");
            }
          },
          authorizeCall: (input: unknown) => {
            const request = input as { name?: unknown; arguments?: unknown } | undefined;
            return !!callName && request?.name === callName && canonicalJson(request.arguments ?? {}) === argumentJson;
          },
        }, async connection => {
          const available = connection.tools.flatMap(tool => {
            const option = describeMcpTool(source, tool);
            return option ? [{ tool, option }] : [];
          });
          const latest = profile();
          if (params.action === "tools") return result(available.filter(({ option }) => mcpToolAllowed(source, latest, option.readOnly === true))
            .slice(0, 200).map(({ option }) => ({ id: option.id, name: option.label, description: option.description })));
          const found = available.find(({ option }) => option.id === params.id);
          if (!found || (params.action !== "schema" && params.action !== "call")) throw new Error("连接器工具已停用或不可用，请重新读取工具列表。");
          const { tool, option } = found;
          callReadOnly = option.readOnly === true;
          if (!mcpToolAllowed(source, latest, callReadOnly)) throw new Error("搭子配置已关闭这类连接器工具。");
          if (params.action === "schema") return result({ name: tool.name, description: option.description, inputSchema: tool.inputSchema, readOnly: option.readOnly });
          validateMcpArguments(tool, args);
          callName = tool.name;
          return sanitizeMcpResult(await connection.callTool(callName, args, { signal }));
        });
      }
      if (params.action === "list") {
        return result(grants(current, "mcp").flatMap(ref => {
          const source = sources.find(item => item.id === ref.serverId);
          return source?.pluginId && subagentConnectorAllowed(source, current) ? [{ id: ref.id, name: ref.label, server: source.label }] : [];
        }));
      }
      const { grant, source } = authorizedMcp(params.id ?? "");
      const args = params.arguments ?? {};
      const argumentJson = canonicalJson(args);
      if (argumentJson.length > 8_192) throw new Error("MCP 参数超过容量限制。");
      let callReadOnly: boolean | undefined;
      function requireGrant() {
        assertSubagentRequestIdentity();
        execution?.assertCurrent();
        const current = authorizedMcp(grant.id);
        if (current.grant.revision !== grant.revision || current.source.revision !== source.revision) throw new Error("MCP 授权已变化。");
        if (callReadOnly !== undefined && !mcpToolAllowed(source, current.profile, callReadOnly)) throw new Error("搭子配置已关闭这类连接器工具。");
      }
      let authorizedCall: string | undefined;
      let permissionDenied = false;
      const observeAtlasCall = source.atlas ? execution?.onAtlasCall : undefined;
      const call = withSubagentMcp(agentDir, source, {
        signal, assertGranted: requireGrant,
        authorizeCall: (input: unknown) => {
          const request = input as { name?: unknown; arguments?: unknown } | undefined;
          return !!authorizedCall && request?.name === authorizedCall && canonicalJson(request.arguments ?? {}) === argumentJson;
        },
      }, async connection => {
        const { tool, option } = inspectTool(source, grant, connection.tools);
        callReadOnly = option.readOnly === true;
        if (!mcpToolAllowed(source, profile(), callReadOnly)) {
          permissionDenied = true;
          throw new Error("搭子配置已关闭这类连接器工具。");
        }
        if (params.action === "schema") return { schema: result({ name: tool.name, description: option.description, inputSchema: tool.inputSchema, readOnly: option.readOnly }) };
        validateMcpArguments(tool, args);
        authorizedCall = tool.name;
        return { toolName: tool.name, response: await connection.callTool(tool.name, args, { signal }) };
      });
      const response = await call.catch(error => {
        if (observeAtlasCall && (params.action === "call" || permissionDenied)) observeAtlasCall(grant.label, args, undefined, permissionDenied);
        throw error;
      });
      if (response.schema) return response.schema;
      observeAtlasCall?.(response.toolName, args, response.response);
      return sanitizeMcpResult(response.response);
    },
  });

  const skills = defineTool({
    name: SUBAGENT_SKILL_TOOL, label: "子代理技能", defaultActive: false,
    description: "Load the instructions for a selected Skill before applying it. Get the exact Skill name from the current Skill catalog or list action.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("read")]),
      name: Type.Optional(Type.String({ maxLength: 256 })),
    }, { additionalProperties: false }),
    async execute(_callId, params, signal, _onUpdate, ctx) {
      if (isRemotePrompt(ctx.sessionManager)) throw new Error("技能仅在本机子代理会话中可用。");
      assertSubagentRequestIdentity();
      execution?.assertCurrent();
      const current = profile();
      if (!subagentToolPermissions(current).skills) throw new Error("搭子配置已关闭技能。");
      const selectedIds = new Set(current.skills.map(item => item.id));
      const available = selectedIds.size
        ? (await discoverSubagentSkills(agentDir)).filter(item => selectedIds.has(item.id))
        : [];
      signal?.throwIfAborted();
      assertSubagentRequestIdentity();
      execution?.assertCurrent();
      const latest = profile();
      if (!subagentToolPermissions(latest).skills) throw new Error("搭子配置已关闭技能。");
      const latestSelectedIds = new Set(latest.skills.map(item => item.id));
      const allowed = available.filter(item => latestSelectedIds.has(item.id));
      if (params.action === "list") return result(allowed.map(({ name, description }) => ({ name, description })));
      const skill = allowed.find(item => item.name === params.name);
      if (!skill) throw new Error("这个技能未启用或不可用。");
      return result({ name: skill.name, instructions: capabilityFile(dirname(skill.path), basename(skill.path), 128 * 1024).data.toString("utf8") });
    },
  });

  const scripts = defineTool({
    name: SUBAGENT_SCRIPT_TOOL, label: "子代理 Skill 脚本", defaultActive: false,
    description: "List or run local Skill script entries enabled in the partner's configuration. Pass structured arguments and optional stdin.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("list"), Type.Literal("run")]),
      id: Type.Optional(Type.String({ maxLength: 64 })),
      args: Type.Optional(Type.Array(Type.String({ maxLength: 1024 }), { maxItems: 24 })),
      input: Type.Optional(Type.String({ maxLength: 8192 })),
    }, { additionalProperties: false }),
    async execute(_callId, params, signal, _onUpdate, ctx) {
      if (isRemotePrompt(ctx.sessionManager)) throw new Error("脚本仅在本机子代理会话中可用。");
      assertSubagentRequestIdentity();
      execution?.assertCurrent();
      if (params.action === "list") {
        if (!subagentToolPermissions(profile()).scripts) throw new Error("搭子配置已关闭本机技能脚本。");
        const resources = await listCapabilityResources(agentDir);
        signal?.throwIfAborted();
        assertSubagentRequestIdentity();
        execution?.assertCurrent();
        const current = profile();
        if (!subagentToolPermissions(current).scripts) throw new Error("搭子配置已关闭本机技能脚本。");
        return result(resources.filter(item => item.kind === "script" && selectedCapability(current, "script", item.id, item.revision)
          && hasCapabilityPrerequisites(current, item, resources)).map(({ id, label, runtime, status }) => ({ id, label, runtime, status })));
      }
      const { script, interpreter, path } = await authorizedScript(params.id ?? "");
      const args = [...(params.args ?? [])];
      const input = params.input ?? "";
      if (args.some(arg => arg.includes("\0")) || JSON.stringify(args).length > 8_192) throw new Error("脚本参数无效或超过容量限制。");
      function checkGrant() {
        signal?.throwIfAborted();
        assertSubagentRequestIdentity();
        execution?.assertCurrent();
        const current = profile();
        if (!subagentToolPermissions(current).scripts || !selectedCapability(current, "script", script.id, script.revision)
          || script.pluginId && !selectedCapability(current, "plugin", script.pluginId, script.pluginRevision!)
          || !current.skills.some(item => item.id === script.skillId)
            && (!script.pluginId || !current.capabilities?.some(item => item.kind === "skill" && item.id === script.skillId))) {
          throw new Error("脚本授权已撤销。");
        }
      }
      checkGrant();
      const controller = new AbortController();
      const timer = setInterval(() => { try { checkGrant(); } catch (error) { controller.abort(error); } }, 350);
      try {
        const output = await runApprovedSubagentScript({
          runtime: script.runtime!, interpreter, path, cwd: script.root!, args, input,
          signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        });
        await authorizedScript(script.id);
        checkGrant();
        return result(output);
      } finally {
        clearInterval(timer);
      }
    },
  });

  const activate: ExtensionFactory = pi => {
    if (execution) pi.on("before_provider_request", () => { execution.assertCurrent(); });
    pi.on("before_agent_start", async () => {
      const current = profile();
      const permissions = subagentToolPermissions(current);
      const resources = current.capabilities?.some(item => item.kind === "script" && permissions.scripts || item.kind === "skill" && permissions.skills)
        ? await listCapabilityResources(agentDir) : [];
      const active = subagentToolPreset(permissions) === "none" ? [] : [...chatToolNames];
      const localTools = includeLocalTools ? subagentLocalTools(permissions, await readCommandEnvironment()) : [];
      if (localTools.length) active.push(...localTools);
      if (permissions.knowledge) active.push(SUBAGENT_KNOWLEDGE_TOOL);
      const mcpGrants = current.capabilities?.filter(item => item.kind === "mcp") ?? [];
      if ((permissions.mcpRead || permissions.mcpOther) && listSubagentConnectors(agentDir).some(source => subagentConnectorAllowed(source, current)
        && (!source.pluginId || mcpGrants.some(grant => grant.serverId === source.id)))) active.push(SUBAGENT_MCP_TOOL);
      const selectedSkillIds = new Set(current.skills.map(item => item.id));
      const availableSkills = permissions.skills && selectedSkillIds.size
        ? (await discoverSubagentSkills(agentDir).catch(() => [])).filter(item => selectedSkillIds.has(item.id))
        : [];
      if (availableSkills.length) active.push(SUBAGENT_SKILL_TOOL);
      if (permissions.scripts && resources.some(item => item.kind === "script" && selectedCapability(current, "script", item.id, item.revision)
        && hasCapabilityPrerequisites(current, item, resources))) active.push(SUBAGENT_SCRIPT_TOOL);
      pi.setActiveTools(active);
      const additional = [];
      let bytes = 128 * 1024;
      const globalIds = new Set(availableSkills.map(item => item.id));
      for (const item of resources) {
        if (!permissions.skills || item.kind !== "skill" || globalIds.has(item.id) || !item.root || !item.relative || !hasCapabilityPrerequisites(current, item, resources)
          || !selectedCapability(current, "skill", item.id, item.revision)) continue;
        try {
          const file = capabilityFile(item.root, item.relative, bytes);
          bytes -= file.data.length;
          additional.push(`## Skill: ${item.label}\n${file.data.toString("utf8")}`);
        } catch { /* A missing or oversized resource has no authority in this turn. */ }
      }
      return { systemPrompt: [
        current.systemPrompt, ...additional, ...(permissions.knowledge ? [SUBAGENT_KNOWLEDGE_INSTRUCTIONS] : []), SUBAGENT_PROGRESS_INSTRUCTIONS,
        ...(localTools.length ? [`Local file and command tools enabled for this partner (${localTools.join(", ")}). When the user or task provides a local file path, you may directly inspect, modify, write, or run commands on it within your active tool permissions.`] : []),
        ...(availableSkills.length ? ["Enabled Skills (read the matching Skill using eureka_subagent_skill before applying it):\n" + JSON.stringify(availableSkills.slice(0, 100).map(({ name, description }) => ({ name, description: description.slice(0, 240) })))] : []),
      ].join("\n\n") };
    });
  };
  return { tools: [mcp, scripts, skills], activate };
}
