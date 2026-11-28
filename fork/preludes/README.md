# Preludes

Each `<persona>.md` file in this directory is the stable system prompt prefix for one Wheelhouse by Keystone persona. The server builder (`apps/server/src/fork/fabric/prelude.ts`) compiles it into the exact bytes every agent of that persona starts with, so prompt prefix caches hit on the first turn of a new session.

## Input format

The builder takes a `PreludeInput` (`packages/contracts/src/fork/fabric.ts`):

- `persona`: the file name without `.md`.
- `system`: this file's text. The builder converts CRLF to LF, strips trailing spaces on each line, and ends the text with exactly one newline.
- `tools`: the frozen tool list for the session (`name`, `description`, `inputSchema`). The builder sorts it by name and writes each input schema as canonical JSON (keys sorted at every depth). Duplicate names are an error.
- `memory`: the snapshot taken at session start (`AGENTS.md`, the persona's skills list), sorted by name.

Output order: system text, `## Tools`, `## Memory`. The SHA-256 of the output is the thread's `preludeHash`; a later turn with another hash emits `cache.prelude_changed`.

## Rules for prelude files

- No date, time, run id, thread id, host name or any other value that changes between sessions. Those go after the prelude, in the per-agent variables.
- No secrets, customer data or personal data.
- Edits change every hash for that persona and cost one cold cache turn per agent; batch them.
- `README.md` is documentation, not a persona.

## Personas

`apps/server/src/fork/fabric/personas.ts` binds each built-in persona to its prelude file (`default`, `seo-auditor`, `bookkeeper`, `outreach-drafter`, and `researcher`), while `bot.md` and `site-fixer.md` serve specialized Wheelhouse agent workflows. A persona's tool allowlist, model route and approval policy live in code rather than prelude text, so editing policy never invalidates a prelude hash. `GET /api/slp-browser/fabric/prelude?persona=<id>` returns the frozen prelude shared by the panel and spawned subagents.
