/**
 * Small helpers for the page: finding elements and keeping preferences.
 */

/**
 * Find an element of the page by its id.
 *
 * @param id The element's id.
 *
 * @returns The element, taken to be of the type asked for.
 */
export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * A setting as `key:value` markup, the key dimmed.
 *
 * Both must be safe to put in HTML.
 *
 * @param key The setting's name.
 * @param value What it is set to.
 *
 * @returns The markup.
 */
export const keyed = (key: string, value: string | number) => `<span class="key">${key}:</span>${value}`;

/**
 * Read a saved preference.
 *
 * Storage can be unavailable in private modes.
 *
 * @param key The preference's name.
 *
 * @returns What was saved, or null if nothing was or storage cannot be read.
 */
export function saved(key: string): string | null {
  try {
    return localStorage.getItem(`simstudio.${key}`);
  } catch {
    return null;
  }
}

/**
 * Keep a preference for next time.
 *
 * @param key The preference's name.
 * @param value What to remember.
 */
export function save(key: string, value: string) {
  try {
    localStorage.setItem(`simstudio.${key}`, value);
  } catch {
    // Nothing to do: the preference just will not persist.
  }
}
