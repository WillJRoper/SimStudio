/**
 * What the canvas shows: one layer per component, each with its own property,
 * colour map and range. Layers are blended in the order listed here.
 */
import type { MapName } from "./colourmaps";
import type { FieldName, Scene } from "./sim/scenes";

export const COMPONENTS = ["gas", "dark matter", "stars"] as const;
export type Component = (typeof COMPONENTS)[number];

/** Properties each component can show, in the order the shader numbers them. */
export const PROPERTIES: Record<Component, string[]> = {
  gas: ["density", "temperature", "speed"],
  "dark matter": ["density", "speed"],
  stars: ["density", "speed"],
};

export interface Layer {
  visible: boolean;
  property: string;
  map: MapName;
  log: boolean;
  range: [number, number];
}

export type Layers = Record<Component, Layer>;

/** One-click views. A component not named is hidden. */
export const PRESETS: { name: string; show: Partial<Record<Component, string>> }[] = [
  { name: "gas density", show: { gas: "density" } },
  { name: "gas temperature", show: { gas: "temperature" } },
  { name: "stars", show: { stars: "density" } },
  { name: "everything", show: { gas: "density", "dark matter": "density", stars: "density" } },
];

/** Starting scale and range for a property. Gas ranges come from the scene. */
export function defaultRange(scene: Scene, component: Component, property: string): Pick<Layer, "log" | "range"> {
  if (component === "gas") {
    return { log: property === "density" && scene.logDensity === true, range: [...scene.ranges[property as FieldName]] };
  }
  // ponytail: fixed ranges for particles; fit them to the data if they turn out to suit few scenes.
  return property === "density" ? { log: true, range: [1, 1000] } : { log: false, range: [0, 2] };
}

export function startingLayers(): Layers {
  const layer = (map: MapName): Layer => ({ visible: false, property: "density", map, log: false, range: [0, 1] });
  return { gas: layer("viridis"), "dark matter": layer("mint"), stars: layer("ember") };
}
