// What is shown: the layers drawn on the canvas, their ranges and their colourbars.

import { cssGradient, MAP_NAMES, type MapName } from "../colourmaps";
import { blankLayer, COMPONENTS, defaultRange, fitValues, PRESETS, startingLayers, type Component, type Layer, BRIGHTNESS_BAR, MOST_LAYERS } from "../layers";
import { PARTICLE_FLOATS } from "../sim/gravity";
import { $, save, saved } from "../ui/dom";
import { glyph } from "../ui/glyphs";
import { layersPanel } from "../ui/layers";
import { compact, type Kind } from "../units";
import { app, PHONE } from "./state";
import { notice } from "./notices";
import { scene } from "./scenes";
import { togglePanel } from "./panels";
import { showPainting } from "./tools";
import { cellAt } from "./strokes";

// --- What is shown ---------------------------------------------------------

// A phone has no room to spare, so there the colourbar starts hidden.
let showColourbar = (saved("colourbar") ?? (PHONE ? "off" : "on")) !== "off";
/** The three layers a scene starts with, in the colour maps last chosen for them. */
function freshLayers(): Layer[] {
  const fresh = startingLayers();
  for (const layer of fresh) {
    const map = saved(`map.${layer.component}`) as MapName;
    if (MAP_NAMES.includes(map)) layer.map = map;
  }
  return fresh;
}
export const layers = freshLayers();
/** The first layer of a component, made if there is none. */
export function layerOf(component: Component): Layer {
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
export const gasInView = () => [...layers].reverse().find((each) => each.component === "gas" && each.visible && each.blend !== "brightness");
/** Components the current scene contains. */
export const present = new Set<Component>(["gas"]);
/** The unit a layer's range reads in. */
const layerUnit = (layer: Layer) => app.units.of((layer.property === "age" ? "time" : layer.property) as Kind, layer.range[1]);
const format = (value: number) => (Math.abs(value) >= 10 ? value.toFixed(0) : String(Number(value.toPrecision(2))));

export function resetRange(layer: Layer) {
  Object.assign(layer, defaultRange(scene(), layer.component, layer.property, app.faint, app.fast));
}

/** What a layer shows, cell by cell for gas and particle by particle otherwise, to fit its range to. */
async function valuesOf(layer: Layer): Promise<number[]> {
  const [state, particles] = await Promise.all([app.sim!.readState(), app.sim!.readParticles()]);
  const out: number[] = [];
  if (layer.component === "gas") {
    for (let k = 0; k < state.length; k += 4) {
      const [rho, mx, my, energy] = state.subarray(k, k + 4);
      const speed = Math.hypot(mx, my) / rho;
      out.push(layer.property === "density" ? rho : layer.property === "speed" ? speed : (app.physics.gas.gamma - 1) * (energy / rho - 0.5 * speed * speed));
    }
    return out;
  }
  const kind = layer.component === "dark matter" ? 1 : 0;
  // Density is the mass in each cell that holds any; the canvas smooths it a little more than this.
  const cells = new Map<number, number>();
  for (let p = 0; p < particles.length; p += PARTICLE_FLOATS) {
    if (!(particles[p + 4] > 0) || particles[p + 5] !== kind) continue;
    if (layer.property === "speed") out.push(Math.hypot(particles[p + 2], particles[p + 3]));
    else if (layer.property === "age") out.push(app.sim!.time - particles[p + 7]);
    else {
      const cell = cellAt([particles[p], particles[p + 1]]);
      cells.set(cell, (cells.get(cell) ?? 0) + particles[p + 4] * app.sim!.cellsPerUnit ** 2);
    }
  }
  return layer.property === "density" ? [...cells.values()] : out;
}

/** Fit a layer's range to what is in the box now; with nothing there it is left alone. */
async function fitRange(layer: Layer) {
  if (!app.sim || app.busy) return;
  app.busy = true;
  try {
    const found = fitValues(await valuesOf(layer), layer.log);
    if (found) layer.range = found;
  } finally {
    app.busy = false;
  }
}

/** Switch to a one-click view. Components the scene lacks stay hidden. */
export function applyPreset(index: number) {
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
  app.gasBefore = null;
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
export function showLayerState() {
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
  $("layers").hidden = !app.showLayers;
  $("toggle-layers").setAttribute("aria-pressed", String(app.showLayers));
}

function toggleColourbar() {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  showLayerState();
}

// A colourbar opens the layers panel, where its map and range are set.
$("colourbar").onclick = () => void (app.showLayers || togglePanel("layers"));

/** Make sure a component that has just been painted can be seen. */
export function reveal(component: Component) {
  present.add(component);
  if (layers.some((layer) => layer.component === component && layer.visible)) return;
  const layer = layerOf(component);
  layer.visible = true;
  resetRange(layer);
  // Stars the gas has just begun to make are few and far between: a narrower range lets them show over it.
  if (component === "stars" && layer.property === "density" && app.sim!.gravity.born > 0) layer.range = [app.faint, 50 * app.faint];
  showLayerState();
}
