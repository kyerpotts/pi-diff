# Next session refactor brief

Goal: perform a maintainability refactor that reduces tech debt and cognitive load without changing user-visible behavior.

## Current verified state

- Primary access shortcut is now `Ctrl+.`.
  - Behavior: hidden -> show + focus, visible -> hide.
- Focus navigation while the sidebar is visible uses vim-style window keys.
  - `Ctrl+L` focuses the diff sidebar.
  - `Ctrl+H` returns focus to the editor.
- Secondary toggle shortcut remains `Ctrl+Alt+D`.
- Slash commands are unchanged.
- Core regression tests are in place and passing via `npm test`.

## Files changed in the previous session

- `extensions/pi-diff/index.ts`
  - added `Ctrl+.` primary access shortcut
  - kept `Ctrl+Alt+D` as the secondary toggle shortcut
  - updated status hint text
  - normalized local imports to include `.ts`
- `README.md`
  - updated documented shortcuts
- `package.json`
  - added `npm test`
- `extensions/pi-diff/inline-diff.ts`
  - extracted pure inline diff building logic so it can be tested without the pi runtime renderer
- `extensions/pi-diff/diff.ts`
  - now focuses on viewer rendering and re-exports `buildInlineDiff`
- `tests/diff.test.ts`
- `tests/snapshot.test.ts`
- `tests/git.test.ts`

## What is covered by automated tests

`npm test` currently protects:

- inline diff generation behavior
- approximate diff fallback behavior
- workspace snapshot diff classification
- binary/text change placeholders
- git diff loading for:
  - non-repo directories
  - tracked modifications
  - staged files before the first commit
  - tracked deletions
  - untracked-file exclusion

Important: current tests do **not** directly cover the extension lifecycle/UI wiring in `extensions/pi-diff/index.ts`, `extensions/pi-diff/sidebar.ts`, or `extensions/pi-diff/git-poll.ts`.

## Recommended refactor scope

Recommended next move: refactor `extensions/pi-diff/index.ts` first, but keep it mechanical and responsibility-oriented.

Suggested split:

1. keep `extensions/pi-diff/index.ts` as a thin composition/registration entrypoint
2. extract sidebar visibility/focus/view/polling coordination into a dedicated module
3. extract prompt-cycle/workspace mutation tracking into a dedicated module
4. extract command/shortcut registration helpers so the command section is not mixed with lifecycle state transitions
5. avoid changing behavior, persisted state shape, or command names

Do **not** start with a large rewrite of `git-poll.ts` unless the entrypoint refactor forces it. That module is large, but the current test coverage does not protect it well enough for a broad refactor in the same pass.

## Constraints to preserve

- preserve shortcut behavior:
  - `Ctrl+.` toggles visibility and focuses on open
  - `Ctrl+H` / `Ctrl+L` move focus between editor and sidebar while visible
  - `Ctrl+Alt+D` secondary toggle
- preserve slash commands:
  - `/diff-sidebar`
  - `/diff-sidebar-focus`
  - `/diff-sidebar-view prompt|git`
  - `/diff-sidebar-refresh`
  - `/diff-sidebar-live-poll on|off|toggle`
  - `/diff-sidebar-selftest`
- preserve `PersistedState.version = 4`
- preserve `STATE_ENTRY_TYPE = "pi-diff-sidebar-state"`
- preserve runtime guard behavior via `__piDiffRuntimeGuard__`
- preserve current git diff polling and revision semantics
- preserve current no-HEAD repo behavior
- preserve current trailing-newline diff behavior unless intentionally changed and tests are updated

## Manual verification to run after the refactor

1. `npm test`
2. `/reload`
3. `/diff-sidebar-selftest`
4. press `Ctrl+.` repeatedly and verify:
   - hidden -> opens and focuses
   - visible -> hides
5. with the sidebar visible, verify focus navigation:
   - `Ctrl+L` focuses the sidebar
   - `Ctrl+H` returns focus to the editor
6. press `Ctrl+Alt+D` and verify toggle still works
7. switch between prompt-cycle and git diff tabs
8. trigger `/diff-sidebar-refresh`
9. toggle `/diff-sidebar-live-poll toggle`

## Refactor style guidance

- prefer small, reversible extractions
- preserve local naming unless a rename clearly reduces confusion
- avoid speculative abstractions
- group code by responsibility, not by generic layering
- keep data-flow obvious
- every moved block should still map clearly back to current behavior

## Starting points

Read these first:

- `extensions/pi-diff/index.ts`
- `extensions/pi-diff/sidebar.ts`
- `extensions/pi-diff/git-poll.ts`
- `tests/diff.test.ts`
- `tests/snapshot.test.ts`
- `tests/git.test.ts`

If the refactor begins to touch behavior instead of structure, stop and narrow the scope.
