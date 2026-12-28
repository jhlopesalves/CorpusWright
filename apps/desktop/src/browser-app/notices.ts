/** What the page has to say that no screen of the application says, below the bar of the window. */
import type { StorageStatus } from "./messages";

const NOT_KEPT: Record<Exclude<StorageStatus, "kept">, string> = {
  unavailable: "This project is not being kept. The browser has no storage available.",
  failed: "The last changes are not stored yet. The browser refused them, and storing is tried again.",
};
const NO_STORAGE = "The browser has no storage available. New projects are not kept.";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  created.textContent = text;
  return created;
}

const region = element("div");
region.className = "browser-notices";
const storage = element("p");
storage.id = "browser-storage-status";
storage.setAttribute("role", "alert");
const notOpened = element("section");
notOpened.id = "browser-not-opened";
notOpened.setAttribute("role", "status");
const work = element("section");
work.id = "browser-work";
work.hidden = true;
region.append(storage, work, notOpened);

let status: StorageStatus = "kept";
let project = false;
let left: { pdf: string[]; other: string[] } = { pdf: [], other: [] };

function draw(): void {
  storage.textContent = status === "kept" ? "" : project ? NOT_KEPT[status] : NO_STORAGE;
  storage.hidden = status === "kept";
}

export function initNotices(): void {
  document.querySelector(".frame-bar")!.append(region);
  draw();
  hideNotOpened();
}

/** Shorter work than this needs no word. In milliseconds. */
const SHORT = 200;

export interface ShownWork {
  /** How many of the parts are done. */
  at(done: number, total: number): void;
  end(): void;
}

/** Show work that takes long, with how far it is and a way to leave it, until it ends. */
export function showWork(name: string, cancel: () => void): ShownWork {
  const title = element("p", name);
  title.setAttribute("role", "status");
  const meter = element("progress");
  meter.setAttribute("aria-label", name);
  // The numbers change many times a second, and only the name is announced.
  const amount = element("span");
  const stop = element("button", "Cancel");
  stop.type = "button";
  stop.setAttribute("aria-label", `Cancel: ${name}`);
  stop.addEventListener("click", () => {
    stop.disabled = true;
    cancel();
  });
  const parts = [title, meter, amount, stop];
  const timer = setTimeout(() => {
    work.replaceChildren(...parts);
    work.hidden = false;
  }, SHORT);
  return {
    at(done, total) {
      meter.max = Math.max(1, total);
      meter.value = done;
      amount.textContent = `${done.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")}`;
    },
    end() {
      clearTimeout(timer);
      if (title.parentElement !== work) return;
      work.replaceChildren();
      work.hidden = true;
    },
  };
}

export function showStorage(next: StorageStatus): void {
  status = next;
  draw();
}

/** Without a project there is nothing that could be lost yet. */
export function projectShown(shown: boolean): void {
  project = shown;
  draw();
}

function list(names: string[], one: string, many: string, reason: string): HTMLElement[] {
  if (names.length === 0) return [];
  const items = element("ul");
  items.append(...names.map((name) => element("li", name)));
  const count = names.length.toLocaleString("en-GB");
  return [element("p", `${count} ${names.length === 1 ? one : many} not opened. ${reason}`), items];
}

/** Name the files that were left out of a choice, with those of the choices before it. */
export function showNotOpened(pdf: string[], other: string[]): void {
  const joined = (before: string[], next: string[]) => [...new Set([...before, ...next])].sort();
  left = { pdf: joined(left.pdf, pdf), other: joined(left.other, other) };
  if (left.pdf.length + left.other.length === 0) return;
  const close = element("button", "Close");
  close.type = "button";
  close.setAttribute("aria-label", "Close the list of files not opened");
  close.addEventListener("click", hideNotOpened);
  const text = element("div");
  text.append(
    ...list(left.pdf, "PDF file", "PDF files", "PDF files are supported in the desktop application."),
    ...list(left.other, "file", "files", "Plain text, HTML and Word files are supported."),
  );
  notOpened.replaceChildren(text, close);
  notOpened.hidden = false;
}

export function hideNotOpened(): void {
  left = { pdf: [], other: [] };
  notOpened.replaceChildren();
  notOpened.hidden = true;
}
