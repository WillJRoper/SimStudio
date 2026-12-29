// Painting on the canvas: what each tool does over a press, a drag and a release.

import icons from "../../design/icons.json";
import { MAX_PARTICLES, PARTICLE_FLOATS } from "../sim/gravity";
import { area, balance, disc, kick, middle, move } from "../edit";
import { fillGas, fillParticles, flood, scatter, stamp } from "../tools";
import { $ } from "../ui/dom";
import { wraps } from "../edges";
import { app, canvas, type Point } from "./state";
import { ask, note, notice } from "./notices";
import { reveal } from "./layers";
import { acts, showLesson } from "./lessons";
import { showCount } from "./playback";
import { SLIDERS, cell, choices, densities, options, painted, placingHole, showPainting, tool, world } from "./tools";
import { capture, remember } from "./rewind";

/** Add painted particles, given as scene rows, to the simulation. */
async function put(rows: number[][]) {
  // Where the box wraps, a stroke over the edge comes back round; elsewhere it is lost.
  const [wrapX, wrapY] = wraps(app.edges);
  const placed = rows
    .map(([x, y, ...rest]) => [wrapX ? ((x % app.box.lx) + app.box.lx) % app.box.lx : x, wrapY ? ((y % app.box.ly) + app.box.ly) % app.box.ly : y, ...rest])
    .filter(([x, y]) => x >= 0 && y >= 0 && x < app.box.lx && y < app.box.ly);
  if (placed.length === 0) return;
  if (placed.length > app.sim!.room) {
    // Erased and escaped particles still hold their places: close the gaps first.
    const wasBusy = app.busy;
    app.busy = true;
    await app.sim!.compact();
    // Still full: going further is the user's call, since more particles run slower.
    if (placed.length > app.sim!.room && app.particleLimit < MAX_PARTICLES && !app.limitKept) {
      app.stroke = null;
      const more = Math.min(MAX_PARTICLES, 2 * app.particleLimit);
      const raise = await ask(
        `The limit of ${app.particleLimit.toLocaleString()} particles has been reached.\n\nRaise it to ${more.toLocaleString()}? More particles make the simulation run slower.`,
        "raise limit",
        "keep limit",
      );
      if (raise) app.sim!.limit = app.particleLimit = more;
      else app.limitKept = true;
    }
    app.busy = wasBusy;
    if (placed.length > app.sim!.room) notice("room", "no room for more particles", true);
  }
  const data = new Float32Array(placed.length * PARTICLE_FLOATS);
  placed.forEach((row, i) => data.set(row, i * PARTICLE_FLOATS));
  app.sim!.addParticles(data);
  if (app.living !== null) app.living += Math.min(placed.length, data.length / PARTICLE_FLOATS);
  showCount();
  if (placed.some((row) => row[5] !== 1)) reveal("stars");
  if (placed.some((row) => row[5] === 1)) reveal("dark matter");
}

/** Index of the grid cell at a point, or -1 outside an open box. */
export function cellAt([x, y]: Point): number {
  let [i, j] = [Math.floor(x / cell()), Math.floor(y / cell())];
  if (app.box.wrap![0]) i = (i + app.sim!.nx) % app.sim!.nx;
  if (app.box.wrap![1]) j = (j + app.sim!.ny) % app.sim!.ny;
  return i < 0 || j < 0 || i >= app.sim!.nx || j >= app.sim!.ny ? -1 : j * app.sim!.nx + i;
}

/** Bucket: fill the region around a point with the material. */
async function fill(at: Point) {
  app.busy = true;
  try {
    const state = await app.sim!.readState();
    if (cellAt(at) < 0) return;
    const cells = flood(state, app.sim!.nx, app.sim!.ny, cellAt(at), wraps(app.edges));
    if (app.material === "gas") {
      fillGas(state, cells, options.density, options.temperature, app.physics.gas.gamma);
      app.sim!.writeState(state);
      reveal("gas");
    } else {
      await put(fillParticles(cells, app.sim!.nx, app.sim!.cellsPerUnit, options.density, painted(), options.grain));
    }
    note(`set ${Math.max(1, Math.round((100 * cells.length) / (app.sim!.nx * app.sim!.ny)))}% of the box to ${app.material} of ${app.units.tell("density", options.density)}`);
  } finally {
    app.busy = false;
  }
}

