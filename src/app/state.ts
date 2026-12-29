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

/**
 * Phone-sized windows get the phone layout (see style.css) and a lighter simulation.
 *
 * A small desktop window is not a phone: it has the power for the full grid.
 */
export const PHONE = Math.min(innerWidth, innerHeight) <= 640 && matchMedia("(pointer: coarse)").matches;

/** Grid cells along the longer side of the box. */
export const CELLS = PHONE ? 256 : 512;

/** The canvas the simulation is drawn on. */
export const canvas = $<HTMLCanvasElement>("canvas");

/** A point, on the canvas in CSS pixels or in the world. */
export type Point = [number, number];

/** A press on the canvas in progress, for the tools that work by dragging. */
export interface Stroke {
  /** Where painting has got to, in world coordinates that do not wrap. */
  from: Point;
  /** Where the pointer is now, on the canvas in CSS pixels. */
  at: Point;
  /** Where the pointer went down, on the canvas in CSS pixels. */
  down: Point;
  /** Where the pointer went down, in the world. */
  origin: Point;
  /** Where the pencil last laid particles; null until it has laid any. */
  placed: Point | null;
  /** The way the pointer has come, in world coordinates that do not wrap (the lasso's outline). */
  path: Point[];
  /** Settles once the mark the press left on the tape is in. */
  kept: Promise<void>;
  /** When the press began, by the page's clock. */
  since: number;
  /** Set once the stroke has painted anything. */
  painted?: boolean;
  /** Set once the pointer has lifted, while the stroke waits for its mark on the tape. */
  over?: boolean;
}

/** An edit undone and not yet redone: the moment before it, and the moment it was undone from. */
export interface Undone {
  /** The moment before the edit. */
  before: Moment;
  /** The moment the edit was undone from. */
  after: Moment;
  /** The moments the tape held from the edit on, put back when it is redone. */
  later: Moment[];
}

/** The gas layer as it was before the temperature brush was picked up. */
export interface GasBefore {
  /** The layer these were taken from. */
  layer: Layer;
  /** Whether it was shown. */
  visible: boolean;
  /** What it showed. */
  property: string;
  /** Whether its range was logarithmic. */
  log: boolean;
  /** The range it showed, lowest then highest. */
  range: [number, number];
}

/** Everything shared, as it stands before a scene is loaded. */
export const app = {
  // --- The simulation and how it is drawn ---

  /** The graphics device, once the page has one. */
  gpu: undefined as Gpu | undefined,
  /** What draws the layers on the canvas. */
  renderer: undefined as FieldRenderer | undefined,
  /** The simulation itself: the gas grid and the particles. */
  sim: undefined as GasSim | undefined,
  /** The size of the box in the solver's units, and whether it wraps. */
  box: { lx: 1, ly: 1 } as Box,
  /** What the edges of the box do. A scene sets them; the edges panel changes them. */
  edges: edgesOf() as Edges,
  /** The physics settings in force. */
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
  /** The scale in use: the scene's own where it has one, else the visitor's. */
  scale: SCALES[0] as Scale,
  /** Turns the solver's numbers into quantities at that scale. */
  units: new Units(SCALES[0], 1),
  /** Density of a thin scatter of the scene's particles: where their maps start to show. */
  faint: 1,
  /** A speed that counts as fast in the scene: where the speed maps top out. */
  fast: 1,

  // --- Particles ---

  /**
   * Most particles painting may reach before asking whether to go further.
   *
   * Measured on an Apple laptop GPU at 512 cells: 120 fps to 100,000, about 100
   * at 250,000, 86 at 500,000, and 17 at a million once they clump.
   */
  particleLimit: PHONE ? 65536 : 262144,
  /** Set once the user has said no to more particles, so they are not asked on every stroke. */
  limitKept: false,
  /** Particles still in the box at the last moment kept; those that left through an open edge are not counted. */
  living: null as number | null,
  /** Mass in black holes at the last moment kept. */
  holes: 0,

  // --- Playback ---

  /** Whether the simulation is running. */
  playing: false,
  /** How fast it is asked to run, as a multiple of the usual steps a second. */
  speed: 1,
  /** Readings of the clock in a row, about ten a second, that found the time step tiny, or found it recovered. */
  lowFor: 0,
  /** The same count for readings that found it recovered. */
  backFor: 0,
  /** Whether the time step is small enough to have been remarked on. */
  crawling: false,

  // --- The view and the pointer ---

  /** The part of the box on show: its centre and how far in we are zoomed. */
  view: { cx: 0.5, cy: 0.5, scale: 1 } as View,
  /** Set once the visitor has zoomed or panned; until then the view stays fully zoomed out. */
  moved: false,
  /** Where the pointer is over the canvas, in CSS pixels. */
  hover: null as Point | null,

  // --- Painting ---

  /** Which tool is in hand, as a place in the icon list. */
  activeTool: 0,
  /** What the tools paint with. */
  material: "gas" as Material | "black hole",
  /** The press on the canvas in progress, if there is one. */
  stroke: null as Stroke | null,
  /** The selected region's outline, in world coordinates that do not wrap; null when nothing is selected. */
  selection: null as Point[] | null,
  /** The gas layer as it was before the temperature brush took its view; null when the brush is down. */
  gasBefore: null as GasBefore | null,

  // --- The tape ---

  /** The moments kept so far, to rewind and undo back to. */
  moments: [] as Moment[],
  /** When the last moment was kept, by the page's clock. */
  lastKept: 0,
  /** Edits undone and not yet redone, the latest last. */
  undone: [] as Undone[],
  /** Counts scenes and files loaded: a moment read from the one before has no place on this one's tape. */
  era: 0,

  // --- Panels and the file menu ---

  /** Whether the layers panel is open. */
  showLayers: false,
  /** Whether the scale panel is open. */
  showScale: false,
  /** Whether the readouts panel is open. */
  readoutsOpen: false,
  /** Set by the file menu; the frame loop saves the picture straight after drawing, while the canvas still holds it. */
  wantPicture: false,
};
