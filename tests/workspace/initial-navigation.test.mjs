import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("../../features/workspace/shared/initial-navigation.ts");
}

test("uses cwd instead of session when both parameters are present", async () => {
  const { getInitialNavigation } = await loadSubject();
  const result = getInitialNavigation(new URLSearchParams({
    cwd: " /work/project ",
    session: "saved-session",
  }));

  assert.deepEqual(result, {
    requestedCwd: "/work/project",
    sessionId: null,
  });
});

test("restores session when cwd is absent", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ session: "saved-session" })),
    { requestedCwd: null, sessionId: "saved-session" },
  );
});

test("treats an empty cwd as absent", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams({ cwd: "  ", session: "saved-session" })),
    { requestedCwd: null, sessionId: "saved-session" },
  );
});

test("preserves a URL-encoded Windows path", async () => {
  const { getInitialNavigation } = await loadSubject();

  assert.deepEqual(
    getInitialNavigation(new URLSearchParams("cwd=C%3A%5CProjects%5Cpi-web")),
    { requestedCwd: "C:\\Projects\\pi-web", sessionId: null },
  );
});

test("restores a subagent workspace without losing the main session selection", async () => {
  const { getInitialNavigation } = await loadSubject();
  const subagentId = "d3db9684-67fd-407f-ae81-56d032892ab6";
  assert.deepEqual(getInitialNavigation(new URLSearchParams({ subagent: subagentId, session: "saved-session" })), {
    requestedCwd: null,
    sessionId: "saved-session",
    subagentId,
  });
  assert.equal(getInitialNavigation(new URLSearchParams({ subagent: "invalid" })).subagentId, undefined);
});
