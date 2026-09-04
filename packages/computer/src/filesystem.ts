import { constants } from "node:fs";
import { access, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { isWindows, runPowerShell } from "@jarvis/shared";

const DEFAULT_IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".turbo",
  "dist",
  "build",
  ".DS_Store",
  // Windows equivalents: Explorer's per-folder view state, and the thumbnail cache.
  "desktop.ini",
  "Thumbs.db",
  "$RECYCLE.BIN",
  "System Volume Information",
]);

export interface DirectoryEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isFile: boolean;
  sizeBytes?: number;
  modifiedAt?: string;
}

export async function listDirectory(path: string): Promise<DirectoryEntry[]> {
  const entries = await readdir(path, { withFileTypes: true });
  const results: DirectoryEntry[] = [];
  for (const entry of entries) {
    const fullPath = join(path, entry.name);
    const info: DirectoryEntry = {
      name: entry.name,
      path: fullPath,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
    };
    if (entry.isFile()) {
      const s = await stat(fullPath);
      info.sizeBytes = s.size;
      info.modifiedAt = s.mtime.toISOString();
    }
    results.push(info);
  }
  return results;
}

const MAX_READ_BYTES = 2 * 1024 * 1024; // 2MB — plenty for text files, refuses to dump huge/binary files into context

export async function readTextFile(path: string): Promise<string> {
  const s = await stat(path);
  if (s.size > MAX_READ_BYTES) {
    throw new Error(`File too large to read directly (${s.size} bytes > ${MAX_READ_BYTES} byte limit): ${path}`);
  }
  return readFile(path, "utf8");
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content, "utf8");
}

export async function copyPath(source: string, destination: string): Promise<void> {
  await mkdir(join(destination, ".."), { recursive: true });
  await copyFile(source, destination);
}

export async function movePath(source: string, destination: string): Promise<void> {
  await mkdir(join(destination, ".."), { recursive: true });
  await rename(source, destination);
}

export async function makeDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export async function statPath(path: string): Promise<DirectoryEntry> {
  const s = await stat(path);
  return {
    name: basename(path),
    path,
    isDirectory: s.isDirectory(),
    isFile: s.isFile(),
    sizeBytes: s.isFile() ? s.size : undefined,
    modifiedAt: s.mtime.toISOString(),
  };
}

/**
 * Moves to the platform's undo bin rather than permanently deleting (PLAN.md §6 — Trash
 * files, don't hard-delete). The point of the capability is recoverability, so each platform
 * uses the bin the user already knows how to restore from.
 */
export async function trashPath(path: string): Promise<string> {
  return isWindows() ? recycleOnWindows(path) : trashOnDarwin(path);
}

async function trashOnDarwin(path: string): Promise<string> {
  const trashDir = join(homedir(), ".Trash");
  await mkdir(trashDir, { recursive: true });
  let destination = join(trashDir, basename(path));
  let suffix = 1;
  while (
    await access(destination, constants.F_OK)
      .then(() => true)
      .catch(() => false)
  ) {
    destination = join(trashDir, `${basename(path)}.${suffix}`);
    suffix += 1;
  }
  await rename(path, destination);
  return destination;
}

/**
 * The real Recycle Bin, via the shell API that Explorer itself uses.
 *
 * Moving the file into `C:\$Recycle.Bin` by hand would look equivalent and is not: the bin
 * only knows how to restore something if the accompanying `$I` metadata record exists, so a
 * hand-moved file becomes unrecoverable rubbish that still occupies the bin. `FileSystem
 * .DeleteDirectory/DeleteFile` with `RecycleOption.SendToRecycleBin` writes that record, so
 * "Restore" works in Explorer afterwards. `UIOption.OnlyErrorDialogs` keeps it from putting
 * a confirmation dialog on screen that nobody is there to answer.
 */
async function recycleOnWindows(path: string): Promise<string> {
  const info = await stat(path);
  const method = info.isDirectory() ? "DeleteDirectory" : "DeleteFile";
  const script = `
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::${method}(
  ${psLiteral(path)},
  [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
  [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)`;

  const result = await runPowerShell(script, { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`Could not move "${path}" to the Recycle Bin: ${result.stderr.trim()}`);
  }
  return "Recycle Bin";
}

/** A PowerShell single-quoted literal: only `'` is special inside one, doubled to escape. */
function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Permanent deletion — only ever invoked after explicit "dangerous"-tier approval. */
export async function deletePathPermanently(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

async function walk(root: string, maxDepth: number, currentDepth = 0): Promise<string[]> {
  if (currentDepth > maxDepth) return [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const paths: string[] = [];
  for (const entry of entries) {
    if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = join(root, entry.name);
    paths.push(fullPath);
    if (entry.isDirectory()) {
      paths.push(...(await walk(fullPath, maxDepth, currentDepth + 1)));
    }
  }
  return paths;
}

export interface SearchOptions {
  nameIncludes?: string;
  extension?: string;
  maxDepth?: number;
}

/** Simple recursive filename search (PLAN.md §43 — "latest PDF in Downloads" style lookups). */
export async function searchFiles(root: string, options: SearchOptions = {}): Promise<DirectoryEntry[]> {
  const paths = await walk(root, options.maxDepth ?? 4);
  const matches: DirectoryEntry[] = [];
  for (const path of paths) {
    const name = basename(path);
    if (options.nameIncludes && !name.toLowerCase().includes(options.nameIncludes.toLowerCase())) continue;
    if (options.extension && !name.toLowerCase().endsWith(options.extension.toLowerCase())) continue;
    matches.push(await statPath(path));
  }
  return matches.sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? ""));
}

/** Finds Git repositories under a root, most recently modified first (PLAN.md §9 — dynamic repo discovery). */
export async function findGitRepositories(root: string, maxDepth = 3): Promise<DirectoryEntry[]> {
  const paths = await walk(root, maxDepth);
  const repoRoots: string[] = [];
  for (const path of paths) {
    if (basename(path) === ".git") {
      repoRoots.push(join(path, ".."));
    }
  }
  const infos = await Promise.all(repoRoots.map((path) => statPath(path)));
  return infos.sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? ""));
}
