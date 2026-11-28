/* oxlint-disable shadcn/no-unknown-classes -- Panel classes are defined in the Carbon Copy skin. */
import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";

/**
 * The composer a panel shows before it has a thread. The first keystroke starts the thread; the
 * text typed meanwhile moves into the thread's real composer when it mounts.
 */
export function PanelDraftComposer(props: {
  readonly creating: boolean;
  readonly onStart: () => void;
  readonly onDraftChange: (text: string) => void;
  readonly onSetUpAgent?: (() => void) | undefined;
}) {
  const [text, setText] = useState("");
  return (
    <div className="slp-panel-draft">
      <div className="slp-panel-draft-spacer" />
      <form
        className="slp-panel-draft-box"
        onSubmit={(event) => {
          event.preventDefault();
          props.onStart();
        }}
      >
        <textarea
          aria-label="Message the agent"
          placeholder="Ask about this page, or tell the agent what to do"
          rows={2}
          value={text}
          autoFocus
          onChange={(event) => {
            setText(event.target.value);
            props.onDraftChange(event.target.value);
            if (event.target.value.trim().length > 0) props.onStart();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              props.onStart();
            }
          }}
        />
        <div className="slp-panel-draft-bar">
          <span>{props.creating ? "Starting a thread" : "Enter to send"}</span>
          <Button
            type="submit"
            size="icon-xs"
            aria-label="Send"
            disabled={text.trim().length === 0}
          >
            <ArrowUpIcon />
          </Button>
        </div>
      </form>
      {props.onSetUpAgent === undefined ? null : (
        <button type="button" className="slp-panel-draft-setup" onClick={props.onSetUpAgent}>
          Set up an agent
        </button>
      )}
    </div>
  );
}
