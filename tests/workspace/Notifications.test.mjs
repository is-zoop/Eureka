import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { Alert, AlertTitle, AlertDescription, AlertAction } = await jiti.import("@/components/ui/alert.tsx");
const { Button } = await jiti.import("@/components/ui/button.tsx");
const { NotificationNotice } = await jiti.import("../../features/workspace/ui/Notifications.tsx");
const source = await readFile(new URL("../../features/workspace/ui/Notifications.tsx", import.meta.url), "utf8");
const globalsCss = await readFile(new URL("../../app/globals.css", import.meta.url), "utf8");

test("state feedback reserves no space in its originating page", () => {
  for (const type of ["error", "warning", "info", "success"]) {
    assert.equal(renderToStaticMarkup(React.createElement(NotificationNotice, { message: "Result", type })), "");
  }
});

test("Alert composition reserves a side column for the action and accessible close control", () => {
  const html = renderToStaticMarkup(React.createElement(Alert, { variant: "destructive" },
    React.createElement(AlertTitle, null, "错误"),
    React.createElement(AlertDescription, null, "Request failed\n<script>unsafe</script>"),
    React.createElement(AlertAction, null,
      React.createElement(Button, { type: "button" }, "撤销"),
      React.createElement("button", { type: "button", "aria-label": "关闭通知" }, "×"))));
  assert.match(html, /role="alert"/);
  assert.match(html, /whitespace-pre-wrap/);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.match(html, /data-slot="alert-action"[^>]*col-start-3[^>]*>.*>撤销<\/button>.*aria-label="关闭通知"/);
});

test("each floating Alert auto-dismisses after three seconds and restarts its timer after hover", () => {
  const card = source.slice(source.indexOf("function NotificationCard"));
  assert.match(source, /const AUTO_DISMISS_MS = 3_000/);
  assert.match(card, /setTimeout\(\(\) => dismiss\(item\.id\), AUTO_DISMISS_MS\)/);
  assert.match(card, /onMouseEnter=\{clearTimer\}/);
  assert.match(card, /onMouseLeave=\{startTimer\}/);
  assert.match(card, /useEffect\(\(\) => \{\s*startTimer\(\);[\s\S]*?return clearTimer;/);
});

test("floating Alert keeps the close button inside Alert above the action with a smoothly refilling countdown ring", () => {
  const card = source.slice(source.indexOf("function NotificationCard"));
  const alertActionIndex = card.indexOf("<AlertAction");
  const alertCloseIndex = card.indexOf("</Alert>");
  const closeButtonIndex = card.indexOf('data-slot="notification-close"');
  const countdownRingIndex = card.indexOf('data-slot="notification-countdown-ring"');
  const actionButtonIndex = card.indexOf("{item.action && (");
  assert.ok(alertActionIndex > 0 && closeButtonIndex > alertActionIndex && closeButtonIndex < alertCloseIndex, "Close button should sit inside AlertAction");
  assert.ok(countdownRingIndex > closeButtonIndex && countdownRingIndex < alertCloseIndex, "Countdown ring should wrap the close button");
  assert.ok(actionButtonIndex > closeButtonIndex, "Action button should sit below the close button");
  assert.match(card, /row-span-2 flex-col items-end/);
  assert.match(card, /strokeDasharray=\{COUNTDOWN_RING_CIRCUMFERENCE\}/);
  assert.match(card, /ring\.style\.transition = `stroke-dashoffset \$\{COUNTDOWN_REFILL_MS\}ms/);
  assert.match(card, /ring\.style\.strokeDashoffset = "0px"/);
  assert.match(card, /ring\.style\.transition = `stroke-dashoffset \$\{AUTO_DISMISS_MS\}ms linear/);
  assert.match(globalsCss, /--notification-close-color:\s*#71717a;/);
  assert.match(globalsCss, /html\.dark[\s\S]*--notification-close-color:\s*#ffffff;/);
});
