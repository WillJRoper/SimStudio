/**
 * Starting states, in code units. Each scene is laid out to suit the box it is
 * given, whose longer side has length 1.
 */
import type { Box } from "../view";
import type { Start } from "./gas";
import type { Tuning } from "./physics";
import { PARTICLE_FLOATS } from "./gravity";

export type FieldName = "density" | "temperature" | "speed";
export const FIELD_NAMES: FieldName[] = ["density", "temperature", "speed"];

export interface Scene {
  name: string;
  gamma: number;
  /** Lowest and highest value shown for each field. */
  ranges: Record<FieldName, [number, number]>;
  /** Show density on a logarithmic scale. */
  logDensity?: boolean;
  /** The scale it is set at, by name; without one the scale is the user's to choose. */
  scale?: string;
  /** The playback speed it starts at, when not 1. */
  speed?: number;
  /** Open edges rather than a periodic box. */
  open?: boolean;
  /** For a scene of few bodies: the radius each is drawn at, in cells of the particle map, so every one can be seen. */
  bodies?: number;
  /** Gravitational constant; gravity is off without it. */
  gravity?: number;
  /** Physics switched on or tuned beyond gravity, which `gravity` sets. */
  physics?: Tuning;
  /** Primitive gas state (density, vx, vy, pressure) at a point in the box. */
  at(x: number, y: number, box: Box): [number, number, number, number];
  /** Particles as (x, y, vx, vy, mass, kind) each; kind is 0 for stars, 1 for dark matter. */
  particles?(box: Box): number[][];
}

// Scenes draw their chance from a seeded source, so a scene starts the same way every time it is loaded.
let seed = 1;
/** Start the scenes' run of random numbers again from the beginning. */
export const reseed = () => void (seed = 1);
/** The next random number from 0 to 1 (mulberry32). */
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** `count` points spread evenly over a disc. */
export function disc(cx: number, cy: number, radius: number, count: number): [number, number][] {
  return Array.from({ length: count }, () => {
    const r = radius * Math.sqrt(random());
    const angle = 2 * Math.PI * random();
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  });
}

/** A random number from a bell curve of unit width. */
function bell(): number {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

// Share of a clump's endless profile that falls inside its cut-off at 3a.
export const KEPT = 0.9;

/**
 * A clump of particles that holds itself up against gravity: density falls as
 * 1 / (1 + r²/a²)² out to 3a, and random speeds are `spread` each way
 * everywhere, which balances a total mass of 2 spread² / G. `turn` is the share
 * of that support given as spin instead, anticlockwise: 0 is a round swarm,
 * near 1 a cold spinning disc. Rows are [x, y, vx, vy], most tightly bound
 * first, so the head of the list is a core that stays a core.
 */
export function clump(cx: number, cy: number, a: number, count: number, spread: number, turn = 0): number[][] {
  const rows = Array.from({ length: count }, () => {
    const inside = KEPT * random();
    const r = a * Math.sqrt(inside / (1 - inside));
    const angle = 2 * Math.PI * random();
    const hot = spread * Math.sqrt(1 - turn);
    const spin = (Math.sqrt(turn) * 2 * spread * r) / Math.hypot(a, r);
    const [vx, vy] = [hot * bell() - spin * Math.sin(angle), hot * bell() + spin * Math.cos(angle)];
    const energy = 0.5 * (vx * vx + vy * vy) + 2 * spread * spread * Math.log(1 + (r * r) / (a * a));
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle), vx, vy, energy];
  });
  return rows.sort((p, q) => p[4] - q[4]);
}

// The two clumps of the galaxy merger: each holds this mass of particles and of
// gas, the gas spread like the particles and as warm as they are fast, so both
// start in balance.
const HALO = { count: 15000, particles: 0.5, gas: 0.08 };

function haloes(box: Box, gravity: number) {
  const size = Math.min(box.lx, box.ly);
  const spread = Math.sqrt((gravity * (HALO.particles / KEPT + HALO.gas)) / 2);
  const at = [-1, 1].map((side) => ({
    cx: box.lx / 2 + side * 0.22 * size,
    cy: box.ly / 2 + side * 0.06 * size,
    drift: -0.25 * side,
  }));
  return { a: 0.05 * size, spread, at };
}

