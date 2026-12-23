import { expect, test } from "vitest";
import { edgeCode, edgesOf, soundEdges, wraps } from "./edges";

test("edges pack into one number and say which way they wrap", () => {
  const edges = { ...edgesOf(), y: "wall" as const };
  expect(edgeCode(edges)).toBe(8);
  expect(wraps(edges)).toEqual([true, false]);
  expect(edgeCode(edgesOf(true))).toBe(5);
});

test("edges from a file or link are checked", () => {
  expect(soundEdges({ x: "wind", y: "wall", wind: { speed: 3, density: -1 } })).toEqual({ x: "wind", y: "wall", wind: { speed: 3, density: 1, temperature: 0.05 } });
  expect(soundEdges({ x: "sideways", y: "wall" })).toBeNull();
  expect(soundEdges(null)).toBeNull();
});
