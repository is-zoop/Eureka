import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/InstalledCapabilitiesSidebar.module.css")) {
      return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => cssHook.deregister());
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "next/image": fileURLToPath(new URL("../fixtures/next-image-ssr.mjs", import.meta.url)) },
});
const { ExtensionsCenter } = await jiti.import("../../features/extensions/ui/ExtensionsCenter.tsx");
const { InstalledCapabilitiesSidebar } = await jiti.import("../../features/extensions/ui/InstalledCapabilitiesSidebar.tsx");
const { LocalExtensionEmptyState } = await jiti.import("../../features/extensions/ui/LocalExtensionEmptyState.tsx");
const { InstalledCapabilityResources } = await jiti.import("../../features/extensions/ui/InstalledCapabilityResources.tsx");
const { LocalAutomationPluginDetails } = await jiti.import("../../features/extensions/ui/LocalAutomationPluginDetails.tsx");
const { LocalSkillDetails } = await jiti.import("../../features/extensions/ui/LocalSkillDetails.tsx");
const { PluginsConfig } = await jiti.import("../../features/extensions/ui/PluginsConfig.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const render = (guest) => renderToStaticMarkup(React.createElement(I18nProvider, null,
  React.createElement(ExtensionsCenter, { guest, cwd: "E:/example", sessionId: null, onOpenExtensionDetails() {} })));

test("guests start in the ordinary marketplace and enterprise content is not rendered", () => {
  const html = render(true);
  assert.match(html, /<button(?=[^>]*aria-label="Extension source")(?=[^>]*aria-haspopup="menu")[^>]*><span[^>]*>Marketplace extensions<\/span>/);
  assert.match(html, /role="region" aria-label="Marketplace extensions · Skills · Marketplace"/);
  assert.match(html, /role="tablist"[^>]*aria-label="Installation scope"/);
  assert.match(html, /<button(?=[^>]*role="tab")(?=[^>]*aria-selected="true")[^>]*><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg>Global<\/button>/);
  assert.doesNotMatch(html.slice(html.indexOf("</aside>")), /role="tab"/);
  assert.match(html, />Plugins<\/button>/);
  assert.doesNotMatch(html, /Loading organization extensions|Organization skills|organization-extension-card/);
});

test("logged-in accounts start with organization content and categories live in the sidebar", () => {
  const html = render(false);
  assert.match(html, /<aside[\s\S]*?<button(?=[^>]*aria-label="Extension source")[^>]*><span[^>]*>Organization extensions<\/span>/);
  assert.match(html, /<nav[^>]*aria-label="Capability type"[\s\S]*?>Plugins<\/button>[\s\S]*?>Skills<\/button>[\s\S]*?>MCP<\/button>[\s\S]*?<\/nav>/);
  assert.match(html, /Loading organization extensions/);
  assert.equal((html.match(/>Plugins<\/button>/g) ?? []).length, 1, "no duplicate category navigation in the content header");
  assert.match(html, /<button(?=[^>]*role="tab")(?=[^>]*aria-selected="false")[^>]*><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg>Project<\/button>/);
  assert.doesNotMatch(html.slice(html.indexOf("</aside>")), /role="tab"/, "catalog and management navigation belongs to the sidebar");
});

test("organization knowledge follows connectors and lists only subscribed books", () => {
  const sidebar = source => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(InstalledCapabilitiesSidebar, {
      source, section: "skills", scope: "global", knowledgeOpen: true, browsing: false,
      directory: { items: [], loading: false, failed: false }, onKnowledge() {},
      subscriptions: {
        items: [{ id: 1, name: "Handbook", subscribed: true }, { id: 2, name: "Unsubscribed", subscribed: false }],
        opened: { id: 1, name: "Handbook", subscribed: true },
        openSubscribed() {},
      },
    })));
  const html = sidebar("organization");
  assert.match(html, />MCP<\/button>[\s\S]*?>Knowledge bases<\/button>/);
  assert.match(html, />Subscribed<span[^>]*>1<\/span>/);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Handbook/);
  assert.doesNotMatch(html, /Unsubscribed|>Installed</);
  assert.doesNotMatch(render(true), />Knowledge bases<\/button>/);
});

