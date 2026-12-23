# deluge.quest

Browser-first toolset for the Synthstrom Deluge. A static Astro + Svelte site (`web/`) is the
product; a Python package (`deluge_tools/`) supplies the file-format logic, shipped into the
browser as a Pyodide wheel and also exposed as CLIs for local use.

## ⚠️ Keep This File Current

**This document is part of the work, not a description of it.** It drifted badly once already —
it described a 4-page site with one Svelte component long after the site had grown to 10 pages
and 8 components, and the largest file in the repo went unmentioned. That cost real context.

Update this file **in the same change** that causes the drift, whenever you:

- add, remove, or rename a page in `web/src/pages/` or a component in `web/src/components/`
- add or remove a module in `web/src/lib/` or `deluge_tools/`
- add, remove, or rename a CLI entrypoint in `pyproject.toml`
- change the Python↔JS contract in `pyodide.ts` (new bridge function, changed payload shape)
- change how state crosses pages (`cardStore`, IndexedDB schema, cache keys)
- fix or discover something in **Known Issues**
- change a dependency, the build pipeline, or the deploy target

If you finish a task and this file no longer matches the repo, the task is not finished. When
in doubt, verify against the tree (`ls web/src/components web/src/pages`, `grep '\[project.scripts\]' -A6 pyproject.toml`)
rather than trusting what's written here.

## Quick Start

```bash
just setup          # uv venv + uv pip install -e ".[dev]" + npm install
just check          # ruff + pyright + pytest + biome + svelte-check + vitest, plus line-coverage floors
just web-dev        # Astro dev server at localhost:4321
just build          # rebuild wheel, then static build
just coverage       # pytest + vitest coverage (+ real-Pyodide integration test), merged into one local HTML report
```

`justfile` is the task runner of record — prefer it over remembering raw commands. Raw
equivalents:

```bash
uv venv && source .venv/bin/activate && uv pip install -e ".[dev]"
.venv/bin/pytest tests/ -v
cd web && npm run dev
```

## Architecture

Two halves joined by a wheel. The Python does format work; the Svelte does everything a user
actually touches.

```
deluge_tools/           — pure-stdlib format logic (except music21/mido, CLI-only)
  parser.py             — XML → Song dataclasses. TICKS_PER_QUARTER=48, binary noteData /
                          clipInstances decoding, SoundPatch/OscPatch/PatchCable synth params
  converter.py          — Song → MusicXML (custom writer) or music21 Score (MIDI/Lilypond)
  musicxml_writer.py    — Custom MusicXML serializer (bypasses music21, divisions=48)
  analyzer.py           — Song → SongStats (BPM, key, scale, duration, instrument/note counts)
  card_scanner.py       — SD card tree → CardReport (unused samples, missing refs, reclaimable)
  midi_to_deluge.py     — MIDI → Deluge XML (reverse direction; needs mido)
  bridges.py            — JSON-in/JSON-out wrappers around analyzer/parser for pyodide.ts to call
  filesync.py           — pure-Python directory sync (rsync equivalent), used by cli_backup.py
                          when `rsync` isn't on PATH
  midi_presets.py       — c1.3 MIDI preset + device-definition XML writer (mirrors firmware
                          midi_instrument.cpp), plus HTML knob explainer
                          (template: midi_presets_explainer.html). Local-only, not in browser
  midi_preset_devices.py — CC tables + knob layouts for the owner's synths; `just midi-presets`
                          writes docs/midi-presets/{SD_CARD/,index.html}
  cli.py                — `deluge-score`   (argparse, MuseScore WSL launcher)
  cli_import.py         — `deluge-import`
  cli_stats.py          — `deluge-stats`   (directory scanner, table output)
  cli_clean.py          — `deluge-clean`   (card scan/cleanup)
  cli_backup.py         — `deluge-backup`  (git-based SD card backup)
  cli_quest.py          — `deluge-quest`   (lists all CLI entrypoints; discovery/help command)
tests/                  — one test_<module>.py per deluge_tools module (incl. every cli_*),
                          plus test_security; fixtures/ holds a real song XML
web/                    — Astro + Svelte, static, deployed to Vercel
  src/pages/            — one .astro shell per tool, each mounting one Svelte island
  src/components/       — the actual product (see table below)
  src/lib/              — shared TS (see table below)
  src/layouts/          — BaseLayout.astro (nav, footer, theme), ProseLayout.astro (Markdown pages)
  src/styles/           — design tokens (spacing scale --space-1..8, color palette, font faces)
  public/py/            — checked-in wheel loaded by Pyodide
  public/demo/          — bundled song XMLs for "try a demo" (see lib/demoSong.ts)
  public/audio/         — .mp3 demo tracks served by the home page player
  public/fonts/         — self-hosted DM Mono + DM Sans woff2 (no Google Fonts CDN dependency)
  build-wheel.sh        — packages deluge_tools as the wheel above
  vercel.json           — deploy config
  scripts/vendor-pyodide.mjs — copies Pyodide runtime into public/pyodide/ (predev/prebuild)
  scripts/lighthouse.ts      — Lighthouse floor on the built site (lighthouse.yml, `just web-lighthouse`)
  vendor/pyodide/       — committed, hash-pinned wheels npm's `pyodide` doesn't ship (micropip,
                          packaging, mido)
docs/handoffs/          — session handoff notes (BACKLOG.md is the running backlog)
docs/                   — web_architecture.md, deluge-backup.md
```

