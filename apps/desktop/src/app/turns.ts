/** Do one thing after another, and let the page answer between two of them. */
export function inTurns(things: Array<() => void>): void {
  const [next, ...others] = things;
  if (!next) return;
  setTimeout(() => {
    try { next(); } finally { inTurns(others); }
  });
}
