<script lang="ts">
import { onDestroy, tick } from "svelte";
import { trackToolAction } from "../lib/analytics";
import { cardStore } from "../lib/cardStore";
import {
  create808Kit,
  DEFAULT_808_PATTERN,
  render808Buffers,
} from "../lib/drumSynth";
import {
  createEmptyKit,
  createEmptyRow,
  generateKitXml,
  type Kit,
  type KitRow,
  parseKitXml,
  readWavFrameCount,
} from "../lib/kitXml";
import { NUM_STEPS, SequencerEngine } from "../lib/sequencerAudio";

type Pane = "browser" | "kit";
type Mode = "normal" | "rename" | "help" | "search";

let kit: Kit = $state(createEmptyKit());
let mode: Mode = $state("normal");
let activePane: Pane = $state("browser");
let pendingD = $state(false);
let renameValue = $state("");
let playingAudio: {
  index: number;
  audio: HTMLAudioElement;
  url: string;
} | null = $state(null);
let loadedFileName = $state("");
let hasUnsavedChanges = $state(false);
let showNewKitModal = $state(false);
let undoStack: { rows: KitRow[]; selectedIndex: number }[] = $state([]);

let samplesDir: FileSystemDirectoryHandle | null = $state(null);
let reconnectAvailable = $state(false);
let rootEntries: TreeEntry[] = $state([]);
let flatEntries: TreeEntry[] = $state([]);
let browseIndex = $state(0);
let searchQuery = $state("");
let searchInput: HTMLInputElement | undefined = $state();
let renameInput: HTMLInputElement | undefined = $state();
let containerEl: HTMLDivElement | undefined = $state();
let browserListEl: HTMLDivElement | undefined = $state();
let kitListEl: HTMLDivElement | undefined = $state();

interface TreeEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  handle: FileSystemHandle;
  depth: number;
  expanded: boolean;
  children: TreeEntry[] | null;
  parent: TreeEntry | null;
}

let newRowIndex = $state(-1);

let sequencerPlaying = $state(false);
let currentStep = $state(-1);
let seqBpm = $state(120);
let engine: SequencerEngine | null = $state(null);
let seqFocusRow = $state(0);
let seqFocusStep = $state(0);

onDestroy(() => {
  engine?.dispose();
});

let selectedRow = $derived(
  kit.selectedIndex >= 0 && kit.selectedIndex < kit.rows.length
    ? kit.rows[kit.selectedIndex]
    : null,
);

let visibleEntries = $derived.by(() => {
  if (!searchQuery) return flatEntries;
  const q = searchQuery.toLowerCase();
  const matchingFiles = new Set<TreeEntry>();
  const ancestorsOfMatches = new Set<TreeEntry>();
  for (const e of flatEntries) {
    if (e.kind === "file" && e.name.toLowerCase().includes(q)) {
      matchingFiles.add(e);
      let p = e.parent;
      while (p) {
        ancestorsOfMatches.add(p);
        p = p.parent;
      }
    }
  }
  return flatEntries.filter(
    (e) => matchingFiles.has(e) || ancestorsOfMatches.has(e),
  );
});

let breadcrumbAncestors = $derived.by(() => {
  const entry = visibleEntries[browseIndex];
  if (!entry) return [];
  const chain: TreeEntry[] = [];
  let p = entry.kind === "directory" ? entry : entry.parent;
  while (p) {
    chain.unshift(p);
    p = p.parent;
  }
  return chain;
});

let browsePosition = $derived.by(() => {
  const entry = visibleEntries[browseIndex];
  if (!entry) return null;
  const folder = entry.kind === "directory" ? entry : entry.parent;
  if (!folder) return null;
  const siblings = visibleEntries.filter((e) => e.parent === folder);
  const idx = siblings.indexOf(entry);
  return { index: idx + 1, total: siblings.length };
});

let showStickyHeader = $state(false);
let keyboardNav = false;

const LOOP_MODES: KitRow["loopMode"][] = ["once", "loop", "cut"];
const POLY_MODES: KitRow["polyphonic"][] = ["auto", "choke", "mono", "poly"];
const LOOP_LABELS: Record<KitRow["loopMode"], string> = {
  once: "ONE",
  loop: "LOOP",
  cut: "CUT",
};
const POLY_LABELS: Record<KitRow["polyphonic"], string> = {
  auto: "AUTO",
  choke: "CHOKE",
  mono: "MONO",
  poly: "POLY",
};

// --- Cache management ---

function saveKitToCache() {
  const cacheData = {
    name: kit.name,
    rows: kit.rows.map((r) => ({
      name: r.name,
      samplePath: r.samplePath,
      volume: r.volume,
      pan: r.pan,
      loopMode: r.loopMode,
      polyphonic: r.polyphonic,
    })),
    selectedIndex: kit.selectedIndex,
  };
  localStorage.setItem("kit-builder-cache", JSON.stringify(cacheData));
}

function loadKitFromCache(): Kit | null {
  try {
    const cached = localStorage.getItem("kit-builder-cache");
    return cached ? JSON.parse(cached) : null;
  } catch {
    return null;
  }
}

function clearKitCache() {
  localStorage.removeItem("kit-builder-cache");
}

(() => {
  const cached = loadKitFromCache();
  if (cached && cached.rows.length > 0) {
    kit = cached;
    hasUnsavedChanges = false;
    loadSeqFromCache();
  } else {
    kit = create808Kit();
    hasUnsavedChanges = false;
    const eng = getOrCreateEngine();
    eng.setPattern(DEFAULT_808_PATTERN);
    saveSeqToCache();
  }
})();

let isInitialLoad = true;

// Auto-save to cache whenever kit changes
$effect(() => {
  void kit.rows;
  void kit.name;
  void kit.selectedIndex;
  if (isInitialLoad) {
    isInitialLoad = false;
    if (kit.rows.length > 0) saveKitToCache();
    return;
  }
  if (kit.rows.length > 0) {
    saveKitToCache();
    hasUnsavedChanges = true;
  }
});

function getOrCreateEngine(): SequencerEngine {
  if (!engine) {
    engine = new SequencerEngine({
      bpm: seqBpm,
      onStep: (step: number) => {
        currentStep = step;
      },
      onStop: () => {
        sequencerPlaying = false;
        currentStep = -1;
      },
    });
    for (let i = 0; i < kit.rows.length; i++) engine.addRow();
  }
  return engine;
}

async function seqPlay() {
  const eng = getOrCreateEngine();
  if (sequencerPlaying) {
    eng.stop();
    sequencerPlaying = false;
    currentStep = -1;
  } else {
    eng.setBpm(seqBpm);
    await loadSequencerSamples();
    eng.play();
    sequencerPlaying = true;
  }
}

let seqVersion = $state(0);

// engine.pattern isn't reactive; taking seqVersion makes the template re-read it after each mutation.
function isStepOn(row: number, step: number, _version: number): boolean {
  return engine?.pattern[row]?.[step] ?? false;
}

function seqToggleStep(row: number, step: number) {
  const eng = getOrCreateEngine();
  eng.toggleStep(row, step);
  seqVersion++;
  saveSeqToCache();
}

function seqClearRow(row: number) {
  const eng = getOrCreateEngine();
  eng.clearRow(row);
  seqVersion++;
  saveSeqToCache();
}

function seqClearAll() {
  const eng = getOrCreateEngine();
  eng.clearAll();
  seqVersion++;
  saveSeqToCache();
}

function seqUpdateBpm(newBpm: number) {
  seqBpm = Math.max(40, Math.min(300, newBpm));
  engine?.setBpm(seqBpm);
}

