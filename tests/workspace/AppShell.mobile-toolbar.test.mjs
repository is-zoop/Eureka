import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../features/workspace/ui/AppShell.tsx", import.meta.url), "utf8");

test("uses a compact mobile toolbar with a floating six-action layer", () => {
  assert.match(source, /data-mobile-toolbar="true"[\s\S]*?flex: 1,[\s\S]*?minWidth: 0/);
  assert.match(
    source,
    /data-mobile-toolbar-actions="true"[\s\S]*?position: "absolute"[\s\S]*?right: 0,[\s\S]*?left: TOP_BAR_ICON_BUTTON_SIZE/,
  );

  for (const action of ["history", "name", "branches", "system", "theme", "language"]) {
    assert.match(source, new RegExp(`data-mobile-toolbar-action=(?:\\{mobile \\? )?"${action}"`));
  }
});

test("keeps covered file controls out of interaction and focus", () => {
  assert.match(source, /const covered = mobile && mobileToolbarMoreOpen;/);
  assert.match(source, /disabled=\{covered\}[\s\S]*?tabIndex=\{covered \? -1 : undefined\}/);
  assert.match(source, /data-mobile-toolbar-file=\{mobile \? "true" : undefined\}[\s\S]*?visibility: covered \? "hidden" : "visible"/);
  assert.match(source, /aria-hidden=\{covered \? true : undefined\}/);
});

test("closes the mobile action layer on outside click, Escape, and session changes", () => {
  assert.match(source, /event\.composedPath\(\)\.includes\(toolbar\)/);
  assert.match(source, /document\.addEventListener\("pointerdown", handlePointerDown, true\)/);
  assert.match(source, /event\.key !== "Escape"[\s\S]*?setMobileToolbarMoreOpen\(false\)/);
  assert.match(source, /\}, \[isMobile, selectedSession\?\.id, newSessionDraftId\]\);/);
});

test("keeps the mobile action layer open after using an expanded action", () => {
  const toggleTopPanel = source.match(/const toggleTopPanel = useCallback\([\s\S]*?\n  \}, \[isMobile\]\);/)?.[0];
  const themeHandler = source.match(/const renderThemeButton =[\s\S]*?onClick=\{\(event\) => \{[\s\S]*?toggleTheme\([\s\S]*?\n      \}\}/)?.[0];
  const historyHandler = source.match(/onClick=\{\(\) => \{[\s\S]*?handleViewFullHistory\(\);[\s\S]*?\n          \}\}/)?.[0];
  const autoNameHandler = source.match(/onClick=\{\(\) => \{[\s\S]*?void handleAutoName\(\);[\s\S]*?\n              \}\}/)?.[0];

  for (const handler of [toggleTopPanel, themeHandler, historyHandler, autoNameHandler]) {
    assert.ok(handler);
    assert.doesNotMatch(handler, /setMobileToolbarMoreOpen\(false\)/);
    assert.match(handler, /setMobileToolbarMoreOpen\(true\)/);
  }

  assert.match(source, /toggleTopPanel\("branches", true\)/);
  assert.match(source, /handleSystemPromptToggle\(mobile\)/);
  assert.match(source, /toggleTopPanel\("language", mobile\)/);
});

test("context inspection belongs to the composer rather than a second top-bar panel", async () => {
  const input = await readFile(new URL("../../features/chat/ui/ChatInput.tsx", import.meta.url), "utf8");
  const chat = await readFile(new URL("../../features/chat/ui/ChatWindow.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /renderSessionStatsButton|session-info-popover/);
  assert.match(input, /data-composer-actions[\s\S]*?\{contextControl\}/);
  assert.match(chat, /onSessionStatsPanelOpen: openContextPanel/);
});

test("keeps the file toggle in toolbar flow", () => {
  assert.doesNotMatch(source, /data-mobile-trust-banner/);
  assert.doesNotMatch(source, /File panel toggle — always visible at top-right/);
  assert.doesNotMatch(source, /position: "fixed", top: "env\(safe-area-inset-top\)"/);
});

test("project switching dismisses the previous warning and waits for the current directory's status", () => {
  assert.match(source, /const projectTrust = projectTrustResult\?\.cwd === projectTrustCwd \? projectTrustResult\.status : null;/);
  assert.match(source, /const projectRestricted = projectTrust\?\.requiresTrust === true && !projectTrust\.trusted;/);
  assert.match(source, /const showProjectTrustWarning = mainView === "chat" && showChat && projectRestricted;/);
  assert.match(source, /useLayoutEffect\(\(\) => \{\s*if \(!showProjectTrustWarning\) return;\s*const id = notify\(\{[\s\S]*?type: "warning",[\s\S]*?onClick: openProjectTrustDialog[\s\S]*?return \(\) => dismiss\(id\);\s*\}, \[showProjectTrustWarning, restrictedModeLabel, openProjectTrustDialog\]\);/);
  assert.match(source, /const projectTrustDialogOpen = projectTrustCwd !== null && projectTrustDialogCwd === projectTrustCwd;/);
});

test("a late trust lookup or confirmation cannot update the next project", () => {
  assert.match(source, /response\.json\(\)[\s\S]*?if \(!controller\.signal\.aborted\) setProjectTrustResult\(\{ cwd: projectTrustCwd, status: data \}\);/);
  assert.match(source, /return \(\) => \{\s*controller\.abort\(\);\s*projectTrustControllerRef\.current = null;\s*\};\s*\}, \[projectTrustCwd\]\);/);
  assert.match(source, /const signal = projectTrustControllerRef\.current\?\.signal;[\s\S]*?method: "POST",[\s\S]*?signal,\s*\}\);[\s\S]*?if \(signal\.aborted\) return;[\s\S]*?setProjectTrustResult\(\{ cwd: projectTrustCwd, status: data \}\);/);
});
