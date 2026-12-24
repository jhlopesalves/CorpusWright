export const number = (value: number) => value.toLocaleString("en-GB");
export const plural = (value: number, unit: string, many = unit + "s") =>
  `${number(value)} ${value === 1 ? unit : many}`;

export function escape(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function select(key: string, label: string, value: string, options: Record<string, string>) {
  return `<select data-field="${key}" aria-label="${label}">${Object.entries(options).map(([id, name]) =>
    `<option value="${escape(id)}" ${id === value ? "selected" : ""}>${escape(name)}</option>`).join("")}</select>`;
}

export function search(key: string, label: string, value: string) {
  return `<input type="search" data-field="${key}" placeholder="${label}" aria-label="${label}" value="${escape(value)}">`;
}

/** One control with a part for each choice. The keys of the options are the actions. */
export function choice(label: string, chosen: string, options: Record<string, string>) {
  return `<div class="prep-choice" role="group" aria-label="${label}">${Object.entries(options).map(([action, name]) =>
    `<button type="button" data-action="${action}" aria-pressed="${action === chosen}">${name}</button>`).join("")}</div>`;
}

const shapes = { close: "M4.5 4.5l11 11M15.5 4.5l-11 11", prev: "M5 12.5l5-5 5 5", forward: "M5 7.5l5 5 5-5" };
export function icon(action: keyof typeof shapes, label: string) {
  return `<button class="prep-icon" data-action="${action}" aria-label="${label}" title="${label}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="${shapes[action]}"/></svg></button>`;
}

// Reconcile existing nodes in place. Background inspection replies must not
// detach controls while the user is typing, focusing or pressing them.
function identity(node: Node): string | null {
  if (!(node instanceof HTMLElement)) return null;
  const field = node.dataset.action ?? node.dataset.field ?? node.dataset.row;
  if (field !== undefined) return `${node.tagName}:${field}`;
  const control = node.querySelector<HTMLElement>("[data-action],[data-field]");
  return control ? `${node.tagName}:${control.dataset.action ?? control.dataset.field}` : null;
}

function compatible(old: Node, next: Node): boolean {
  return old.nodeType === next.nodeType && old.nodeName === next.nodeName
    && identity(old) === identity(next);
}

function reconcile(parent: Node, incoming: Node, active: Element | null) {
  let cursor = parent.firstChild;
  for (const next of [...incoming.childNodes]) {
    let old = cursor;
    if (identity(next) !== null) {
      while (old && !compatible(old, next)) old = old.nextSibling;
    }
    if (!old || !compatible(old, next)) {
      parent.insertBefore(next, cursor);
      continue;
    }
    if (old !== cursor) parent.insertBefore(old, cursor);
    if (old instanceof Element && next instanceof Element) {
      const selected = next instanceof HTMLSelectElement ? next.value : null;
      for (const attr of [...old.attributes]) if (!next.hasAttribute(attr.name)) old.removeAttribute(attr.name);
      for (const attr of [...next.attributes]) if (old.getAttribute(attr.name) !== attr.value)
        old.setAttribute(attr.name, attr.value);
      reconcile(old, next, active);
      if (old instanceof HTMLInputElement && next instanceof HTMLInputElement) {
        old.checked = next.checked;
        old.indeterminate = next.getAttribute("aria-checked") === "mixed";
        if (old !== active) old.value = next.value;
      } else if (old instanceof HTMLSelectElement && next instanceof HTMLSelectElement) {
        old.value = selected ?? "";
      }
    } else if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    cursor = old.nextSibling;
  }
  while (cursor) {
    const next = cursor.nextSibling;
    parent.removeChild(cursor);
    cursor = next;
  }
}

export function draw(target: HTMLElement, html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const active = document.activeElement;
  const top = target.scrollTop;
  reconcile(target, template.content, active);
  target.querySelectorAll<HTMLInputElement>('[aria-checked="mixed"]').forEach(node => node.indeterminate = true);
  if (active instanceof HTMLElement && target.contains(active) && document.activeElement !== active)
    active.focus({ preventScroll: true });
  target.scrollTop = top;
}