function syncEngineRows() {
  if (!engine) return;
  const engRows = engine.pattern.length;
  const kitRows = kit.rows.length;
  if (engRows < kitRows) {
    for (let i = engRows; i < kitRows; i++) engine.addRow();
  } else if (engRows > kitRows) {
    for (let i = engRows - 1; i >= kitRows; i--) engine.removeRow(i);
  }
}

let synthBufferCache: Map<string, AudioBuffer> | null = null;

async function loadSequencerSamples() {
  if (!engine) return;
  if (!synthBufferCache) {
    synthBufferCache = await render808Buffers();
  }
  for (let i = 0; i < kit.rows.length; i++) {
    const fh = kit.rows[i].fileHandle;
    if (fh) {
      await engine.loadSample(i, fh);
    } else {
      const buf = synthBufferCache.get(kit.rows[i].name);
      if (buf) engine.setBuffer(i, buf);
    }
  }
}

$effect(() => {
  void kit.rows.length;
  syncEngineRows();
});

function saveSeqToCache() {
  if (!engine) return;
  localStorage.setItem(
    "kit-builder-seq",
    JSON.stringify({
      pattern: engine.getPattern(),
      bpm: seqBpm,
    }),
  );
}

function loadSeqFromCache() {
  try {
    const raw = localStorage.getItem("kit-builder-seq");
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.pattern) {
      const eng = getOrCreateEngine();
      eng.setPattern(data.pattern);
    }
    if (data.bpm) seqBpm = data.bpm;
  } catch {
    /* ignore */
  }
}

$effect(() => {
  containerEl?.focus();
});

$effect(() => {
  void browseIndex;
  void kit.selectedIndex;
  const block = keyboardNav ? ("center" as const) : ("nearest" as const);
  keyboardNav = false;
  if (activePane === "browser" && browserListEl) {
    const sel = browserListEl.querySelector(".browse-entry--selected");
    sel?.scrollIntoView({ block, behavior: "smooth" });
  }
  if (activePane === "kit" && kitListEl) {
    const sel = kitListEl.querySelector(".kit-row--selected");
    sel?.scrollIntoView({ block, behavior: "smooth" });
  }
});

$effect(() => {
  if (!browserListEl) return;
  const entry = visibleEntries[browseIndex];
  if (!entry) {
    showStickyHeader = false;
    return;
  }
  const folder =
    entry.kind === "directory" && entry.expanded ? entry : entry.parent;
  if (!folder) {
    showStickyHeader = false;
    return;
  }
  const folderIdx = visibleEntries.indexOf(folder);
  if (folderIdx < 0) {
    showStickyHeader = false;
    return;
  }
  const allEntryEls = browserListEl.querySelectorAll(".browse-entry");
  const folderEl = allEntryEls[folderIdx] as HTMLElement | undefined;
  if (!folderEl) {
    showStickyHeader = false;
    return;
  }
  const listRect = browserListEl.getBoundingClientRect();
  const folderRect = folderEl.getBoundingClientRect();
  showStickyHeader = folderRect.bottom < listRect.top;
});

// --- Directory browsing ---

async function openSamplesDir() {
  try {
    samplesDir = await window.showDirectoryPicker({ mode: "read" });
  } catch {
    return;
  }
  rootEntries = await listDirectory(samplesDir!, "", 0, null);
  rebuildFlat();
  browseIndex = 0;
  activePane = "browser";
  trackToolAction("kits", "open_samples");
  await resolveFileHandles();
}

async function resolveFileHandles() {
  if (!samplesDir) return;
  const dirName = samplesDir.name;
  for (const row of kit.rows) {
    if (row.fileHandle || !row.samplePath) continue;
    const prefix = dirName + "/";
    if (!row.samplePath.startsWith(prefix)) continue;
    const relPath = row.samplePath.slice(prefix.length);
    const parts = relPath.split("/");
    try {
      let dir: FileSystemDirectoryHandle = samplesDir;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      row.fileHandle = await dir.getFileHandle(parts[parts.length - 1]);
    } catch {
      /* file not found — leave row without handle */
    }
  }
}

/** Loads the SAMPLES/ dir from an already-picked SD card root (from /stats or /manage) instead of prompting again. */
async function loadSamplesFromRoot(root: FileSystemDirectoryHandle) {
  try {
    samplesDir = await root.getDirectoryHandle("SAMPLES");
  } catch {
    return;
  }
  rootEntries = await listDirectory(samplesDir!, "", 0, null);
  rebuildFlat();
  browseIndex = 0;
  activePane = "browser";
  await resolveFileHandles();
}

async function tryAutoLoadFromCardStore() {
  try {
    const handle = await cardStore.reconnectHandleOnly();
    if (handle) {
      await loadSamplesFromRoot(handle);
    } else if (await cardStore.hasPersistedHandle()) {
      reconnectAvailable = true;
    }
  } catch {}
}

async function reconnectSamplesDir() {
  try {
    const handle = await cardStore.reconnectHandleOnly(true);
    if (handle) {
      reconnectAvailable = false;
      await loadSamplesFromRoot(handle);
    }
  } catch {}
}

tryAutoLoadFromCardStore();

async function listDirectory(
  dir: FileSystemDirectoryHandle,
  parentPath: string,
  depth: number,
  parent: TreeEntry | null,
): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = [];
  for await (const [name, handle] of dir.entries()) {
    const path = parentPath ? `${parentPath}/${name}` : name;
    entries.push({
      name,
      path,
      kind: handle.kind,
      handle,
      depth,
      expanded: false,
      children: null,
      parent,
    });
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

function rebuildFlat() {
  const result: TreeEntry[] = [];
  function walk(entries: TreeEntry[]) {
    for (const e of entries) {
      result.push(e);
      if (e.expanded && e.children) walk(e.children);
    }
  }
  walk(rootEntries);
  flatEntries = result;
}

async function expandEntry(entry: TreeEntry) {
  if (entry.kind !== "directory" || entry.expanded) return;
  entry.children = await listDirectory(
    entry.handle as FileSystemDirectoryHandle,
    entry.path,
    entry.depth + 1,
    entry,
  );
  entry.expanded = true;
  rebuildFlat();
}

function collapseEntry(entry: TreeEntry) {
  if (entry.kind !== "directory" || !entry.expanded) return;
  entry.expanded = false;
  rebuildFlat();
  browseIndex = Math.min(browseIndex, visibleEntries.length - 1);
}

const AUDIO_EXT = /\.(wav|mp3|ogg|flac|aif|aiff)$/i;

async function addSampleToKit(entry: TreeEntry) {
  if (entry.kind !== "file") return;
  pushUndo();
  const dirName = samplesDir?.name ?? "SAMPLES";
  const row = createEmptyRow(
    entry.name
      .replace(/\.[^.]+$/, "")
      .toUpperCase()
      .slice(0, 16),
    `${dirName}/${entry.path}`,
  );
  row.fileHandle = entry.handle as FileSystemFileHandle;
  try {
    const file = await row.fileHandle.getFile();
    const frames = await readWavFrameCount(file);
    if (frames != null) row.endSamplePos = frames;
  } catch {}
  kit.rows.push(row);
  kit.selectedIndex = kit.rows.length - 1;
  newRowIndex = kit.rows.length - 1;
  await tick();
  if (kitListEl) {
    kitListEl.scrollTop = kitListEl.scrollHeight;
  }
  setTimeout(() => {
    newRowIndex = -1;
  }, 1500);
}

let pendingFolderAdd: { entry: TreeEntry; count: number } | null = $state(null);

async function countFolderAudioFiles(
  dir: FileSystemDirectoryHandle,
): Promise<number> {
  let count = 0;
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === "file" && AUDIO_EXT.test(name)) count++;
    else if (handle.kind === "directory")
      count += await countFolderAudioFiles(handle as FileSystemDirectoryHandle);
  }
  return count;
}

