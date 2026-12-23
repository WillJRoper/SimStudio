import { expect, test } from "vitest";
import { fit, gridFor, pan, screenToWorld, zoomAt } from "./view";

const W = 900;
const H = 600;
const { nx, ny, box } = gridFor(W, H, 512);

test("the grid takes the shape of the canvas", () => {
  expect([nx, ny]).toEqual([480, 320]);
  expect(gridFor(1512, 794, 512)).toMatchObject({ nx: 544, ny: 288 });
  expect(gridFor(H, W, 512).ny).toBe(480);
  expect(box.ly).toBeCloseTo(320 / 480);
});

test("the fitted view shows the whole box and no more", () => {
  const v = zoomAt(fit(W, H, box), 10, 10, W, H, 0.1, box);
  expect(v.scale * W).toBeLessThanOrEqual(box.lx + 1e-9);
  expect(v.scale * H).toBeLessThanOrEqual(box.ly + 1e-9);
  expect(v.scale * W).toBeGreaterThan(0.98 * box.lx);
});

test("zooming keeps the point under the cursor fixed", () => {
  const v = fit(W, H, box);
  const before = screenToWorld(v, 200, 150, W, H, box);
  const after = screenToWorld(zoomAt(v, 200, 150, W, H, 3, box), 200, 150, W, H, box);
  expect(after[0]).toBeCloseTo(before[0]);
  expect(after[1]).toBeCloseTo(before[1]);
});

test("panning moves the world with the drag and wraps around", () => {
  const v = zoomAt(fit(W, H, box), W / 2, H / 2, W, H, 4, box);
  const p = screenToWorld(v, 100, 100, W, H, box);
  const q = screenToWorld(pan(v, 40, -25, W, H, box), 140, 75, W, H, box);
  expect(q[0]).toBeCloseTo(p[0]);
  expect(q[1]).toBeCloseTo(p[1]);
  const far = pan(v, 50 * W, 0, W, H, box);
  expect(far.cx).toBeGreaterThanOrEqual(0);
  expect(far.cx).toBeLessThan(box.lx);
});

test("an open box stops the view at its edges", () => {
  const open = { ...box, wrap: [false, false] as [boolean, boolean] };
  const v = pan(zoomAt(fit(W, H, open), W / 2, H / 2, W, H, 4, open), 50 * W, 50 * H, W, H, open);
  expect(v.cx - (W * v.scale) / 2).toBeCloseTo(0);
  expect(v.cy - (H * v.scale) / 2).toBeCloseTo(0);
});