/** Eyedropper: take the gas density and temperature at a point as the paint. */
async function pick(at: Point) {
  app.busy = true;
  try {
    const state = await app.sim!.readState();
    const k = cellAt(at) * 4;
    if (k < 0) return;
    const [rho, mx, my, energy] = state.subarray(k, k + 4);
    const clamp = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, value));
    const limits = (key: string) => SLIDERS.find((slider) => slider.key === key)!;
    densities.gas = clamp(rho, limits("density"));
    options.temperature = clamp(((app.physics.gas.gamma - 1) * (energy - (0.5 * (mx * mx + my * my)) / rho)) / rho, limits("temperature"));
    app.material = "gas";
    // Like Paint, go straight back to painting with what was picked up.
    app.activeTool = icons.findIndex((icon) => icon.name === "Spray");
    showPainting();
    note(`picked density ${app.units.tell("density", densities.gas)}, temperature ${app.units.tell("temperature", options.temperature)}`);
  } finally {
    app.busy = false;
  }
}

export function beginStroke(at: Point) {
  if (!app.sim || app.busy) return;
  const point = world(at);
  // Tools that change the simulation leave a mark on the tape first, to undo back to.
  const kept = ["Eyedropper", "Lasso", "Box select"].includes(tool()) ? Promise.resolve() : remember(true);
  acts.add(placingHole() ? "black hole" : tool());
  showLesson();
  if (placingHole()) void kept.then(() => put([[...point, 0, 0, options.mass, 2]]));
  else if (tool() === "Bucket") void kept.then(() => fill(point));
  else if (tool() === "Eyedropper") void pick(point);
  else if (tool() === "Explode") {
    // The gas under the ring is heated to the blast's temperature, and a ball of hot gas is thrown in with it,
    // so a blast goes off in a dense cloud and in an empty box alike.
    const radius = options.size * cell();
    const blast = { a: point, b: point, radius, temperature: BLAST * options.power };
    void kept.then(async () => {
      const before = (await capture(false)).sums.heat;
      app.sim!.paint({ ...blast, mode: "warm", density: 20 });
      app.sim!.paint({ ...blast, mode: "blast", density: EJECTA });
      reveal("gas");
      note(`explosion of ${app.units.tell("energy", (await capture(false)).sums.heat - before)}: press play`);
    });
    // The ring flashes, since a paused canvas shows little else.
    const ring = $("brush");
    ring.classList.remove("flash");
    void ring.offsetWidth;
    ring.classList.add("flash");
  }
  else app.stroke = { from: unwrapped(at), at, down: at, origin: point, placed: null, path: [], kept, since: performance.now() };
}

/** Tools that work on whole objects reach four times as far as a brush of the same size. */
const wide = () => tool() === "Stamp" || REGION_TOOLS.includes(tool());
/** How far out the tool in hand reaches from the pointer. */
export const reach = () => (tool() === "Pencil" ? options.width : (wide() ? 4 : 1) * options.size) * cell();

/** Tools that act on the selection, or on a disc under the pointer when there is none. */
export const REGION_TOOLS = ["Move", "Velocity", "Spin"];
// Speed given per unit length dragged, at a setting of 1.
const PUSH = 5;
// The gas an explosion throws out: its density, and its temperature at a power of 1.
const EJECTA = 1;
const BLAST = 20;
// Speed the stir brush adds each second at a power of 1.
const STIR = 8;
// How fast the temperature brush works: the gap to its temperature shrinks by e this many times a second.
const WARM_RATE = 3;

/** Where a canvas point is in the world, without wrapping round a periodic box. */
const unwrapped = (p: Point): Point => [app.view.cx + (p[0] - canvas.clientWidth / 2) * app.view.scale, app.view.cy + (p[1] - canvas.clientHeight / 2) * app.view.scale];

/** Read the gas and particles back, change them, and write them again. */
async function edit(change: (state: Float32Array<ArrayBuffer>, particles: Float32Array<ArrayBuffer>) => void) {
  app.busy = true;
  try {
    const state = await app.sim!.readState();
    const particles = await app.sim!.readParticles();
    change(state, particles);
    app.sim!.writeState(state);
    app.sim!.setParticles(particles);
    showCount();
  } finally {
    app.busy = false;
  }
}

