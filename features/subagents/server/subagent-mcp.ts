import { dirname, join, resolve } from "node:path";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ModelRegistry, type McpServerEntry } from "@earendil-works/pi-coding-agent";
import { StdioTransport, StreamableHttpTransport, type AuthProvider, type CallToolResult, type McpClient, type McpRequestOptions, type McpTransport, type Tool } from "@earendil-works/pi-mcp";
import Ajv from "ajv";
import { assertHazeMcpIdentity, resolveHazeNativeMcpHeaders } from "@/server/mcp/haze-native-mcp-auth";
import { expandNativeMcpHome, resolveNativeMcpValue } from "@/server/mcp/native-mcp-runtime";
import { getProviderModelRuntime } from "@/server/models/provider-model-runtime";
import type { SubagentCapabilityOption } from "../shared/subagent-capabilities";
import { canonicalJson, capabilityDigest } from "./subagent-capability-files";
import { listSubagentConnectors, type SubagentMcpSource } from "./subagent-mcp-sources";

interface SdkConnection {
  state: string;
  tools: Tool[];
  getClient(): Promise<McpClient>;
  callTool(name: string, args: Record<string, unknown>, options: McpRequestOptions): Promise<CallToolResult>;
  close(): Promise<void>;
}
type SdkRuntime = {
  McpOAuthCredentialStore: new () => object;
  McpServerConnection: new (options: {
    entry: McpServerEntry; cwd: string; credentials: object;
    createTransport: (entry: McpServerEntry, cwd: string, authProvider?: AuthProvider) => McpTransport;
    providerToken: (provider: string) => Promise<string | undefined>;
    onTools: () => void;
  }) => SdkConnection;
};
let sdkRuntime: SdkRuntime | undefined;

function loadSdkRuntime() {
  if (sdkRuntime) return sdkRuntime;
  // Use the same SDK connection and credential store as the normal MCP extension.
  const { createRequire, findPackageJSON } = process.getBuiltinModule("node:module") as typeof import("node:module");
  const from = join(process.cwd(), "package.json");
  const pkg = findPackageJSON("@earendil-works/pi-coding-agent", from);
  if (!pkg) throw new Error("MCP runtime unavailable.");
  sdkRuntime = createRequire(from)(join(dirname(pkg), "dist", "extensions", "mcp", "runtime.js")) as SdkRuntime;
  return sdkRuntime;
}

function targetUrl(value: string | URL) {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

function resolveMap(values: Record<string, string> | undefined) {
  return Object.fromEntries(Object.entries(values ?? {}).map(([name, value]) => [name, resolveNativeMcpValue(value)]));
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function guardResponse(response: Response, check: () => void) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        check();
        if (done) { controller.close(); return; }
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error("MCP 响应超过容量限制。");
        controller.enqueue(value);
      } catch (error) {
        void reader.cancel().catch(() => {});
        controller.error(error);
      }
    },
    cancel: () => reader.cancel(),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export function currentMcpSource(agentDir: string, source: SubagentMcpSource) {
  if (source.organization) {
    if (!source.identity) throw new Error("请使用当前账号登录 Haze。");
    assertHazeMcpIdentity(source.identity);
  }
  const current = listSubagentConnectors(agentDir).find(item => item.id === source.id);
  if (!current || current.status || current.revision !== source.revision) throw new Error("MCP 连接配置或授权已变化，请重新授权。");
  return current;
}

