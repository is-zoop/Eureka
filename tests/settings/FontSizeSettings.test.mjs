import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) {
      return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => cssHook.deregister());

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { FontSizeSettings } = await jiti.import("../../features/settings/ui/FontSizeSettings.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("offers three size choices with small selected and a reading preview", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(FontSizeSettings)));
  assert.match(html, /role="radiogroup"/);
  assert.match(html, /aria-labelledby="font-size-label"/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 3);
  assert.match(html, /<button(?=[^>]*id="font-size-small")(?=[^>]*role="radio")(?=[^>]*aria-checked="true")[^>]*>/);
  assert.doesNotMatch(html, /data-slot="radio-group-item"/);
  assert.match(html, />Small<\/span>/);
  assert.match(html, />Medium<\/span>/);
  assert.match(html, />Large<\/span>/);
  assert.match(html, />13 px<\/span>/);
  assert.match(html, />14 px<\/span>/);
  assert.match(html, />16 px<\/span>/);
  assert.match(html, /class="markdown-body"/);
});
