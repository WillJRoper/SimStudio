/** Colour maps as evenly spaced stops, lowest value first. */

// ponytail: stops are interpolated linearly, so these are close to matplotlib's
// maps but not exact. Swap in the full 256-entry tables if exactness matters.
const STOPS = {
  plasma: ["#0d0887", "#46039f", "#7201a8", "#9c179e", "#bd3786", "#d8576b", "#ed7953", "#fb9f3a", "#fdca26", "#f0f921"],
  viridis: ["#440154", "#482878", "#3e4989", "#31688e", "#26828e", "#1f9e89", "#35b779", "#6ece58", "#b5de2b", "#fde725"],
  coolwarm: ["#3b4cc0", "#8db0fe", "#dddddd", "#f49a7b", "#b40426"],
  // House maps, built from the interface palette: dark ground up to cream.
  ember: ["#05080a", "#4a1d16", "#e06b4a", "#d6b33e", "#f6f0e4"],
  mint: ["#05080a", "#17403b", "#3f8f80", "#7fc7b6", "#f6f0e4"],
  cream: ["#05080a", "#55626b", "#a3aeb3", "#f6f0e4"],
} as const;

export type MapName = keyof typeof STOPS;
export const MAP_NAMES = Object.keys(STOPS) as MapName[];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** 256-entry RGBA lookup tables for the GPU, one row per name. */
export function lut(names: MapName[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(names.length * 256 * 4);
  names.forEach((name, row) => {
    const stops = STOPS[name].map(rgb);
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * (stops.length - 1);
      const k = Math.min(Math.floor(t), stops.length - 2);
      const f = t - k;
      const at = (row * 256 + i) * 4;
      for (let c = 0; c < 3; c++) out[at + c] = Math.round(stops[k][c] * (1 - f) + stops[k + 1][c] * f);
      out[at + 3] = 255;
    }
  });
  return out;
}

/** The same map as a CSS gradient, lowest value at the bottom. */
export const cssGradient = (name: MapName) => `linear-gradient(to right, ${STOPS[name].join(", ")})`;