async function addFolderToKit(entry: TreeEntry) {
  if (entry.kind !== "directory") return;
  const count = await countFolderAudioFiles(
    entry.handle as FileSystemDirectoryHandle,
  );
  if (count === 0) return;
  if (count > 16) {
    pendingFolderAdd = { entry, count };
    return;
  }
  await doAddFolder(entry);
}

async function doAddFolder(entry: TreeEntry) {
  pushUndo();
  const dir = entry.handle as FileSystemDirectoryHandle;
  const files: { name: string; path: string; handle: FileSystemFileHandle }[] =
    [];
  async function collect(d: FileSystemDirectoryHandle, prefix: string) {
    for await (const [name, handle] of d.entries()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === "file" && AUDIO_EXT.test(name)) {
        files.push({ name, path, handle: handle as FileSystemFileHandle });
      } else if (handle.kind === "directory") {
        await collect(handle as FileSystemDirectoryHandle, path);
      }
    }
  }
  await collect(dir, entry.path);
  files.sort((a, b) => a.name.localeCompare(b.name));
  if (files.length === 0) return;
  const dirName = samplesDir?.name ?? "SAMPLES";
  for (const f of files) {
    const row = createEmptyRow(
      f.name
        .replace(/\.[^.]+$/, "")
        .toUpperCase()
        .slice(0, 16),
      `${dirName}/${f.path}`,
    );
    row.fileHandle = f.handle;
    try {
      const file = await f.handle.getFile();
      const frames = await readWavFrameCount(file);
      if (frames != null) row.endSamplePos = frames;
    } catch {}
    kit.rows.push(row);
  }
  kit.selectedIndex = kit.rows.length - 1;
  newRowIndex = kit.rows.length - 1;
  await tick();
  if (kitListEl) {
    kitListEl.scrollTop = kitListEl.scrollHeight;
  }
  setTimeout(() => {
    newRowIndex = -1;
  }, 1500);
}

// --- Audio preview ---

async function auditionBrowserEntry(entry: TreeEntry) {
  if (entry.kind !== "file") return;
  stopPlayback();
  try {
    const fh = entry.handle as FileSystemFileHandle;
    const file = await fh.getFile();
    if (
      !file.type.startsWith("audio/") &&
      !file.name.match(/\.(wav|mp3|ogg|flac|aif|aiff)$/i)
    )
      return;
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    audio.onended = () => {
      stopPlayback();
    };
    audio.play();
    playingAudio = { index: -1, audio, url };
  } catch {
    /* ignore */
  }
}

async function auditionKitRow(i: number) {
  stopPlayback();
  const row = kit.rows[i];
  if (!row?.fileHandle) return;
  try {
    const file = await row.fileHandle.getFile();
    const url = URL.createObjectURL(file);
    const audio = new Audio(url);
    audio.onended = () => {
      stopPlayback();
    };
    audio.play();
    playingAudio = { index: i, audio, url };
  } catch {
    /* ignore */
  }
}

function stopPlayback() {
  if (!playingAudio) return;
  playingAudio.audio.pause();
  URL.revokeObjectURL(playingAudio.url);
  playingAudio = null;
}

// --- Kit row operations ---

function moveRow(dir: number) {
  const i = kit.selectedIndex;
  const j = i + dir;
  if (i < 0 || j < 0 || j >= kit.rows.length) return;
  pushUndo();
  [kit.rows[i], kit.rows[j]] = [kit.rows[j], kit.rows[i]];
  kit.selectedIndex = j;
  if (engine) {
    const p = engine.getPattern();
    if (p[i] && p[j]) {
      [p[i], p[j]] = [p[j], p[i]];
      engine.setPattern(p);
      seqVersion++;
      saveSeqToCache();
    }
  }
}

function pushUndo() {
  undoStack.push({
    rows: kit.rows.map((r) => ({ ...r })),
    selectedIndex: kit.selectedIndex,
  });
  if (undoStack.length > 50) undoStack.shift();
}

function undo() {
  const prev = undoStack.pop();
  if (!prev) return;
  kit.rows = prev.rows;
  kit.selectedIndex = prev.selectedIndex;
}

function deleteRow() {
  if (kit.selectedIndex < 0 || kit.rows.length === 0) return;
  pushUndo();
  engine?.removeRow(kit.selectedIndex);
  kit.rows.splice(kit.selectedIndex, 1);
  if (kit.selectedIndex >= kit.rows.length)
    kit.selectedIndex = kit.rows.length - 1;
  seqVersion++;
  saveSeqToCache();
}

function deduplicateRows() {
  if (kit.rows.length === 0) return;
  const seen = new Set<string>();
  const before = kit.rows.length;
  const kept: KitRow[] = [];
  for (const row of kit.rows) {
    const key = row.samplePath || row.name;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(row);
  }
  if (kept.length === before) return;
  pushUndo();
  kit.rows = kept;
  if (kit.selectedIndex >= kit.rows.length)
    kit.selectedIndex = kit.rows.length - 1;
}

function startRename() {
  if (!selectedRow) return;
  renameValue = selectedRow.name;
  mode = "rename";
  setTimeout(() => renameInput?.focus(), 0);
}

function confirmRename() {
  if (selectedRow && renameValue.trim())
    selectedRow.name = renameValue.trim().toUpperCase();
  mode = "normal";
  setTimeout(() => containerEl?.focus(), 0);
}

function cycleLoopMode() {
  if (!selectedRow) return;
  selectedRow.loopMode =
    LOOP_MODES[
      (LOOP_MODES.indexOf(selectedRow.loopMode) + 1) % LOOP_MODES.length
    ];
}

function cyclePolyMode() {
  if (!selectedRow) return;
  selectedRow.polyphonic =
    POLY_MODES[
      (POLY_MODES.indexOf(selectedRow.polyphonic) + 1) % POLY_MODES.length
    ];
}

function adjustVolume(delta: number) {
  if (!selectedRow) return;
  selectedRow.volume = Math.max(0, Math.min(100, selectedRow.volume + delta));
}

function adjustPan(delta: number) {
  if (!selectedRow) return;
  selectedRow.pan = Math.max(-50, Math.min(50, selectedRow.pan + delta));
}

// --- Export / Import ---

