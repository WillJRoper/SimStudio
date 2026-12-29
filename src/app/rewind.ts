/**
 * The rewind tape: keeping moments, going back to them, undo and redo, and the readouts drawn from
 * them.
 *
 * A moment is a whole copy of the simulation at one time. The tape holds a limited number of
 * them, kept as time runs and before every edit, and the readouts panel is drawn from the
 * latest.
 */

import { PARTICLE_FLOATS } from "../sim/gravity";
import { disc, merge } from "../edit";
import { spare, type Moment } from "../history";
import { extremes, held, phase, sums } from "../readouts";
import { $ } from "../ui/dom";
import { BINS, readoutsPanel } from "../ui/readouts";
import { wraps } from "../edges";
import { pan } from "../view";
import { app, PHONE, canvas } from "./state";
import { note, notice } from "./notices";
import { showEdgesState, togglePanel } from "./panels";
import { applyPlayback, showCount, showTime } from "./playback";
import { cell, world } from "./tools";

/** Whether the last moment kept held a star that formed from the gas. */
let starred = false;
/** The scene or file `starred` was last judged on: stars a file arrives with are not news. */
let starredIn = -1;

// --- Rewind ----------------------------------------------------------------

/** Moments the tape holds at most; each is a whole copy of the simulation. */
const KEEP = PHONE ? 24 : 48;
/** Seconds between moments kept while playing. */
export const KEEP_EVERY = 1;

/**
 * Copy the simulation as it is now.
 *
 * Nothing may step or paint it meanwhile.
 *
 * @param edit Whether to mark the copy as the moment before an edit.
 *
 * @returns A promise of the moment: the time, the gas, the particles, the edges and their sums.
 */
export async function capture(edit: boolean): Promise<Moment> {
  // The clock on the page runs a little behind the solver: it is read afresh, to go with the state
  // read next.
  await app.sim!.freshClock();
  const time = app.sim!.time;

  // Both reads are asked for at once, before anything painted next can slip in between them.
  const [state, read] = await Promise.all([app.sim!.readState(), app.sim!.readParticles()]);

  // Take our own copy of the particles, and of the edges as they are now
  const particles = read.slice();
  return { time, state, particles, edit, edges: structuredClone(app.edges), sums: sums(state, particles, cell() ** 2) };
}

/**
 * Keep the simulation as it is now on the tape.
 *
 * While we have the copy in hand we also merge black holes that touch, count the particles
 * still in the box and look out for the first star.
 *
 * @param edit Marks it as the moment before an edit.
 *
 * @returns A promise that resolves once the moment is on the tape (or has been turned away).
 */
export async function remember(edit = false) {
  // Nothing to do if there is no simulation, or it is already being read back
  if (!app.sim || app.busy) return;
  app.busy = true;
  try {
    // Copy the simulation. Has a new scene or file been loaded meanwhile? Then this moment has no
    // place here.
    const from = app.era;
    const moment = await capture(edit);
    if (from !== app.era) return;

    // Black holes whose reaches touch become one.
    // NOTE: looked for only when a moment is kept, a few times a second, so two flying past fast
    // can miss each other.
    const merged = app.physics.gravity.on ? merge(moment.particles.slice(), 2 * app.physics.blackHoles.reach * cell()) : null;
    if (merged) {
      app.sim.setParticles(merged);
      notice("merger", "two black holes merged");
    }

    // Carrying on from an earlier moment starts a new timeline: what came after it is forgotten.
    app.moments = app.moments.filter((each) => each.time <= moment.time);
    app.moments.push(moment);

    // Count the particles still in the box (one that has gone has no mass), and note the mass in
    // black holes
    app.living = 0;
    app.holes = moment.sums.holes;
    let made = false;
    for (let k = 4; k < moment.particles.length; k += PARTICLE_FLOATS) {
      if (moment.particles[k] <= 0) continue;
      app.living++;

      // A star with a birthday came from the gas.
      made ||= moment.particles[k + 1] === 0 && moment.particles[k + 3] > 0;
    }

    // Is this the first star we have seen form here? (not one the scene or file came with)
    if (made && !starred && starredIn === app.era) notice("star", "the first star has formed from the gas");
    starred = made;
    starredIn = app.era;
    showCount();

    // Is the tape full? Then drop the moment we can best spare.
    if (app.moments.length > KEEP) app.moments.splice(spare(app.moments.map((m) => m.time), moment.time, app.moments.map((m) => m.edit)), 1);

    // A new edit means what was undone can no longer be redone
    if (edit) app.undone = [];

    // Note when we kept this one, by the page's clock
    app.lastKept = performance.now();
  } finally {
    app.busy = false;
  }

  // Show the new moment on the tape and in the readouts
  showTape();
  showReadouts();
}

