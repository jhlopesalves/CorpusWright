/**
 * The views in the bar: which one is current, and moving between them with the pointer or the arrows.
 *
 * What a view shows belongs to its workbench. The planned views carry no identifier and do nothing.
 */
import { dom } from "./dom";
import type { ViewId } from "./state";

function viewButtons(): HTMLButtonElement[] {
  return [...dom.viewNavigation.querySelectorAll<HTMLButtonElement>("[data-view]")];
}

/** Mark the current view, or disable them all when no project is open. */
export function renderViewNavigation(current: ViewId | null): void {
  for (const button of viewButtons()) {
    button.disabled = current === null;
    button.setAttribute("aria-disabled", String(current === null));
    if (button.dataset.view === current) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  }
}

function targetIndex(key: string, index: number, last: number): number | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
      return Math.max(0, index - 1);
    case "ArrowRight":
    case "ArrowDown":
      return Math.min(last, index + 1);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

export function initViewNavigation(openView: (view: ViewId) => void): void {
  dom.viewNavigation.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-view]");
    if (button) openView(button.dataset.view as ViewId);
  });

  dom.viewNavigation.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const buttons = viewButtons();
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const target = index < 0 ? null : targetIndex(event.key, index, buttons.length - 1);
    if (target === null) return;
    event.preventDefault();
    openView(buttons[target].dataset.view as ViewId);
    buttons[target].focus();
  });
}
