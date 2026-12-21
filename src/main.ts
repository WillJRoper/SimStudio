import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import icons from "../design/icons.json";
import logoSvg from "../design/logo.svg?raw";
import { cssGradient, MAP_NAMES, type MapName } from "./colourmaps";
import { initGpu, type Gpu } from "./gpu";
import { COMPONENTS, defaultRange, PRESETS, PROPERTIES, startingLayers, type Component } from "./layers";
import { FieldRenderer } from "./render";
import { runChecks } from "./sim/check";
import { GasSim, PLAIN, type Physics } from "./sim/gas";
import { MAX_PARTICLES, PARTICLE_FLOATS } from "./sim/gravity";
import { sample, SCENES } from "./sim/scenes";
import { fillGas, fillParticles, flood, MATERIALS, PARTICLE_MASS, scatter, stamp, STAMPS, type Material, type Stamp } from "./tools";
import { fit, gridFor, pan, screenToWorld, zoomAt, type Box, type View } from "./view";

/** Phone-sized windows get the phone layout (see style.css) and a lighter simulation. */
const PHONE = Math.min(innerWidth, innerHeight) <= 640;

// Most particles painting may reach before asking whether to go further.
// Measured on an Apple laptop GPU at 512 cells: 120 fps to 100,000, about 100
// at 250,000, 86 at 500,000, and 17 at a million once they clump.
let particleLimit = PHONE ? 65536 : 262144;
/** Set once the user has said no to more particles, so they are not asked on every stroke. */
let limitKept = false;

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

/** Tools that work so far; the rest arrive with the editing stage. */
const WORKING = ["Pencil", "Spray", "Bucket", "Eraser", "Eyedropper", "Stamp"];
let activeTool = icons.findIndex((icon) => icon.name === "Spray");
const tool = () => icons[activeTool].name;
const toolGrid = $("tool-grid");

icons.forEach((icon, i) => {
  const button = document.createElement("button");
  button.className = "tool";
  button.setAttribute("role", "radio");
  button.disabled = !WORKING.includes(icon.name);
  button.title = `${icon.name}: ${icon.does}${button.disabled ? " (not built yet)" : ""}`;
  button.setAttribute("aria-label", button.title);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon.path}"/></svg>`;
  button.onclick = () => {
    activeTool = i;
    showPainting();
  };
  toolGrid.append(button);
});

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
  showPainting();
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
    physics = { ...PLAIN, starMass: PARTICLE_MASS, gamma: scene().gamma, gravity: !!scene().gravity, strength: scene().gravity ?? 1, ...scene().physics };
    sim.setPhysics(physics);

    present.clear();
    present.add("gas");
    const count = sim.gravity.count;
    let mass = 0;
    let motion = 0;
    for (let k = 0; k < start.particles!.length; k += PARTICLE_FLOATS) {
      const p = start.particles!;
      mass += p[k + 4];
      motion += p[k + 4] * (p[k + 2] ** 2 + p[k + 3] ** 2);
      present.add(p[k + 5] === 1 ? "dark matter" : "stars");
    }
    // A tenth of one typical particle per grid cell.
    faint = 0.1 * (count ? mass / count : PARTICLE_MASS) * grid.cells ** 2;
    // Twice as fast as the particles start out, or as their own gravity can make them.
    fast = count ? 2 * Math.sqrt(motion / mass + (scene().gravity ?? 0) * mass) || 2 : 2;
    showCount();
    sim.limit = particleLimit;
    limitKept = false;
    moved = false;
    stroke = null;
    view = fit(canvas.clientWidth, canvas.clientHeight, box);
  }
  // Show all a scene has to offer when it has more than gas.
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
  showPhysicsState();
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

// The layers and physics panels share a corner, so opening one closes the other.
$("toggle-layers").onclick = () => {
  showLayers = !showLayers;
  showPhysics &&= !showLayers;
  showLayerState();
  showPhysicsState();
};