async function exportKit() {
  for (const row of kit.rows) {
    if (row.endSamplePos == null && row.fileHandle) {
      try {
        const file = await row.fileHandle.getFile();
        const frames = await readWavFrameCount(file);
        if (frames != null) row.endSamplePos = frames;
      } catch {}
    }
  }
  const xml = generateKitXml(kit);
  const blob = new Blob([xml], { type: "application/xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${kit.name || "Kit"}.XML`;
  a.click();
  URL.revokeObjectURL(url);
  hasUnsavedChanges = false;
  trackToolAction("kits", "export");
}

async function loadKitFile(file: File) {
  try {
    const text = await file.text();
    kit = parseKitXml(text);
    kit.name = file.name.replace(/\.xml$/i, "");
    loadedFileName = file.name;
    trackToolAction("kits", "load_kit");
    hasUnsavedChanges = false;
    saveKitToCache();
    await resolveFileHandles();
    await loadSequencerSamples();
  } catch (err) {
    console.error("Failed to parse kit XML:", err);
  }
}

function startNewKit() {
  if (hasUnsavedChanges && kit.rows.length > 0) {
    showNewKitModal = true;
  } else {
    confirmNewKit();
  }
}

function confirmNewKit() {
  kit = createEmptyKit();
  loadedFileName = "";
  hasUnsavedChanges = false;
  clearKitCache();
  showNewKitModal = false;
  engine?.dispose();
  engine = null;
  sequencerPlaying = false;
  currentStep = -1;
  seqVersion++;
  localStorage.removeItem("kit-builder-seq");
}

function handleFileInput(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) loadKitFile(file);
  input.value = "";
}

function handleDrop(e: DragEvent) {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (file?.name.toLowerCase().endsWith(".xml")) loadKitFile(file);
}

// --- Keyboard ---

function handleKeydown(e: KeyboardEvent) {
  if (pendingFolderAdd) {
    if (e.key === "Escape") {
      pendingFolderAdd = null;
      e.preventDefault();
    } else if (e.key === "Enter") {
      const entry = pendingFolderAdd.entry;
      pendingFolderAdd = null;
      doAddFolder(entry);
      e.preventDefault();
    }
    return;
  }
  if (showNewKitModal) {
    if (e.key === "Escape") {
      showNewKitModal = false;
      e.preventDefault();
    }
    return;
  }
  if (mode === "help") {
    if (e.key === "Escape" || e.key === "?") {
      mode = "normal";
      e.preventDefault();
    }
    return;
  }
  if (mode === "rename") {
    if (e.key === "Enter") {
      confirmRename();
      e.preventDefault();
    } else if (e.key === "Escape") {
      mode = "normal";
      setTimeout(() => containerEl?.focus(), 0);
      e.preventDefault();
    }
    return;
  }
  if (mode === "search") {
    if (e.key === "Escape") {
      searchQuery = "";
      mode = "normal";
      setTimeout(() => containerEl?.focus(), 0);
      e.preventDefault();
    } else if (e.key === "Enter") {
      mode = "normal";
      setTimeout(() => containerEl?.focus(), 0);
      e.preventDefault();
    }
    return;
  }

  if (e.key === "?") {
    mode = "help";
    e.preventDefault();
    return;
  }
  if (e.key === "Tab") {
    activePane = activePane === "browser" ? "kit" : "browser";
    e.preventDefault();
    return;
  }

  if (e.key === "u") {
    undo();
    e.preventDefault();
    return;
  }

  if (activePane === "browser") handleBrowserKey(e);
  else handleKitKey(e);
}

function handleBrowserKey(e: KeyboardEvent) {
  const entries = visibleEntries;
  const entry = entries[browseIndex];

  if (e.key === "j" || e.key === "ArrowDown") {
    keyboardNav = true;
    browseIndex = Math.min(browseIndex + 1, entries.length - 1);
    e.preventDefault();
  } else if (e.key === "k" || e.key === "ArrowUp") {
    keyboardNav = true;
    browseIndex = Math.max(browseIndex - 1, 0);
    e.preventDefault();
  } else if (e.key === "G") {
    keyboardNav = true;
    browseIndex = entries.length - 1;
    e.preventDefault();
  } else if (e.key === "g") {
    keyboardNav = true;
    browseIndex = 0;
    e.preventDefault();
  } else if (e.key === "l" || e.key === "ArrowRight") {
    if (entry) expandEntry(entry);
    e.preventDefault();
  } else if (e.key === "h" || e.key === "ArrowLeft") {
    if (entry) {
      if (entry.kind === "directory" && entry.expanded) collapseEntry(entry);
      else if (entry.parent) {
        keyboardNav = true;
        const pi = entries.indexOf(entry.parent);
        if (pi >= 0) browseIndex = pi;
      }
    }
    e.preventDefault();
  } else if (e.key === "Enter" || e.key === "a") {
    if (entry) {
      if (entry.kind === "directory") addFolderToKit(entry);
      else addSampleToKit(entry);
    }
    e.preventDefault();
  } else if (e.key === " ") {
    if (entry) {
      if (entry.kind === "directory") {
        if (entry.expanded) collapseEntry(entry);
        else expandEntry(entry);
      } else {
        auditionBrowserEntry(entry);
      }
    }
    e.preventDefault();
  } else if (e.key === "/") {
    mode = "search";
    setTimeout(() => searchInput?.focus(), 0);
    e.preventDefault();
  } else if (e.key === "Escape") {
    if (searchQuery) {
      searchQuery = "";
    } else {
      stopPlayback();
    }
    e.preventDefault();
  } else if (e.key === "o") {
    openSamplesDir();
    e.preventDefault();
  }
}

function handleKitKey(e: KeyboardEvent) {
  const { key } = e;
  if (key === "j" || key === "ArrowDown") {
    keyboardNav = true;
    if (kit.rows.length > 0)
      kit.selectedIndex = Math.min(kit.selectedIndex + 1, kit.rows.length - 1);
    e.preventDefault();
  } else if (key === "k" || key === "ArrowUp") {
    keyboardNav = true;
    if (kit.rows.length > 0)
      kit.selectedIndex = Math.max(kit.selectedIndex - 1, 0);
    e.preventDefault();
  } else if (key === "J") {
    moveRow(1);
    e.preventDefault();
  } else if (key === "K") {
    moveRow(-1);
    e.preventDefault();
  } else if (key === "G" && pendingD) {
    if (kit.rows.length > 0 && kit.selectedIndex >= 0) {
      pushUndo();
      const count = kit.rows.length - kit.selectedIndex;
      for (let i = 0; i < count; i++) engine?.removeRow(kit.selectedIndex);
      kit.rows.splice(kit.selectedIndex);
      if (kit.selectedIndex >= kit.rows.length)
        kit.selectedIndex = kit.rows.length - 1;
      seqVersion++;
      saveSeqToCache();
    }
    pendingD = false;
    e.preventDefault();
  } else if (key === "g" && pendingD) {
    if (kit.rows.length > 0 && kit.selectedIndex >= 0) {
      pushUndo();
      for (let i = 0; i <= kit.selectedIndex; i++) engine?.removeRow(0);
      kit.rows.splice(0, kit.selectedIndex + 1);
      kit.selectedIndex = 0;
      seqVersion++;
      saveSeqToCache();
    }
    pendingD = false;
    e.preventDefault();
  } else if (key === "d") {
    if (pendingD) {
      deleteRow();
      pendingD = false;
    } else {
      pendingD = true;
      setTimeout(() => (pendingD = false), 500);
    }
    e.preventDefault();
  } else if (key === "r") {
    startRename();
    e.preventDefault();
  } else if (key === " ") {
    if (kit.selectedIndex >= 0) auditionKitRow(kit.selectedIndex);
    e.preventDefault();
  } else if (key === "l") {
    cycleLoopMode();
    e.preventDefault();
  } else if (key === "p") {
    cyclePolyMode();
    e.preventDefault();
  } else if (key === "e") {
    exportKit();
    e.preventDefault();
  } else if (key === "D") {
    deduplicateRows();
    e.preventDefault();
  } else if (key === "=" || key === "+") {
    adjustVolume(5);
    e.preventDefault();
  } else if (key === "-") {
    adjustVolume(-5);
    e.preventDefault();
  } else if (key === ">") {
    adjustPan(5);
    e.preventDefault();
  } else if (key === "<") {
    adjustPan(-5);
    e.preventDefault();
  } else if (key === "Escape") {
    kit.selectedIndex = -1;
    pendingD = false;
    e.preventDefault();
  } else if (
    key !== "Shift" &&
    key !== "Control" &&
    key !== "Alt" &&
    key !== "Meta"
  ) {
    pendingD = false;
  }
}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="kit-builder"
  bind:this={containerEl}
  role="application"
  aria-label="Kit Builder"
  tabindex="0"
  onkeydown={handleKeydown}
>
  {#if !samplesDir && kit.rows.length === 0 && !loadedFileName}
    <!-- Landing state -->
    <div
      class="landing"
      role="button"
      tabindex="-1"
      ondragover={(e) => e.preventDefault()}
      ondrop={handleDrop}
    >
      <div class="landing-content">
        <div class="landing-icon">⬡</div>
        <h2 class="landing-title">Kit Builder</h2>
        <p class="landing-desc">Browse your SD card samples and build Deluge drum kits.</p>
        <div class="landing-actions">
          {#if reconnectAvailable}
            <button class="btn btn-primary" onclick={reconnectSamplesDir}>Use loaded SD card</button>
          {/if}
          <button class="btn {reconnectAvailable ? 'btn-secondary' : 'btn-primary'}" onclick={openSamplesDir}>Open SAMPLES Folder</button>
          <label class="btn btn-secondary">
            Load Kit XML
            <input type="file" accept=".xml,.XML" hidden onchange={handleFileInput} />
          </label>
        </div>
        <p class="landing-hint">or drop a kit <code>.XML</code> here to edit</p>
      </div>
    </div>
  {:else}
    <!-- Sequencer panel -->
      <div class="sequencer-panel">
        <div class="seq-toolbar">
          <div class="seq-toolbar-left">
            <button
              class="btn btn-sm btn-playing"
              onclick={seqPlay}
            >{sequencerPlaying ? "Stop" : "Play"}</button>
            <label class="seq-bpm-label">
              <span class="seq-bpm-tag">BPM</span>
              <input
                type="number"
                class="seq-bpm-input"
                min="40"
                max="300"
                value={seqBpm}
                onchange={(e) => {
                  const v = parseInt((e.target as HTMLInputElement).value);
                  if (!isNaN(v)) seqUpdateBpm(v);
                  (e.target as HTMLInputElement).value = String(seqBpm);
                }}
                onclick={(e) => e.stopPropagation()}
                onkeydown={(e) => e.stopPropagation()}
              />
            </label>
            <span class="seq-hint">16-step sequencer — test your kit as you build</span>
          </div>
          <div class="seq-toolbar-right">
            <button class="btn btn-sm btn-secondary" onclick={seqClearAll}>Clear All</button>
            <button class="btn btn-sm btn-secondary" onclick={() => { loadSequencerSamples(); }}>Load Samples</button>
          </div>
        </div>
        <div class="seq-grid">
          {#each kit.rows as row, ri}
            <div class="seq-row">
              <div class="seq-row-label" title={row.samplePath}>
                <span class="seq-row-name">{row.name}</span>
                <button class="seq-row-clear" onclick={() => seqClearRow(ri)} title="Clear row" aria-label="Clear {row.name} steps">×</button>
              </div>
              {#each { length: NUM_STEPS } as _, si}
                {@const on = isStepOn(ri, si, seqVersion)}
                <button
                  class="step-cell"
                  class:step-on={on}
                  class:step-active={si === currentStep && sequencerPlaying}
                  class:step-beat={si % 4 === 0}
                  aria-label="Step {si + 1} for {row.name}"
                  aria-pressed={on}
                  onclick={() => seqToggleStep(ri, si)}
                ></button>
              {/each}
            </div>
          {/each}
          {#if kit.rows.length === 0}
            <div class="seq-empty">Add rows to the kit to start sequencing.</div>
          {/if}
        </div>
      </div>

    <!-- Kit toolbar -->
    <div class="toolbar">
      <div class="toolbar-left">
        <span class="toolbar-label">KIT</span>
        <span class="toolbar-title">{kit.name}</span>
        {#if loadedFileName}
          <span class="toolbar-file">{loadedFileName}</span>
        {/if}
      </div>
      <div class="toolbar-right">
        <button class="btn btn-sm btn-secondary" onclick={startNewKit}>New Kit</button>
        {#if reconnectAvailable && !samplesDir}
          <button class="btn btn-sm btn-primary" onclick={reconnectSamplesDir}>Use loaded SD card</button>
        {/if}
        <button class="btn btn-sm btn-secondary" onclick={openSamplesDir}>
          {samplesDir ? "Change Folder" : "Open Folder"}
        </button>
        <label class="btn btn-sm btn-secondary">
          Load XML
          <input type="file" accept=".xml,.XML" hidden onchange={handleFileInput} />
        </label>
        <button class="btn btn-sm btn-primary" onclick={exportKit}>Export</button>
      </div>
    </div>

    <div class="panes">
      <!-- Left: Sample Browser -->
      <div class="pane pane-browser" class:pane--active={activePane === "browser"}>
        <div class="pane-header">
          <span class="pane-title">
            {#if samplesDir}
              {samplesDir.name}
            {:else}
              Samples
            {/if}
          </span>
          {#if mode === "search"}
            <input
              bind:this={searchInput}
              bind:value={searchQuery}
              class="search-input"
              placeholder="filter..."
            />
          {:else if searchQuery}
            <span class="search-active">/{searchQuery} <button class="search-clear" onclick={() => searchQuery = ""}>×</button></span>
          {/if}
          <span class="pane-hint">
            {#if !samplesDir}
              press <kbd>o</kbd> to open
            {:else}
              {visibleEntries.length} items
            {/if}
          </span>
        </div>
        <div class="pane-list-wrapper">
          {#if showStickyHeader && breadcrumbAncestors.length > 0}
            <div class="sticky-breadcrumb">
              <span class="breadcrumb-trail">
                {#each breadcrumbAncestors as ancestor, i}
                  {#if i > 0}<span class="breadcrumb-sep">›</span>{/if}
                  <button
                    class="breadcrumb-link"
                    onclick={() => {
                      const idx = visibleEntries.indexOf(ancestor);
                      if (idx >= 0) { keyboardNav = true; browseIndex = idx; }
                    }}
                  >{ancestor.name}</button>
                {/each}
              </span>
              {#if browsePosition}
                <span class="breadcrumb-pos">
                  {browsePosition.index}/{browsePosition.total}{searchQuery ? " matches" : ""}
                </span>
              {/if}
            </div>
          {/if}
          <div class="pane-list" bind:this={browserListEl}>
            {#if !samplesDir}
              <div class="pane-empty">
                <p>No folder open.</p>
                <button class="btn btn-secondary btn-sm" onclick={openSamplesDir}>Open SAMPLES Folder</button>
                <p class="pane-empty-hint">Load your SD card's SAMPLES folder here (or on the <a href="/manage">Card Management</a> page) to browse and build kits entirely with your keyboard.</p>
              </div>
            {:else if visibleEntries.length === 0}
              <div class="pane-empty"><p>No matching files.</p></div>
            {:else}
              {#each visibleEntries as entry, i}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <div
                  class="browse-entry"
                  class:browse-entry--selected={i === browseIndex && activePane === "browser"}
                  class:browse-entry--dir={entry.kind === "directory"}
                  style="padding-left: {entry.depth + 0.5}rem"
                  role="button"
                  tabindex="-1"
                  onclick={() => { activePane = "browser"; browseIndex = i; }}
                  ondblclick={() => { if (entry.kind === "file") addSampleToKit(entry); else addFolderToKit(entry); }}
                >
                  <!-- svelte-ignore a11y_click_events_have_key_events -->
                  <span
                    class="browse-icon"
                    role="button"
                    tabindex="-1"
                    onclick={(e) => {
                      e.stopPropagation();
                      if (entry.kind === "directory") {
                        if (entry.expanded) collapseEntry(entry);
                        else expandEntry(entry);
                      } else {
                        auditionBrowserEntry(entry);
                      }
                    }}
                  >
                    {#if entry.kind === "directory"}
                      {entry.expanded ? "▼" : "▶"}
                    {:else if playingAudio && playingAudio.index === -1 && visibleEntries[browseIndex] === entry && playingAudio.audio && !playingAudio.audio.paused}
                      ■
                    {:else}
                      ▶
                    {/if}
                  </span>
                  <span class="browse-name">{entry.name}</span>
                </div>
              {/each}
            {/if}
          </div>
        </div>
      </div>

      <!-- Right: Kit Rows -->
      <div class="pane pane-kit" class:pane--active={activePane === "kit"}>
        <div class="pane-header">
          <span class="pane-title">Kit Rows</span>
          <span class="pane-hint">{kit.rows.length} row{kit.rows.length !== 1 ? "s" : ""}</span>
        </div>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="pane-list"
          bind:this={kitListEl}
          ondragover={(e) => e.preventDefault()}
          ondrop={handleDrop}
        >
          {#if kit.rows.length === 0}
            <div class="pane-empty">
              <p>Empty kit.</p>
              <p class="pane-empty-hint">Select samples from the browser<br/>(<kbd>Enter</kbd> or <kbd>a</kbd> to add)</p>
            </div>
          {:else}
            {#each kit.rows as row, i}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <div
                class="kit-row"
                class:kit-row--selected={i === kit.selectedIndex && activePane === "kit"}
                class:kit-row--playing={playingAudio?.index === i}
                class:kit-row--new={i === newRowIndex}
                role="button"
                tabindex="-1"
                onclick={() => { activePane = "kit"; kit.selectedIndex = i; }}
              >
                <div class="row-index">{i + 1}</div>
                <button
                  class="row-audition"
                  class:row-audition--playing={playingAudio?.index === i}
                  onclick={(e) => {
                    e.stopPropagation();
                    if (playingAudio?.index === i) stopPlayback();
                    else auditionKitRow(i);
                  }}
                  title="Audition"
                >{playingAudio?.index === i ? "■" : "▶"}</button>
                <div class="row-name">
                  {#if mode === "rename" && i === kit.selectedIndex}
                    <input
                      bind:this={renameInput}
                      bind:value={renameValue}
                      class="rename-input"
                      onblur={confirmRename}
                    />
                  {:else}
                    {row.name}
                  {/if}
                </div>
                <div class="row-sample" title={row.samplePath}>
                  {row.samplePath ? row.samplePath.split("/").pop() : "—"}
                </div>
                <div class="row-controls">
                  <label class="row-slider-label">
                    <span class="slider-tag">VOL</span>
                    <input
                      type="range" min="0" max="100" bind:value={row.volume}
                      class="row-slider row-slider--vol"
                      onclick={(e) => e.stopPropagation()}
                    />
                    <span class="slider-val">{row.volume}</span>
                  </label>
                  <label class="row-slider-label">
                    <span class="slider-tag">PAN</span>
                    <input
                      type="range" min="-50" max="50" bind:value={row.pan}
                      class="row-slider row-slider--pan"
                      onclick={(e) => e.stopPropagation()}
                    />
                    <span class="slider-val">{row.pan > 0 ? `R${row.pan}` : row.pan < 0 ? `L${-row.pan}` : "C"}</span>
                  </label>
                </div>
                <div class="row-badges">
                  <span class="badge" data-mode={row.loopMode}>{LOOP_LABELS[row.loopMode]}</span>
                  <span class="badge" data-mode={row.polyphonic}>{POLY_LABELS[row.polyphonic]}</span>
                </div>
              </div>
            {/each}
          {/if}
        </div>
      </div>
    </div>

    <!-- Status bar -->
    <div class="statusbar">
      <span class="status-pane">{activePane === "browser" ? "BROWSER" : "KIT"}</span>
      {#if pendingD}
        <span class="status-pending">d…</span>
      {/if}
      {#if playingAudio}
        <span class="status-playing">▶ playing</span>
      {/if}
      <span class="status-seq">{sequencerPlaying ? `▶ ${seqBpm}bpm` : "SEQ"}</span>
      <span class="status-hint">Tab to switch · ? for help</span>
    </div>
  {/if}

  <!-- Folder add confirmation modal -->
  {#if pendingFolderAdd}
    <div class="overlay" onclick={() => pendingFolderAdd = null} role="presentation">
      <div class="modal" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="dialog" aria-labelledby="folder-dialog-title" tabindex="-1">
        <h2 id="folder-dialog-title">Add entire folder?</h2>
        <p>This will add <strong>{pendingFolderAdd.count}</strong> samples from <strong>{pendingFolderAdd.entry.name}</strong> to your kit.</p>
        <div class="modal-actions">
          <button class="btn btn-sm btn-secondary" onclick={() => pendingFolderAdd = null}>Cancel</button>
          <button class="btn btn-sm btn-primary" onclick={() => {
            const entry = pendingFolderAdd!.entry;
            pendingFolderAdd = null;
            doAddFolder(entry);
          }}>Add {pendingFolderAdd.count} Samples</button>
        </div>
      </div>
    </div>
  {/if}

  <!-- New Kit confirmation modal -->
  {#if showNewKitModal}
    <div class="overlay" onclick={() => showNewKitModal = false} role="presentation">
      <div class="modal" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="dialog" aria-labelledby="save-dialog-title" tabindex="-1">
        <h2 id="save-dialog-title">Save before creating new kit?</h2>
        <p>You have unsaved changes.</p>
        <div class="modal-actions">
          <button class="btn btn-sm btn-secondary" onclick={() => showNewKitModal = false}>Cancel</button>
          <button class="btn btn-sm btn-secondary" onclick={exportKit}>Save & Export</button>
          <button class="btn btn-sm btn-primary" onclick={confirmNewKit}>Discard & New</button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Help overlay -->
  {#if mode === "help"}
    <div class="overlay" onclick={() => mode = "normal"} role="presentation">
      <div class="help-panel" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="dialog" aria-labelledby="help-dialog-title" tabindex="-1">
        <h2 id="help-dialog-title">Keyboard Shortcuts</h2>
        <div class="help-grid">
          <div class="help-section">
            <h3>Browser Pane</h3>
            <dl>
              <dt><kbd>j</kbd>/<kbd>k</kbd></dt><dd>Navigate up/down</dd>
              <dt><kbd>l</kbd>/<kbd>→</kbd></dt><dd>Expand folder</dd>
              <dt><kbd>h</kbd>/<kbd>←</kbd></dt><dd>Collapse / go to parent</dd>
              <dt><kbd>Space</kbd></dt><dd>Audition sample / toggle folder</dd>
              <dt><kbd>Enter</kbd>/<kbd>a</kbd></dt><dd>Add to kit (folder: add all samples)</dd>
              <dt><kbd>/</kbd></dt><dd>Search/filter</dd>
              <dt><kbd>o</kbd></dt><dd>Open folder</dd>
              <dt><kbd>g</kbd>/<kbd>G</kbd></dt><dd>Top / bottom</dd>
            </dl>
          </div>
          <div class="help-section">
            <h3>Kit Pane</h3>
            <dl>
              <dt><kbd>j</kbd>/<kbd>k</kbd></dt><dd>Navigate rows</dd>
              <dt><kbd>J</kbd>/<kbd>K</kbd></dt><dd>Move row up/down</dd>
              <dt><kbd>dd</kbd></dt><dd>Delete row</dd>
              <dt><kbd>dG</kbd></dt><dd>Delete to end</dd>
              <dt><kbd>dg</kbd></dt><dd>Delete to start</dd>
              <dt><kbd>r</kbd></dt><dd>Rename row</dd>
              <dt><kbd>Space</kbd></dt><dd>Audition</dd>
              <dt><kbd>l</kbd></dt><dd>Cycle loop mode</dd>
              <dt><kbd>p</kbd></dt><dd>Cycle polyphonic</dd>
              <dt><kbd>+</kbd>/<kbd>-</kbd></dt><dd>Volume ±5</dd>
              <dt><kbd>&lt;</kbd>/<kbd>&gt;</kbd></dt><dd>Pan ±5</dd>
              <dt><kbd>D</kbd></dt><dd>Remove duplicates</dd>
              <dt><kbd>e</kbd></dt><dd>Export XML</dd>
            </dl>
          </div>
          <div class="help-section">
            <h3>Global</h3>
            <dl>
              <dt><kbd>Tab</kbd></dt><dd>Switch pane</dd>
              <dt><kbd>u</kbd></dt><dd>Undo</dd>
              <dt><kbd>?</kbd></dt><dd>This help</dd>
              <dt><kbd>Esc</kbd></dt><dd>Close / clear</dd>
            </dl>
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .kit-builder { min-height: 400px; }
  .kit-builder:focus-visible { outline: 2px solid var(--accent-text); outline-offset: -2px; }

  /* Landing */
  .landing {
    border: 2px dashed var(--border);
    border-radius: 10px;
    padding: 4rem 2rem;
    text-align: center;
  }
  .landing-icon { font-size: 2rem; color: var(--accent-text); margin-bottom: 1rem; }
  .landing-title {
    font-family: 'DM Mono', monospace;
    font-size: 1.2rem;
    font-weight: 500;
    margin-bottom: 0.5rem;
  }
  .landing-desc {
    font-size: 0.9rem;
    color: var(--text-secondary);
    margin-bottom: 1.5rem;
  }
  .landing-actions {
    display: flex;
    gap: 0.75rem;
    justify-content: center;
    margin-bottom: 1rem;
  }
  .landing-hint {
    font-size: 0.78rem;
    color: var(--text-secondary);
  }
  .landing-hint code {
    background: var(--surface);
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    font-size: 0.78rem;
  }

  /* Buttons */
  .btn {
    font-family: 'DM Mono', monospace;
    font-size: 0.82rem;
    border-radius: 5px;
    padding: 0.5rem 1rem;
    cursor: pointer;
    border: 1px solid var(--border);
    transition: background 0.15s, color 0.15s;
  }
  .btn-primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
  .btn-primary:hover { background: var(--accent-hover); }
  .btn-secondary { background: transparent; color: var(--text); }
  .btn-secondary:hover { background: var(--surface); }
  .btn-sm { padding: 0.3rem 0.7rem; font-size: 0.75rem; }

  /* Toolbar */
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-top: none;
    gap: 0.5rem;
  }
  .toolbar-left { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
  .toolbar-label {
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent-text);
  }
  .toolbar-title {
    font-family: 'DM Mono', monospace;
    font-size: 0.85rem;
    font-weight: 500;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .toolbar-file { font-size: 0.72rem; color: var(--text-secondary); }
  .toolbar-right { display: flex; gap: 0.4rem; flex-shrink: 0; }

  /* Two-pane layout */
  .panes {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr;
    border: 1px solid var(--border);
    border-top: none;
    min-height: 50vh;
    max-height: 70vh;
    overflow: hidden;
  }
  .pane {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-height: 0;
  }
  .pane-browser { border-right: 1px solid var(--border); }
  .pane--active .pane-header { border-bottom-color: var(--accent); }
  .pane-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.4rem 0.6rem;
    background: var(--surface);
    border-bottom: 2px solid transparent;
    gap: 0.5rem;
    flex-shrink: 0;
  }
  .pane-title {
    font-family: 'DM Mono', monospace;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pane-hint {
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    color: var(--text-secondary);
    flex-shrink: 0;
  }
  .pane-hint kbd {
    font-family: 'DM Mono', monospace;
    font-size: 0.65rem;
    background: var(--ground);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0 0.2rem;
  }
  .pane-list-wrapper {
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-height: 0;
  }
  .pane-list {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    scroll-behavior: smooth;
  }
  .sticky-breadcrumb {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.25rem 0.6rem;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    flex-shrink: 0;
    gap: 0.5rem;
  }
  .breadcrumb-trail {
    display: flex;
    align-items: center;
    gap: 0.2rem;
    overflow: hidden;
    white-space: nowrap;
    min-width: 0;
  }
  .breadcrumb-sep {
    color: var(--text-secondary);
    flex-shrink: 0;
  }
  .breadcrumb-link {
    background: none;
    border: none;
    color: var(--accent-text);
    cursor: pointer;
    font-family: inherit;
    font-size: inherit;
    padding: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .breadcrumb-link:hover { text-decoration: underline; }
  .breadcrumb-link:last-child { color: var(--text); font-weight: 500; }
  .breadcrumb-pos {
    color: var(--text-secondary);
    flex-shrink: 0;
    white-space: nowrap;
  }
  .pane-empty {
    padding: 2rem 1rem;
    text-align: center;
    color: var(--text-secondary);
    font-size: 0.82rem;
  }
  .pane-empty-hint {
    font-size: 0.75rem;
    margin-top: 0.5rem;
    color: var(--text-secondary);
  }
  .pane-empty-hint a {
    color: var(--accent-text);
  }
  .pane-empty-hint kbd {
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0 0.25rem;
  }

  /* Search */
  .search-input {
    font-family: 'DM Mono', monospace;
    font-size: 0.78rem;
    background: var(--ground);
    border: 1px solid var(--accent);
    border-radius: 3px;
    padding: 0.15rem 0.4rem;
    color: var(--text);
    outline: none;
    width: 140px;
  }
  .search-input:focus-visible {
    border-color: var(--teal);
  }
  .search-active {
    font-family: 'DM Mono', monospace;
    font-size: 0.72rem;
    color: var(--accent-text);
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .search-clear {
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 0.8rem;
    padding: 0;
    line-height: 1;
  }

  /* Browse entries */
  .browse-entry {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.28rem 0.5rem;
    font-size: 0.78rem;
    cursor: pointer;
    border-bottom: 1px solid var(--border);
    transition: background 0.08s;
  }
  .browse-entry:last-child { border-bottom: none; }
  .browse-entry:hover { background: var(--surface); }
  .browse-entry--selected { background: var(--accent-dim); }
  .browse-entry--dir .browse-name { font-weight: 500; color: var(--text); }
  .browse-icon {
    font-size: 0.68rem;
    color: var(--text-secondary);
    width: 0.9rem;
    text-align: center;
    flex-shrink: 0;
    cursor: pointer;
    border-radius: 2px;
    transition: color 0.1s;
  }
  .browse-icon:hover { color: var(--accent-text); }
  .browse-name {
    font-family: 'DM Mono', monospace;
    font-size: 0.75rem;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Kit rows */
  .kit-row {
    display: grid;
    grid-template-columns: 1.5rem 1.2rem 1fr auto auto auto;
    align-items: center;
    gap: 0.4rem;
    padding: 0.35rem 0.6rem;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    transition: background 0.08s;
    font-size: 0.78rem;
  }
  .kit-row:last-child { border-bottom: none; }
  .kit-row:hover { background: var(--surface); }
  .kit-row--selected {
    background: var(--accent-dim);
    border-left: 2px solid var(--accent);
    padding-left: calc(0.6rem - 2px);
  }
  .kit-row--playing { background: var(--teal-dim); }
  .kit-row--new {
    animation: pulse-highlight 1.5s ease-out;
  }
  @keyframes pulse-highlight {
    0% { background: var(--accent); color: var(--on-accent); }
    100% { background: transparent; color: var(--text); }
  }
  .row-index {
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    color: var(--text-secondary);
    text-align: center;
  }
  .row-audition {
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 0.62rem;
    padding: 0;
    width: 1.2rem;
    text-align: center;
    transition: color 0.1s;
  }
  .row-audition:hover { color: var(--accent-text); }
  .row-audition--playing { color: var(--teal); }
  .row-controls {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .row-slider-label {
    display: flex;
    align-items: center;
    gap: 0.2rem;
  }
  .slider-tag {
    font-family: 'DM Mono', monospace;
    font-size: 0.58rem;
    color: var(--text-secondary);
    letter-spacing: 0.03em;
    width: 1.6rem;
  }
  .slider-val {
    font-family: 'DM Mono', monospace;
    font-size: 0.62rem;
    color: var(--text-secondary);
    width: 1.5rem;
    text-align: right;
  }
  .row-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 50px;
    height: 3px;
    background: var(--border);
    border-radius: 2px;
    outline: none;
    cursor: pointer;
  }
  .row-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    cursor: pointer;
  }
  .row-slider::-moz-range-thumb {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    border: none;
    cursor: pointer;
  }
  .row-name {
    font-family: 'DM Mono', monospace;
    font-weight: 500;
    font-size: 0.78rem;
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row-sample {
    font-size: 0.72rem;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 120px;
  }
  .row-badges { display: flex; gap: 0.2rem; }
  .badge {
    font-family: 'DM Mono', monospace;
    font-size: 0.6rem;
    font-weight: 500;
    padding: 0.1rem 0.3rem;
    border-radius: 3px;
    border: 1px solid var(--border);
    letter-spacing: 0.03em;
  }
  .badge[data-mode="loop"] { color: var(--teal); border-color: var(--teal); }
  .badge[data-mode="cut"] { color: var(--accent-text); border-color: var(--accent); }
  .badge[data-mode="choke"] { color: var(--danger); border-color: var(--danger); }

  .rename-input {
    font-family: 'DM Mono', monospace;
    font-size: 0.78rem;
    font-weight: 500;
    background: var(--ground);
    border: 1px solid var(--accent);
    border-radius: 3px;
    padding: 0.1rem 0.25rem;
    color: var(--text);
    width: 100%;
    outline: none;
  }
  .rename-input:focus-visible {
    border-color: var(--teal);
  }

  /* Status bar */
  .statusbar {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.35rem 0.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-top: none;
    border-radius: 0 0 8px 8px;
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    color: var(--text-secondary);
  }
  .status-pane { color: var(--accent-text); font-weight: 500; }
  .status-pending { color: var(--accent-text); }
  .status-playing { color: var(--teal); }
  .status-hint { margin-left: auto; }

  /* Overlay & Modals */
  .overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 200;
  }
  .modal {
    background: var(--ground);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 1.5rem;
    max-width: 400px;
    width: 90vw;
  }
  .modal h2 {
    font-family: 'DM Mono', monospace;
    font-size: 0.9rem;
    font-weight: 500;
    margin-bottom: 0.5rem;
  }
  .modal p {
    font-size: 0.82rem;
    color: var(--text-secondary);
    margin-bottom: 1rem;
  }
  .modal-actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }
  .help-panel {
    background: var(--ground);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 1.5rem;
    max-width: 650px;
    width: 90vw;
    max-height: 80vh;
    overflow-y: auto;
  }
  .help-panel h2 {
    font-family: 'DM Mono', monospace;
    font-size: 0.9rem;
    font-weight: 500;
    margin-bottom: 1rem;
  }
  .help-grid {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 1.5rem;
  }
  .help-section h3 {
    font-family: 'DM Mono', monospace;
    font-size: 0.75rem;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent-text);
    margin-bottom: 0.5rem;
  }
  .help-section dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.2rem 0.5rem;
    align-items: baseline;
  }
  .help-section dt { text-align: right; }
  .help-section dd { font-size: 0.78rem; color: var(--text-secondary); }
  .help-section kbd {
    font-family: 'DM Mono', monospace;
    font-size: 0.68rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0.05rem 0.25rem;
    white-space: nowrap;
  }

  /* Sequencer panel */
  .sequencer-panel {
    border: 1px solid var(--border);
    border-radius: 8px 8px 0 0;
    overflow-x: auto;
  }
  .seq-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.4rem 0.6rem;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    gap: 0.5rem;
  }
  .seq-toolbar-left, .seq-toolbar-right {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .btn-playing {
    background: var(--teal);
    color: var(--ground);
    border-color: var(--teal);
  }
  .btn-playing:hover { opacity: 0.9; }
  .seq-bpm-label {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .seq-bpm-tag {
    font-family: 'DM Mono', monospace;
    font-size: 0.62rem;
    color: var(--text-secondary);
    letter-spacing: 0.03em;
  }
  .seq-bpm-input {
    font-family: 'DM Mono', monospace;
    font-size: 0.78rem;
    width: 3.5rem;
    background: var(--ground);
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0.15rem 0.3rem;
    color: var(--text);
    text-align: center;
  }
  .seq-bpm-input:focus-visible { border-color: var(--accent); outline: none; }
  .seq-hint {
    font-family: 'DM Mono', monospace;
    font-size: 0.65rem;
    color: var(--text-secondary);
  }
  .seq-grid {
    padding: 0.3rem 0.4rem;
  }
  .seq-row {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-bottom: 2px;
  }
  .seq-row-label {
    width: 80px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 0.2rem;
    overflow: hidden;
  }
  .seq-row-name {
    font-family: 'DM Mono', monospace;
    font-size: 0.65rem;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .seq-row-clear {
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 0.72rem;
    padding: 0;
    line-height: 1;
    flex-shrink: 0;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .seq-row:hover .seq-row-clear,
  .seq-row-clear:focus-visible { opacity: 1; }
  @media (hover: none) {
    .seq-row-clear { opacity: 1; min-width: 24px; min-height: 24px; }
  }
  .seq-row-clear:hover { color: var(--accent-text); }
  .step-cell {
    flex: 1 1 0;
    min-width: 24px;
    height: 24px;
    border: 1px solid var(--border);
    border-radius: 3px;
    background: var(--ground);
    cursor: pointer;
    transition: background 0.08s, border-color 0.08s;
    padding: 0;
  }
  .step-cell:hover { border-color: var(--text-secondary); }
  .step-cell.step-on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .step-cell.step-active {
    border-color: var(--teal);
    box-shadow: 0 0 4px var(--teal);
  }
  .step-cell.step-on.step-active {
    background: var(--teal);
    border-color: var(--teal);
  }
  .step-cell.step-beat { margin-left: 4px; }
  .step-cell:first-of-type.step-beat { margin-left: 0; }
  .seq-empty {
    padding: 1rem;
    text-align: center;
    font-size: 0.78rem;
    color: var(--text-secondary);
  }
  .status-seq { color: var(--teal); }

  @media (max-width: 700px) {
    .panes { grid-template-columns: 1fr; min-height: auto; max-height: none; }
    .pane-browser { border-right: none; border-bottom: 1px solid var(--border); max-height: 40vh; }
    .pane-kit { max-height: 40vh; }
    .help-grid { grid-template-columns: 1fr; }
    .toolbar { flex-direction: column; align-items: stretch; }
    .toolbar-right { justify-content: flex-end; }
    .seq-row { display: grid; grid-template-columns: 60px repeat(8, minmax(0, 1fr)); margin-bottom: 8px; }
    .seq-row-label { width: auto; grid-row: span 2; }
    .step-cell { min-width: 0; height: 28px; }
    .step-cell.step-beat, .step-cell:first-of-type.step-beat { margin-left: 4px; }
    .seq-toolbar { flex-direction: column; align-items: stretch; }
    .seq-hint { display: none; }
  }
</style>
