import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  hasModelCostDraftValue,
  isLegacyCustomProviderDraft,
  modelCostToDraft,
  needsCustomProviderBaseUrl,
  parseCompleteModelCost,
  replaceProvider,
  serializeHeaderRows,
  setCompatBool,
  updateHeaderRow,
} = await jiti.import("../../features/settings/ui/models-config-helpers.ts");

const source = await readFile(new URL("../../features/settings/ui/ModelsConfig.tsx", import.meta.url), "utf8");

test("model settings messages are available in both languages", async () => {
  const { getLocalePlugin } = await jiti.import("../../lib/i18n/registry.ts");
  const english = getLocalePlugin("en").messages;
  const chinese = getLocalePlugin("zh-CN").messages;
  const keys = new Set(Array.from(source.matchAll(/"((?:models|i18n|common)\.[\w.]+)"/g), ([, key]) => key));
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    keys.add(`models.thinkingLevel.${level}`);
  }

  const params = (message) => (message.match(/\{\w+\}/g) ?? []).sort();
  for (const key of keys) {
    assert.ok(english[key]?.trim(), `Missing English message for ${key}`);
    assert.ok(chinese[key]?.trim(), `Missing Chinese message for ${key}`);
    assert.deepEqual(params(english[key]), params(chinese[key]), key);
  }
});

test("new provider drafts stay out of saves until a Base URL is present", () => {
  assert.equal(needsCustomProviderBaseUrl({ api: "openai-completions" }, true), true);
  assert.equal(needsCustomProviderBaseUrl({ baseUrl: "  " }, true), true);
  assert.equal(needsCustomProviderBaseUrl({ baseUrl: "https://example.test/v1" }, true), false);
  assert.equal(needsCustomProviderBaseUrl({}, false), false, "pre-existing overrides may omit a Base URL");
});

test("saving a provider rename keeps its model configuration and rejects duplicate names", () => {
  const original = { api: "openai-completions", baseUrl: "https://example.test/v1", models: [{ id: "fixture" }] };
  const other = { apiKey: "unchanged" };
  const saved = { custom: original, other };
  const edited = { ...original, apiKey: "new-key" };
  assert.deepEqual(replaceProvider(saved, "custom", "renamed", edited), { renamed: edited, other });
  assert.deepEqual(saved, { custom: original, other });
  assert.throws(() => replaceProvider(saved, "custom", "other", edited), /already exists/);
});

test("only empty placeholders from the old provider form are recovered as drafts", () => {
  const emptyPlaceholder = { api: "openai-completions" };
  const configuredProvider = { ...emptyPlaceholder, apiKey: "existing-credential" };
  const saved = {
    "new-provider": emptyPlaceholder,
    "new-provider-2": configuredProvider,
    "renamed-provider": emptyPlaceholder,
  };
  const drafts = new Set(Object.entries(saved)
    .filter(([name, provider]) => isLegacyCustomProviderDraft(name, provider))
    .map(([name]) => name));

  assert.deepEqual([...drafts], ["new-provider"]);
  assert.equal(isLegacyCustomProviderDraft("new-provider-3", emptyPlaceholder), true);
  assert.equal(needsCustomProviderBaseUrl(saved["new-provider"], drafts.has("new-provider")), true);
});

