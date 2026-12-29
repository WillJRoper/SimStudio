/**
 * Playing the simulation: play, step and speed, and the status line that says how it is going.
 *
 * The status line carries the clock, the time step (with a warning when it collapses) and the
 * count of what is in the box.
 */

import { $, keyed } from "../ui/dom";
import { app } from "./state";
import { notice, say } from "./notices";
import { showLesson } from "./lessons";
import { showPainting } from "./tools";
import { showTape } from "./rewind";

// --- Playback --------------------------------------------------------------

/** The speeds the speed button steps through, as multiples of the usual. */
const SPEEDS = [0.25, 1, 2, 4];

/**
 * Steps a second at x1, whatever the screen's refresh rate.
 *
 * The time step is the solver's own, so the clock slows when the physics gets hard: that is the
 * computation showing.
 */
export const STEPS_PER_SECOND = 240;

/** Most steps taken in one frame, and the most a frame may owe to the next. */
export const MOST_STEPS = 16;

/**
 * One solver step is too short to see, so the step button takes about a tenth of a second of play.
 */
const STEPS_PER_PRESS = 24;

/**
 * A time step below this is a crawl, and worth a warning.
 *
 * Scenes left to themselves step at 5e-5 to 1e-3 in the solver's units, whatever they stand for;
 * a blast, a hot brush or a gale takes the step well under that.
 */
const TINY_STEP = 3.5e-5;

/**
 * Bring the play and speed buttons in step with whether we are playing and how fast.
 *
 * Called whenever `app.playing` or `app.speed` has changed. Starting to play also asks for a
 * moment on the tape and drops any selection.
 */
export function applyPlayback() {
  // The moment play is pressed goes on the tape, so there is always a mark to come back to.
  if (app.playing) app.lastKept = 0;

  // Are we playing with something selected?
  // A selection marks a place: once things move, what it held is somewhere else.
  if (app.playing && app.selection) {
    app.selection = null;
    showPainting();
  }

  // Label the buttons with what they do now
  $("play").textContent = app.playing ? "pause" : "play";
  say("speed", keyed("speed", `×${app.speed}`));

  // Whether that speed is reached is judged afresh from here.
  $("speed").classList.remove("warn");
}

/**
 * Show the clock and the time step on the status line, and warn when the step collapses.
 *
 * Called after each reading of the solver's clock (about ten a second while playing). The tape
 * and the lesson panel follow the clock, so they are brought up to date here too.
 */
export function showTime() {
  // The time step is shown too: when it shrinks, the clock crawls, and this says why.
  // (without real units the step reads as a bare number)
  say("status-time", keyed("t", app.units.tell("time", app.sim?.time ?? 0, 3)));
  say("status-step", app.sim?.dt ? keyed("Δt", app.scale.width ? app.units.tell("time", app.sim.dt) : app.sim.dt.toExponential(1)) : "");

  // Far below a quiet scene's step, something is very fast or very hot.
  // (we only judge the step while playing)
  const dt = app.playing ? (app.sim?.dt ?? 0) : 0;
  if (dt > 0) {
    // One short step proves nothing: the first after an edit or a rewind is always short. Nor does
    // one long one.
    // So we count how many readings in a row were tiny, and how many were well clear of it.
    app.lowFor = dt < TINY_STEP ? app.lowFor + 1 : 0;
    app.backFor = dt > 2 * TINY_STEP ? app.backFor + 1 : 0;

    // Has it been tiny for long enough to say so? Or recovered for long enough to stop?
    if (!app.crawling && app.lowFor >= 4) {
      app.crawling = true;
      notice("step", "time step is tiny: something very fast or very hot is slowing the clock to a crawl", true);
    } else if (app.crawling && app.backFor >= 4) app.crawling = false;
  }

  // Mark the step on the status line while we're crawling
  $("status-step").classList.toggle("warn", app.crawling);

  // The tape's head and the lesson both follow the clock
  showTape();
  showLesson();
}

/** The play button: play if paused, pause if playing. */
$("play").onclick = () => {
  app.playing = !app.playing;
  applyPlayback();
};

/** The step button: pause, then take a short burst of steps and show where that got us. */
$("step").onclick = () => {
  // Stepping by hand means we are not playing
  app.playing = false;
  applyPlayback();

  // Take the steps (unless the simulation is being read back), then read the clock
  if (!app.busy) app.sim?.step(STEPS_PER_PRESS * app.speed);
  app.sim?.readClock().then(showTime);
};

/** The speed button: move on to the next speed, going round to the slowest after the fastest. */
$("speed").onclick = () => {
  app.speed = SPEEDS[(SPEEDS.indexOf(app.speed) + 1) % SPEEDS.length];
  applyPlayback();
};

/**
 * Show the size of the grid, the number of particles and the mass in black holes on the status
 * line.
 *
 * The particle count is of those still in the box at the last moment kept, when we have that,
 * and otherwise of the places the simulation holds.
 */
export function showCount() {
  // How many particles do we have?
  const count = app.living ?? app.sim!.particleCount;

  // Black holes grow out of sight, so their mass is given here.
  $("status-grid").innerHTML = keyed("grid", `${app.sim!.nx}×${app.sim!.ny}`) + (count ? ` ${keyed("n", count)}` : "") + (app.holes ? ` ${keyed("black holes", app.units.tell("mass", app.holes, 3))}` : "");
}
