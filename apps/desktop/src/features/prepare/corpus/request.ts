/**
 * The request about the files of the project that is being answered: a choice, an inspection, an
 * import or a check of PDF files. The controls for another one are disabled while it lasts.
 */
let request: Promise<void> | null = null;

export const sourcesBusy = () => request !== null;

const announce = () => window.dispatchEvent(new Event("corpuswright:sources-busy"));

/** Run a request, unless another one is being answered. */
export async function requestSources(work: () => Promise<void>): Promise<void> {
  if (request) return;
  const running = work();
  request = running;
  announce();
  try { await running; } finally { request = null; announce(); }
}

/** Run a request that must not be lost, after the one that is being answered. */
export async function queueSources(work: () => Promise<void>): Promise<void> {
  while (request) await request.catch(() => undefined);
  await requestSources(work);
}
