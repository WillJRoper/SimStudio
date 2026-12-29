/**
 * Help that points at the page: tooltips on hover, and a tour of its parts.
 */

/**
 * Put `box` next to `at` on the first side where it fits whole, else in the middle of the window.
 *
 * @param box The element to place.
 * @param at The rectangle to put it beside.
 * @param sides The sides to try, in order, as words with spaces between: "below", "above", "right",
 *   "left".
 */
function beside(box: HTMLElement, at: DOMRect, sides: string) {
  // How big is the box, and how much room do we leave around it?
  const [w, h, gap] = [box.offsetWidth, box.offsetHeight, 8];

  /**
   * Keep a position far enough inside the window.
   *
   * @param v The position wanted.
   * @param most The furthest it may go.
   *
   * @returns The position, held a gap away from both ends.
   */
  const clamp = (v: number, most: number) => Math.max(gap, Math.min(v, most - gap));

  // Where the box would go on each side of the target
  const spots: Record<string, [number, number]> = {
    below: [clamp(at.left, innerWidth - w), at.bottom + gap],
    above: [clamp(at.left, innerWidth - w), at.top - h - gap],
    right: [at.right + gap, clamp(at.top, innerHeight - h)],
    left: [at.left - w - gap, clamp(at.top, innerHeight - h)],
  };

  /**
   * Whether the box would be whole inside the window at a spot.
   *
   * @param spot The left and top the box would have.
   *
   * @returns True when none of it would be off the window.
   */
  const fits = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x + w <= innerWidth && y + h <= innerHeight;

  // Take the first side that fits (or the middle of the window, if none does)
  const [x, y] = sides.split(" ").map((side) => spots[side]).find(fits) ?? [(innerWidth - w) / 2, (innerHeight - h) / 2];
  box.style.left = `${x}px`;
  box.style.top = `${y}px`;
}

/** How long the mouse rests on something before its tooltip shows, in milliseconds. */
const TIP_DELAY = 500;

/**
 * Whether an element is on show.
 *
 * @param el The element to ask about.
 *
 * @returns True when it takes up any room on the page.
 */
const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;

/**
 * Show every `title` on the page as a tooltip of our own, once the mouse has rested on it a moment.
 *
 * A title of the form "name (key): what it does" is set out as a heading, a key and a line.
 */