/** How far the drag in progress has gone, in the world; a spin counts only what is sideways. Nothing for a mere click. */
function dragged(): number {
  const { down, at } = app.stroke!;
  if (Math.hypot(at[0] - down[0], at[1] - down[1]) <= 4) return 0;
  const [from, to] = [unwrapped(down), unwrapped(at)];
  return tool() === "Spin" ? Math.abs(to[0] - from[0]) : Math.hypot(to[0] - from[0], to[1] - from[1]);
}

/** Finish a drag with a selecting or region tool. */
function endEdit() {
  const { down, at, path } = app.stroke!;
  const [from, to] = [unwrapped(down), unwrapped(at)];
  const dragged = Math.hypot(at[0] - down[0], at[1] - down[1]) > 4;
  if (tool() === "Box select") app.selection = dragged ? [from, [to[0], from[1]], to, [from[0], to[1]]] : null;
  else if (tool() === "Lasso") app.selection = path.length > 2 && area(path) > 4 * cell() ** 2 ? path : null;
  if (["Box select", "Lasso"].includes(tool()) && app.selection) note("selected: m to move it, v to push it, r to spin it, escape to let go");
  else if (dragged && app.sim && !app.busy) {
    const region = app.selection ?? disc(from, reach());
    const drag: Point = [to[0] - from[0], to[1] - from[1]];
    const grid = { nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, wrap: wraps(app.edges) };
    if (tool() === "Move") {
      void edit((state, particles) => {
        const count = () => particles.reduce((sum, mass, i) => sum + (i % PARTICLE_FLOATS === 4 && mass > 0 ? 1 : 0), 0);
        const gas = () => state.reduce((sum, value, i) => sum + (i % 4 === 0 ? value : 0), 0);
        const [had, held] = [count(), gas()];
        const [dx, dy] = move(state, particles, grid, region, drag);
        const lost = [count() < had ? `${had - count()} particles` : "", gas() < held * 0.999 ? "some gas" : ""].filter(Boolean);
        if (lost.length) note(`${lost.join(" and ")} went over the edge and ${count() < had ? "are" : "is"} gone: undo brings ${count() < had ? "them" : "it"} back`);
        if (app.selection) app.selection = app.selection.map(([x, y]) => [x + dx, y + dy]);
      });
    } else if (tool() === "Velocity") {
      const speed = PUSH * options.push;
      note(`pushed at ${app.units.tell("speed", speed * Math.hypot(...drag))}: press play to see it go`);
      void edit((state, particles) => kick(state, particles, grid, region, () => [speed * drag[0], speed * drag[1]]));
    } else {
      // Dragging right turns it clockwise on screen. The rim moves as fast as the velocity tool would send it.
      const speed = PUSH * options.push * drag[0];
      note(`turning ${speed > 0 ? "clockwise" : "anticlockwise"} at ${app.units.tell("speed", Math.abs(speed))} at the rim`);
      void edit((state, particles) => {
        // It turns about where its mass sits, not the middle of the outline, so it does not also drift.
        // The rim is the edge of the matter, taken as twice its typical distance out, or of the region if that is nearer.
        const { centre, spread } = balance(state, particles, grid, region);
        const [cx, cy] = centre;
        const rim = Math.min(2 * spread || Infinity, Math.max(...region.map(([x, y]) => Math.hypot(x - cx, y - cy))));
        kick(state, particles, grid, region, (x, y) => [(-speed * (y - cy)) / rim, (speed * (x - cx)) / rim]);
      });
    }
  }
  app.stroke = null;
  showPainting();
}

/** End the press, once the mark it left on the tape is in: a quick tap lifts before then. */
export function endStroke() {
  const held = app.stroke!;
  if (held.over) return;
  held.over = true;
  void held.kept.then(() => app.stroke === held && finishStroke());
}

