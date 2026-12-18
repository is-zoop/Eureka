import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { isScheduleId, SCHEDULE_SUMMARY_LIMIT, SCHEDULE_TEXT_LIMIT,
  type ScheduleDraft, type ScheduledRun, type ScheduledRunReason, type SubagentSchedule,
  type SubagentScheduleInput, type SubagentScheduleView } from "../shared/subagent-schedule";
import { claimScheduleChat, assertScheduleOwner, readScheduleChatOwner, subagentScheduleDirectory } from "./subagent-schedule-owner";
import { needsScheduledAtlasData } from "./subagent-schedule-atlas";
import { nextSubagentScheduleAt, scheduleTimeZone } from "./subagent-schedule-time";
import { SubagentError } from "./subagent-store";

const MAX_PLANS = 50;
const MAX_DRAFTS = 40;
const MAX_RUNS = 20;
const MAX_REGISTRY_BYTES = 9 * 1024 * 1024;
const DRAFT_LIFETIME = 7 * 24 * 60 * 60_000;
const MISSED_WINDOW = 60_000;
const SCHEDULE_RUN_TIMEOUT = 2 * 60_000;
const ATLAS_RUN_TIMEOUT = 5 * 60_000;

interface StoredDraft extends ScheduleDraft {
  owner: string;
  botId: string;
  sessionId: string;
  expiresAt: number;
}

interface StoredSchedule extends SubagentSchedule {
  owner: string;
  botId: string;
}

interface Registry {
  version: 1;
  drafts: StoredDraft[];
  plans: StoredSchedule[];
}

export interface ScheduleClaim {
  task: StoredSchedule;
  run: ScheduledRun;
}

export function scheduleRunTimeout({ input }: Pick<StoredSchedule, "input">) {
  return needsScheduledAtlasData(input, true) ? ATLAS_RUN_TIMEOUT : SCHEDULE_RUN_TIMEOUT;
}

function registryPath(agentDir: string, create = false) {
  return join(subagentScheduleDirectory(agentDir, create), "registry.json");
}

function readRegistry(agentDir: string): Registry {
  const path = registryPath(agentDir);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { version: 1, drafts: [], plans: [] };
  if (!stat.isFile() || stat.size > MAX_REGISTRY_BYTES) throw new SubagentError("storageError", 500);
  const registry = JSON.parse(readFileSync(path, "utf8")) as Registry;
  if (registry.version !== 1 || !Array.isArray(registry.drafts) || !Array.isArray(registry.plans)
    || registry.drafts.length > MAX_DRAFTS || registry.plans.length > MAX_PLANS) throw new SubagentError("storageError", 500);
  return registry;
}

async function mutate<T>(agentDir: string, action: (registry: Registry, pruned: string[]) => T): Promise<T> {
  const path = registryPath(agentDir, true);
  const release = await lockfile.lock(path, { realpath: false, retries: { retries: 8, minTimeout: 20, maxTimeout: 200 } });
  try {
    const registry = readRegistry(agentDir);
    const before = JSON.stringify(registry);
    const pruned: string[] = [];
    const result = action(registry, pruned);
    const data = JSON.stringify(registry);
    if (Buffer.byteLength(data) > MAX_REGISTRY_BYTES) throw new SubagentError("scheduleLimit", 409);
    if (data !== before) writePrivateFileAtomicSync(path, data);
    for (const id of pruned) {
      try { unlinkSync(resultPath(agentDir, id)); } catch { /* A private report may already have been removed. */ }
    }
    return result;
  } finally {
    await release();
  }
}

function resultPath(agentDir: string, id: string, create = false) {
  if (!isScheduleId(id)) throw new SubagentError("notFound", 404);
  const directory = join(subagentScheduleDirectory(agentDir, create), "results");
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new SubagentError("storageError", 500);
  return join(directory, id + ".md");
}

function publicTask({ id, sessionId, input, enabled, nextAt, timeZone, revision, runs }: StoredSchedule): SubagentSchedule {
  return { id, sessionId, input, enabled, nextAt, timeZone, revision, runs };
}

export function listSubagentSchedules(agentDir: string, botId: string, owner: string): SubagentScheduleView {
  assertScheduleOwner(owner);
  const tasks = readRegistry(agentDir).plans.filter(task => task.botId === botId && task.owner === owner).map(publicTask);
  return { tasks, confirmedDrafts: Object.fromEntries(tasks.map(task => [task.id, task.id])) };
}

export function scheduledChatRuns(agentDir: string, botId: string, sessionId: string, owner: string) {
  return listSubagentSchedules(agentDir, botId, owner).tasks
    .filter(task => task.sessionId === sessionId).flatMap(task => task.runs);
}

