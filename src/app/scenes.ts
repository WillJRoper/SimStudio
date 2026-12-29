/**
 * Starting a simulation: scenes, shared links, and the scale the box stands for.
 */

import { PRESETS } from "../layers";
import { GasSim, type Start } from "../sim/gas";
import { PLAIN, sound, tuned, type Physics, type Tuning } from "../sim/physics";
import { PARTICLE_FLOATS } from "../sim/gravity";
import { reseed, sample, SCENES } from "../sim/scenes";
import { PARTICLE_MASS } from "../tools";
import { $, saved } from "../ui/dom";
import { menu } from "../ui/menu";
import { edgesOf, soundEdges, wraps, type Edges } from "../edges";
import { SCALES, Units, type Scale } from "../units";
import { fit, gridFor } from "../view";
import { app, CELLS, canvas } from "./state";
import { applyPreset, present, showLayerState } from "./layers";
import { showEdgesState, showPhysicsState, showScaleState } from "./panels";
import { startLesson } from "./lessons";
import { applyPlayback, showCount, showTime } from "./playback";
import { options } from "./tools";
import { remember, showReadouts } from "./rewind";

/** What a shared link carries. A shared link names its scene after the #; otherwise it starts with an empty canvas. */
const linked = new URLSearchParams(location.hash.slice(1));

/** Scenes that have been renamed, so old links and saved files still find them. */
const RENAMED: Record<string, string> = { "star collapse": "cold star cluster", "holmberg flyby": "galaxy flyby", "halo merger": "galaxy merger" };

/**
 * Find a scene by its name, or by a name it used to have.
 *
 * @param name The name to look for.
 *
 * @returns The scene's place in `SCENES`, or -1 if there is none of that name.
 */
export const sceneNamed = (name: string | null) => SCENES.findIndex((s) => s.name === (RENAMED[name ?? ""] ?? name));

// Does the link name a scene we know? If not, we start with the blank canvas.
app.sceneIndex = sceneNamed(linked.get("scene")) >= 0 ? sceneNamed(linked.get("scene")) : sceneNamed("blank canvas");

// A link pasted into this tab changes only what is after the #: load it as a fresh visit would
addEventListener("hashchange", () => location.reload());

/** The scene on the canvas (for an opened file, the scene it began as). */
export const scene = () => SCENES[app.sceneIndex];

/**
 * Find one of the built-in scales by name.
 *
 * @param name The name to look for.
 *
 * @returns The scale, or undefined if there is none of that name.
 */
const scaleNamed = (name?: string) => SCALES.find((each) => each.name === name);

// What the box stands for: the scene's own scale, else the one the user last chose
app.ownScale = (() => {
  try {
    // A link's scale is for this visit; it does not replace the one kept from before
    const kept = JSON.parse(linked.get("scale") ?? saved("scale") ?? "null");

    // Is it a scale we can use? (A width and a mass, neither negative.)
    if (kept && Number.isFinite(kept.width) && Number.isFinite(kept.mass) && kept.width >= 0 && kept.mass >= 0) return { name: String(kept.name), width: kept.width, mass: kept.mass };
  } catch {
    // An unreadable preference is as good as none
  }

  // With nothing kept we start at the scale of a galaxy
  return scaleNamed("galaxy")!;
})();
app.scale = app.ownScale;
app.units = new Units(app.scale, 1);

/** A built-in scene comes with its scale; a blank canvas or an opened file leaves it to the user. */
export const scaleLocked = () => !!scene().scale && !app.opened;

/**
 * Take up a scale, and bring everything that shows a quantity in step with it.
 *
 * @param next The scale to take up.
 */
export function setScale(next: Scale) {
  // Take up the scale
  app.scale = next;
  app.units = new Units(app.scale, app.box.lx);

  // Everything that shows a quantity needs writing again
  showLayerState();
  showPhysicsState();
  showScaleState();
  showEdgesState();
  showTime();
  showCount();
  showReadouts();
}

/**
 * The physics a scene starts with.
 *
 * @returns The plain settings, with the scene's own laid over them.
 */
export const sceneSettings = (): Physics =>
  tuned(
    PLAIN,
    { starFormation: { starMass: PARTICLE_MASS }, gas: { gamma: scene().gamma }, gravity: { on: !!scene().gravity, strength: scene().gravity ?? 1 } },
    scene().physics ?? {},
  );

/** Physics settings carried in by a shared link, used once for the first scene loaded. */
let shared: Tuning = {};
/** Edges carried in by a shared link, used once likewise. */
let sharedEdges: Edges | null = null;

// Read what the link carries, keeping only what is sound
try {
  shared = sound(JSON.parse(linked.get("physics") ?? "{}"));
  sharedEdges = soundEdges(JSON.parse(linked.get("edges") ?? "null"));
} catch {
  // A mangled link just opens the scene as it comes
}

/**
 * Start the simulation from a gas state and particles, with these physics settings.
 *
 * @param start The gas, the particles and the edges to start from.
 * @param settings The physics settings to run with.
 */
