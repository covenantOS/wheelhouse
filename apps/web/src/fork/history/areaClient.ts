import type { WheelhouseArea } from "@t3tools/contracts";

/**
 * The renderer side of the wave 2 area bridge. The preload exposes
 * `desktopBridge.wheelhouseAreas`; in a plain browser (the site's demo, a test) it is absent and
 * every call resolves to `null`, so a lane's UI collapses instead of throwing.
 */
export type AreaInvokeResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: "unavailable" | "error"; readonly message: string };

export interface AreaClient {
  readonly available: boolean;
  readonly invoke: <A>(area: WheelhouseArea, method: string, input?: unknown) => Promise<A | null>;
  readonly invokeResult?: <A>(
    area: WheelhouseArea,
    method: string,
    input?: unknown,
  ) => Promise<AreaInvokeResult<A>>;
  readonly on: (
    area: WheelhouseArea,
    event: string,
    listener: (payload: unknown) => void,
  ) => () => void;
}

const bridge = (): Window["desktopBridge"] | undefined =>
  typeof window === "undefined" ? undefined : window.desktopBridge;

/** A visual test renders the lane's panels without a desktop preload; it installs its own client. */
let installed: AreaClient | null = null;

export const installAreaClient = (client: AreaClient | null): void => {
  installed = client;
};

const areas = () => installed ?? bridge()?.wheelhouseAreas;

export const invokeAreaResult = async <A>(
  area: WheelhouseArea,
  method: string,
  input?: unknown,
): Promise<AreaInvokeResult<A>> => {
  if (!areaClient.available) {
    return {
      ok: false,
      reason: "unavailable",
      message: `Bridge for ${area}.${method} is unavailable.`,
    };
  }
  if (areaClient.invokeResult !== undefined) {
    return areaClient.invokeResult<A>(area, method, input);
  }
  try {
    const value = await areaClient.invoke<A>(area, method, input);
    if (value === null) {
      return {
        ok: false,
        reason: "error",
        message: `Bridge call ${area}.${method} failed without a response.`,
      };
    }
    return { ok: true, value };
  } catch (cause) {
    return {
      ok: false,
      reason: "error",
      message: cause instanceof Error ? cause.message : String(cause),
    };
  }
};

export const areaClient: AreaClient = {
  get available() {
    return areas() !== undefined;
  },
  invoke: async <A>(area: WheelhouseArea, method: string, input?: unknown): Promise<A | null> => {
    const live = areas();
    if (live === undefined) return null;
    try {
      return (await live.invoke(area, method, input)) as A;
    } catch {
      return null;
    }
  },
  invokeResult: async <A>(
    area: WheelhouseArea,
    method: string,
    input?: unknown,
  ): Promise<AreaInvokeResult<A>> => {
    const live = areas();
    if (live === undefined) {
      return {
        ok: false,
        reason: "unavailable",
        message: `Bridge for ${area}.${method} is unavailable.`,
      };
    }
    try {
      const value = (await live.invoke(area, method, input)) as A;
      if (value === null || value === undefined) {
        return {
          ok: false,
          reason: "error",
          message: `Bridge call ${area}.${method} returned no data.`,
        };
      }
      return { ok: true, value };
    } catch (cause) {
      return {
        ok: false,
        reason: "error",
        message: cause instanceof Error ? cause.message : String(cause),
      };
    }
  },
  on: (area, event, listener) => {
    const live = areas();
    if (live === undefined) return () => undefined;
    return live.on(area, event, listener);
  },
};