export function readScheduledReport(agentDir: string, botId: string, sessionId: string, owner: string, runId: string) {
  const run = scheduledChatRuns(agentDir, botId, sessionId, owner).find(item => item.id === runId && item.status === "completed");
  if (!run) throw new SubagentError("notFound", 404);
  if (!run.hasFullText) return run.summary ?? "";
  const path = resultPath(agentDir, run.id);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > SCHEDULE_TEXT_LIMIT * 4) throw new SubagentError("notFound", 404);
  const report = readFileSync(path, "utf8");
  assertScheduleOwner(owner);
  return report;
}

export async function createScheduleDraft(agentDir: string, botId: string, sessionId: string, owner: string,
  input: SubagentScheduleInput, now = Date.now()): Promise<ScheduleDraft> {
  if (!isScheduleId(sessionId)) throw new SubagentError("scheduleInvalid", 400);
  const nextAt = nextSubagentScheduleAt(input, now);
  if (!nextAt) throw new SubagentError("schedulePast", 400);
  const draft: ScheduleDraft = { id: randomUUID(), input, nextAt, timeZone: scheduleTimeZone() };
  return mutate(agentDir, registry => {
    assertScheduleOwner(owner);
    const binding = readScheduleChatOwner(agentDir, sessionId);
    if (binding && binding !== owner) throw new SubagentError("scheduleIdentity", 403);
    registry.drafts = registry.drafts.filter(item => item.expiresAt > now).slice(0, MAX_DRAFTS - 1);
    registry.drafts.unshift({ ...draft, botId, sessionId, owner, expiresAt: now + DRAFT_LIFETIME });
    return draft;
  });
}

export function confirmSubagentSchedule(agentDir: string, botId: string, sessionId: string, owner: string, draftId: string,
  input: SubagentScheduleInput, now = Date.now()) {
  return mutate(agentDir, registry => {
    assertScheduleOwner(owner);
    const previous = registry.plans.find(item => item.id === draftId && item.owner === owner
      && item.botId === botId && item.sessionId === sessionId);
    if (previous) return publicTask(previous);
    const draft = registry.drafts.find(item => item.id === draftId && item.owner === owner
      && item.botId === botId && item.sessionId === sessionId && item.expiresAt > now);
    if (!draft) throw new SubagentError("scheduleDraftExpired", 409);
    if (draft.timeZone !== scheduleTimeZone()) throw new SubagentError("scheduleTimeZoneChanged", 409);
    if (registry.plans.length >= MAX_PLANS) throw new SubagentError("scheduleLimit", 409);
    const nextAt = nextSubagentScheduleAt(input, now);
    if (!nextAt) throw new SubagentError("schedulePast", 400);
    claimScheduleChat(agentDir, sessionId, owner);
    const plan: StoredSchedule = { id: draft.id, botId, sessionId, owner, input, enabled: true,
      nextAt, timeZone: draft.timeZone, revision: 1, runs: [] };
    registry.drafts = registry.drafts.filter(item => item !== draft);
    registry.plans.unshift(plan);
    return publicTask(plan);
  });
}

function getTask(registry: Registry, botId: string, owner: string, id: string, revision: number) {
  const task = registry.plans.find(item => item.id === id && item.botId === botId && item.owner === owner);
  if (!task) throw new SubagentError("notFound", 404);
  if (task.revision !== revision) throw new SubagentError("editConflict", 409);
  if (task.runs.some(run => run.status === "running")) throw new SubagentError("scheduleBusy", 409);
  return task;
}

export function changeSubagentSchedule(agentDir: string, botId: string, owner: string, id: string, revision: number,
  action: "edit" | "pause" | "resume", input: SubagentScheduleInput | undefined, now = Date.now()) {
  return mutate(agentDir, registry => {
    assertScheduleOwner(owner);
    const task = getTask(registry, botId, owner, id, revision);
    if (action === "pause") {
      task.enabled = false;
      task.nextAt = null;
    } else {
      if (input) task.input = input;
      const nextAt = nextSubagentScheduleAt(task.input, now);
      if (!nextAt) throw new SubagentError("schedulePast", 400);
      task.enabled = action === "resume" || task.enabled || Boolean(task.input.repeat === "once" && input);
      task.nextAt = task.enabled ? nextAt : null;
      task.timeZone = scheduleTimeZone();
    }
    task.revision++;
    return publicTask(task);
  });
}