$("toggle-physics").onclick = () => {
  showPhysics = !showPhysics;
  showLayers &&= !showPhysics;
  showLayerState();
  showPhysicsState();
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

// A clean sheet: the blank canvas, paused.
$("new").onclick = () => {
  sceneIndex = SCENES.findIndex((s) => s.name === "blank canvas");
  save("scene", scene().name);
  playing = false;
  applyPlayback();
  loadScene();
};

// --- Playback --------------------------------------------------------------

const SPEEDS = [1, 2, 4];
// Steps a second at x1, whatever the screen's refresh rate. The time step is
// the solver's own, so the clock slows when the physics gets hard: that is the
// computation showing.
const STEPS_PER_SECOND = 240;
const MOST_STEPS = 16;
// One solver step is too short to see, so the step button takes about a tenth of a second of play.
const STEPS_PER_PRESS = 24;
let playing = false;
let speed = 1;

function applyPlayback() {
  $("play").textContent = playing ? "pause" : "play";
  $("speed").textContent = `x${speed}`;
}

function showTime() {
  // The time step is shown too: when it shrinks, the clock crawls, and this says why.
  $("status-time").textContent = `t = ${(sim?.time ?? 0).toFixed(3)}`;
  $("status-step").textContent = sim?.dt ? `Δt = ${sim.dt.toExponential(1)}` : "";
}

$("play").onclick = () => {
  playing = !playing;
  applyPlayback();
};

$("step").onclick = () => {
  playing = false;
  applyPlayback();
  if (!busy) sim?.step(STEPS_PER_PRESS * speed);
  sim?.readClock().then(showTime);
};

$("speed").onclick = () => {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  applyPlayback();
};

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
  // One finger, or the main button, paints. A second finger turns the stroke into a pan.
  hover = local(e);
  if (e.pointerType === "touch" ? pointers.size === 1 : e.button === 0 && !spaceHeld) beginStroke(hover);
  else stroke = null;
});

