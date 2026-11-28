import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { ArchivePageCheck, ArchivePageTarget, RecordedExchange } from "../shared/recording-archive";
import type { RecordedStep, ReplayInput } from "../shared/recording-replay";
import { issueArchiveTicket, revokeRecordingApiTicket } from "./recording-api-replay";
import { responseValue } from "./recording-archive-replay";
import { archiveBody, archiveExchange, archiveIndex, archiveRequest, archiveSteps, completeArchive, createArchiveDraft, markArchiveReplay, parsedArchiveBody, recordingPage } from "./recording-archive-store";
import type { recordingReplayClient } from "./recording-replay-client";

type Manager = Pick<SessionManager, "getSessionId" | "getBranch">;
type Client = NonNullable<ReturnType<typeof recordingReplayClient>>;
export type ArchivePageRecipe = {
  sourceId: string;
  startUrl: string;
  steps: RecordedStep[];
  targetRequest: number;
  target: ArchivePageTarget;
  responseCheck?: ArchivePageCheck;
};

export function recordedPageTarget(exchange: RecordedExchange): ArchivePageTarget {
  const url = new URL(recordingPage(exchange.url));
  return { method: exchange.method, url: `${url.origin}${url.pathname}` };
}

export function replayPageSteps(steps: RecordedStep[]) {
  return steps.map(({ kind, label, path, locator }) => ({ kind, label, path, ...(kind === "navigate" ? {} : { locator }) }));
}

async function findPageResponse(directory: string, recipe: ArchivePageRecipe, expected: string | boolean | undefined, signal?: AbortSignal) {
  let issue = "网页步骤已执行，未观察到目标请求返回。";
  const firstAction = (await archiveSteps(directory))[0]?.offsetMs ?? 0;
  for (const index of (await archiveIndex(directory)).reverse()) {
    signal?.throwIfAborted();
    const request = await archiveRequest(directory, index);
    if (request.offsetMs < firstAction) continue;
    let target: ArchivePageTarget;
    try { target = recordedPageTarget(request); } catch { continue; }
    if (target.method !== recipe.target.method || target.url !== recipe.target.url) continue;
    const exchange = await archiveExchange(directory, index);
    if (!exchange.status || exchange.status < 200 || exchange.status >= 300) {
      issue = exchange.status ? `目标请求返回 HTTP ${exchange.status}。` : exchange.responseIssue ?? "目标请求尚未响应。";
      continue;
    }
    const body = await archiveBody(directory, index, "response");
    if (!body) {
      issue = exchange.responseIssue ?? "目标响应的正文未保存。";
      continue;
    }
    if (recipe.responseCheck) {
      const actual = responseValue(parsedArchiveBody(body), recipe.responseCheck.path);
      if ((typeof actual !== "string" && typeof actual !== "number" && typeof actual !== "boolean") || String(actual) !== String(expected)) {
        issue = "目标响应和本次输入不匹配。";
        continue;
      }
    }
    return { index };
  }
  return { issue };
}

export async function executeArchivePage(
  manager: Manager, recipe: ArchivePageRecipe, inputs: ReplayInput[], client: Client, signal?: AbortSignal, approved = false,
) {
  if (!client.browser || !client.archiveSaved || !client.claim()) return { error: "当前轮无法使用桌面网页回放。" };
  const expected = inputs.find(input => input.step === recipe.responseCheck?.step)?.value;
  if (recipe.responseCheck && expected === undefined) return { error: "验证目标响应需要对应的网页输入。" };
  if (!approved && !await client.confirmReadonly(
    [`网页步骤将由侧栏执行，预期读取 ${recipe.target.method} ${recipe.target.url}。`,
      ...recipe.steps.map((step, index) => `${index + 1}. ${step.label}`), "请确认以上步骤只读取数据。"].join("\n"), signal,
  )) return { error: "本次网页查询未获确认。" };
  signal?.throwIfAborted();
  const draft = await createArchiveDraft(manager, recipe.startUrl, false);
  await markArchiveReplay(draft);
  let issue: string | undefined;
  let requestIndex: number | undefined;
  let stepCount: number | undefined;
  const steps = replayPageSteps(recipe.steps);
  try {
    const capture = await issueArchiveTicket(draft.browserId, "page-replay", {
      directory: draft.path, page: draft.startUrl, target: recipe.target, plan: { startUrl: draft.startUrl, steps }, inputs,
    });
    try {
      const outcome = await client.browser({ browserAction: "page", browserId: draft.browserId, page: draft.startUrl, steps, inputs, capture }, signal);
      if ("error" in outcome) issue = outcome.error;
      else {
        stepCount = outcome.stepCount;
        const match = await findPageResponse(draft.path, recipe, expected, signal);
        requestIndex = match.index;
        issue = match.issue;
      }
    } finally { revokeRecordingApiTicket(capture.ticket); }
  } catch (error) {
    issue = signal?.aborted ? "本次网页回放已取消。" : error instanceof Error ? error.message : "网页回放未完成。";
  }
  await completeArchive(manager, draft, { status: "replay", count: 0, sourceId: recipe.sourceId, ...(issue ? { issue } : {}),
    ...(requestIndex === undefined ? {} : { pageReplay: { targetRequest: recipe.targetRequest, requestIndex,
      inputSteps: inputs.map(input => input.step), responseCheck: recipe.responseCheck } }) });
  await client.archiveSaved(draft.id, issue ? `${issue} 已保存本次记录。` : "本次网页回放与目标响应已保存。",
    { id: recipe.sourceId, requestIndex: recipe.targetRequest }, Boolean(issue));
  return { recordingId: draft.id, stepCount, requestIndex, ...(issue ? { error: issue } : { message: "使用读取工具查看本次网页查询的目标响应。" }) };
}