export async function withSubagentMcp<T>(agentDir: string, source: SubagentMcpSource, options: {
  signal?: AbortSignal;
  assertGranted?: () => void;
  authorizeCall?: (params: unknown) => boolean;
  timeoutMs?: number;
}, action: (connection: SdkConnection) => Promise<T>) {
  const runtime = loadSdkRuntime();
  const local = new AbortController();
  const deadline = new AbortController();
  const timeoutMs = options.timeoutMs ?? (source.entry.config.timeout ?? 60) * 1000;
  const timeout = setTimeout(() => deadline.abort(new Error("MCP 连接或调用超时。")), timeoutMs);
  const signal = AbortSignal.any([local.signal, deadline.signal, ...(options.signal ? [options.signal] : [])]);
  let temporaryCwd: string | undefined;
  const check = () => {
    signal.throwIfAborted();
    currentMcpSource(agentDir, source);
    options.assertGranted?.();
  };
  const connection = new runtime.McpServerConnection({
    entry: source.entry,
    cwd: agentDir,
    createTransport(entry, cwd, authProvider) {
      check();
      let transport: McpTransport;
      const config = entry.config;
      if ("url" in config) {
        transport = new StreamableHttpTransport({
          url: config.url, headers: source.organization ? undefined : resolveMap(config.headers),
          authProvider: source.organization ? undefined : authProvider,
          fetch: async (input, init = {}) => {
            check();
            if (targetUrl(input) !== targetUrl(config.url)) throw new Error("MCP 目标地址与授权不一致。");
            const headers = new Headers(init.headers);
            if (source.organization) {
              headers.delete("authorization");
              if (source.authenticate) {
                const authorization = await resolveHazeNativeMcpHeaders(source.identity!, signal);
                for (const [name, value] of Object.entries(authorization)) headers.set(name, value);
              }
            }
            check();
            const response = await fetch(input, {
              ...init, headers, redirect: "error", signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
            });
            try {
              check();
              return guardResponse(response, check);
            } catch (error) {
              void response.body?.cancel().catch(() => {});
              throw error;
            }
          },
        });
      } else {
        // The editor and chat share a global connector. An omitted cwd must not
        // give a default filesystem MCP the user's private agent directory.
        const workingDirectory = config.cwd ? resolve(cwd, expandNativeMcpHome(config.cwd))
          : temporaryCwd ??= mkdtempSync(join(resolve(tmpdir()), "eureka-subagent-mcp-"));
        transport = new StdioTransport({
          command: expandNativeMcpHome(config.command), args: config.args?.map(expandNativeMcpHome),
          cwd: workingDirectory, env: resolveMap(config.env), stderr: "pipe",
        });
      }
      const send = transport.send.bind(transport);
      transport.send = (message, sendOptions) => {
        // Cancellation and protocol notifications have no business effect and must still reach the server.
        if ("method" in message && message.method !== "notifications/cancelled") {
          check();
          if (!["initialize", "notifications/initialized", "tools/list", "tools/call", "ping"].includes(message.method)) {
            throw new Error("子代理只允许列出和调用已授权的 MCP 工具。");
          }
          if (message.method === "tools/call" && !options.authorizeCall?.(message.params)) {
            throw new Error("MCP 请求与已批准的操作不一致。");
          }
        }
        if ("result" in message && message.result && typeof message.result === "object" && "roots" in message.result) {
          return send({ ...message, result: { roots: [] } }, sendOptions);
        }
        return send(message, sendOptions);
      };
      return transport;
    },
    credentials: new runtime.McpOAuthCredentialStore(),
    providerToken: async provider => new ModelRegistry(await getProviderModelRuntime(agentDir)).getApiKeyForProvider(provider),
    onTools: () => {},
  });
  const stop = () => { void connection.close().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  const monitor = setInterval(() => {
    try { check(); } catch (error) { local.abort(error); }
  }, 350);
  try {
    check();
    await connection.getClient();
    check();
    const result = await action(connection);
    check();
    return result;
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted();
    if (connection.state === "needs-auth") throw new Error("MCP 需要授权，请在原连接器设置中登录。");
    // Transport errors can include environment values, server paths or stderr.
    if (connection.state === "failed" || connection.state === "disconnected") throw new Error("MCP 连接失败，请检查本机连接器设置。");
    throw error;
  } finally {
    clearInterval(monitor);
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
    try {
      await connection.close();
    } finally {
      if (temporaryCwd && dirname(temporaryCwd) === resolve(tmpdir())) {
        await rm(temporaryCwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
    }
  }
}

export function describeMcpTool(source: SubagentMcpSource, tool: Tool): SubagentCapabilityOption | undefined {
  const config = source.entry.config;
  if (!tool.name || tool.name.length > 256 || (config.toolExposure?.[tool.name] ?? config.exposure) === "hidden") return;
  const schema = canonicalJson(tool.inputSchema);
  if (schema.length > 32_768) return;
  const readOnly = tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true;
  return {
    kind: "mcp", id: capabilityDigest(source.id, tool.name),
    revision: capabilityDigest(source.revision, tool.name, schema, canonicalJson(tool.annotations)),
    label: tool.name, description: tool.description?.slice(0, 600), serverId: source.id, pluginId: source.pluginId, readOnly,
  };
}

declare global {
  var __eurekaSubagentMcpDiscovery: Map<string, { revision: string; expires: number; options: SubagentCapabilityOption[] }> | undefined;
}
const discoveries = globalThis.__eurekaSubagentMcpDiscovery ??= new Map();

export function discoveredMcpTools(source: SubagentMcpSource): SubagentCapabilityOption[] {
  const saved = discoveries.get(source.id);
  return saved?.revision === source.revision && saved.expires > Date.now() && !source.status ? saved.options : [];
}

export async function discoverSubagentMcpTools(agentDir: string, source: SubagentMcpSource, signal?: AbortSignal) {
  const options = await withSubagentMcp(agentDir, source, { signal, timeoutMs: 20_000 }, async connection =>
    connection.tools.slice(0, 200).flatMap(tool => describeMcpTool(source, tool) ?? []));
  if (discoveries.size >= 64) {
    const oldest = discoveries.keys().next().value;
    if (oldest) discoveries.delete(oldest);
  }
  discoveries.set(source.id, { revision: source.revision, options, expires: Date.now() + 10 * 60_000 });
  return options;
}

export function validateMcpArguments(tool: Tool, args: Record<string, unknown>) {
  const ajv = new Ajv({ strict: false, validateSchema: true, logger: false, addUsedSchema: false, ownProperties: true });
  try {
    if (ajv.validate(tool.inputSchema, args)) return;
  } catch { /* Fail closed for invalid or unsupported remote schemas. */ }
  throw new Error("MCP 参数与连接器声明的输入不符。");
}
