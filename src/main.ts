import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import icons from "../design/icons.json";
import logoSvg from "../design/logo.svg?raw";
import { cssGradient, MAP_NAMES, type MapName } from "./colourmaps";
import { initGpu, type Gpu } from "./gpu";
import { blankLayer, COMPONENTS, defaultRange, fitValues, PRESETS, startingLayers, type Component, type Layer, BRIGHTNESS_BAR, MOST_LAYERS } from "./layers";
import { FieldRenderer } from "./render";
import { runChecks } from "./sim/check";
import { GasSim, PLAIN, type Physics, type Start } from "./sim/gas";
import { read, refit, write, type Saved } from "./file";
import { MAX_PARTICLES, PARTICLE_FLOATS } from "./sim/gravity";
import { reseed, sample, SCENES } from "./sim/scenes";
import { area, balance, disc, kick, merge, middle, move } from "./edit";
import { spare, type Moment } from "./history";
import { LESSONS, reached, type Lesson } from "./lessons";
import { extremes, held, phase, sums } from "./readouts";
import { fillGas, fillParticles, flood, MATERIALS, PARTICLE_MASS, scatter, stamp, STAMPS, type Material, type Stamp } from "./tools";
import { $, keyed, save, saved } from "./ui/dom";
import { tooltips, tour, type Stop } from "./ui/guide";
import { glyph } from "./ui/glyphs";
import { menu, menuOpen } from "./ui/menu";
import { layersPanel } from "./ui/layers";
import { BINS, readoutsPanel } from "./ui/readouts";
import { physicsPanel } from "./ui/physics";
import { scalePanel } from "./ui/scale";
import { edgesPanel } from "./ui/edges";
import { edgeCode, edgesOf, soundEdges, withEdge, wraps, type Edge, type Edges, type Side, WIND_ENDS, windLimits } from "./edges";
import { logSlider, sliderHeld } from "./ui/slider";
import { compact, SCALES, Units, type Kind, type Scale } from "./units";
import { fit, gridFor, pan, screenToWorld, zoomAt, type Box, type View } from "./view";

/** Phone-sized windows get the phone layout (see style.css) and a lighter simulation. */
// A small desktop window is not a phone: it has the power for the full grid.
const PHONE = Math.min(innerWidth, innerHeight) <= 640 && matchMedia("(pointer: coarse)").matches;

// Most particles painting may reach before asking whether to go further.
// Measured on an Apple laptop GPU at 512 cells: 120 fps to 100,000, about 100
// at 250,000, 86 at 500,000, and 17 at a million once they clump.
let particleLimit = PHONE ? 65536 : 262144;
/** Set once the user has said no to more particles, so they are not asked on every stroke. */
let limitKept = false;

/** Grid cells along the longer side of the box. */
const CELLS = PHONE ? 256 : 512;

// --- Theme -----------------------------------------------------------------

type Theme = "dark" | "light";
let theme = (saved("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")) as Theme;

function applyTheme() {
  document.documentElement.dataset.theme = theme;
}

function toggleTheme() {
  theme = theme === "dark" ? "light" : "dark";
  save("theme", theme);
  applyTheme();
}
applyTheme();

// --- Logo ------------------------------------------------------------------

// The file carries fixed colours so it works on its own; here it follows the theme.
$("logo").innerHTML = logoSvg
  .replace(/<rect[^>]*\/>/, "")
  .replace(' color="#F6F0E4"', "")
  .replaceAll("#131C22", "var(--panel)");

// --- Tools -----------------------------------------------------------------

/** The key that picks each tool. */
const KEYS: Record<string, string> = {
  Pencil: "p", Spray: "s", Bucket: "b", Eraser: "e", Eyedropper: "i", Stamp: "t", Lasso: "l", "Box select": "x",
  Move: "m", Velocity: "v", Spin: "r", Temperature: "h", Stir: "w", Explode: "k",
};
let activeTool = icons.findIndex((icon) => icon.name === "Spray");
const tool = () => icons[activeTool].name;
const toolGrid = $("tool-grid");

