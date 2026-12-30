/**
 * Where the page starts.
 *
 * Importing the parts of the page (`src/app/`) wires up their controls. This module then brings
 * the page in step with the shared state, gets the graphics device, loads the first scene and runs
 * the frame loop: paint, step, draw and report, once a frame. It also holds the odd ways in (the
 * solver checks, the development console hook and kiosk mode) and the first-visit tour.
 */

import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import { initGpu } from "./gpu";
import { FieldRenderer } from "./render";
import { runChecks } from "./sim/check";
import { PARTICLE_FLOATS } from "./sim/gravity";
import { SCENES } from "./sim/scenes";
import { $, keyed, save, saved } from "./ui/dom";
import { tooltips, tour } from "./ui/guide";
import { app, canvas } from "./app/state";
import { message, say } from "./app/notices";
import { layers, present, reveal, showLayerState } from "./app/layers";
import { loadScene, pickScene } from "./app/scenes";
import { download, withBars } from "./app/file";
import { startLesson } from "./app/lessons";
import { TOUR } from "./app/help";
import { MOST_STEPS, STEPS_PER_SECOND, applyPlayback, showCount, showTime } from "./app/playback";
import { fitScale, resize, showRuler } from "./app/viewer";
import { cell, options, tool } from "./app/tools";
import { paintStroke, showOverlay, showRing } from "./app/strokes";
import { KEEP_EVERY, capture, remember } from "./app/rewind";

// Everything the modules draw from now exists, so bring the page in step with it
applyPlayback();
resize();
showLayerState();

// Every labelled control gets its label as a tooltip, unless it has its own (a switch sits
// beside its name already, so we leave those out)
for (const el of document.querySelectorAll<HTMLElement>("[aria-label]:not(.switch)")) el.title ||= el.getAttribute("aria-label")!;

/**
 * Get the graphics device, load the first scene and set the frame loop going.
 *
 * Without WebGPU there is nothing to run, so we say so over the canvas and stop there.
 *
 * @returns A promise that settles once the first frame has been asked for (or the device refused).
 */
