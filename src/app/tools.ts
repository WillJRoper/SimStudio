// The tool column: the tool grid, the materials and the options of the tool in hand.

import icons from "../../design/icons.json";
import { MATERIALS, PARTICLE_MASS, STAMPS, type Material, type Stamp } from "../tools";
import { $, keyed } from "../ui/dom";
import { glyph } from "../ui/glyphs";
import { logSlider } from "../ui/slider";
import { type Kind } from "../units";
import { screenToWorld } from "../view";
import { app, canvas, type Point } from "./state";
import { gasInView, layerOf, layers, resetRange, showLayerState } from "./layers";
import { REGION_TOOLS, reach } from "./strokes";

// --- Tools -----------------------------------------------------------------

/** The key that picks each tool. */
export const KEYS: Record<string, string> = {
  Pencil: "p", Spray: "s", Bucket: "b", Eraser: "e", Eyedropper: "i", Stamp: "t", Lasso: "l", "Box select": "x",
  Move: "m", Velocity: "v", Spin: "r", Temperature: "h", Stir: "w", Explode: "k",
};
app.activeTool = icons.findIndex((icon) => icon.name === "Spray");
export const tool = () => icons[app.activeTool].name;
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
    app.activeTool = i;
    showPainting();
  };
  toolGrid.append(button);
});

// --- Painting --------------------------------------------------------------

/** A black hole is one heavy sink, placed with a click rather than painted. */
const SWATCHES = [...MATERIALS, "black hole"] as const;
// The starting temperature is cool enough that painted gas neither bursts apart nor drops straight in.
export const options = { size: 8, density: 3, temperature: 0.05, mass: 0.02, grain: PARTICLE_MASS, push: 1, power: 1, warmth: 20, width: 1.5, stamp: "disc galaxy" as Stamp };
// Gas and particles are worth painting at very different densities, so each
// material remembers its own and `options.density` follows the one in hand.
export const densities: Record<Material, number> = { gas: 3, stars: 100, "dark matter": 100 };
const STAMP_MATERIAL: Record<Stamp, Material> = { "gas cloud": "gas", "star cluster": "stars", "disc galaxy": "stars", "dark halo": "dark matter" };
export const painted = (): Material => (tool() === "Stamp" ? STAMP_MATERIAL[options.stamp] : app.material === "black hole" ? "stars" : app.material);
export const placingHole = () => app.material === "black hole" && ["Pencil", "Spray", "Bucket"].includes(tool());

export const world = (p: Point) => screenToWorld(app.view, p[0], p[1], canvas.clientWidth, canvas.clientHeight, app.box);
export const cell = () => 1 / app.sim!.cellsPerUnit;
const gasPainted = () => painted() === "gas";

// Sliders run on a log scale between their ends.
// `kind` is the quantity a setting is, when it has units; `hard` is how far a typed value may go.
export const SLIDERS: { key: "size" | "density" | "temperature" | "mass" | "grain" | "push" | "power" | "warmth" | "width"; label: string; min: number; max: number; hard: readonly [number, number]; kind?: Kind; tools: string[] }[] = [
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
export const choices = { removes: "everything" as (typeof REMOVES)[number], turns: "anticlockwise" as (typeof TURNS)[number], edge: "soft" as (typeof EDGES)[number] };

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
      app.material = name;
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
          if (!kind || !app.sim) return { label: slider.key === "push" || slider.key === "power" ? "×" : "", per: 1 };
          // A size is kept in cells, and reads as a length once there are real units.
          const each = kind !== "length" ? 1 : slider.key === "width" ? cell() : reach() / options.size;
          const { label, per } = app.units.of(kind, each * Math.sqrt(slider.min * slider.max));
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
        else if (slider.key === "size" && REGION_TOOLS.includes(tool())) shown &&= !app.selection;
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
  choice("edge", EDGES, () => ["Temperature", "Stir"].includes(tool()) || (["Pencil", "Spray"].includes(tool()) && app.material === "gas"));
}

/** One line on what the tool in hand does with the material in hand. */
function hint(): string {
  const what = placingHole() ? "a black hole" : app.material;
  const where = app.selection ? "the selection" : "all that is inside the ring";
  switch (tool()) {
    case "Pencil":
      return placingHole() ? "click to place a black hole" : app.material === "gas" ? "draw a line of gas as wide as the ring" : `draw a line of ${app.material} particles as wide as the ring`;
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
export function showPainting() {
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
  [...toolGrid.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === app.activeTool)));
  const usesMaterial = ["Pencil", "Spray", "Bucket"].includes(tool());
  const swatches = $("materials");
  [...swatches.querySelectorAll<HTMLButtonElement>(".swatch")].forEach((swatch, i) => {
    // Tools that do not paint a material show which one they would, greyed out.
    swatch.disabled = !usesMaterial;
    swatch.setAttribute("aria-checked", String(SWATCHES[i] === (tool() === "Stamp" ? STAMP_MATERIAL[options.stamp] : app.material)));
  });
  $("tool-name").textContent = tool().toLowerCase();
  $("tool-hint").textContent = hint();
  optionRows.forEach((row) => row.show());
  canvas.classList.add("paint");
}

/** With the temperature brush in hand the canvas shows gas temperature, so its work can be seen; afterwards it shows what it did before. */
function watchTemperature() {
  if (tool() === "Temperature" && !app.gasBefore) {
    // The layer being looked at is the one that changes, not one lying under it or one only setting brightness.
    const gas = gasInView() ?? layerOf("gas");
    app.gasBefore = { layer: gas, visible: gas.visible, property: gas.property, log: gas.log, range: [...gas.range] };
    Object.assign(gas, { visible: true, property: "temperature" });
    resetRange(gas);
    showLayerState();
  } else if (tool() !== "Temperature" && app.gasBefore) {
    const { layer, ...before } = app.gasBefore;
    // Unless the layer has been removed since.
    if (layers.includes(layer)) Object.assign(layer, before);
    app.gasBefore = null;
    showLayerState();
  }
}
