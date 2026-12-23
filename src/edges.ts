// What the edges of the box do: chosen separately for left-right and for top-bottom.

/** In the order the shaders number them: see WRAP and the rest in gas_common.wgsl. */
export const EDGE_KINDS = ["wrap", "open", "wall", "wind"] as const;
export type Edge = (typeof EDGE_KINDS)[number];

export interface Edges {
  /** The left and right edges. */
  x: Edge;
  /** The top and bottom edges. */
  y: Edge;
  /** The gas a windy edge blows in, in solver units; `temperature` is pressure over density. */
  wind: { speed: number; density: number; temperature: number };
}

const WIND = { speed: 1, density: 1, temperature: 0.05 };

/** A box that wraps both ways, or is open both ways. */
export const edgesOf = (open = false): Edges => ({ x: open ? "open" : "wrap", y: open ? "open" : "wrap", wind: { ...WIND } });

/** Both directions as the one number the shaders take. */
export const edgeCode = (edges: Edges) => EDGE_KINDS.indexOf(edges.x) + 4 * EDGE_KINDS.indexOf(edges.y);

/** Whether each direction wraps round. */
export const wraps = (edges: Edges): [boolean, boolean] => [edges.x === "wrap", edges.y === "wrap"];

/** What each kind of edge does, for the panel. */
export const EDGE_SAYS: Record<Edge, string> = {
  wrap: "what leaves one side comes back in at the other",
  open: "gas and particles that reach the edge leave for good",
  wall: "gas and particles bounce back off the edge",
  wind: "gas blows in steadily at one side and out at the other",
};

/** Edges read from a file or a link, or null if they are not edges. */
export function soundEdges(value: unknown): Edges | null {
  const given = value as Partial<Edges> | null;
  if (!given || !EDGE_KINDS.includes(given.x as Edge) || !EDGE_KINDS.includes(given.y as Edge)) return null;
  const wind = { ...WIND };
  for (const key of ["speed", "density", "temperature"] as const) {
    const amount = Number(given.wind?.[key]);
    if (amount > 0 && Number.isFinite(amount)) wind[key] = amount;
  }
  return { x: given.x as Edge, y: given.y as Edge, wind };
}