function finishStroke() {
  // A press too quick for a frame to have caught it still lays down its one dab.
  if (!app.stroke!.painted && app.sim && !app.busy) paintStroke(1 / 60);
  if (tool() === "Spray" && app.material === "gas" && performance.now() - app.stroke!.since > 1500) acts.add("gas sprayed");
  if (["Lasso", "Box select", ...REGION_TOOLS].includes(tool())) return endEdit();
  if (tool() === "Stamp" && app.sim && !app.busy) {
    const { origin, down, at } = app.stroke!;
    const radius = reach();
    // A drag throws the stamp: the same speed for the length dragged as the velocity tool gives.
    const [from, to] = [unwrapped(down), unwrapped(at)];
    const thrown = Math.hypot(at[0] - down[0], at[1] - down[1]) > 4;
    const speed = thrown ? PUSH * options.push : 0;
    const [vx, vy] = [speed * (to[0] - from[0]), speed * (to[1] - from[1])];
    if (options.stamp === "gas cloud") {
      app.sim.paint({ a: origin, b: origin, radius, mode: "cloud", density: options.density, temperature: options.temperature });
      reveal("gas");
      // ponytail: this throws all the gas under the cloud, not only what was added; give the cloud brush a velocity if that shows.
      const grid = { nx: app.sim.nx, ny: app.sim.ny, cellsPerUnit: app.sim.cellsPerUnit, wrap: wraps(app.edges) };
      if (thrown) void edit((state) => kick(state, new Float32Array(0), grid, disc(from, radius), () => [vx, vy]));
    } else {
      const rows = stamp(options.stamp, origin, radius, options.density, app.physics.gravity.on ? app.physics.gravity.strength : 0, choices.turns === "anticlockwise", options.grain);
      void put(rows.map(([x, y, u, v, ...rest]) => [x, y, u + vx, v + vy, ...rest]));
    }
  }
  if (tool() === "Eraser" && app.sim && !app.busy && app.sim.particleCount > 0) {
    // Close the gaps the eraser left, so the count is true and the room is free again.
    app.busy = true;
    void app.sim
      .compact()
      .then(showCount)
      .finally(() => (app.busy = false));
  }
  app.stroke = null;
}

/** Most particles the spray lays down in a second; a denser spray gets heavier ones. */
const SPRAY_MOST = 6000;
/** Most particles the pencil lays down in one move of the pointer. */
const PENCIL_MOST = 500;
/** How many times a second the spray lays down its chosen density. */
const SPRAY_RATE = 2;

/** Lay down what the held tool paints over the last `seconds`. */
export function paintStroke(seconds: number) {
  if (["Stamp", "Box select", ...REGION_TOOLS].includes(tool())) return;
  if (tool() === "Lasso") {
    // Keep a point for every few pixels the pointer travels.
    const last = app.stroke!.path.at(-1);
    const here = unwrapped(app.stroke!.at);
    if (!last || Math.hypot(here[0] - last[0], here[1] - last[1]) > 3 * app.view.scale) app.stroke!.path.push(here);
    return;
  }
  app.stroke!.painted = true;
  // Unwrapped, so a stroke that runs off the canvas goes on outside the box and does not come back across it.
  const from = app.stroke!.from;
  const to = unwrapped(app.stroke!.at);
  app.stroke!.from = to;
  const radius = options.size * cell();
  const brush = { a: from, b: to, radius, density: options.density, temperature: options.temperature, hard: choices.edge === "hard" };

  if (tool() === "Temperature") {
    app.sim!.paint({ ...brush, mode: "warm", density: WARM_RATE * seconds, temperature: options.warmth });
  } else if (tool() === "Stir") {
    app.sim!.paint({ ...brush, mode: "stir", density: STIR * options.power * seconds });
  } else if (tool() === "Eraser") {
    app.sim!.paint({ ...brush, mode: "erase" }, { gas: choices.removes !== "particles", particles: choices.removes !== "gas" });
  } else if (app.material === "gas") {
    // The spray builds gas up, reaching the chosen density after half a second in one place.
    // The pencil draws a line of its width at that density.
    if (tool() === "Spray") app.sim!.paint({ ...brush, mode: "add", density: options.density * seconds * SPRAY_RATE });
    else app.sim!.paint({ ...brush, mode: "set", radius: options.width * cell() });
    reveal("gas");
  } else if (tool() === "Spray") {
    void put(scatter(from, to, radius, options.density * Math.PI * radius ** 2 * seconds * SPRAY_RATE, painted(), SPRAY_MOST * seconds, options.grain));
  } else {
    // The pencil lays particles along the stroke at the chosen density, across its width.
    const half = options.width * cell();
    // The first touch leaves a dab, so a click alone places something.
    const area = 2 * half * Math.hypot(to[0] - from[0], to[1] - from[1]) + (app.stroke!.placed ? 0 : Math.PI * half ** 2);
    app.stroke!.placed = to;
    void put(scatter(from, to, half, options.density * area, painted(), PENCIL_MOST, options.grain));
  }
}

