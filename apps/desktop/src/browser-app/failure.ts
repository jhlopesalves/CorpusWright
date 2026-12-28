/** What the page says of a fault of the engine itself, which has no message for a person. */
export function failure(error: unknown): string {
  if (error instanceof WebAssembly.RuntimeError) {
    return "The calculation stopped. The project as last kept opens again after the page is reloaded.";
  }
  return error instanceof Error ? error.message : String(error);
}
