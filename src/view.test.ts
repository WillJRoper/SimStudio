import { expect, test } from "vitest";
import { fit, gridFor, pan, screenToWorld, zoomAt } from "./view";

const W = 900;
const H = 600;
const { nx, ny, box } = gridFor(W, H, 512);

test("the grid takes the shape of the canvas", () => {
  expect([nx, ny]).toEqual([512, 344]);
  expect(gridFor(H, W, 512).ny).toBe(512);
  expect(ny % 8).toBe(0);
  expect(box.ly).toBeCloseTo(344 / 512);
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
  const q = screenToWorld(pan(v, 40, -25, box), 140, 75, W, H, box);
  expect(q[0]).toBeCloseTo(p[0]);
  expect(q[1]).toBeCloseTo(p[1]);
  const far = pan(v, 50 * W, 0, box);
  expect(far.cx).toBeGreaterThanOrEqual(0);
  expect(far.cx).toBeLessThan(box.lx);
});
