/**
 * Dropdown menus for the top bar.
 *
 * Only one menu shows at a time. A press outside it, or Escape, puts it away.
 */

/** One line of a menu. A `rule` draws a line above it; `checked` shows it as the current choice. */
export interface Item {
  /** The text of the line. */
  label: string;
  /** Whether it is the current choice. */
  checked?: boolean;
  /** Whether a line is drawn above it. */
  rule?: boolean;
  /** A class for the line, to set it apart. */
  tone?: string;
  /** What picking the line does. */
  run: () => void;
}

/** The menu that is showing and the button it belongs to, if one is. */
let open: { list: HTMLElement; button: HTMLElement } | null = null;

/** Whether a menu is showing. A press elsewhere while one is only puts it away. */
export const menuOpen = () => !!open;

/** Put away the menu that is showing, if one is. */
function close() {
  open?.list.remove();
  open?.button.setAttribute("aria-expanded", "false");
  open = null;
}

// A press anywhere outside the menu and its button puts the menu away
addEventListener("pointerdown", (e) => {
  if (open && !open.list.contains(e.target as Node) && !open.button.contains(e.target as Node)) close();
});

// And so does Escape
addEventListener("keydown", (e) => {
  if (e.key === "Escape") close();
});

/**
 * Make `button` open a menu.
 *
 * @param button The button the menu hangs under.
 * @param items Gives the lines of the menu at the moment it opens.
 */
export function menu(button: HTMLElement, items: () => Item[]) {
  // Tell assistive technology what the button does
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.onclick = () => {
    // Is it our own menu that's showing? Then the press just puts it away
    const mine = open?.button === button;
    close();
    if (mine) return;

    // Ok, we need a list. Build it a line at a time
    const list = document.createElement("div");
    list.className = "menu-list";
    list.setAttribute("role", "menu");
    for (const item of items()) {
      const line = document.createElement("button");
      line.className = `text-button${item.rule ? " rule" : ""}${item.tone ? ` ${item.tone}` : ""}`;
      line.setAttribute("role", "menuitem");

      // The current choice is marked the way a terminal menu marks it.
      line.textContent = `${item.checked ? "•" : " "} ${item.label}`;

      // Picking a line puts the menu away first, then does its job
      line.onclick = () => {
        close();
        item.run();
      };
      list.append(line);
    }
    button.after(list);

    // Under its button, and never off the right of the window.
    const at = button.getBoundingClientRect();
    list.style.top = `${at.bottom}px`;

    // No taller than the room under the button: a long list scrolls.
    list.style.maxHeight = `${innerHeight - at.bottom - 8}px`;
    list.style.overflowY = "auto";
    list.style.left = `${Math.max(0, Math.min(at.left, innerWidth - list.offsetWidth))}px`;

    // Done! Remember which menu is showing
    button.setAttribute("aria-expanded", "true");
    open = { list, button };
  };
}