export function begin(start: Start, settings: Physics) {
  // Were the bodies of the last scene drawn wide? (We need to know before the size changes.)
  const wide = app.sim!.bodySize > 1.5;

  // Hand the solver its start and its settings, and forget any slow going from before
  app.sim!.bodySize = scene().bodies ?? 0;
  app.sim!.setState(start);
  [app.lowFor, app.backFor, app.crawling] = [0, 0, false];
  app.physics = settings;
  app.sim!.setPhysics(app.physics);

  // There is always gas; what else is here we find from the particles
  present.clear();
  present.add("gas");
  const count = app.sim!.gravity.count;
  let mass = 0;
  let motion = 0;

  // Stars alone set how bright a particle is drawn, where there are any: one heavy body of
  // another kind would dim them all.
  let stars = 0;
  let starMass = 0;

  // Add up the mass and the motion, and note which kinds we have
  for (let k = 0; k < start.particles!.length; k += PARTICLE_FLOATS) {
    const p = start.particles!;
    mass += p[k + 4];
    if (p[k + 5] === 0) [stars, starMass] = [stars + 1, starMass + p[k + 4]];
    motion += p[k + 4] * (p[k + 2] ** 2 + p[k + 3] ** 2);
    present.add(p[k + 5] === 1 ? "dark matter" : "stars");
  }

  // A tenth of one typical particle per grid cell
  app.faint = 0.1 * (stars ? starMass / stars : count ? mass / count : PARTICLE_MASS) * app.sim!.cellsPerUnit ** 2;

  // Spread over a wide mark, a body is that much fainter at its middle
  if (app.sim!.bodySize > 1.5) app.faint *= 0.4 / app.sim!.bodySize ** 2;

  // In a scene of few bodies a painted star weighs as much as one of them, or it would be too
  // faint to see. (Coming away from such a scene, we go back to the usual particle.)
  if (app.sim!.bodySize > 1.5 && stars) options.grain = starMass / stars;
  else if (wide) options.grain = PARTICLE_MASS;

  // Twice as fast as the particles start out, or as their own gravity can make them
  app.fast = count ? 2 * Math.sqrt(motion / mass + (settings.gravity.on ? settings.gravity.strength : 0) * mass) || 2 : 2;
  showCount();

  // Painting starts afresh: the particle limit, the view and any stroke in progress
  app.sim!.limit = app.particleLimit;
  app.limitKept = false;
  app.moved = false;
  app.stroke = null;
  app.view = fit(canvas.clientWidth, canvas.clientHeight, app.box);
}

/** Put the current scene on the canvas from its start, clearing the tape and what was painted. */
export function loadScene() {
  // A new era: nothing read from the last scene belongs to this one
  app.era++;
  reseed();
  app.living = null;
  app.holes = 0;

  // A scene that is over in a moment starts slowed down
  app.speed = scene().speed ?? 1;
  applyPlayback();

  // The scene sets its own layers; the temperature brush, if in hand, takes its view again from
  // those.
  app.gasBefore = null;

  // The first frame played keeps the start on the tape
  app.lastKept = 0;

  // Clear the selection and the tape, and say which scene this is
  app.selection = null;
  app.moments = [];
  app.undone = [];
  app.opened = false;
  $("scene").textContent = `scene:${scene().name}`;

  // Do we have a graphics device yet? Without one there is nothing to start.
  if (app.gpu) {
    // A scene is built for the canvas as it is now: the box takes its shape
    const grid = gridFor(canvas.clientWidth, canvas.clientHeight, CELLS);

    // Has the grid changed shape? Then we need a new simulation to hold it.
    if (app.sim?.nx !== grid.nx || app.sim?.ny !== grid.ny) {
      app.sim?.destroy();
      app.sim = new GasSim(app.gpu, grid.nx, grid.ny, grid.cells);
      app.renderer!.setSim(app.sim);
    }

    // The edges are the scene's own, unless a link brought some (those are used the once)
    app.edges = sharedEdges ?? edgesOf(scene().open);
    sharedEdges = null;
    app.box = { ...grid.box, wrap: wraps(app.edges) };

    // The scale is the scene's own where it has one, else the visitor's
    app.scale = scaleNamed(scene().scale) ?? app.ownScale;
    app.units = new Units(app.scale, app.box.lx);

    // Ok, start it (with the link's physics over the scene's, also just the once)
    begin({ ...sample(scene(), grid.nx, grid.ny, grid.cells), edges: app.edges }, tuned(sceneSettings(), shared));
    shared = {};
  }

  // Show all a scene has to offer when it has more than gas
  applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);

  // Bring the panels and the clock in step with the new scene
  showPhysicsState();
  showScaleState();
  showEdgesState();
  showReadouts();
  showTime();

  // The readouts are drawn from the tape, and a new scene's is empty
  if (app.readoutsOpen) void remember();
}

/**
 * Switch to a scene and load it.
 *
 * TODO: cycling through scenes stands in for the preset gallery.
 *
 * @param index The scene's place in `SCENES`.
 */
export function pickScene(index: number) {
  app.sceneIndex = index;
  loadScene();
}

// The scene button lists the scenes; picking one leaves any lesson in progress
menu($("scene"), () => SCENES.map((each, i) => ({ label: each.name, checked: i === app.sceneIndex && !app.opened, run: () => (startLesson(null), pickScene(i)) })));

/** A clean sheet: the blank canvas, paused. */
export function newCanvas() {
  startLesson(null);
  app.playing = false;
  applyPlayback();
  pickScene(SCENES.findIndex((s) => s.name === "blank canvas"));
}
