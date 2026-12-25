/** What fills the window while a corpus opens: its name, what is being done and how far it has gone. */
const app = document.getElementById("app")!;
const cover = document.getElementById("playground-cover")!;
const title = cover.querySelector("h1")!;
const description = document.getElementById("playground-cover-description")!;
const bar = cover.querySelector("progress")!;
const status = document.getElementById("playground-cover-status")!;
const still = matchMedia("(prefers-reduced-motion: reduce)");

export function initCover(cancel: () => void): void {
  cover.querySelector("button")!.addEventListener("click", cancel);
}

export function showCover(name: string, about = ""): void {
  title.textContent = name;
  description.textContent = about;
  cover.classList.remove("is-leaving");
  cover.hidden = false;
  app.inert = true;
  title.focus();
}

/** The share is that of the download. Without one, the bar shows only that the work goes on. */
export function sayOnCover(text: string, share: number | null = null): void {
  // The same words written again would be announced again.
  if (status.textContent !== text) status.textContent = text;
  if (share === null) bar.removeAttribute("value");
  else bar.value = share;
}

/** Leaves the corpus in view once its screen has been drawn. */
export function leaveCover(): void {
  app.inert = false;
  document.querySelector<HTMLElement>(".frame-bar")!.focus();
  cover.classList.add("is-leaving");
  setTimeout(() => { if (cover.classList.contains("is-leaving")) cover.hidden = true; }, still.matches ? 0 : 320);
}