icons.forEach((icon, i) => {
  const button = document.createElement("button");
  button.className = "tool";
  button.setAttribute("role", "radio");
  const key = KEYS[icon.name];
  button.title = `${icon.name}${key ? ` (${key})` : ""}: ${icon.does}`;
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
// A shared link names its scene after the #; otherwise it starts with an empty canvas.
const linked = new URLSearchParams(location.hash.slice(1));
// Scenes that have been renamed, so old links and saved files still find them.
const RENAMED: Record<string, string> = { "star collapse": "cold star cluster", "holmberg flyby": "galaxy flyby", "halo merger": "galaxy merger" };
const sceneNamed = (name: string | null) => SCENES.findIndex((s) => s.name === (RENAMED[name ?? ""] ?? name));
let sceneIndex = sceneNamed(linked.get("scene")) >= 0 ? sceneNamed(linked.get("scene")) : sceneNamed("blank canvas");
// A link pasted into this tab changes only what is after the #: load it as a fresh visit would.
addEventListener("hashchange", () => location.reload());
/** The three layers a scene starts with, in the colour maps last chosen for them. */
function freshLayers(): Layer[] {
  const fresh = startingLayers();
  for (const layer of fresh) {
    const map = saved(`map.${layer.component}`) as MapName;
    if (MAP_NAMES.includes(map)) layer.map = map;
  }
  return fresh;
}
const layers = freshLayers();
/** The first layer of a component, made if there is none. */
function layerOf(component: Component): Layer {
  let layer = layers.find((each) => each.component === component);
  if (layer) return layer;
  layer = blankLayer(component);
  // A full list makes room by giving up a layer that is switched off; with none to give, the new one goes unshown.
  const spare = layers.findIndex((each) => !each.visible);
  if (layers.length < MOST_LAYERS) layers.push(layer);
  else if (spare >= 0) layers[spare] = layer;
  return layer;
}
/** The gas layer the eye is on: the topmost one shown in colour. */
const gasInView = () => [...layers].reverse().find((each) => each.component === "gas" && each.visible && each.blend !== "brightness");
/** Components the current scene contains. */
const present = new Set<Component>(["gas"]);
/** Density of a thin scatter of the scene's particles: where their maps start to show. */
let faint = 1;
let fast = 1;
let gpu: Gpu | undefined;
let renderer: FieldRenderer | undefined;
let sim: GasSim | undefined;
let box: Box = { lx: 1, ly: 1 };
/** What the edges of the box do. A scene sets them; the edges panel changes them. */
let edges: Edges = edgesOf();
let showEdges = false;

const scene = () => SCENES[sceneIndex];

// What the box stands for: the scene's own scale, else the one the user last chose.
const scaleNamed = (name?: string) => SCALES.find((each) => each.name === name);
let ownScale: Scale = (() => {
  try {
    // A link's scale is for this visit; it does not replace the one kept from before.
    const kept = JSON.parse(linked.get("scale") ?? saved("scale") ?? "null");
    if (kept && Number.isFinite(kept.width) && Number.isFinite(kept.mass) && kept.width >= 0 && kept.mass >= 0) return { name: String(kept.name), width: kept.width, mass: kept.mass };
  } catch {
    // An unreadable preference is as good as none.
  }
  return scaleNamed("galaxy")!;
})();
let scale = ownScale;
let units = new Units(scale, 1);
let showScale = false;
/** A built-in scene comes with its scale; a blank canvas or an opened file leaves it to the user. */
const scaleLocked = () => !!scene().scale && !opened;
/** The unit a layer's range reads in. */
const layerUnit = (layer: Layer) => units.of((layer.property === "age" ? "time" : layer.property) as Kind, layer.range[1]);

/** Take up a scale, and bring everything that shows a quantity in step with it. */
function setScale(next: Scale) {
  scale = next;
  units = new Units(scale, box.lx);
  showLayerState();
  showPhysicsState();
  showScaleState();
  showEdgesState();
  showTime();
  showCount();
  showReadouts();
}
const format = (value: number) => (Math.abs(value) >= 10 ? value.toFixed(0) : String(Number(value.toPrecision(2))));

function resetRange(layer: Layer) {
  Object.assign(layer, defaultRange(scene(), layer.component, layer.property, faint, fast));
}

/** What a layer shows, cell by cell for gas and particle by particle otherwise, to fit its range to. */
async function valuesOf(layer: Layer): Promise<number[]> {
  const [state, particles] = await Promise.all([sim!.readState(), sim!.readParticles()]);
  const out: number[] = [];
  if (layer.component === "gas") {
    for (let k = 0; k < state.length; k += 4) {
      const [rho, mx, my, energy] = state.subarray(k, k + 4);
      const speed = Math.hypot(mx, my) / rho;
      out.push(layer.property === "density" ? rho : layer.property === "speed" ? speed : (physics.gamma - 1) * (energy / rho - 0.5 * speed * speed));
    }
    return out;
  }
  const kind = layer.component === "dark matter" ? 1 : 0;
  // Density is the mass in each cell that holds any; the canvas smooths it a little more than this.
  const cells = new Map<number, number>();
  for (let p = 0; p < particles.length; p += PARTICLE_FLOATS) {
    if (!(particles[p + 4] > 0) || particles[p + 5] !== kind) continue;
    if (layer.property === "speed") out.push(Math.hypot(particles[p + 2], particles[p + 3]));
    else if (layer.property === "age") out.push(sim!.time - particles[p + 7]);
    else {
      const cell = cellAt([particles[p], particles[p + 1]]);
      cells.set(cell, (cells.get(cell) ?? 0) + particles[p + 4] * sim!.cellsPerUnit ** 2);
    }
  }
  return layer.property === "density" ? [...cells.values()] : out;
}

/** Fit a layer's range to what is in the box now; with nothing there it is left alone. */
async function fitRange(layer: Layer) {
  if (!sim || busy) return;
  busy = true;
  try {
    const found = fitValues(await valuesOf(layer), layer.log);
    if (found) layer.range = found;
  } finally {
    busy = false;
  }
}

/** Switch to a one-click view. Components the scene lacks stay hidden. */
function applyPreset(index: number) {
  // A scene starts from the three plain layers, whatever was added to the last one.
  layers.splice(0, layers.length, ...freshLayers());
  for (const layer of layers) {
    const property = PRESETS[index].show[layer.component];
    layer.visible = property !== undefined && present.has(layer.component);
    if (property) layer.property = property;
    resetRange(layer);
  }
  showLayerState();
}

/** Put the layers back as a scene starts them: one each for what is in the box, in the house colour maps and ranges. */
function restoreLayers() {
  for (const component of COMPONENTS) save(`map.${component}`, blankLayer(component).map);
  gasBefore = null;
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
  // The temperature brush, if in hand, takes its view again.
  showPainting();
  showLayerState();
}

// Whether the colourbars show is set in the layers panel too, with the rest of what is drawn.
const barSwitch = document.createElement("button");
barSwitch.className = "switch";
barSwitch.setAttribute("role", "switch");
barSwitch.setAttribute("aria-label", "colourbars");
barSwitch.onclick = () => toggleColourbar();
const barRow = document.createElement("div");
barRow.className = "part bar-switch";
barRow.append(Object.assign(document.createElement("span"), { textContent: "colourbars" }), barSwitch);
const showLayerRows = layersPanel($("layers"), layers, { resetRange, fit: fitRange, changed: () => showLayerState(), unit: layerUnit, restore: restoreLayers, refused: (why) => notice("held", why), full: () => notice("layers", "six layers is the most: remove one to add another") }, barRow);

/** Bring every control and the colourbars in step with `layers`. */
function showLayerState() {
  for (const component of COMPONENTS) {
    const first = layers.find((layer) => layer.component === component);
    if (first) save(`map.${component}`, first.map);
  }
  showLayerRows();

  // One colourbar per visible layer.
  // Top layer first, as the panel lists them.
  const bars = layers.filter((layer) => layer.visible).slice(0, MOST_LAYERS).reverse().map((layer) => {
    const { component, property, map, log, range, blend } = layer;
    const [lo, hi] = range;
    const { label, per } = layerUnit(layer);
    const tick = (value: number) => (label ? compact(value * per) : format(value));
    const ticks = [0, 1, 2].map((k) => `<span>${tick(log ? lo * (hi / lo) ** (k / 2) : lo + ((hi - lo) * k) / 2)}</span>`);
    return `<div class="colourbar-item">
      <div class="colourbar-name">${glyph(component)}<span>${blend === "brightness" ? "brightness: " : ""}${component} ${property}${label ? ` (${label})` : ""}</span></div>
      <div class="colourbar-bar" style="background:${blend === "brightness" ? BRIGHTNESS_BAR : cssGradient(map)}"></div>
      <div class="colourbar-ticks">${ticks.join("")}</div>
    </div>`;
  });
  $("colourbar").innerHTML = bars.join("");
  $("colourbar").hidden = !showColourbar || bars.length === 0;
  barSwitch.textContent = showColourbar ? "on" : "off";
  barSwitch.setAttribute("aria-checked", String(showColourbar));
  showPainting();
  $("layers").hidden = !showLayers;
  $("toggle-layers").setAttribute("aria-pressed", String(showLayers));
}

/** The physics a scene starts with. */
const sceneSettings = (): Physics => ({
  ...PLAIN,
  starMass: PARTICLE_MASS,
  gamma: scene().gamma,
  gravity: !!scene().gravity,
  strength: scene().gravity ?? 1,
  ...scene().physics,
});

/** Physics settings carried in by a shared link, used once for the first scene loaded. */
let shared: Partial<Physics> = {};
/** Edges carried in by a shared link, used once likewise. */
let sharedEdges: Edges | null = null;
try {
  shared = sound(JSON.parse(linked.get("physics") ?? "{}"));
  sharedEdges = soundEdges(JSON.parse(linked.get("edges") ?? "null"));
} catch {
  // A mangled link just opens the scene as it comes.
}

/** The settings from a link that can be trusted: known ones, of the right kind, within what the solver can take. */
function sound(given: Record<string, unknown>): Partial<Physics> {
  const most: Record<string, [number, number]> = { gamma: [1.01, 3], strength: [0.01, 100], efficiency: [0.001, 1], reach: [1, 3] };
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    const usual = PLAIN[key as keyof Physics];
    if (typeof value !== typeof usual || usual === undefined) continue;
    if (typeof value === "number") {
      if (!(value > 0) || !Number.isFinite(value)) continue;
      const [low, high] = most[key] ?? [0, Infinity];
      kept[key] = Math.min(high, Math.max(low, value));
    } else kept[key] = value;
  }
  return kept;
}

/** Start the simulation from a gas state and particles, with these physics settings. */
function begin(start: Start, settings: Physics) {
  const wide = sim!.bodySize > 1.5;
  sim!.bodySize = scene().bodies ?? 0;
  sim!.setState(start);
  [lowFor, backFor, crawling] = [0, 0, false];
  physics = settings;
  sim!.setPhysics(physics);

  present.clear();
  present.add("gas");
  const count = sim!.gravity.count;
  let mass = 0;
  let motion = 0;
  // Stars alone set how bright a particle is drawn, where there are any: one heavy body of another kind would dim them all.
  let stars = 0;
  let starMass = 0;
  for (let k = 0; k < start.particles!.length; k += PARTICLE_FLOATS) {
    const p = start.particles!;
    mass += p[k + 4];
    if (p[k + 5] === 0) [stars, starMass] = [stars + 1, starMass + p[k + 4]];
    motion += p[k + 4] * (p[k + 2] ** 2 + p[k + 3] ** 2);
    present.add(p[k + 5] === 1 ? "dark matter" : "stars");
  }
  // A tenth of one typical particle per grid cell.
  faint = 0.1 * (stars ? starMass / stars : count ? mass / count : PARTICLE_MASS) * sim!.cellsPerUnit ** 2;
  // Spread over a wide mark, a body is that much fainter at its middle.
  if (sim!.bodySize > 1.5) faint *= 0.4 / sim!.bodySize ** 2;
  // In a scene of few bodies a painted star weighs as much as one of them, or it would be too faint to see.
  if (sim!.bodySize > 1.5 && stars) options.grain = starMass / stars;
  else if (wide) options.grain = PARTICLE_MASS;
  // Twice as fast as the particles start out, or as their own gravity can make them.
  fast = count ? 2 * Math.sqrt(motion / mass + (settings.gravity ? settings.strength : 0) * mass) || 2 : 2;
  showCount();
  sim!.limit = particleLimit;
  limitKept = false;
  moved = false;
  stroke = null;
  view = fit(canvas.clientWidth, canvas.clientHeight, box);
}

function loadScene() {
  era++;
  reseed();
  living = null;
  holes = 0;
  // A scene that is over in a moment starts slowed down.
  speed = scene().speed ?? 1;
  applyPlayback();
  // The scene sets its own layers; the temperature brush, if in hand, takes its view again from those.
  gasBefore = null;
  // The first frame played keeps the start on the tape.
  lastKept = 0;
  selection = null;
  moments = [];
  undone = [];
  opened = false;
  $("scene").textContent = `scene:${scene().name}`;
  if (gpu) {
    // A scene is built for the canvas as it is now: the box takes its shape.
    const grid = gridFor(canvas.clientWidth, canvas.clientHeight, CELLS);
    if (sim?.nx !== grid.nx || sim?.ny !== grid.ny) {
      sim?.destroy();
      sim = new GasSim(gpu, grid.nx, grid.ny, grid.cells);
      renderer!.setSim(sim);
    }
    edges = sharedEdges ?? edgesOf(scene().open);
    sharedEdges = null;
    box = { ...grid.box, wrap: wraps(edges) };
    scale = scaleNamed(scene().scale) ?? ownScale;
    units = new Units(scale, box.lx);
    begin({ ...sample(scene(), grid.nx, grid.ny, grid.cells), edges }, { ...sceneSettings(), ...shared });
    shared = {};
  }
  // Show all a scene has to offer when it has more than gas.
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
  showPhysicsState();
  showScaleState();
  showEdgesState();
  showReadouts();
  showTime();
  // The readouts are drawn from the tape, and a new scene's is empty.
  if (readoutsOpen) void remember();
}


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
/** Open one of the panels over the canvas, or close it if it is open. Only one shows at a time. */
function togglePanel(which: "layers" | "physics" | "readouts" | "scale" | "edges") {
  const was = { layers: showLayers, physics: showPhysics, readouts: readoutsOpen, scale: showScale, edges: showEdges }[which];
  showLayers = showPhysics = readoutsOpen = showScale = showEdges = false;
  if (which === "layers") showLayers = !was;
  else if (which === "physics") showPhysics = !was;
  else if (which === "readouts") readoutsOpen = !was;
  else if (which === "scale") showScale = !was;
  else showEdges = !was;
  // On a phone the menu the panel was picked from would lie over it.
  $("links").classList.remove("open");
  $("menu").setAttribute("aria-expanded", "false");
  showReadouts();
  showLayerState();
  showPhysicsState();
  showScaleState();
  showEdgesState();
}
/** A cross for a panel's corner that puts the panel away. */
function closer(close: () => void) {
  const cross = document.createElement("button");
  cross.className = "panel-close";
  cross.textContent = "×";
  cross.title = "Close";
  cross.setAttribute("aria-label", "close");
  cross.onclick = close;
  return cross;
}
/** The panels over the canvas, and the top bar buttons that open them. */
const PANELS = ["layers", "physics", "readouts", "scale", "edges"] as const;
/** Close whichever panel is open, handing the keyboard back to its button. Says whether one was. */
function closePanel() {
  const open = PANELS.find((which) => !$(which).hidden);
  if (!open) return false;
  togglePanel(open);
  $(`toggle-${open}`).focus();
  return true;
}
for (const which of PANELS) $(which).prepend(closer(closePanel));
$("toggle-layers").onclick = () => togglePanel("layers");
$("toggle-scale").onclick = () => togglePanel("scale");
$("toggle-edges").onclick = () => togglePanel("edges");

$("toggle-physics").onclick = () => togglePanel("physics");

function toggleColourbar() {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  showLayerState();
}

// A colourbar opens the layers panel, where its map and range are set.
$("colourbar").onclick = () => void (showLayers || togglePanel("layers"));

// ponytail: cycling through scenes stands in for the preset gallery.
function pickScene(index: number) {
  sceneIndex = index;
  loadScene();
}
menu($("scene"), () => SCENES.map((each, i) => ({ label: each.name, checked: i === sceneIndex && !opened, run: () => (startLesson(null), pickScene(i)) })));

// A clean sheet: the blank canvas, paused.
function newCanvas() {
  startLesson(null);
  playing = false;
  applyPlayback();
  pickScene(SCENES.findIndex((s) => s.name === "blank canvas"));
}

// --- File --------------------------------------------------------------------

/** Set while a simulation opened from a file is on the canvas, in place of a scene. */
let opened = false;

/** Hand the user a file to keep. */
/** The picture on the canvas with the colourbars drawn onto it as the page shows them, so it can be read on its own. */
function withBars() {
  const strip = $("colourbar");
  if (strip.hidden) return canvas;
  const out = document.createElement("canvas");
  [out.width, out.height] = [canvas.width, canvas.height];
  const ctx = out.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  const frame = canvas.getBoundingClientRect();
  ctx.scale(canvas.width / frame.width, canvas.height / frame.height);
  ctx.translate(-frame.left, -frame.top);
  const box = (el: Element) => el.getBoundingClientRect();
  const fill = (el: Element, style: string | CanvasGradient) => {
    const { left, top, width, height } = box(el);
    ctx.fillStyle = style;
    ctx.fillRect(left, top, width, height);
  };
  fill(strip, getComputedStyle(strip).backgroundColor);
  ctx.textBaseline = "middle";
  for (const bar of strip.querySelectorAll(".colourbar-bar")) {
    // The bar's colours are read back from its own gradient, evenly spaced as the browser draws them.
    const colours = getComputedStyle(bar).backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
    const { left, right } = box(bar);
    const blend = ctx.createLinearGradient(left, 0, right, 0);
    colours.forEach((colour, i) => blend.addColorStop(colours.length > 1 ? i / (colours.length - 1) : 0, colour));
    fill(bar, blend);
  }
  for (const words of strip.querySelectorAll(".colourbar-name > span, .colourbar-ticks span")) {
    const style = getComputedStyle(words);
    const { top, height } = box(words);
    // A name starts where its symbol would have stood: the symbol is not drawn.
    const { left } = box(words.closest(".colourbar-name") ?? words);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.fillText(words.textContent ?? "", left, top + height / 2);
  }
  return out;
}

function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function saveFile() {
  if (!sim || busy) return;
  busy = true;
  try {
    const [state, particles] = [await sim.readState(), (await sim.readParticles()).slice()];
    const saved: Saved = { simstudio: 1, nx: sim.nx, ny: sim.ny, cellsPerUnit: sim.cellsPerUnit, open: edges.left !== "wrap", edges, time: sim.time, physics, scale, scene: scene().name, state, particles };
    download(new Blob([write(saved)], { type: "application/json" }), "simulation.simstudio");
    note("saved");
  } finally {
    busy = false;
  }
}

function openFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".simstudio,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file || !sim) return;
    try {
      const saved = refit(read(await file.text()), sim.nx, sim.ny, sim.cellsPerUnit);
      playing = false;
      applyPlayback();
      era++;
      selection = null;
      moments = [];
      undone = [];
      opened = true;
      // Shown with the colour ranges of the scene it began as; a file that does not say began as a blank canvas.
      sceneIndex = sceneNamed(saved.scene ?? null) >= 0 ? sceneNamed(saved.scene ?? null) : sceneNamed("blank canvas");
      $("scene").textContent = `scene:${file.name.replace(/\.simstudio$/, "")}`;
      edges = soundEdges(saved.edges) ?? edgesOf(saved.open);
      box = { ...box, wrap: wraps(edges) };
      // Files from before feedback had four switches name one way for both sources, and say what gas turns into.
      const old = saved.physics as unknown as Record<string, unknown>;
      const [heat, kick] = [old.feedback === "heat", old.feedback === "kick"];
      const settings: Physics = { ...PLAIN, ...sound(old), ...(heat || kick ? { starHeat: heat, holeHeat: heat, starKick: kick, holeKick: kick } : {}), forming: old.forming === true || old.forming === "stars" };
      begin({ state: saved.state, particles: saved.particles, gamma: settings.gamma, gravity: settings.strength, edges }, settings);
      sim.restore(saved.state, saved.particles, saved.time);
      applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
      setScale(saved.scale ?? ownScale);
    } catch (error) {
      note(`could not open: ${(error as Error).message}`);
    }
  };
  input.click();
}

