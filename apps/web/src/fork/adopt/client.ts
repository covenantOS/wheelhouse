import { useSyncExternalStore } from "react";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import type { AdoptPreview, AdoptResult, AdoptStatus } from "./model";

const ADOPT_PATH = "/api/slp-browser/adopt";

async function request<A>(path: string, method: "GET" | "POST", body?: unknown): Promise<A> {
  const bearer = await readDesktopPrimaryBearerToken();
  const response = await fetch(resolvePrimaryEnvironmentHttpUrl(`${ADOPT_PATH}${path}`), {
    method,
    credentials: bearer ? "omit" : "include",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(detail?.message ?? `Request failed: ${response.status}`);
  }
  return (await response.json()) as A;
}

const fetchAdoptStatus = () => request<AdoptStatus>("/status", "GET");

const fetchAdoptPreview = (overwrite: ReadonlyArray<string> = []) =>
  request<AdoptPreview>("/preview", "POST", { overwrite });

const applyAdoption = (overwrite: ReadonlyArray<string> = []) =>
  request<AdoptResult>("/apply", "POST", { overwrite });

const dismissAdoption = () => request<{ ok: true }>("/dismiss", "POST", {});

export interface AdoptState {
  readonly status: AdoptStatus | null;
  readonly preview: AdoptPreview | null;
  readonly result: AdoptResult | null;
  readonly busy: boolean;
  readonly error: string | null;
}

let state: AdoptState = { status: null, preview: null, result: null, busy: false, error: null };
const listeners = new Set<() => void>();

const set = (patch: Partial<AdoptState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";

export const refreshAdopt = async (): Promise<AdoptStatus | null> => {
  try {
    const status = await fetchAdoptStatus();
    set({ status, error: null });
    return status;
  } catch (error) {
    set({ error: message(error) });
    return null;
  }
};

export const previewAdopt = async (overwrite: ReadonlyArray<string> = []) => {
  set({ busy: true, error: null });
  try {
    set({ preview: await fetchAdoptPreview(overwrite), busy: false });
  } catch (error) {
    set({ busy: false, error: message(error) });
  }
};

export const runAdopt = async (
  overwrite: ReadonlyArray<string> = [],
): Promise<AdoptResult | null> => {
  set({ busy: true, error: null });
  try {
    const result = await applyAdoption(overwrite);
    set({ result, preview: result, busy: false });
    await refreshAdopt();
    return result;
  } catch (error) {
    set({ busy: false, error: message(error) });
    return null;
  }
};

export const skipAdopt = async () => {
  await dismissAdoption().catch(() => undefined);
  await refreshAdopt();
};

const subscribe = (listener: () => void) => {
  if (listeners.size === 0 && state.status === null) void refreshAdopt();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useAdopt = (): AdoptState => useSyncExternalStore(subscribe, () => state);