### Pages → components

Every tool page is a thin `.astro` shell wrapping `BaseLayout` plus a single Svelte island.
Prose-only pages are Markdown instead (see `/faq`).

| Page | Component | What it does |
|---|---|---|
| `/` | `DelugeUI.svelte` | Interactive 8×16 pad-grid with drum sounds (velocity gradient per 4×4 block), sidebar tools column, demo audio player |
| `/manage` | `CardScanner.svelte` | SD card management: sample browser, song sorting, broken ref display, analysis |
| `/stats` | `SongAnalyzer.svelte` | Batch song stats table over a card or file selection |
| `/preview` | `SongPreview.svelte` | Web Audio playback of a song with per-track mute/volume |
| `/kits` | `KitBuilder.svelte` | Build/edit Deluge kit XML from card samples (vim-style keys), 16-step drum sequencer with default 808 kit (synthesized drums, always visible) |
| `/patch` | `PatchGenerator.svelte` | Generate synth presets with live Web Audio preview |
| `/score` | `ScoreConverter.svelte` | Song XML → MusicXML download |
| `/import` | `MidiImporter.svelte` | MIDI → Deluge song XML |
| `/backup` | — | Prose tutorial: installing and using `deluge-backup` CLI, written for non-technical users |
| `/songs` | — | Song index: list of all tracks with links to individual pages |
| `/songs/[slug]` | `SongPlayer.svelte` | Shareable per-song page with mobile-friendly audio player, OG tags |
| `/changelog` | — | Content collection (`src/content/changelog/*.md`) rendered by `src/pages/changelog.astro`. Drop a `.md` with `title`, `date`, `tag` (feature/fix/improvement) frontmatter. RSS feed at `/changelog/rss.xml` (`@astrojs/rss`) |
| `/faq` | — | Hand-written prose. It is `src/pages/faq.md` (Markdown), rendered through `ProseLayout.astro` — edit the Markdown, not HTML |
| `404` | — | `src/pages/404.astro`. Static not-found page, plain `BaseLayout` wrapper, no Svelte island |

`/` and `/songs/[slug]` mount `DelugeUI` through `DelugeDeck.astro`, which adds an inline script that
sizes the deck before the island loads. Those pages pass `paintAfter="deck-fitted"` to `BaseLayout`, so
the browser waits for that script before its first paint. Without either, the page jumps on load.

