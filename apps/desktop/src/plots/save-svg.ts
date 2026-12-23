/** Asks where to save an SVG file, and writes it there. The status bar reports the result. */
import { dom } from "../app/dom";
import { invoke, save } from "./export-ipc";

export async function saveSvgFile(name: string, content: () => string | null): Promise<void> {
  const path = await save({
    defaultPath: name,
    filters: [{ name: "SVG", extensions: ["svg"] }],
  });
  if (path === null) return;
  try {
    const text = content();
    if (text === null) return;
    await invoke("save_svg_file_command", { path, content: text });
    dom.statusBar.textContent = `Saved SVG: ${path}`;
  } catch (error) {
    dom.statusBar.textContent = `SVG export error: ${error}`;
    console.error("SVG export error", error);
  }
}
