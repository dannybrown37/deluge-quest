<script lang="ts">
import { navigate } from "astro:transitions/client";
import { onDestroy, onMount } from "svelte";
import { AudioVisualizer, type VisualizerMode } from "../lib/audioVisualizer";
import { homeAudio } from "../lib/homeAudio";
import { phoneCell } from "../lib/padLayout";
import {
  glowForVelocity,
  PAD_SOUNDS,
  PadEffectsChain,
  velocityForPosition,
} from "../lib/padSounds";
import { shouldSyncScreen } from "../lib/screenGuard";

interface Pad {
  row: number;
  col: number;
  color: string;
  glowIntensity: number;
  active: boolean;
  link?: string;
  label?: string;
  group?: string;
  soundIndex?: number;
  velocity?: number;
}

const ROWS = 8;
const COLS = 16;
const SIDEBAR_COLS = 2;

const GOLD = "#D4A847";
const TEAL = "#5AABAC";
const GREEN = "#40A060";
const RED = "#CC3030";
const PURPLE = "#8050B0";
const WHITE = "#E0DDD6";
const OFF = "transparent";

const DEFAULT_KNOB_VALUES = [0, 0, 127, 0, 0, 64, 100];
let knobValues = [...DEFAULT_KNOB_VALUES];
let knobAngles = knobValues.map((v) => (v / 127) * 270 - 135);
const knobMeta = [
  { name: "delay time", style: "black", hint: "Delay Time" },
  { name: "delay fdbk", style: "black", hint: "Delay Feedback" },
  { name: "filter", style: "gold", hint: "Cutoff" },
  { name: "resonance", style: "gold", hint: "Resonance" },
  { name: "reverb", style: "black", hint: "Reverb" },
  { name: "tempo", style: "black", hint: "Speed" },
  { name: "output", style: "gold", hint: "Volume" },
];

function knobTip(i: number): string {
  return knobMeta[i].hint;
}

let screenText = "DELUGE.QUEST";
let screenSubtext = "drop a song to begin";
let pads: Pad[][] = [];
let sidebarPads: Pad[][] = [];

// Populated below at module level (after initPads is defined) so the pad grid
// renders in the first frame without waiting for onMount, avoiding a layout shift.
let mounted = false;
let draggingKnob: number | null = null;
let dragStartY = 0;
let dragStartAngle = 0;
let knobDisplayTimer: ReturnType<typeof setTimeout> | null = null;
let hoveredPad = false;

function holdKnobDisplay() {
  if (knobDisplayTimer) clearTimeout(knobDisplayTimer);
  knobDisplayTimer = setTimeout(() => {
    knobDisplayTimer = null;
    screenText = idleText();
    if (isPlaying) {
      screenSubtext = homeAudio.formatTime(
        homeAudio.elapsed,
        homeAudio.duration,
      );
    } else {
      screenSubtext = idleSubtext();
    }
  }, 800);
}

export let initialSongName: string | undefined = undefined;
let padAudioCtx: AudioContext | null = null;
let padEffects: PadEffectsChain | null = null;

$: songs = homeAudio.songs;
$: browseSongs = songs
  .map((s, i) => ({ song: s, realIndex: i }))
  .sort((a, b) => a.song.name.localeCompare(b.song.name));
$: currentSongIndex = homeAudio.currentSongIndex;
$: songLoaded = homeAudio.songLoaded;
$: isPlaying = homeAudio.isPlaying;
let browsing = false;
let browseIndex = 0;
let unsubscribe: (() => void) | null = null;
let vizCanvas: HTMLCanvasElement;
let visualizer: AudioVisualizer | null = null;
let vizMode: VisualizerMode = "bars";
let vizPaused = false;

function toggleVizMode() {
  vizMode = vizMode === "bars" ? "circuit" : "bars";
  if (visualizer) visualizer.mode = vizMode;
}

function toggleVizPaused() {
  if (!visualizer) return;
  visualizer.paused = !visualizer.paused;
  vizPaused = visualizer.paused;
}

function syncFromAudio() {
  connectVisualizerToAudio();
  isPlaying = homeAudio.isPlaying;
  songLoaded = homeAudio.songLoaded;
  currentSongIndex = homeAudio.currentSongIndex;
  songs = homeAudio.songs;
  if (
    shouldSyncScreen({
      isPlaying,
      knobHoldTimer: knobDisplayTimer,
      draggingKnob,
      hoveredPad,
    })
  ) {
    screenText = idleText();
    screenSubtext = homeAudio.formatTime(homeAudio.elapsed, homeAudio.duration);
  }
}

function marquee(node: HTMLElement, _text: string) {
  const inner = node.firstElementChild as HTMLElement;
  const reduceMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  function measure() {
    if (reduceMotion) return;
    node.classList.remove("is-scrolling");
    node.style.removeProperty("--marquee-shift");
    node.style.removeProperty("--marquee-duration");
    inner.style.animation = "";
    const overflow = inner.scrollWidth - node.clientWidth;
    if (overflow > 2) {
      node.style.setProperty("--marquee-shift", `-${overflow + 12}px`);
      const seconds = (overflow + 12) / 45 + 2;
      inner.style.animation = `oled-marquee ${seconds}s ease-in-out infinite alternate`;
      node.classList.add("is-scrolling");
    }
  }
  requestAnimationFrame(measure);
  return {
    update() {
      requestAnimationFrame(measure);
    },
  };
}

function idleText(): string {
  return songs[currentSongIndex]?.name.toUpperCase() ?? "DELUGE.QUEST";
}

function idleSubtext(): string {
  if (!songs[currentSongIndex]) return "drop a song to begin";
  return homeAudio.loadedSongIndex === currentSongIndex
    ? "press play"
    : "press load";
}

async function fetchSongList() {
  await homeAudio.fetchSongList();
  songs = homeAudio.songs;
  if (initialSongName && songs.length > 0) {
    const target = initialSongName.toLowerCase();
    const idx = songs.findIndex((s) => s.name.toLowerCase() === target);
    if (idx >= 0) {
      homeAudio.currentSongIndex = idx;
    }
  }
  currentSongIndex = homeAudio.currentSongIndex;
  if (songs.length > 0) {
    screenText = idleText();
    screenSubtext = idleSubtext();
  }
}

async function stepSong(delta: number) {
  screenText = "LOADING";
  await homeAudio.stepSong(delta);
  syncFromAudio();
}

