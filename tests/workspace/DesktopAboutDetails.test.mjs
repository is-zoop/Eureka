import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import pkg from "../../package.json" with { type: "json" };

test("About Eureka shows the packaged versions, publication date and project link", async (t) => {
  const hook = registerHooks({
    load(url, context, next) {
      if (url.endsWith("/DesktopMenus.module.css")) {
        return { format: "module", source: "export default { aboutLogo: 'aboutLogo' };", shortCircuit: true };
      }
      return next(url, context);
    },
  });
  t.after(() => hook.deregister());
  const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
  const { DesktopAboutDetails } = await jiti.import("@/features/workspace/ui/DesktopAboutDetails");
  const { AlertDialog } = await jiti.import("@/components/ui/alert-dialog");
  const { I18nProvider } = await jiti.import("@/hooks/useI18n");
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(AlertDialog, { open: true }, React.createElement(DesktopAboutDetails))));
  assert.ok(html.includes("v" + pkg.version));
  assert.match(html, /<button[^>]*aria-label="Close"[^>]*><svg/);
  assert.doesNotMatch(html, />Close<\/button>/);
  assert.ok(html.includes("Pi version</dt>"));
  assert.ok(html.includes(">" + pkg.dependencies["@earendil-works/pi-coding-agent"] + "</dd>"));
  if (pkg.version === "0.9.1") assert.match(html, /Released on November 30, 2026/);
  else assert.doesNotMatch(html, /datetime="2026-11-30"/i);
  assert.match(html, /href="https:\/\/github.com\/is-zoop\/Eureka" target="_blank"/);
  assert.match(html, /© 2026 is-zoop/);
  assert.doesNotMatch(html, /MIT License|Turn your ideas into reality|Developer/);
});
