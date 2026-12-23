// Help that points at the page: tooltips on hover, and a tour of its parts.

/** Put `box` next to `at` on the first side where it fits whole, else in the middle of the window. */
function beside(box: HTMLElement, at: DOMRect, sides: string) {
  const [w, h, gap] = [box.offsetWidth, box.offsetHeight, 8];
  const clamp = (v: number, most: number) => Math.max(gap, Math.min(v, most - gap));
  const spots: Record<string, [number, number]> = {
    below: [clamp(at.left, innerWidth - w), at.bottom + gap],
    above: [clamp(at.left, innerWidth - w), at.top - h - gap],
    right: [at.right + gap, clamp(at.top, innerHeight - h)],
    left: [at.left - w - gap, clamp(at.top, innerHeight - h)],
  };
  const fits = ([x, y]: [number, number]) => x >= 0 && y >= 0 && x + w <= innerWidth && y + h <= innerHeight;
  const [x, y] = sides.split(" ").map((side) => spots[side]).find(fits) ?? [(innerWidth - w) / 2, (innerHeight - h) / 2];
  box.style.left = `${x}px`;
  box.style.top = `${y}px`;
}

// How long the mouse rests on something before its tooltip shows, in milliseconds.
const TIP_DELAY = 500;

const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;

/**
 * Show every `title` on the page as a tooltip of our own, once the mouse has rested on it a moment.
 * A title of the form "name (key): what it does" is set out as a heading, a key and a line.
 */
export function tooltips() {
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  document.body.append(tip);
  let waiting = 0;
  let hidden = 0;
  const hide = () => {
    clearTimeout(waiting);
    if (!tip.hidden) hidden = performance.now();
    tip.hidden = true;
  };

  // A press is the end of wondering what the thing does.
  addEventListener("pointerdown", hide, true);
  addEventListener("pointerover", (e) => {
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
    const [, name, key, does] = /^([^:(]+?) \((.+?)\): (.+)$/s.exec(el.dataset.tip!) ?? [];
    tip.replaceChildren();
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
      tip.textContent = el.dataset.tip!;
    }
    // Moving from one thing straight to the next, the tip follows at once; otherwise it waits for the mouse to rest.
    const show = () => {
      tip.hidden = false;
      const at = el.getBoundingClientRect();
      // A layer's heading is a row of buttons with more rows of them above and below: its tips go out to the side of the panel.
      const panel = el.closest(".layer-head")?.closest(".panel")?.getBoundingClientRect();
      if (panel) beside(tip, new DOMRect(panel.left, at.top, panel.width, at.height), "right below above");
      else beside(tip, at, el.closest(".tools") ? "right below above" : "below above right left");
    };
    if (!tip.hidden || performance.now() - hidden < 300) show();
    else waiting = setTimeout(show, TIP_DELAY);
  });
  for (const event of ["pointerdown", "keydown", "wheel", "blur"]) addEventListener(event, hide, { passive: true });
}

/** One stop on a tour: what to say, and the selector of what to point at (the first match on show). */
export interface Stop {
  at?: string;
  say: string;
}

let leave: (() => void) | null = null;

/** Walk through `stops`, dimming the page around each one's target. Stops whose target is not on show are passed over. */
export function tour(stops: Stop[]) {
  leave?.();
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
  const text = document.createElement("p");
  const count = document.createElement("span");
  const button = (label: string, press: () => void) => {
    const made = document.createElement("button");
    made.className = "word-button";
    made.textContent = label;
    made.onclick = press;
    return made;
  };
  let step = 0;
  const go = (to: number) => {
    if (to >= shown.length) return leave!();
    step = Math.max(0, to);
    show();
  };
  const back = button("back", () => go(step - 1));
  const next = button("next", () => go(step + 1));
  next.classList.add("primary");
  const skip = button("skip", () => leave!());
  const row = document.createElement("div");
  row.className = "tour-row";
  row.append(next, back, skip, count);
  box.append(text, row);
  document.body.append(veil, ring, box);

  function show() {
    const target = targets[shown[step]];
    text.textContent = stops[shown[step]].say;
    count.textContent = `${step + 1}/${shown.length}`;
    back.hidden = step === 0;
    next.textContent = step === shown.length - 1 ? "done" : "next";
    const at = target?.getBoundingClientRect();
    // With nothing to point at, the ring shrinks to nothing in the middle and dims the whole page.
    ring.style.left = `${at ? at.left - 4 : innerWidth / 2}px`;
    ring.style.top = `${at ? at.top - 4 : innerHeight / 2}px`;
    ring.style.width = `${at ? at.width + 8 : 0}px`;
    ring.style.height = `${at ? at.height + 8 : 0}px`;
    beside(box, at ?? new DOMRect(-1e4, -1e4, 0, 0), "right below above left");
    next.focus();
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") leave!();
    else if (e.key === "ArrowRight") go(step + 1);
    else if (e.key === "ArrowLeft") go(step - 1);
    // Nothing reaches the page's own shortcuts while the tour is up.
    e.stopPropagation();
  };
  const stop = (e: Event) => e.stopPropagation();
  addEventListener("keydown", keys, true);
  addEventListener("keyup", stop, true);
  addEventListener("resize", show);
  leave = () => {
    veil.remove();
    ring.remove();
    box.remove();
    removeEventListener("keydown", keys, true);
    removeEventListener("keyup", stop, true);
    removeEventListener("resize", show);
    leave = null;
  };
  show();
}