canvas.addEventListener("pointermove", (e) => {
  const now = local(e);
  const [wx, wy] = screenToWorld(view, now[0], now[1], canvas.clientWidth, canvas.clientHeight, box);
  $("status-xy").textContent = `x ${wx.toFixed(3)}  y ${wy.toFixed(3)}`;

  hover = now;
  if (stroke) stroke.at = now;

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
  if (stroke) endStroke();
  if (e.pointerType !== "mouse") hover = null;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener("pointerleave", () => (hover = null));

// --- Painting --------------------------------------------------------------

type Point = [number, number];

/** A black hole is one heavy sink, placed with a click rather than painted. */
const SWATCHES = [...MATERIALS, "black hole"] as const;
let material: (typeof SWATCHES)[number] = "gas";
// The starting temperature is cool enough that painted gas neither bursts apart nor drops straight in.
const options = { size: 8, density: 3, temperature: 0.05, mass: 0.02, stamp: "disc galaxy" as Stamp };
// Gas and particles are worth painting at very different densities, so each
// material remembers its own and `options.density` follows the one in hand.
const densities: Record<Material, number> = { gas: 3, stars: 100, "dark matter": 100 };
const STAMP_MATERIAL: Record<Stamp, Material> = { "gas cloud": "gas", "star cluster": "stars", "disc galaxy": "stars", "dark halo": "dark matter" };
const painted = (): Material => (tool() === "Stamp" ? STAMP_MATERIAL[options.stamp] : material === "black hole" ? "stars" : material);
const placingHole = () => material === "black hole" && ["Pencil", "Spray", "Bucket"].includes(tool());

/** A press on the canvas in progress, for the tools that work by dragging. */
let stroke: { from: Point; at: Point; down: Point; origin: Point; placed: Point | null } | null = null;
/** Where the pointer is over the canvas, in CSS pixels. */
let hover: Point | null = null;
/** Set while the simulation is being read back, when nothing may step or paint it. */
let busy = false;

const world = (p: Point) => screenToWorld(view, p[0], p[1], canvas.clientWidth, canvas.clientHeight, box);
const cell = () => 1 / sim!.cellsPerUnit;
const gasPainted = () => painted() === "gas";

// Sliders run on a log scale between their ends.
const SLIDERS = [
  { key: "size", label: "size", min: 1, max: 64, tools: ["Spray", "Eraser"] },
  { key: "density", label: "density", min: 0.01, max: 300, tools: ["Pencil", "Spray", "Bucket", "Stamp"] },
  { key: "temperature", label: "temperature", min: 0.01, max: 10, tools: ["Pencil", "Spray", "Bucket", "Stamp"] },
  { key: "mass", label: "mass", min: 0.001, max: 1, tools: ["Pencil", "Spray", "Bucket"] },
] as const;

/** A labelled slider on a log scale between its ends: its row, and a function that brings it up to date. */
function logSlider(label: string, min: number, max: number, get: () => number, set: (value: number) => void) {
  const row = document.createElement("div");
  row.className = "option";
  const head = document.createElement("label");
  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "1";
  input.step = "0.005";
  input.setAttribute("aria-label", label);
  const span = Math.log(max / min);
  input.oninput = () => set(min * Math.exp(Number(input.value) * span));
  // The same value as a number, for typing an exact one.
  const typed = document.createElement("input");
  typed.type = "number";
  typed.min = String(min);
  typed.max = String(max);
  typed.step = "any";
  typed.onchange = () => {
    const value = Number(typed.value);
    if (value > 0) set(Math.min(max, Math.max(min, value)));
    show();
  };
  head.append(label, typed);
  row.append(head, input);
  const show = () => {
    if (document.activeElement !== typed) typed.value = short(get());
    input.value = String(Math.log(get() / min) / span);
  };
  return { row, show };
}
const short = (value: number) => (value < 10 ? String(Number(value.toPrecision(2))) : String(Math.round(value)));
const optionRows: { show(): void }[] = [];
{
  const swatches = $("materials");
  for (const name of SWATCHES) {
    const swatch = document.createElement("button");
    swatch.className = name === "black hole" ? "swatch hole" : "swatch";
    swatch.setAttribute("role", "radio");
    swatch.title = name;
    swatch.setAttribute("aria-label", name);
    swatch.onclick = () => {
      material = name;
      showPainting();
    };
    swatches.append(swatch);
  }
  const caption = document.createElement("span");
  caption.className = "caption";
  swatches.append(caption);

  const panel = $("options");
  const stampRow = document.createElement("label");
  stampRow.className = "option";
  stampRow.innerHTML = "<span>stamp</span>";
  const stampSelect = document.createElement("select");
  for (const name of STAMPS) stampSelect.add(new Option(name));
  stampSelect.onchange = () => {
    options.stamp = stampSelect.value as Stamp;
    showPainting();
  };
  stampRow.append(stampSelect);
  panel.append(stampRow);
  optionRows.push({
    show() {
      stampRow.hidden = tool() !== "Stamp";
      stampSelect.value = options.stamp;
    },
  });

  for (const slider of SLIDERS) {
    const { row, show } = logSlider(
      slider.label,
      slider.min,
      slider.max,
      () => options[slider.key],
      (value) => {
        options[slider.key] = value;
        if (slider.key === "density") densities[painted()] = value;
        showPainting();
      },
    );
    panel.append(row);
    optionRows.push({
      show() {
        let shown = (slider.tools as readonly string[]).includes(tool());
        // A black hole has a mass and nothing else. Other particles have a fixed
        // mass and no temperature, so those settings are only for gas.
        if (slider.key === "mass") shown &&= placingHole();
        else if (placingHole()) shown = false;
        else if (slider.key === "temperature" || (slider.key === "density" && tool() === "Pencil")) shown &&= gasPainted();
        row.hidden = !shown;
        show();
      },
    });
  }
}

/** Bring the tool column in step with the tool, material and options. */
function showPainting() {
  options.density = densities[painted()];
  [...toolGrid.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === activeTool)));
  const usesMaterial = ["Pencil", "Spray", "Bucket"].includes(tool());
  const swatches = $("materials");
  swatches.classList.toggle("off", !usesMaterial);
  [...swatches.querySelectorAll<HTMLElement>(".swatch")].forEach((swatch, i) => {
    swatch.setAttribute("aria-checked", String(SWATCHES[i] === material));
    // A material's swatch is the colour map it is drawn with.
    if (MATERIALS[i]) swatch.style.background = cssGradient(layers[MATERIALS[i]].map);
  });
  swatches.querySelector(".caption")!.textContent = usesMaterial ? material : "";
  optionRows.forEach((row) => row.show());
  canvas.classList.toggle("paint", WORKING.includes(tool()));
}

