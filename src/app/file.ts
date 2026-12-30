/**
 * The file menu: saving and opening simulations, pictures, video and shared links.
 */

import { PRESETS } from "../layers";
import { changes, PLAIN, sound, tuned } from "../sim/physics";
import { read, refit, write, type Saved } from "../file";
import { $ } from "../ui/dom";
import { menu } from "../ui/menu";
import { edgeCode, edgesOf, soundEdges, wraps } from "../edges";
import { app, canvas } from "./state";
import { note } from "./notices";
import { applyPreset, present } from "./layers";
import { begin, newCanvas, scaleLocked, scene, sceneNamed, sceneSettings, setScale } from "./scenes";
import { applyPlayback } from "./playback";

// --- File --------------------------------------------------------------------

/**
 * The picture on the canvas with the colourbars drawn onto it as the page shows them, so it can be read on its own.
 *
 * @returns The canvas itself when the colourbars are hidden, else a new canvas holding the
 *   picture and the bars.
 */
export function withBars() {
  // Are the colourbars hidden? Then the canvas is the picture as it stands.
  const strip = $("colourbar");
  if (strip.hidden) return canvas;

  // Copy the canvas onto one we can draw over
  const out = document.createElement("canvas");
  [out.width, out.height] = [canvas.width, canvas.height];
  const ctx = out.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);

  // From here on we draw in the page's own coordinates, so each thing lands where the page has it
  const frame = canvas.getBoundingClientRect();
  ctx.scale(canvas.width / frame.width, canvas.height / frame.height);
  ctx.translate(-frame.left, -frame.top);

  /**
   * Where an element sits on the page.
   *
   * @param el The element.
   *
   * @returns Its rectangle, in CSS pixels.
   */
  const box = (el: Element) => el.getBoundingClientRect();

  /**
   * Fill an element's rectangle on the picture.
   *
   * @param el The element whose place to fill.
   * @param style The colour or gradient to fill it with.
   */
  const fill = (el: Element, style: string | CanvasGradient) => {
    const { left, top, width, height } = box(el);
    ctx.fillStyle = style;
    ctx.fillRect(left, top, width, height);
  };

  // First the strip's own background
  fill(strip, getComputedStyle(strip).backgroundColor);
  ctx.textBaseline = "middle";

  // Then each bar
  for (const bar of strip.querySelectorAll(".colourbar-bar")) {
    // The bar's colours are read back from its own gradient, evenly spaced as the browser draws them
    const colours = getComputedStyle(bar).backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
    const { left, right } = box(bar);
    const blend = ctx.createLinearGradient(left, 0, right, 0);
    colours.forEach((colour, i) => blend.addColorStop(colours.length > 1 ? i / (colours.length - 1) : 0, colour));
    fill(bar, blend);
  }

  // And last the words: each bar's name and its ticks
  for (const words of strip.querySelectorAll(".colourbar-name > span, .colourbar-ticks span")) {
    const style = getComputedStyle(words);
    const { top, height } = box(words);

    // A name starts where its symbol would have stood: the symbol is not drawn
    const { left } = box(words.closest(".colourbar-name") ?? words);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.fillText(words.textContent ?? "", left, top + height / 2);
  }
  return out;
}

/**
 * Hand the user a file to keep.
 *
 * @param blob What goes in the file.
 * @param name What to call it.
 */
