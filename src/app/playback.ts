// Playing the simulation: play, step and speed, and the status line that says how it is going.

import { $, keyed } from "../ui/dom";
import { app } from "./state";
import { notice, say } from "./notices";
import { showLesson } from "./lessons";
import { showPainting } from "./tools";
import { showTape } from "./rewind";

// --- Playback --------------------------------------------------------------

const SPEEDS = [0.25, 1, 2, 4];
// Steps a second at x1, whatever the screen's refresh rate. The time step is
// the solver's own, so the clock slows when the physics gets hard: that is the
// computation showing.
export const STEPS_PER_SECOND = 240;
export const MOST_STEPS = 16;
// One solver step is too short to see, so the step button takes about a tenth of a second of play.
const STEPS_PER_PRESS = 24;
// A time step below this is a crawl, and worth a warning. Scenes left to themselves step at 5e-5 to 1e-3 in the
// solver's units, whatever they stand for; a blast, a hot brush or a gale takes the step well under that.
const TINY_STEP = 3.5e-5;

export function applyPlayback() {
  // The moment play is pressed goes on the tape, so there is always a mark to come back to.
  if (app.playing) app.lastKept = 0;
  // A selection marks a place: once things move, what it held is somewhere else.
  if (app.playing && app.selection) {
    app.selection = null;
    showPainting();
  }
  $("play").textContent = app.playing ? "pause" : "play";
  say("speed", keyed("speed", `×${app.speed}`));
  // Whether that speed is reached is judged afresh from here.
  $("speed").classList.remove("warn");
}

export function showTime() {
  // The time step is shown too: when it shrinks, the clock crawls, and this says why.
  say("status-time", keyed("t", app.units.tell("time", app.sim?.time ?? 0, 3)));
  say("status-step", app.sim?.dt ? keyed("Δt", app.scale.width ? app.units.tell("time", app.sim.dt) : app.sim.dt.toExponential(1)) : "");
  // Far below a quiet scene's step, something is very fast or very hot.
  const dt = app.playing ? (app.sim?.dt ?? 0) : 0;
  if (dt > 0) {
    // One short step proves nothing: the first after an edit or a rewind is always short. Nor does one long one.
    app.lowFor = dt < TINY_STEP ? app.lowFor + 1 : 0;
    app.backFor = dt > 2 * TINY_STEP ? app.backFor + 1 : 0;
    if (!app.crawling && app.lowFor >= 4) {
      app.crawling = true;
      notice("step", "time step is tiny: something very fast or very hot is slowing the clock to a crawl", true);
    } else if (app.crawling && app.backFor >= 4) app.crawling = false;
  }
  $("status-step").classList.toggle("warn", app.crawling);
  showTape();
  showLesson();
}

$("play").onclick = () => {
  app.playing = !app.playing;
  applyPlayback();
};

$("step").onclick = () => {
  app.playing = false;
  applyPlayback();
  if (!app.busy) app.sim?.step(STEPS_PER_PRESS * app.speed);
  app.sim?.readClock().then(showTime);
};

$("speed").onclick = () => {
  app.speed = SPEEDS[(SPEEDS.indexOf(app.speed) + 1) % SPEEDS.length];
  applyPlayback();
};

export function showCount() {
  const count = app.living ?? app.sim!.particleCount;
  // Black holes grow out of sight, so their mass is given here.
  $("status-grid").innerHTML = keyed("grid", `${app.sim!.nx}×${app.sim!.ny}`) + (count ? ` ${keyed("n", count)}` : "") + (app.holes ? ` ${keyed("black holes", app.units.tell("mass", app.holes, 3))}` : "");
}
