import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  ExtensionStatusBar,
  formatExtensionStatusLine,
  sanitizeExtensionStatusText,
} = await jiti.import("../../features/chat/ui/ExtensionStatusBar.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { McpStatusDetails } = await jiti.import("../../features/extensions/ui/McpStatusPopover.tsx");

function renderStatusBar(props) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionStatusBar, props),
    ),
  );
}

test("sorts status text by hidden key like the Pi CLI footer", () => {
  const statuses = [
    { key: "20-memory", text: "memory" },
    { key: "90-notify", text: "notify" },
    { key: "10-permissions", text: "permissions" },
    { key: "05-ponytail", text: "ponytail" },
  ];

  assert.equal(
    formatExtensionStatusLine(statuses),
    "ponytail permissions memory notify",
  );
});

test("sanitizes status text for a single-line display", () => {
  assert.equal(
    sanitizeExtensionStatusText("  first\tsecond \r\n third  "),
    "first second third",
  );
});

test("renders a single status line without identifier keys", () => {
  const html = renderStatusBar({
    statuses: [
      { key: "20-memory", text: "\x1b[32mmemory\x1b[0m" },
      { key: "05-ponytail", text: "ponytail" },
    ],
  });

  assert.match(html, /aria-label="ponytail memory"/);
  assert.match(html, /extension-status-shelf/);
  assert.match(html, /extension-status-line/);
  assert.match(html, /extension-status-text/);
  assert.match(html, />ponytail <\/span>/);
  assert.match(html, />memory</);
  assert.doesNotMatch(html, /05-ponytail|20-memory/);
});

test("renders widgets and status text in one footer", () => {
  const html = renderStatusBar({
    statuses: [{ key: "status", text: "connected" }],
    widgets: [{
      key: "usage",
      lines: ["42%"],
      placement: "aboveEditor",
    }],
  });

  assert.match(html, /extension-status-shelf has-widgets has-status/);
  assert.match(html, /extension-widget-triggers/);
  assert.match(html, /usage/);
  assert.match(html, /connected/);
});

test("filters legacy MCP status from the footer while preserving other extension text", () => {
  const html = renderStatusBar({ statuses: [
    { key: "mcp", text: "MCP: 1 server enabled" },
    { key: "other", text: "Other extension" },
  ] });
  assert.match(html, /Other extension/);
  assert.doesNotMatch(html, /MCP: 1 server enabled|<button/);
  assert.equal(renderStatusBar({ statuses: [{ key: "mcp", text: "MCP" }] }), "");
});

test("MCP details distinguish enabled, connected, cached and authentication states", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(McpStatusDetails, { status: {
    sessionId: "session-a", updatedAt: "2026-10-20T00:00:00Z", totalTools: 9, totalResources: 2,
    servers: [
      { name: "atlas", state: "connected", disabled: false, toolCount: 7, directToolCount: 2, resourceCount: 2, listenState: "active", catalogStale: true },
      { name: "lazy", state: "cached", disabled: false, toolCount: 2 },
      { name: "protected", state: "needs-auth", disabled: false, toolCount: 0 },
      { name: "broken", state: "failed", disabled: false, toolCount: 0, failedAgoSeconds: 15 },
      { name: "off", state: "disabled", disabled: true, toolCount: 0 },
    ],
  } })));
  assert.match(html, /Catalog cached/);
  assert.match(html, /Needs authentication/);
  assert.match(html, /Listening/);
  assert.match(html, /Direct tools/);
  assert.match(html, /failed 15 seconds earlier/);
  assert.match(html, /no detailed error text/);
  assert.match(html, /not been synchronized/);
  assert.deepEqual(html.match(/Known resources: [^<]+/g), ["Known resources: 2"]);
  assert.doesNotMatch(html, /mcpStatus\./);
});

test("MCP details keep installed servers visible when their runtime has no snapshot", () => {
  const configured = [
    { name: "atlas", label: "Atlas", enabled: true },
    { name: "off", label: "Disabled fixture", enabled: false },
  ];
  const render = (props) => renderToStaticMarkup(React.createElement(
    I18nProvider, null, React.createElement(McpStatusDetails, { configured, status: null, ...props }),
  ));
  assert.match(render({ hasRuntime: true }), /Atlas.*Awaiting connection status.*Disabled fixture.*Disabled/);
  assert.match(render({ hasRuntime: false }), /Atlas.*Not connected/);
  const live = render({ hasRuntime: true, status: {
    sessionId: "session-a", updatedAt: "2026-11-27T00:00:00Z", totalTools: 1,
    servers: [{ name: "atlas", state: "connected", disabled: false, toolCount: 1 }],
  } });
  assert.match(live, /Atlas.*Connected.*Disabled fixture/);
  assert.equal((live.match(/>Atlas</g) ?? []).length, 1);
});

test("MCP switches precede status text for connected and dormant connectors", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(McpStatusDetails, {
    status: { sessionId: "session-a", updatedAt: "", totalTools: 1, servers: [
      { name: "live", state: "connected", disabled: false, toolCount: 1 },
    ] },
    configured: [{ name: "offline", label: "Offline fixture", enabled: true }],
    onToggle() {},
  })));
  assert.match(html, /role="switch"[^>]*aria-checked="true"[^>]*>.*?<button[^>]*aria-expanded="false"[^>]*>Connected/);
  assert.match(html, /Offline fixture<\/span><button[^>]*role="switch"[^>]*aria-checked="true"[^>]*>.*?<span[^>]*>Not connected<\/span>/);
});

test("MCP details show resource counts only for connectors with known resource support", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(McpStatusDetails, {
    status: { sessionId: "session-a", updatedAt: "", totalTools: 4, servers: [
      { name: "unknown", state: "connected", disabled: false, toolCount: 1 },
      { name: "tools-only", state: "connected", disabled: false, toolCount: 1, supportsResources: false, resourceCount: 0 },
      { name: "unlisted", state: "connected", disabled: false, toolCount: 1, supportsResources: true },
      { name: "empty", state: "connected", disabled: false, toolCount: 1, supportsResources: true, resourceCount: 0 },
    ] },
  })));
  assert.deepEqual(html.match(/Known resources: [^<]+/g), ["Known resources: —", "Known resources: 0"]);
});