/** Set by the file menu; the frame loop saves the picture straight after drawing, while the canvas still holds it. */
let wantPicture = false;
let recorder: MediaRecorder | null = null;

function toggleVideo() {
  if (recorder) return recorder.stop();
  const pieces: Blob[] = [];
  recorder = new MediaRecorder(canvas.captureStream(30));
  recorder.ondataavailable = (e) => pieces.push(e.data);
  recorder.onstop = () => {
    const type = recorder!.mimeType;
    download(new Blob(pieces, { type }), `simulation.${type.includes("mp4") ? "mp4" : "webm"}`);
    recorder = null;
    note("video saved");
  };
  recorder.start();
  note("recording: file > stop recording to finish");
}

/** A link that opens this scene with these physics settings. Paint is not carried: it would not fit. */
async function copyLink() {
  const changed = Object.fromEntries(Object.entries(physics).filter(([key, value]) => value !== sceneSettings()[key as keyof Physics]));
  const link = `${location.origin}${location.pathname}#${new URLSearchParams({ scene: scene().name, physics: JSON.stringify(changed), ...(edgeCode(edges) === edgeCode(edgesOf(scene().open)) ? {} : { edges: JSON.stringify(edges) }), ...(scaleLocked() ? {} : { scale: JSON.stringify(scale) }) })}`;
  try {
    await navigator.clipboard.writeText(link);
    note("link copied");
  } catch {
    location.hash = link.split("#")[1];
    note("link is in the address bar");
  }
}

menu($("file"), () => [
  { label: "new", run: newCanvas },
  { label: "open…", run: openFile },
  { label: "save", run: () => void saveFile() },
  { label: "save picture", rule: true, run: () => (wantPicture = true) },
  { label: recorder ? "stop recording" : "record video", run: toggleVideo },
  { label: "copy link", rule: true, run: () => void copyLink() },
]);

// The tour of the page. On a narrow screen the top bar's buttons are folded into the menu button.
const TOUR: Stop[] = [
  { say: "SimStudio is paint for simulations of the cosmos. Paint gas, stars, dark matter and black holes, press play, and gravity and gas dynamics take over, worked out with the methods astrophysicists use." },
  { at: "#materials", say: "Start by picking what to paint with." },
  { at: "#tool-grid", say: "Then pick a tool. Rest the mouse on one to see what it does and the key that picks it." },
  { at: "#options", say: "The settings of the tool in hand show here: its size, how dense and how hot it paints." },
  { at: "#canvas", say: "Paint on the canvas. The wheel or a pinch zooms, and holding space while dragging moves around." },
  { at: "#play", say: "Press play and the physics takes over. When the clock slows, the computer is working harder: fast or hot gas needs smaller steps." },
  { at: "#tape", say: "The tape keeps moments as time runs. Click a mark to go back to it; undo steps back over your edits." },
  { at: "#scene, #menu", say: "scene has ready-made examples, from a shock tube to merging galaxies." },
  { at: "#toggle-physics, #menu", say: "physics lists the processes at work, each with an on/off switch: gravity, cooling, star formation, black holes and feedback. Click a name for its settings." },
  { at: "#toggle-scale, #menu", say: "scale says what the box stands for, from a planetary system to a cluster of galaxies, so sizes, masses and times read in real units." },
  { at: "#toggle-edges, #menu", say: "edges sets what each side of the box does: wrap round, let things out, bounce them back, or blow a wind in." },
  { at: "#toggle-layers, #menu", say: "layers chooses what is drawn and in which colours. readouts has the numbers, and plots of star formation, black hole feeding and the state of the gas." },
  { at: "#notice-log, #menu", say: "notices keeps the warnings and remarks that flash over the canvas, such as the time step collapsing or the first star forming." },
  ...(import.meta.env.DEV ? [{ at: "#lessons, #menu", say: "lessons walk through three experiments, a step at a time." }] : []),
  { at: "#file, #menu", say: "file saves and opens your work, and takes pictures and video." },
  { at: "#help, #menu", say: "help brings this tour back, and lists the keys." },
];
const KEY_HELP = `space  play or pause        .  step
space + drag  pan           wheel or pinch  zoom
ctrl or cmd + z  undo       ctrl or cmd + shift + z  redo
escape  drop the selection or call off a drag
middle button + drag  pan

p pencil   s spray   b bucket   e eraser   i eyedropper   t stamp
l lasso    x box     m move     v velocity r spin
h temperature         w stir     k explode`;
// --- Lessons -----------------------------------------------------------------

let lesson: Lesson | null = null;
/** Steps of the lesson done so far. */
let lessonStep = 0;
/** What has been done on the canvas since the lesson began. */
const acts = new Set<string>();
/** The lesson and step the panel was last drawn for. */
let lessonShown = "";

function startLesson(chosen: Lesson | null) {
  lesson = chosen;
  lessonStep = 0;
  lessonShown = "";
  acts.clear();
  if (chosen) {
    playing = false;
    applyPlayback();
    pickScene(SCENES.findIndex((each) => each.name === chosen.scene));
    if (chosen.physics) {
      physics = { ...physics, ...chosen.physics };
      sim?.setPhysics(physics);
      showPhysicsState();
    }
  }
  showLesson();
}

/** Bring the lesson panel up to date, moving on when the step in hand is done. */
function showLesson() {
  const panel = $("lesson");
  panel.hidden = !lesson;
  if (!lesson || !sim) return;
  lessonStep = reached(lesson, { time: sim.time, physics, history: moments.map((m) => ({ ...m.sums, time: m.time })), acts }, lessonStep);
  if (lessonShown === `${lesson.name} ${lessonStep}`) return;
  lessonShown = `${lesson.name} ${lessonStep}`;
  const finished = lessonStep === lesson.steps.length;
  panel.innerHTML = `<b></b><ol>${lesson.steps.map((_, i) => `<li class="${i < lessonStep ? "done" : i === lessonStep ? "now" : ""}"></li>`).join("")}</ol><p></p><button class="text-button">leave lesson</button>`;
  panel.querySelector("b")!.textContent = lesson.name;
  panel.querySelectorAll("li").forEach((item, i) => (item.textContent = `${i < lessonStep ? "[x]" : "[ ]"} ${i === lessonStep ? lesson!.steps[i].say : `step ${i + 1}`}`));
  panel.querySelector("p")!.textContent = finished ? "Done. The canvas is yours: change anything and see what happens." : "";
  panel.querySelector("button")!.onclick = () => startLesson(null);
  panel.prepend(closer(() => startLesson(null)));
}

// ponytail: lessons are held back from the deployed site until they have had more thought; the menu stays in development.
if (import.meta.env.DEV) menu($("lessons"), () => LESSONS.map((each) => ({ label: each.name, checked: each === lesson, run: () => startLesson(each) })));
else $("lessons").onclick = () => void ask("Lessons are coming soon.\n\nGuided walks through spiral arms, star formation and black holes are on their way.", "close", "");

menu($("help"), () => [
  { label: "tour", run: () => tour(TOUR) },
  { label: "keys", run: () => void ask(KEY_HELP, "close", "") },
  // A stand has no business sending visitors off to GitHub.
  ...(location.search.includes("kiosk") ? [] : [{ label: "report a problem", run: () => void window.open("https://github.com/WillJRoper/SimStudio/issues/new/choose", "_blank", "noopener") }]),
  { label: `${theme === "dark" ? "light" : "dark"} theme`, rule: true, run: toggleTheme },
]);

// --- Playback --------------------------------------------------------------

const SPEEDS = [0.25, 1, 2, 4];
// Steps a second at x1, whatever the screen's refresh rate. The time step is
// the solver's own, so the clock slows when the physics gets hard: that is the
// computation showing.
const STEPS_PER_SECOND = 240;
const MOST_STEPS = 16;
// One solver step is too short to see, so the step button takes about a tenth of a second of play.
const STEPS_PER_PRESS = 24;
// A time step below this is a crawl, and worth a warning. Scenes left to themselves step at 5e-5 to 1e-3 in the
// solver's units, whatever they stand for; a blast, a hot brush or a gale takes the step well under that.
const TINY_STEP = 3.5e-5;
/** Readings of the clock in a row, about ten a second, that found the time step that short, or found it recovered. */
let lowFor = 0;
let backFor = 0;
let playing = false;
let speed = 1;

