import { expect, test } from "vitest";
import { spare } from "./history";

test("a full tape thins its old end first", () => {
  const times = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let n = 0; n < 4; n++) times.splice(spare(times, 8), 1);
  expect(times[0]).toBe(0);
  expect(times.at(-1)).toBe(7);
  // What is left is sparser early than late.
  expect(times[1] - times[0]).toBeGreaterThan(times.at(-1)! - times.at(-2)!);
});