let noteTimer = 0;
/** A passing remark in the status bar. */
function note(text: string) {
  $("status-note").textContent = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => ($("status-note").textContent = ""), 4000);
}

function showCount() {
  const count = sim!.particleCount;
  $("status-grid").textContent = `${sim!.nx} × ${sim!.ny}${count ? `  ${count} particles` : ""}`;
}

/** Put a yes-or-no question to the user in a dialog over the canvas. */
function ask(text: string, yes: string, no: string): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("ask");
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  dialog.returnValue = "no";
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true }));
}

/** Make sure a component that has just been painted can be seen. */
function reveal(component: Component) {
  present.add(component);
  if (layers[component].visible) return;
  layers[component].visible = true;
  resetRange(component);
  presetIndex = -1;
  showLayerState();
}

/** Add painted particles, given as scene rows, to the simulation. */
async function put(rows: number[][]) {
  // In a periodic box a stroke over the edge comes back round; in an open one it is lost.
  const placed = box.open
    ? rows.filter(([x, y]) => x >= 0 && y >= 0 && x < box.lx && y < box.ly)
    : rows.map(([x, y, ...rest]) => [((x % box.lx) + box.lx) % box.lx, ((y % box.ly) + box.ly) % box.ly, ...rest]);
  if (placed.length === 0) return;
  if (placed.length > sim!.room) {
    // Erased and escaped particles still hold their places: close the gaps first.
    const wasBusy = busy;
    busy = true;
    await sim!.compact();
    // Still full: going further is the user's call, since more particles run slower.
    if (placed.length > sim!.room && particleLimit < MAX_PARTICLES && !limitKept) {
      stroke = null;
      const more = Math.min(MAX_PARTICLES, 2 * particleLimit);
      const raise = await ask(
        `The limit of ${particleLimit.toLocaleString()} particles has been reached.\n\nRaise it to ${more.toLocaleString()}? More particles make the simulation run slower.`,
        "raise limit",
        "keep limit",
      );
      if (raise) sim!.limit = particleLimit = more;
      else limitKept = true;
    }
    busy = wasBusy;
    if (placed.length > sim!.room) note("no room for more particles");
  }
  const data = new Float32Array(placed.length * PARTICLE_FLOATS);
  placed.forEach((row, i) => data.set(row, i * PARTICLE_FLOATS));
  sim!.addParticles(data);
  showCount();
  if (placed.some((row) => row[5] !== 1)) reveal("stars");
  if (placed.some((row) => row[5] === 1)) reveal("dark matter");
}

/** Index of the grid cell at a point, or -1 outside an open box. */
function cellAt([x, y]: Point): number {
  let [i, j] = [Math.floor(x / cell()), Math.floor(y / cell())];
  if (!box.open) [i, j] = [(i + sim!.nx) % sim!.nx, (j + sim!.ny) % sim!.ny];
  return i < 0 || j < 0 || i >= sim!.nx || j >= sim!.ny ? -1 : j * sim!.nx + i;
}

