import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../features/workspace/ui/AppShell.tsx", import.meta.url), "utf8");
const fileViewer = await readFile(new URL("../../features/files/ui/FileViewer.tsx", import.meta.url), "utf8");

function fileContentBlock() {
  const start = source.indexOf("{/* Only the active viewer");
  const end = source.indexOf("{projectTrustDialogOpen && projectTrustCwd", start);
  assert.notEqual(start, -1, "file content comment not found");
  assert.notEqual(end, -1, "end of file content block not found");
  return source.slice(start, end);
}

test("only the active file tab mounts a FileViewer", () => {
  const block = fileContentBlock();
  assert.match(block, /activeFileTab \? \(/);
  assert.doesNotMatch(block, /fileTabs\.map\(/);
  assert.equal(block.match(/<FileViewer/g)?.length, 1);
});

test("recordings open as their own tabs in the right file panel", () => {
  assert.match(source, /onPreviewRecording=\{handlePreviewRecording\}/);
  assert.match(source, /const id = `recording:\$\{recording\.sessionId\}:\$\{recording\.recordingId\}`/);
  assert.match(source, /tabs\.some\(tab => tab\.id === id\) \? tabs : \[\.\.\.tabs, \{ id, label, recording \}\]/);
  assert.match(fileContentBlock(), /<FileViewer[\s\S]*?recording=\{activeFileTab\.recording\}/);
  assert.match(fileViewer, /recordingFileUrl\(recording\)/);
  assert.match(fileViewer, /JSON\.stringify\(JSON\.parse\(json\), null, 2\), language: "json"/);
  assert.doesNotMatch(fileViewer, /chat\.recordingDownload/);
  assert.match(source, /const homeNativeBrowser = automationBrowserOpen && \(\s*mainView === "chat"\s*\? \(chatNativeBrowser/);
});

test("the active viewer restores tab state and saves it with a revision", () => {
  const block = fileContentBlock();
  assert.match(block, /key=\{`\$\{activeFileTab\.id\}:\$\{activeFileTab\.viewerRevision \?\? 0\}`\}/);
  assert.match(block, /initialState=\{activeFileTab\.viewerState\}/);
  assert.match(block, /handleFileViewerStateChange\(\s*activeFileTab\.id,\s*activeFileTab\.viewerRevision \?\? 0,/);
});

test("closing the file panel pauses the active viewer watcher", () => {
  assert.match(fileContentBlock(), /watchEnabled=\{rightPanelOpen\}/);
});
