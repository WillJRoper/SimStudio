/**
 * Tests of how solver units read in real ones.
 */

import { expect, test } from "vitest";
import { compact, SCALES, Units } from "./units";

/**
 * Find one of the scales on offer.
 *
 * @param name The scale's name.
 *
 * @returns The scale.
 */
const named = (name: string) => SCALES.find((scale) => scale.name === name)!;

/**
 * If the scaled units are consistent, an orbit at 1 AU round a solar mass takes a year: a check on
 * the whole chain of constants.
 */
test("a planetary system keeps Kepler's law: a year for the orbit at 1 AU", () => {
  // Box 100 AU wide over 100 solver lengths, so one length is 1 AU and one mass a solar mass.
  const units = new Units(named("planetary system"), 100);

  // A circular orbit at radius 1 with G M = 1 takes 2 pi solver times.
  const { label, per } = units.of("time", 2 * Math.PI);
  expect(label).toBe("yr");
  expect(2 * Math.PI * per).toBeCloseTo(1, 2);
  expect(units.tell("speed", 1)).toBe("30 km/s");
});

/**
 * Numbers on the page should come in the unit a person would use, and still read cleanly when the
 * box has no real units.
 */
test("units pick a sensible size and fall back to bare numbers", () => {
  const galaxy = new Units(named("galaxy"), 2);
  expect(galaxy.tell("length", 1)).toBe("50 kpc");
  expect(galaxy.tell("mass", 0.5)).toBe("5e10 M☉");

  // With no real units we get plain numbers to the digits asked for
  const bare = new Units(named("no units"), 2);
  expect(bare.tell("time", 1.23456, 3)).toBe("1.235");
  expect(bare.of("mass")).toEqual({ label: "", per: 1 });

  // And compact numbers keep two figures either way
  expect(compact(1234)).toBe("1200");
  expect(compact(0.0012)).toBe("1.2e-3");
});
