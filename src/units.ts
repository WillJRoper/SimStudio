/**
 * What the box stands for.
 *
 * The solver works in scaled units, and gravity and gas dynamics look the same
 * at every size, so a scale only says how its lengths, masses and times read
 * in real units.
 */

/** A box width in parsecs and the mass, in solar masses, of one unit of mass in the solver. */
export interface Scale {
  /** What the scale is called in the interface. */
  name: string;
  /** Width of the box in parsecs; 0 for no real units. */
  width: number;
  /** Solar masses to one solver unit of mass. */
  mass: number;
}

/** An astronomical unit in parsecs. */
export const AU = 1 / 206264.806;

/** The scales on offer, smallest box first, after the one with no real units. */
export const SCALES: Scale[] = [
  { name: "no units", width: 0, mass: 0 },
  { name: "planetary system", width: 100 * AU, mass: 1 },
  { name: "star-forming cloud", width: 10, mass: 1e4 },
  { name: "galaxy", width: 1e5, mass: 1e11 },
  { name: "galaxy cluster", width: 5e6, mass: 1e15 },
];

/** The kinds of quantity that can be shown in real units. */
export type Kind = "length" | "mass" | "time" | "density" | "temperature" | "speed" | "energy" | "rate";

// Newton's constant in pc (km/s)^2 per solar mass, a pc per km/s in years, and
// kelvin per (km/s)^2 for gas of mean particle mass 0.6 protons.
const G = 4.30091e-3;
const PC_PER_KMS = 977_792;
const KELVIN = 0.6 * 121.15;

/** Units to show a kind in, largest last, each as [label, size in the kind's base unit]. */
const LADDERS: Record<Kind, [string, number][]> = {
  length: [["AU", AU], ["pc", 1], ["kpc", 1e3], ["Mpc", 1e6]],
  mass: [["M⊕", 3.003e-6], ["M☉", 1]],
  time: [["yr", 1], ["kyr", 1e3], ["Myr", 1e6], ["Gyr", 1e9]],
  density: [["M☉/pc²", 1]],
  temperature: [["K", 1]],
  speed: [["km/s", 1]],
  // A joule in solar masses times (km/s)^2.
  energy: [["J", 1 / 1.98847e36]],
  rate: [["M☉/yr", 1]],
};

/**
 * A number in two figures, in powers of ten once it is very large or small.
 *
 * @param value The number to write.
 *
 * @returns The number as short text.
 */
export function compact(value: number): string {
  // Zero is just zero
  if (value === 0) return "0";

  // Very large or very small? Then powers of ten, with the clutter trimmed off
  const size = Math.abs(value);
  if (size >= 1e5 || size < 1e-2) return value.toExponential(1).replace("e+", "e").replace(".0e", "e");

  // Otherwise two figures, without any trailing zeros
  return String(Number(value.toPrecision(2)));
}

/** How solver units read at a scale, for a box `lx` solver lengths wide. */
export class Units {
  /**
   * Base units (pc, solar masses, years, ...) to one solver unit of each kind; null with no real
   * units.
   */
  private readonly base: Record<Kind, number> | null;

  /**
   * Work out what one solver unit of each kind comes to at a scale.
   *
   * @param scale The scale the box stands for.
   * @param lx The width of the box in solver lengths.
   */
  constructor(scale: Scale, lx: number) {
    // Does the scale have real units? If not, we're done here
    if (!(scale.width > 0 && scale.mass > 0)) {
      this.base = null;
      return;
    }

    // Parsecs to one solver length
    const length = scale.width / lx;

    // Speeds follow from gravity at a strength of 1: v^2 = G M / L.
    const speed = Math.sqrt((G * scale.mass) / length);

    // Everything else follows from the length, the mass and the speed
    this.base = {
      length,
      mass: scale.mass,
      speed,
      time: (PC_PER_KMS * length) / speed,
      density: scale.mass / length ** 2,
      // The solver's temperature is pressure over density, a speed squared.
      temperature: KELVIN * speed ** 2,
      energy: scale.mass * speed ** 2,
      rate: (scale.mass * speed) / (PC_PER_KMS * length),
    };
  }

  /**
   * The unit that suits a solver value of this kind.
   *
   * @param kind The kind of quantity.
   * @param value The solver value the unit should suit.
   *
   * @returns The unit's label ("" with no real units) and how many of it make one solver unit.
   */
  of(kind: Kind, value = 1): { label: string; per: number } {
    // No real units? Then solver units it is
    if (!this.base) return { label: "", per: 1 };

    // Nothing at all reads in the unit one solver unit would.
    const real = Math.abs(value || 1) * this.base[kind];
    const ladder = LADDERS[kind];

    // The largest unit the value comes to at least half of: half a parsec, not 100,000 AU.
    const [label, size] = [...ladder].reverse().find(([, each]) => real >= 0.5 * each) ?? ladder[0];
    return { label, per: this.base[kind] / size };
  }

  /**
   * A solver value as text with its unit.
   *
   * @param kind The kind of quantity.
   * @param value The value in solver units.
   * @param digits Decimal places to show when there are no real units; compact figures if left out.
   *
   * @returns The value in a suitable unit, with the unit's label when there is one.
   */
  tell(kind: Kind, value: number, digits?: number): string {
    const { label, per } = this.of(kind, value);

    // With real units (or no digits asked for) we write it compactly, otherwise to the digits asked
    const number = digits === undefined || label ? compact(value * per) : value.toFixed(digits);
    return label ? `${number} ${label}` : number;
  }
}