const DESIGN_WIDTH = 900;
// Pads sit ~44.7px apart in the 900px design; below this scale they drop under 24px.
const MIN_SCALE = 0.55;
const FOOTER_RESERVE = 50;
let wrapperWidth = DESIGN_WIDTH;
let housingHeight = 0;
let scalerEl: HTMLElement;
let availableHeight = 9999;

function measureAvailable() {
  if (!scalerEl) return;
  const top = scalerEl.getBoundingClientRect().top + window.scrollY;
  availableHeight = window.innerHeight - top - FOOTER_RESERVE;
}

function resizeVisualizer() {
  if (visualizer) visualizer.resize();
}

$: heightScale =
  housingHeight > 0 && availableHeight > 200
    ? Math.max(MIN_SCALE, availableHeight / housingHeight)
    : 1;
$: scale = Math.min(1, wrapperWidth / DESIGN_WIDTH, heightScale);
$: offsetX = (wrapperWidth - DESIGN_WIDTH * scale) / 2;
$: if (scale && mounted) requestAnimationFrame(resizeVisualizer);

const AUDITION_PALETTE = [
  "#4488DD",
  "#DD55AA",
  "#DDBB33",
  "#5AABAC",
  "#CC3030",
  "#AACC30",
  "#3355CC",
  "#FF6622",
];

const TOOLS: {
  group: string;
  label: string;
  link: string;
  color: string;
  subtext: string;
}[] = [
  {
    group: "manage",
    label: "Card Management",
    link: "/manage",
    color: AUDITION_PALETTE[0],
    subtext: "organize samples & songs",
  },
  {
    group: "stats",
    label: "Song Stats",
    link: "/stats",
    color: AUDITION_PALETTE[1],
    subtext: "library analysis & stats",
  },
  {
    group: "preview",
    label: "Song Preview",
    link: "/preview",
    color: AUDITION_PALETTE[2],
    subtext: "arrangement preview & playback",
  },
  {
    group: "score",
    label: "Score Converter",
    link: "/score",
    color: AUDITION_PALETTE[3],
    subtext: "Deluge XML → MusicXML",
  },
  {
    group: "kits",
    label: "Kit Builder",
    link: "/kits",
    color: AUDITION_PALETTE[4],
    subtext: "build & edit drum kits",
  },
  {
    group: "patch",
    label: "Patch Generator",
    link: "/patch",
    color: AUDITION_PALETTE[5],
    subtext: "random synth presets",
  },
  {
    group: "midi",
    label: "MIDI Import",
    link: "/import",
    color: AUDITION_PALETTE[6],
    subtext: "MIDI → Deluge XML",
  },
  {
    group: "backup",
    label: "Card Backup",
    link: "/backup",
    color: AUDITION_PALETTE[7],
    subtext: "git-based card backup",
  },
];

const FUTURE_TOOLS: {
  group: string;
  label: string;
  subtext: string;
  color: string;
}[] = [
  {
    group: "future-1",
    label: "Coming Soon",
    subtext: "",
    color: AUDITION_PALETTE[7],
  },
];

function phoneStyle(pad: Pad): string {
  const cell = phoneCell(pad.row, pad.col);
  return cell
    ? `; --phone-row: ${cell.row + 1}; --phone-col: ${cell.col + 1}`
    : "";
}

function soundAt(r: number, c: number): number {
  const blockRow = Math.floor(r / 4);
  const blockCol = Math.floor(c / 4);
  return blockRow * 4 + blockCol;
}

const SIDEBAR_LEFT: {
  rows: number[];
  color: string;
  link: string;
  label: string;
  group: string;
  subtext: string;
}[] = [
  {
    rows: [0, 1],
    color: GREEN,
    link: "/faq",
    label: "FAQ",
    group: "faq",
    subtext: "open source / community",
  },
  {
    rows: [2, 3],
    color: RED,
    link: "/songs",
    label: "Songs",
    group: "songs",
    subtext: "browse all tracks",
  },
  {
    rows: [4, 5],
    color: GREEN,
    link: "/changelog",
    label: "Changelog",
    group: "changelog",
    subtext: "view updates & changes",
  },
  {
    rows: [6, 7],
    color: RED,
    link: "https://github.com/dannybrown37/deluge",
    label: "GitHub",
    group: "github",
    subtext: "view source code",
  },
];

function sidebarLeftAt(r: number): (typeof SIDEBAR_LEFT)[number] {
  return SIDEBAR_LEFT.find((s) => s.rows.includes(r))!;
}

function initPads() {
  pads = [];
  for (let r = 0; r < ROWS; r++) {
    const row: Pad[] = [];
    for (let c = 0; c < COLS; c++) {
      const idx = soundAt(r, c);
      let color = OFF;
      let glowIntensity = 0;
      let active = false;
      let label: string | undefined;
      let group: string | undefined;
      let soundIndex: number | undefined;
      let velocity: number | undefined;

      if (idx < PAD_SOUNDS.length) {
        const sound = PAD_SOUNDS[idx];
        const localR = r % 4,
          localC = c % 4;
        velocity = velocityForPosition(localR, localC);
        color = sound.color;
        glowIntensity = glowForVelocity(velocity);
        active = true;
        label = sound.name;
        group = `sound-${idx}`;
        soundIndex = idx;
      }

      row.push({
        row: r,
        col: c,
        color,
        glowIntensity,
        active,
        label,
        group,
        soundIndex,
        velocity,
      });
    }
    pads.push(row);
  }

  sidebarPads = [];
  for (let r = 0; r < ROWS; r++) {
    const row: Pad[] = [];
    for (let c = 0; c < SIDEBAR_COLS; c++) {
      let color = OFF;
      let glowIntensity = 0;
      let active = false;
      let link: string | undefined;
      let label: string | undefined;
      let group: string | undefined;

      if (c === 0) {
        const s = sidebarLeftAt(r);
        color = s.color;
        glowIntensity = 0.5;
        active = true;
        link = s.link;
        label = s.label;
        group = s.group;
      } else {
        const toolIdx = r;
        if (toolIdx < TOOLS.length) {
          const tool = TOOLS[toolIdx];
          color = tool.color;
          glowIntensity = 0.5;
          active = true;
          link = tool.link;
          label = tool.label;
          group = tool.group;
        } else {
          const futureIdx = toolIdx - TOOLS.length;
          if (futureIdx < FUTURE_TOOLS.length) {
            const f = FUTURE_TOOLS[futureIdx];
            color = f.color;
            glowIntensity = 0.15;
            active = false;
            label = f.label;
            group = f.group;
          }
        }
      }

      row.push({
        row: r,
        col: c,
        color,
        glowIntensity,
        active,
        link,
        label,
        group,
      });
    }
    sidebarPads.push(row);
  }
}
initPads();