/** Bucket: fill the region around a point with the material. */
async function fill(at: Point) {
  busy = true;
  try {
    const state = await sim!.readState();
    if (cellAt(at) < 0) return;
    const cells = flood(state, sim!.nx, sim!.ny, cellAt(at), !box.open);
    if (material === "gas") {
      fillGas(state, cells, options.density, options.temperature, physics.gamma);
      sim!.writeState(state);
      reveal("gas");
    } else {
      await put(fillParticles(cells, sim!.nx, sim!.cellsPerUnit, options.density, painted()));
    }
  } finally {
    busy = false;
  }
}

/** Eyedropper: take the gas density and temperature at a point as the paint. */
async function pick(at: Point) {
  busy = true;
  try {
    const state = await sim!.readState();
    const k = cellAt(at) * 4;
    if (k < 0) return;
    const [rho, mx, my, energy] = state.subarray(k, k + 4);
    const clamp = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, value));
    densities.gas = clamp(rho, SLIDERS[1]);
    options.temperature = clamp(((scene().gamma - 1) * (energy - (0.5 * (mx * mx + my * my)) / rho)) / rho, SLIDERS[2]);
    material = "gas";
    // Like Paint, go straight back to painting with what was picked up.
    activeTool = icons.findIndex((icon) => icon.name === "Spray");
    showPainting();
    note(`picked density ${short(densities.gas)}, temperature ${short(options.temperature)}`);
  } finally {
    busy = false;
  }
}

function beginStroke(at: Point) {
  if (!sim || busy || !WORKING.includes(tool())) return;
  const point = world(at);
  if (placingHole()) void put([[...point, 0, 0, options.mass, 2]]);
  else if (tool() === "Bucket") void fill(point);
  else if (tool() === "Eyedropper") void pick(point);
  else stroke = { from: point, at, down: at, origin: point, placed: null };
}

/** Stamps are sized by the drag from where they were pressed; a tap gives a standard size. */
const stampRadius = () => {
  const dragged = stroke ? Math.hypot(stroke.at[0] - stroke.down[0], stroke.at[1] - stroke.down[1]) : 0;
  return dragged > 4 ? dragged * view.scale : 4 * options.size * cell();
};

function endStroke() {
  if (tool() === "Stamp" && sim && !busy) {
    const { origin } = stroke!;
    const radius = stampRadius();
    if (options.stamp === "gas cloud") {
      sim.paint({ a: origin, b: origin, radius, mode: "cloud", density: options.density, temperature: options.temperature });
      reveal("gas");
    } else {
      void put(stamp(options.stamp, origin, radius, options.density, scene().gravity ?? 0));
    }
  }
  if (tool() === "Eraser" && sim && !busy && sim.particleCount > 0) {
    // Close the gaps the eraser left, so the count is true and the room is free again.
    busy = true;
    void sim
      .compact()
      .then(showCount)
      .finally(() => (busy = false));
  }
  stroke = null;
}

/** How many times a second the spray lays down its chosen density. */
const SPRAY_RATE = 4;

/** Lay down what the held tool paints over the last `seconds`. */
function paintStroke(seconds: number) {
  if (tool() === "Stamp") return;
  const from = stroke!.from;
  const to = world(stroke!.at);
  stroke!.from = to;
  const radius = options.size * cell();
  const brush = { a: from, b: to, radius, density: options.density, temperature: options.temperature };

  if (tool() === "Eraser") {
    sim!.paint({ ...brush, mode: "erase" }, { particles: true });
  } else if (material === "gas") {
    // The spray builds gas up, reaching the chosen density after a quarter of a second in one place.
    // The pencil draws a thin line at that density.
    if (tool() === "Spray") sim!.paint({ ...brush, mode: "add", density: options.density * seconds * SPRAY_RATE });
    else sim!.paint({ ...brush, mode: "set", radius: 1.5 * cell() });
    reveal("gas");
  } else if (tool() === "Spray") {
    void put(scatter(from, to, radius, options.density * Math.PI * radius ** 2 * seconds * SPRAY_RATE, painted()));
  } else {
    // The pencil places single particles, a cell and a half apart along the stroke.
    const gap = 1.5 * cell();
    const dots: Point[] = stroke!.placed ? [] : [from];
    let last = stroke!.placed ?? from;
    for (let left = Math.hypot(to[0] - last[0], to[1] - last[1]); left >= gap; left -= gap) {
      last = [last[0] + ((to[0] - last[0]) * gap) / left, last[1] + ((to[1] - last[1]) * gap) / left];
      dots.push(last);
    }
    stroke!.placed = last;
    void put(dots.flatMap((dot) => scatter(dot, dot, 0, PARTICLE_MASS, painted())));
  }
}

