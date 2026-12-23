// The edges panel: what each of the four edges of the box does.

import { EDGE_KINDS, EDGE_SAYS, SIDES, type Edge, type Edges, type Side } from "../edges";

/**
 * Build the panel inside `panel`. `state` gives the edges in use; `set` is called with a
 * choice for one edge. `wind` holds the sliders for the gas a windy edge blows in,
 * shown only while there is one. Returns a function that brings the panel up to date.
 */
export function edgesPanel(panel: HTMLElement, state: () => Edges, set: (side: Side, edge: Edge) => void, wind: HTMLElement[]): () => void {
  const about = document.createElement("p");
  about.textContent = "Boundary conditions: what happens at each edge of the box.";

  const rows = SIDES.map((side) => {
    const group = document.createElement("div");
    group.className = "edge-row";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", side);
    const name = document.createElement("span");
    name.textContent = side;
    const buttons = EDGE_KINDS.map((kind) => {
      const button = document.createElement("button");
      button.className = "text-button";
      button.textContent = kind;
      button.title = EDGE_SAYS[kind];
      button.onclick = () => set(side, kind);
      return button;
    });
    group.append(name, ...buttons);
    return { group, show: (edge: Edge) => buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(EDGE_KINDS[i] === edge))) };
  });

  const says = document.createElement("p");
  says.className = "edge-says";
  const blown = document.createElement("div");
  blown.className = "edge-wind";
  const heading = document.createElement("p");
  heading.textContent = "the wind";
  blown.append(heading, ...wind);

  const gravity = document.createElement("p");
  gravity.className = "edge-says";
  panel.append(about, ...rows.map((row) => row.group), says, blown, gravity);

  return () => {
    const edges = state();
    rows.forEach((row, i) => row.show(edges[SIDES[i]]));
    // One line for each kind in use.
    says.textContent = EDGE_KINDS.filter((kind) => SIDES.some((side) => edges[side] === kind)).map((kind) => `${kind}: ${EDGE_SAYS[kind]}`).join("\n");
    blown.hidden = !SIDES.some((side) => edges[side] === "wind");
    // Gravity follows the edges: a box that wraps both ways pulls as an endless grid of copies of itself.
    const wrapped = [edges.left === "wrap", edges.top === "wrap"];
    gravity.textContent = wrapped.every(Boolean)
      ? "Gravity: the box is one of an endless grid of copies, and only what is denser than average pulls."
      : wrapped.some(Boolean)
        ? `Gravity: everything in the box pulls, and the pull carries round the ${wrapped[0] ? "left and right" : "top and bottom"} edges.`
        : "Gravity: the box stands alone in empty space, and everything in it pulls.";
  };
}
