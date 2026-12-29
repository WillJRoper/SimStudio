/**
 * The state the parts of the page share.
 *
 * Everything more than one module in `src/app/` needs to read or change lives
 * on `app`. State only one module cares about stays in that module. A few
 * fields get their real starting value from the module that owns them, as it
 * loads (the scene and scale come from the link, the view from the canvas).
 */

import { edgesOf, type Edges } from "../edges";
import type { Gpu } from "../gpu";
import type { Moment } from "../history";
import type { Layer } from "../layers";
import type { FieldRenderer } from "../render";
import type { GasSim } from "../sim/gas";
import { PLAIN, type Physics } from "../sim/physics";
import type { Material } from "../tools";
import { $ } from "../ui/dom";
import { SCALES, Units, type Scale } from "../units";
import type { Box, View } from "../view";

/** Phone-sized windows get the phone layout (see style.css) and a lighter simulation. */
// A small desktop window is not a phone: it has the power for the full grid.
export const PHONE = Math.min(innerWidth, innerHeight) <= 640 && matchMedia("(pointer: coarse)").matches;

/** Grid cells along the longer side of the box. */
export const CELLS = PHONE ? 256 : 512;

/** The canvas the simulation is drawn on. */
export const canvas = $<HTMLCanvasElement>("canvas");

/** A point, on the canvas in CSS pixels or in the world. */
export type Point = [number, number];

/** A press on the canvas in progress, for the tools that work by dragging. */
export interface Stroke {
  from: Point;
  at: Point;
  down: Point;
  origin: Point;
  placed: Point | null;
  path: Point[];
  kept: Promise<void>;
  since: number;
  painted?: boolean;
  over?: boolean;
}

/** An edit undone and not yet redone: the moment before it, and the moment it was undone from. */
export interface Undone {
  before: Moment;
  after: Moment;
  later: Moment[];
}

/** The gas layer as it was before the temperature brush was picked up. */
export interface GasBefore {
  layer: Layer;
  visible: boolean;
  property: string;
  log: boolean;
  range: [number, number];
}

/** Everything shared, as it stands before a scene is loaded. */
export const app = {
  // --- The simulation and how it is drawn ---

  gpu: undefined as Gpu | undefined,
  renderer: undefined as FieldRenderer | undefined,
  sim: undefined as GasSim | undefined,
  box: { lx: 1, ly: 1 } as Box,
  /** What the edges of the box do. A scene sets them; the edges panel changes them. */
  edges: edgesOf() as Edges,
  physics: PLAIN as Physics,
  /** Set while the simulation is being read back, when nothing may step or paint it. */
  busy: false,

  // --- The scene, and what the box stands for ---

  /** Which scene is on the canvas (set from the link as the scenes load). */
  sceneIndex: 0,
  /** Set while a simulation opened from a file is on the canvas, in place of a scene. */
  opened: false,
  /** The scale the visitor last chose, for scenes that have none of their own. */
  ownScale: SCALES[0] as Scale,
  scale: SCALES[0] as Scale,
  units: new Units(SCALES[0], 1),
  /** Density of a thin scatter of the scene's particles: where their maps start to show. */
  faint: 1,
  /** A speed that counts as fast in the scene: where the speed maps top out. */
  fast: 1,

  // --- Particles ---

  // Most particles painting may reach before asking whether to go further.
  // Measured on an Apple laptop GPU at 512 cells: 120 fps to 100,000, about 100
  // at 250,000, 86 at 500,000, and 17 at a million once they clump.
  particleLimit: PHONE ? 65536 : 262144,
  /** Set once the user has said no to more particles, so they are not asked on every stroke. */
  limitKept: false,
  /** Particles still in the box at the last moment kept; those that left through an open edge are not counted. */
  living: null as number | null,
  /** Mass in black holes at the last moment kept. */
  holes: 0,

  // --- Playback ---

  playing: false,
  speed: 1,
  /** Readings of the clock in a row, about ten a second, that found the time step tiny, or found it recovered. */
  lowFor: 0,
  backFor: 0,
  /** Whether the time step is small enough to have been remarked on. */
  crawling: false,

  // --- The view and the pointer ---

  view: { cx: 0.5, cy: 0.5, scale: 1 } as View,
  /** Set once the visitor has zoomed or panned; until then the view stays fully zoomed out. */
  moved: false,
  /** Where the pointer is over the canvas, in CSS pixels. */
  hover: null as Point | null,

  // --- Painting ---

  /** Which tool is in hand, as a place in the icon list. */
  activeTool: 0,
  material: "gas" as Material | "black hole",
  stroke: null as Stroke | null,
  /** The selected region's outline, in world coordinates that do not wrap; null when nothing is selected. */
  selection: null as Point[] | null,
  gasBefore: null as GasBefore | null,

  // --- The tape ---

  moments: [] as Moment[],
  /** When the last moment was kept, by the page's clock. */
  lastKept: 0,
  undone: [] as Undone[],
  /** Counts scenes and files loaded: a moment read from the one before has no place on this one's tape. */
  era: 0,

  // --- Panels and the file menu ---

  showLayers: false,
  showScale: false,
  readoutsOpen: false,
  /** Set by the file menu; the frame loop saves the picture straight after drawing, while the canvas still holds it. */
  wantPicture: false,
};