function handlePadHover(pad: Pad) {
  if (!pad.label) return;
  hoveredPad = true;
  screenText = pad.label.toUpperCase();
  if (pad.soundIndex !== undefined && pad.velocity !== undefined) {
    const pct = Math.round(pad.velocity * 100);
    screenSubtext = `velocity ${pct}%`;
    return;
  }
  const allTools = [...TOOLS, ...FUTURE_TOOLS];
  const match = allTools.find((t) => t.group === pad.group);
  if (match) {
    screenSubtext = match.subtext;
  } else {
    const sidebarMatch = SIDEBAR_LEFT.find((s) => s.group === pad.group);
    if (sidebarMatch) screenSubtext = sidebarMatch.subtext;
    else screenSubtext = "";
  }
}

function handlePadLeave() {
  hoveredPad = false;
  screenText = idleText();
  screenSubtext = isPlaying
    ? homeAudio.formatTime(homeAudio.elapsed, homeAudio.duration)
    : idleSubtext();
}

async function ensurePadAudio() {
  if (!padAudioCtx) {
    padAudioCtx = new AudioContext();
    padEffects = new PadEffectsChain(padAudioCtx);
    padEffects.updateVolume(knobValues[6]);
    padEffects.updateFilter(knobValues[2], knobValues[3]);
    padEffects.updateReverb(knobValues[4]);
    padEffects.updateDelay(knobValues[0], knobValues[1]);
  }
  if (padAudioCtx.state === "suspended") await padAudioCtx.resume();
}

async function handlePadClick(pad: Pad) {
  if (pad.soundIndex !== undefined && pad.velocity !== undefined) {
    await ensurePadAudio();
    PAD_SOUNDS[pad.soundIndex].play(
      padAudioCtx!,
      padEffects!.input,
      pad.velocity,
    );
    return;
  }
  if (pad.link) {
    if (pad.link.startsWith("http"))
      window.open(pad.link, "_blank", "noopener");
    else navigate(pad.link);
  }
}

function handleKnobStart(idx: number, e: MouseEvent | TouchEvent) {
  draggingKnob = idx;
  const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
  dragStartY = clientY;
  dragStartAngle = knobAngles[idx];
  e.preventDefault();
}

function initVisualizer() {
  if (visualizer || !vizCanvas) return;
  visualizer = new AudioVisualizer(vizCanvas);
  visualizer.resize();
  vizPaused = visualizer.paused;
  visualizer.start();
}

function connectVisualizerToAudio() {
  if (!visualizer || visualizer.connected || !homeAudio.analyserNode) return;
  visualizer.connect(homeAudio.analyserNode);
}

async function initAudio() {
  await homeAudio.initAudio();
  applyKnobs();
  connectVisualizerToAudio();
  if (
    songs.length > 0 &&
    homeAudio.loadedSongIndex !== homeAudio.currentSongIndex
  )
    await loadSong(homeAudio.currentSongIndex);
}

async function loadSong(idx: number) {
  screenText = "LOADING";
  screenSubtext = songs[idx]?.name ?? "";
  const ok = await homeAudio.loadSong(idx);
  if (ok) {
    syncFromAudio();
    screenText = homeAudio.currentSong!.name.toUpperCase();
    screenSubtext = "press play";
  } else {
    screenText = "ERROR";
    screenSubtext = "load failed";
  }
}

function resetKnobs() {
  knobValues = [...DEFAULT_KNOB_VALUES];
  knobAngles = knobValues.map((v) => (v / 127) * 270 - 135);
  updateVolume();
  updateFilter();
  updateReverb();
  updateDelay();
  updatePlaybackRate();
}

function handleLoad() {
  if (songs.length === 0) return;
  browsing = !browsing;
  if (browsing) {
    browseIndex = browseSongs.findIndex(
      (b) => b.realIndex === currentSongIndex,
    );
    screenText = "LOAD SONG";
    screenSubtext = `${songs.length} songs`;
  } else {
    screenText = idleText();
    screenSubtext = idleSubtext();
  }
}

function handleReset() {
  resetKnobs();
  screenText = idleText();
  screenSubtext = "knobs reset";
}

function songSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

async function chooseSong(idx: number) {
  browsing = false;
  await initAudio();
  resetKnobs();
  await loadSong(idx);
  const song = songs[idx];
  if (song) navigate(`/songs/${songSlug(song.name)}`);
}

function handleOutsideClick(e: MouseEvent) {
  if (!browsing) return;
  const t = e.target as HTMLElement;
  if (t.closest(".song-browser") || t.closest(".load-btn")) return;
  browsing = false;
  screenSubtext = idleSubtext();
}

function handleBrowseKeys(e: KeyboardEvent) {
  if (!browsing) return;
  if (e.key === "Escape") {
    browsing = false;
    screenSubtext = idleSubtext();
    return;
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    browseIndex = (browseIndex + 1) % browseSongs.length;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    browseIndex = (browseIndex - 1 + browseSongs.length) % browseSongs.length;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    chooseSong(browseSongs[browseIndex]?.realIndex ?? 0);
  }
}

function applyKnobs() {
  homeAudio.updateVolume(knobValues[6]);
  homeAudio.updateFilter(knobValues[2], knobValues[3]);
  homeAudio.updateReverb(knobValues[4]);
  homeAudio.updateDelay(knobValues[0], knobValues[1]);
  homeAudio.updatePlaybackRate(knobValues[5]);
  if (padEffects) {
    padEffects.updateVolume(knobValues[6]);
    padEffects.updateFilter(knobValues[2], knobValues[3]);
    padEffects.updateReverb(knobValues[4]);
    padEffects.updateDelay(knobValues[0], knobValues[1]);
  }
}

function updateVolume() {
  homeAudio.updateVolume(knobValues[6]);
  padEffects?.updateVolume(knobValues[6]);
}
function updateReverb() {
  homeAudio.updateReverb(knobValues[4]);
  padEffects?.updateReverb(knobValues[4]);
}
function updateDelay() {
  homeAudio.updateDelay(knobValues[0], knobValues[1]);
  padEffects?.updateDelay(knobValues[0], knobValues[1]);
}
function updateFilter() {
  homeAudio.updateFilter(knobValues[2], knobValues[3]);
  padEffects?.updateFilter(knobValues[2], knobValues[3]);
}
function updatePlaybackRate() {
  homeAudio.updatePlaybackRate(knobValues[5]);
}