test("the provider form stages input changes and saves from the action to the right of Delete", () => {
  const providerDetail = source.slice(source.indexOf("function ProviderDetail"), source.indexOf("// ── ThinkingLevelMap editor"));
  assert.match(providerDetail, /<Button[^>]+onClick=\{onDelete\}[^>]*>[^<]*<\/Button>\s*\{saveAction\}/);
  assert.doesNotMatch(providerDetail, /onRename|i18n\.rename/);
  const settings = source.slice(source.indexOf("export function ModelsConfig"));
  assert.match(settings, /onNameChange=\{\(n\) => setProviderNames/);
  assert.match(settings, /onAutoDiscoveryChange=\{\(enabled\) => setDiscoveryDrafts/);
  assert.match(settings, /onClick=\{\(\) => saveProvider\(name\)\}/);
  assert.doesNotMatch(settings, /setTimeout\([^\n]*handleSave/);
});

test("custom model config exposes provider-level request headers", () => {
  const providerDetail = source.slice(
    source.indexOf("function ProviderDetail"),
    source.indexOf("// ── ThinkingLevelMap editor"),
  );
  assert.match(providerDetail, /<HeaderListEditor/);
  assert.match(providerDetail, /headers=\{provider\.headers\}/);
  assert.match(providerDetail, /set\("headers", headers\)/);
});

test("custom model config exposes model headers and supportsDeveloperRole compat flag", () => {
  // Model-level headers editor, wired to the model entry.
  assert.match(source, /headers=\{model\.headers\}/);
  assert.match(source, /set\("headers", headers\)/);

  // Model-level compat toggle reads the effective (provider+model) value so
  // hand-edited models.json settings are reflected, while writes stay on the
  // model entry as an explicit per-model override.
  assert.match(source, /effectiveCompat\(provider, model\)\["supportsDeveloperRole"\] !== false/);
  assert.match(source, /setCompatBool\(model, "supportsDeveloperRole", v\)/);
});

test("disabling the developer role writes an explicit false override", () => {
  assert.deepEqual(
    setCompatBool({ compat: { supportsStore: true } }, "supportsDeveloperRole", false),
    { compat: { supportsStore: true, supportsDeveloperRole: false } },
  );
});

test("editing a header preserves row order and stable identities", () => {
  const rows = [
    { id: 10, name: "X-First", value: "one" },
    { id: 11, name: "X-Second", value: "two" },
  ];
  const updated = updateHeaderRow(rows, 10, { name: "X-First-Edited" });

  assert.deepEqual(updated.map(({ id, name }) => ({ id, name })), [
    { id: 10, name: "X-First-Edited" },
    { id: 11, name: "X-Second" },
  ]);
  assert.deepEqual(serializeHeaderRows(updated), {
    "X-First-Edited": "one",
    "X-Second": "two",
  });
});

test("blank header drafts are omitted until they have a name", () => {
  const rows = [
    { id: 1, name: "X-Existing", value: "kept" },
    { id: 2, name: "", value: "draft value" },
  ];

  assert.deepEqual(serializeHeaderRows(rows), { "X-Existing": "kept" });
  assert.deepEqual(
    serializeHeaderRows(updateHeaderRow(rows, 2, { name: "X-Draft" })),
    { "X-Existing": "kept", "X-Draft": "draft value" },
  );
});

test("model cost drafts default blank prices to zero unless all are blank", () => {
  const complete = {
    input: "1.25",
    output: "10",
    cacheRead: "0.125",
    cacheWrite: "0",
  };
  assert.deepEqual(parseCompleteModelCost(complete), {
    input: 1.25,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  });
  assert.deepEqual(parseCompleteModelCost({ ...complete, input: "", cacheWrite: "" }), {
    input: 0,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  });
  assert.deepEqual(parseCompleteModelCost({ input: "1.25", output: "", cacheRead: "", cacheWrite: "" }), {
    input: 1.25,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.equal(parseCompleteModelCost(modelCostToDraft()), undefined);
  assert.equal(parseCompleteModelCost({ ...complete, output: "not-a-price" }), undefined);
  assert.equal(parseCompleteModelCost({ ...complete, output: "-1" }), undefined);
  assert.equal(hasModelCostDraftValue(modelCostToDraft()), false);
  assert.equal(hasModelCostDraftValue({ ...complete, cacheWrite: "" }), true);
});

test("manual price editing commits completed costs and removes only an all-blank group", () => {
  const modelDetail = source.slice(
    source.indexOf("function ModelDetail"),
    source.indexOf("// ── OAuth detail"),
  );

  assert.match(modelDetail, /const completeCost = parseCompleteModelCost\(nextDraft\)/);
  assert.match(modelDetail, /if \(completeCost\)/);
  assert.match(modelDetail, /delete nextModel\.cost/);
  assert.match(modelDetail, /const nextDraft = \{ \.\.\.costDraftRef\.current, \[key\]: value \}/);
  assert.match(modelDetail, /costDraftRef\.current = nextDraft/);
  assert.match(modelDetail, /costTemplateRef\.current/);
  assert.match(modelDetail, /value=\{costDraft\[key\]\}/);
});

test("model specs keep catalog-filled prices visible outside advanced settings", () => {
  const modelDetail = source.slice(
    source.indexOf("function ModelDetail"),
    source.indexOf("// ── OAuth detail"),
  );
  const specsIndex = modelDetail.indexOf('t("models.modelSpecs")');
  const costIndex = modelDetail.indexOf('t("models.costPerMillion")');
  const advancedIndex = modelDetail.indexOf('t("models.advancedSettings")');

  assert.ok(specsIndex >= 0);
  assert.ok(costIndex > specsIndex);
  assert.ok(advancedIndex > costIndex);
  assert.match(modelDetail, /setCostEditing\(false\)/);
  assert.match(modelDetail, /formatCost\(key\)/);
});

test("per-model settings use one primary divider before advanced settings", () => {
  const modelDetail = source.slice(
    source.indexOf("function ModelDetail"),
    source.indexOf("// ── OAuth detail"),
  );

  assert.equal(
    (modelDetail.match(/borderTop: "1px solid var\(--border\)"/g) ?? []).length,
    1,
  );
  assert.doesNotMatch(modelDetail, /borderBottom: "1px solid var\(--border\)"/);
});

test("thinking level overrides keep explicit default, disabled, and custom controls", () => {
  const editor = source.slice(
    source.indexOf("function ThinkingLevelMapEditor"),
    source.indexOf("// ── Model detail"),
  );

  assert.match(editor, /THINKING_LEVELS\.map/);
  assert.match(editor, /t\("i18n\.default"\)/);
  assert.match(editor, /t\("i18n\.disabled"\)/);
  assert.match(editor, /t\("i18n\.custom"\)/);
  assert.match(editor, /state === "omit"/);
  assert.match(editor, /state === "null"/);
  assert.match(editor, /state === "string"/);
});

test("custom provider and model helper hints render in field question-mark tooltips", () => {
  const field = source.slice(source.indexOf("function Field("), source.indexOf("const inputStyle ="));
  assert.match(field, /<LabelTooltip content=\{help\}/);
  assert.match(field, /<CircleHelpIcon/);

  const providerDetail = source.slice(source.indexOf("function ProviderDetail"), source.indexOf("// ── ThinkingLevelMap editor"));
  assert.doesNotMatch(providerDetail, /models\.providerDraftNeedsBaseUrl/);
  assert.match(providerDetail, /help=\{t\("models\.customApiKeyHelp"/);
  assert.match(providerDetail, /help=\{t\("models\.providerHeadersHelp"/);
  assert.match(providerDetail, /help=\{t\("models\.autoSyncHelp"\)\}/);

  const modelDetail = source.slice(source.indexOf("function ModelDetail"), source.indexOf("// ── OAuth detail"));
  assert.match(modelDetail, /help=\{t\("models\.headersHelp"\)\}/);
});

test("protocol and API override selectors use the themed UI Select component", () => {
  assert.match(source, /from "@\/components\/ui\/select"/);
  assert.doesNotMatch(source, /<select\b/);
});
