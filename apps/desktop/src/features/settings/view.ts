import { SITE } from "../../shared/site";
import release from "../../../../../release-metadata.json";
import { DEFAULT_APPEARANCE, FONT_OPTIONS, type AppearancePreference } from "../../app/appearance";

function segments(key: "theme" | "contrast", name: string, values: [string, string][]) {
  return `<div class="settings-row"><span id="settings-${key}">${name}</span><div class="settings-segment" role="group" aria-labelledby="settings-${key}">${values.map(([value, label]) =>
    `<button type="button" data-setting="${key}" data-value="${value}" aria-pressed="false">${label}</button>`).join("")}</div></div>`;
}

function faces(serif: boolean) {
  return FONT_OPTIONS.filter(font => font.serif === serif).map(font =>
    `<label class="settings-face" data-face="${font.id}"><input type="radio" name="settings-face" value="${font.id}"><b>${font.name}</b>${font.lacks !== null && font.lacks !== undefined && font.lacks !== "27 symbols" ? "<small>Phonetic symbols</small>" : ""}</label>`).join("");
}

export function appearancePage() {
  return `${segments("theme", "Theme", [["system", "System"], ["light", "Light"], ["dark", "Dark"]])}
    ${segments("contrast", "Contrast", [["standard", "Standard"], ["high", "High"]])}
    <div class="settings-row"><label for="settings-size">Text size</label><span class="settings-size">
    <input type="range" id="settings-size" min="12" max="20" step="1"><output for="settings-size"></output></span></div>
    <h3>Corpus typeface</h3><p class="settings-note">For words, concordance lines and texts.</p>
    <div class="settings-sample"><p id="settings-sample-text" hidden></p><p lang="und-fonipa">p b t d k ɡ θ ð ʃ ʒ ŋ ɲ ʎ ɾ ʁ ə ɐ̃ ˈ ː ˥ ˩</p></div>
    <p class="settings-note" id="settings-lacks" role="status"></p>
    <fieldset><legend>Serif</legend>${faces(true)}</fieldset>
    <fieldset><legend>Sans serif</legend>${faces(false)}</fieldset>
    <button type="button" class="settings-plain" data-reset>Restore defaults</button>`;
}

function keys(title: string, rows: [string[], string][]) {
  return `<h3>${title}</h3><dl class="settings-keys">${rows.map(([keys, description]) =>
    `<div><dt>${keys.map(key => `<kbd>${key}</kbd>`).join(" ")}</dt><dd>${description}</dd></div>`).join("")}</dl>`;
}

export function keyboardPage(includePrepare = true) {
  return keys("All views", [[["/"], "Search field"], [["←", "→"], "Previous and next view, from the bar"], [["Esc"], "Close the panel or the menu"]])
    + keys("Concordance lines", [[["↑", "↓"], "Previous and next line, with its text"]])
    + (includePrepare ? keys("Text in Prepare", [[["Enter"], "Next occurrence, from Find in text"], [["Shift", "Enter"], "Previous occurrence"]]) : "")
    + keys("Figures", [[["←", "→"], "Previous and next point"], [["Enter"], "Fix the values of the point"], [["Esc"], "Release the point"]]);
}

const REPO = "https://github.com/jhlopesalves/CorpusWright";
const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;

export function citation(version: string) {
  return `Lopes, J. H. (${release.dateReleased.slice(0, 4)}). CorpusWright (Version ${version}) [Computer software]. ${REPO}`;
}

export function aboutPage(version: string) {
  return `<div class="settings-about">${["light", "dark"].map(tone => `<img class="settings-mark-${tone}" src="${import.meta.env.BASE_URL}mark-${tone}.svg" alt="" width="56" height="56">`).join("")}<div>
    <p class="settings-about-name">CorpusWright</p><p class="settings-note">Version ${version}</p></div></div>
    <p>Software for quantitative corpus linguistics. Corpora are processed on this computer.</p>
    <p>Created and maintained by Jhonatan H. Lopes. MIT licence.</p>
    <ul class="settings-links"><li>${link(SITE, "Website")}</li><li>${link(SITE + "quick-start.html", "Documentation")}</li>
    <li>${link(REPO, "Source code")}</li><li>${link(REPO + "/issues", "Report an issue")}</li></ul>
    <h3>Citation</h3><p class="settings-cite">${citation(version)}</p><button type="button" class="settings-plain" data-copy>Copy citation</button>
    <h3>Third-party components</h3><dl class="settings-parts">
    <dt>Annotation</dt><dd>UDPipe models, Universal Dependencies 2.1. English EWT and Portuguese Bosque: CC BY-SA 4.0. French Sequoia: LGPL-LR.</dd>
    <dt>OCR</dt><dd>Tesseract and tessdata_fast models. Apache 2.0. Leptonica. BSD 2-Clause.</dd>
    <dt>PDF</dt><dd>PDFium. BSD 3-Clause. The binary distribution repository: MIT licence.</dd>
    <dt>Stopwords</dt><dd>stopwords-iso. MIT licence.</dd>
    <dt>Typefaces</dt><dd>Manrope, Newsreader and the bundled corpus typefaces. SIL Open Font Licence 1.1.</dd></dl>
    <button type="button" class="settings-plain" data-notices>Full licence texts</button>`;
}

export function isDefault(prefs: AppearancePreference) {
  return Object.keys(DEFAULT_APPEARANCE).every(key => prefs[key as keyof AppearancePreference] === DEFAULT_APPEARANCE[key as keyof AppearancePreference]);
}