function getPlaybackRate(): number {
  const v = knobValues[5];
  if (v <= 64) return 0.5 + (v / 64) * 0.5;
  return 1.0 + ((v - 64) / 63) * 1.0;
}

async function togglePlay() {
  await initAudio();
  await homeAudio.togglePlay(getPlaybackRate());
  syncFromAudio();
  if (!homeAudio.isPlaying && homeAudio.playOffset > 0) {
    screenText = idleText();
    screenSubtext = `paused · ${homeAudio.formatTime(homeAudio.playOffset, homeAudio.duration)}`;
  } else if (!homeAudio.isPlaying) {
    screenText = idleText();
    screenSubtext = idleSubtext();
  }
}

function handleKnobMove(e: MouseEvent | TouchEvent) {
  if (draggingKnob === null) return;
  const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;
  const delta = (dragStartY - clientY) * 1.5;
  knobAngles[draggingKnob] = Math.max(
    -135,
    Math.min(135, dragStartAngle + delta),
  );
  knobValues[draggingKnob] = Math.round(
    ((knobAngles[draggingKnob] + 135) / 270) * 127,
  );
  screenText = knobMeta[draggingKnob].name.toUpperCase();
  screenSubtext = `${knobValues[draggingKnob]}`;
  if (draggingKnob === 0 || draggingKnob === 1) updateDelay();
  if (draggingKnob === 4) updateReverb();
  if (draggingKnob === 6) updateVolume();
  if (draggingKnob === 5) updatePlaybackRate();
  if (draggingKnob === 2 || draggingKnob === 3) updateFilter();
}

function handleKnobEnd() {
  if (draggingKnob !== null) {
    draggingKnob = null;
    holdKnobDisplay();
  }
}

function handleKnobWheel(idx: number, e: WheelEvent) {
  const delta = e.deltaY > 0 ? -5 : 5;
  knobAngles[idx] = Math.max(-135, Math.min(135, knobAngles[idx] + delta));
  knobValues[idx] = Math.round(((knobAngles[idx] + 135) / 270) * 127);
  screenText = knobMeta[idx].name.toUpperCase();
  screenSubtext = `${knobValues[idx]}`;
  if (idx === 0 || idx === 1) updateDelay();
  if (idx === 4) updateReverb();
  if (idx === 6) updateVolume();
  if (idx === 5) updatePlaybackRate();
  if (idx === 2 || idx === 3) updateFilter();
  holdKnobDisplay();
}

onMount(() => {
  mounted = true;
  // A /songs/[slug] visit leaves its navigate-on-advance hook on the shared
  // player; the home page advances in place instead.
  homeAudio.onNavigate = null;
  fetchSongList();

  requestAnimationFrame(() => {
    measureAvailable();
  });
  initVisualizer();
  connectVisualizerToAudio();
  function onResize() {
    measureAvailable();
    visualizer?.resize();
  }

  unsubscribe = homeAudio.subscribe(() => {
    syncFromAudio();
  });

  if (homeAudio.isPlaying || homeAudio.songLoaded) {
    syncFromAudio();
  }

  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", handleBrowseKeys);
  window.addEventListener("mousedown", handleOutsideClick);
  window.addEventListener("mousemove", handleKnobMove);
  window.addEventListener("mouseup", handleKnobEnd);
  window.addEventListener("touchmove", handleKnobMove, { passive: false });
  window.addEventListener("touchend", handleKnobEnd);

  return () => {
    unsubscribe?.();
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", handleBrowseKeys);
    window.removeEventListener("mousedown", handleOutsideClick);
    window.removeEventListener("mousemove", handleKnobMove);
    window.removeEventListener("mouseup", handleKnobEnd);
    window.removeEventListener("touchmove", handleKnobMove);
    window.removeEventListener("touchend", handleKnobEnd);
    if (knobDisplayTimer) clearTimeout(knobDisplayTimer);
    if (padAudioCtx) {
      try {
        padAudioCtx.close();
      } catch {}
      padAudioCtx = null;
      padEffects = null;
    }
    visualizer?.destroy();
    visualizer = null;
  };
});
</script>