**Prose pages are Markdown.** Drop a `.md` file in `src/pages/` with
`layout: ../layouts/ProseLayout.astro` plus `title` and `description` frontmatter — the title
becomes the `<h1>`, the nav/footer/theme come from `BaseLayout`, and all the prose styling is in
`ProseLayout`. No HTML to hand-write. Markdown has no link-target syntax, so a small inline
rehype plugin in `astro.config.mjs` adds `target="_blank" rel="noopener"` to any `http(s)://`
link at build time; that plugin is why `@astrojs/markdown-remark` is a dependency (Astro 7's
default Sätteri processor does not run rehype plugins).

`src/pages/audio/songs.json.ts` is an Astro endpoint that enumerates `public/audio/*.mp3` at
build time for the home-page player. `src/pages/songs/[slug].astro` generates one static page
per audio file for shareable song links.

### `web/src/lib/`

| Module | Role |
|---|---|
| `pyodide.ts` | The Python↔JS seam. Lazy singleton loader (from self-hosted `/pyodide/`) + 4 bridges: `analyzeStats`, `convertMidiToDelugeXml`, `inspectSong`, `convertToMusicXML`. Bridges covered by a real-Pyodide integration test, see Known Issues |
| `cardStore.ts` | Singleton `cardStore` — the SD card handle, sample index, and song cache, shared across `/manage`, `/stats`, `/kits`, `/preview`. Persists the `FileSystemDirectoryHandle` and a song-XML cache in IndexedDB (`deluge-card-store`, v2). Also exports `walkHandle()` for walking arbitrary directory handles (used by backup) and `APP_MANAGED_DIRS` |
| `softDelete.ts` | `moveToTrash(root, path)`, `restoreFile(root, path, xml)` — soft-delete to `SOFT_DELETE/` and restore with backup to `HISTORY_BACKUP/` |
| `patchAudio.ts` | Web Audio synth engine (subtractive + FM voices, envelopes) for `/patch` |
| `songAudio.ts` | Song-level scheduler over `patchAudio` voices + card samples for `/preview` |
| `kitXml.ts` | `Kit`/`KitRow` model and Deluge kit XML serialization for `/kits` |
| `drumSynth.ts` | Synthesized 808 drum sounds (kick, snare, hats, clap, rim, tom, cowbell) via `OfflineAudioContext`. `render808Buffers()` pre-renders all 8 into `AudioBuffer`s; `create808Kit()` returns a Kit with named rows; `DEFAULT_808_PATTERN` is a starter beat |
| `sequencerAudio.ts` | 16-step drum sequencer engine for `/kits`. `SequencerEngine` class: pattern state (toggle/clear/add/remove rows), Web Audio lookahead scheduling, sample loading via `FileSystemFileHandle` or direct `setBuffer()`, RAF-driven playhead. Persists pattern + BPM in `kit-builder-seq` localStorage |
| `padSounds.ts` | 8 Web Audio synth percussion sounds (kick, snare, hat, clap, tom, zap, blip, sweep) for the DelugeUI pad grid on `/songs/[slug]` pages. Velocity-to-glow mapping |
| `audioVisualizer.ts` | Canvas-based audio visualizer using `AnalyserNode` — frequency bars (gold/teal) when music plays, ambient wave when idle. Used on home page below the Deluge grid |
| `homeAudio.ts` | Singleton `homeAudio` — the site-wide `<audio>` player + Web Audio FX chain (filter, reverb, delay, analyser), song list, MediaSession wiring. Shared by the home page, the mini-player in `BaseLayout`, and `/songs/[slug]`. Also emits the song analytics events |
| `deckFit.ts` | `deckScale()` — how far the 900px Deluge shrinks to fit the window; used by `DelugeUI` and, with `fitDeck()`, inlined into the page by `DelugeDeck.astro` so the first paint is already the right size. Both must stay self-contained (their source text is shipped) |
| `padLayout.ts` | `phoneCell(row, col)` — where each home-page drum pad sits on a phone (≤520px), or null if hidden. Phones show 8 of 16 velocities per sound so pads stay over the 24px touch minimum |
| `screenGuard.ts` | `shouldSyncScreen(state)` — decides whether the DelugeUI screen may revert to song info, or is currently claimed by a held knob value or a hovered pad |
| `errors.ts` | `errorMessage(thrown, fallback)` and `isAbortError(thrown)` — narrow an `unknown` caught value without `any` |
| `analytics.ts` | Vercel Web Analytics wrapper. `track()` (never throws), `trackToolVisit()`, `trackToolAction()`, plus pure `crossedMarks()`/`percentPlayed()` for listen milestones |
| `demoSong.ts` | `DEMO_SONG`/`DEMO_SONGS` + `fetchDemoXml()` — bundled demo XMLs in `public/demo/`, used by `/preview`'s "try a demo" state |
| `channelLabels.ts` | `getChannelLabels()`/setter, `localStorage`-backed custom names for MIDI/CV channel numbers |

