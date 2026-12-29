// The panels over the canvas: opening and closing them, and the physics, scale and edges panels.

import { tuned } from "../sim/physics";
import { PARTICLE_MASS } from "../tools";
import { $, save } from "../ui/dom";
import { physicsPanel } from "../ui/physics";
import { scalePanel } from "../ui/scale";
import { edgesPanel } from "../ui/edges";
import { withEdge, wraps, type Edge, type Edges, type Side, WIND_ENDS, windLimits } from "../edges";
import { logSlider } from "../ui/slider";
import { pan } from "../view";
import { app, canvas } from "./state";
import { showLayerState } from "./layers";
import { scaleLocked, setScale } from "./scenes";
import { showLesson } from "./lessons";
import { capture, remember, showReadouts } from "./rewind";

let showEdges = false;

// On a phone the top bar's links sit behind the menu button.
$("menu").onclick = () => {
  const open = $("links").classList.toggle("open");
  $("menu").setAttribute("aria-expanded", String(open));
};
addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".topbar")) return;
  $("links").classList.remove("open");
  $("menu").setAttribute("aria-expanded", "false");
});

// The layers and physics panels share a corner, so opening one closes the other.
/** Open one of the panels over the canvas, or close it if it is open. Only one shows at a time. */
export function togglePanel(which: "layers" | "physics" | "readouts" | "scale" | "edges") {
  const was = { layers: app.showLayers, physics: showPhysics, readouts: app.readoutsOpen, scale: app.showScale, edges: showEdges }[which];
  app.showLayers = showPhysics = app.readoutsOpen = app.showScale = showEdges = false;
  if (which === "layers") app.showLayers = !was;
  else if (which === "physics") showPhysics = !was;
  else if (which === "readouts") app.readoutsOpen = !was;
  else if (which === "scale") app.showScale = !was;
  else showEdges = !was;
  // On a phone the menu the panel was picked from would lie over it.
  $("links").classList.remove("open");
  $("menu").setAttribute("aria-expanded", "false");
  showReadouts();
  showLayerState();
  showPhysicsState();
  showScaleState();
  showEdgesState();
}
/** A cross for a panel's corner that puts the panel away. */
export function closer(close: () => void) {
  const cross = document.createElement("button");
  cross.className = "panel-close";
  cross.textContent = "×";
  cross.title = "Close";
  cross.setAttribute("aria-label", "close");
  cross.onclick = close;
  return cross;
}
/** The panels over the canvas, and the top bar buttons that open them. */
const PANELS = ["layers", "physics", "readouts", "scale", "edges"] as const;
/** Close whichever panel is open, handing the keyboard back to its button. Says whether one was. */
export function closePanel() {
  const open = PANELS.find((which) => !$(which).hidden);
  if (!open) return false;
  togglePanel(open);
  $(`toggle-${open}`).focus();
  return true;
}
for (const which of PANELS) $(which).prepend(closer(closePanel));
$("toggle-layers").onclick = () => togglePanel("layers");
$("toggle-scale").onclick = () => togglePanel("scale");
$("toggle-edges").onclick = () => togglePanel("edges");

$("toggle-physics").onclick = () => togglePanel("physics");

// --- Physics ---------------------------------------------------------------

let showPhysics = false;

const showPhysicsTabs = physicsPanel(
  $("physics"),
  () => app.physics,
  (changed) => {
    app.physics = tuned(app.physics, changed);
    app.sim?.setPhysics(app.physics);
    showPhysicsState();
    showLesson();
  },
  (kind, value) => app.units.of(kind, value),
);

// --- Scale -------------------------------------------------------------------

const showScalePanel = scalePanel(
  $("scale"),
  () => ({
    scale: app.scale,
    locked: scaleLocked(),
    facts: app.scale.width
      ? [
          `box        ${app.units.tell("length", app.box.lx)} × ${app.units.tell("length", app.box.ly)}`,
          `one cell   ${app.units.tell("length", app.sim ? 1 / app.sim.cellsPerUnit : 0)}`,
          `a particle ${app.units.tell("mass", PARTICLE_MASS)}`,
          `speeds     in ${app.units.of("speed").label}`,
          `heat       as a temperature in K`,
        ]
      : ["Lengths, masses and times read in the solver's own units."],
  }),
  (next) => {
    app.ownScale = next;
    save("scale", JSON.stringify(next));
    setScale(next);
  },
);

// --- Edges -------------------------------------------------------------------

/** Take up new edges without disturbing what is in the box or its clock. */
/** Edges asked for and not yet taken up, and the scene or file they were asked of. */
let wantedEdges: Edges | null = null;
let wantedIn = -1;

/** Change one edge. The change waits its turn if the simulation is being read, so no press is lost. */
function askEdge(side: Side, edge: Edge) {
  wantedEdges = withEdge(wantedEdges && wantedIn === app.era ? wantedEdges : app.edges, side, edge);
  wantedIn = app.era;
  showEdgesState();
  void takeEdges();
}

async function takeEdges() {
  if (!app.sim || !wantedEdges) return;
  if (wantedIn !== app.era) return void (wantedEdges = null);
  const later = () => void setTimeout(() => void takeEdges(), 50);
  if (app.busy) return later();
  // A change of edges is an edit: undo goes back to the edges as they were.
  await remember(true);
  if (app.busy) return later();
  const next = wantedEdges;
  if (!next) return;
  wantedEdges = null;
  app.busy = true;
  try {
    const now = await capture(false);
    app.edges = next;
    app.box = { ...app.box, wrap: wraps(app.edges) };
    // The solver is told the edges as it is told a new start, so it is started again from where it stands.
    app.sim.setState({ state: now.state, particles: now.particles, gamma: app.physics.gas.gamma, gravity: app.physics.gravity.strength, edges: app.edges });
    app.sim.setPhysics(app.physics);
    app.sim.restore(now.state, now.particles, now.time);
    app.view = pan(app.view, 0, 0, canvas.clientWidth, canvas.clientHeight, app.box);
  } finally {
    app.busy = false;
  }
  showEdgesState();
}

const WIND_SLIDERS = (["speed", "density", "temperature"] as const).map((key) => ({ key, label: key, min: WIND_ENDS[key][0], max: WIND_ENDS[key][1] }));
const windSliders = WIND_SLIDERS.map(({ key, label, min, max }) =>
  logSlider(
    label,
    min,
    max,
    () => app.edges.wind[key],
    (value) => {
      app.edges.wind[key] = value;
      app.sim?.setWind(app.edges.wind);
      showEdgesState();
    },
    { hard: windLimits(key), unit: () => app.units.of(key, Math.sqrt(min * max)) },
  ),
);
const showEdgesPanel = edgesPanel($("edges"), () => (wantedEdges && wantedIn === app.era ? wantedEdges : app.edges), askEdge, windSliders.map((slider) => slider.row));

export function showEdgesState() {
  $("edges").hidden = !showEdges;
  $("toggle-edges").setAttribute("aria-pressed", String(showEdges));
  showEdgesPanel();
  windSliders.forEach((slider) => slider.show());
}

export function showScaleState() {
  // Where the pointer was is in the old scale's units until it moves again.
  $("status-xy").textContent = "";
  $("scale").hidden = !app.showScale;
  $("toggle-scale").setAttribute("aria-pressed", String(app.showScale));
  showScalePanel();
}

/** Bring the physics panel in step with the settings. */
export function showPhysicsState() {
  $("physics").hidden = !showPhysics;
  $("toggle-physics").setAttribute("aria-pressed", String(showPhysics));
  showPhysicsTabs();
}