/** One ring of bodies: how many, and the weight of each beside the others'. */
type Ring = [count: number, weight: number];
// Holmberg's 37 lamps: rings of 6, 8, 10 and 12 round one at the centre, the outer rings at 0.7 and 0.3 of the candle power.
const HOLMBERG: Ring[] = [[6, 1], [8, 1], [10, 0.7], [12, 0.3]];
// How near the centres of the two galaxies of the flyby come, in their own diameters.
const NEAREST = 2.2;
// Mass of the ringed galaxy's rings beside the heavy body they circle: 15% of the whole.
const RINGS_SHARE = 0.15 / 0.85;

/**
 * Bodies in evenly spaced rings `step` apart, `mass` in all, each circling at
 * the speed that balances the pull of what lies inside it; `turn` is 1 for
 * anticlockwise and -1 for clockwise. `centre` is the mass of a body already
 * at the middle; without one a body of weight 1 is put there. `shift` moves a
 * body round its ring. Rows are [x, y, vx, vy, mass].
 */
function ringed(cx: number, cy: number, step: number, rings: Ring[], mass: number, gravity: number, turn: number, centre = 0, shift = (_ring: number, angle: number) => angle): number[][] {
  const whole = rings.reduce((sum, [count, weight]) => sum + count * weight, centre ? 0 : 1);
  const rows = centre ? [] : [[cx, cy, 0, 0, mass / whole]];
  let inside = centre || mass / whole;
  rings.forEach(([count, weight], ring) => {
    const each = (mass * weight) / whole;
    const r = step * (ring + 1);
    // In a flat world gravity falls off as 1/r, so a ring pulls on what lies outside it as if from the centre,
    // not at all on what lies inside, and on its own bodies with half its weight.
    const speed = turn * Math.sqrt(2 * gravity * (inside + (each * (count - 1)) / 2));
    for (let k = 0; k < count; k++) {
      const angle = shift(ring, (2 * Math.PI * (k + 0.5 * (ring % 2))) / count);
      rows.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle), -speed * Math.sin(angle), speed * Math.cos(angle), each]);
    }
    inside += each * count;
  });
  return rows;
}

/** Wavenumber and two phases for each swirl stirring the stellar nursery. */
const SWIRLS = [1, 2, 3, 4, 5].map((k) => [k, 2 * Math.PI * random(), 2 * Math.PI * random()]);

// Mass of the black hole in the feeding scene.
const HOLE = 0.05;

