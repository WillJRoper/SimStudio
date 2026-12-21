import { expect, test } from "vitest";
import { fit, pan, screenToWorld, worldToScreen, zoomAt } from "./view";

const W = 900;
const H = 600;

test("screen to world and back is the identity", () => {
  const v = { cx: 0.3, cy: 0.7, scale: 0.002 };
  const [x, y] = screenToWorld(v, 120, 480, W, H);
  const [sx, sy] = worldToScreen(v, x, y, W, H);
  expect(sx).toBeCloseTo(120);
  expect(sy).toBeCloseTo(480);
});

test("zooming keeps the point under the cursor fixed", () => {
  const v = fit(W, H);
  const before = screenToWorld(v, 200, 150, W, H);
  const after = screenToWorld(zoomAt(v, 200, 150, W, H, 3), 200, 150, W, H);
  expect(after[0]).toBeCloseTo(before[0]);
  expect(after[1]).toBeCloseTo(before[1]);
});

test("panning moves the world with the drag", () => {
  const v = fit(W, H);
  const p = screenToWorld(v, 100, 100, W, H);
  const q = screenToWorld(pan(v, 40, -25), 140, 75, W, H);
  expect(q[0]).toBeCloseTo(p[0]);
  expect(q[1]).toBeCloseTo(p[1]);
});