/** The ring that shows where and how wide the tool will paint. */
function showRing() {
  const ring = $("brush");
  const sized = ["Spray", "Eraser", "Stamp"].includes(tool()) && !placingHole();
  const centre = stroke && tool() === "Stamp" ? stroke.down : hover;
  ring.hidden = !sized || !centre || !sim;
  if (ring.hidden) return;
  const radius = (tool() === "Stamp" ? stampRadius() : options.size * cell()) / view.scale;
  ring.style.left = `${centre![0] - radius}px`;
  ring.style.top = `${centre![1] - radius}px`;
  ring.style.width = ring.style.height = `${2 * radius}px`;
}

// --- Physics ---------------------------------------------------------------

let physics: Physics = PLAIN;
let showPhysics = false;
let physicsTab = 0;
const physicsShown: (() => void)[] = [];

/** Bring the physics panel in step with the settings. */
function showPhysicsState() {
  $("physics").hidden = !showPhysics;
  $("toggle-physics").textContent = `${showPhysics ? "[x]" : "[ ]"} physics`;
  physicsShown.forEach((show) => show());
}

{
  type Strength = { [K in keyof Physics]: Physics[K] extends number ? K : never }[keyof Physics];
  const change = (changed: Partial<Physics>) => {
    physics = { ...physics, ...changed };
    sim?.setPhysics(physics);
    showPhysicsState();
  };
  const tick = (on: boolean) => (on ? "[x]" : "[ ]");
  const next = <T>(all: readonly T[], now: T) => all[(all.indexOf(now) + 1) % all.length];

  // One tab per process: what it is, its switch if it has one, and its
  // strengths as [label, lowest, highest, setting].
  const TABS: { name: string; about: string; label?: () => string; press?: () => Partial<Physics>; on: () => boolean; sliders: [string, number, number, Strength][] }[] = [
    {
      name: "gravity",
      about: "Everything pulls on everything else: gas, stars, dark matter and black holes.",
      label: () => `${tick(physics.gravity)} gravity`,
      press: () => ({ gravity: !physics.gravity }),
      on: () => physics.gravity,
      sliders: [["strength", 0.1, 10, "strength"]],
    },
    {
      name: "fluid",
      about: "Gas flows, pushes back when squeezed and makes shocks. Switched off, it stays put and only its pull is felt. Stiffer gas heats up more when squeezed.",
      label: () => `${tick(physics.hydro)} gas moves`,
      press: () => ({ hydro: !physics.hydro }),
      on: () => physics.hydro,
      sliders: [["stiffness", 1.05, 2, "gamma"]],
    },
    {
      name: "cooling",
      about: "Gas glows its heat away, fastest where it is dense, until it reaches the coldest temperature allowed. Cold gas cannot hold itself up, so it collapses.",
      label: () => `${tick(physics.cooling)} cooling`,
      press: () => ({ cooling: !physics.cooling }),
      on: () => physics.cooling,
      sliders: [
        ["rate", 0.1, 1000, "rate"],
        ["coldest", 0.001, 1, "floor"],
      ],
    },
    {
      name: "stars",
      about: "Dense gas that is flowing together turns into stars, a share of it each time it could have fallen in on itself. Or it makes sinks: single objects that go on swallowing gas, as black holes do. Needs gravity.",
      label: () => `forming:${physics.forming}`,
      press: () => ({ forming: next(["nothing", "stars", "sinks"] as const, physics.forming) }),
      on: () => physics.forming !== "nothing",
      sliders: [
        ["above density", 0.1, 1000, "dense"],
        ["share", 0.01, 1, "efficiency"],
        ["star mass", 1e-5, 1e-3, "starMass"],
      ],
    },
    {
      name: "black holes",
      about: "Black holes and sinks swallow the gas within their reach, faster the heavier they are and the colder the gas. Paint one with the black hole swatch.",
      label: () => `${tick(physics.accretion)} swallow gas`,
      press: () => ({ accretion: !physics.accretion }),
      on: () => physics.accretion,
      sliders: [
        ["appetite", 0.1, 10, "appetite"],
        ["reach in cells", 1, 3, "reach"],
      ],
    },
    {
      name: "feedback",
      about: "New stars, and black holes as they feed, give energy back to the gas around them: as heat, or as a kick outwards. Enough of it blows a cloud apart.",
      label: () => `feedback:${physics.feedback}`,
      press: () => ({ feedback: next(["off", "heat", "kick"] as const, physics.feedback) }),
      on: () => physics.feedback !== "off",
      sliders: [
        ["from stars", 0.1, 100, "energy"],
        ["from black holes", 0.1, 100, "sinkEnergy"],
        ["given out over", 0.005, 0.5, "burn"],
      ],
    },
  ];

  const panel = $("physics");
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  tabs.setAttribute("role", "tablist");
  panel.append(tabs);
  TABS.forEach((tab, i) => {
    const pick = document.createElement("button");
    pick.className = "text-button";
    pick.setAttribute("role", "tab");
    pick.textContent = tab.name;
    pick.onclick = () => {
      physicsTab = i;
      showPhysicsState();
    };
    tabs.append(pick);

    const body = document.createElement("div");
    body.className = "tab-body";
    const about = document.createElement("p");
    about.textContent = tab.about;
    const press = document.createElement("button");
    press.className = "text-button";
    press.onclick = () => change(tab.press!());
    const sliders = tab.sliders.map(([name, min, max, key]) => logSlider(name, min, max, () => physics[key], (value) => change({ [key]: value })));
    body.append(about, press, ...sliders.map((slider) => slider.row));
    panel.append(body);

    physicsShown.push(() => {
      pick.setAttribute("aria-selected", String(i === physicsTab));
      // A dot marks the processes that are switched on.
      pick.textContent = `${tab.name}${tab.on() ? "•" : ""}`;
      body.hidden = i !== physicsTab;
      press.textContent = tab.label!();
      for (const slider of sliders) {
        slider.row.classList.toggle("off", !tab.on());
        slider.show();
      }
    });
  });
}

// Everything the panels draw from now exists.
showLayerState();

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
  let last = performance.now();
  /** Steps due but not yet taken; the fraction carries over to the next frame. */
  let owed = 0;
  const frame = (now: number) => {
    const elapsed = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (stroke && !busy) paintStroke(elapsed);
    showRing();
    owed = Math.min(MOST_STEPS, owed + STEPS_PER_SECOND * speed * elapsed);
    // A frame that ran long gets fewer steps, not more, so a heavy scene slows down rather than seizing up.
    const steps = Math.min(Math.floor(owed), elapsed > 0.025 ? 2 : MOST_STEPS);
    if (playing && !busy) sim!.step(steps);
    owed = Math.min(owed - steps, 1);
    if (count++ % 6 === 0) {
      void sim!.readClock().then(() => {
        showTime();
        showCount();
        // The first star the gas makes brings the stars layer up.
        if (sim!.gravity.born > 0 && !present.has("stars")) reveal("stars");
      });
    }

    renderer!.draw(layers, physics.gamma, faint, view, box, canvas.width, canvas.height, canvas.width / canvas.clientWidth);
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
