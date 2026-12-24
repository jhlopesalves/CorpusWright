import { dom } from "./dom";
import { toggleLightDarkTheme } from "./appearance";

export function initThemeToggle(): void {
  dom.themeToggle.addEventListener("click", toggleLightDarkTheme);
}

export function closeAppMenu(restoreFocus = false): void {
  if (dom.appMenu.hidden) return;
  dom.appMenu.hidden = true;
  dom.appMenuButton.setAttribute("aria-expanded", "false");
  if (restoreFocus) dom.appMenuButton.focus();
}

export function initAppChrome(): void {
  dom.appMenuButton.addEventListener("click", () => {
    if (!dom.appMenu.hidden) {
      closeAppMenu();
      return;
    }
    dom.appMenu.hidden = false;
    dom.appMenuButton.setAttribute("aria-expanded", "true");
  });

  dom.appMenu.addEventListener("click", (event) => {
    const item = (event.target as Element).closest("button");
    if (item && item.getAttribute("aria-disabled") !== "true") {
      closeAppMenu(dom.appMenu.contains(document.activeElement));
    }
  });

  document.addEventListener("click", (event) => {
    const target = event.target as Node;
    if (!dom.appMenu.contains(target) && !dom.appMenuButton.contains(target)) closeAppMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeAppMenu(true);
  });
}
