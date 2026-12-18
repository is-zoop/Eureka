import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

// Node renders the account markup without Next's CSS-module loader.
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/Sidebar.module.css")) {
      return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => cssHook.deregister());

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { SidebarUserMenu } = await jiti.import("../../features/workspace/ui/SidebarUserMenu.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("sidebar user menu uses shadcn sidebar and dropdown primitives", () => {
  const menu = readFileSync("features/workspace/ui/SidebarUserMenu.tsx", "utf8");
  const shell = readFileSync("features/workspace/ui/AppShell.tsx", "utf8");
  assert.match(menu, /SidebarFooter/);
  assert.match(menu, /DropdownMenuContent side="top"/);
  assert.match(menu, /account\.settings/);
  assert.match(menu, /account\.logout/);
  assert.match(menu, /marketplace-auth\/logout/);
  assert.match(shell, /SidebarUserMenu\s+user=\{authenticatedUser\}/);
});

test("the desktop pet action is immediately below Models and reflects visibility", () => {
  const menu = readFileSync("features/workspace/ui/SidebarUserMenu.tsx", "utf8");
  assert.match(menu, /t\("settings\.models"\)\}<\/DropdownMenuItem>\s*\{petVisible !== null && \(/);
  assert.match(menu, /setDesktopPetVisibility\(!petVisible\)/);
  assert.match(menu, /t\(petVisible \? "pets\.hide" : "pets\.show"\)/);
});

test("a guest always gets a default avatar and guest identity rather than stale profile data", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, {
    guest: true, user: { name: "Previous user", email: "previous@example.test", avatarUrl: "https://previous.example.test/avatar.png" },
  })));
  assert.match(html, /aria-label="神秘用户"/);
  assert.match(html, /Not logged in/);
  assert.match(html, /src="\/icons\/guest-avatar\/guest-avatar-1\.jpg"/);
  assert.doesNotMatch(html, /Previous user|previous@example|previous\.example/);
});

test("authenticated accounts retain their display identity", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, {
    user: { name: "Test User", email: "test@example.test" },
  })));
  assert.match(html, /aria-label="Test User"/);
  assert.match(html, /test@example.test/);
  assert.doesNotMatch(html, /Not logged in/);
});

test("avatar mode keeps an accessible identity and omits profile text from the trigger", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, {
    avatarOnly: true,
    user: { name: "Test User", email: "test@example.test", avatarUrl: "/avatar.png" },
  })));
  assert.match(html, /aria-label="Test User"/);
  assert.match(html, /src="\/avatar.png"/);
  assert.doesNotMatch(html, />Test User<|test@example.test|accountName|accountEmail/);
});

test("avatar loading mode reserves only the avatar while disabling the trigger", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, {
    avatarOnly: true, loading: true, user: null,
  })));
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled=""/);
  assert.equal((html.match(/data-slot="skeleton"/g) ?? []).length, 1);
  assert.match(html, /style="[^"]*width:32px;[^"]*height:32px/);
});

test("avatar markup stays bounded before application stylesheets arrive", () => {
  for (const props of [{ guest: true, user: null }, { user: { name: "Test", avatarUrl: "/large-profile.png" } }]) {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, { ...props, avatarOnly: true })));
    const image = html.match(/<img\b[^>]*>/)?.[0];
    assert.ok(image);
    assert.match(image, /width="32"/);
    assert.match(image, /height="32"/);
    assert.match(image, /style="[^"]*width:32px;[^"]*height:32px/);
  }
  const fallback = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(SidebarUserMenu, { user: { name: "Test" }, avatarOnly: true })));
  assert.match(fallback, /class="defaultAvatar[^"]*">T<\/span>/);
});
