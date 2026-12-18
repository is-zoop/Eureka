import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { HOURS, MINUTES, TimePicker, parseTimeValue, updateTimePart } = await jiti.import("../../components/ui/time-picker.tsx");

test("TimePicker exposes 24 hours and 60 minutes in zero-padded format", () => {
  assert.equal(HOURS.length, 24);
  assert.equal(HOURS[0], "00");
  assert.equal(HOURS[23], "23");
  assert.equal(MINUTES.length, 60);
  assert.equal(MINUTES[0], "00");
  assert.equal(MINUTES[59], "59");
});

test("parseTimeValue validates HH:mm strings strictly", () => {
  assert.deepEqual(parseTimeValue("00:00"), { hour: "00", minute: "00" });
  assert.deepEqual(parseTimeValue("09:30"), { hour: "09", minute: "30" });
  assert.deepEqual(parseTimeValue("23:59"), { hour: "23", minute: "59" });
  assert.equal(parseTimeValue(""), null);
  assert.equal(parseTimeValue("9:30"), null);
  assert.equal(parseTimeValue("24:00"), null);
  assert.equal(parseTimeValue("12:60"), null);
  assert.equal(parseTimeValue("invalid"), null);
});

test("updateTimePart updates hour or minute while preserving the other part", () => {
  assert.equal(updateTimePart("09:30", "hour", "14"), "14:30");
  assert.equal(updateTimePart("09:30", "minute", "45"), "09:45");
  assert.equal(updateTimePart("", "hour", "08"), "08:00");
  assert.equal(updateTimePart("", "minute", "15"), "00:15");
});

test("TimePicker renders a custom button trigger instead of a native time input", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(TimePicker, {
        id: "run-time",
        value: "09:30",
        onValueChange: () => {},
      }),
    ),
  );
  assert.match(html, /data-slot="time-picker"/);
  assert.match(html, /09:30/);
  assert.doesNotMatch(html, /type="time"/);
});
