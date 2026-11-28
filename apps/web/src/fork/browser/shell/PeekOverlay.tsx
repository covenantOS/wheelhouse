/* oxlint-disable shadcn/no-unknown-classes -- Peek layout is defined in browserShell.css and the Carbon Copy skin. */
import type { BrowserItemId } from "@t3tools/contracts";
import { Expand, X } from "lucide-react";
import { useEffectEvent, useLayoutEffect } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { PEEK_ENTER, PEEK_EXIT, useSurfaceMotion } from "../../design/surfaceMotion";
import { TabSurface } from "../tabHost";

export function PeekOverlay(props: {
  readonly itemId: BrowserItemId;
  readonly title: string;
  readonly closing?: boolean;
  readonly onExpand: () => void;
  readonly onClose: () => void;
  readonly onClosed?: () => void;
}) {
  const { itemId, title, closing = false, onExpand, onClose, onClosed } = props;
  const surface = useSurfaceMotion();

  const playMotion = useEffectEvent((isClosing: boolean) => {
    if (isClosing) surface.play(PEEK_EXIT, onClosed);
    else surface.play(PEEK_ENTER);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the Peek page's lease motion on open and on close, then hands the close back to the shell
  useLayoutEffect(() => {
    playMotion(closing);
  }, [closing]);

  return (
    <>
      <div className={cn("slp-peek-layer", closing && "is-closing")} role="presentation">
        <button
          type="button"
          className="slp-peek-backdrop"
          aria-label="Close Peek"
          onClick={onClose}
        />
        <section
          className="slp-peek"
          role="dialog"
          aria-modal="true"
          aria-label={`Peek: ${title}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        >
          <TabSurface
            itemId={itemId}
            visible
            className="slp-peek-surface"
            cornerRadius={14}
            zIndex={62}
            {...(surface.motion === undefined ? {} : { motion: surface.motion })}
          />
        </section>
      </div>
      <header className={cn("slp-peek-toolbar", closing && "is-closing")}>
        <strong>Peek</strong>
        <span>{title}</span>
        <Button variant="secondary" size="xs" onClick={onExpand}>
          <Expand /> Expand
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Close Peek" onClick={onClose}>
          <X />
        </Button>
      </header>
    </>
  );
}
