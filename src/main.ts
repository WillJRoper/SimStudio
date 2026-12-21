import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import icons from "../design/icons.json";
import logoSvg from "../design/logo.svg?raw";
import { cssGradient, MAP_NAMES, type MapName } from "./colourmaps";
import { initGpu, type Gpu } from "./gpu";
import { FieldRenderer } from "./render";
import { runChecks } from "./sim/check";
import { GasSim } from "./sim/gas";
import { FIELD_NAMES, sample, SCENES } from "./sim/scenes";
import { fit, gridFor, pan, screenToWorld, zoomAt, type Box, type View } from "./view";

/** Grid cells along the longer side of the box. */
const CELLS = 512;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Read a saved preference; storage can be unavailable in private modes. */
function saved(key: string): string | null {
  try {
    return localStorage.getItem(`simstudio.${key}`);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(`simstudio.${key}`, value);
  } catch {
    // Nothing to do: the preference just will not persist.
  }
}

// --- Theme -----------------------------------------------------------------

type Theme = "dark" | "light";
let theme = (saved("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")) as Theme;

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $("theme").textContent = `theme:${theme}`;
}

$("theme").onclick = () => {
  theme = theme === "dark" ? "light" : "dark";
  save("theme", theme);
  applyTheme();
};
applyTheme();

// --- Logo ------------------------------------------------------------------

// The file carries fixed colours so it works on its own; here it follows the theme.
$("logo").innerHTML = logoSvg
  .replace(/<rect[^>]*\/>/, "")
  .replace(' color="#F6F0E4"', "")
  .replaceAll("#131C22", "var(--panel)");

// --- Tools -----------------------------------------------------------------

// ponytail: tools can be selected but do nothing until the painting stage.
let activeTool = 1;
const toolGrid = $("tool-grid");

icons.forEach((icon, i) => {
  const button = document.createElement("button");
  button.className = "tool";
  button.setAttribute("role", "radio");
  button.title = `${icon.name}: ${icon.does}`;
  button.setAttribute("aria-label", button.title);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon.path}"/></svg>`;
  button.onclick = () => {
    activeTool = i;
    showActiveTool();
  };
  toolGrid.append(button);
});

function showActiveTool() {
  [...toolGrid.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === activeTool)));
}
showActiveTool();

// --- What is shown ---------------------------------------------------------

let mapName = (MAP_NAMES.includes(saved("map") as MapName) ? saved("map") : "plasma") as MapName;
let showColourbar = saved("colourbar") !== "off";
let sceneIndex = Math.max(0, SCENES.findIndex((s) => s.name === saved("scene")));
let fieldIndex = 0;
let gpu: Gpu | undefined;
let renderer: FieldRenderer | undefined;
let sim: GasSim | undefined;
let box: Box = { lx: 1, ly: 1 };

const scene = () => SCENES[sceneIndex];
const fieldName = () => FIELD_NAMES[fieldIndex];
const logShown = () => fieldName() === "density" && scene().logDensity === true;

function applyColourMap() {
  renderer?.setColourMap(mapName);
  $("map").textContent = `map:${mapName}`;
  $("colourbar-bar").style.background = cssGradient(mapName);
}

function applyColourbar() {
  $("colourbar").hidden = !showColourbar;
  $("toggle-colourbar").textContent = `${showColourbar ? "[x]" : "[ ]"} colourbar`;
}

function applyField() {
  const [lo, hi] = scene().ranges[fieldName()];
  $("field").textContent = `show:${fieldName()}`;
  $("colourbar-label").textContent = fieldName();
  const ticks = [];
  for (let k = 4; k >= 0; k--) {
    const value = logShown() ? lo * (hi / lo) ** (k / 4) : lo + ((hi - lo) * k) / 4;
    ticks.push(`<span>– ${value >= 10 ? value.toFixed(0) : value.toPrecision(2)}</span>`);
  }
  $("colourbar-ticks").innerHTML = ticks.join("");
}

function loadScene() {
  $("scene").textContent = `scene:${scene().name}`;
  if (gpu) {
    // A scene is built for the canvas as it is now: the box takes its shape.
    const grid = gridFor(canvas.clientWidth, canvas.clientHeight, CELLS);
    if (sim?.nx !== grid.nx || sim?.ny !== grid.ny) {
      sim?.destroy();
      sim = new GasSim(gpu, grid.nx, grid.ny, CELLS);
    }
    box = { ...grid.box, open: scene().open };
    sim.setState(sample(scene(), grid.nx, grid.ny, CELLS));
    const count = sim.gravity.count;
    $("status-grid").textContent = `${grid.nx} × ${grid.ny}${count ? `  ${count} particles` : ""}`;
    moved = false;
    view = fit(canvas.clientWidth, canvas.clientHeight, box);
  }
  applyField();
  showTime();
}

$("map").onclick = () => {
  mapName = MAP_NAMES[(MAP_NAMES.indexOf(mapName) + 1) % MAP_NAMES.length];
  save("map", mapName);
  applyColourMap();
};

$("toggle-colourbar").onclick = () => {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  applyColourbar();
};

$("field").onclick = () => {
  fieldIndex = (fieldIndex + 1) % FIELD_NAMES.length;
  applyField();
};

// ponytail: cycling through scenes stands in for the preset gallery.
$("scene").onclick = () => {
  sceneIndex = (sceneIndex + 1) % SCENES.length;
  save("scene", scene().name);
  loadScene();
};