## Key Design Decisions

- **Browser-first.** The site is the product; the CLIs are a convenience over the same package.
  Anything user-facing goes in `web/`, and processing stays client-side — no uploads, no server.
- **Arrangement view only** for scores. Session/Clips view has no timeline — `NoArrangementError`
  if no `clipInstances`. `cardStore.songHasArrangement()` filters by regex on the raw XML so
  other pages can pre-filter without invoking Python.
- **Clips are first-class objects.** `Song.clips` indexed by position in `sessionClips`;
  `Instrument.clip_instances` references clips by index. Matches Deluge's own model.
- **Nothing is destroyed.** Card operations move files into `SOFT_DELETE/`, `REPAIR_BACKUP/`,
  or `HISTORY_BACKUP/` (all in `APP_MANAGED_DIRS`, never re-scanned).
  `restoreFile()` never overwrites an existing backup — a second restore of the same file lands
  at `NAME.XML.1`, or restoring twice would destroy the version the user started from.
- **Python↔JS is an untyped string seam.** `pyodide.ts` embeds Python in template literals and
  marshals via `JSON.stringify` + `pyodide.globals.set`. TS interfaces (`SongStats`, `PreviewTrack`)
  are hand-maintained mirrors of the Python dataclasses — change one, change the other, no
  compiler will catch it.
- **music21 `insert()` not `append()`** for absolute note positioning.
- **Grace notes** for sub-16th clusters that would collapse into false chords.

## Binary Formats (Big-Endian)

- **noteData**: 10-byte records — `uint32 position`, `uint32 length`, `uint8 velocity`, `uint8 lift_velocity`
- **noteDataWithLift**: 11-byte records (firmware 4.0+) — same fields + 1 trailing probability/condition byte (ignored). Used instead of `noteData` on newer-firmware songs; `_parse_clip_note_rows` falls back to it when `noteData` is absent.
- **clipInstances**: 12-byte records — `uint32 position`, `uint32 length`, `uint32 clip_index`. Bit 31 (`ARRANGEMENT_ONLY_FLAG = 0x80000000`) set means `clip_index` points into `arrangementOnlyTracks` (masked-off low bits = index there), not `sessionClips`.

## Known Issues

