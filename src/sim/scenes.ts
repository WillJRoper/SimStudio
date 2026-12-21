/** Starting states for the gas. Box length is 1; everything is in code units. */

export type FieldName = "density" | "temperature" | "speed";
export const FIELD_NAMES: FieldName[] = ["density", "temperature", "speed"];

export interface Scene {
  name: string;
  gamma: number;
  /** Lowest and highest value shown for each field. */
  ranges: Record<FieldName, [number, number]>;
  /** Primitive state (density, vx, vy, pressure) at a point in the unit box. */
  at(x: number, y: number): [number, number, number, number];
}

export const SCENES: Scene[] = [
  {
    // Kelvin-Helmholtz instability: a dense band sliding through thinner gas,
    // with smoothed edges and a small ripple to seed the roll-up.
    name: "shear layer",
    gamma: 5 / 3,
    ranges: { density: [0.9, 2.1], temperature: [1.1, 2.7], speed: [0, 0.75] },
    at(x, y) {
      const edge = 0.5 * (Math.tanh((y - 0.25) / 0.01) - Math.tanh((y - 0.75) / 0.01));
      const ripple = Math.exp(-((y - 0.25) ** 2) / 0.005) + Math.exp(-((y - 0.75) ** 2) / 0.005);
      return [1 + edge, -0.5 + edge, 0.05 * Math.sin(4 * Math.PI * x) * ripple, 2.5];
    },
  },
  {
    // Sod shock tube, mirrored so it fits a periodic box: high pressure in the middle half.
    name: "shock tube",
    gamma: 1.4,
    ranges: { density: [0.1, 1.05], temperature: [0.65, 1.2], speed: [0, 1] },
    at(x) {
      return Math.abs(x - 0.5) < 0.25 ? [1, 0, 0, 1] : [0.125, 0, 0, 0.1];
    },
  },
];

/** Sample a scene at cell centres and convert to conserved values for the solver. */
export function sample(scene: Scene, n: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const [rho, vx, vy, p] = scene.at((i + 0.5) / n, (j + 0.5) / n);
      const k = (j * n + i) * 4;
      out[k] = rho;
      out[k + 1] = rho * vx;
      out[k + 2] = rho * vy;
      out[k + 3] = p / (scene.gamma - 1) + 0.5 * rho * (vx * vx + vy * vy);
    }
  }
  return out;
}
