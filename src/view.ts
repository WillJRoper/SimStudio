/**
 * Pan and zoom maths.
 *
 * The simulation box is periodic and measured in world units, with its longer
 * side of length 1. The view never shows more than one box in either
 * direction, and panning wraps around. Screen coordinates are CSS pixels from
 * the top-left of the canvas.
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
}

const MIN_SCALE = 1e-5;

const wrap = (x: number, length: number) => x - length * Math.floor(x / length);

/** Grid and box matching a canvas shape: `cells` square cells along the longer side. */
export function gridFor(w: number, h: number, cells: number): { nx: number; ny: number; box: Box } {
  // The solver works in blocks of 8 cells.
  const short = Math.max(8, Math.round((cells * Math.min(w, h)) / Math.max(w, h) / 8) * 8);
  const [nx, ny] = w >= h ? [cells, short] : [short, cells];
  return { nx, ny, box: { lx: nx / cells, ly: ny / cells } };
}

/** The most zoomed-out view: as much of the box as fits without repeating. */
export function fit(w: number, h: number, box: Box): View {
  return { cx: box.lx / 2, cy: box.ly / 2, scale: Math.min(box.lx / w, box.ly / h) };
}

export function screenToWorld(v: View, sx: number, sy: number, w: number, h: number, box: Box): [number, number] {
  return [wrap(v.cx + (sx - w / 2) * v.scale, box.lx), wrap(v.cy + (sy - h / 2) * v.scale, box.ly)];
}

/** Move the view by a drag of (dx, dy) CSS pixels. */
export function pan(v: View, dx: number, dy: number, box: Box): View {
  return { ...v, cx: wrap(v.cx - dx * v.scale, box.lx), cy: wrap(v.cy - dy * v.scale, box.ly) };
}

/** Zoom by `factor` (>1 zooms in), keeping the world point under (sx, sy) fixed. */
export function zoomAt(v: View, sx: number, sy: number, w: number, h: number, factor: number, box: Box): View {
  const scale = Math.min(fit(w, h, box).scale, Math.max(MIN_SCALE, v.scale / factor));
  const x = v.cx + (sx - w / 2) * v.scale;
  const y = v.cy + (sy - h / 2) * v.scale;
  return { cx: wrap(x - (sx - w / 2) * scale, box.lx), cy: wrap(y - (sy - h / 2) * scale, box.ly), scale };
}
