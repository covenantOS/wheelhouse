/**
 * The few Win32 calls xa11y does not cover, behind ffi-rs the way
 * `electron/WindowsForeground.ts` does it. Loads lazily, importing this file on Linux is
 * safe; calling `loadWin32` throws `unsupported-platform`.
 */

export interface Win32Api {
  /** GetLastInputInfo's dwTime, ticks of the last real input event on this desktop. */
  readonly lastInputTick: () => number;
  /** GetForegroundWindow's owning pid (null when nothing is foreground). */
  readonly foregroundPid: () => number | null;
  /** TokenElevation for a pid; null when the process cannot be opened (treat as elevated). */
  readonly isElevated: (pid: number) => boolean | null;
}

export const loadWin32 = async (): Promise<Win32Api> => {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- ffi-rs loads Windows DLLs only; this is the OS boundary check.
  if (process.platform !== "win32")
    throw new Error("unsupported-platform: native window control is Windows-only");
  const { DataType, load, open } = await import("ffi-rs");
  open({ library: "user32", path: "user32.dll" });
  open({ library: "kernel32", path: "kernel32.dll" });
  open({ library: "advapi32", path: "advapi32.dll" });

  const lastInputTick = (): number => {
    // LASTINPUTINFO is { UINT cbSize; DWORD dwTime; }, 8 bytes.
    const buf = Buffer.alloc(16);
    buf.writeUInt32LE(8, 0);
    const ok = load({
      library: "user32",
      funcName: "GetLastInputInfo",
      retType: DataType.Boolean,
      paramsType: [DataType.U8Array],
      paramsValue: [buf],
    }) as boolean;
    if (!ok) return -1;
    return buf.readUInt32LE(4);
  };

  const foregroundPid = (): number | null => {
    const hwnd = load({
      library: "user32",
      funcName: "GetForegroundWindow",
      retType: DataType.BigInt,
      paramsType: [],
      paramsValue: [],
    }) as bigint;
    if (hwnd === 0n) return null;
    const pidBuf = Buffer.alloc(4);
    load({
      library: "user32",
      funcName: "GetWindowThreadProcessId",
      retType: DataType.U32,
      paramsType: [DataType.BigInt, DataType.U8Array],
      paramsValue: [hwnd, pidBuf],
    });
    const pid = pidBuf.readUInt32LE(0);
    return pid === 0 ? null : pid;
  };

  const isElevated = (pid: number): boolean | null => {
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const TOKEN_QUERY = 0x0008;
    const TOKEN_ELEVATION = 20;
    const handle = load({
      library: "kernel32",
      funcName: "OpenProcess",
      retType: DataType.BigInt,
      paramsType: [DataType.U32, DataType.Boolean, DataType.U32],
      paramsValue: [PROCESS_QUERY_LIMITED_INFORMATION, false, pid],
    }) as bigint;
    if (handle === 0n) return null; // cannot even open, almost certainly elevated/system
    const closeHandle = (h: bigint) =>
      load({
        library: "kernel32",
        funcName: "CloseHandle",
        retType: DataType.Boolean,
        paramsType: [DataType.BigInt],
        paramsValue: [h],
      });
    try {
      const tokenOut = Buffer.alloc(8);
      const ok = load({
        library: "advapi32",
        funcName: "OpenProcessToken",
        retType: DataType.Boolean,
        paramsType: [DataType.BigInt, DataType.U32, DataType.U8Array],
        paramsValue: [handle, TOKEN_QUERY, tokenOut],
      }) as boolean;
      if (!ok) return null;
      const token = tokenOut.readBigUInt64LE(0);
      try {
        const elevation = Buffer.alloc(4);
        const sizeOut = Buffer.alloc(4);
        const got = load({
          library: "advapi32",
          funcName: "GetTokenInformation",
          retType: DataType.Boolean,
          paramsType: [
            DataType.BigInt,
            DataType.I32,
            DataType.U8Array,
            DataType.U32,
            DataType.U8Array,
          ],
          paramsValue: [token, TOKEN_ELEVATION, elevation, 4, sizeOut],
        }) as boolean;
        if (!got) return null;
        return elevation.readUInt32LE(0) !== 0;
      } finally {
        closeHandle(token);
      }
    } finally {
      closeHandle(handle);
    }
  };

  return { lastInputTick, foregroundPid, isElevated };
};