// --- Playback --------------------------------------------------------------

const SPEEDS = [1, 2, 4];
const STEPS_PER_FRAME = 2;
let playing = false;
let speed = 1;

function applyPlayback() {
  $("play").textContent = playing ? "pause" : "play";
  $("speed").textContent = `x${speed}`;
}

function showTime() {
  $("status-time").textContent = `t = ${(sim?.time ?? 0).toFixed(3)}`;
}

$("play").onclick = () => {
  playing = !playing;
  applyPlayback();
};

$("step").onclick = () => {
  playing = false;
  applyPlayback();
  sim?.step(1);
  sim?.readClock().then(showTime);
};

$("speed").onclick = () => {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  applyPlayback();
};

applyColourMap();
applyColourbar();
applyPlayback();

// --- Viewer ----------------------------------------------------------------

const canvas = $<HTMLCanvasElement>("canvas");
let view: View = fit(canvas.clientWidth, canvas.clientHeight, box);
const fitScale = () => fit(canvas.clientWidth, canvas.clientHeight, box).scale;

let moved = false;
function resize() {
  const dpr = devicePixelRatio;
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  // Stay fully zoomed out through layout changes until the user moves the view.
  if (!moved) view = fit(canvas.clientWidth, canvas.clientHeight, box);
  // The box keeps the shape it was built with, so a reshaped canvas crops it rather than repeat it.
  view.scale = Math.min(view.scale, fitScale());
}
new ResizeObserver(resize).observe(canvas);
resize();

// Pointer position relative to the canvas, in CSS pixels.
const local = (e: { clientX: number; clientY: number }): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// Wheel zooms about the cursor. Pinch on a trackpad arrives as ctrl + wheel with small deltas.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    moved = true;
    view = zoomAt(view, x, y, canvas.clientWidth, canvas.clientHeight, factor, box);
  },
  { passive: false },
);

// Pan with space + drag, middle-button drag, or two fingers. Two fingers also pinch-zoom.
let spaceHeld = false;
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
    spaceHeld = true;
    canvas.classList.add("grab");
    e.preventDefault();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceHeld = false;
    canvas.classList.remove("grab");
  }
});

const pointers = new Map<number, [number, number]>();
let dragging = false;

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  dragging = e.pointerType === "touch" ? pointers.size === 2 : e.button === 1 || (e.button === 0 && spaceHeld);
});

canvas.addEventListener("pointermove", (e) => {
  const now = local(e);
  const [wx, wy] = screenToWorld(view, now[0], now[1], canvas.clientWidth, canvas.clientHeight, box);
  $("status-xy").textContent = `x ${wx.toFixed(3)}  y ${wy.toFixed(3)}`;

  const before = pointers.get(e.pointerId);
  if (!before) return;
  pointers.set(e.pointerId, now);
  if (!dragging) return;
  moved = true;

  if (pointers.size === 2) {
    // The other finger has not moved in this event, so the pinch is about it.
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
    const dist = (p: [number, number]) => Math.hypot(p[0] - other[0], p[1] - other[1]);
    view = pan(view, (now[0] - before[0]) / 2, (now[1] - before[1]) / 2, canvas.clientWidth, canvas.clientHeight, box);
    const mid: [number, number] = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
    if (dist(before) > 0) view = zoomAt(view, mid[0], mid[1], canvas.clientWidth, canvas.clientHeight, dist(now) / dist(before), box);
  } else {
    view = pan(view, now[0] - before[0], now[1] - before[1], canvas.clientWidth, canvas.clientHeight, box);
  }
});

const release = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

// --- Start -----------------------------------------------------------------

function message(text: string) {
  const box = $("message");
  box.hidden = false;
  box.textContent = text;
}

async function start() {
  try {
    gpu = await initGpu(canvas);
  } catch (error) {
    message(`${(error as Error).message} SimStudio needs WebGPU: try a current version of Chrome, Edge or Safari.`);
    $("colourbar").hidden = true;
    return;
  }

  renderer = new FieldRenderer(gpu, CELLS);
  applyColourMap();

  // Solver checks, run by opening the app with ?check on the address.
  if (new URLSearchParams(location.search).has("check")) {
    const results = await runChecks(gpu);
    const lines = results.map((r) => `${r.pass ? "pass" : "FAIL"}  ${r.name}: ${r.value.toExponential(2)} (limit ${r.limit})`);
    console.log(`simstudio-check\n${lines.join("\n")}`);
    message(lines.join("\n"));
  }
  loadScene();

  let frames = 0;
  let count = 0;
  let since = performance.now();
  const frame = (now: number) => {
    if (playing) sim!.step(STEPS_PER_FRAME * speed);
    if (count++ % 6 === 0) sim!.readClock().then(showTime);

    const shown = { field: fieldIndex, range: scene().ranges[fieldName()], log: logShown(), gamma: scene().gamma };
    const dots = { buffer: sim!.gravity.particles, count: sim!.gravity.count };
    renderer!.draw(sim!.texture, dots, shown, view, box, canvas.width, canvas.height, canvas.width / canvas.clientWidth);
    $("status-zoom").textContent = `zoom ×${(fitScale() / view.scale).toFixed(1)}`;
    frames++;
    if (now - since >= 500) {
      $("status-fps").textContent = `${Math.round((frames * 1000) / (now - since))} fps`;
      frames = 0;
      since = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start().catch((error) => {
  console.error(`simstudio ${error}`);
  message(String(error));
});
