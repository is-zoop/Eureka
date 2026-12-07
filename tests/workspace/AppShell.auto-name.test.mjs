import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("../../features/workspace/ui/AppShell.tsx", import.meta.url), "utf8");
const agent = fs.readFileSync(new URL("../../features/chat/client/useAgentSession.ts", import.meta.url), "utf8");
const naming = fs.readFileSync(new URL("../../features/sessions/client/useSessionAutoName.ts", import.meta.url), "utf8");

test("压缩后的会话仍可根据持久化消息数生成标题", () => {
  assert.match(
    source,
    /\(sessionStats\?\.userMessages \?\? 0\) > 0 \|\| selectedSession\.messageCount > 0/,
  );
});

test("尚未落盘的会话不会触发依赖 JSONL 的自动命名", () => {
  assert.match(
    source,
    /const disabled = !selectedSession \|\| selectedSession\.transient \|\| !hasMessages/,
  );
});

test("会话落盘后会用服务端记录清除临时状态", () => {
  assert.match(source, /\.\.\.prev,\s*\.\.\.full,\s*transient: full\.transient \?\? false/);
  assert.match(source, /if \(selectedSession\) hydrateSelectedSession\(selectedSession\.id\)/);
});

test("首条消息发出时标题栏先显示本地临时标题", () => {
  const submit = agent.slice(agent.indexOf("  const handleSend = useCallback"), agent.indexOf("  const executeBash = useCallback"));
  assert.match(submit, /onNewSessionFirstMessage\?\.\(newSessionDraftKey, wireMessage\)[\s\S]*?await ensureNewSession\(\)/);
  assert.match(submit, /if \(!definitivelyRejected && sentSessionId\)[\s\S]*?onNewSessionFirstMessage\?\.\(newSessionDraftKey, null\)/);
  assert.match(source, /pendingSessionTitle\?\.draftKey === newSessionDraftKey/);
  assert.match(source, /if \(!mobile && \(!showChat \|\| sessionTitle === null\)\) return null/);
});

test("新任务发送前隐藏整条标题栏，并保留侧栏入口", () => {
  assert.match(source, /mainView === "chat" && sessionTitle !== null && \(\s*<div ref=\{topBarRef\}/);
  assert.match(source, /mainView === "chat" && sessionTitle === null && sidebarOpenButton && \(/);
});

test("新任务确认后在后台自动命名，加载会话记录时保留已返回的标题", () => {
  assert.match(agent, /automation\.accepted\(sid\);\s*if \(!subagentTarget\) promoteNewSession\(1, wireMessage, "", true\)/);
  assert.match(source, /if \(generateTitle\) void handleAutoName\(session\.id, \{ initial: true \}\)/);
  assert.match(source, /name: full\.name \?\? prev\.name/);
  assert.match(naming, /onTitle\(sessionId, body\.title\.trim\(\)\);\s*if \(initial\) return;/);
});