export function tooltips() {
  // Make the one tooltip we move around the page, hidden to begin with
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  document.body.append(tip);

  // The timer for a tip that's waiting to show, and when the last one was put away
  let waiting = 0;
  let hidden = 0;

  /** Put the tooltip away, and forget any that was waiting to show. */
  const hide = () => {
    clearTimeout(waiting);

    // Was it showing? Then remember when it went
    if (!tip.hidden) hidden = performance.now();
    tip.hidden = true;
  };

  // A press is the end of wondering what the thing does.
  addEventListener("pointerdown", hide, true);
  addEventListener("pointerover", (e) => {
    // Find what the mouse is over that has something to say (touch and pen get no tips)
    const el = e.pointerType === "mouse" ? (e.target as Element).closest<HTMLElement>("[title], [data-tip]") : null;

    // A button whose menu is open has said what it does.
    if (!el || el.getAttribute("aria-expanded") === "true") return hide();
    clearTimeout(waiting);

    // The browser's own tooltip would come up as well, so the title moves out of its reach.
    if (el.title) {
      el.dataset.tip = el.title;
      if (!el.getAttribute("aria-label")) el.setAttribute("aria-label", el.title);
      el.title = "";
    }

    // Is the title of the form "name (key): what it does"? Then pull it apart
    const [, name, key, does] = /^([^:(]+?) \((.+?)\): (.+)$/s.exec(el.dataset.tip!) ?? [];
    tip.replaceChildren();

    // Do we have a name? Then set out a heading, the key if there is one, and the line
    if (name) {
      const head = document.createElement("b");
      head.textContent = name;
      tip.append(head);
      if (key) {
        const cap = document.createElement("kbd");
        cap.textContent = key;
        tip.append(" ", cap);
      }
      tip.append(document.createElement("br"), does);
    } else {
      // If not, the title goes in as it is
      tip.textContent = el.dataset.tip!;
    }

    // Moving from one thing straight to the next, the tip follows at once; otherwise it waits for
    // the mouse to rest.
    /** Show the tooltip beside what the mouse is over. */
    const show = () => {
      tip.hidden = false;
      const at = el.getBoundingClientRect();

      // A layer's heading is a row of buttons with more rows of them above and below: its tips go
      // out to the side of the panel.
      const panel = el.closest(".layer-head")?.closest(".panel")?.getBoundingClientRect();
      if (panel) beside(tip, new DOMRect(panel.left, at.top, panel.width, at.height), "right below above");
      else beside(tip, at, el.closest(".tools") ? "right below above" : "below above right left");
    };

    // Is a tip showing, or only just gone? Then show at once, otherwise wait
    if (!tip.hidden || performance.now() - hidden < 300) show();
    else waiting = setTimeout(show, TIP_DELAY);
  });

  // Anything else the user does puts the tip away
  for (const event of ["pointerdown", "keydown", "wheel", "blur"]) addEventListener(event, hide, { passive: true });
}

/**
 * One stop on a tour: what to say, and the selector of what to point at (the first match on show).
 */
export interface Stop {
  /** The selector of what to point at; with none, the stop points at nothing. */
  at?: string;
  /** What to say at this stop. */
  say: string;
}

/** Ends the tour that is running, if one is. */
let leave: (() => void) | null = null;

/**
 * Walk through `stops`, dimming the page around each one's target.
 *
 * Stops whose target is not on show are passed over.
 *
 * @param stops The stops of the tour, in order.
 */
export function tour(stops: Stop[]) {
  // Is a tour already running? End it first
  leave?.();

  // Find what each stop points at, and keep the stops that have something to show
  const targets = stops.map((stop) => (stop.at ? [...document.querySelectorAll(stop.at)].find(visible) : null));
  const shown = stops.map((_, i) => i).filter((i) => !stops[i].at || targets[i]);

  // The veil keeps clicks off the page; the ring's shadow dims all but the target.
  const veil = document.createElement("div");
  veil.className = "tour-veil";
  const ring = document.createElement("div");
  ring.className = "tour-ring";
  const box = document.createElement("div");
  box.className = "panel tour";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Tour of the page");

  // What the stop says, and how far through we are
  const text = document.createElement("p");
  const count = document.createElement("span");

  /**
   * Make one of the tour's buttons.
   *
   * @param label The word on the button.
   * @param press What pressing it does.
   *
   * @returns The button.
   */
  const button = (label: string, press: () => void) => {
    const made = document.createElement("button");
    made.className = "word-button";
    made.textContent = label;
    made.onclick = press;
    return made;
  };

  // Which of the shown stops we're on
  let step = 0;

  /**
   * Go to another stop.
   *
   * Going past the last stop ends the tour.
   *
   * @param to The stop to go to, counted among those shown.
   */
  const go = (to: number) => {
    if (to >= shown.length) return leave!();
    step = Math.max(0, to);
    show();
  };

  // The buttons: next (the one to press), back and skip
  const back = button("back", () => go(step - 1));
  const next = button("next", () => go(step + 1));
  next.classList.add("primary");
  const skip = button("skip", () => leave!());

  // Put it all together and onto the page
  const row = document.createElement("div");
  row.className = "tour-row";
  row.append(next, back, skip, count);
  box.append(text, row);
  document.body.append(veil, ring, box);

  /** Show the current stop: its words, its count, and the ring round its target. */
  function show() {
    // Set the words and the count for this stop
    const target = targets[shown[step]];
    text.textContent = stops[shown[step]].say;
    count.textContent = `${step + 1}/${shown.length}`;

    // No going back from the first stop, and the last stop's next button says done
    back.hidden = step === 0;
    next.textContent = step === shown.length - 1 ? "done" : "next";
    const at = target?.getBoundingClientRect();

    // With nothing to point at, the ring shrinks to nothing in the middle and dims the whole page.
    ring.style.left = `${at ? at.left - 4 : innerWidth / 2}px`;
    ring.style.top = `${at ? at.top - 4 : innerHeight / 2}px`;
    ring.style.width = `${at ? at.width + 8 : 0}px`;
    ring.style.height = `${at ? at.height + 8 : 0}px`;

    // Put the box beside the target (with no target, nowhere fits and it lands in the middle)
    beside(box, at ?? new DOMRect(-1e4, -1e4, 0, 0), "right below above left");
    next.focus();
  }

  /**
   * Handle the keyboard while the tour is up: Escape ends it, the arrows move through it.
   *
   * @param e The key press.
   */
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") leave!();
    else if (e.key === "ArrowRight") go(step + 1);
    else if (e.key === "ArrowLeft") go(step - 1);

    // Nothing reaches the page's own shortcuts while the tour is up.
    e.stopPropagation();
  };

  /**
   * Keep an event from reaching the page.
   *
   * @param e The event to stop.
   */
  const stop = (e: Event) => e.stopPropagation();

  // Listen for keys ahead of the page, and keep the ring in place when the window changes size
  addEventListener("keydown", keys, true);
  addEventListener("keyup", stop, true);
  addEventListener("resize", show);

  // Leaving takes everything off the page and stops listening
  leave = () => {
    veil.remove();
    ring.remove();
    box.remove();
    removeEventListener("keydown", keys, true);
    removeEventListener("keyup", stop, true);
    removeEventListener("resize", show);
    leave = null;
  };

  // Ok, show the first stop
  show();
}