/** Draws the readouts panel from what it is handed. */
const drawReadouts = readoutsPanel($("readouts"));

/**
 * Gas forms stars only when it cannot hold itself up across this many cells; JEANS_CELLS in
 * gas_common.wgsl.
 */
const JEANS_CELLS = 4;

/**
 * Bring the readouts panel up to date, if it is open.
 *
 * @param last The moment to read from: the latest on the tape unless another is given.
 */
export function showReadouts(last = app.moments.at(-1)) {
  // Show or hide the panel, and say which on its button
  $("readouts").hidden = !app.readoutsOpen;
  $("toggle-readouts").setAttribute("aria-pressed", String(app.readoutsOpen));

  // Nothing to do if the panel is shut, or there is nothing to read from
  if (!app.readoutsOpen || !last || !app.sim) return;

  // What is under the cursor or in the selection is read from the latest moment kept, so while
  // playing it runs a little behind.
  // (the selection if we have one, else a small disc under the cursor unless a stroke is in
  // progress)
  const grid = { nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, wrap: wraps(app.edges) };
  const region = app.selection ?? (app.hover && !app.stroke ? disc(world(app.hover), 2 * cell()) : null);

  // Draw the lot: the history of the sums, the state of the gas, the spot in question and the lines
  // that mark where gas can form stars
  drawReadouts({
    history: app.moments.map((m) => ({ time: m.time, ...m.sums })),
    spread: phase(last.state, app.physics.gas.gamma, BINS),
    ...extremes(last.state, app.physics.gas.gamma),
    spot: region && { name: app.selection ? "in the selection" : "under the cursor", held: held(last.state, last.particles, grid, region, app.physics.gas.gamma), selected: !!app.selection },
    gravity: app.physics.gravity.on ? app.physics.gravity.strength : 0,
    dense: app.physics.starFormation.on ? app.physics.starFormation.dense : null,
    coldPer: app.physics.gravity.on ? (app.physics.gravity.strength * JEANS_CELLS) / (app.physics.gas.gamma * app.sim.cellsPerUnit) : 0,
    tell: (kind, value) => app.units.tell(kind, value),
  });
}

/** The timer of a reading under the cursor that is on its way, or 0 when none is. */
let probing = 0;

/** Read what is under the cursor again, a few times a second at most. */
export function probe() {
  // Nothing to do if the panel is shut, or a reading is already on its way
  if (!app.readoutsOpen || probing) return;

  // Read in a moment, so a stream of pointer moves makes only the one reading
  probing = setTimeout(() => {
    probing = 0;
    showReadouts();
  }, 120);
}

/** The readouts button: open or close the panel. */
$("toggle-readouts").onclick = () => {
  togglePanel("readouts");

  // Nothing kept yet, or nothing recent: take a moment now so there is something to show.
  if (app.readoutsOpen && !app.playing) void remember();
};

/**
 * Put the simulation back to a moment on the tape, and pause there.
 *
 * @param moment The moment to go back to.
 */
function rewind(moment: Moment) {
  // Nothing to do if there is no simulation, or it is being read back
  if (!app.sim || app.busy) return;

  // Pause, and call off any stroke
  app.playing = false;
  app.stroke = null;

  // The outline marks a place, and what was in it may not be there at another time.
  app.selection = null;

  // The edges go back too, if they were other than they are.
  if (JSON.stringify(moment.edges) !== JSON.stringify(app.edges)) {
    // Take the moment's edges, and wrap the box as they say
    app.edges = structuredClone(moment.edges);
    app.box = { ...app.box, wrap: wraps(app.edges) };

    // Different edges need the simulation set up afresh, with the physics put back on top
    app.sim.setState({ state: moment.state, particles: moment.particles, gamma: app.physics.gas.gamma, gravity: app.physics.gravity.strength, edges: app.edges });
    app.sim.setPhysics(app.physics);

    // Settle the view into the box as it now wraps, and show the edges in their panel
    app.view = pan(app.view, 0, 0, canvas.clientWidth, canvas.clientHeight, app.box);
    showEdgesState();
  }

  // Put the gas, the particles and the clock back
  app.sim.restore(moment.state, moment.particles, moment.time);

  // Bring everything that shows them up to date
  applyPlayback();
  showTime();
  showCount();
  showTape();
  showReadouts(moment);
}

