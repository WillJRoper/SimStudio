// Dropdown menus for the top bar.

/** One line of a menu. A `rule` draws a line above it; `checked` shows it as the current choice. */
export interface Item {
  label: string;
  checked?: boolean;
  rule?: boolean;
  /** A class for the line, to set it apart. */
  tone?: string;
  run: () => void;
}

let open: { list: HTMLElement; button: HTMLElement } | null = null;

/** Whether a menu is showing. A press elsewhere while one is only puts it away. */
export const menuOpen = () => !!open;

function close() {
  open?.list.remove();
  open?.button.setAttribute("aria-expanded", "false");
  open = null;
}
addEventListener("pointerdown", (e) => {
  if (open && !open.list.contains(e.target as Node) && !open.button.contains(e.target as Node)) close();
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") close();
});

/** Make `button` open a menu of the items `items` gives at that moment. */
export function menu(button: HTMLElement, items: () => Item[]) {
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.onclick = () => {
    const mine = open?.button === button;
    close();
    if (mine) return;
    const list = document.createElement("div");
    list.className = "menu-list";
    list.setAttribute("role", "menu");
    for (const item of items()) {
      const line = document.createElement("button");
      line.className = `text-button${item.rule ? " rule" : ""}${item.tone ? ` ${item.tone}` : ""}`;
      line.setAttribute("role", "menuitem");
      // The current choice is marked the way a terminal menu marks it.
      line.textContent = `${item.checked ? "•" : " "} ${item.label}`;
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
    button.setAttribute("aria-expanded", "true");
    open = { list, button };
  };
}
