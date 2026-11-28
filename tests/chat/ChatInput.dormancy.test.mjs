import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { createJiti } from "jiti";

const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
    return nextLoad(url, context);
  },
});
after(() => cssHook.deregister());

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { buildSlashCommandLayout, filterSlashCommands } = await jiti.import("../../features/chat/ui/ChatInput.tsx");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry");

test("uses the rendered slash command order for selection indices", () => {
  const dormant = {
    name: "skill:alpha",
    description: "Dormant skill",
    source: "skill",
  };
  const active = {
    name: "skill:beta",
    description: "Active skill",
    source: "skill",
  };
  const builtin = {
    name: "compact",
    labelKey: "chat.commandCompactLabel",
    description: "Compact",
    source: "builtin",
  };

  const layout = buildSlashCommandLayout(
    [dormant, active, builtin],
    { alpha: true, beta: false },
  );

  assert.deepEqual(
    layout.commands.map((command) => command.name),
    ["compact", "skill:beta", "skill:alpha"],
  );
  assert.deepEqual(
    layout.groups.flatMap((group) => group.items.map((item) => item.index)),
    [0, 1, 2],
  );
});

test("recording leads the built-in group while localized labels and command names remain searchable", () => {
  const recording = {
    name: "record-replay",
    labelKey: "browserRecording.command",
    description: "browserRecording.description",
    source: "builtin",
  };
  const compact = {
    name: "compact",
    labelKey: "chat.commandCompactLabel",
    description: "chat.commandCompact",
    source: "builtin",
  };
  const commands = [compact, recording];
  for (const [locale, search] of [["en", "Compact context"], ["zh-CN", "压缩上下文"]]) {
    const { messages } = getLocalePlugin(locale);
    const t = (key) => messages[key];
    const layout = buildSlashCommandLayout(filterSlashCommands(commands, "", t), {});
    assert.deepEqual(layout.commands.map((command) => command.name), ["record-replay", "compact"]);
    assert.deepEqual(filterSlashCommands(commands, search, t), [compact]);
    assert.deepEqual(filterSlashCommands(commands, "compact", t), [compact]);
    assert.deepEqual(filterSlashCommands(commands, t(recording.labelKey), t), [recording]);
    assert.deepEqual(filterSlashCommands([compact], "", t), [compact]);
  }
});
