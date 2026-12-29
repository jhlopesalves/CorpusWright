/** Whether the application runs at a web address, where the parts that need the desktop are absent. */
export function inBrowser(): boolean {
  return document.documentElement.dataset.surface === "browser-app";
}
