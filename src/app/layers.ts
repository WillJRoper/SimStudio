/**
 * What is shown: the layers drawn on the canvas, their ranges and their colourbars.
 */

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

/**
 * Whether the colourbars are on show.
 *
 * A phone has no room to spare, so there the colourbar starts hidden.
 */
let showColourbar = (saved("colourbar") ?? (PHONE ? "off" : "on")) !== "off";

/**
 * The three layers a scene starts with, in the colour maps last chosen for them.
 *
 * @returns The fresh layers.
 */
function freshLayers(): Layer[] {
  const fresh = startingLayers();

  // Did the visitor choose a colour map for this component before? Use it again.
  for (const layer of fresh) {
    const map = saved(`map.${layer.component}`) as MapName;
    if (MAP_NAMES.includes(map)) layer.map = map;
  }
  return fresh;
}

/** The layers drawn on the canvas, bottom first. */
export const layers = freshLayers();

/**
 * The first layer of a component, made if there is none.
 *
 * @param component The component wanted.
 *
 * @returns Its layer.
 */
export function layerOf(component: Component): Layer {
  // Do we have one already?
  let layer = layers.find((each) => each.component === component);
  if (layer) return layer;

  // Ok, we need a new one
  layer = blankLayer(component);

  // A full list makes room by giving up a layer that is switched off; with none to give, the
  // new one goes unshown.
  const spare = layers.findIndex((each) => !each.visible);
  if (layers.length < MOST_LAYERS) layers.push(layer);
  else if (spare >= 0) layers[spare] = layer;
  return layer;
}

/** The gas layer the eye is on: the topmost one shown in colour. */
export const gasInView = () => [...layers].reverse().find((each) => each.component === "gas" && each.visible && each.blend !== "brightness");

/** Components the current scene contains. */
export const present = new Set<Component>(["gas"]);

/**
 * The unit a layer's range reads in.
 *
 * @param layer The layer.
 *
 * @returns The unit's label and how many of it make one of the solver's.
 */
const layerUnit = (layer: Layer) => app.units.of((layer.property === "age" ? "time" : layer.property) as Kind, layer.range[1]);

/**
 * Write a bare number for a colourbar tick: whole from ten up, two figures below.
 *
 * @param value The number.
 *
 * @returns The number as text.
 */
const format = (value: number) => (Math.abs(value) >= 10 ? value.toFixed(0) : String(Number(value.toPrecision(2))));

/**
 * Put a layer's range back to the scene's own for what the layer shows.
 *
 * @param layer The layer to reset (it is changed in place).
 */
export function resetRange(layer: Layer) {
  Object.assign(layer, defaultRange(scene(), layer.component, layer.property, app.faint, app.fast));
}

/**
 * What a layer shows, cell by cell for gas and particle by particle otherwise, to fit its range to.
 *
 * @param layer The layer whose values are wanted.
 *
 * @returns A promise of the values, in the solver's units.
 */
async function valuesOf(layer: Layer): Promise<number[]> {
  // Read the gas and the particles back from the GPU
  const [state, particles] = await Promise.all([app.sim!.readState(), app.sim!.readParticles()]);
  const out: number[] = [];

  // Is it a gas layer? Then there is one value a cell.
  if (layer.component === "gas") {
    for (let k = 0; k < state.length; k += 4) {
      // Unpack the cell and get the gas speed from its momentum
      const [rho, mx, my, energy] = state.subarray(k, k + 4);
      const speed = Math.hypot(mx, my) / rho;

      // Density, speed, or else temperature (the heat left once the motion is taken off)
      out.push(layer.property === "density" ? rho : layer.property === "speed" ? speed : (app.physics.gas.gamma - 1) * (energy / rho - 0.5 * speed * speed));
    }
    return out;
  }

  // Otherwise we want the particles of the layer's kind
  const kind = layer.component === "dark matter" ? 1 : 0;

  // Density is the mass in each cell that holds any; the canvas smooths it a little more than this
  const cells = new Map<number, number>();
  for (let p = 0; p < particles.length; p += PARTICLE_FLOATS) {
    // An empty slot, or the wrong kind? Skip it.
    if (!(particles[p + 4] > 0) || particles[p + 5] !== kind) continue;

    // Speed and age are read straight off the particle; for density we add its mass to its cell
    if (layer.property === "speed") out.push(Math.hypot(particles[p + 2], particles[p + 3]));
    else if (layer.property === "age") out.push(app.sim!.time - particles[p + 7]);
    else {
      const cell = cellAt([particles[p], particles[p + 1]]);
      cells.set(cell, (cells.get(cell) ?? 0) + particles[p + 4] * app.sim!.cellsPerUnit ** 2);
    }
  }
  return layer.property === "density" ? [...cells.values()] : out;
}

/**
 * Fit a layer's range to what is in the box now.
 *
 * With nothing there it is left alone.
 *
 * @param layer The layer to fit (it is changed in place).
 */
