// @effect-diagnostics nodeBuiltinImport:off - this module is the desktop's file boundary for the native lane: its vision images and launch list live on local disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { app } from "electron";

import type { NativeLaunchEntry } from "@t3tools/contracts";

export const distDir = (): string => __dirname;

export const join = NodePath.join;

export const nativeRoot = (): string => NodePath.join(app.getPath("userData"), "wheelhouse-native");

export const ensureDir = (dir: string): Promise<unknown> => NodeFSP.mkdir(dir, { recursive: true });

export const readLaunchList = async (file: string): Promise<NativeLaunchEntry[] | null> => {
  try {
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as NativeLaunchEntry[]) : null;
  } catch {
    return null;
  }
};

export const writeLaunchList = async (
  file: string,
  entries: ReadonlyArray<NativeLaunchEntry>,
): Promise<void> => {
  await ensureDir(NodePath.dirname(file));
  await NodeFSP.writeFile(file, JSON.stringify(entries, null, 2));
};

/** Drop any directory parts: worker-chosen names only ever land inside `dir`. */
export const writePngFile = async (dir: string, file: string, png: Uint8Array): Promise<string> => {
  const target = NodePath.join(dir, file.split(/[\\/]/).pop() ?? "capture.png");
  await ensureDir(NodePath.dirname(target));
  await NodeFSP.writeFile(target, png);
  return target;
};
