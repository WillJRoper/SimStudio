// What the four edges of the box do. Opposite edges wrap together or not at all.

/** In the order the shaders number them: see WRAP and the rest in gas_common.wgsl. */
export const EDGE_KINDS = ["wrap", "open", "wall", "wind"] as const;
export type Edge = (typeof EDGE_KINDS)[number];

/** In the order the shaders pack them. */
export const SIDES = ["left", "right", "top", "bottom"] as const;
export type Side = (typeof SIDES)[number];
const OPPOSITE: Record<Side, Side> = { left: "right", right: "left", top: "bottom", bottom: "top" };

export type Edges = Record<Side, Edge> & {
  /** The gas a windy edge blows in, in solver units; `temperature` is pressure over density. */
  wind: { speed: number; density: number; temperature: number };
};

const WIND = { speed: 1, density: 1, temperature: 0.05 };
/** The ends of each wind slider, and how far past them a typed value may go. */
export const WIND_ENDS = { speed: [0.1, 10], density: [0.01, 300], temperature: [0.01, 10] } as const;
export const windLimits = (key: keyof typeof WIND_ENDS): [number, number] => [WIND_ENDS[key][0] / 100, WIND_ENDS[key][1] * 100];

/** A box that wraps both ways, or is open on every side. */
export function edgesOf(open = false): Edges {
  const kind: Edge = open ? "open" : "wrap";
  return { left: kind, right: kind, top: kind, bottom: kind, wind: { ...WIND } };
}

/**
 * The edges with one of them changed. Wrapping takes both of a pair, so the edge across
 * the box wraps with it, and falls open when its partner stops wrapping.
 */
export function withEdge(edges: Edges, side: Side, kind: Edge): Edges {
  const across = OPPOSITE[side];
  const other: Edge = kind === "wrap" ? "wrap" : edges[across] === "wrap" ? "open" : edges[across];
  return { ...edges, [side]: kind, [across]: other };
}

/** All four edges as the one number the shaders take: two bits each. */
export const edgeCode = (edges: Edges) => SIDES.reduce((code, side, i) => code + (EDGE_KINDS.indexOf(edges[side]) << (2 * i)), 0);

/** Whether the box wraps round, left-right and top-bottom. */
export const wraps = (edges: Edges): [boolean, boolean] => [edges.left === "wrap", edges.top === "wrap"];

/** What each kind of edge does, for the panel. */
export const EDGE_SAYS: Record<Edge, string> = {
  wrap: "what leaves here comes back in at the edge across the box, and that edge wraps too",
  open: "gas and particles that reach this edge leave for good",
  wall: "gas and particles bounce back off this edge",
  wind: "gas blows in steadily through this edge; stars and dark matter that reach it leave",
};

/** Edges read from a file or a link, or null if they are not edges. */
export function soundEdges(value: unknown): Edges | null {
  const given = value as Partial<Edges> | null;
  if (!given || !SIDES.every((side) => EDGE_KINDS.includes(given[side] as Edge))) return null;
  const wind = { ...WIND };
  for (const key of ["speed", "density", "temperature"] as const) {
    const amount = Number(given.wind?.[key]);
    if (amount > 0 && Number.isFinite(amount)) wind[key] = Math.min(windLimits(key)[1], Math.max(windLimits(key)[0], amount));
  }
  // Taken one edge at a time, so a pair that only half wraps is put right.
  return SIDES.reduce((edges, side) => (given[side] === "wrap" ? edges : withEdge(edges, side, given[side] as Edge)), { ...edgesOf(), wind });
}
