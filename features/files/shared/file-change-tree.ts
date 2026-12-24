function normalizeRelativePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export interface SplitRelativePath {
  baseName: string;
  directory: string;
}

export interface CompactChangeTreeFolder<T> {
  kind: "folder";
  path: string;
  label: string;
  fileCount: number;
  children: CompactChangeTreeNode<T>[];
}

export interface CompactChangeTreeFile<T> {
  kind: "file";
  path: string;
  name: string;
  item: T;
}

export type CompactChangeTreeNode<T> = CompactChangeTreeFolder<T> | CompactChangeTreeFile<T>;

export function splitRelativePath(relativePath: string): SplitRelativePath {
  const normalized = normalizeRelativePath(relativePath);
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return { baseName: normalized, directory: "" };
  return {
    baseName: normalized.slice(lastSlash + 1),
    directory: normalized.slice(0, lastSlash),
  };
}

export function formatTrailingDirectory(directory: string, maxSegments = 2): string {
  const normalized = normalizeRelativePath(directory);
  if (!normalized) return "";
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length <= maxSegments) return segments.join("/");
  return `…/${segments.slice(-maxSegments).join("/")}`;
}

export function filterChangedFiles<T>(
  files: readonly T[],
  query: string,
  getPath: (item: T) => string,
): T[] {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return files as T[];
  return files.filter((item) => {
    const normalized = normalizeRelativePath(getPath(item)).toLocaleLowerCase();
    return tokens.every((token) => normalized.includes(token));
  });
}

interface MutableFolder<T> {
  name: string;
  path: string;
  folders: Map<string, MutableFolder<T>>;
  files: CompactChangeTreeFile<T>[];
}

function finalizeFolder<T>(folder: MutableFolder<T>): CompactChangeTreeFolder<T> {
  let current = folder;
  let label = folder.name;
  // Compress single-subfolder chains with no direct files (VS Code compactFolders style).
  while (current.files.length === 0 && current.folders.size === 1) {
    const [next] = current.folders.values();
    label = `${label}/${next.name}`;
    current = next;
  }

  const childFolders = Array.from(current.folders.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(finalizeFolder);
  const childFiles = [...current.files].sort((a, b) => a.name.localeCompare(b.name));
  const children: CompactChangeTreeNode<T>[] = [...childFolders, ...childFiles];
  const fileCount = childFiles.length + childFolders.reduce((sum, child) => sum + child.fileCount, 0);

  return {
    kind: "folder",
    path: current.path,
    label,
    fileCount,
    children,
  };
}

export function buildCompactChangeTree<T>(
  files: readonly T[],
  getPath: (item: T) => string,
): CompactChangeTreeNode<T>[] {
  const root: MutableFolder<T> = { name: "", path: "", folders: new Map(), files: [] };

  for (const item of files) {
    const normalized = normalizeRelativePath(getPath(item));
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    for (let index = 0; index < parts.length - 1; index++) {
      const part = parts[index];
      const nextPath = current.path ? `${current.path}/${part}` : part;
      let folder = current.folders.get(part);
      if (!folder) {
        folder = { name: part, path: nextPath, folders: new Map(), files: [] };
        current.folders.set(part, folder);
      }
      current = folder;
    }

    current.files.push({
      kind: "file",
      path: normalized,
      name: parts[parts.length - 1],
      item,
    });
  }

  const topFolders = Array.from(root.folders.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(finalizeFolder);
  const topFiles = [...root.files].sort((a, b) => a.name.localeCompare(b.name));
  return [...topFolders, ...topFiles];
}
