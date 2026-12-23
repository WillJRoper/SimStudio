/**
 * Pan and zoom maths.
 *
 * The simulation box is measured in world units, with its longer side of
 * length 1. The view never shows more than one box in either direction. A
 * periodic box wraps around as it is panned; an open one stops at its edges.
 * Screen coordinates are CSS pixels from the top-left of the canvas.
 */

export interface View {
  /** World x at the centre of the canvas. */
  cx: number;
  /** World y at the centre of the canvas. */
  cy: number;
  /** World units per CSS pixel. */
  scale: number;
}

/** Side lengths of the simulation box in world units. */
export interface Box {
  lx: number;
  ly: number;
  /** Whether it wraps round, left-right and top-bottom; both unless said. */
  wrap?: [boolean, boolean];
}

const MIN_SCALE = 1e-5;

const wrap = (x: number, length: number) => x - length * Math.floor(x / length);

/**
 * Grid and box matching a canvas shape: about `cells` square cells along the
 * longer side, which has length 1.
 */
export function gridFor(w: number, h: number, cells: number): { nx: number; ny: number; cells: number; box: Box } {
  // The gravity solver halves the grid several times, so sides come in multiples
  // of 32. Of a few lengths near `cells`, take the one whose shorter side lands
  // closest to the canvas shape, so the box fills the canvas with little cropped.
  const shape = Math.min(w, h) / Math.max(w, h);
  let [long, short, miss] = [cells, 32, Infinity];
  for (const tried of [0, -32, 32, -64, 64].map((d) => cells + d)) {
    const side = Math.max(32, Math.round((tried * shape) / 32) * 32);
    if (Math.abs(side / tried - shape) < miss - 1e-9) [long, short, miss] = [tried, side, Math.abs(side / tried - shape)];
  }
  const [nx, ny] = w >= h ? [long, short] : [short, long];
  return { nx, ny, cells: long, box: { lx: nx / long, ly: ny / long } };
}

/** The most zoomed-out view: as much of the box as fits without repeating. */
export function fit(w: number, h: number, box: Box): View {
  return { cx: box.lx / 2, cy: box.ly / 2, scale: Math.min(box.lx / w, box.ly / h) };
}

/** Bring a view centre back to where the box allows it. */
function settle(v: View, w: number, h: number, box: Box): View {
  const [wrapX, wrapY] = box.wrap ?? [true, true];
  const within = (c: number, half: number, length: number) => Math.min(length - half, Math.max(half, c));
  return {
    ...v,
    cx: wrapX ? wrap(v.cx, box.lx) : within(v.cx, (w * v.scale) / 2, box.lx),
    cy: wrapY ? wrap(v.cy, box.ly) : within(v.cy, (h * v.scale) / 2, box.ly),
  };
}

export function screenToWorld(v: View, sx: number, sy: number, w: number, h: number, box: Box): [number, number] {
  return [wrap(v.cx + (sx - w / 2) * v.scale, box.lx), wrap(v.cy + (sy - h / 2) * v.scale, box.ly)];
}

/** Move the view by a drag of (dx, dy) CSS pixels. */
export function pan(v: View, dx: number, dy: number, w: number, h: number, box: Box): View {
  return settle({ ...v, cx: v.cx - dx * v.scale, cy: v.cy - dy * v.scale }, w, h, box);
}

/** Zoom by `factor` (>1 zooms in), keeping the world point under (sx, sy) fixed where the box allows. */
export function zoomAt(v: View, sx: number, sy: number, w: number, h: number, factor: number, box: Box): View {
  const scale = Math.min(fit(w, h, box).scale, Math.max(MIN_SCALE, v.scale / factor));
  const x = v.cx + (sx - w / 2) * v.scale;
  const y = v.cy + (sy - h / 2) * v.scale;
  return settle({ cx: x - (sx - w / 2) * scale, cy: y - (sy - h / 2) * scale, scale }, w, h, box);
}