async function start() {
  // Do we have a graphics device? If not, say what is needed and give up.
  try {
    app.gpu = await initGpu(canvas);
  } catch (error) {
    message(`${(error as Error).message} SimStudio needs WebGPU: try a current version of Chrome, Edge or Safari.`);
    $("colourbar").hidden = true;
    return;
  }

  // A sleeping laptop or a driver fault can take the device away; without this the canvas
  // just freezes.
  let lost = false;
  void app.gpu.device.lost.then(() => {
    // Stop playing and stop the frame loop, so we do not keep asking a dead device for things
    lost = true;
    app.playing = false;
    applyPlayback();
    message("The graphics device was lost, so the simulation has stopped. Reload the page to start again.");
  });

  // Ok, we have a device. Set up the drawing.
  app.renderer = new FieldRenderer(app.gpu);

  // Were we asked for the solver checks? (They are run by opening the app with ?check on the
  // address.)
  if (new URLSearchParams(location.search).has("check")) {
    const results = await runChecks(app.gpu);
    const lines = results.map((r) => `${r.pass ? "pass" : "FAIL"}  ${r.name}: ${r.value.toExponential(2)} (limit ${r.limit})`);
    console.log(`simstudio-check\n${lines.join("\n")}`);
    message(lines.join("\n"));
  }

  // Put the first scene on the canvas
  loadScene();

  // Set up the counters and clocks the frame loop keeps between frames
  let frames = 0;
  let count = 0;
  let since = performance.now();
  let last = performance.now();
  /** Steps due but not yet taken; the fraction carries over to the next frame. */
  let owed = 0;
  /** Steps taken since the status line was last written. */
  let taken = 0;

  /**
   * Run one frame: paint, step the simulation, draw it and bring the status line up to date.
   *
   * @param now The page's clock at this frame, in milliseconds.
   */
  const frame = (now: number) => {
    // Is the device gone? Then there is nothing left to draw with, and the loop ends here.
    if (lost) return;

    // How long since the last frame? (Capped, so a pause in another tab is not made up for.)
    const elapsed = Math.min(0.05, (now - last) / 1000);
    last = now;

    // Is a stroke in progress? Then paint what it has covered since the last frame.
    if (app.stroke && !app.busy) paintStroke(elapsed);
    showRing();
    showOverlay();

    // Is it time to keep a moment for the tape?
    if (app.playing && !app.busy && !app.stroke && now - app.lastKept > 1000 * KEEP_EVERY) void remember();

    // Work out how many steps we owe this frame.
    // A frame that ran long gets fewer steps, not more, so a heavy scene slows down rather than
    // seizing up.
    owed = Math.min(MOST_STEPS, owed + STEPS_PER_SECOND * app.speed * elapsed);
    const steps = Math.min(Math.floor(owed), elapsed > 0.025 ? 2 : MOST_STEPS);

    // Are we playing? Then take them.
    if (app.playing && !app.busy) {
      app.sim!.step(steps);
      taken += steps;
    }
    owed = Math.min(owed - steps, 1);

    // Every sixth frame we read the simulation's clock back and show it
    if (count++ % 6 === 0) {
      void app.sim!.readClock().then(() => {
        showTime();
        showCount();

        // The first star the gas makes brings the stars layer up
        if (app.sim!.gravity.born > 0 && !present.has("stars")) reveal("stars");
      });
    }

    // Draw the layers
    app.renderer!.draw(layers, app.physics.gas.gamma, app.faint, app.view, app.box, canvas.width, canvas.height, canvas.width / canvas.clientWidth);

    // Was a picture asked for? Save it now, while the canvas still holds the frame.
    if (app.wantPicture) {
      app.wantPicture = false;
      withBars().toBlob((blob) => blob && download(blob, "simulation.png"));
    }

    // Say how far in we are zoomed and redraw the ruler
    say("status-zoom", keyed("zoom", `×${(fitScale() / app.view.scale).toFixed(1)}`));
    showRuler();
    frames++;

    // Has half a second gone by? Then rewrite the slower readouts.
    if (now - since >= 500) {
      // The frame rate (in development only)
      if (import.meta.env.DEV) say("status-fps", keyed("fps", Math.round((frames * 1000) / (now - since))));

      // Real time a step, as the GPU took over them.
      // A heavy scene cannot take steps as fast as a high speed asks: the button then says what
      // it is getting.
      const reached = taken / ((STEPS_PER_SECOND * (now - since)) / 1000);
      const short = app.playing && !app.busy && reached < 0.8 * app.speed;
      say("speed", keyed("speed", short ? `×${app.speed} (×${reached.toPrecision(2)} reached)` : `×${app.speed}`));
      $("speed").classList.toggle("warn", short);
      taken = 0;

      // How long did a step take on the clock on the wall?
      const cost = app.sim!.takeCost();
      say("status-wall", app.playing && cost.steps ? keyed("wall", `${(cost.ms / cost.steps).toPrecision(2)} ms/step`) : "");

      // Start counting afresh
      frames = 0;
      since = now;
    }

    // And round we go again
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// In development only: a way in for tests run from the browser's console
if (import.meta.env.DEV) {
  Object.assign(window, {
    simstudio: {
      /**
       * Totals of what is on the canvas now, and how many particles of each kind.
       *
       * @returns The time, the conserved sums, the particle counts by kind, the time step and
       *   what is in hand (options, tool and material).
       */
      async sums() {
        // Wait for anything reading the simulation back to finish, then read it ourselves
        while (app.busy) await new Promise((done) => setTimeout(done, 20));
        const moment = await capture(false);

        // Count the particles of each kind (those with no mass are empty slots)
        const kinds = [0, 0, 0];
        for (let k = 0; k < moment.particles.length; k += PARTICLE_FLOATS) if (moment.particles[k + 4] > 0) kinds[moment.particles[k + 5]]++;
        return { time: moment.time, ...moment.sums, kinds, dt: app.sim!.dt, options: { ...options }, tool: tool(), material: app.material };
      },

      /**
       * Where the gas denser than `above` and the particles are, on average, and how fast they move.
       *
       * @param above The density a cell must reach to count.
       *
       * @returns The time, and for the gas and for the particles the mass-weighted mean position
       *   and velocity.
       */
      async where(above = 0.1) {
        // Wait for anything reading the simulation back to finish, then read it ourselves
        while (app.busy) await new Promise((done) => setTimeout(done, 20));
        const { state, particles, time } = await capture(false);

        // Sum the mass, the mass-weighted cell centres and the momentum of the dense gas
        const gas = [0, 0, 0, 0, 0];
        for (let k = 0; k < state.length; k += 4) {
          // Too thin to count?
          if (state[k] < above) continue;
          const cellAt = k / 4;
          gas[0] += state[k];
          gas[1] += state[k] * ((cellAt % app.sim!.nx) + 0.5) * cell();
          gas[2] += state[k] * (Math.floor(cellAt / app.sim!.nx) + 0.5) * cell();
          gas[3] += state[k + 1];
          gas[4] += state[k + 2];
        }

        // And the same for the particles
        const dots = [0, 0, 0, 0, 0];
        for (let k = 0; k < particles.length; k += PARTICLE_FLOATS) {
          // An empty slot? Skip it.
          const mass = particles[k + 4];
          if (!(mass > 0)) continue;
          dots[0] += mass;
          for (let i = 0; i < 4; i++) dots[i + 1] += mass * particles[k + i];
        }

        /**
         * Turn mass-weighted sums into means, rounded to four places.
         *
         * @param sum The total mass followed by the mass-weighted sums.
         *
         * @returns The means, without the mass.
         */
        const mean = (sum: number[]) => sum.slice(1).map((v) => Number((v / sum[0]).toFixed(4)));
        return { time, gas: mean(gas), particles: mean(dots) };
      },
    },
  });
}

// Off we go. Anything that goes wrong on the way is said over the canvas.
start().catch((error) => {
  console.error(`simstudio ${error}`);
  message(String(error));
});

// Kiosk mode, for a stand: nothing can be saved or shared, and after two idle
// minutes the app goes back to a running scene and the welcome.
if (new URLSearchParams(location.search).has("kiosk")) {
  $("file").hidden = true;
  let idle = 0;

  /** Note that someone is there: start the two idle minutes again. */
  const wake = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      // Left alone it starts over every two minutes, so the stand never runs down to an empty box
      wake();

      // Put away any question, leave any lesson and set the galaxy merger running under the tour
      $<HTMLDialogElement>("ask").close();
      startLesson(null);
      pickScene(SCENES.findIndex((each) => each.name === "galaxy merger"));
      app.playing = true;
      applyPlayback();
      tour(TOUR);
    }, 120000);
  };

  // Caught on the way down, before the tour can keep a key press to itself. Moving the pointer
  // counts as being there.
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) addEventListener(event, wake, { passive: true, capture: true });
  wake();
}

// Set the tooltips up
tooltips();

// First visit? Then show round the page.
if (!saved("welcomed") && !location.search.includes("check")) {
  save("welcomed", "yes");
  tour(TOUR);
}