function applyPlayback() {
  // The moment play is pressed goes on the tape, so there is always a mark to come back to.
  if (playing) lastKept = 0;
  // A selection marks a place: once things move, what it held is somewhere else.
  if (playing && selection) {
    selection = null;
    showPainting();
  }
  $("play").textContent = playing ? "pause" : "play";
  say("speed", keyed("speed", `×${speed}`));
  // Whether that speed is reached is judged afresh from here.
  $("speed").classList.remove("warn");
}

/** What each status readout last said. They are rewritten only when they change, so a tooltip resting on one is left alone. */
const said = new Map<string, string>();
function say(id: string, html: string) {
  if (said.get(id) === html) return;
  said.set(id, html);
  $(id).innerHTML = html;
}

function showTime() {
  // The time step is shown too: when it shrinks, the clock crawls, and this says why.
  say("status-time", keyed("t", units.tell("time", sim?.time ?? 0, 3)));
  say("status-step", sim?.dt ? keyed("Δt", scale.width ? units.tell("time", sim.dt) : sim.dt.toExponential(1)) : "");
  // Far below a quiet scene's step, something is very fast or very hot.
  const dt = playing ? (sim?.dt ?? 0) : 0;
  if (dt > 0) {
    // One short step proves nothing: the first after an edit or a rewind is always short. Nor does one long one.
    lowFor = dt < TINY_STEP ? lowFor + 1 : 0;
    backFor = dt > 2 * TINY_STEP ? backFor + 1 : 0;
    if (!crawling && lowFor >= 4) {
      crawling = true;
      notice("step", "time step is tiny: something very fast or very hot is slowing the clock to a crawl", true);
    } else if (crawling && backFor >= 4) crawling = false;
  }
  $("status-step").classList.toggle("warn", crawling);
  showTape();
  showLesson();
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
// Tapping space without dragging plays or pauses. Letters pick tools, "." steps.
let spacePanned = false;
addEventListener("keydown", (e) => {
  // A question on screen is answered before anything else is done.
  if (document.querySelector("dialog[open]")) return;
  // Sliders and menus hold the focus after a click but take no typing.
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
  if (!typing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else void undo();
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // Space on a button or a list is a press of it, not of play.
  if (e.code === "Space" && (e.target as Element).closest?.("button, select, input, [role=menu]")) return;
  if (e.code === "Space") {
    if (!spaceHeld) spacePanned = false;
    spaceHeld = true;
    canvas.classList.add("grab");
    e.preventDefault();
  } else if (e.key === "Escape") {
    // Escape calls off a drag in progress; otherwise it drops the selection, and with none it closes the open panel.
    if (stroke) stroke = null;
    else if (selection) selection = null;
    else closePanel();
    showPainting();
  } else if (e.key === ".") {
    $("step").click();
  } else if (!e.repeat && !stroke) {
    const picked = icons.findIndex((icon) => KEYS[icon.name] === e.key.toLowerCase());
    if (picked < 0) return;
    activeTool = picked;
    showPainting();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceHeld) {
    // A focused button would take the space as a press of its own.
    e.preventDefault();
    spaceHeld = false;
    canvas.classList.remove("grab");
    if (!spacePanned) $("play").click();
  }
});
// The key may come up while another window has the focus.
addEventListener("blur", () => {
  spaceHeld = false;
  canvas.classList.remove("grab");
});

const pointers = new Map<number, [number, number]>();
let dragging = false;

/** A first finger waits this long before it paints, in case a second is on its way to pinch or pan. */
const TOUCH_WAIT = 120;
let waiting = 0;
canvas.addEventListener("pointerdown", (e) => {
  // A press that puts a menu away does nothing else.
  if (menuOpen() || $("links").classList.contains("open")) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  dragging = e.pointerType === "touch" ? pointers.size >= 2 : e.button === 1 || (e.button === 0 && spaceHeld);
  if (spaceHeld) spacePanned = true;
  // One finger, or the main button, paints. A second finger turns the stroke into a pan.
  hover = local(e);
  clearTimeout(waiting);
  waiting = 0;
  if (e.pointerType === "touch" && pointers.size === 1) {
    waiting = setTimeout(() => {
      waiting = 0;
      if (hover) beginStroke(hover);
    }, TOUCH_WAIT);
  } else if (e.pointerType !== "touch" && e.button === 0 && !spaceHeld) beginStroke(hover);
  else stroke = null;
});

canvas.addEventListener("pointermove", (e) => {
  const now = local(e);
  const [wx, wy] = screenToWorld(view, now[0], now[1], canvas.clientWidth, canvas.clientHeight, box);
  $("status-xy").innerHTML = `${keyed("x", units.tell("length", wx, 3))} ${keyed("y", units.tell("length", wy, 3))}`;

  hover = now;
  probe();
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
  // A tap lifted before its wait was up still counts as a press.
  if (waiting && hover) {
    clearTimeout(waiting);
    waiting = 0;
    beginStroke(hover);
  }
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
const options = { size: 8, density: 3, temperature: 0.05, mass: 0.02, grain: PARTICLE_MASS, push: 1, power: 1, warmth: 20, width: 1.5, stamp: "disc galaxy" as Stamp };
// Gas and particles are worth painting at very different densities, so each
// material remembers its own and `options.density` follows the one in hand.
const densities: Record<Material, number> = { gas: 3, stars: 100, "dark matter": 100 };
const STAMP_MATERIAL: Record<Stamp, Material> = { "gas cloud": "gas", "star cluster": "stars", "disc galaxy": "stars", "dark halo": "dark matter" };
const painted = (): Material => (tool() === "Stamp" ? STAMP_MATERIAL[options.stamp] : material === "black hole" ? "stars" : material);
const placingHole = () => material === "black hole" && ["Pencil", "Spray", "Bucket"].includes(tool());

/** A press on the canvas in progress, for the tools that work by dragging. */
let stroke: { from: Point; at: Point; down: Point; origin: Point; placed: Point | null; path: Point[]; kept: Promise<void>; since: number; painted?: boolean; over?: boolean } | null = null;
/** The selected region's outline, in world coordinates that do not wrap; null when nothing is selected. */
let selection: Point[] | null = null;
/** Where the pointer is over the canvas, in CSS pixels. */
let hover: Point | null = null;
/** Set while the simulation is being read back, when nothing may step or paint it. */
let busy = false;

const world = (p: Point) => screenToWorld(view, p[0], p[1], canvas.clientWidth, canvas.clientHeight, box);
const cell = () => 1 / sim!.cellsPerUnit;
const gasPainted = () => painted() === "gas";

// Sliders run on a log scale between their ends.
// `kind` is the quantity a setting is, when it has units; `hard` is how far a typed value may go.
const SLIDERS: { key: "size" | "density" | "temperature" | "mass" | "grain" | "push" | "power" | "warmth" | "width"; label: string; min: number; max: number; hard: readonly [number, number]; kind?: Kind; tools: string[] }[] = [
  { key: "size", label: "size", min: 1, max: 64, hard: [1, 128], kind: "length", tools: ["Spray", "Eraser", "Stamp", "Move", "Velocity", "Spin", "Temperature", "Stir", "Explode"] },
  { key: "width", label: "width", min: 1, max: 32, hard: [1, 64], kind: "length", tools: ["Pencil"] },
  { key: "density", label: "density", min: 0.01, max: 300, hard: [1e-4, 3000], kind: "density", tools: ["Pencil", "Spray", "Bucket", "Stamp"] },
  { key: "temperature", label: "temperature", min: 0.01, max: 10, hard: [1e-4, 1000], kind: "temperature", tools: ["Pencil", "Spray", "Bucket", "Stamp"] },
  { key: "mass", label: "mass", min: 0.001, max: 1, hard: [1e-5, 100], kind: "mass", tools: ["Pencil", "Spray", "Bucket"] },
  { key: "grain", label: "particle mass", min: 5e-6, max: 5e-3, hard: [5e-6, 1], kind: "mass", tools: ["Pencil", "Spray", "Bucket", "Stamp"] },
  { key: "push", label: "push", min: 0.1, max: 10, hard: [0.01, 100], tools: ["Velocity", "Spin", "Stamp"] },
  // Beyond these the gas is too hot for the clock to keep moving.
  { key: "power", label: "power", min: 0.1, max: 10, hard: [0.01, 30], tools: ["Stir", "Explode"] },
  { key: "warmth", label: "temperature", min: 0.01, max: 100, hard: [1e-3, 100], kind: "temperature", tools: ["Temperature"] },
];

/** What the eraser takes away. */
const REMOVES = ["everything", "gas", "particles"] as const;
const TURNS = ["anticlockwise", "clockwise"] as const;
/** Whether a round gas brush fades towards its rim or is full strength right to it. */
const EDGES = ["soft", "hard"] as const;
const choices = { removes: "everything" as (typeof REMOVES)[number], turns: "anticlockwise" as (typeof TURNS)[number], edge: "soft" as (typeof EDGES)[number] };

const optionRows: { show(): void }[] = [];
{
  const swatches = $("materials");
  for (const name of SWATCHES) {
    const swatch = document.createElement("button");
    swatch.className = name === "black hole" ? "swatch hole" : "swatch";
    swatch.setAttribute("role", "radio");
    swatch.title = `Paint with ${name}`;
    swatch.innerHTML = `${glyph(name)}<span>${name}</span>`;
    swatch.onclick = () => {
      material = name;
      showPainting();
    };
    swatches.append(swatch);
  }

  const panel = $("options");
  const stampRow = document.createElement("label");
  stampRow.className = "option";
  stampRow.innerHTML = "<span>kind</span>";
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
      {
        hard: slider.hard,
        unit: () => {
          const kind = slider.kind;
          // A bare strength is so many times the usual.
          if (!kind || !sim) return { label: slider.key === "push" || slider.key === "power" ? "×" : "", per: 1 };
          // A size is kept in cells, and reads as a length once there are real units.
          const each = kind !== "length" ? 1 : slider.key === "width" ? cell() : reach() / options.size;
          const { label, per } = units.of(kind, each * Math.sqrt(slider.min * slider.max));
          // Without real units a size reads in cells.
          return label ? { label, per: per * each } : { label: "", per: kind === "length" ? each / cell() : 1 };
        },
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
        // Gas has no particles to weigh.
        else if (slider.key === "grain") shown &&= !gasPainted();
        // With a selection, the tools that act on a region act on it, not on a disc.
        else if (slider.key === "size" && REGION_TOOLS.includes(tool())) shown &&= !selection;
        else if (slider.key === "temperature") shown &&= gasPainted();
        row.hidden = !shown;
        show();
      },
    });
  }

  // Settings with a few named values: a button that steps through them.
  const choice = <K extends keyof typeof choices>(key: K, all: readonly (typeof choices)[K][], shown: () => boolean) => {
    const button = document.createElement("button");
    button.className = "text-button choice";
    button.onclick = () => {
      choices[key] = all[(all.indexOf(choices[key]) + 1) % all.length];
      showPainting();
    };
    panel.append(button);
    optionRows.push({
      show() {
        button.hidden = !shown();
        button.innerHTML = keyed(key, choices[key]);
      },
    });
  };
  choice("removes", REMOVES, () => tool() === "Eraser");
  choice("turns", TURNS, () => tool() === "Stamp" && options.stamp === "disc galaxy");
  choice("edge", EDGES, () => ["Temperature", "Stir"].includes(tool()) || (["Pencil", "Spray"].includes(tool()) && material === "gas"));
}

/** One line on what the tool in hand does with the material in hand. */
function hint(): string {
  const what = placingHole() ? "a black hole" : material;
  const where = selection ? "the selection" : "all that is inside the ring";
  switch (tool()) {
    case "Pencil":
      return placingHole() ? "click to place a black hole" : material === "gas" ? "draw a line of gas as wide as the ring" : `draw a line of ${material} particles as wide as the ring`;
    case "Spray":
      return placingHole() ? "click to place a black hole" : `hold to build up ${what} under the ring`;
    case "Bucket":
      return placingHole() ? "click to place a black hole" : `click to flood touching gas of similar density with ${what}`;
    case "Eraser":
      return `rub out ${choices.removes} under the ring`;
    case "Eyedropper":
      return "click gas to paint with its density and temperature";
    case "Stamp":
      return "click to drop one, or drag to throw it";
    case "Lasso":
      return "draw round a region to select it; click to let go";
    case "Box select":
      return "drag out a box to select it; click to let go";
    case "Move":
      return `drag to carry ${where} somewhere else`;
    case "Velocity":
      return `drag to push ${where}: longer is faster`;
    case "Spin":
      return `drag right to turn ${where} clockwise, left for anticlockwise`;
    case "Temperature":
      return "hold to bring the gas under the ring to this temperature";
    case "Stir":
      return "hold to set the gas under the ring swirling";
    case "Explode":
      return "click to set off an explosion";
    default:
      return "";
  }
}

/** Bring the tool column in step with the tool, material and options. */
function showPainting() {
  watchTemperature();
  options.density = densities[painted()];
  if (tool() === "Temperature") {
    // The view's range stretches to take in what the brush paints, so its mark is never off the scale.
    const gas = layerOf("gas");
    const range = gas.range;
    if (options.warmth > range[1] || options.warmth < range[0]) {
      // A logarithmic range cannot start at nothing.
      gas.range = [Math.min(range[0] > 0 ? range[0] : range[1] / 100, options.warmth / 2), Math.max(range[1], options.warmth * 2)];
      gas.log = true;
      showLayerState();
    }
  }
  [...toolGrid.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === activeTool)));
  const usesMaterial = ["Pencil", "Spray", "Bucket"].includes(tool());
  const swatches = $("materials");
  [...swatches.querySelectorAll<HTMLButtonElement>(".swatch")].forEach((swatch, i) => {
    // Tools that do not paint a material show which one they would, greyed out.
    swatch.disabled = !usesMaterial;
    swatch.setAttribute("aria-checked", String(SWATCHES[i] === (tool() === "Stamp" ? STAMP_MATERIAL[options.stamp] : material)));
  });
  $("tool-name").textContent = tool().toLowerCase();
  $("tool-hint").textContent = hint();
  optionRows.forEach((row) => row.show());
  canvas.classList.add("paint");
}

