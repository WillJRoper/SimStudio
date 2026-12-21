import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import icons from "../design/icons.json";
import logoSvg from "../design/logo.svg?raw";
import { cssGradient, MAP_NAMES, type MapName } from "./colourmaps";
import { initGpu, type Gpu } from "./gpu";
import { COMPONENTS, defaultRange, PRESETS, PROPERTIES, startingLayers, type Component } from "./layers";
import { FieldRenderer } from "./render";
import { runChecks } from "./sim/check";
import { GasSim } from "./sim/gas";
import { PARTICLE_FLOATS } from "./sim/gravity";
import { sample, SCENES } from "./sim/scenes";
import { fit, gridFor, pan, screenToWorld, zoomAt, type Box, type View } from "./view";

/** Phone-sized windows get the phone layout (see style.css) and a lighter simulation. */
const PHONE = Math.min(innerWidth, innerHeight) <= 640;

/** Grid cells along the longer side of the box. */
const CELLS = PHONE ? 256 : 512;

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

// A phone has no room to spare, so there the colourbar starts hidden.
let showColourbar = (saved("colourbar") ?? (PHONE ? "off" : "on")) !== "off";
let showLayers = false;
let sceneIndex = Math.max(0, SCENES.findIndex((s) => s.name === saved("scene")));
/** Index into PRESETS, or -1 once the layers have been changed by hand. */
let presetIndex = 0;
const layers = startingLayers();
for (const component of COMPONENTS) {
  const map = saved(`map.${component}`) as MapName;
  if (MAP_NAMES.includes(map)) layers[component].map = map;
}
/** Components the current scene contains. */
const present = new Set<Component>(["gas"]);
/** Density of a thin scatter of the scene's particles: where their maps start to show. */
let faint = 1;
let fast = 1;
let gpu: Gpu | undefined;
let renderer: FieldRenderer | undefined;
let sim: GasSim | undefined;
let box: Box = { lx: 1, ly: 1 };

const scene = () => SCENES[sceneIndex];
const format = (value: number) => (Math.abs(value) >= 10 ? value.toFixed(0) : String(Number(value.toPrecision(2))));

function resetRange(component: Component) {
  Object.assign(layers[component], defaultRange(scene(), component, layers[component].property, faint, fast));
}

/** Switch to a one-click view. Components the scene lacks stay hidden. */
function applyPreset(index: number) {
  presetIndex = index;
  for (const component of COMPONENTS) {
    const property = PRESETS[index].show[component];
    layers[component].visible = property !== undefined && present.has(component);
    if (property) layers[component].property = property;
    resetRange(component);
  }
  showLayerState();
}

// The layers panel: one row per component, built once and kept in step with `layers`.
const layerRows = new Map<Component, { sync(): void }>();
{
  const panel = $("layers");
  for (const title of ["layer", "shows", "colour map", "scale", "from", "to", ""]) {
    const head = document.createElement("span");
    head.className = "head";
    head.textContent = title;
    panel.append(head);
  }
  const select = (options: readonly string[], label: string) => {
    const el = document.createElement("select");
    el.setAttribute("aria-label", label);
    for (const option of options) el.add(new Option(option));
    return el;
  };
  for (const component of COMPONENTS) {
    const layer = layers[component];
    const changed = () => {
      presetIndex = -1;
      showLayerState();
    };
    const visible = document.createElement("button");
    visible.className = "text-button layer-name";
    visible.onclick = () => {
      layer.visible = !layer.visible;
      changed();
    };
    const property = select(PROPERTIES[component], `${component}: property shown`);
    property.onchange = () => {
      layer.property = property.value;
      resetRange(component);
      changed();
    };
    const map = select(MAP_NAMES, `${component}: colour map`);
    map.onchange = () => {
      layer.map = map.value as MapName;
      changed();
    };
    const scale = document.createElement("button");
    scale.className = "text-button";
    scale.onclick = () => {
      // A logarithmic scale cannot start at or below zero.
      if (!layer.log && layer.range[0] <= 0) layer.range[0] = layer.range[1] / 1000;
      layer.log = !layer.log;
      changed();
    };
    const bounds = [0, 1].map((side) => {
      const input = document.createElement("input");
      input.type = "number";
      input.step = "any";
      input.setAttribute("aria-label", `${component}: ${side ? "top" : "bottom"} of range`);
      input.onchange = () => {
        const value = Number(input.value);
        if (Number.isFinite(value) && (!layer.log || value > 0)) layer.range[side] = value;
        changed();
      };
      return input;
    });
    const reset = document.createElement("button");
    reset.className = "text-button";
    reset.textContent = "reset";
    reset.onclick = () => {
      resetRange(component);
      changed();
    };
    const cells = [visible, property, map, scale, ...bounds, reset];
    panel.append(...cells);
    layerRows.set(component, {
      sync() {
        visible.textContent = `${layer.visible ? "[x]" : "[ ]"} ${component}`;
        property.value = layer.property;
        map.value = layer.map;
        scale.textContent = layer.log ? "log" : "linear";
        bounds.forEach((input, side) => (input.value = String(Number(layer.range[side].toPrecision(4)))));
        cells.slice(1).forEach((cell) => cell.classList.toggle("off", !layer.visible));
      },
    });
  }
}

