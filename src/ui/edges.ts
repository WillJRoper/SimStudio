// The edges panel: what the left-right and the top-bottom edges of the box do.

import { EDGE_KINDS, EDGE_SAYS, type Edge, type Edges } from "../edges";

/**
 * Build the panel inside `panel`. `state` gives the edges in use; `set` is called with a
 * choice for one direction. `wind` holds the sliders for the gas a windy edge blows in,
 * shown only while there is one. Returns a function that brings the panel up to date.
 */
export function edgesPanel(panel: HTMLElement, state: () => Edges, set: (axis: "x" | "y", edge: Edge) => void, wind: HTMLElement[]): () => void {
  const about = document.createElement("p");
  about.textContent = "Boundary conditions: what happens at the edges of the box, chosen for each direction.";

  const direction = (axis: "x" | "y", label: string) => {
    const group = document.createElement("div");
    group.className = "edge-row";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const name = document.createElement("span");
    name.textContent = label;
    const buttons = EDGE_KINDS.map((kind) => {
      const button = document.createElement("button");
      button.className = "text-button";
      button.textContent = kind;
      button.title = kind === "wind" ? `${EDGE_SAYS.wind}: ${axis === "x" ? "left to right" : "top to bottom"}` : EDGE_SAYS[kind];
      button.onclick = () => set(axis, kind);
      return button;
    });
    const says = document.createElement("p");
    says.className = "edge-says";
    group.append(name, ...buttons);
    return { group, says, show: (edge: Edge) => {
      buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(EDGE_KINDS[i] === edge)));
      says.textContent = edge === "wind" ? `gas blows in at the ${axis === "x" ? "left" : "top"} and out at the ${axis === "x" ? "right" : "bottom"}` : EDGE_SAYS[edge];
    } };
  };
  const across = direction("x", "left and right");
  const down = direction("y", "top and bottom");

  const blown = document.createElement("div");
  blown.className = "edge-wind";
  const heading = document.createElement("p");
  heading.textContent = "the wind";
  blown.append(heading, ...wind);

  const gravity = document.createElement("p");
  gravity.className = "edge-says";
  panel.append(about, across.group, across.says, down.group, down.says, blown, gravity);

  return () => {
    const edges = state();
    across.show(edges.x);
    down.show(edges.y);
    blown.hidden = edges.x !== "wind" && edges.y !== "wind";
    // Gravity follows the edges: a box that wraps both ways pulls as an endless grid of copies of itself.
    gravity.textContent =
      edges.x === "wrap" && edges.y === "wrap"
        ? "Gravity: the box is one of an endless grid of copies, and only what is denser than average pulls."
        : "Gravity: the box stands alone in empty space, and everything in it pulls.";
  };
}