async function fitRange(layer: Layer) {
  // Nothing to do if there is no simulation, or it is being read already
  if (!app.sim || app.busy) return;

  // Hold everything else off while we read the values back
  app.busy = true;
  try {
    const found = fitValues(await valuesOf(layer), layer.log);
    if (found) layer.range = found;
  } finally {
    app.busy = false;
  }
}

/**
 * Switch to a one-click view.
 *
 * Components the scene lacks stay hidden.
 *
 * @param index Which preset, as a place in `PRESETS`.
 */
export function applyPreset(index: number) {
  // A scene starts from the three plain layers, whatever was added to the last one
  layers.splice(0, layers.length, ...freshLayers());

  // Show what the preset asks for of each component we have, at the scene's own range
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
  // Forget the colour maps chosen before, and what the temperature brush set aside
  for (const component of COMPONENTS) save(`map.${component}`, blankLayer(component).map);
  app.gasBefore = null;

  // Show all there is when there is more than gas
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);

  // The temperature brush, if in hand, takes its view again
  showPainting();
  showLayerState();
}

// Whether the colourbars show is set in the layers panel too, with the rest of what is drawn
const barSwitch = document.createElement("button");
barSwitch.className = "switch";
barSwitch.setAttribute("role", "switch");
barSwitch.setAttribute("aria-label", "colourbars");
barSwitch.onclick = () => toggleColourbar();

// The switch sits in a row of its own, beside its name
const barRow = document.createElement("div");
barRow.className = "part bar-switch";
barRow.append(Object.assign(document.createElement("span"), { textContent: "colourbars" }), barSwitch);

/** Bring the cards in the layers panel in step with `layers`. */
const showLayerRows = layersPanel($("layers"), layers, { resetRange, fit: fitRange, changed: () => showLayerState(), unit: layerUnit, restore: restoreLayers, refused: (why) => notice("held", why), full: () => notice("layers", "six layers is the most: remove one to add another") }, barRow);

/** Bring every control and the colourbars in step with `layers`. */
export function showLayerState() {
  // Remember the colour map of each component's first layer, for the next scene
  for (const component of COMPONENTS) {
    const first = layers.find((layer) => layer.component === component);
    if (first) save(`map.${component}`, first.map);
  }
  showLayerRows();

  // One colourbar per visible layer.
  // Top layer first, as the panel lists them.
  const bars = layers.filter((layer) => layer.visible).slice(0, MOST_LAYERS).reverse().map((layer) => {
    // Unpack the layer and get the unit its range reads in
    const { component, property, map, log, range, blend } = layer;
    const [lo, hi] = range;
    const { label, per } = layerUnit(layer);

    /**
     * Write a tick's value, in the layer's unit where it has one.
     *
     * @param value The value in the solver's units.
     *
     * @returns The value as text.
     */
    const tick = (value: number) => (label ? compact(value * per) : format(value));

    // Three ticks: the two ends and the middle (the middle in the log where the range is)
    const ticks = [0, 1, 2].map((k) => `<span>${tick(log ? lo * (hi / lo) ** (k / 2) : lo + ((hi - lo) * k) / 2)}</span>`);
    return `<div class="colourbar-item">
      <div class="colourbar-name">${glyph(component)}<span>${blend === "brightness" ? "brightness: " : ""}${component} ${property}${label ? ` (${label})` : ""}</span></div>
      <div class="colourbar-bar" style="background:${blend === "brightness" ? BRIGHTNESS_BAR : cssGradient(map)}"></div>
      <div class="colourbar-ticks">${ticks.join("")}</div>
    </div>`;
  });

  // Put the bars up (if they are wanted and there are any) and set their switch to match
  $("colourbar").innerHTML = bars.join("");
  $("colourbar").hidden = !showColourbar || bars.length === 0;
  barSwitch.textContent = showColourbar ? "on" : "off";
  barSwitch.setAttribute("aria-checked", String(showColourbar));

  // The painting controls follow the layers, and so does the panel's own button
  showPainting();
  $("layers").hidden = !app.showLayers;
  $("toggle-layers").setAttribute("aria-pressed", String(app.showLayers));
}

/** Show the colourbars if they are hidden, or hide them, and remember the choice. */
function toggleColourbar() {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  showLayerState();
}

// A colourbar opens the layers panel, where its map and range are set
$("colourbar").onclick = () => void (app.showLayers || togglePanel("layers"));

/**
 * Make sure a component that has just been painted can be seen.
 *
 * @param component The component to bring up.
 */
export function reveal(component: Component) {
  // Nothing to do if a layer is showing it already
  present.add(component);
  if (layers.some((layer) => layer.component === component && layer.visible)) return;

  // Switch its layer on, at the scene's own range
  const layer = layerOf(component);
  layer.visible = true;
  resetRange(layer);

  // Stars the gas has just begun to make are few and far between: a narrower range lets them
  // show over it.
  if (component === "stars" && layer.property === "density" && app.sim!.gravity.born > 0) layer.range = [app.faint, 50 * app.faint];
  showLayerState();
}