/** Bring every control and the colourbars in step with `layers`. */
function showLayerState() {
  $("preset").textContent = `view:${presetIndex < 0 ? "custom" : PRESETS[presetIndex].name}`;
  for (const component of COMPONENTS) save(`map.${component}`, layers[component].map);
  layerRows.forEach((row) => row.sync());

  // One colourbar per visible layer.
  const bars = COMPONENTS.filter((c) => layers[c].visible).map((component) => {
    const { property, map, log, range } = layers[component];
    const [lo, hi] = range;
    const ticks = [4, 3, 2, 1, 0].map((k) => `<span>– ${format(log ? lo * (hi / lo) ** (k / 4) : lo + ((hi - lo) * k) / 4)}</span>`);
    return `<div class="colourbar-item">
      <button class="text-button" data-component="${component}" aria-label="Change colour map for ${component}">map:${map}</button>
      <div class="colourbar-body">
        <div class="colourbar-bar" style="background:${cssGradient(map)}"></div>
        <div class="colourbar-ticks">${ticks.join("")}</div>
      </div>
      <div>${component}<br>${property}</div>
    </div>`;
  });
  $("colourbar").innerHTML = bars.join("");
  $("colourbar").hidden = !showColourbar || bars.length === 0;
  $("toggle-colourbar").textContent = `${showColourbar ? "[x]" : "[ ]"} colourbar`;
  $("layers").hidden = !showLayers;
  $("toggle-layers").textContent = `${showLayers ? "[x]" : "[ ]"} layers`;
}

function loadScene() {
  $("scene").textContent = `scene:${scene().name}`;
  if (gpu) {
    // A scene is built for the canvas as it is now: the box takes its shape.
    const grid = gridFor(canvas.clientWidth, canvas.clientHeight, CELLS);
    if (sim?.nx !== grid.nx || sim?.ny !== grid.ny) {
      sim?.destroy();
      sim = new GasSim(gpu, grid.nx, grid.ny, grid.cells);
      renderer!.setSim(sim);
    }
    box = { ...grid.box, open: scene().open };
    const start = sample(scene(), grid.nx, grid.ny, grid.cells);
    sim.setState(start);

    present.clear();
    present.add("gas");
    const count = sim.gravity.count;
    let mass = 0;
    let motion = 0;
    for (let k = 0; k < start.particles!.length; k += PARTICLE_FLOATS) {
      const p = start.particles!;
      mass += p[k + 4];
      motion += p[k + 4] * (p[k + 2] ** 2 + p[k + 3] ** 2);
      present.add(start.particles![k + 5] === 1 ? "dark matter" : "stars");
    }
    // A tenth of one typical particle per grid cell.
    faint = count ? (0.1 * mass * grid.cells ** 2) / count : 1;
    // Twice as fast as the particles start out, or as their own gravity can make them.
    fast = count ? 2 * Math.sqrt(motion / mass + (scene().gravity ?? 0) * mass) || 1 : 1;
    $("status-grid").textContent = `${grid.nx} × ${grid.ny}${count ? `  ${count} particles` : ""}`;
    moved = false;
    view = fit(canvas.clientWidth, canvas.clientHeight, box);
  }
  // Show all a scene has to offer when it has more than gas.
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
  showTime();
}

// Step to the next preset that shows something in this scene.
$("preset").onclick = () => {
  let next = presetIndex;
  do {
    next = (next + 1) % PRESETS.length;
  } while (!COMPONENTS.some((c) => PRESETS[next].show[c] && present.has(c)));
  applyPreset(next);
};

// On a phone the top bar's links sit behind the menu button.
$("menu").onclick = () => {
  const open = $("links").classList.toggle("open");
  $("menu").setAttribute("aria-expanded", String(open));
};
addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".topbar")) return;
  $("links").classList.remove("open");
  $("menu").setAttribute("aria-expanded", "false");
});

$("toggle-layers").onclick = () => {
  showLayers = !showLayers;
  showLayerState();
};

$("toggle-colourbar").onclick = () => {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  showLayerState();
};

// Clicking a colourbar's map name steps that layer to the next colour map.
$("colourbar").onclick = (e) => {
  const component = (e.target as HTMLElement).dataset.component as Component | undefined;
  if (!component) return;
  const layer = layers[component];
  layer.map = MAP_NAMES[(MAP_NAMES.indexOf(layer.map) + 1) % MAP_NAMES.length];
  showLayerState();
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

showLayerState();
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

  renderer = new FieldRenderer(gpu);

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

    renderer!.draw(layers, scene().gamma, faint, view, box, canvas.width, canvas.height, canvas.width / canvas.clientWidth);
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
