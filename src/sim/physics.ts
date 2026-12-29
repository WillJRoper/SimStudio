/**
 * The physics settings: which processes are switched on, and how strong.
 *
 * Each process owns its own group of settings, so a new process is a new group
 * here (plus its panel entry and its shader function). Everything is pure:
 * the solver packs these for the GPU in `sim/gas.ts`.
 */

/** Which physics is switched on, and how strong, a group per process. */
export interface Physics {
  /** Self-gravity of gas and particles together. */
  gravity: {
    on: boolean;
    /** The gravitational constant. */
    strength: number;
  };
  /** Gas motion. Off, the gas stays as it is and only its pull is felt. */
  gas: {
    on: boolean;
    /** Adiabatic index: how hard the gas pushes back when squeezed. */
    gamma: number;
  };
  /** Gas radiating its heat away. */
  cooling: {
    on: boolean;
    /** How fast gas cools: the rate goes as this times density squared times the square root of temperature. */
    rate: number;
    /** Temperature at which cooling stops. */
    floor: number;
  };
  /** Dense gas that is flowing together turning into stars. */
  starFormation: {
    on: boolean;
    /** Density above which it does. */
    dense: number;
    /** Share of that gas turned into stars each free-fall time. */
    efficiency: number;
    /** Mass of a new star. */
    starMass: number;
  };
  /** Sinks, black holes among them, swallowing gas. */
  blackHoles: {
    on: boolean;
    /** How fast they swallow it, as a multiple of the orbital rate at their reach. */
    appetite: number;
    /** How far they reach for it, in cells; at most 3. */
    reach: number;
  };
  /** Energy given back to the gas: as heat, as an outward push, or half as each. */
  feedback: {
    /** How new stars give theirs back. */
    starHeat: boolean;
    starKick: boolean;
    /** Energy given back per unit mass of new star. */
    starEnergy: number;
    /** Time over which a new star gives its energy out. */
    burn: number;
    /** The same for black holes as they swallow gas. */
    holeHeat: boolean;
    holeKick: boolean;
    /** Energy given back per unit mass a black hole swallows. */
    holeEnergy: number;
  };
}

/** The name of a process. */
export type Process = keyof Physics;

/** Some of the settings of some of the processes: what a scene, a lesson, a link or the panel changes. */
export type Tuning = { [P in Process]?: Partial<Physics[P]> };

/** Gas and nothing else. */
export const PLAIN: Physics = {
  gravity: { on: false, strength: 1 },
  gas: { on: true, gamma: 5 / 3 },
  cooling: { on: false, rate: 10, floor: 0.01 },
  starFormation: { on: false, dense: 10, efficiency: 0.1, starMass: 5e-5 },
  blackHoles: { on: true, appetite: 1, reach: 2.5 },
  feedback: { starHeat: false, starKick: false, starEnergy: 20, burn: 0.05, holeHeat: false, holeKick: false, holeEnergy: 20 },
};

/**
 * Where each setting lived before they were grouped by process (files and
 * links from back then are still about, so we keep reading them).
 */
const BEFORE: Record<string, [Process, string]> = {
  gravity: ["gravity", "on"],
  strength: ["gravity", "strength"],
  hydro: ["gas", "on"],
  gamma: ["gas", "gamma"],
  cooling: ["cooling", "on"],
  rate: ["cooling", "rate"],
  floor: ["cooling", "floor"],
  forming: ["starFormation", "on"],
  dense: ["starFormation", "dense"],
  efficiency: ["starFormation", "efficiency"],
  starMass: ["starFormation", "starMass"],
  accretion: ["blackHoles", "on"],
  appetite: ["blackHoles", "appetite"],
  reach: ["blackHoles", "reach"],
  starHeat: ["feedback", "starHeat"],
  starKick: ["feedback", "starKick"],
  holeHeat: ["feedback", "holeHeat"],
  holeKick: ["feedback", "holeKick"],
  energy: ["feedback", "starEnergy"],
  sinkEnergy: ["feedback", "holeEnergy"],
  burn: ["feedback", "burn"],
};

