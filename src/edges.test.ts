/**
 * Tests of what the edges of the box do: setting them, packing them for the shaders, and checking
 * ones read in.
 */

import { expect, test } from "vitest";
import { edgeCode, edgesOf, soundEdges, withEdge, wraps } from "./edges";

/**
 * Wrapping only makes sense for a pair of edges, so setting one must drag its partner along, and
 * the shader code must follow.
 */
test("each edge is set alone, but wrapping comes in pairs", () => {
  // Wall off the top: the bottom can't wrap alone, so it falls open
  const walled = withEdge(edgesOf(), "top", "wall");
  expect(walled).toMatchObject({ left: "wrap", right: "wrap", top: "wall", bottom: "open" });
  expect(wraps(walled)).toEqual([true, false]);
  expect(edgeCode(walled)).toBe((2 << 4) + (1 << 6));

  // Wrapping the top again takes the bottom with it, whatever it had become
  expect(withEdge(withEdge(walled, "bottom", "wind"), "top", "wrap")).toMatchObject({ top: "wrap", bottom: "wrap" });
  expect(edgeCode(edgesOf(true))).toBe(0b01010101);
});

/**
 * Edges from outside can be half-wrapped, out of range or nonsense, and must be put right or turned
 * away before they reach the solver.
 */
test("edges from a file or link are checked", () => {
  // A top that wraps without its bottom, and a wind with a bad density and no temperature
  const given = { left: "wind", right: "wall", top: "wrap", bottom: "open", wind: { speed: 3, density: -1 } };
  expect(soundEdges(given)).toEqual({ left: "wind", right: "wall", top: "open", bottom: "open", wind: { speed: 3, density: 1, temperature: 0.05 } });
  expect(soundEdges({ ...given, left: "sideways" })).toBeNull();
  expect(soundEdges(null)).toBeNull();
});