test("my extensions knowledge lists synced libraries in collapsible groups and hides empty groups", () => {
  const onlyOwned = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(InstalledCapabilitiesSidebar, {
      cwd: "E:/example",
      source: "local",
      section: "skills",
      scope: "global",
      knowledgeOpen: true,
      browsing: false,
      directory: { items: [], loading: false, failed: false },
      onKnowledge() {},
      libraries: {
        items: [{ id: 7, name: "My Test KB", description: "Test library", owner_name: "Alice" }],
        ownedItems: [{ id: 7, name: "My Test KB", description: "Test library", owner_name: "Alice" }],
        sharedItems: [],
        selected: { id: 7, name: "My Test KB" },
        group: "owned",
        ownedCount: 1,
        sharedCount: 0,
        loading: false,
        error: "",
        select() {},
        selectGroup() {},
      },
    })));
  assert.match(onlyOwned, />Synced<span[^>]*>1<\/span>/);
  assert.match(onlyOwned, /aria-label="Search synced libraries"/);
  assert.match(onlyOwned, /aria-expanded="true"[\s\S]*?>Created by me<\/span>/);
  assert.doesNotMatch(onlyOwned, />Shared with me<\/span>/);
  assert.doesNotMatch(onlyOwned, />Subscriptions</);
  assert.match(onlyOwned, /My Test KB/);
  assert.doesNotMatch(onlyOwned, />Installed</);

  const bothGroups = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(InstalledCapabilitiesSidebar, {
      cwd: "E:/example",
      source: "local",
      section: "skills",
      scope: "global",
      knowledgeOpen: true,
      browsing: false,
      directory: { items: [], loading: false, failed: false },
      onKnowledge() {},
      libraries: {
        items: [{ id: 7, name: "My Test KB", description: "Test library", owner_name: "Alice" }],
        ownedItems: [{ id: 7, name: "My Test KB", description: "Test library", owner_name: "Alice" }],
        sharedItems: [{ id: 9, name: "Team SOP", description: null, owner_name: "Bob" }],
        selected: { id: 7, name: "My Test KB" },
        group: "owned",
        ownedCount: 1,
        sharedCount: 1,
        loading: false,
        error: "",
        select() {},
        selectGroup() {},
      },
    })));
  assert.match(bothGroups, />Synced<span[^>]*>2<\/span>/);
  assert.match(bothGroups, />Created by me<\/span>/);
  assert.match(bothGroups, />Shared with me<\/span>/);
  assert.match(bothGroups, /Team SOP/);
});

test("marketplace plugin installation retains its labeled source input", () => {
  const props = { cwd: "E:/example", sessionId: null, embedded: true, fixedInstallScope: "global", onClose() {} };
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(PluginsConfig, { ...props, view: "market" })));
  const [, market] = html.split('data-plugin-source-install=""');
  assert.match(market, /Install from source/);
  const id = market.match(/<label for="([^"]+)"/)?.[1];
  assert.ok(id);
  assert.ok(market.includes(`id="${id}"`));
  assert.match(market, /\/absolute\/path\/to\/plugin/);
});

const settledDirectory = { items: [], loading: false, failed: false };

test("My extensions uses the existing Plugins category and Global scope", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(InstalledCapabilitiesSidebar, { cwd: "E:/example", directory: settledDirectory, source: "local", section: "plugins", scope: "global" })));
  assert.match(html, /<nav[^>]*aria-label="Capability type"[\s\S]*?>Plugins<\/button>[\s\S]*?>Skills<\/button>\s*<button[^>]*disabled[^>]*>[\s\S]*?>Knowledge bases<\/button>\s*<\/nav>/);
  assert.match(html, /aria-label="Installation scope"/);
});

