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

// Everything the modules draw from now exists, so bring the page in step with it.
applyPlayback();
resize();
showLayerState();

// Every labelled control gets its label as a tooltip, unless it has its own; a switch sits beside its name already.
for (const el of document.querySelectorAll<HTMLElement>("[aria-label]:not(.switch)")) el.title ||= el.getAttribute("aria-label")!;

async function start() {
  try {
    app.gpu = await initGpu(canvas);
  } catch (error) {
    message(`${(error as Error).message} SimStudio needs WebGPU: try a current version of Chrome, Edge or Safari.`);
    $("colourbar").hidden = true;
    return;
  }

  // A sleeping laptop or a driver fault can take the device away; without this the canvas just freezes.
  void app.gpu.device.lost.then(() => message("The graphics device was lost, so the simulation has stopped. Reload the page to start again."));

  app.renderer = new FieldRenderer(app.gpu);

  // Solver checks, run by opening the app with ?check on the address.
  if (new URLSearchParams(location.search).has("check")) {
    const results = await runChecks(app.gpu);
    const lines = results.map((r) => `${r.pass ? "pass" : "FAIL"}  ${r.name}: ${r.value.toExponential(2)} (limit ${r.limit})`);
    console.log(`simstudio-check\n${lines.join("\n")}`);
    message(lines.join("\n"));
  }
  loadScene();

  let frames = 0;
  let count = 0;
  let since = performance.now();
  let last = performance.now();
  /** Steps due but not yet taken; the fraction carries over to the next frame. */
  let owed = 0;
  /** Steps taken since the status line was last written. */
  let taken = 0;
  const frame = (now: number) => {
    const elapsed = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (app.stroke && !app.busy) paintStroke(elapsed);
    showRing();
    showOverlay();
    if (app.playing && !app.busy && !app.stroke && now - app.lastKept > 1000 * KEEP_EVERY) void remember();
    owed = Math.min(MOST_STEPS, owed + STEPS_PER_SECOND * app.speed * elapsed);
    // A frame that ran long gets fewer steps, not more, so a heavy scene slows down rather than seizing up.
    const steps = Math.min(Math.floor(owed), elapsed > 0.025 ? 2 : MOST_STEPS);
    if (app.playing && !app.busy) {
      app.sim!.step(steps);
      taken += steps;
    }
    owed = Math.min(owed - steps, 1);
    if (count++ % 6 === 0) {
      void app.sim!.readClock().then(() => {
        showTime();
        showCount();
        // The first star the gas makes brings the stars layer up.
        if (app.sim!.gravity.born > 0 && !present.has("stars")) reveal("stars");
      });
    }

    app.renderer!.draw(layers, app.physics.gas.gamma, app.faint, app.view, app.box, canvas.width, canvas.height, canvas.width / canvas.clientWidth);
    if (app.wantPicture) {
      app.wantPicture = false;
      withBars().toBlob((blob) => blob && download(blob, "simulation.png"));
    }
    say("status-zoom", keyed("zoom", `×${(fitScale() / app.view.scale).toFixed(1)}`));
    showRuler();
    frames++;
    if (now - since >= 500) {
      if (import.meta.env.DEV) say("status-fps", keyed("fps", Math.round((frames * 1000) / (now - since))));
      // Real time a step, as the GPU took over them.
      // A heavy scene cannot take steps as fast as a high speed asks: the button then says what it is getting.
      const reached = taken / ((STEPS_PER_SECOND * (now - since)) / 1000);
      const short = app.playing && !app.busy && reached < 0.8 * app.speed;
      say("speed", keyed("speed", short ? `×${app.speed} (×${reached.toPrecision(2)} reached)` : `×${app.speed}`));
      $("speed").classList.toggle("warn", short);
      taken = 0;
      const cost = app.sim!.takeCost();
      say("status-wall", app.playing && cost.steps ? keyed("wall", `${(cost.ms / cost.steps).toPrecision(2)} ms/step`) : "");
      frames = 0;
      since = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// In development only: a way in for tests run from the browser's console.
if (import.meta.env.DEV) {
  Object.assign(window, {
    simstudio: {
      /** Totals of what is on the canvas now, and how many particles of each kind. */
      async sums() {
        while (app.busy) await new Promise((done) => setTimeout(done, 20));
        const moment = await capture(false);
        const kinds = [0, 0, 0];
        for (let k = 0; k < moment.particles.length; k += PARTICLE_FLOATS) if (moment.particles[k + 4] > 0) kinds[moment.particles[k + 5]]++;
        return { time: moment.time, ...moment.sums, kinds, dt: app.sim!.dt, options: { ...options }, tool: tool(), material: app.material };
      },
      /** Where the gas denser than `above` and the particles are, on average, and how fast they move. */
      async where(above = 0.1) {
        while (app.busy) await new Promise((done) => setTimeout(done, 20));
        const { state, particles, time } = await capture(false);
        const gas = [0, 0, 0, 0, 0];
        for (let k = 0; k < state.length; k += 4) {
          if (state[k] < above) continue;
          const cellAt = k / 4;
          gas[0] += state[k];
          gas[1] += state[k] * ((cellAt % app.sim!.nx) + 0.5) * cell();
          gas[2] += state[k] * (Math.floor(cellAt / app.sim!.nx) + 0.5) * cell();
          gas[3] += state[k + 1];
          gas[4] += state[k + 2];
        }
        const dots = [0, 0, 0, 0, 0];
        for (let k = 0; k < particles.length; k += PARTICLE_FLOATS) {
          const mass = particles[k + 4];
          if (!(mass > 0)) continue;
          dots[0] += mass;
          for (let i = 0; i < 4; i++) dots[i + 1] += mass * particles[k + i];
        }
        const mean = (sum: number[]) => sum.slice(1).map((v) => Number((v / sum[0]).toFixed(4)));
        return { time, gas: mean(gas), particles: mean(dots) };
      },
    },
  });
}

start().catch((error) => {
  console.error(`simstudio ${error}`);
  message(String(error));
});

// Kiosk mode, for a stand: nothing can be saved or shared, and after two idle
// minutes the app goes back to a running scene and the welcome.
if (new URLSearchParams(location.search).has("kiosk")) {
  $("file").hidden = true;
  let idle = 0;
  const wake = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      // Left alone it starts over every two minutes, so the stand never runs down to an empty box.
      wake();
      $<HTMLDialogElement>("ask").close();
      startLesson(null);
      pickScene(SCENES.findIndex((each) => each.name === "galaxy merger"));
      app.playing = true;
      applyPlayback();
      tour(TOUR);
    }, 120000);
  };
  // Caught on the way down, before the tour can keep a key press to itself. Moving the pointer counts as being there.
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) addEventListener(event, wake, { passive: true, capture: true });
  wake();
}

tooltips();

// First visit: show round the page.
if (!saved("welcomed") && !location.search.includes("check")) {
  save("welcomed", "yes");
  tour(TOUR);
}