/** The gas layer as it was before the temperature brush was picked up. */
let gasBefore: { layer: Layer; visible: boolean; property: string; log: boolean; range: [number, number] } | null = null;

/** With the temperature brush in hand the canvas shows gas temperature, so its work can be seen; afterwards it shows what it did before. */
function watchTemperature() {
  if (tool() === "Temperature" && !gasBefore) {
    // The layer being looked at is the one that changes, not one lying under it or one only setting brightness.
    const gas = gasInView() ?? layerOf("gas");
    gasBefore = { layer: gas, visible: gas.visible, property: gas.property, log: gas.log, range: [...gas.range] };
    Object.assign(gas, { visible: true, property: "temperature" });
    resetRange(gas);
    showLayerState();
  } else if (tool() !== "Temperature" && gasBefore) {
    const { layer, ...before } = gasBefore;
    // Unless the layer has been removed since.
    if (layers.includes(layer)) Object.assign(layer, before);
    gasBefore = null;
    showLayerState();
  }
}

let noteTimer = 0;
/** A passing remark in the status bar. */
/** Notices so far, newest first, each with the simulation time it came at. */
const noticeLog: { text: string; warning: boolean; time: string }[] = [];
let unread = 0;
let unreadWarning = false;

function showNoticeCount() {
  $("notice-log").textContent = unread ? `notices (${unread})` : "notices";
  $("notice-log").classList.toggle("unread", unread > 0);
  $("notice-log").classList.toggle("warned", unreadWarning);
}
menu($("notice-log"), () =>
  noticeLog.length
    ? [
        ...noticeLog.map((each) => ({ label: `${each.warning ? "WARNING! " : ""}${each.text}\nat t = ${each.time}`, tone: each.warning ? "warning" : "", run: () => {} })),
        { label: "clear", rule: true, run: () => void (noticeLog.length = 0) },
      ]
    : [{ label: "nothing to report yet", run: () => {} }],
);
// Opening the list counts as having read it.
const openNoticeLog = $("notice-log").onclick!;
$("notice-log").onclick = (e) => {
  unread = 0;
  unreadWarning = false;
  showNoticeCount();
  openNoticeLog.call($("notice-log"), e);
};

/** Notices on show, by what they are about, so one thing is said once. */
const noticed = new Map<string, HTMLElement>();

/**
 * Flash a notice in the corner of the canvas: something the simulation did that is worth knowing.
 * What the visitor's own hand just did is told by `note`, down beside the controls.
 */
function notice(about: string, text: string, warning = false) {
  noticed.get(about)?.remove();
  const el = document.createElement("p");
  el.textContent = text;
  if (warning) {
    el.className = "warning";
    const flag = document.createElement("b");
    flag.textContent = "WARNING! ";
    el.prepend(flag);
  }
  // Kept for the notices menu, which counts those not yet looked at.
  noticeLog.unshift({ text, warning, time: units.tell("time", sim?.time ?? 0, 3) });
  noticeLog.length = Math.min(noticeLog.length, 30);
  unread = Math.min(unread + 1, noticeLog.length);
  unreadWarning ||= warning;
  showNoticeCount();
  // Pressing one puts it away.
  el.onclick = () => el.remove();
  el.onanimationend = (e) => {
    // The alarm's flashing ends long before the warning is done.
    if (e.animationName !== "notice") return;
    el.remove();
    if (noticed.get(about) === el) noticed.delete(about);
  };
  noticed.set(about, el);
  $("notices").append(el);
}

/** Whether the time step is small enough to have been remarked on, and whether this run has made a star. */
let crawling = false;
let starred = false;
/** The scene or file `starred` was last judged on: stars a file arrives with are not news. */
let starredIn = -1;

sliderHeld((text) => notice("held", text));

function note(text: string) {
  $("status-note").textContent = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => ($("status-note").textContent = ""), 4000);
}

/** Particles still in the box at the last moment kept; those that left through an open edge are not counted. */
let living: number | null = null;
/** Mass in black holes at the last moment kept. */
let holes = 0;

function showCount() {
  const count = living ?? sim!.particleCount;
  // Black holes grow out of sight, so their mass is given here.
  $("status-grid").innerHTML = keyed("grid", `${sim!.nx}×${sim!.ny}`) + (count ? ` ${keyed("n", count)}` : "") + (holes ? ` ${keyed("black holes", units.tell("mass", holes, 3))}` : "");
}

/** Put a yes-or-no question to the user in a dialog over the canvas. */
function ask(text: string, yes: string, no: string): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("ask");
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  $("ask-no").hidden = !no;
  dialog.returnValue = "no";
  if (dialog.open) dialog.close();
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true }));
}

/** Make sure a component that has just been painted can be seen. */
function reveal(component: Component) {
  present.add(component);
  if (layers.some((layer) => layer.component === component && layer.visible)) return;
  const layer = layerOf(component);
  layer.visible = true;
  resetRange(layer);
  // Stars the gas has just begun to make are few and far between: a narrower range lets them show over it.
  if (component === "stars" && layer.property === "density" && sim!.gravity.born > 0) layer.range = [faint, 50 * faint];
  showLayerState();
}

/** Add painted particles, given as scene rows, to the simulation. */
async function put(rows: number[][]) {
  // Where the box wraps, a stroke over the edge comes back round; elsewhere it is lost.
  const [wrapX, wrapY] = wraps(edges);
  const placed = rows
    .map(([x, y, ...rest]) => [wrapX ? ((x % box.lx) + box.lx) % box.lx : x, wrapY ? ((y % box.ly) + box.ly) % box.ly : y, ...rest])
    .filter(([x, y]) => x >= 0 && y >= 0 && x < box.lx && y < box.ly);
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
    if (placed.length > sim!.room) notice("room", "no room for more particles", true);
  }
  const data = new Float32Array(placed.length * PARTICLE_FLOATS);
  placed.forEach((row, i) => data.set(row, i * PARTICLE_FLOATS));
  sim!.addParticles(data);
  if (living !== null) living += Math.min(placed.length, data.length / PARTICLE_FLOATS);
  showCount();
  if (placed.some((row) => row[5] !== 1)) reveal("stars");
  if (placed.some((row) => row[5] === 1)) reveal("dark matter");
}

/** Index of the grid cell at a point, or -1 outside an open box. */
function cellAt([x, y]: Point): number {
  let [i, j] = [Math.floor(x / cell()), Math.floor(y / cell())];
  if (box.wrap![0]) i = (i + sim!.nx) % sim!.nx;
  if (box.wrap![1]) j = (j + sim!.ny) % sim!.ny;
  return i < 0 || j < 0 || i >= sim!.nx || j >= sim!.ny ? -1 : j * sim!.nx + i;
}

/** Bucket: fill the region around a point with the material. */
async function fill(at: Point) {
  busy = true;
  try {
    const state = await sim!.readState();
    if (cellAt(at) < 0) return;
    const cells = flood(state, sim!.nx, sim!.ny, cellAt(at), wraps(edges));
    if (material === "gas") {
      fillGas(state, cells, options.density, options.temperature, physics.gamma);
      sim!.writeState(state);
      reveal("gas");
    } else {
      await put(fillParticles(cells, sim!.nx, sim!.cellsPerUnit, options.density, painted(), options.grain));
    }
    note(`set ${Math.max(1, Math.round((100 * cells.length) / (sim!.nx * sim!.ny)))}% of the box to ${material} of ${units.tell("density", options.density)}`);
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
    const limits = (key: string) => SLIDERS.find((slider) => slider.key === key)!;
    densities.gas = clamp(rho, limits("density"));
    options.temperature = clamp(((physics.gamma - 1) * (energy - (0.5 * (mx * mx + my * my)) / rho)) / rho, limits("temperature"));
    material = "gas";
    // Like Paint, go straight back to painting with what was picked up.
    activeTool = icons.findIndex((icon) => icon.name === "Spray");
    showPainting();
    note(`picked density ${units.tell("density", densities.gas)}, temperature ${units.tell("temperature", options.temperature)}`);
  } finally {
    busy = false;
  }
}

