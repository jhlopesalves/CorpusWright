import { labels, type Method } from "./file-kinds";

export function methodCard(method: Method, selected: boolean, recommended: boolean) {
  return `<button type="button" class="files-method" data-action="method:${method}" role="radio" aria-checked="${selected}" tabindex="${selected ? 0 : -1}">
    <i aria-hidden="true"></i><span><b>${labels[method]}</b>${recommended ? '<small>Recommended</small>' : ""}</span></button>`;
}