<div class="deluge-layout">
<div class="deluge-scaler" bind:this={scalerEl} bind:clientWidth={wrapperWidth} style={housingHeight > 0 ? `height: ${housingHeight * scale}px` : ''}>
<div class="deluge-housing" bind:clientHeight={housingHeight} style="transform: scale({scale}); transform-origin: top left; position: relative; left: {offsetX}px;">
  <div class="wood-panel wood-panel--left"></div>

  <div class="deluge-body">
    <!-- Control panel: knobs + logo + screen only -->
    <div class="control-panel">

      <!-- LEFT: 2 black + 2 gold knobs as separate diagonal columns -->
      <div class="knobs-left" style="position:relative; width:265px; height:114px;">
        <!-- 4 knobs positioned absolutely: bottom-left black is anchor -->
        <!-- Knob 0: upper black — top row, left -->
        <div
          class="knob-hitbox"
          style="position:absolute; top:0; left:79px;"
          role="slider" tabindex="0"
          aria-label={knobMeta[0].name}
          aria-valuenow={knobValues[0]}
          title={knobTip(0)}
          on:mousedown={(e) => handleKnobStart(0, e)}
          on:touchstart={(e) => handleKnobStart(0, e)}
          on:wheel|preventDefault={(e) => handleKnobWheel(0, e)}
        >
          <div class="knob-3d" style="transform: rotate({knobAngles[0]}deg)">
            <div class="knob-barrel knob-barrel--black"></div>
            <div class="knob-top knob-top--black">
              <div class="knob-notch"></div>
            </div>
          </div>
        </div>
        <!-- Knob 1: lower black — bottom row, far left (anchor) -->
        <div
          class="knob-hitbox"
          style="position:absolute; bottom:0; left:0;"
          role="slider" tabindex="0"
          aria-label={knobMeta[1].name}
          aria-valuenow={knobValues[1]}
          title={knobTip(1)}
          on:mousedown={(e) => handleKnobStart(1, e)}
          on:touchstart={(e) => handleKnobStart(1, e)}
          on:wheel|preventDefault={(e) => handleKnobWheel(1, e)}
        >
          <div class="knob-3d" style="transform: rotate({knobAngles[1]}deg)">
            <div class="knob-barrel knob-barrel--black"></div>
            <div class="knob-top knob-top--black">
              <div class="knob-notch"></div>
            </div>
          </div>
        </div>
        <!-- Knob 2: upper gold — top row, right -->
        <div
          class="knob-hitbox"
          style="position:absolute; top:0; left:209px;"
          role="slider" tabindex="0"
          aria-label={knobMeta[2].name}
          aria-valuenow={knobValues[2]}
          title={knobTip(2)}
          on:mousedown={(e) => handleKnobStart(2, e)}
          on:touchstart={(e) => handleKnobStart(2, e)}
          on:wheel|preventDefault={(e) => handleKnobWheel(2, e)}
        >
          <div class="knob-3d" style="transform: rotate({knobAngles[2]}deg)">
            <div class="knob-barrel knob-barrel--gold"></div>
            <div class="knob-top knob-top--gold">
              <div class="knob-notch knob-notch--dark"></div>
            </div>
          </div>
        </div>
        <!-- Knob 3: lower gold — bottom row, middle -->
        <div
          class="knob-hitbox"
          style="position:absolute; bottom:0; left:128px;"
          role="slider" tabindex="0"
          aria-label={knobMeta[3].name}
          aria-valuenow={knobValues[3]}
          title={knobTip(3)}
          on:mousedown={(e) => handleKnobStart(3, e)}
          on:touchstart={(e) => handleKnobStart(3, e)}
          on:wheel|preventDefault={(e) => handleKnobWheel(3, e)}
        >
          <div class="knob-3d" style="transform: rotate({knobAngles[3]}deg)">
            <div class="knob-barrel knob-barrel--gold"></div>
            <div class="knob-top knob-top--gold">
              <div class="knob-notch knob-notch--dark"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- Center group: black knob + logo/screen -->
      <div class="center-group">
        <div class="knob-screen-left">
          <div
            class="knob-hitbox"
            role="slider" tabindex="0"
            aria-label={knobMeta[4].name}
            aria-valuenow={knobValues[4]}
            title={knobTip(4)}
            on:mousedown={(e) => handleKnobStart(4, e)}
            on:touchstart={(e) => handleKnobStart(4, e)}
            on:wheel|preventDefault={(e) => handleKnobWheel(4, e)}
          >
            <div class="knob-3d" style="transform: rotate({knobAngles[4]}deg)">
              <div class="knob-barrel knob-barrel--black"></div>
              <div class="knob-top knob-top--black">
                <div class="knob-notch"></div>
              </div>
            </div>
          </div>
        </div>

        <div class="screen-area">
          <div class="deluge-logo">⌬ deluge.quest</div>
          <div class="oled-row">
            <div class="oled-screen">
              <div class="oled-text" use:marquee={screenText}><span>{screenText}</span></div>
              <div class="oled-subtext">{screenSubtext || ' '}</div>
              {#if browsing}
                <div class="song-browser" role="listbox" aria-label="Song list" tabindex="-1">
                  {#each browseSongs as { song, realIndex }, i}
                    <button
                      class="song-option"
                      class:is-current={realIndex === currentSongIndex}
                      class:is-cursor={i === browseIndex}
                      role="option"
                      aria-selected={realIndex === currentSongIndex}
                      on:click={() => chooseSong(realIndex)}
                      on:mouseenter={() => browseIndex = i}
                    >
                      <span class="song-name">{song.name}</span>
                      <span class="song-meta">
                        {#if song.duration}<span class="song-duration">{song.duration}</span>{/if}
                        {#if song.genre}<span class="song-genre">{song.genre}</span>{/if}
                        {#if song.year}<span class="song-year">{song.year}</span>{/if}
                      </span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
            <button
              class="load-btn"
              class:load-btn--open={browsing}
              on:click={handleLoad}
              aria-expanded={browsing}
              aria-label="Load song"
              title="Load"
            >
              <div class="load-btn-surface">LOAD</div>
            </button>
          </div>
        </div>
      </div>

      <div class="knobs-right">
        <!-- Black (tempo) -->
        <div class="knob-col">
          <div
            class="knob-hitbox"
            role="slider" tabindex="0"
            aria-label={knobMeta[5].name}
            aria-valuenow={knobValues[5]}
            title={knobTip(5)}
            on:mousedown={(e) => handleKnobStart(5, e)}
            on:touchstart={(e) => handleKnobStart(5, e)}
            on:wheel|preventDefault={(e) => handleKnobWheel(5, e)}
          >
            <div class="knob-3d" style="transform: rotate({knobAngles[5]}deg)">
              <div class="knob-barrel knob-barrel--black"></div>
              <div class="knob-top knob-top--black">
                <div class="knob-notch"></div>
              </div>
            </div>
          </div>
          <button
            class="play-btn reset-btn"
            on:click={handleReset}
            title="Reset"
            aria-label="Reset knobs to default"
          >
            <div class="play-btn-surface">
              <svg viewBox="0 0 12 12" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                <path d="M10 6a4 4 0 1 1-1.2-2.85"/>
                <path d="M10.4 1.2v2.6H7.8"/>
              </svg>
            </div>
          </button>
          <span class="btn-label">Reset Knobs</span>
        </div>
        <!-- Gold (output level) + play button below -->
        <div class="knob-col">
          <div
            class="knob-hitbox"
            role="slider" tabindex="0"
            aria-label={knobMeta[6].name}
            aria-valuenow={knobValues[6]}
            title={knobTip(6)}
            on:mousedown={(e) => handleKnobStart(6, e)}
            on:touchstart={(e) => handleKnobStart(6, e)}
            on:wheel|preventDefault={(e) => handleKnobWheel(6, e)}
          >
            <div class="knob-3d" style="transform: rotate({knobAngles[6]}deg)">
              <div class="knob-barrel knob-barrel--gold"></div>
              <div class="knob-top knob-top--gold">
                <div class="knob-notch knob-notch--dark"></div>
              </div>
            </div>
          </div>
          <button
            class="play-btn"
            class:play-btn--active={isPlaying}
            on:click={togglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title={isPlaying ? 'Pause' : 'Play'}
          >
            <div class="play-btn-surface">
              {#if isPlaying}
                <svg viewBox="0 0 12 12" width="8" height="8"><rect x="1" y="1" width="3.5" height="10" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="10" fill="currentColor"/></svg>
              {:else}
                <svg viewBox="0 0 12 12" width="8" height="8"><polygon points="2,0 12,6 2,12" fill="currentColor"/></svg>
              {/if}
            </div>
          </button>
          <span class="btn-label">{isPlaying ? 'Pause' : 'Play Music'}</span>
        </div>
      </div>
    </div>

    <!-- Pad grid: 18 columns (16 main + gap + 2 sidebar) -->
    <div class="pad-grid">
      {#each { length: ROWS } as _, r}
        {#each pads[r] as pad}
          <button
            class="pad"
            class:pad--lit={pad.glowIntensity > 0}
            class:pad--clickable={!!pad.link || pad.soundIndex !== undefined}
            class:pad--wide-only={!phoneCell(pad.row, pad.col)}
            style="--glow-color: {pad.color}; --glow-intensity: {pad.glowIntensity}{phoneStyle(pad)}"
            on:mouseenter={() => handlePadHover(pad)}
            on:mouseleave={handlePadLeave}
            on:click={() => handlePadClick(pad)}
            aria-label={pad.label || `Pad ${pad.row + 1}-${pad.col + 1}`}
            title={pad.label}
          >{#if pad.row % 4 === 0 && pad.col % 4 === 0}<span class="pad-name" aria-hidden="true">{pad.label}</span>{/if}</button>
        {/each}
        <div class="grid-gap"></div>
        {#each sidebarPads[r] as pad}
          <button
            class="pad pad--sidebar"
            class:pad--lit={pad.glowIntensity > 0}
            class:pad--clickable={!!pad.link || pad.soundIndex !== undefined}
            style="--glow-color: {pad.color}; --glow-intensity: {pad.glowIntensity}; --phone-row: {pad.row + 1}; --phone-col: {pad.col + 10}"
            on:mouseenter={() => handlePadHover(pad)}
            on:mouseleave={handlePadLeave}
            on:click={() => handlePadClick(pad)}
            aria-label={pad.label || `Sidebar ${pad.row + 1}-${pad.col + 1}`}
            title={pad.label}
          ></button>
        {/each}
      {/each}
    </div>

    <div class="grid-labels">
      <div class="grid-label-group grid-label-group--sound0"><span class="grid-label-text">Kick ↑</span></div>
      <div class="grid-label-group grid-label-group--sound1"><span class="grid-label-text">Tom ↓</span></div>
      <div class="grid-label-group grid-label-group--sound2"><span class="grid-label-text">Snare ↑</span></div>
      <div class="grid-label-group grid-label-group--sound3"><span class="grid-label-text">Zap ↓</span></div>
      <div class="grid-label-group grid-label-group--sound4"><span class="grid-label-text">Hat ↑</span></div>
      <div class="grid-label-group grid-label-group--sound5"><span class="grid-label-text">Blip ↓</span></div>
      <div class="grid-label-group grid-label-group--sound6"><span class="grid-label-text">Clap ↑</span></div>
      <div class="grid-label-group grid-label-group--sound7"><span class="grid-label-text">Sweep ↓</span></div>
      <div class="grid-labels-gap"></div>
      <div class="grid-label-group grid-label-group--sidebar-left"><span class="grid-label-text">Meta</span></div>
      <div class="grid-label-group grid-label-group--sidebar-right"><span class="grid-label-text">Tools</span></div>
    </div>
  </div>

  <div class="wood-panel wood-panel--right"></div>
</div>
</div>

<div class="viz-container">
  <canvas class="audio-visualizer" bind:this={vizCanvas}></canvas>
  <div class="viz-controls">
    <button class="viz-toggle" on:click={toggleVizPaused} title={vizPaused ? 'Resume animation' : 'Pause animation'} aria-label={vizPaused ? 'Resume animation' : 'Pause animation'}>
      {vizPaused ? '⊘' : '≈'}
    </button>
    <button class="viz-toggle" on:click={toggleVizMode} title="Switch visualizer mode" aria-label="Switch visualizer mode">
      {vizMode === 'bars' ? '⊞' : '◯'}
    </button>
  </div>
</div>
</div>

<style>
  /* === Layout wrapper: fills available height from parent === */
  .deluge-layout {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }

  /* === Scaler wrapper === */
  .deluge-scaler {
    width: 100%;
    max-width: 100vw;
    position: relative;
    overflow: hidden;
    flex-shrink: 0;
    aspect-ratio: 5 / 3;
  }

  /* === Housing === */
  .deluge-housing {
    display: flex;
    width: 900px;
    user-select: none;
    filter: drop-shadow(0 12px 40px rgba(0,0,0,0.5));
  }

  .wood-panel {
    width: 28px;
    flex-shrink: 0;
    background:
      repeating-linear-gradient(180deg,
        transparent 0px, transparent 3px,
        rgba(0,0,0,0.06) 3px, rgba(0,0,0,0.06) 4px
      ),
      linear-gradient(90deg,
        rgba(0,0,0,0.15) 0%, transparent 30%, transparent 70%, rgba(0,0,0,0.15) 100%
      ),
      linear-gradient(180deg,
        #7A4A30 0%, #8B5838 10%, #6B3E28 20%, #8B5838 30%,
        #7A4A30 40%, #6B3E28 50%, #8B5838 60%, #7A4A30 70%,
        #6B3E28 80%, #8B5838 90%, #7A4A30 100%
      );
  }
  .wood-panel--left {
    border-radius: 14px 0 0 14px;
    border-right: 1px solid #3A2218;
  }
  .wood-panel--right {
    border-radius: 0 14px 14px 0;
    border-left: 1px solid #3A2218;
  }

  .deluge-body {
    flex: 1;
    background: #111114;
    padding: 0.6rem 1rem 0.3rem;
    position: relative;
    min-width: 0;
  }

  /* === Control panel === */
  .control-panel {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    margin-bottom: 0.6rem;
    padding: 0.25rem 0;
  }

  /* --- Left knobs: black col + gold col, each with diagonal offset --- */
  .knobs-left {
    position: relative;
    width: 156px;
    height: 114px;
    flex-shrink: 0;
  }

  /* --- Right knobs: gold + black, same row --- */
  .knobs-right {
    display: flex;
    gap: 10px;
    align-self: flex-start;
    flex-shrink: 0;
  }
  .knob-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  /* --- Play button --- */
  .play-btn {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: none;
    padding: 0;
    cursor: pointer;
    background: linear-gradient(180deg, #3A3A40 0%, #252528 40%, #1A1A1E 100%);
    box-shadow:
      0 2px 1px rgba(0,0,0,0.4),
      inset 0 1px 0 rgba(255,255,255,0.06);
    display: flex;
    align-items: center;
    justify-content: center;
    transition: box-shadow 0.1s;
  }
  .play-btn:hover {
    box-shadow:
      0 2px 1px rgba(0,0,0,0.4),
      inset 0 1px 0 rgba(255,255,255,0.06),
      0 0 8px rgba(212,168,71,0.3);
  }
  .play-btn:active {
    transform: scale(0.95);
  }
  .play-btn-surface {
    color: #888;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .play-btn--active .play-btn-surface {
    color: #D4A847;
  }
  .btn-label {
    font-family: 'DM Mono', monospace;
    font-size: 0.45rem;
    color: #8A8A8A;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    white-space: nowrap;
  }

  .load-btn {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: none;
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(180deg, #3A3A40 0%, #252528 40%, #1A1A1E 100%);
    box-shadow:
      0 2px 1px rgba(0,0,0,0.4),
      inset 0 1px 0 rgba(255,255,255,0.06);
    transition: box-shadow 0.1s;
  }
  .load-btn:hover {
    box-shadow:
      0 2px 1px rgba(0,0,0,0.4),
      inset 0 1px 0 rgba(255,255,255,0.06),
      0 0 8px rgba(212,168,71,0.3);
  }
  .load-btn:active {
    transform: scale(0.95);
  }
  .load-btn-surface {
    font-family: 'DM Mono', monospace;
    font-size: 0.4rem;
    font-weight: 500;
    letter-spacing: 0.02em;
    color: #888;
  }

  /* --- Knob rendering --- */
  .knob-hitbox {
    width: 56px;
    height: 56px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: grab;
    flex-shrink: 0;
  }
  .knob-hitbox:active { cursor: grabbing; }

  .knob-3d {
    position: relative;
    width: 48px;
    height: 48px;
  }

  .knob-barrel {
    position: absolute;
    inset: 0;
    border-radius: 50%;
  }
  .knob-barrel--gold {
    box-shadow:
      0 4px 1px #7A5818,
      0 5px 1px #6A4810,
      0 6px 2px rgba(0,0,0,0.5);
    background: linear-gradient(180deg,
      #C4942A 0%, #9A7420 40%, #7A5818 100%
    );
  }
  .knob-barrel--black {
    box-shadow:
      0 4px 1px #1A1A1E,
      0 5px 1px #111,
      0 6px 2px rgba(0,0,0,0.5);
    background: linear-gradient(180deg,
      #3A3A40 0%, #252528 40%, #1A1A1E 100%
    );
  }

  .knob-top {
    position: absolute;
    inset: 3px;
    border-radius: 50%;
    z-index: 1;
  }
  .knob-top--gold {
    background:
      repeating-conic-gradient(from 0deg,
        #C4942A 0deg 2.5deg,
        #D4A847 2.5deg 3.5deg,
        #B08828 3.5deg 5deg,
        #C4942A 5deg 7.5deg
      );
    border: 1px solid #A07828;
    box-shadow:
      inset 0 2px 4px rgba(255,255,200,0.2),
      inset 0 -2px 4px rgba(0,0,0,0.2);
  }
  .knob-top--gold:hover {
    box-shadow:
      inset 0 2px 4px rgba(255,255,200,0.3),
      inset 0 -2px 4px rgba(0,0,0,0.15),
      0 0 8px rgba(212,168,71,0.3);
  }
  .knob-top--black {
    background:
      repeating-conic-gradient(from 0deg,
        #252528 0deg 2.5deg,
        #3A3A40 2.5deg 3.5deg,
        #1E1E22 3.5deg 5deg,
        #2A2A2E 5deg 7.5deg
      );
    border: 1px solid #444;
    box-shadow:
      inset 0 2px 4px rgba(255,255,255,0.06),
      inset 0 -2px 4px rgba(0,0,0,0.3);
  }
  .knob-top--black:hover {
    box-shadow:
      inset 0 2px 4px rgba(255,255,255,0.1),
      inset 0 -2px 4px rgba(0,0,0,0.2),
      0 0 6px rgba(255,255,255,0.08);
  }

  .knob-notch {
    position: absolute;
    top: 4px;
    left: 50%;
    transform: translateX(-50%);
    width: 3px;
    height: 10px;
    background: #CCC;
    border-radius: 1.5px;
    box-shadow: 0 0 2px rgba(0,0,0,0.4);
  }
  .knob-notch--dark {
    background: #2A1A0A;
    box-shadow: 0 0 2px rgba(0,0,0,0.2);
  }

  /* --- Center group: knob + logo/screen together --- */
  .center-group {
    display: flex;
    align-items: center;
    align-self: center;
    gap: 6px;
    margin-left: auto;
    margin-right: auto;
    transform: translateX(-56px);
  }

  .knob-screen-left {
    flex-shrink: 0;
    display: flex;
    align-items: flex-end;
    align-self: flex-end;
  }

  .screen-area {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
    width: 240px;
    flex-shrink: 0;
  }
  .oled-row {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    width: 100%;
  }
  .deluge-logo {
    font-family: 'DM Mono', monospace;
    font-size: 1.2rem;
    font-weight: 500;
    color: #888;
    letter-spacing: 0.16em;
    text-transform: lowercase;
    transform: translateX(-14px);
  }
  .oled-screen {
    position: relative;
    background: #020204;
    border: 1px solid #1A1A1E;
    border-radius: 3px;
    padding: 0.35rem 0.7rem;
    flex: 1 1 auto;
    min-width: 0;
    text-align: center;
    box-shadow: inset 0 1px 6px rgba(0,0,0,0.9);
  }
  .oled-text {
    font-family: 'DM Mono', monospace;
    font-size: 0.75rem;
    font-weight: 500;
    color: #E0DDD6;
    letter-spacing: 0.08em;
    white-space: nowrap;
    overflow: hidden;
  }
  .oled-text > span {
    display: inline-block;
    will-change: transform;
  }
  @keyframes -global-oled-marquee {
    0%, 18%   { transform: translateX(0); }
    82%, 100% { transform: translateX(var(--marquee-shift, 0)); }
  }
  @media (prefers-reduced-motion: reduce) {
    .oled-text { text-overflow: ellipsis; }
  }
  .oled-subtext {
    font-family: 'DM Mono', monospace;
    font-size: 0.55rem;
    color: #777;
    margin-top: 0.1rem;
    letter-spacing: 0.04em;
  }

  .song-browser {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    top: calc(100% + 5px);
    z-index: 30;
    width: 620px;
    max-width: 88vw;
    max-height: 320px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1px;
    background: #08080B;
    border: 1px solid #3A3A42;
    border-radius: 4px;
    box-shadow: 0 10px 28px rgba(0,0,0,0.85);
    padding: 4px;
  }
  .song-option {
    background: none;
    border: none;
    cursor: pointer;
    text-align: left;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.3rem 0.45rem;
    font-family: 'DM Mono', monospace;
    font-size: 0.78rem;
    line-height: 1.2;
    letter-spacing: 0.02em;
    color: #C9C5BC;
    border-radius: 3px;
  }
  .song-option.is-cursor {
    background: #2A2A33;
    color: #FFFFFF;
  }
  .song-option.is-current {
    color: #D4A847;
  }
  .song-name {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .song-meta {
    flex: 0 0 auto;
    display: flex;
    gap: 0.6rem;
    font-size: 0.66rem;
    color: #8E8A82;
    letter-spacing: 0.06em;
  }
  .song-option.is-cursor .song-meta { color: #9A968E; }

  .song-browser::-webkit-scrollbar { width: 8px; }
  .song-browser::-webkit-scrollbar-thumb { background: #3A3A42; border-radius: 4px; }

  /* === Pad grid: 16 main + gap + 2 sidebar === */
  .pad-grid {
    display: grid;
    grid-template-columns: repeat(16, 1fr) 8px repeat(2, 1fr);
    gap: 3px;
    min-width: 0;
  }

  .grid-gap {
    grid-column: 17;
    width: 8px;
  }

  .pad {
    aspect-ratio: 1;
    border: none;
    border-radius: 3px;
    cursor: default;
    padding: 0;
    transition: box-shadow 0.05s, transform 0.05s;
    background: rgba(220, 215, 205, 0.12);
    border: 1px solid rgba(255,255,255,0.06);
    box-shadow:
      inset 0 1px 0 rgba(255,255,255,0.08),
      inset 0 -1px 0 rgba(0,0,0,0.2),
      0 1px 2px rgba(0,0,0,0.25);
  }

  .pad--lit {
    background:
      radial-gradient(circle at 50% 55%,
        color-mix(in srgb, var(--glow-color) calc(var(--glow-intensity) * 100%), transparent) 0%,
        rgba(220, 215, 205, 0.1) 65%
      );
    box-shadow:
      inset 0 1px 0 rgba(255,255,255,0.1),
      inset 0 -1px 0 rgba(0,0,0,0.15),
      0 0 calc(var(--glow-intensity) * 8px) color-mix(in srgb, var(--glow-color) calc(var(--glow-intensity) * 50%), transparent),
      0 1px 2px rgba(0,0,0,0.2);
  }

  .pad--clickable { cursor: pointer; }
  .pad--clickable:hover {
    transform: scale(1.08);
    box-shadow:
      0 0 12px color-mix(in srgb, var(--glow-color) 50%, transparent),
      inset 0 1px 0 rgba(255,255,255,0.15),
      0 2px 4px rgba(0,0,0,0.3);
  }

  .pad-name { display: none; }

  .grid-labels {
    pointer-events: none;
    display: grid;
    grid-template-columns: repeat(16, 1fr) 8px repeat(2, 1fr);
    gap: 3px;
    margin-top: 1px;
    line-height: 1;
    height: 18px;
  }
  .grid-labels-gap {
    grid-column: 17;
    width: 8px;
  }
  .grid-label-group {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 2px;
    font-family: 'DM Mono', monospace;
    font-size: 0.42rem;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: rgba(255,255,255,0.5);
  }
  .grid-label-text {
    line-height: 1;
  }
  .grid-label-group--sound0 { grid-column: 1 / 3; }
  .grid-label-group--sound1 { grid-column: 3 / 5; }
  .grid-label-group--sound2 { grid-column: 5 / 7; }
  .grid-label-group--sound3 { grid-column: 7 / 9; }
  .grid-label-group--sound4 { grid-column: 9 / 11; }
  .grid-label-group--sound5 { grid-column: 11 / 13; }
  .grid-label-group--sound6 { grid-column: 13 / 15; }
  .grid-label-group--sound7 { grid-column: 15 / 17; }
  .grid-label-group--sidebar-left { grid-column: 18; }
  .grid-label-group--sidebar-right { grid-column: 19; }

  .viz-container {
    position: relative;
    flex: 1;
    min-height: 40px;
    overflow: hidden;
  }

  .audio-visualizer {
    display: block;
    width: 100%;
    height: 100%;
  }

  .viz-controls {
    position: absolute;
    top: 4px;
    right: 4px;
    display: flex;
    gap: 4px;
  }

  .viz-toggle {
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 1rem;
    width: 28px;
    height: 28px;
    border-radius: 4px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    transition: background 0.2s, color 0.2s;
    line-height: 1;
  }

  .viz-toggle:hover {
    background: var(--code-bg);
    color: var(--text);
  }

  /* Mobile: much larger buttons at narrow viewports (account for housing scale) */
  @media (max-width: 520px) {
    .play-btn, .load-btn {
      width: 56px;
      height: 56px;
    }
    .load-btn-surface {
      font-size: 0.75rem;
    }
    .play-btn-surface svg {
      width: 14px;
      height: 14px;
    }
    .btn-label {
      display: none;
    }
    .pad-grid, .grid-labels {
      grid-template-columns: repeat(8, minmax(0, 1fr)) 8px repeat(2, minmax(0, 1fr));
    }
    .pad-grid { gap: 5px; }
    .pad {
      grid-row: var(--phone-row);
      grid-column: var(--phone-col);
      border-radius: 6px;
    }
    .pad--wide-only, .grid-gap { display: none; }
    .pad-name {
      display: block;
      width: fit-content;
      margin: auto auto 4px;
      padding: 2px 5px;
      border-radius: 4px;
      background: rgba(8,8,11,0.82);
      color: #E0DDD6;
      font-family: 'DM Mono', monospace;
      font-size: 20px;
      line-height: 1;
    }
    .pad:has(.pad-name) { display: flex; }
    .grid-labels { gap: 5px; height: 32px; }
    .grid-label-group { font-size: 22px; letter-spacing: 0; color: rgba(255,255,255,0.7); }
    .grid-label-group:not([class*="sidebar"]), .grid-labels-gap { display: none; }
    .grid-label-group--sidebar-left { grid-column: 10; }
    .grid-label-group--sidebar-right { grid-column: 11; }
  }

</style>