// --- Rewind ----------------------------------------------------------------

/** Moments the tape holds at most; each is a whole copy of the simulation. */
const KEEP = PHONE ? 24 : 48;
/** Seconds between moments kept while playing. */
const KEEP_EVERY = 1;
let moments: Moment[] = [];
let lastKept = 0;

/** Edits undone and not yet redone: the moment before each, and the moment it was undone from. */
let undone: { before: Moment; after: Moment; later: Moment[] }[] = [];
/** Counts scenes and files loaded: a moment read from the one before has no place on this one's tape. */
let era = 0;

/** Copy the simulation as it is now. Nothing may step or paint it meanwhile. */
async function capture(edit: boolean): Promise<Moment> {
  // The clock on the page runs a little behind the solver: it is read afresh, to go with the state read next.
  await sim!.freshClock();
  const time = sim!.time;
  // Both reads are asked for at once, before anything painted next can slip in between them.
  const [state, read] = await Promise.all([sim!.readState(), sim!.readParticles()]);
  const particles = read.slice();
  return { time, state, particles, edit, edges: structuredClone(edges), sums: sums(state, particles, cell() ** 2) };
}

/** Keep the simulation as it is now on the tape. `edit` marks it as the moment before an edit. */
async function remember(edit = false) {
  if (!sim || busy) return;
  busy = true;
  try {
    const from = era;
    const moment = await capture(edit);
    if (from !== era) return;
    // Black holes whose reaches touch become one.
    // ponytail: looked for only when a moment is kept, a few times a second, so two flying past fast can miss each other.
    const merged = physics.gravity ? merge(moment.particles.slice(), 2 * physics.reach * cell()) : null;
    if (merged) {
      sim.setParticles(merged);
      notice("merger", "two black holes merged");
    }
    // Carrying on from an earlier moment starts a new timeline: what came after it is forgotten.
    moments = moments.filter((each) => each.time <= moment.time);
    moments.push(moment);
    living = 0;
    holes = moment.sums.holes;
    let made = false;
    for (let k = 4; k < moment.particles.length; k += PARTICLE_FLOATS) {
      if (moment.particles[k] <= 0) continue;
      living++;
      // A star with a birthday came from the gas.
      made ||= moment.particles[k + 1] === 0 && moment.particles[k + 3] > 0;
    }
    if (made && !starred && starredIn === era) notice("star", "the first star has formed from the gas");
    starred = made;
    starredIn = era;
    showCount();
    if (moments.length > KEEP) moments.splice(spare(moments.map((m) => m.time), moment.time, moments.map((m) => m.edit)), 1);
    if (edit) undone = [];
    lastKept = performance.now();
  } finally {
    busy = false;
  }
  showTape();
  showReadouts();
}

// The readouts are drawn from the tape: its totals over time, and its latest moment.
let readoutsOpen = false;
const drawReadouts = readoutsPanel($("readouts"));
// Gas forms stars only when it cannot hold itself up across this many cells; JEANS_CELLS in gas_common.wgsl.
const JEANS_CELLS = 4;
function showReadouts(last = moments.at(-1)) {
  $("readouts").hidden = !readoutsOpen;
  $("toggle-readouts").setAttribute("aria-pressed", String(readoutsOpen));
  if (!readoutsOpen || !last || !sim) return;
  // What is under the cursor or in the selection is read from the latest moment kept, so while playing it runs a little behind.
  const grid = { nx: sim.nx, ny: sim.ny, cellsPerUnit: sim.cellsPerUnit, wrap: wraps(edges) };
  const region = selection ?? (hover && !stroke ? disc(world(hover), 2 * cell()) : null);
  drawReadouts({
    history: moments.map((m) => ({ time: m.time, ...m.sums })),
    spread: phase(last.state, physics.gamma, BINS),
    ...extremes(last.state, physics.gamma),
    spot: region && { name: selection ? "in the selection" : "under the cursor", held: held(last.state, last.particles, grid, region, physics.gamma), selected: !!selection },
    gravity: physics.gravity ? physics.strength : 0,
    dense: physics.forming ? physics.dense : null,
    coldPer: physics.gravity ? (physics.strength * JEANS_CELLS) / (physics.gamma * sim.cellsPerUnit) : 0,
    tell: (kind, value) => units.tell(kind, value),
  });
}
let probing = 0;
/** Read what is under the cursor again, a few times a second at most. */
function probe() {
  if (!readoutsOpen || probing) return;
  probing = setTimeout(() => {
    probing = 0;
    showReadouts();
  }, 120);
}
$("toggle-readouts").onclick = () => {
  togglePanel("readouts");
  // Nothing kept yet, or nothing recent: take a moment now so there is something to show.
  if (readoutsOpen && !playing) void remember();
};

/** Put the simulation back to a moment on the tape, and pause there. */
function rewind(moment: Moment) {
  if (!sim || busy) return;
  playing = false;
  stroke = null;
  // The outline marks a place, and what was in it may not be there at another time.
  selection = null;
  // The edges go back too, if they were other than they are.
  if (JSON.stringify(moment.edges) !== JSON.stringify(edges)) {
    edges = structuredClone(moment.edges);
    box = { ...box, wrap: wraps(edges) };
    sim.setState({ state: moment.state, particles: moment.particles, gamma: physics.gamma, gravity: physics.strength, edges });
    sim.setPhysics(physics);
    view = pan(view, 0, 0, canvas.clientWidth, canvas.clientHeight, box);
    showEdgesState();
  }
  sim.restore(moment.state, moment.particles, moment.time);
  applyPlayback();
  showTime();
  showCount();
  showTape();
  showReadouts(moment);
}

/** Undo: go back to the moment before the latest edit, keeping where we were so it can be redone. */
async function undo() {
  if (!sim || busy) return;
  const before = [...moments].reverse().find((moment) => moment.edit && moment.time <= sim!.time);
  if (!before) return note("nothing to undo");
  busy = true;
  const from = era;
  const after = await capture(false).finally(() => (busy = false));
  if (from !== era) return;
  // What the tape held after the edit comes back with a redo.
  undone.push({ before, after, later: moments.filter((moment) => moment !== before && moment.time >= before.time) });
  rewind(before);
  moments = moments.filter((moment) => moment !== before && moment.time <= before.time);
  showTape();
}

/** Redo: return to where the last undo was made from, with its edit back on the tape. */
function redo() {
  if (!sim || busy) return;
  const last = undone.pop();
  if (!last) return note("nothing to redo");
  moments.push(last.before, ...last.later);
  rewind(last.after);
}
$("undo").onclick = () => void undo();
$("redo").onclick = redo;

const marks = new WeakMap<Moment, HTMLButtonElement>();
const tapeHead = document.createElement("i");

/** Draw the tape: a mark for each moment along the time it covers, edits taller, and where the simulation is now. */
function showTape() {
  const now = sim?.time ?? 0;
  const [first, last] = [moments[0]?.time ?? 0, Math.max(now, moments.at(-1)?.time ?? 0)];
  const along = (time: number) => `${last > first ? (100 * (time - first)) / (last - first) : 100}%`;
  const shown = moments.map((moment) => {
    // Marks are kept from one drawing to the next, so a click on one is never lost.
    let mark = marks.get(moment);
    if (!mark) {
      mark = document.createElement("button");
      mark.className = moment.edit ? "mark edit" : "mark";
      mark.title = `Go back to t = ${units.tell("time", moment.time, 3)}${moment.edit ? ", before an edit" : ""}`;
      mark.onclick = () => rewind(moment);
      marks.set(moment, mark);
    }
    mark.style.left = along(moment.time);
    return mark;
  });
  tapeHead.style.left = along(now);
  const tape = $("tape");
  // Behind the newest moment kept, this is a replay of what was already seen.
  tape.classList.toggle("back", now < (moments.at(-1)?.time ?? 0));
  if (tape.children.length !== shown.length + 1 || shown.some((mark, i) => tape.children[i] !== mark)) tape.replaceChildren(...shown, tapeHead);
  $<HTMLButtonElement>("undo").disabled = !moments.some((moment) => moment.edit);
  $<HTMLButtonElement>("redo").disabled = undone.length === 0;
}

function beginStroke(at: Point) {
  if (!sim || busy) return;
  const point = world(at);
  // Tools that change the simulation leave a mark on the tape first, to undo back to.
  const kept = ["Eyedropper", "Lasso", "Box select"].includes(tool()) ? Promise.resolve() : remember(true);
  acts.add(placingHole() ? "black hole" : tool());
  showLesson();
  if (placingHole()) void kept.then(() => put([[...point, 0, 0, options.mass, 2]]));
  else if (tool() === "Bucket") void kept.then(() => fill(point));
  else if (tool() === "Eyedropper") void pick(point);
  else if (tool() === "Explode") {
    // The gas under the ring is heated to the blast's temperature, and a ball of hot gas is thrown in with it,
    // so a blast goes off in a dense cloud and in an empty box alike.
    const radius = options.size * cell();
    const blast = { a: point, b: point, radius, temperature: BLAST * options.power };
    void kept.then(async () => {
      const before = (await capture(false)).sums.heat;
      sim!.paint({ ...blast, mode: "warm", density: 20 });
      sim!.paint({ ...blast, mode: "blast", density: EJECTA });
      reveal("gas");
      note(`explosion of ${units.tell("energy", (await capture(false)).sums.heat - before)}: press play`);
    });
    // The ring flashes, since a paused canvas shows little else.
    const ring = $("brush");
    ring.classList.remove("flash");
    void ring.offsetWidth;
    ring.classList.add("flash");
  }
  else stroke = { from: unwrapped(at), at, down: at, origin: point, placed: null, path: [], kept, since: performance.now() };
}

/** Tools that work on whole objects reach four times as far as a brush of the same size. */
const wide = () => tool() === "Stamp" || REGION_TOOLS.includes(tool());
/** How far out the tool in hand reaches from the pointer. */
const reach = () => (tool() === "Pencil" ? options.width : (wide() ? 4 : 1) * options.size) * cell();

/** Tools that act on the selection, or on a disc under the pointer when there is none. */
const REGION_TOOLS = ["Move", "Velocity", "Spin"];
// Speed given per unit length dragged, at a setting of 1.
const PUSH = 5;
// The gas an explosion throws out: its density, and its temperature at a power of 1.
const EJECTA = 1;
const BLAST = 20;
// Speed the stir brush adds each second at a power of 1.
const STIR = 8;
// How fast the temperature brush works: the gap to its temperature shrinks by e this many times a second.
const WARM_RATE = 3;

/** Where a canvas point is in the world, without wrapping round a periodic box. */
const unwrapped = (p: Point): Point => [view.cx + (p[0] - canvas.clientWidth / 2) * view.scale, view.cy + (p[1] - canvas.clientHeight / 2) * view.scale];

