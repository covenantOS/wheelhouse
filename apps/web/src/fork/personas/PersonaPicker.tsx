/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in personas.css and design.css. */
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { Surface } from "../design/primitives/Surface";
import type { ForkSlotProps } from "../slots";
import {
  askLine,
  FALLBACK_PERSONAS,
  fetchPersonas,
  SPEED_LABEL,
  type PersonaView,
} from "./personaCatalog";
import { FanoutPanelBoard } from "./FanoutStrip";
import { setActivePersona, useActivePersona } from "./personaStore";

export interface PersonaListProps {
  readonly personas: ReadonlyArray<PersonaView>;
  readonly activeId: string;
  readonly onPick: (id: string) => void;
  readonly onClose?: () => void;
  readonly className?: string;
}

/** The persona list: name, what it is for, how fast it runs and what it always asks about. */
function PersonaList({ personas, activeId, onPick, onClose, className }: PersonaListProps) {
  const listId = useId();
  const [cursor, setCursor] = useState(() =>
    Math.max(
      0,
      personas.findIndex((persona) => String(persona.id) === activeId),
    ),
  );
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus to the row the arrow keys chose
  useEffect(() => {
    refs.current[cursor]?.focus({ preventScroll: true });
  }, [cursor]);
  const move = (delta: number) =>
    setCursor((value) => (value + delta + personas.length) % personas.length);
  return (
    <Surface
      level="popover"
      className={cn("wh-persona-list", className)}
      role="listbox"
      aria-label="Personas"
      aria-activedescendant={`${listId}-${String(cursor)}`}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          move(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          move(-1);
        } else if (event.key === "Escape") {
          event.preventDefault();
          onClose?.();
        }
      }}
    >
      {personas.map((persona, index) => {
        const active = String(persona.id) === activeId;
        return (
          <button
            key={String(persona.id)}
            id={`${listId}-${String(index)}`}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="option"
            aria-selected={active}
            tabIndex={index === cursor ? 0 : -1}
            disabled={!persona.available}
            className={cn("wh-persona-row", active && "is-active", !persona.available && "is-off")}
            onClick={() => onPick(String(persona.id))}
          >
            <span className="wh-persona-mark" aria-hidden />
            <span className="wh-persona-text">
              <span className="wh-persona-name">{persona.name}</span>
              <span className="wh-persona-desc">{persona.description}</span>
              <span className="wh-persona-ask">{askLine(persona)}</span>
            </span>
            <span className="wh-persona-speed">
              {persona.available
                ? (SPEED_LABEL[String(persona.speed)] ?? String(persona.speed))
                : "No prelude yet"}
            </span>
          </button>
        );
      })}
    </Surface>
  );
}

/** The panel's persona chip: shows who the next task runs as; opens the list. */
export function PersonaPanelTop(_props: ForkSlotProps) {
  const activeId = useActivePersona();
  const [personas, setPersonas] = useState<ReadonlyArray<PersonaView>>(FALLBACK_PERSONAS);
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the server's persona list once per mount
  useEffect(() => {
    const controller = new AbortController();
    void fetchPersonas(controller.signal).then((list) => {
      if (!controller.signal.aborted) setPersonas(list);
    });
    return () => controller.abort();
  }, []);
  const active = personas.find((persona) => String(persona.id) === activeId) ?? personas[0];
  return (
    <div className="wh-persona-top">
      <button
        type="button"
        className="wh-persona-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="wh-persona-mark" aria-hidden />
        <span className="wh-persona-chip-name">{active?.name ?? "Wheelhouse agent"}</span>
        <span className="wh-persona-chip-caret" aria-hidden />
      </button>
      {open ? (
        <PersonaList
          className="wh-persona-pop"
          personas={personas}
          activeId={activeId}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            setActivePersona(id);
            setOpen(false);
          }}
        />
      ) : null}
      <FanoutPanelBoard />
    </div>
  );
}