function pushRun(task: StoredSchedule, timestamp: string, trigger: ScheduledRun["trigger"], pruned: string[],
  status: ScheduledRun["status"] = "running", reason?: ScheduledRunReason, now = Date.now()) {
  const run: ScheduledRun = { id: randomUUID(), taskId: task.id, name: task.input.name, trigger, status, at: timestamp,
    ...(reason ? { reason, finishedAt: new Date(now).toISOString() } : {}) };
  task.runs.unshift(run);
  for (const old of task.runs.splice(MAX_RUNS)) if (old.hasFullText) pruned.push(old.id);
  task.revision++;
  return run;
}

export async function claimDuePartnerSchedules(agentDir: string, now: number, offline: boolean, maxActive = 2): Promise<ScheduleClaim[]> {
  if (!lstatSync(registryPath(agentDir), { throwIfNoEntry: false })) return [];
  return mutate(agentDir, (registry, pruned) => {
    const timestamp = new Date(now).toISOString();
    const active = new Set<string>();
    for (const task of registry.plans) {
      for (const run of task.runs) {
        if (run.status !== "running") continue;
        if (Date.parse(run.at) + scheduleRunTimeout(task) + MISSED_WINDOW > now) {
          active.add(task.botId);
          continue;
        }
        run.status = "interrupted";
        run.finishedAt = timestamp;
        task.revision++;
      }
    }
    const claims: ScheduleClaim[] = [];
    const due = registry.plans.filter(task => task.enabled && task.nextAt && Date.parse(task.nextAt) <= now)
      .sort((a, b) => a.nextAt!.localeCompare(b.nextAt!));
    for (const task of due) {
      const at = task.nextAt!;
      const expired = offline || now - Date.parse(at) > MISSED_WINDOW;
      const changedZone = task.timeZone !== scheduleTimeZone();
      const busy = active.has(task.botId) || active.size >= maxActive;
      if (!expired && !changedZone && busy) continue;
      task.nextAt = changedZone ? null : nextSubagentScheduleAt(task.input, now);
      if (!task.nextAt) task.enabled = false;
      if (changedZone || expired) {
        pushRun(task, at, "scheduled", pruned, changedZone ? "blocked" : "missed", changedZone ? "settings" : busy && !offline ? "busy" : "offline", now);
      } else {
        const run = pushRun(task, at, "scheduled", pruned);
        active.add(task.botId);
        claims.push({ task: structuredClone(task), run });
      }
    }
    return claims;
  });
}

export function claimManualPartnerSchedule(agentDir: string, botId: string, owner: string, id: string, revision: number, now = Date.now()) {
  return mutate(agentDir, (registry, pruned): ScheduleClaim => {
    assertScheduleOwner(owner);
    const task = getTask(registry, botId, owner, id, revision);
    const active = registry.plans.filter(item => item.runs.some(run => run.status === "running"));
    if (active.length >= 2 || active.some(item => item.botId === botId)) throw new SubagentError("scheduleBusy", 409);
    const run = pushRun(task, new Date(now).toISOString(), "manual", pruned);
    return { task, run };
  });
}

function makeSummary(text: string) {
  if (text.length <= SCHEDULE_SUMMARY_LIMIT) return text;
  const first = text.split(/\n\s*\n/).filter(block => block.trim() && !/^(\s*\||\s*\x60{3}|\s*~~~)/.test(block));
  const introduction = first[0]?.trim() ?? text;
  const next = first[1]?.trim();
  return [introduction, next].filter(Boolean).join("\n\n").slice(0, SCHEDULE_SUMMARY_LIMIT).trimEnd() + "…";
}

export function finishPartnerSchedule(agentDir: string, claim: ScheduleClaim,
  outcome: { text: string; assertCurrent: () => void } | { status: "blocked" | "failed"; reason: ScheduledRunReason },
  now = Date.now()) {
  return mutate(agentDir, registry => {
    const task = registry.plans.find(item => item.id === claim.task.id);
    const run = task?.runs.find(item => item.id === claim.run.id && item.status === "running");
    if (!task || !run) return;
    if ("text" in outcome) {
      outcome.assertCurrent();
      const text = outcome.text.trim();
      if (!text || text.length > SCHEDULE_TEXT_LIMIT) throw new SubagentError("scheduleInvalid", 400);
      run.summary = makeSummary(text);
      if (text.length > SCHEDULE_SUMMARY_LIMIT) {
        writePrivateFileAtomicSync(resultPath(agentDir, run.id, true), text);
        run.hasFullText = true;
      }
      outcome.assertCurrent();
      run.status = "completed";
    } else {
      run.status = outcome.status;
      run.reason = outcome.reason;
      if (outcome.status === "blocked") {
        task.enabled = false;
        task.nextAt = null;
      }
    }
    run.finishedAt = new Date(now).toISOString();
    task.revision++;
  });
}