/** How far a value from outside may go before the solver stops coping. */
const MOST: Record<string, [number, number]> = { gamma: [1.01, 3], strength: [0.01, 100], efficiency: [0.001, 1], reach: [1, 3] };

/**
 * Apply a tuning on top of some settings.
 *
 * @param base The settings to start from (left untouched).
 * @param tunings What to change, applied in order.
 *
 * @returns The new settings.
 */
export function tuned(base: Physics, ...tunings: Tuning[]): Physics {
  // Copy every group so we never hand back a piece of `base`
  const out = Object.fromEntries(Object.entries(base).map(([process, group]) => [process, { ...group }])) as unknown as Record<string, object>;

  // Lay each tuning over the top, a group at a time
  for (const tuning of tunings) {
    for (const [process, group] of Object.entries(tuning)) Object.assign(out[process], group);
  }
  return out as unknown as Physics;
}

/**
 * Find what differs between two sets of settings.
 *
 * @param from The settings to compare against.
 * @param to The settings as they stand.
 *
 * @returns The tuning that turns `from` into `to`, empty if they agree.
 */
export function changes(from: Physics, to: Physics): Tuning {
  const out: Record<string, Record<string, unknown>> = {};

  // Go through every setting of every process
  for (const [process, group] of Object.entries(to)) {
    for (const [key, value] of Object.entries(group)) {
      // Is this one any different?
      if (value === (from as unknown as Record<string, Record<string, unknown>>)[process][key]) continue;
      (out[process] ??= {})[key] = value;
    }
  }
  return out as Tuning;
}

/**
 * Keep the settings from a link or a file that can be trusted: known ones, of
 * the right kind, within what the solver can take.
 *
 * Both the grouped form and the flat one from before the grouping are read.
 *
 * @param given Whatever the link or file held.
 *
 * @returns The tuning we can safely apply.
 */
export function sound(given: unknown): Tuning {
  const out: Record<string, Record<string, unknown>> = {};

  // Nothing to do if we weren't given settings at all
  if (typeof given !== "object" || given === null) return out;

  /**
   * Keep one setting, if it is one we know and the value is the right kind.
   *
   * @param process The process the setting belongs to.
   * @param key The setting's name within its group.
   * @param value The value given for it.
   */
  const keep = (process: string, key: string, value: unknown) => {
    // Nothing to do if we don't know the setting, or the value is the wrong kind
    const usual = (PLAIN as unknown as Record<string, Record<string, unknown>>)[process]?.[key];
    if (usual === undefined || typeof value !== typeof usual) return;

    // Numbers must be positive and are held within what the solver can take
    if (typeof value === "number") {
      if (!(value > 0) || !Number.isFinite(value)) return;
      const [low, high] = MOST[key] ?? [0, Infinity];
      value = Math.min(high, Math.max(low, value));
    }
    (out[process] ??= {})[key] = value;
  };

  // Take each thing we were given in turn
  for (const [name, value] of Object.entries(given)) {
    // A group of settings for one process?
    if (typeof value === "object" && value !== null) {
      for (const [key, each] of Object.entries(value)) keep(name, key, each);
      continue;
    }

    // The oldest files had one feedback setting for both sources, and said what the gas turns into
    if (name === "feedback" && (value === "heat" || value === "kick")) {
      for (const source of ["star", "hole"]) {
        keep("feedback", `${source}Heat`, value === "heat");
        keep("feedback", `${source}Kick`, value === "kick");
      }
      continue;
    }
    if (name === "forming" && typeof value === "string") {
      keep("starFormation", "on", value === "stars");
      continue;
    }

    // Otherwise it's a flat setting from before the grouping (if we know it)
    const place = BEFORE[name];
    if (place) keep(place[0], place[1], value);
  }
  return out;
}
