// The rewind tape: keeping moments, going back to them, undo and redo, and the readouts drawn from them.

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

let starred = false;
/** The scene or file `starred` was last judged on: stars a file arrives with are not news. */
let starredIn = -1;

// --- Rewind ----------------------------------------------------------------

/** Moments the tape holds at most; each is a whole copy of the simulation. */
const KEEP = PHONE ? 24 : 48;
/** Seconds between moments kept while playing. */
export const KEEP_EVERY = 1;

/** Copy the simulation as it is now. Nothing may step or paint it meanwhile. */
export async function capture(edit: boolean): Promise<Moment> {
  // The clock on the page runs a little behind the solver: it is read afresh, to go with the state read next.
  await app.sim!.freshClock();
  const time = app.sim!.time;
  // Both reads are asked for at once, before anything painted next can slip in between them.
  const [state, read] = await Promise.all([app.sim!.readState(), app.sim!.readParticles()]);
  const particles = read.slice();
  return { time, state, particles, edit, edges: structuredClone(app.edges), sums: sums(state, particles, cell() ** 2) };
}

/** Keep the simulation as it is now on the tape. `edit` marks it as the moment before an edit. */
export async function remember(edit = false) {
  if (!app.sim || app.busy) return;
  app.busy = true;
  try {
    const from = app.era;
    const moment = await capture(edit);
    if (from !== app.era) return;
    // Black holes whose reaches touch become one.
    // ponytail: looked for only when a moment is kept, a few times a second, so two flying past fast can miss each other.
    const merged = app.physics.gravity.on ? merge(moment.particles.slice(), 2 * app.physics.blackHoles.reach * cell()) : null;
    if (merged) {
      app.sim.setParticles(merged);
      notice("merger", "two black holes merged");
    }
    // Carrying on from an earlier moment starts a new timeline: what came after it is forgotten.
    app.moments = app.moments.filter((each) => each.time <= moment.time);
    app.moments.push(moment);
    app.living = 0;
    app.holes = moment.sums.holes;
    let made = false;
    for (let k = 4; k < moment.particles.length; k += PARTICLE_FLOATS) {
      if (moment.particles[k] <= 0) continue;
      app.living++;
      // A star with a birthday came from the gas.
      made ||= moment.particles[k + 1] === 0 && moment.particles[k + 3] > 0;
    }
    if (made && !starred && starredIn === app.era) notice("star", "the first star has formed from the gas");
    starred = made;
    starredIn = app.era;
    showCount();
    if (app.moments.length > KEEP) app.moments.splice(spare(app.moments.map((m) => m.time), moment.time, app.moments.map((m) => m.edit)), 1);
    if (edit) app.undone = [];
    app.lastKept = performance.now();
  } finally {
    app.busy = false;
  }
  showTape();
  showReadouts();
}

const drawReadouts = readoutsPanel($("readouts"));
// Gas forms stars only when it cannot hold itself up across this many cells; JEANS_CELLS in gas_common.wgsl.
const JEANS_CELLS = 4;
export function showReadouts(last = app.moments.at(-1)) {
  $("readouts").hidden = !app.readoutsOpen;
  $("toggle-readouts").setAttribute("aria-pressed", String(app.readoutsOpen));
  if (!app.readoutsOpen || !last || !app.sim) return;
  // What is under the cursor or in the selection is read from the latest moment kept, so while playing it runs a little behind.
  const grid = { nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, wrap: wraps(app.edges) };
  const region = app.selection ?? (app.hover && !app.stroke ? disc(world(app.hover), 2 * cell()) : null);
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
let probing = 0;
/** Read what is under the cursor again, a few times a second at most. */
export function probe() {
  if (!app.readoutsOpen || probing) return;
  probing = setTimeout(() => {
    probing = 0;
    showReadouts();
  }, 120);
}
$("toggle-readouts").onclick = () => {
  togglePanel("readouts");
  // Nothing kept yet, or nothing recent: take a moment now so there is something to show.
  if (app.readoutsOpen && !app.playing) void remember();
};

/** Put the simulation back to a moment on the tape, and pause there. */
function rewind(moment: Moment) {
  if (!app.sim || app.busy) return;
  app.playing = false;
  app.stroke = null;
  // The outline marks a place, and what was in it may not be there at another time.
  app.selection = null;
  // The edges go back too, if they were other than they are.
  if (JSON.stringify(moment.edges) !== JSON.stringify(app.edges)) {
    app.edges = structuredClone(moment.edges);
    app.box = { ...app.box, wrap: wraps(app.edges) };
    app.sim.setState({ state: moment.state, particles: moment.particles, gamma: app.physics.gas.gamma, gravity: app.physics.gravity.strength, edges: app.edges });
    app.sim.setPhysics(app.physics);
    app.view = pan(app.view, 0, 0, canvas.clientWidth, canvas.clientHeight, app.box);
    showEdgesState();
  }
  app.sim.restore(moment.state, moment.particles, moment.time);
  applyPlayback();
  showTime();
  showCount();
  showTape();
  showReadouts(moment);
}

/** Undo: go back to the moment before the latest edit, keeping where we were so it can be redone. */
export async function undo() {
  if (!app.sim || app.busy) return;
  const before = [...app.moments].reverse().find((moment) => moment.edit && moment.time <= app.sim!.time);
  if (!before) return note("nothing to undo");
  app.busy = true;
  const from = app.era;
  const after = await capture(false).finally(() => (app.busy = false));
  if (from !== app.era) return;
  // What the tape held after the edit comes back with a redo.
  app.undone.push({ before, after, later: app.moments.filter((moment) => moment !== before && moment.time >= before.time) });
  rewind(before);
  app.moments = app.moments.filter((moment) => moment !== before && moment.time <= before.time);
  showTape();
}

/** Redo: return to where the last undo was made from, with its edit back on the tape. */
export function redo() {
  if (!app.sim || app.busy) return;
  const last = app.undone.pop();
  if (!last) return note("nothing to redo");
  app.moments.push(last.before, ...last.later);
  rewind(last.after);
}
$("undo").onclick = () => void undo();
$("redo").onclick = redo;

const marks = new WeakMap<Moment, HTMLButtonElement>();
const tapeHead = document.createElement("i");

/** Draw the tape: a mark for each moment along the time it covers, edits taller, and where the simulation is now. */
export function showTape() {
  const now = app.sim?.time ?? 0;
  const [first, last] = [app.moments[0]?.time ?? 0, Math.max(now, app.moments.at(-1)?.time ?? 0)];
  const along = (time: number) => `${last > first ? (100 * (time - first)) / (last - first) : 100}%`;
  const shown = app.moments.map((moment) => {
    // Marks are kept from one drawing to the next, so a click on one is never lost.
    let mark = marks.get(moment);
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
  tapeHead.style.left = along(now);
  const tape = $("tape");
  // Behind the newest moment kept, this is a replay of what was already seen.
  tape.classList.toggle("back", now < (app.moments.at(-1)?.time ?? 0));
  if (tape.children.length !== shown.length + 1 || shown.some((mark, i) => tape.children[i] !== mark)) tape.replaceChildren(...shown, tapeHead);
  $<HTMLButtonElement>("undo").disabled = !app.moments.some((moment) => moment.edit);
  $<HTMLButtonElement>("redo").disabled = app.undone.length === 0;
}
