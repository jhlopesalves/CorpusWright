/**
 * Decisions that the storage of the browser does not have yet.
 *
 * A decision reaches the storage through a worker, and a page that is loaded again in the same
 * instant takes the worker with it. What the project does not have at that moment is therefore
 * noted in the storage that a page writes at once, and is done when the project opens again.
 */
import type { StorageState } from "./messages";

export interface Noted {
  command: string;
  args: Record<string, unknown>;
}

const SETTINGS = "save_prepare_settings_command";
const BEGINNING = "corpuswright-unfinished-";

let last = 0;
/** The decisions on their way, by project, in the order in which they were made. */
const open = new Map<string, Array<{ id: number; command: string; args(): Record<string, unknown>; done: boolean }>>();
let refused = new Set<string>();
/** The projects of which this page noted something. */
const written = new Set<string>();

function write(projectId: string): void {
  const entries = open.get(projectId) ?? [];
  try {
    if (entries.length > 0) {
      localStorage.setItem(BEGINNING + projectId, JSON.stringify(entries.map(({ command, args }) => ({ command, args: args() }))));
      written.add(projectId);
    } else {
      localStorage.removeItem(BEGINNING + projectId);
      written.delete(projectId);
    }
  } catch { /* Without this storage a decision is kept as soon as the worker has it. */ }
}

window.addEventListener("pagehide", () => {
  for (const [projectId, entries] of open) if (entries.length > 0) write(projectId);
});

function cross(projectId: string): void {
  const left = (open.get(projectId) ?? []).filter(({ done }) => !done || refused.has(projectId));
  open.set(projectId, left);
  // A page can come back after it was hidden, and go on.
  if (written.has(projectId)) write(projectId);
}

/** A decision is on its way. The answer says that the project has it, or refuses it. */
export function note(projectId: string, command: string, args: () => Record<string, unknown>): () => void {
  const id = ++last;
  // The settings are written whole, and only the last ones count.
  const before = (open.get(projectId) ?? []).filter((entry) => command !== SETTINGS || entry.command !== SETTINGS);
  open.set(projectId, [...before, { id, command, args, done: false }]);
  return () => {
    for (const entry of open.get(projectId) ?? []) if (entry.id === id) entry.done = true;
    cross(projectId);
  };
}

/** While the storage refuses the project, what the project has is not kept yet. */
export function storageSaid(state: StorageState): void {
  refused = new Set(state.refused);
  for (const projectId of open.keys()) cross(projectId);
}

/** What a page before this one could not finish. */
export function unfinished(projectId: string): Noted[] {
  if (written.has(projectId)) return [];
  try {
    const entries = JSON.parse(localStorage.getItem(BEGINNING + projectId) ?? "[]") as unknown;
    return Array.isArray(entries) ? entries as Noted[] : [];
  } catch {
    return [];
  }
}

/** Projects that the browser no longer has leave nothing behind. */
export function leaveOnly(projectIds: readonly string[]): void {
  const known = new Set(projectIds.map((projectId) => BEGINNING + projectId));
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(BEGINNING) && !known.has(key)) localStorage.removeItem(key);
    }
  } catch { /* Without this storage there is nothing to leave. */ }
}

export function forget(projectId: string): void {
  open.delete(projectId);
  write(projectId);
}
