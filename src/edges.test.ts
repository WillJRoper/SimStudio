import { expect, test } from "vitest";
import { edgeCode, edgesOf, soundEdges, withEdge, wraps } from "./edges";

test("each edge is set alone, but wrapping comes in pairs", () => {
  const walled = withEdge(edgesOf(), "top", "wall");
  expect(walled).toMatchObject({ left: "wrap", right: "wrap", top: "wall", bottom: "open" });
  expect(wraps(walled)).toEqual([true, false]);
  expect(edgeCode(walled)).toBe((2 << 4) + (1 << 6));
  expect(withEdge(withEdge(walled, "bottom", "wind"), "top", "wrap")).toMatchObject({ top: "wrap", bottom: "wrap" });
  expect(edgeCode(edgesOf(true))).toBe(0b01010101);
});

test("edges from a file or link are checked", () => {
  const given = { left: "wind", right: "wall", top: "wrap", bottom: "open", wind: { speed: 3, density: -1 } };
  expect(soundEdges(given)).toEqual({ left: "wind", right: "wall", top: "open", bottom: "open", wind: { speed: 3, density: 1, temperature: 0.05 } });
  expect(soundEdges({ ...given, left: "sideways" })).toBeNull();
  expect(soundEdges(null)).toBeNull();
});
