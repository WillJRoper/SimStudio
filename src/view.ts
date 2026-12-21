/**
 * Pan and zoom maths.
 *
 * The simulation domain is the unit square in world coordinates. Screen
 * coordinates are CSS pixels measured from the top-left of the canvas.
 */

export interface View {
  /** World x at the centre of the canvas. */
  cx: number;
  /** World y at the centre of the canvas. */
  cy: number;
  /** World units per CSS pixel. */
  scale: number;
}

const MIN_SCALE = 1e-5;
const MAX_SCALE = 0.02;

/** A view showing the whole domain with a small margin. */
export function fit(w: number, h: number): View {
  return { cx: 0.5, cy: 0.5, scale: 1.08 / Math.min(w, h) };
}

export function screenToWorld(v: View, sx: number, sy: number, w: number, h: number): [number, number] {
  return [v.cx + (sx - w / 2) * v.scale, v.cy + (sy - h / 2) * v.scale];
}

export function worldToScreen(v: View, x: number, y: number, w: number, h: number): [number, number] {
  return [(x - v.cx) / v.scale + w / 2, (y - v.cy) / v.scale + h / 2];
}

/** Move the view by a drag of (dx, dy) CSS pixels. */
export function pan(v: View, dx: number, dy: number): View {
  return { ...v, cx: v.cx - dx * v.scale, cy: v.cy - dy * v.scale };
}

/** Zoom by `factor` (>1 zooms in), keeping the world point under (sx, sy) fixed. */
export function zoomAt(v: View, sx: number, sy: number, w: number, h: number, factor: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale / factor));
  const [x, y] = screenToWorld(v, sx, sy, w, h);
  return { cx: x - (sx - w / 2) * scale, cy: y - (sy - h / 2) * scale, scale };
}