- ~~**Quantization drift**~~ **FIXED** — was rounding all notes to 16th grid (12 ticks), destroying triplet positions. Now uses music21's `quantize(quarterLengthDivisors=(3, 4, 6, 12))` which preserves both straight and triplet rhythms with proper tuplet notation.
- ~~**noteDataWithLift not supported**~~ **FIXED** — firmware 4.0+ note rows silently decoded to 0 notes.
- ~~**Named-preset instrument collision**~~ **FIXED** — firmware 4.0+ synths address by `presetName`/`presetFolder` instead of numeric `presetSlot` (which is absent); all such instruments collided on key `(-1, -1)` and overwrote each other.
- ~~**MIDI/CV channel collision**~~ **FIXED** — `midiChannel`/`cv` instruments also lack `presetSlot`; multiple channels collided the same way. Now keyed by `(type, channel)`.
- ~~**`arrangementOnlyTracks` ignored**~~ **FIXED** — clips dropped straight into the arranger (no session-view slot) live in a separate top-level `<arrangementOnlyTracks>` block; `clip_index` values with bit 31 set reference it. Previously unparsed → those clips (and any instrument's notes routed through them) showed as 0.
- ~~**Filter cutoff default not maxed**~~ **FIXED (×3)** — `homeAudio.initAudio()` creates a `BiquadFilterNode` whose default frequency is 350Hz, not 20kHz. Without an explicit `filterNode.frequency.value = 22050`, songs sound muffled. Regresses whenever `initAudio()` is rewritten — the fix is one line (`filterNode.frequency.value = 22050`) right after creating the node. Pages without knob UI (like `/songs/[slug]`) never called `updateFilter`, so the default stuck.
- ~~**System play/pause buttons broken**~~ **FIXED (×2)** — `initMediaSession()` registers `MediaSession` handlers for hardware play/pause/next/prev, but was only called from `reassertMediaSession()` which nothing invoked. Fix: call `this.initMediaSession()` inside `togglePlay()` on play start. Regresses whenever `togglePlay()` is rewritten — look for the `initMediaSession()` call.
- **Thin `web/` test coverage** — vitest is wired up (`web/src/lib/*.test.ts`, `just web-test`,
  `just check`). Every file in `web/src/lib/` has 100% line coverage. `pyodide.ts`'s 4 bridge
  functions (`analyzeStats`, `convertMidiToDelugeXml`, `inspectSong`, `convertToMusicXML`) are
  covered by a real-runtime integration test (`web/src/lib/pyodide.integration.test.ts`, real
  Pyodide/WASM + the real wheel, no DOM mocks) — run directly with `just web-test-pyodide`,
  or as part of `just coverage` (not part of `just check`, since it's the one recipe with
  out-of-repo network I/O on a cold cache). `loadPyodide()` itself (the browser
  loader/wiring) is still untested. Every `web/src/components/*.svelte` has a sibling
  `.test.ts` (see below), though depth varies; the largest components still carry a lot of
  logic that would be easier to test from `lib/` (backlog #7).
- **Line-coverage floors** — CI and `just check` fail below them: `fail_under` in
  `pyproject.toml` and `thresholds.lines` in `web/vitest.config.ts`. Raise them as coverage
  grows; never lower one to make a change pass. Write the missing tests.
- **Lighthouse floor** — `.github/workflows/lighthouse.yml` (PRs that touch `web/`) builds the site
  and runs `web/scripts/lighthouse.ts dist`: the floors in its `FLOORS` (performance 98, accessibility 100, best practices 96) on
  the home page, median of 3 mobile runs after a warm-up. Same locally: `just web-lighthouse`. The
  script is a copy of tarn's; keep them in step. Never lower a floor, fix the page. Best practices is 96, not 100, because
  the Umami script is refused on some machines, which logs a console error; CI scores 100.
- **Svelte component testing** — `@testing-library/svelte` + `@sveltejs/vite-plugin-svelte`
  (already a transitive dep via `@astrojs/svelte`) are wired into `web/vitest.config.ts`.
  Two non-obvious pieces were required to make `.svelte` files importable in tests at all:
  1. `plugins: [svelte()]` in `vitest.config.ts` — without it, `.svelte` imports fail to compile.
  2. `resolve: { conditions: ['browser'] }` — without it, Vite resolves Svelte's **server**
     build (`svelte/src/index-server.js`), which throws `lifecycle_function_unavailable` on
     `onMount`/`onDestroy` since those don't exist server-side.
  Pattern demonstrated in `web/src/components/SongPlayer.test.ts`: mock singleton modules
  (`homeAudio`, `cardStore`, etc.) with `vi.mock(...)`, mutate the mocked object's fields
  between assertions to simulate state changes, use `@testing-library/svelte`'s
  `render`/`fireEvent`/`screen`, and drive `requestAnimationFrame`-based loops by capturing
  and manually invoking the callback passed to a mocked `requestAnimationFrame`.
- ~~**`micropip.install()` pulled `music21`/`matplotlib`/`numpy`/`pillow` on every page
  load**~~ **FIXED** — found via the new `pyodide.integration.test.ts`. `pyproject.toml` lists
  `music21` and `mido` were unconditional top-level `dependencies` (now moved to
  `[project.optional-dependencies]` as `score` and `midi` extras), so the wheel's METADATA
  declared them as `Requires-Dist` with no marker; `micropip.install()` with default dependency
  resolution installed music21's full transitive chain (matplotlib, numpy, Pillow, fonttools,
  …) on every page that called `loadPyodide()`, not just the CLI path that imports
  `song_to_score()`. Fixed with `deps=False` (verified safe: no browser-loaded module
  (parser/converter/musicxml_writer/analyzer/card_scanner) imports music21 at module level —
  it's a lazy `from music21 import ...` inside `song_to_score()`, CLI-only; `mido` is installed
  separately, on demand, by `convertMidiToDelugeXml`). **Gotcha**: `micropip.install(path,
  {deps: false})` called plainly from JS does **not** work and fails silently — a trailing JS
  object becomes the next *positional* Python arg (`keep_going`), not kwargs, so `deps` stays
  at its default of `True` with no error. Must use
  `micropip.install.callKwargs(path, {deps: false})`. Same trap applies to any other
  Pyodide/micropip call taking Python kwargs from JS.
- **Only 2 scales** — major and minor. Should support all 14 firmware presets + USER_SCALE label.
- **`midiChannel`/`cv` instruments** parse correctly now but still render nothing in MusicXML/score output (`converter.py` skips them) — preview/inspector paths (`pyodide.ts`) are fine.
- **Kit drums at C4** — no General MIDI mapping; all drums render as x-noteheads with lyric labels.
- **Hardcoded 4/4** — Deluge has no native time signature.
- **No swing** — `swingAmount` is ignored in XML→score direction.
- **No automation** — `parameterAutomation`, `knobPositions` not parsed in the score path.
- **`audioClip` elements** ignored in the score path.

## Web Frontend

Static Astro + Svelte on Vercel (free tier). All file processing is client-side via Pyodide
(Python compiled to WASM) and the File System Access API.

### Pyodide Compatibility

- `parser.py` → `converter.py` → `musicxml_writer.py` → `analyzer.py` → `card_scanner.py` are
  **pure stdlib** (struct, xml.etree, dataclasses) and work as-is in the browser.
- `midi_to_deluge.py` needs `mido` (pure Python, installed via micropip on demand from the
  self-hosted wheel — see **Self-hosted Pyodide** below).
- `song_to_score()` uses `music21` (~50MB) — **CLI only**, never loaded in the browser.

Keep new `deluge_tools` code stdlib-only unless it is deliberately CLI-only.

### Self-hosted Pyodide

No Python runtime code comes from a third-party CDN. `scripts/vendor-pyodide.mjs` runs as
`predev`/`prebuild` and fills `web/public/pyodide/` (gitignored) with:

- core runtime (`pyodide.mjs`, `.asm.mjs`, `.asm.wasm`, `python_stdlib.zip`, `pyodide-lock.json`)
  copied from the pinned `pyodide` npm package — integrity comes from `package-lock.json`
- `vendor/pyodide/*.whl` — committed, each checked against `WHEEL_HASHES` in the script; the
  build fails on a mismatch or an unpinned wheel

SRI isn't an option: a dynamic `import()` can't carry `integrity`, and Pyodide then fetches its
wasm/stdlib/packages itself. **Upgrading Pyodide**: bump `pyodide` in `web/package.json`, replace
the micropip/packaging wheels with the ones named in the new `pyodide-lock.json` (update hashes
from it), and re-run `just web-test-pyodide`. Needing any other Pyodide package means vendoring
its wheel the same way — `loadPackage()` only resolves against `/pyodide/`.
`packaging` is mido's dependency, not micropip's (micropip 0.11 vendors its own copy), so
`convertMidiToDelugeXml` loads it by name.

### Browser API Constraints

- **File System Access API** (`showDirectoryPicker`, `FileSystemDirectoryHandle`) is
  Chromium-only. Firefox/Safari fall back to drag-and-drop / file input, which is read-only —
  card mutation features simply aren't available there.
- Directory handles persisted in IndexedDB need permission re-granted per session; see
  `cardStore.reconnect()` / `requestReconnect()`, which must be triggered by a user gesture.

### Dev Commands

```bash
cd web
npm run dev              # Astro dev server at localhost:4321
npm run build            # Static build → web/dist/  (acceptance bar: zero errors, zero warnings)
npm run test:integration # Real-Pyodide integration test (slow, network on first run; not in `just check`)
bash build-wheel.sh      # Rebuild Python wheel into web/public/py/
npx vercel               # Deploy to Vercel
```

**⚠️ The site loads `deluge_tools` from the checked-in wheel, not live source.** Any change to
`deluge_tools/*.py` (parser, converter, analyzer, card_scanner, musicxml_writer) is invisible in
the browser — including `npm run dev` — until you run `bash build-wheel.sh` to regenerate the
wheel in `web/public/py/`. `git status` will show the `.whl` (and `manifest.json`, see below)
as modified; commit both alongside the source change. Symptom of forgetting: preview/converter
behaves as if the old bug is still there even though `pytest` passes and the fix is correct —
always rebuild the wheel before trusting a browser repro of a `deluge_tools` change.

The wheel's filename embeds the `pyproject.toml` version, so it changes on every version bump.
`build-wheel.sh` deletes any old `.whl` before building (so `public/py/` never accumulates
stale versions) and writes `web/public/py/manifest.json` (`{"wheel": "<filename>"}`) alongside
it. `pyodide.ts`'s `loadPyodide()` fetches that manifest to find the wheel to install, rather
than hardcoding the filename — a hardcoded literal previously went stale across two version
bumps unnoticed, because the old wheel file was never deleted and kept the hardcoded path
"working" (loading old code) until `build-wheel.sh` started cleaning up after itself.

### Analytics

Vercel Web Analytics (`@vercel/analytics`), mounted once as `<Analytics />` in `BaseLayout.astro`.
Cookieless, so no consent banner. Custom events (free tier caps at ~50k/month):

| Event | Props | Fired from |
|---|---|---|
| `tool_visit` | `tool` | `BaseLayout` on `astro:page-load`, for the 8 tool routes only |
| `tool_action` | `tool`, `action`, + optional counts | `trackToolAction()`, called by every tool component at the points where real work completes |
| `song_play` | `song` | `homeAudio.togglePlay()`, once per loaded song (resume does not re-fire) |
| `song_progress` | `song`, `percent` | `homeAudio` raf tick at the 25/50/75/100 marks |
| `song_listen` | `song`, `seconds` | flushed on pause, track change, `pagehide`, and tab hide |

`song_listen` reports *unreported* seconds each flush, so summing gives real listen time.
Backward seeks never re-fire a milestone; `trackedPercent` is monotonic.

`tool_action` actions per tool:

| Tool | Actions |
|---|---|
| `manage` | `scan` (+samples/unused), `delete_sample`, `sort_songs` (+songs), `fix_all_xml`, `export_json` |
| `stats` | `analyze_card`, `analyze_drop`, `analyze_error`, `export_csv`, `delete_song`, `convert_score`, `open_in_preview` |
| `preview` | `inspect`, `inspect_error`, `play` |
| `kits` | `open_samples`, `load_kit`, `export` (+rows) |
| `patch` | `generate`, `preview`, `download`, `bulk_download` |
| `score` | `convert`, `convert_error`, `download` |
| `import` | `convert`, `convert_error`, `download` |

Deliberately **not** tracked: per-row edits (adding one kit row, dragging one sample). They fire
dozens of times per session and would burn the free-tier event quota without telling you more
than the completion event already does.

### Design System
- **Typography:** DM Mono (headers, code, labels) + DM Sans (body, UI) — self-hosted woff2 in `public/fonts/`, no Google Fonts CDN
- **Palette:** Gold accent (#D4A847 dark / #C4942A light), charcoal ground (#131316 dark / #F2F0EB light), teal secondary (#5AABAC / #2C6566)
- **Text colors:** use `--accent-text` for gold text and `--on-accent` for text on a gold fill; `--accent` is for fills and borders only (it is 2.4:1 on the light ground). `src/styles/contrast.test.ts` holds every text pair at WCAG AA (4.5:1)
- **Theme:** Light/dark/system toggle in nav (cycles system→light→dark). Render-blocking `is:inline` script in `<head>` reads `localStorage('theme')` before paint. CSS uses `data-theme` attribute on `:root`.
- **Spacing:** `--space-1` (0.25rem) through `--space-8` (4rem) defined in `global.css :root`

## Deluge Firmware Reference

Source: https://github.com/SynthstromAudible/DelugeFirmware (community firmware, fully open source)

### XML Format Authority

The firmware C++ source is the ground truth for the XML song format:

- **`src/deluge/model/song/song.cpp`** — `Song::writeToFile()` (line ~1143) is the canonical serializer. Writes `<song>` root with: `rootNote`, `xScroll`, `xZoom`, `timePerTimerTick`, `timerTickFraction`, `swingAmount`, `inArrangementView`, etc.
- **`src/deluge/model/output.cpp`** — `Output::writeDataToFile()` (line ~249) serializes `clipInstances` as packed hex.
- **`src/deluge/model/clip/instrument_clip.cpp`** — clip-level serialization (noteRows, noteData).

### Timing

- **48 PPQN** (pulses per quarter note) — confirmed in firmware. A sixteenth note = 12 ticks.
- **BPM**: `sample_rate (44100) / (timePerTimerTick + timerTickFraction / 2^32)` → ticks/sec → divide by 48 → BPM.

### Scale System

Located in `src/deluge/model/scale/`:

- **`preset_scales.h`** — `DEF_SCALES()` macro defines all 14 preset scales with exact semitone sets.
- **`musical_key.h`** — `MusicalKey` class holds `modeNotes` (NoteSet) + `rootNote`.
- **`note_set.h`** — `NoteSet` is a 12-bit bitfield, one bit per semitone.
- If `getScale(notes)` finds no match in `presetScaleNotes[]`, returns `USER_SCALE`.
- A song with `[0,2,3,5,7,8,10,11]` has **8 notes** (no preset has 8) — user-defined scale (natural minor + major 7th). Falling back to minor is correct.

### Community Ecosystem

No existing tool does Deluge → sheet music. Nearest peers:

| Tool | What | Notes |
|------|------|-------|
| `del2rpp` | Arrangement → REAPER | Same parsing problem, Python |
| `pydel` | Song parser library | Dormant |
| `deluge-cmd` / `deluge-card` | SD card management | On PyPI, active |
| `deluge-synthstrom-utils` | Multisample preset generator | Active |

## Style

- Python 3.11+, type hints everywhere.
- `pytest` + `pytest.mark.parametrize` for tests.
- `uv` for venv/package management; `just` for tasks.
- No comments unless explaining a non-obvious "why".
- Both type checks are strict: pyright (`typeCheckingMode = "strict"`) and svelte-check. biome
  rejects `any`; catch blocks use `errorMessage()` / `isAbortError()` from `web/src/lib/errors.ts`.
- `svelte-check --tsgo` checks with TypeScript 7 (`@typescript/native`), reading `.svelte` files through the
  `contentMappers` entry in `web/tsconfig.json`. `typescript` is an alias of TypeScript 6, because
  `@astrojs/svelte` does not accept 7 yet.
- `typings/mido/` is a hand-written stub (mido ships no types) — extend it when using more of mido.
- TypeScript in `web/src/lib/` carries explicit types at module boundaries.
