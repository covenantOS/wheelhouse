/* oxlint-disable shadcn/no-unknown-classes -- Mission classes are defined in mission.css. */
import { MissionThumbnailResult } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { CSSProperties } from "react";
import { useSyncExternalStore } from "react";

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";
import { cn } from "~/lib/utils";

function thumbnailUrl(path: string): string | null {
  if (path.startsWith("demo:")) return null;
  if (/^(https?:|data:image\/|blob:)/.test(path)) return path;
  if (path.startsWith("/api/")) {
    try {
      return resolvePrimaryEnvironmentHttpUrl(path);
    } catch {
      return null;
    }
  }
  return null;
}

const decodeThumbnail = Schema.decodeUnknownOption(MissionThumbnailResult);
const thumbnailSources = new Map<string, string>();
const pendingThumbnails = new Set<string>();
const thumbnailListeners = new Set<() => void>();

async function loadThumbnail(path: string): Promise<void> {
  try {
    const bearer = await readDesktopPrimaryBearerToken();
    const response = await fetch(resolvePrimaryEnvironmentHttpUrl(path), {
      credentials: bearer ? "omit" : "include",
      ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
    });
    if (!response.ok) return;
    const result = decodeThumbnail(await response.json());
    if (Option.isSome(result)) thumbnailSources.set(path, result.value.imageDataUrl);
  } catch {}
}

function subscribeThumbnails(listener: () => void): () => void {
  thumbnailListeners.add(listener);
  return () => thumbnailListeners.delete(listener);
}

function readThumbnail(path: string): string | null {
  const cached = thumbnailSources.get(path);
  if (cached !== undefined) return cached;
  if (!pendingThumbnails.has(path)) {
    pendingThumbnails.add(path);
    void loadThumbnail(path).finally(() => {
      pendingThumbnails.delete(path);
      for (const listener of thumbnailListeners) listener();
    });
  }
  return null;
}

function AuthorizedThumbnail({
  path,
  label,
  className,
}: {
  readonly path: string;
  readonly label: string;
  readonly className?: string;
}) {
  const imageDataUrl = useSyncExternalStore(
    subscribeThumbnails,
    () => readThumbnail(path),
    () => null,
  );
  if (imageDataUrl === null) {
    return <div className={cn("wh-thumb is-off", className)} role="img" aria-label={label} />;
  }
  return (
    <img className={cn("wh-thumb", className)} src={imageDataUrl} alt={label} draggable={false} />
  );
}

export function Thumb({
  path,
  label,
  className,
  live = false,
}: {
  readonly path: string | null;
  readonly label: string;
  readonly className?: string;
  readonly live?: boolean;
}) {
  if (path === null)
    return <div className={cn("wh-thumb is-off", className)} role="img" aria-label={label} />;
  if (path.startsWith("/api/")) {
    return (
      <AuthorizedThumbnail
        key={path}
        path={path}
        label={label}
        {...(className === undefined ? {} : { className })}
      />
    );
  }
  const url = thumbnailUrl(path);
  if (url)
    return <img className={cn("wh-thumb", className)} src={url} alt={label} draggable={false} />;
  const [, hue = "0", variant = "0"] = path.split(":");
  return (
    <div
      className={cn("wh-thumb", "is-demo", live && "is-live", className)}
      role="img"
      aria-label={label}
      style={{ "--thumb-hue": hue, "--thumb-variant": variant } as CSSProperties}
    >
      <span className="wh-thumb-bar" />
      <span className="wh-thumb-lines" />
    </div>
  );
}
