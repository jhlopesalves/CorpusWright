/**
 * One tab at a time for each project. The browser holds the claim for the worker, and frees it when
 * the tab is closed or crashes.
 */

/** A page that is loaded again finds the claim of its former self for a moment. */
const PATIENCE = 1_000;

export class Claims {
  readonly #held = new Map<string, () => void>();

  /** False when the project is open in another tab. */
  claim(projectId: string): Promise<boolean> {
    if (this.#held.has(projectId) || !("locks" in navigator)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const patience = new AbortController();
      const timer = setTimeout(() => patience.abort(), PATIENCE);
      navigator.locks.request(`corpuswright-project-${projectId}`, { signal: patience.signal }, () => {
        clearTimeout(timer);
        return new Promise<void>((release) => {
          this.#held.set(projectId, release);
          resolve(true);
        });
      }).catch(() => resolve(false));
    });
  }

  release(projectId: string): void {
    this.#held.get(projectId)?.();
    this.#held.delete(projectId);
  }
}
