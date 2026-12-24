/** Small builders for the elements of the Corpus screen. Text always enters as text, never as markup. */

type Attributes = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined;

const SVG = "http://www.w3.org/2000/svg";

function fill<T extends Element>(element: T, attributes: Attributes, children: Child[]): T {
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.filter((child): child is Node | string => child !== null && child !== undefined));
  return element;
}

export function html<K extends keyof HTMLElementTagNameMap>(
  name: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  return fill(document.createElement(name), attributes, children);
}

/** A length in a drawing. Hundredths of a pixel are enough, and keep the saved file small. */
const drawn = (value: string | number | boolean | null | undefined): typeof value =>
  typeof value === "number" ? Number(value.toFixed(2)) : value;

export function svg<K extends keyof SVGElementTagNameMap>(
  name: K,
  attributes: Attributes = {},
  ...children: Child[]
): SVGElementTagNameMap[K] {
  const rounded = Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, drawn(value)]));
  return fill(document.createElementNS(SVG, name), rounded, children);
}

export function button(className: string, label: Child | Child[], onClick: () => void, attributes: Attributes = {}): HTMLButtonElement {
  const element = html("button", { type: "button", class: className, ...attributes }, ...[label].flat());
  element.addEventListener("click", onClick);
  return element;
}
