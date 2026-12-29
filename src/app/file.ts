// The file menu: saving and opening simulations, pictures, video and shared links.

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

/** Hand the user a file to keep. */
/** The picture on the canvas with the colourbars drawn onto it as the page shows them, so it can be read on its own. */
export function withBars() {
  const strip = $("colourbar");
  if (strip.hidden) return canvas;
  const out = document.createElement("canvas");
  [out.width, out.height] = [canvas.width, canvas.height];
  const ctx = out.getContext("2d")!;
  ctx.drawImage(canvas, 0, 0);
  const frame = canvas.getBoundingClientRect();
  ctx.scale(canvas.width / frame.width, canvas.height / frame.height);
  ctx.translate(-frame.left, -frame.top);
  const box = (el: Element) => el.getBoundingClientRect();
  const fill = (el: Element, style: string | CanvasGradient) => {
    const { left, top, width, height } = box(el);
    ctx.fillStyle = style;
    ctx.fillRect(left, top, width, height);
  };
  fill(strip, getComputedStyle(strip).backgroundColor);
  ctx.textBaseline = "middle";
  for (const bar of strip.querySelectorAll(".colourbar-bar")) {
    // The bar's colours are read back from its own gradient, evenly spaced as the browser draws them.
    const colours = getComputedStyle(bar).backgroundImage.match(/rgba?\([^)]*\)/g) ?? [];
    const { left, right } = box(bar);
    const blend = ctx.createLinearGradient(left, 0, right, 0);
    colours.forEach((colour, i) => blend.addColorStop(colours.length > 1 ? i / (colours.length - 1) : 0, colour));
    fill(bar, blend);
  }
  for (const words of strip.querySelectorAll(".colourbar-name > span, .colourbar-ticks span")) {
    const style = getComputedStyle(words);
    const { top, height } = box(words);
    // A name starts where its symbol would have stood: the symbol is not drawn.
    const { left } = box(words.closest(".colourbar-name") ?? words);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.fillText(words.textContent ?? "", left, top + height / 2);
  }
  return out;
}

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function saveFile() {
  if (!app.sim || app.busy) return;
  app.busy = true;
  try {
    const [state, particles] = [await app.sim.readState(), (await app.sim.readParticles()).slice()];
    const saved: Saved = { simstudio: 1, nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, open: app.edges.left !== "wrap", edges: app.edges, time: app.sim.time, physics: app.physics, scale: app.scale, scene: scene().name, state, particles };
    download(new Blob([write(saved)], { type: "application/json" }), "simulation.simstudio");
    note("saved");
  } finally {
    app.busy = false;
  }
}

function openFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".simstudio,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file || !app.sim) return;
    try {
      const saved = refit(read(await file.text()), app.sim.nx, app.sim.ny, app.sim.cellsPerUnit);
      app.playing = false;
      applyPlayback();
      app.era++;
      app.selection = null;
      app.moments = [];
      app.undone = [];
      app.opened = true;
      // Shown with the colour ranges of the scene it began as; a file that does not say began as a blank canvas.
      app.sceneIndex = sceneNamed(saved.scene ?? null) >= 0 ? sceneNamed(saved.scene ?? null) : sceneNamed("blank canvas");
      $("scene").textContent = `scene:${file.name.replace(/\.simstudio$/, "")}`;
      app.edges = soundEdges(saved.edges) ?? edgesOf(saved.open);
      app.box = { ...app.box, wrap: wraps(app.edges) };
      // Older files hold their settings in older forms, which `sound` still reads.
      const settings = tuned(PLAIN, sound(saved.physics));
      begin({ state: saved.state, particles: saved.particles, gamma: settings.gas.gamma, gravity: settings.gravity.strength, edges: app.edges }, settings);
      app.sim.restore(saved.state, saved.particles, saved.time);
      applyPreset(present.size > 1 ? PRESETS.findIndex((p) => p.name === "everything") : 0);
      setScale(saved.scale ?? app.ownScale);
    } catch (error) {
      note(`could not open: ${(error as Error).message}`);
    }
  };
  input.click();
}

let recorder: MediaRecorder | null = null;

function toggleVideo() {
  if (recorder) return recorder.stop();
  const pieces: Blob[] = [];
  recorder = new MediaRecorder(canvas.captureStream(30));
  recorder.ondataavailable = (e) => pieces.push(e.data);
  recorder.onstop = () => {
    const type = recorder!.mimeType;
    download(new Blob(pieces, { type }), `simulation.${type.includes("mp4") ? "mp4" : "webm"}`);
    recorder = null;
    note("video saved");
  };
  recorder.start();
  note("recording: file > stop recording to finish");
}

/** A link that opens this scene with these physics settings. Paint is not carried: it would not fit. */
async function copyLink() {
  const changed = changes(sceneSettings(), app.physics);
  const link = `${location.origin}${location.pathname}#${new URLSearchParams({ scene: scene().name, physics: JSON.stringify(changed), ...(edgeCode(app.edges) === edgeCode(edgesOf(scene().open)) ? {} : { edges: JSON.stringify(app.edges) }), ...(scaleLocked() ? {} : { scale: JSON.stringify(app.scale) }) })}`;
  try {
    await navigator.clipboard.writeText(link);
    note("link copied");
  } catch {
    location.hash = link.split("#")[1];
    note("link is in the address bar");
  }
}

menu($("file"), () => [
  { label: "new", run: newCanvas },
  { label: "open…", run: openFile },
  { label: "save", run: () => void saveFile() },
  { label: "save picture", rule: true, run: () => (app.wantPicture = true) },
  { label: recorder ? "stop recording" : "record video", run: toggleVideo },
  { label: "copy link", rule: true, run: () => void copyLink() },
]);
