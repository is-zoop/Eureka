import type { CallToolResult } from "@earendil-works/pi-mcp";
import type { ScheduledRunReason, SubagentScheduleInput } from "../shared/subagent-schedule";

export function needsScheduledAtlasData(input: SubagentScheduleInput, hasAtlas: boolean) {
  if (input.mode !== "task") return false;
  const task = `${input.name}\n${input.instructions}`;
  return /\batlas\b/i.test(task) || (hasAtlas
    && /查询|拉取|读取|获取|问数|\b(?:query|fetch|retrieve|pull)\b/i.test(task)
    && /数据|实数|指标|销售|营收|退款|\b(?:data|metrics?|sales|figures|revenue)\b/i.test(task));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function readAtlasPayload(response?: CallToolResult) {
  if (!response || response.isError) return undefined;
  const structured = record(response.structuredContent);
  if (structured && ("data" in structured || "error" in structured)) return structured;
  const block = response.content.find(item => item.type === "text");
  if (block?.type !== "text") return undefined;
  try { return record(JSON.parse(block.text)); } catch { return undefined; }
}

function hasMetricValues(result: Record<string, unknown>, metrics: readonly string[]) {
  if (!Array.isArray(result.rows) || !Array.isArray(result.columns)) return false;
  const numericTypes = /^(?:DECIMAL|INTEGER|FLOAT|DOUBLE|NUMBER|NUMERIC|BIGINT)$/i;
  const indices = result.columns.flatMap((value, index) => {
    const column = record(value);
    if (!column) return [];
    return (metrics.length ? metrics.includes(String(column.id)) : numericTypes.test(String(column.type))) ? [index] : [];
  });
  return result.rows.some(row => Array.isArray(row) && indices.some(index => {
    const cell = row[index];
    return (typeof cell === "number" && Number.isFinite(cell)) || (typeof cell === "string" && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(cell));
  }));
}

type AtlasOutcome = ScheduledRunReason | "verified";

export function trackScheduledAtlasData(required: boolean) {
  const queries = new Map<string, { metrics: string[]; outcome: AtlasOutcome }>();
  let preparationFailed = false;
  let submissionFailed = false;
  let accessDenied = false;

  return {
    observe(name: string, args: Record<string, unknown>, response?: CallToolResult, permissionDenied = false) {
      if (name !== "create_query_session" && name !== "get_query_session" && name !== "query_data" && name !== "get_query_result") return;
      if (permissionDenied) { accessDenied = true; return; }
      const payload = readAtlasPayload(response);
      const data = !payload?.error ? record(payload?.data) : undefined;
      if (name === "create_query_session" || name === "get_query_session") {
        preparationFailed = typeof data?.session_id !== "string" || data.scope_valid === false;
        return;
      }
      if (name === "query_data") {
        if (typeof data?.id !== "string") { submissionFailed = true; return; }
        const metrics = Array.isArray(args.metric_ids) ? args.metric_ids.filter(id => typeof id === "string") : [];
        queries.set(data.id, { metrics, outcome: "atlasPending" });
      }
      const id = name === "query_data" ? data?.id : args.query_id;
      const query = typeof id === "string" ? queries.get(id) : undefined;
      if (!query || query.outcome === "verified") return;
      if (!data || data.id !== id || data.error) query.outcome = "atlasQueryFailed";
      else if (data.status === "SUCCEEDED") {
        const result = record(data.result);
        query.outcome = result && Array.isArray(result.rows) && Array.isArray(result.columns)
          ? hasMetricValues(result, query.metrics) ? "verified" : "atlasEmpty"
          : "atlasUnverified";
      } else if (["QUEUED", "PENDING", "RUNNING"].includes(String(data.status))) query.outcome = "atlasPending";
      else query.outcome = "atlasQueryFailed";
    },
    failure(): ScheduledRunReason | undefined {
      const outcomes = [...queries.values()].map(query => query.outcome);
      if (outcomes.includes("verified")) return;
      if (accessDenied) return "atlasUnavailable";
      if (outcomes.includes("atlasPending")) return "atlasPending";
      if (submissionFailed || outcomes.includes("atlasQueryFailed")) return "atlasQueryFailed";
      if (outcomes.includes("atlasUnverified")) return "atlasUnverified";
      if (outcomes.includes("atlasEmpty")) return "atlasEmpty";
      if (preparationFailed) return "atlasSession";
      if (required) return "atlasNotQueried";
    },
  };
}