/**
 * Undo: go back to the moment before the latest edit, keeping where we were so it can be redone.
 *
 * @returns A promise that resolves once we are back (or have found nothing to undo).
 */
export async function undo() {
  // Nothing to do if there is no simulation, or it is being read back
  if (!app.sim || app.busy) return;

  // Is there an edit behind us to go back over?
  const before = [...app.moments].reverse().find((moment) => moment.edit && moment.time <= app.sim!.time);
  if (!before) return note("nothing to undo");

  // Copy where we are now, for the redo. (a scene loaded meanwhile leaves nothing to undo)
  app.busy = true;
  const from = app.era;
  const after = await capture(false).finally(() => (app.busy = false));
  if (from !== app.era) return;

  // What the tape held after the edit comes back with a redo.
  app.undone.push({ before, after, later: app.moments.filter((moment) => moment !== before && moment.time >= before.time) });

  // Go back, and take the edit's mark and all that followed it off the tape
  rewind(before);
  app.moments = app.moments.filter((moment) => moment !== before && moment.time <= before.time);
  showTape();
}

/** Redo: return to where the last undo was made from, with its edit back on the tape. */
export function redo() {
  // Nothing to do if there is no simulation, or it is being read back
  if (!app.sim || app.busy) return;

  // Is there an undo to take back?
  const last = app.undone.pop();
  if (!last) return note("nothing to redo");

  // Put the edit's mark and what followed it back on the tape, and go to where we were
  app.moments.push(last.before, ...last.later);
  rewind(last.after);
}

// The undo and redo buttons do as the keys do
$("undo").onclick = () => void undo();
$("redo").onclick = redo;

/** The mark on the tape made for each moment. */
const marks = new WeakMap<Moment, HTMLButtonElement>();

/** The head of the tape, which sits where the simulation is now. */
const tapeHead = document.createElement("i");

/**
 * Draw the tape: a mark for each moment along the time it covers, edits taller, and where the
 * simulation is now.
 */
export function showTape() {
  // What stretch of time does the tape cover? From the first moment to now, or to the newest moment
  // if we are behind it.
  const now = app.sim?.time ?? 0;
  const [first, last] = [app.moments[0]?.time ?? 0, Math.max(now, app.moments.at(-1)?.time ?? 0)];

  /**
   * How far along the tape a time sits.
   *
   * @param time The time, in the solver's units.
   *
   * @returns The distance along as a CSS percentage (the far end when the tape covers no time).
   */
  const along = (time: number) => `${last > first ? (100 * (time - first)) / (last - first) : 100}%`;

  // Get the mark of every moment, placed along the tape
  const shown = app.moments.map((moment) => {
    // Marks are kept from one drawing to the next, so a click on one is never lost.
    let mark = marks.get(moment);

    // Don't have one yet? Make it: a button that goes back to its moment.
    if (!mark) {
      mark = document.createElement("button");
      mark.className = moment.edit ? "mark edit" : "mark";
      mark.title = `Go back to t = ${app.units.tell("time", moment.time, 3)}${moment.edit ? ", before an edit" : ""}`;
      mark.onclick = () => rewind(moment);
      marks.set(moment, mark);
    }
    mark.style.left = along(moment.time);
    return mark;
  });

  // Place the head where we are now
  tapeHead.style.left = along(now);
  const tape = $("tape");

  // Behind the newest moment kept, this is a replay of what was already seen.
  tape.classList.toggle("back", now < (app.moments.at(-1)?.time ?? 0));

  // Only touch the page if the marks have changed
  if (tape.children.length !== shown.length + 1 || shown.some((mark, i) => tape.children[i] !== mark)) tape.replaceChildren(...shown, tapeHead);

  // Undo needs an edit on the tape, and redo something undone
  $<HTMLButtonElement>("undo").disabled = !app.moments.some((moment) => moment.edit);
  $<HTMLButtonElement>("redo").disabled = app.undone.length === 0;
}
