import { expect, test } from "vitest";
import { fitValues } from "./layers";

test("a fitted range takes in the bulk of the values and ignores strays and what a log scale cannot show", () => {
  const values = [...Array.from({ length: 1000 }, (_, i) => 1 + i / 1000), 1e9, 0, -3, NaN];
  const [lo, hi] = fitValues(values, true)!;
  expect(lo).toBeGreaterThan(1);
  expect(hi).toBeLessThan(2.01);
  expect(fitValues([5, 5, 5], false)).toEqual([2.5, 7.5]);
  expect(fitValues([0, -1], true)).toBeNull();
});
