/**
 * The edges panel: what each of the four edges of the box does.
 */

import { EDGE_KINDS, EDGE_SAYS, SIDES, type Edge, type Edges, type Side } from "../edges";

/**
 * Build the edges panel inside `panel`.
 *
 * @param panel The element to build the panel in.
 * @param state Gives the edges in use.
 * @param set Called with a choice for one edge.
 * @param wind The sliders for the gas a windy edge blows in, shown only while there is one.
 *
 * @returns A function that brings the panel up to date.
 */
export function edgesPanel(panel: HTMLElement, state: () => Edges, set: (side: Side, edge: Edge) => void, wind: HTMLElement[]): () => void {
  // Start with a line saying what the panel is for
  const about = document.createElement("p");
  about.textContent = "Boundary conditions: what happens at each edge of the box.";

  // One row for each side: its name and a button for each kind of edge
  const rows = SIDES.map((side) => {
    const group = document.createElement("div");
    group.className = "edge-row";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", side);
    const name = document.createElement("span");
    name.textContent = side;

    // Each button says what its kind does when hovered over, and picks it when pressed
    const buttons = EDGE_KINDS.map((kind) => {
      const button = document.createElement("button");
      button.className = "text-button";
      button.textContent = kind;
      button.title = EDGE_SAYS[kind];
      button.onclick = () => set(side, kind);
      return button;
    });
    group.append(name, ...buttons);

    // Hand back the row, with a way to mark which kind this side has
    return { group, show: (edge: Edge) => buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(EDGE_KINDS[i] === edge))) };
  });

  // Below the rows: what the kinds in use do, then the wind sliders under their heading
  const says = document.createElement("p");
  says.className = "edge-says";
  const blown = document.createElement("div");
  blown.className = "edge-wind";
  const heading = document.createElement("p");
  heading.textContent = "the wind";
  blown.append(heading, ...wind);

  // Last of all, a line on what the edges mean for gravity
  const gravity = document.createElement("p");
  gravity.className = "edge-says";
  panel.append(about, ...rows.map((row) => row.group), says, blown, gravity);

  return () => {
    // Mark each side's choice
    const edges = state();
    rows.forEach((row, i) => row.show(edges[SIDES[i]]));

    // One line for each kind in use.
    says.textContent = EDGE_KINDS.filter((kind) => SIDES.some((side) => edges[side] === kind)).map((kind) => `${kind}: ${EDGE_SAYS[kind]}`).join("\n");

    // Is there a windy edge? The wind sliders only show while there is
    blown.hidden = !SIDES.some((side) => edges[side] === "wind");

    // Gravity follows the edges: a box that wraps both ways pulls as an endless grid of copies of
    // itself.
    const wrapped = [edges.left === "wrap", edges.top === "wrap"];
    gravity.textContent = wrapped.every(Boolean)
      ? "Gravity: the box is one of an endless grid of copies, and only what is denser than average pulls."
      : wrapped.some(Boolean)
        ? `Gravity: everything in the box pulls, and the pull carries round the ${wrapped[0] ? "left and right" : "top and bottom"} edges.`
        : "Gravity: the box stands alone in empty space, and everything in it pulls.";
  };
}
