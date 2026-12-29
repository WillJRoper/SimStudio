/**
 * Pan and zoom maths.
 *
 * The simulation box is measured in world units, with its longer side of
 * length 1. The view never shows more than one box in either direction. A
 * periodic box wraps around as it is panned; an open one stops at its edges.
 * Screen coordinates are CSS pixels from the top-left of the canvas.
 */

/** Where the canvas is looking: the world point at its centre and how far it is zoomed. */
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
  /** Width of the box. */
  lx: number;
  /** Height of the box. */
  ly: number;
  /** Whether it wraps round, left-right and top-bottom; both unless said. */
  wrap?: [boolean, boolean];
}

/** The closest the view zooms in, in world units per CSS pixel. */
const MIN_SCALE = 1e-5;

/**
 * Bring a coordinate back into a periodic side.
 *
 * @param x The coordinate, which may be off either end.
 * @param length The length of the side.
 *
 * @returns The same place between 0 and `length`.
 */
const wrap = (x: number, length: number) => x - length * Math.floor(x / length);

/**
 * Grid and box matching a canvas shape.
 *
 * The grid has about `cells` square cells along the longer side, which has length 1.
 *
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param cells Cells wanted along the longer side.
 *
 * @returns The cells across and up, the cells along the longer side, and the box.
 */
export function gridFor(w: number, h: number, cells: number): { nx: number; ny: number; cells: number; box: Box } {
  // The gravity solver halves the grid several times, so sides come in multiples
  // of 32. Of a few lengths near `cells`, take the one whose shorter side lands
  // closest to the canvas shape, so the box fills the canvas with little cropped.
  const shape = Math.min(w, h) / Math.max(w, h);
  let [long, short, miss] = [cells, 32, Infinity];
  for (const tried of [0, -32, 32, -64, 64].map((d) => cells + d)) {
    const side = Math.max(32, Math.round((tried * shape) / 32) * 32);

    // Is this one closer to the canvas shape than the best so far?
    if (Math.abs(side / tried - shape) < miss - 1e-9) [long, short, miss] = [tried, side, Math.abs(side / tried - shape)];
  }

  // Which way round? The longer side goes along the longer side of the canvas
  const [nx, ny] = w >= h ? [long, short] : [short, long];
  return { nx, ny, cells: long, box: { lx: nx / long, ly: ny / long } };
}

/**
 * The most zoomed-out view: as much of the box as fits without repeating.
 *
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param box The simulation box.
 *
 * @returns The view centred on the box.
 */
export function fit(w: number, h: number, box: Box): View {
  return { cx: box.lx / 2, cy: box.ly / 2, scale: Math.min(box.lx / w, box.ly / h) };
}

/**
 * Bring a view centre back to where the box allows it.
 *
 * @param v The view to settle.
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param box The simulation box.
 *
 * @returns The view with its centre wrapped round or held inside the box.
 */
function settle(v: View, w: number, h: number, box: Box): View {
  const [wrapX, wrapY] = box.wrap ?? [true, true];

  /**
   * Hold a view centre far enough from the ends of an open side that the view stays inside.
   *
   * @param c The centre along that side.
   * @param half Half of what the view shows along that side.
   * @param length The length of the side.
   *
   * @returns The centre, moved in if the view would have gone over an edge.
   */
  const within = (c: number, half: number, length: number) => Math.min(length - half, Math.max(half, c));

  // A periodic side wraps round, an open one stops at its edges
  return {
    ...v,
    cx: wrapX ? wrap(v.cx, box.lx) : within(v.cx, (w * v.scale) / 2, box.lx),
    cy: wrapY ? wrap(v.cy, box.ly) : within(v.cy, (h * v.scale) / 2, box.ly),
  };
}

/**
 * The world point under a point on the canvas.
 *
 * @param v The view.
 * @param sx Screen x in CSS pixels.
 * @param sy Screen y in CSS pixels.
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param box The simulation box.
 *
 * @returns The world x and y, wrapped into the box.
 */
export function screenToWorld(v: View, sx: number, sy: number, w: number, h: number, box: Box): [number, number] {
  return [wrap(v.cx + (sx - w / 2) * v.scale, box.lx), wrap(v.cy + (sy - h / 2) * v.scale, box.ly)];
}

/**
 * Move the view by a drag of (dx, dy) CSS pixels.
 *
 * @param v The view before the drag.
 * @param dx How far the pointer moved across, in CSS pixels.
 * @param dy How far the pointer moved down, in CSS pixels.
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param box The simulation box.
 *
 * @returns The view after the drag.
 */
export function pan(v: View, dx: number, dy: number, w: number, h: number, box: Box): View {
  return settle({ ...v, cx: v.cx - dx * v.scale, cy: v.cy - dy * v.scale }, w, h, box);
}

/**
 * Zoom by `factor`, keeping the world point under (sx, sy) fixed where the box allows.
 *
 * @param v The view before the zoom.
 * @param sx Screen x of the point to zoom about, in CSS pixels.
 * @param sy Screen y of the point to zoom about, in CSS pixels.
 * @param w Width of the canvas in CSS pixels.
 * @param h Height of the canvas in CSS pixels.
 * @param factor How much to zoom by (>1 zooms in).
 * @param box The simulation box.
 *
 * @returns The view after the zoom.
 */
export function zoomAt(v: View, sx: number, sy: number, w: number, h: number, factor: number, box: Box): View {
  // The new scale, no further out than the whole box and no further in than the limit
  const scale = Math.min(fit(w, h, box).scale, Math.max(MIN_SCALE, v.scale / factor));

  // Where in the world is the pointer now? (unwrapped, so the centre moves smoothly)
  const x = v.cx + (sx - w / 2) * v.scale;
  const y = v.cy + (sy - h / 2) * v.scale;

  // Put the centre where that point stays under the pointer at the new scale
  return settle({ cx: x - (sx - w / 2) * scale, cy: y - (sy - h / 2) * scale, scale }, w, h, box);
}
