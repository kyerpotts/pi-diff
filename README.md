# pi-diff

Prompt-cycle workspace diff sidebar for pi.

`pi-diff` snapshots files lazily as tools mutate them, then shows the net prompt-cycle changes in a right-hand sidebar. `write` and `edit` are tracked per file just before they run, while broader mutators like `bash` fall back to a full workspace sync after the tool completes. It is designed to feel native to pi: full-height, keyboard navigable, theme-aware, and rendered with pi's built-in diff renderer.

## Features

- tracks prompt-cycle file deltas without a full workspace scan on every prompt
- captures `edit` and `write` changes per file, with full-workspace fallback after broader mutators like `bash` or unknown custom tools
- auto-opens when a prompt cycle changes files
- inline diff viewer with line numbers and pi-native fragment highlighting for true single-line replacements
- deleted and binary-file changes supported
- remembers the last diff in session state
- built-in self-test command for viewer regression checks

## Install

Before first publish, replace the placeholder package/repository fields in `package.json`:

- `@your-npm-username/pi-diff`
- `kyerpotts/pi-diff`

Then users can install with:

```bash
pi install npm:@your-npm-username/pi-diff
```

Or try it without installing globally:

```bash
pi -e npm:@your-npm-username/pi-diff
```

## Commands and shortcuts

- `Ctrl+Alt+D` — toggle the sidebar
- `Ctrl+Shift+Alt+D` — focus/unfocus the sidebar
- `/diff-sidebar` — toggle the sidebar
- `/diff-sidebar-focus` — focus/unfocus the sidebar
- `/diff-sidebar-selftest` — load a synthetic diff cycle for regression testing the viewer

When focused:
- `Tab` or `←/→` — switch between file list and inline viewer
- file list: `↑↓`, `PgUp`, `PgDn`, `Home`, `End`
- inline viewer: `↑↓`, `PgUp`, `PgDn`, `Home`, `End`
- `Esc` — unfocus the sidebar

## Package layout

- `extensions/pi-diff/` — publishable extension source
- `.pi/extensions/pi-diff/index.ts` — local development shim so `/reload` still works in this repo
- sample markdown/text files in the repo root — local fixtures for interactive testing, not included in the npm package

## Local development

Use the local shim for hot reload in this repo:

```bash
/reload
```

Or launch pi directly against the publishable extension entry point:

```bash
pi -e ./extensions/pi-diff/index.ts -p "test"
```

Run the built-in viewer regression fixture:

```text
/diff-sidebar-selftest
```

## Publish to npm

This repo is scaffolded for tag-based npm publishing via GitHub Actions.

1. Create an npm account.
2. Replace the placeholder package name in `package.json` with your real scope, typically:
   - `@your-npm-username/pi-diff`
3. Create a GitHub repository named `pi-diff` and push this repo there.
4. In the GitHub repo settings, add a repository secret:
   - `NPM_TOKEN` — an npm automation token with publish access
5. Bump `package.json` version.
6. Push a matching git tag:

```bash
git tag v0.1.0
git push origin main --tags
```

The publish workflow verifies that the tag matches `package.json` and then runs:

```bash
npm publish --access public --provenance
```

## Workflows

- `.github/workflows/ci.yml` — validates package metadata and runs `npm pack --dry-run`
- `.github/workflows/publish.yml` — publishes to npm on version tags like `v0.1.0`

## License

Apache-2.0

## Limitations

- `.git/` is skipped during snapshotting
- external file mutations that happen outside pi tools are best-effort rather than guaranteed
- binary files show synthetic placeholder lines rather than textual diffs
- very large text diffs may fall back to an approximate mode to avoid excessive memory use
