import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../components/ModelPickers.tsx", import.meta.url), "utf8");
const styles = await readFile(new URL("../../components/ModelPickers.module.css", import.meta.url), "utf8");

test("renders the model picker with the shared command components", () => {
  assert.match(source, /<Command shouldFilter=\{false\}/);
  assert.match(source, /<CommandInput[\s\S]*?onValueChange=\{changeFilter\}/);
  assert.match(source, /<CommandList className="min-h-0 max-h-none flex-1">/);
  assert.match(source, /<CommandGroup value=\{group\.provider\} heading=\{group\.provider\}/);
  assert.match(source, /<CommandItem[\s\S]*?onSelect=\{\(\) =>/);
});

test("keeps the searchable picker anchored and inside the available viewport", () => {
  assert.match(source, /<Popover\.Positioner side=\{variant === "settings" \? "bottom" : "top"\} align="start" sideOffset=\{6\} collisionPadding=\{8\}/);
  assert.match(styles, /max-height: min\(360px, var\(--available-height\)\)/);
  assert.match(styles, /width: min\(280px, calc\(100vw - 16px\)\)/);
});

test("model and reasoning controls are shared by chat, subagents, and automation", async () => {
  const entries = [
    ["chat/ui/ChatInput.tsx", "ModelPicker", "ReasoningPicker"],
    ["subagents/ui/SubagentModelSettings.tsx", "SettingsModelPicker", "SettingsReasoningPicker"],
    ["automation/ui/AutomationBusinessAi.tsx", "SettingsModelPicker", "SettingsReasoningPicker"],
    ["automation/ui/AutomationPublicationAiSettings.tsx", "SettingsModelPicker", "SettingsReasoningPicker"],
  ];
  for (const [path, modelPicker, reasoningPicker] of entries) {
    const entry = await readFile(new URL(`../../features/${path}`, import.meta.url), "utf8");
    assert.match(entry, /from "@\/components\/ModelPickers"/, path);
    assert.ok(entry.includes(`<${modelPicker} `), path);
    assert.ok(entry.includes(`<${reasoningPicker} `), path);
  }
});
