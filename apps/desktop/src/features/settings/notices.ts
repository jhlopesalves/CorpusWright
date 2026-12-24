import mit from "../../../../../LICENSE?raw";
import notices from "../../../../../THIRD_PARTY_NOTICES.md?raw";

const fontLicences = import.meta.glob("../../../../../third-party/fonts/licenses/*.txt", { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
const otherLicences = import.meta.glob("../../assets/licences/*.txt", { eager: true, query: "?raw", import: "default" }) as Record<string, string>;

export function showNotices() {
  const dialog = document.querySelector<HTMLDialogElement>("#settings-notices")!;
  const content = dialog.querySelector<HTMLElement>(".settings-notices-content")!;
  if (!content.childElementCount) {
    const components = [["CorpusWright", mit], ["Third-party notices", notices],
      ...Object.entries({ ...fontLicences, ...otherLicences }).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1), text])];
    for (const [name, text] of components) {
      const section = document.createElement("details");
      const title = document.createElement("summary");
      title.textContent = name;
      const pre = document.createElement("pre");
      pre.textContent = text;
      section.append(title, pre);
      content.append(section);
    }
    dialog.querySelector("button")!.addEventListener("click", () => dialog.close());
  }
  dialog.showModal();
}