test("local browse panels distinguish unselected items from empty scopes", () => {
  const renderEmpty = (props) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(LocalExtensionEmptyState, {
    loading: false, failed: false, ...props,
  })));
  const plugin = { kind: "Plugin", scope: "global", origin: "local", target: { type: "automation" } };
  const skill = { kind: "Skill", scope: "project", origin: "local", disabled: true };
  const items = [plugin, skill, { kind: "Plugin", scope: "project", origin: "market" }];
  const available = renderEmpty({ section: "plugins", scope: "global", items });
  assert.match(available, /Select a plugin/);
  assert.match(available, /Choose an item from the sidebar/);
  assert.doesNotMatch(available, /<input|<button|<form/);
  const empty = renderEmpty({ section: "plugins", scope: "project", items });
  assert.match(empty, /No project plugins/);
  assert.match(empty, /Switch to Global/);
  assert.match(renderEmpty({ section: "skills", scope: "project", items }), /Select a skill/);
  assert.match(renderEmpty({ section: "skills", scope: "global", items: [] }), /No global skills/);
  assert.doesNotMatch(renderEmpty({ section: "skills", scope: "global", items: [], loading: true }), /No global skills/);
  assert.doesNotMatch(renderEmpty({ section: "skills", scope: "global", items: [], failed: true }), /No global skills/);
});

test("an installed automation plugin uses its own icon in the list and inline details", () => {
  const id = "b7e33dc8-27db-4cc5-9e49-12581f8909e2";
  const digest = "a".repeat(64);
  const target = {
    type: "automation",
    app: { id, activeVersion: "1.2.3", revision: 2, description: "Prepare daily reports", presentation: { icon: { digest, mimeType: "image/png" } } },
    identity: { ownerKey: "local-owner", runtimeId: "local-workspace" },
  };
  const item = { key: `automation:${id}`, name: "Daily reports", kind: "Plugin", scope: "global", origin: "local", disabled: false, target };
  const sidebar = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(InstalledCapabilitiesSidebar, {
    cwd: "E:/example", directory: settledDirectory, source: "local", section: "plugins", scope: "global",
    selectedKey: item.key, automationPlugins: { items: [item], loading: false, failed: false },
  })));
  const detail = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(LocalAutomationPluginDetails, {
    name: item.name, disabled: item.disabled, target, active: false, onChanged() {}, onUninstalled() {},
  })));
  const icon = `/api/automation/apps/${id}/icon?ownerKey=local-owner&amp;runtimeId=local-workspace&amp;v=${digest}`;
  assert.match(sidebar, /aria-label="Daily reports" aria-pressed="true"/);
  assert.ok(sidebar.includes(icon));
  assert.match(detail, /<article/);
  assert.match(detail, /Daily reports/);
  assert.match(detail, /1\.2\.3/);
  assert.match(detail, /Prepare daily reports/);
  assert.match(detail, /data-installed-management/);
  assert.match(detail, /Publication preview/);
  assert.match(detail, /Edit information/);
  assert.match(detail, /Publish to Haze/);
  assert.ok(detail.includes(icon));
});

test("local publication documents render in the installed organization plugin resource layout", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(InstalledCapabilityResources, {
    item: { id: "local", versionHistory: [{ version: "1.2.3", createdAt: "2026-11-05", changelog: "First release" }] },
    documents: { quickStart: "Start with the report template.", readme: "Public documentation" },
    fillAvailableHeight: true,
  })));
  assert.match(html, /data-installed-resources/);
  assert.ok(html.includes("grid-rows-[minmax(0,1fr)]"));
  assert.ok(html.includes("grid-rows-[minmax(0,3fr)_minmax(0,2fr)]"));
  assert.doesNotMatch(html, /auto-rows-/);
  assert.match(html, /role="tabpanel"[^>]*overflow-y-auto/);
  assert.match(html, /data-version-history-scroll[^>]*overflow-y-auto/);
  assert.match(html, /Quick start/);
  assert.match(html, /Documentation/);
  assert.match(html, /Start with the report template/);
  assert.match(html, /Version history/);
  assert.match(html, /First release/);
});

test("local skills use the installed capability header and keep automatic invocation available", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(LocalSkillDetails, {
    skill: { name: "reports", description: "Create reports", filePath: "E:/example/.agents/skills/reports/SKILL.md", sourceInfo: { scope: "project" } },
    cwd: "E:/example", active: true, busy: false, onToggle() {}, onSaved() {},
  })));
  assert.match(html, /data-installed-management/);
  assert.match(html, /data-capability-type="Skill"/);
  assert.match(html, /Edit skill/);
  assert.match(html, /Allow automatic invocation/);
  assert.match(html, /reports\/SKILL\.md/);
  assert.doesNotMatch(html, /Publish to Haze/);
});
