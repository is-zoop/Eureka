import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../../components/ModelPickers.tsx", import.meta.url), "utf8");

test("uses the shared dropdown menu for the upward reasoning selector", () => {
  assert.match(
    source,
    /<DropdownMenu open=\{open\} onOpenChange=\{onOpenChange\}>[\s\S]*?<DropdownMenuContent align=\{settings \|\| isMobile \? "start" : "end"\} side=\{settings \? "bottom" : "top"\}/,
  );
  assert.match(source, /<DropdownMenuRadioGroup[\s\S]*?onValueChange/);
  assert.match(source, /<DropdownMenuRadioItem[^>]*closeOnClick/);
});
