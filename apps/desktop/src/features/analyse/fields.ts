/** The controls above a list or a result. Each is made once and keeps its place, its value and its focus. */
import { button, html } from "./corpus/markup";

export interface Field<Value> {
  readonly element: HTMLElement;
  /** Show a value without reporting it. */
  set(value: Value): void;
}

/** A list of values, read with its label as one phrase. */
export function picker<Value extends string>(
  label: string,
  options: ReadonlyArray<readonly [Value, string]>,
  value: Value,
  change: (value: Value) => void,
  visible = true,
): Field<Value> {
  const list = html("select", visible ? {} : { "aria-label": label },
    ...options.map(([id, name]) => html("option", { value: id }, name)));
  list.value = value;
  list.addEventListener("change", () => change(list.value as Value));
  return {
    element: html("label", { class: "field-choice" }, visible ? html("span", {}, label) : null,
      html("span", { class: "field-value" }, list)),
    set: (next) => { list.value = next; },
  };
}

export interface NumberOptions {
  minimum: number;
  maximum?: number;
  /** The word after the number. */
  unit?(value: number): string;
}

/** A whole number. What cannot be read as one goes back to the number that was there. */
export function numberField(
  label: string,
  value: number,
  { minimum, maximum = Number.MAX_SAFE_INTEGER, unit }: NumberOptions,
  change: (value: number) => void,
): Field<number> {
  let current = value;
  const after = html("span");
  const box = html("input", {
    type: "number", inputmode: "numeric", min: minimum, max: maximum === Number.MAX_SAFE_INTEGER ? null : maximum, step: 1,
  });
  const show = (): void => {
    box.value = String(current);
    after.textContent = unit?.(current) ?? "";
  };
  show();
  box.addEventListener("change", () => {
    const read = box.value.trim() === "" ? NaN : Math.trunc(Number(box.value));
    const next = Number.isFinite(read) ? Math.min(maximum, Math.max(minimum, read)) : current;
    const changed = next !== current;
    current = next;
    show();
    if (changed) change(next);
  });
  return {
    element: html("label", { class: "field-number" }, html("span", {}, label), box, unit ? after : null),
    set: (next) => {
      current = next;
      show();
    },
  };
}

export function tick(label: string, value: boolean, change: (value: boolean) => void): Field<boolean> {
  const box = html("input", { type: "checkbox", checked: value });
  box.checked = value;
  box.addEventListener("change", () => change(box.checked));
  return {
    element: html("label", { class: "corpus-check" }, box, label),
    set: (next) => { box.checked = next; },
  };
}

/** Two or more values side by side, of which one is pressed. None is when the value is not among them. */
export function segments<Value extends string>(
  label: string,
  options: ReadonlyArray<readonly [Value, string]>,
  value: Value | null,
  change: (value: Value) => void,
): Field<Value | null> {
  const buttons = options.map(([id, name]) => button("corpus-choice-item", name, () => change(id), { "data-value": id }));
  const set = (next: Value | null): void => {
    for (const each of buttons) each.setAttribute("aria-pressed", String(each.dataset.value === next));
  };
  set(value);
  return { element: html("span", { class: "corpus-choice", role: "group", "aria-label": label }, ...buttons), set };
}

export interface Tabs<Id extends string> {
  readonly element: HTMLElement;
  select(id: Id): void;
}

/** Tabs moved through with the arrows. The panel of each is named by `panelId`. */
export function tabs<Id extends string>(
  label: string,
  options: ReadonlyArray<readonly [Id, string]>,
  panelId: string,
  open: (id: Id) => void,
): Tabs<Id> {
  const buttons = options.map(([id, name]) => button("view-tab", name, () => open(id), {
    role: "tab", id: `${panelId}-tab-${id}`, "aria-controls": panelId, "data-tab": id,
  }));
  const element = html("div", { role: "tablist", "aria-label": label }, ...buttons);
  element.addEventListener("keydown", (event) => {
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const last = buttons.length - 1;
    const target = {
      ArrowLeft: at === 0 ? last : at - 1, ArrowRight: at === last ? 0 : at + 1, Home: 0, End: last,
    }[event.key];
    if (at < 0 || target === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    buttons[target].focus();
    buttons[target].click();
  });
  return {
    element,
    select(id) {
      for (const each of buttons) {
        const selected = each.dataset.tab === id;
        each.setAttribute("aria-selected", String(selected));
        each.tabIndex = selected ? 0 : -1;
      }
    },
  };
}

/** The button inside a field that makes it tell capitals apart. */
export function caseButton(change: () => void): HTMLButtonElement {
  return button("ask-case", "Aa", change, { "aria-pressed": "false", "aria-label": "Case-sensitive", title: "Case-sensitive" });
}