export function download(blob: Blob, name: string) {
  // Press a link to the file on the user's behalf
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();

  // Let the browser have the memory back once the download has had time to start
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

/**
 * Save the simulation as it stands to a file: the gas, the particles and every setting.
 *
 * @returns A promise that settles once the file has been handed over.
 */
async function saveFile() {
  // Nothing to do if there is no simulation, or it is being read already
  if (!app.sim || app.busy) return;

  // Hold everything else off while we read the simulation back
  app.busy = true;
  try {
    // Get the gas and a copy of the particles
    const [state, particles] = [await app.sim.readState(), (await app.sim.readParticles()).slice()];

    // Write them out with all we need to pick up from here again
    const saved: Saved = { simstudio: 1, nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, open: app.edges.left !== "wrap", edges: app.edges, time: app.sim.time, physics: app.physics, scale: app.scale, scene: scene().name, state, particles };
    download(new Blob([write(saved)], { type: "application/json" }), "simulation.simstudio");
    note("saved");
  } finally {
    app.busy = false;
  }
}

/** Ask the user for a saved simulation and put it on the canvas, paused. */
function openFile() {
  // The browser only hands over a file through a file input, so we make one and press it
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".simstudio,application/json";
  input.onchange = async () => {
    // Nothing to do if no file was chosen, or there is no simulation to put it in
    const file = input.files?.[0];
    if (!file || !app.sim) return;
    try {
      // Read the file, fitting what it holds to the grid we have
      const saved = refit(read(await file.text()), app.sim.nx, app.sim.ny, app.sim.cellsPerUnit);

      // Ok, it reads. Pause, and start a new era with an empty tape.
      app.playing = false;
      applyPlayback();
      app.era++;
      app.selection = null;
      app.moments = [];
      app.undone = [];
      app.opened = true;

      // Shown with the colour ranges of the scene it began as; a file that does not say began
      // as a blank canvas.
      app.sceneIndex = sceneNamed(saved.scene ?? null) >= 0 ? sceneNamed(saved.scene ?? null) : sceneNamed("blank canvas");
      $("scene").textContent = `scene:${file.name.replace(/\.simstudio$/, "")}`;

      // Take the file's edges (older files say only whether the box was open)
      app.edges = soundEdges(saved.edges) ?? edgesOf(saved.open);
      app.box = { ...app.box, wrap: wraps(app.edges) };

      // Older files hold their settings in older forms, which `sound` still reads
      const settings = tuned(PLAIN, sound(saved.physics));

      // Start from what the file holds, at the time it was saved
      begin({ state: saved.state, particles: saved.particles, gamma: settings.gas.gamma, gravity: settings.gravity.strength, edges: app.edges }, settings);
      app.sim.restore(saved.state, saved.particles, saved.time);

      // Show all it has, at the file's scale (or the visitor's, where the file has none)
      applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
      setScale(saved.scale ?? app.ownScale);
    } catch (error) {
      // Not a file we can read: say why
      note(`could not open: ${(error as Error).message}`);
    }
  };
  input.click();
}

/** The video recording in progress, if there is one. */
let recorder: MediaRecorder | null = null;

/** Start recording the canvas as video, or stop and save the recording in progress. */
function toggleVideo() {
  // Are we recording? Then stop: the file is handed over as the recorder winds up.
  if (recorder) return recorder.stop();

  // Record the canvas at 30 frames a second, collecting the pieces as they come
  const pieces: Blob[] = [];
  recorder = new MediaRecorder(canvas.captureStream(30));
  recorder.ondataavailable = (e) => pieces.push(e.data);

  // When it stops we hand the video over, in whichever form the browser recorded
  recorder.onstop = () => {
    const type = recorder!.mimeType;
    download(new Blob(pieces, { type }), `simulation.${type.includes("mp4") ? "mp4" : "webm"}`);
    recorder = null;
    note("video saved");
  };

  // Off we go
  recorder.start();
  note("recording: file > stop recording to finish");
}

/**
 * A link that opens this scene with these physics settings.
 *
 * Paint is not carried: it would not fit.
 *
 * @returns A promise that settles once the link is on the clipboard, or in the address bar.
 */
async function copyLink() {
  // The link carries only what differs from the scene as it comes: the physics changed, the
  // edges if they are not the scene's own, and the scale where the scene leaves it open
  const changed = changes(sceneSettings(), app.physics);
  const link = `${location.origin}${location.pathname}#${new URLSearchParams({ scene: scene().name, physics: JSON.stringify(changed), ...(edgeCode(app.edges) === edgeCode(edgesOf(scene().open)) ? {} : { edges: JSON.stringify(app.edges) }), ...(scaleLocked() ? {} : { scale: JSON.stringify(app.scale) }) })}`;

  // Can we reach the clipboard? If not, the link goes in the address bar to be copied from there.
  try {
    await navigator.clipboard.writeText(link);
    note("link copied");
  } catch {
    // (Setting location.hash would fire hashchange, which reloads the page and loses the paint)
    history.replaceState(null, "", link);
    note("link is in the address bar");
  }
}

// The file menu itself
menu($("file"), () => [
  { label: "new", run: newCanvas },
  { label: "open…", run: openFile },
  { label: "save", run: () => void saveFile() },
  { label: "save picture", rule: true, run: () => (app.wantPicture = true) },
  { label: recorder ? "stop recording" : "record video", run: toggleVideo },
  { label: "copy link", rule: true, run: () => void copyLink() },
]);