/** Read the gas and particles back, change them, and write them again. */
async function edit(change: (state: Float32Array<ArrayBuffer>, particles: Float32Array<ArrayBuffer>) => void) {
  busy = true;
  try {
    const state = await sim!.readState();
    const particles = await sim!.readParticles();
    change(state, particles);
    sim!.writeState(state);
    sim!.setParticles(particles);
    showCount();
  } finally {
    busy = false;
  }
}

/** How far the drag in progress has gone, in the world; a spin counts only what is sideways. Nothing for a mere click. */
function dragged(): number {
  const { down, at } = stroke!;
  if (Math.hypot(at[0] - down[0], at[1] - down[1]) <= 4) return 0;
  const [from, to] = [unwrapped(down), unwrapped(at)];
  return tool() === "Spin" ? Math.abs(to[0] - from[0]) : Math.hypot(to[0] - from[0], to[1] - from[1]);
}

/** Finish a drag with a selecting or region tool. */
function endEdit() {
  const { down, at, path } = stroke!;
  const [from, to] = [unwrapped(down), unwrapped(at)];
  const dragged = Math.hypot(at[0] - down[0], at[1] - down[1]) > 4;
  if (tool() === "Box select") selection = dragged ? [from, [to[0], from[1]], to, [from[0], to[1]]] : null;
  else if (tool() === "Lasso") selection = path.length > 2 && area(path) > 4 * cell() ** 2 ? path : null;
  if (["Box select", "Lasso"].includes(tool()) && selection) note("selected: m to move it, v to push it, r to spin it, escape to let go");
  else if (dragged && sim && !busy) {
    const region = selection ?? disc(from, reach());
    const drag: Point = [to[0] - from[0], to[1] - from[1]];
    const grid = { nx: sim.nx, ny: sim.ny, cellsPerUnit: sim.cellsPerUnit, wrap: wraps(edges) };
    if (tool() === "Move") {
      void edit((state, particles) => {
        const count = () => particles.reduce((sum, mass, i) => sum + (i % PARTICLE_FLOATS === 4 && mass > 0 ? 1 : 0), 0);
        const gas = () => state.reduce((sum, value, i) => sum + (i % 4 === 0 ? value : 0), 0);
        const [had, held] = [count(), gas()];
        const [dx, dy] = move(state, particles, grid, region, drag);
        const lost = [count() < had ? `${had - count()} particles` : "", gas() < held * 0.999 ? "some gas" : ""].filter(Boolean);
        if (lost.length) note(`${lost.join(" and ")} went over the edge and ${count() < had ? "are" : "is"} gone: undo brings ${count() < had ? "them" : "it"} back`);
        if (selection) selection = selection.map(([x, y]) => [x + dx, y + dy]);
      });
    } else if (tool() === "Velocity") {
      const speed = PUSH * options.push;
      note(`pushed at ${units.tell("speed", speed * Math.hypot(...drag))}: press play to see it go`);
      void edit((state, particles) => kick(state, particles, grid, region, () => [speed * drag[0], speed * drag[1]]));
    } else {
      // Dragging right turns it clockwise on screen. The rim moves as fast as the velocity tool would send it.
      const speed = PUSH * options.push * drag[0];
      note(`turning ${speed > 0 ? "clockwise" : "anticlockwise"} at ${units.tell("speed", Math.abs(speed))} at the rim`);
      void edit((state, particles) => {
        // It turns about where its mass sits, not the middle of the outline, so it does not also drift.
        // The rim is the edge of the matter, taken as twice its typical distance out, or of the region if that is nearer.
        const { centre, spread } = balance(state, particles, grid, region);
        const [cx, cy] = centre;
        const rim = Math.min(2 * spread || Infinity, Math.max(...region.map(([x, y]) => Math.hypot(x - cx, y - cy))));
        kick(state, particles, grid, region, (x, y) => [(-speed * (y - cy)) / rim, (speed * (x - cx)) / rim]);
      });
    }
  }
  stroke = null;
  showPainting();
}

/** End the press, once the mark it left on the tape is in: a quick tap lifts before then. */
function endStroke() {
  const held = stroke!;
  if (held.over) return;
  held.over = true;
  void held.kept.then(() => stroke === held && finishStroke());
}

