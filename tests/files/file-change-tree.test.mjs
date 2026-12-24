import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCompactChangeTree,
  filterChangedFiles,
  formatTrailingDirectory,
  splitRelativePath,
} from "../../features/files/shared/file-change-tree.ts";

test("splitRelativePath separates base name and directory across separators", () => {
  assert.deepEqual(splitRelativePath("AGENTS.md"), {
    baseName: "AGENTS.md",
    directory: "",
  });
  assert.deepEqual(splitRelativePath("backend/app/modules/catalog/router.py"), {
    baseName: "router.py",
    directory: "backend/app/modules/catalog",
  });
  assert.deepEqual(splitRelativePath("C:\\repo\\sub\\file.ts"), {
    baseName: "file.ts",
    directory: "C:/repo/sub",
  });
});

test("formatTrailingDirectory keeps short paths and elides deep prefixes", () => {
  assert.equal(formatTrailingDirectory(""), "");
  assert.equal(formatTrailingDirectory("app"), "app");
  assert.equal(formatTrailingDirectory("app/api"), "app/api");
  assert.equal(
    formatTrailingDirectory("backend/app/modules/catalog"),
    "…/modules/catalog",
  );
  assert.equal(
    formatTrailingDirectory("app/api/subagents/[id]/knowledge"),
    "…/[id]/knowledge",
  );
});

test("filterChangedFiles matches multi-token queries case-insensitively", () => {
  const files = [
    { path: "backend/app/modules/auth/router.py" },
    { path: "backend/app/modules/catalog/router.py" },
    { path: "backend/app/modules/catalog/schemas.py" },
    { path: "README.md" },
  ];

  assert.equal(filterChangedFiles(files, "   ", (f) => f.path).length, 4);
  assert.deepEqual(
    filterChangedFiles(files, "catalog router", (f) => f.path).map((f) => f.path),
    ["backend/app/modules/catalog/router.py"],
  );
  assert.deepEqual(
    filterChangedFiles(files, "README", (f) => f.path).map((f) => f.path),
    ["README.md"],
  );
});

test("buildCompactChangeTree compresses single-child folders and sorts folders before files", () => {
  const files = [
    { path: "README.md" },
    { path: "backend/app/modules/catalog/schemas.py" },
    { path: "backend/app/modules/catalog/router.py" },
    { path: "backend/app/modules/auth/router.py" },
  ];

  const tree = buildCompactChangeTree(files, (f) => f.path);
  assert.equal(tree.length, 2);

  const rootFolder = tree[0];
  assert.equal(rootFolder.kind, "folder");
  assert.equal(rootFolder.label, "backend/app/modules");
  assert.equal(rootFolder.fileCount, 3);
  assert.equal(rootFolder.children.length, 2);

  const authFolder = rootFolder.children[0];
  assert.equal(authFolder.kind, "folder");
  assert.equal(authFolder.label, "auth");
  assert.equal(authFolder.fileCount, 1);

  const catalogFolder = rootFolder.children[1];
  assert.equal(catalogFolder.kind, "folder");
  assert.equal(catalogFolder.label, "catalog");
  assert.equal(catalogFolder.fileCount, 2);
  assert.deepEqual(
    catalogFolder.children.map((node) => (node.kind === "file" ? node.name : node.label)),
    ["router.py", "schemas.py"],
  );

  const rootFile = tree[1];
  assert.equal(rootFile.kind, "file");
  assert.equal(rootFile.name, "README.md");
});
