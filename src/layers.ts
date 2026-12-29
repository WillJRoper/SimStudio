/**
 * What the canvas shows: a list of layers, each one property of one component
 * through its own colour map and range. They are drawn in list order, the
 * first at the bottom.
 */
import type { MapName } from "./colourmaps";
import type { FieldName, Scene } from "./sim/scenes";

/** What a layer can show, in the order the layers start in. */
export const COMPONENTS = ["gas", "dark matter", "stars"] as const;
/** One of the things a layer can show. */
export type Component = (typeof COMPONENTS)[number];

/** Properties each component can show, in the order the shader numbers them. */
export const PROPERTIES: Record<Component, string[]> = {
  gas: ["density", "temperature", "speed"],
  "dark matter": ["density", "speed"],
  stars: ["density", "speed", "age"],
};

// The most layers the shader draws.
export const MOST_LAYERS = 6;

/** How a layer is put on those beneath it, in the order the shader numbers them. */
export const BLENDS = ["over", "add", "multiply", "brightness"] as const;
/** One of the ways of putting a layer on those beneath it. */
export type Blend = (typeof BLENDS)[number];
/** What each blend does, for the panel. */
export const BLEND_SAYS: Record<Blend, string> = {
  over: "covers what is beneath, as far as its opacity",
  add: "adds its colours to those beneath, like light",
  multiply: "darkens what is beneath, like ink",
  brightness: "sets how bright the layers beneath are, low in its range to high, and adds no colour of its own",
};
/** The bar of a layer that only sets brightness. */
export const BRIGHTNESS_BAR = "linear-gradient(to right, #000, #fff)";

/** One layer of the picture: a property of a component, and how it is coloured and laid on. */
export interface Layer {
  /** What the layer shows. */
  component: Component;
  /** Whether it is drawn. */
  visible: boolean;
  /** Which of the component's properties it shows. */
  property: string;
  /** The colour map it goes through. */
  map: MapName;
  /** Whether the range is logarithmic. */
  log: boolean;
  /** The values at the bottom and the top of the colour map. */
  range: [number, number];
  /** How strongly it covers what lies beneath, from 0 to 1. */
  opacity: number;
  /** How it is put on the layers beneath. */
  blend: Blend;
}

/** The layers, bottom first. */
export type Layers = Layer[];

/** One-click views. A component not named is hidden. */
export const PRESETS: { name: string; show: Partial<Record<Component, string>> }[] = [
  { name: "gas density", show: { gas: "density" } },
  { name: "gas temperature", show: { gas: "temperature" } },
  { name: "stars", show: { stars: "density" } },
  { name: "everything", show: { gas: "density", "dark matter": "density", stars: "density" } },
];

/**
 * Starting scale and range for a property.
 *
 * Gas ranges come from the scene. Particle ranges come from the particles:
 * densities start at `faint`, the density of a thin scatter of them, and
 * speeds run up to `fast`. Ages run from newly formed to half a unit of time.
 *
 * @param scene The scene, for the gas ranges.
 * @param component What the layer shows.
 * @param property Which of the component's properties it shows.
 * @param faint The density of a thin scatter of particles.
 * @param fast The top of the range for particle speeds.
 *
 * @returns Whether the range is logarithmic, and the range.
 */
export function defaultRange(scene: Scene, component: Component, property: string, faint: number, fast: number): Pick<Layer, "log" | "range"> {
  // Gas? Then the scene knows what suits it
  if (component === "gas") {
    return { log: property === "density" && scene.logDensity === true, range: [...scene.ranges[property as FieldName]] };
  }

  // Ages run from newly formed to half a unit of time
  if (property === "age") return { log: false, range: [0, 0.5] };

  // Density or speed? Densities span three decades up from a thin scatter
  return property === "density" ? { log: true, range: [faint, 1000 * faint] } : { log: false, range: [0, fast] };
}

/** The colour map each component starts with. */
const HOUSE_MAP: Record<Component, MapName> = { gas: "viridis", "dark matter": "mint", stars: "ember" };

/**
 * A hidden layer showing a component's density.
 *
 * @param component What the layer shows.
 *
 * @returns The new layer.
 */
export const blankLayer = (component: Component): Layer => ({ component, visible: false, property: "density", map: HOUSE_MAP[component], log: false, range: [0, 1], opacity: 1, blend: "over" });

/** One layer per component: gas at the bottom, stars on top. */
export const startingLayers = (): Layers => COMPONENTS.map(blankLayer);

/**
 * A range that takes in nearly all of `values`.
 *
 * It runs from the 2nd to the 99.8th percentile, so a few stray cells do not
 * flatten the rest. A logarithmic range leaves out what is not above zero.
 *
 * @param values The values to fit.
 * @param log Whether the range is logarithmic.
 *
 * @returns The range, or null when there is nothing to fit.
 */
export function fitValues(values: ArrayLike<number>, log: boolean): [number, number] | null {
  // Keep only what can be shown, in order
  const sound = Array.from(values).filter((value) => Number.isFinite(value) && (!log || value > 0)).sort((a, b) => a - b);

  // Nothing to do if nothing is left
  if (!sound.length) return null;

  /**
   * The value a given share of the way up the sorted list.
   *
   * @param share How far up, from 0 to 1.
   *
   * @returns The value there.
   */
  const at = (share: number) => sound[Math.min(sound.length - 1, Math.floor(share * sound.length))];
  const [lo, hi] = [at(0.02), at(0.998)];

  // Everything the same: a range needs some width.
  if (hi > lo) return [lo, hi];
  return log ? [lo / 2, lo * 2] : [lo - 0.5 * Math.abs(lo || 1), lo + 0.5 * Math.abs(lo || 1)];
}