/** The ring that shows where and how wide the tool will paint. */
export function showRing() {
  const ring = $("brush");
  const sized = ["Pencil", "Spray", "Eraser", "Stamp", "Temperature", "Stir", "Explode"].includes(tool()) ? !placingHole() : REGION_TOOLS.includes(tool()) && !app.selection;
  // During a drag the ring stays where the press was: that is what gets stamped, pushed or turned.
  const centre = app.stroke && wide() ? app.stroke.down : app.hover;
  ring.hidden = !sized || !centre || !app.sim;
  if (ring.hidden) return;
  const radius = reach() / app.view.scale;
  ring.style.left = `${centre![0] - radius}px`;
  ring.style.top = `${centre![1] - radius}px`;
  ring.style.width = ring.style.height = `${2 * radius}px`;
  // Only the part over the canvas shows.
  const [x, y] = centre!;
  const past = (edge: number) => `${Math.max(0, edge)}px`;
  ring.style.clipPath = `inset(${past(radius - y)} ${past(x + radius - canvas.clientWidth)} ${past(y + radius - canvas.clientHeight)} ${past(radius - x)})`;
}

/** Draw the selection's outline and, during a drag, the arrow of a push or a move. */
export function showOverlay() {
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  const place = ([x, y]: Point): Point => [(x - app.view.cx) / app.view.scale + w / 2, (y - app.view.cy) / app.view.scale + h / 2];
  const acting = app.stroke && [...REGION_TOOLS, "Stamp"].includes(tool());

  // The outline being drawn, else the selection, carried along while it is being moved.
  let outline = app.selection;
  if (app.stroke && tool() === "Box select") {
    const [a, b] = [unwrapped(app.stroke.down), unwrapped(app.stroke.at)];
    outline = [a, [b[0], a[1]], b, [a[0], b[1]]];
  } else if (app.stroke && tool() === "Lasso") {
    outline = app.stroke.path;
  } else if (acting && tool() === "Move") {
    const [a, b] = [unwrapped(app.stroke!.down), unwrapped(app.stroke!.at)];
    outline = (app.selection ?? disc(a, reach())).map(([x, y]) => [x + b[0] - a[0], y + b[1] - a[1]]);
  }
  const shape = $("selection");
  shape.toggleAttribute("hidden", !outline || outline.length < 2);
  if (outline) {
    // In a periodic box, draw the copy of the outline nearest the view.
    const [mx, my] = middle(outline);
    const shift: Point = [app.box.wrap![0] ? app.box.lx * Math.round((app.view.cx - mx) / app.box.lx) : 0, app.box.wrap![1] ? app.box.ly * Math.round((app.view.cy - my) / app.box.ly) : 0];
    shape.setAttribute("points", outline.map(([x, y]) => place([x + shift[0], y + shift[1]]).map((v) => v.toFixed(1)).join(",")).join(" "));
  }

  const arrow = $("arrow");
  arrow.toggleAttribute("hidden", !acting);
  if (acting) {
    arrow.setAttribute("x1", String(app.stroke!.down[0]));
    arrow.setAttribute("y1", String(app.stroke!.down[1]));
    arrow.setAttribute("x2", String(app.stroke!.at[0]));
    arrow.setAttribute("y2", String(tool() === "Spin" ? app.stroke!.down[1] : app.stroke!.at[1]));
  }
  // Beside the arrow's tip: how far a move goes, or how fast a push, a spin's rim or a throw will be.
  const label = $("arrow-label");
  const far = acting ? dragged() : 0;
  label.toggleAttribute("hidden", !(far > 0));
  if (far > 0) {
    label.setAttribute("x", String(app.stroke!.at[0] + 12));
    label.setAttribute("y", String((tool() === "Spin" ? app.stroke!.down[1] : app.stroke!.at[1]) - 8));
    label.textContent = tool() === "Move" ? app.units.tell("length", far) : app.units.tell("speed", PUSH * options.push * far);
  }
}
