// Small helpers for the page: finding elements and keeping preferences.

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** A setting as `key:value` markup, the key dimmed. Both must be safe to put in HTML. */
export const keyed = (key: string, value: string | number) => `<span class="key">${key}:</span>${value}`;

/** Read a saved preference; storage can be unavailable in private modes. */
export function saved(key: string): string | null {
  try {
    return localStorage.getItem(`simstudio.${key}`);
  } catch {
    return null;
  }
}

export function save(key: string, value: string) {
  try {
    localStorage.setItem(`simstudio.${key}`, value);
  } catch {
    // Nothing to do: the preference just will not persist.
  }
}