function finishStroke() {
  // A press too quick for a frame to have caught it still lays down its one dab.
  if (!stroke!.painted && sim && !busy) paintStroke(1 / 60);
  if (tool() === "Spray" && material === "gas" && performance.now() - stroke!.since > 1500) acts.add("gas sprayed");
  if (["Lasso", "Box select", ...REGION_TOOLS].includes(tool())) return endEdit();
  if (tool() === "Stamp" && sim && !busy) {
    const { origin, down, at } = stroke!;
    const radius = reach();
    // A drag throws the stamp: the same speed for the length dragged as the velocity tool gives.
    const [from, to] = [unwrapped(down), unwrapped(at)];
    const thrown = Math.hypot(at[0] - down[0], at[1] - down[1]) > 4;
    const speed = thrown ? PUSH * options.push : 0;
    const [vx, vy] = [speed * (to[0] - from[0]), speed * (to[1] - from[1])];
    if (options.stamp === "gas cloud") {
      sim.paint({ a: origin, b: origin, radius, mode: "cloud", density: options.density, temperature: options.temperature });
      reveal("gas");
      // ponytail: this throws all the gas under the cloud, not only what was added; give the cloud brush a velocity if that shows.
      const grid = { nx: sim.nx, ny: sim.ny, cellsPerUnit: sim.cellsPerUnit, wrap: wraps(edges) };
      if (thrown) void edit((state) => kick(state, new Float32Array(0), grid, disc(from, radius), () => [vx, vy]));
    } else {
      const rows = stamp(options.stamp, origin, radius, options.density, physics.gravity ? physics.strength : 0, choices.turns === "anticlockwise", options.grain);
      void put(rows.map(([x, y, u, v, ...rest]) => [x, y, u + vx, v + vy, ...rest]));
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

/** Most particles the spray lays down in a second; a denser spray gets heavier ones. */
const SPRAY_MOST = 6000;
/** Most particles the pencil lays down in one move of the pointer. */
const PENCIL_MOST = 500;
/** How many times a second the spray lays down its chosen density. */
const SPRAY_RATE = 2;

/** Lay down what the held tool paints over the last `seconds`. */
function paintStroke(seconds: number) {
  if (["Stamp", "Box select", ...REGION_TOOLS].includes(tool())) return;
  if (tool() === "Lasso") {
    // Keep a point for every few pixels the pointer travels.
    const last = stroke!.path.at(-1);
    const here = unwrapped(stroke!.at);
    if (!last || Math.hypot(here[0] - last[0], here[1] - last[1]) > 3 * view.scale) stroke!.path.push(here);
    return;
  }
  stroke!.painted = true;
  // Unwrapped, so a stroke that runs off the canvas goes on outside the box and does not come back across it.
  const from = stroke!.from;
  const to = unwrapped(stroke!.at);
  stroke!.from = to;
  const radius = options.size * cell();
  const brush = { a: from, b: to, radius, density: options.density, temperature: options.temperature, hard: choices.edge === "hard" };

  if (tool() === "Temperature") {
    sim!.paint({ ...brush, mode: "warm", density: WARM_RATE * seconds, temperature: options.warmth });
  } else if (tool() === "Stir") {
    sim!.paint({ ...brush, mode: "stir", density: STIR * options.power * seconds });
  } else if (tool() === "Eraser") {
    sim!.paint({ ...brush, mode: "erase" }, { gas: choices.removes !== "particles", particles: choices.removes !== "gas" });
  } else if (material === "gas") {
    // The spray builds gas up, reaching the chosen density after half a second in one place.
    // The pencil draws a line of its width at that density.
    if (tool() === "Spray") sim!.paint({ ...brush, mode: "add", density: options.density * seconds * SPRAY_RATE });
    else sim!.paint({ ...brush, mode: "set", radius: options.width * cell() });
    reveal("gas");
  } else if (tool() === "Spray") {
    void put(scatter(from, to, radius, options.density * Math.PI * radius ** 2 * seconds * SPRAY_RATE, painted(), SPRAY_MOST * seconds, options.grain));
  } else {
    // The pencil lays particles along the stroke at the chosen density, across its width.
    const half = options.width * cell();
    // The first touch leaves a dab, so a click alone places something.
    const area = 2 * half * Math.hypot(to[0] - from[0], to[1] - from[1]) + (stroke!.placed ? 0 : Math.PI * half ** 2);
    stroke!.placed = to;
    void put(scatter(from, to, half, options.density * area, painted(), PENCIL_MOST, options.grain));
  }
}

/** The ruler in the corner of the canvas: a round length, about a tenth of the view across. */
function showRuler() {
  const { label, per } = units.of("length", 120 * view.scale);
  const most = 120 * view.scale * per;
  const power = 10 ** Math.floor(Math.log10(most));
  const round = [5, 2, 1].find((lead) => lead * power <= most)! * power;
  const ruler = $("ruler");
  ruler.style.width = `${round / per / view.scale}px`;
  ruler.textContent = label ? `${compact(round)} ${label}` : compact(round);
}

/** The ring that shows where and how wide the tool will paint. */
function showRing() {
  const ring = $("brush");
  const sized = ["Pencil", "Spray", "Eraser", "Stamp", "Temperature", "Stir", "Explode"].includes(tool()) ? !placingHole() : REGION_TOOLS.includes(tool()) && !selection;
  // During a drag the ring stays where the press was: that is what gets stamped, pushed or turned.
  const centre = stroke && wide() ? stroke.down : hover;
  ring.hidden = !sized || !centre || !sim;
  if (ring.hidden) return;
  const radius = reach() / view.scale;
  ring.style.left = `${centre![0] - radius}px`;
  ring.style.top = `${centre![1] - radius}px`;
  ring.style.width = ring.style.height = `${2 * radius}px`;
  // Only the part over the canvas shows.
  const [x, y] = centre!;
  const past = (edge: number) => `${Math.max(0, edge)}px`;
  ring.style.clipPath = `inset(${past(radius - y)} ${past(x + radius - canvas.clientWidth)} ${past(y + radius - canvas.clientHeight)} ${past(radius - x)})`;
}

/** Draw the selection's outline and, during a drag, the arrow of a push or a move. */
function showOverlay() {
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  const place = ([x, y]: Point): Point => [(x - view.cx) / view.scale + w / 2, (y - view.cy) / view.scale + h / 2];
  const acting = stroke && [...REGION_TOOLS, "Stamp"].includes(tool());

  // The outline being drawn, else the selection, carried along while it is being moved.
  let outline = selection;
  if (stroke && tool() === "Box select") {
    const [a, b] = [unwrapped(stroke.down), unwrapped(stroke.at)];
    outline = [a, [b[0], a[1]], b, [a[0], b[1]]];
  } else if (stroke && tool() === "Lasso") {
    outline = stroke.path;
  } else if (acting && tool() === "Move") {
    const [a, b] = [unwrapped(stroke!.down), unwrapped(stroke!.at)];
    outline = (selection ?? disc(a, reach())).map(([x, y]) => [x + b[0] - a[0], y + b[1] - a[1]]);
  }
  const shape = $("selection");
  shape.toggleAttribute("hidden", !outline || outline.length < 2);
  if (outline) {
    // In a periodic box, draw the copy of the outline nearest the view.
    const [mx, my] = middle(outline);
    const shift: Point = [box.wrap![0] ? box.lx * Math.round((view.cx - mx) / box.lx) : 0, box.wrap![1] ? box.ly * Math.round((view.cy - my) / box.ly) : 0];
    shape.setAttribute("points", outline.map(([x, y]) => place([x + shift[0], y + shift[1]]).map((v) => v.toFixed(1)).join(",")).join(" "));
  }

  const arrow = $("arrow");
  arrow.toggleAttribute("hidden", !acting);
  if (acting) {
    arrow.setAttribute("x1", String(stroke!.down[0]));
    arrow.setAttribute("y1", String(stroke!.down[1]));
    arrow.setAttribute("x2", String(stroke!.at[0]));
    arrow.setAttribute("y2", String(tool() === "Spin" ? stroke!.down[1] : stroke!.at[1]));
  }
  // Beside the arrow's tip: how far a move goes, or how fast a push, a spin's rim or a throw will be.
  const label = $("arrow-label");
  const far = acting ? dragged() : 0;
  label.toggleAttribute("hidden", !(far > 0));
  if (far > 0) {
    label.setAttribute("x", String(stroke!.at[0] + 12));
    label.setAttribute("y", String((tool() === "Spin" ? stroke!.down[1] : stroke!.at[1]) - 8));
    label.textContent = tool() === "Move" ? units.tell("length", far) : units.tell("speed", PUSH * options.push * far);
  }
}

// --- Physics ---------------------------------------------------------------

let physics: Physics = PLAIN;
let showPhysics = false;

const showPhysicsTabs = physicsPanel(
  $("physics"),
  () => physics,
  (changed) => {
    physics = { ...physics, ...changed };
    sim?.setPhysics(physics);
    showPhysicsState();
    showLesson();
  },
  (kind, value) => units.of(kind, value),
);

// --- Scale -------------------------------------------------------------------

const showScalePanel = scalePanel(
  $("scale"),
  () => ({
    scale,
    locked: scaleLocked(),
    facts: scale.width
      ? [
          `box        ${units.tell("length", box.lx)} × ${units.tell("length", box.ly)}`,
          `one cell   ${units.tell("length", sim ? 1 / sim.cellsPerUnit : 0)}`,
          `a particle ${units.tell("mass", PARTICLE_MASS)}`,
          `speeds     in ${units.of("speed").label}`,
          `heat       as a temperature in K`,
        ]
      : ["Lengths, masses and times read in the solver's own units."],
  }),
  (next) => {
    ownScale = next;
    save("scale", JSON.stringify(next));
    setScale(next);
  },
);

// --- Edges -------------------------------------------------------------------

/** Take up new edges without disturbing what is in the box or its clock. */
/** Edges asked for and not yet taken up, and the scene or file they were asked of. */
let wantedEdges: Edges | null = null;
let wantedIn = -1;

/** Change one edge. The change waits its turn if the simulation is being read, so no press is lost. */
function askEdge(side: Side, edge: Edge) {
  wantedEdges = withEdge(wantedEdges && wantedIn === era ? wantedEdges : edges, side, edge);
  wantedIn = era;
  showEdgesState();
  void takeEdges();
}

async function takeEdges() {
  if (!sim || !wantedEdges) return;
  if (wantedIn !== era) return void (wantedEdges = null);
  const later = () => void setTimeout(() => void takeEdges(), 50);
  if (busy) return later();
  // A change of edges is an edit: undo goes back to the edges as they were.
  await remember(true);
  if (busy) return later();
  const next = wantedEdges;
  if (!next) return;
  wantedEdges = null;
  busy = true;
  try {
    const now = await capture(false);
    edges = next;
    box = { ...box, wrap: wraps(edges) };
    // The solver is told the edges as it is told a new start, so it is started again from where it stands.
    sim.setState({ state: now.state, particles: now.particles, gamma: physics.gamma, gravity: physics.strength, edges });
    sim.setPhysics(physics);
    sim.restore(now.state, now.particles, now.time);
    view = pan(view, 0, 0, canvas.clientWidth, canvas.clientHeight, box);
  } finally {
    busy = false;
  }
  showEdgesState();
}

const WIND_SLIDERS = (["speed", "density", "temperature"] as const).map((key) => ({ key, label: key, min: WIND_ENDS[key][0], max: WIND_ENDS[key][1] }));
const windSliders = WIND_SLIDERS.map(({ key, label, min, max }) =>
  logSlider(
    label,
    min,
    max,
    () => edges.wind[key],
    (value) => {
      edges.wind[key] = value;
      sim?.setWind(edges.wind);
      showEdgesState();
    },
    { hard: windLimits(key), unit: () => units.of(key, Math.sqrt(min * max)) },
  ),
);
const showEdgesPanel = edgesPanel($("edges"), () => (wantedEdges && wantedIn === era ? wantedEdges : edges), askEdge, windSliders.map((slider) => slider.row));

function showEdgesState() {
  $("edges").hidden = !showEdges;
  $("toggle-edges").setAttribute("aria-pressed", String(showEdges));
  showEdgesPanel();
  windSliders.forEach((slider) => slider.show());
}

function showScaleState() {
  // Where the pointer was is in the old scale's units until it moves again.
  $("status-xy").textContent = "";
  $("scale").hidden = !showScale;
  $("toggle-scale").setAttribute("aria-pressed", String(showScale));
  showScalePanel();
}

/** Bring the physics panel in step with the settings. */
function showPhysicsState() {
  $("physics").hidden = !showPhysics;
  $("toggle-physics").setAttribute("aria-pressed", String(showPhysics));
  showPhysicsTabs();
}

// Everything the panels draw from now exists.
showLayerState();

// Every labelled control gets its label as a tooltip, unless it has its own; a switch sits beside its name already.
for (const el of document.querySelectorAll<HTMLElement>("[aria-label]:not(.switch)")) el.title ||= el.getAttribute("aria-label")!;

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

  // A sleeping laptop or a driver fault can take the device away; without this the canvas just freezes.
  void gpu.device.lost.then(() => message("The graphics device was lost, so the simulation has stopped. Reload the page to start again."));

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
  /** Steps taken since the status line was last written. */
  let taken = 0;
  const frame = (now: number) => {
    const elapsed = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (stroke && !busy) paintStroke(elapsed);
    showRing();
    showOverlay();
    if (playing && !busy && !stroke && now - lastKept > 1000 * KEEP_EVERY) void remember();
    owed = Math.min(MOST_STEPS, owed + STEPS_PER_SECOND * speed * elapsed);
    // A frame that ran long gets fewer steps, not more, so a heavy scene slows down rather than seizing up.
    const steps = Math.min(Math.floor(owed), elapsed > 0.025 ? 2 : MOST_STEPS);
    if (playing && !busy) {
      sim!.step(steps);
      taken += steps;
    }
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
    if (wantPicture) {
      wantPicture = false;
      withBars().toBlob((blob) => blob && download(blob, "simulation.png"));
    }
    say("status-zoom", keyed("zoom", `×${(fitScale() / view.scale).toFixed(1)}`));
    showRuler();
    frames++;
    if (now - since >= 500) {
      if (import.meta.env.DEV) say("status-fps", keyed("fps", Math.round((frames * 1000) / (now - since))));
      // Real time a step, as the GPU took over them.
      // A heavy scene cannot take steps as fast as a high speed asks: the button then says what it is getting.
      const reached = taken / ((STEPS_PER_SECOND * (now - since)) / 1000);
      const short = playing && !busy && reached < 0.8 * speed;
      say("speed", keyed("speed", short ? `×${speed} (×${reached.toPrecision(2)} reached)` : `×${speed}`));
      $("speed").classList.toggle("warn", short);
      taken = 0;
      const cost = sim!.takeCost();
      say("status-wall", playing && cost.steps ? keyed("wall", `${(cost.ms / cost.steps).toPrecision(2)} ms/step`) : "");
      frames = 0;
      since = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// In development only: a way in for tests run from the browser's console.
if (import.meta.env.DEV) {
  Object.assign(window, {
    simstudio: {
      /** Totals of what is on the canvas now, and how many particles of each kind. */
      async sums() {
        while (busy) await new Promise((done) => setTimeout(done, 20));
        const moment = await capture(false);
        const kinds = [0, 0, 0];
        for (let k = 0; k < moment.particles.length; k += PARTICLE_FLOATS) if (moment.particles[k + 4] > 0) kinds[moment.particles[k + 5]]++;
        return { time: moment.time, ...moment.sums, kinds, dt: sim!.dt, options: { ...options }, tool: tool(), material };
      },
      /** Where the gas denser than `above` and the particles are, on average, and how fast they move. */
      async where(above = 0.1) {
        while (busy) await new Promise((done) => setTimeout(done, 20));
        const { state, particles, time } = await capture(false);
        const gas = [0, 0, 0, 0, 0];
        for (let k = 0; k < state.length; k += 4) {
          if (state[k] < above) continue;
          const cellAt = k / 4;
          gas[0] += state[k];
          gas[1] += state[k] * ((cellAt % sim!.nx) + 0.5) * cell();
          gas[2] += state[k] * (Math.floor(cellAt / sim!.nx) + 0.5) * cell();
          gas[3] += state[k + 1];
          gas[4] += state[k + 2];
        }
        const dots = [0, 0, 0, 0, 0];
        for (let k = 0; k < particles.length; k += PARTICLE_FLOATS) {
          const mass = particles[k + 4];
          if (!(mass > 0)) continue;
          dots[0] += mass;
          for (let i = 0; i < 4; i++) dots[i + 1] += mass * particles[k + i];
        }
        const mean = (sum: number[]) => sum.slice(1).map((v) => Number((v / sum[0]).toFixed(4)));
        return { time, gas: mean(gas), particles: mean(dots) };
      },
    },
  });
}

start().catch((error) => {
  console.error(`simstudio ${error}`);
  message(String(error));
});

// Kiosk mode, for a stand: nothing can be saved or shared, and after two idle
// minutes the app goes back to a running scene and the welcome.
if (new URLSearchParams(location.search).has("kiosk")) {
  $("file").hidden = true;
  let idle = 0;
  const wake = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      // Left alone it starts over every two minutes, so the stand never runs down to an empty box.
      wake();
      $<HTMLDialogElement>("ask").close();
      startLesson(null);
      pickScene(SCENES.findIndex((each) => each.name === "galaxy merger"));
      playing = true;
      applyPlayback();
      tour(TOUR);
    }, 120000);
  };
  // Caught on the way down, before the tour can keep a key press to itself. Moving the pointer counts as being there.
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) addEventListener(event, wake, { passive: true, capture: true });
  wake();
}

tooltips();

// First visit: show round the page.
if (!saved("welcomed") && !location.search.includes("check")) {
  save("welcomed", "yes");
  tour(TOUR);
}