export const SCENES: Scene[] = [
  {
    // A wide, cool, stirred cloud. It breaks into clumps that cool and turn
    // into stars, and the young stars heat the gas around them and blow it apart.
    name: "stellar nursery",
    scale: "star-forming cloud",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // Heat alone is glowed away by dense gas before it can act; half as a kick is what blows the cloud apart.
    physics: { cooling: { on: true }, starFormation: { on: true }, feedback: { starHeat: true, starKick: true, holeHeat: true } },
    ranges: { density: [0.01, 100], temperature: [0, 2], speed: [0, 1.5] },
    at(x, y, box) {
      const size = 0.2 * Math.min(box.lx, box.ly);
      const r2 = (x - box.lx / 2) ** 2 + (y - box.ly / 2) ** 2;
      // Swirls a few to the cloud, different every time.
      let vx = 0;
      let vy = 0;
      for (const [k, a, b] of SWIRLS) {
        vx += (0.25 / k) * Math.sin((k * y) / size + a);
        vy += (0.25 / k) * Math.sin((k * x) / size + b);
      }
      // Lumpy from the start, so the eye has something to follow.
      let lumps = 1;
      // Waves a few to the cloud, each running its own way.
      for (const [k, a, b] of SWIRLS) lumps += 0.25 * Math.sin(((1.5 + k) * (x * Math.cos(a) + y * Math.sin(a))) / size + b);
      const rho = 0.01 + 4 * Math.exp(-r2 / (2 * size * size)) * Math.max(0.2, lumps) * (1 + 0.5 * (random() - 0.5));
      return [rho, vx, vy, 0.02 * rho];
    },
  },
  {
    // A cold, lumpy gas cloud falling in under its own gravity. Its heart
    // cools and turns into a cluster of stars, which blow the rest apart.
    name: "collapsing cloud",
    scale: "star-forming cloud",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // A small share to stars each time, or so dense a cloud would turn half of itself into them.
    physics: { cooling: { on: true }, starFormation: { on: true, efficiency: 0.03 }, feedback: { starHeat: true, starKick: true, holeHeat: true } },
    ranges: { density: [0.05, 1000], temperature: [0, 0.3], speed: [0, 1.5] },
    at(x, y, box) {
      const r2 = (x - box.lx / 2) ** 2 + (y - box.ly / 2) ** 2;
      const size = 0.14 * Math.min(box.lx, box.ly);
      const rho = 0.01 + 12 * Math.exp(-r2 / (2 * size * size)) * (1 + 0.3 * (random() - 0.5));
      // Cold enough to fall in to a tenth of its size.
      return [rho, 0, 0, 0.02 * rho];
    },
  },
  {
    // Two clumps of dark matter, each with stars at its heart and gas throughout,
    // falling together. Stars and dark matter pass through; the gas collides.
    name: "galaxy merger",
    scale: "galaxy",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // The gas that piles up where the two meet cools and makes a burst of new stars.
    physics: { cooling: { on: true }, starFormation: { on: true }, feedback: { starHeat: true, starKick: true } },
    ranges: { density: [0.03, 30], temperature: [0, 1.5], speed: [0, 1.5] },
    at(x, y, box) {
      const { a, spread, at } = haloes(box, this.gravity!);
      let rho = 0.002;
      let push = 0;
      for (const { cx, cy, drift } of at) {
        const r2 = (x - cx) ** 2 + (y - cy) ** 2;
        const own = HALO.gas / (Math.PI * a * a) / (1 + r2 / (a * a)) ** 2;
        rho += own;
        push += own * drift;
      }
      return [rho, push / rho, 0, rho * spread * spread];
    },
    particles(box) {
      const { a, spread, at } = haloes(box, this.gravity!);
      // The most tightly bound fifth of each clump are its stars, the rest dark matter.
      return at.flatMap(({ cx, cy, drift }) =>
        clump(cx, cy, a, HALO.count, spread).map(([x, y, vx, vy], k) => [
          x, y, vx + drift, vy, HALO.particles / HALO.count, k < 0.2 * HALO.count ? 0 : 1,
        ]),
      );
    },
  },
  {
    // After Holmberg (1941, ApJ 94, 385), who stood two galaxies of 37 light
    // bulbs each on a table, read the pull on each bulb as light on a
    // photocell, and moved them by hand. The bulbs are laid out as his were:
    // one at the centre and rings of 6, 8, 10 and 12, the outer two rings
    // dimmer (lighter), each bulb circling the centre. The galaxies pass edge
    // to edge, his main case. He ran the pass twice, both discs turning one
    // way and then the other; here the left disc turns the way it passes and
    // the right one against, so the two cases are seen side by side.
    name: "galaxy flyby",
    scale: "galaxy",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    bodies: 6,
    // Bulbs alone, as on his table: the gas is too thin to matter and is held still.
    physics: { gas: { on: false } },
    ranges: { density: [0.01, 1], temperature: [0, 8], speed: [0, 1.5] },
    at() {
      return [1e-4, 0, 0, 4e-4];
    },
    particles(box) {
      const size = Math.min(box.lx, box.ly);
      const radius = 0.09 * size;
      const mass = 0.5;
      // Started far apart and slow, they fall together and swing past fast. In a flat world, where gravity falls
      // off as 1/r, starting `apart` and coming as near as `nearest` takes this speed across the line between them.
      const [apart, nearest] = [0.72 * box.lx, NEAREST * 2 * radius];
      const pass = Math.sqrt((2 * this.gravity! * mass * Math.log(apart / nearest)) / ((apart / nearest) ** 2 - 1));
      return [-1, 1].flatMap((side) =>
        ringed(box.lx / 2 + (side * apart) / 2, box.ly / 2, radius / 4, HOLMBERG, mass, this.gravity!, -side).map(([x, y, vx, vy, m]) => [
          x, y, vx, vy + pass * side, m, 0,
        ]),
      );
    },
  },
  {
    // The flyby as a computer now follows it: 8,000 stars a galaxy in place
    // of 37 bulbs, each disc a smooth swarm with a little random motion. The
    // discs start side by side, each moving too slowly to circle the other,
    // so they swing in for a slow, grazing pass. Both spin the way they pass,
    // which draws the longest arms.
    name: "galaxy flyby, many stars",
    scale: "galaxy",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // The thin gas starts at the dark end of the scale, so the stars stand out and gas shows only where it gathers.
    ranges: { density: [0.01, 1], temperature: [0, 8], speed: [0, 1.5] },
    at() {
      // Thin warm gas, as in the cold star cluster: the stars are the story.
      return [0.01, 0, 0, 0.04];
    },
    particles(box) {
      const size = Math.min(box.lx, box.ly);
      const count = 8000;
      const mass = 0.5;
      const spread = Math.sqrt((this.gravity! * mass) / KEPT / 2);
      return [-1, 1].flatMap((side) =>
        clump(box.lx / 2 + side * 0.25 * size, box.ly / 2, 0.05 * size, count, spread, 0.9).map(([x, y, vx, vy]) => [
          x, y, vx, vy + 0.7 * side, mass / count, 0,
        ]),
      );
    },
  },
  {
    // After P. O. Lindblad (1960), who followed about a hundred stars on the
    // BESK computer in Stockholm: three rings of stars circling in the fixed
    // pull of the rest of the galaxy, the middle ring nudged towards two
    // opposite points. The rings' own pull on each other grows the nudge
    // until two of them join and wind into a pair of arms. The rest of the
    // galaxy is here one heavy body at the centre. His rings carried 4% of the
    // mass and took 900 million years to do it; these carry 15%, and a larger
    // nudge, so that it happens in the time it takes to watch.
    name: "ringed galaxy",
    scale: "galaxy",
    speed: 2,
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    bodies: 5,
    physics: { gas: { on: false } },
    ranges: { density: [0.01, 1], temperature: [0, 8], speed: [0, 1.5] },
    at() {
      return [1e-4, 0, 0, 4e-4];
    },
    particles(box) {
      const size = Math.min(box.lx, box.ly);
      const [cx, cy] = [box.lx / 2, box.ly / 2];
      // 116 stars, the most BESK could hold, in rings at radii as 2, 4 and 6 (kpc, in his run).
      const rings: Ring[] = [[20, 1], [38, 1], [58, 1]];
      const stars = ringed(cx, cy, 0.09 * size, rings, RINGS_SHARE, this.gravity!, 1, 1, (ring, angle) =>
        ring === 1 ? angle - 0.25 * Math.sin(2 * angle) : angle,
      );
      return [[cx, cy, 0, 0, 1, 1], ...stars.map(([x, y, vx, vy, m]) => [x, y, vx, vy, m, 0])];
    },
  },
  {
    // A disc of stars starting at rest: it falls in, overshoots and settles.
    name: "cold star cluster",
    scale: "star-forming cloud",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // The thin gas starts at the dark end of the scale, so the stars stand out and gas shows only where it gathers.
    ranges: { density: [0.01, 1], temperature: [0, 8], speed: [0, 1.5] },
    at() {
      // Thin gas, warm enough that its pressure holds it up against the stars'
      // pull: it gathers gently around them instead of draining from the edges.
      return [0.01, 0, 0, 0.04];
    },
    particles(box) {
      const count = 20000;
      const radius = 0.3 * Math.min(box.lx, box.ly);
      return disc(box.lx / 2, box.ly / 2, radius, count).map(([x, y]) => [x, y, 0, 0, 1 / count, 0]);
    },
  },
  {
    // A black hole in a disc of cool gas circling it. It feeds from the disc,
    // and the heat it gives back blows the gas nearest it away.
    name: "feeding black hole",
    scale: "galaxy",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    // A hungry hole with gentle feedback: it grows while its heat keeps opening a gap around it.
    physics: { cooling: { on: true }, blackHoles: { appetite: 5 }, feedback: { holeHeat: true, holeEnergy: 0.3 } },
    ranges: { density: [0.01, 30], temperature: [0, 8], speed: [0, 1.5] },
    at(x, y, box) {
      const size = 0.12 * Math.min(box.lx, box.ly);
      const [dx, dy] = [x - box.lx / 2, y - box.ly / 2];
      const r = Math.hypot(dx, dy);
      const rho = 0.01 + 3 * Math.exp(-(r * r) / (2 * size * size)) * (1 + 0.3 * (random() - 0.5));
      // Circling at the speed that balances the hole's pull, falling to nothing at the hole itself and where the gas runs out.
      const soft = 0.3 * size;
      const turn = (Math.sqrt(this.gravity! * HOLE) * r) / (r * r + soft * soft) ** 0.75 * Math.min(1, rho / 0.1);
      return [rho, (-turn * dy) / (r + 1e-9), (turn * dx) / (r + 1e-9), 0.02 * rho];
    },
    particles(box) {
      return [[box.lx / 2, box.ly / 2, 0, 0, HOLE, 2]];
    },
  },
  {
    // Kelvin-Helmholtz instability: a dense band sliding through thinner gas,
    // with smoothed edges, a ripple to seed the roll-up and noise to break it into turbulence.
    name: "shear layer",
    scale: "no units",
    gamma: 5 / 3,
    ranges: { density: [0.9, 2.1], temperature: [1.1, 2.7], speed: [0, 0.75] },
    at(x, y, box) {
      // The band fills the middle half of the box; a whole number of ripples fits across it.
      const lo = 0.25 * box.ly;
      const hi = 0.75 * box.ly;
      const waves = Math.max(1, Math.round(2 * box.lx));
      const edge = 0.5 * (Math.tanh((y - lo) / 0.01) - Math.tanh((y - hi) / 0.01));
      const ripple = Math.exp(-((y - lo) ** 2) / 0.005) + Math.exp(-((y - hi) ** 2) / 0.005);
      const kick = 0.12 * Math.sin((2 * Math.PI * waves * x) / box.lx) + 0.04 * (random() - 0.5);
      return [1 + edge, -0.5 + edge + 0.04 * (random() - 0.5) * ripple, kick * ripple, 2.5];
    },
  },
  {
    // Sod shock tube, mirrored so it fits a periodic box: high pressure in the middle half.
    name: "shock tube",
    scale: "no units",
    gamma: 1.4,
    // The waves cross the box in a couple of seconds at full speed.
    speed: 0.25,
    ranges: { density: [0.1, 1.05], temperature: [0.65, 1.2], speed: [0, 1] },
    at(x, _y, box) {
      return Math.abs(x / box.lx - 0.5) < 0.25 ? [1, 0, 0, 1] : [0.125, 0, 0, 0.1];
    },
  },
  {
    // Nothing but thin warm gas, with gravity on: somewhere to paint.
    name: "blank canvas",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    ranges: { density: [0.003, 30], temperature: [0, 8], speed: [0, 1.5] },
    at() {
      return [0.01, 0, 0, 0.04];
    },
  },
];

/** Build a scene for a grid: gas sampled at cell centres as conserved values, plus any particles. */
export function sample(scene: Scene, nx: number, ny: number, cellsPerUnit: number): Start {
  const out = new Float32Array(nx * ny * 4);
  const box = { lx: nx / cellsPerUnit, ly: ny / cellsPerUnit };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const [rho, vx, vy, p] = scene.at((i + 0.5) / cellsPerUnit, (j + 0.5) / cellsPerUnit, box);
      const k = (j * nx + i) * 4;
      out[k] = rho;
      out[k + 1] = rho * vx;
      out[k + 2] = rho * vy;
      out[k + 3] = p / (scene.gamma - 1) + 0.5 * rho * (vx * vx + vy * vy);
    }
  }
  const list = scene.particles?.(box) ?? [];
  const particles = new Float32Array(list.length * PARTICLE_FLOATS);
  list.forEach((p, i) => particles.set(p, i * PARTICLE_FLOATS));
  return { state: out, gamma: scene.gamma, gravity: scene.gravity, particles, open: scene.open };
}
