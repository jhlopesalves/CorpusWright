import { dom } from "./dom.ts";
import { invoke } from "./system-ipc.ts";

export const APPEARANCE_STORAGE_KEY = "corpuswright.appearance.v1";
const SYSTEM_UI_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DEFAULT_MONO_STACK = '"Source Code Pro", ui-monospace, SFMono-Regular, Consolas, monospace';
export type ThemeVariant = "light" | "dark";
export type ThemeMode = ThemeVariant | "system";
export interface AppearancePreference {
  theme: ThemeMode;
  contrast: "standard" | "high";
  face: string;
  size: number;
}
export const THEME_FAMILIES = [
  { id: "wright", name: "Wright" },
  { id: "high-contrast", name: "High contrast" },
];

interface FontOption {
  id: string;
  name: string;
  family: string;
  serif: boolean;
  lacks: string | null | undefined;
}

export const FONT_OPTIONS: FontOption[] = [
  { id: "newsreader", name: "Newsreader", family: "Newsreader", serif: true, lacks: null },
  { id: "charis-sil", name: "Charis SIL", family: "Charis SIL", serif: true, lacks: "" },
  { id: "gentium-plus", name: "Gentium", family: "Gentium Plus", serif: true, lacks: "" },
  { id: "literata", name: "Literata", family: "Literata", serif: true, lacks: null },
  { id: "noto-serif", name: "Noto Serif", family: "Noto Serif", serif: true, lacks: "↗ ↘" },
  { id: "source-serif-4", name: "Source Serif 4", family: "Source Serif 4", serif: true, lacks: null },
  { id: "atkinson-hyperlegible", name: "Atkinson Hyperlegible", family: "Atkinson Hyperlegible", serif: false, lacks: null },
  { id: "fira-sans", name: "Fira Sans", family: "Fira Sans", serif: false, lacks: "↗ ↘ ꜛ ꜜ" },
  { id: "ibm-plex-sans", name: "IBM Plex Sans", family: "IBM Plex Sans", serif: false, lacks: null },
  { id: "inter", name: "Inter", family: "Inter", serif: false, lacks: "27 symbols" },
  { id: "lexend", name: "Lexend", family: "Lexend", serif: false, lacks: null },
  { id: "noto-sans", name: "Noto Sans", family: "Noto Sans", serif: false, lacks: "↗ ↘" },
  { id: "open-sans", name: "Open Sans", family: "Open Sans", serif: false, lacks: null },
  { id: "roboto", name: "Roboto", family: "Roboto", serif: false, lacks: null },
  { id: "source-sans-3", name: "Source Sans 3", family: "Source Sans 3", serif: false, lacks: "˥ ˦ ˧ ˨ ˩ ꜛ" },
  { id: "system-ui", name: "System typeface", family: "system-ui", serif: false, lacks: undefined },
];

export const DEFAULT_APPEARANCE: Readonly<AppearancePreference> = {
  theme: "system", contrast: "standard", face: "newsreader", size: 16,
};

export function fontOption(id: string): FontOption {
  return FONT_OPTIONS.find(font => font.id === id) ?? FONT_OPTIONS[0];
}

export function fontStack(font: FontOption): string {
  const primary = font.id === "system-ui" ? "system-ui" : `"${font.family}"`;
  return `${primary}, "Charis SIL", ${font.serif ? "Georgia, serif" : "sans-serif"}`;
}

export function missingSymbols(font: FontOption): string {
  if (font.lacks === "") return "Complete for the International Phonetic Alphabet.";
  if (font.lacks === undefined) return "Symbols absent from the system typeface are drawn in Charis SIL.";
  if (font.lacks === null) return `Most phonetic symbols are absent from ${font.name}. They are drawn in Charis SIL.`;
  return `Absent from ${font.name}: ${font.lacks}. Drawn in Charis SIL.`;
}

const legacyLightIds = new Set([
  "light", "repository-light", "solar-paper", "graphite-day", "retro-paper",
  "sepia-reading", "moss-day", "clear-day", "spectrum-paper", "cloud-desk",
  "amber-paper", "mineral-chalk", "studio-light",
]);
const legacyDarkIds = new Set([
  "dark", "repository-dark", "solar-night", "graphite-desk", "retro-console",
  "high-contrast", "moss-desk", "clear-night", "spectrum-ink", "cloud-night",
  "ink-amber", "mineral-slate", "studio-dark",
]);

function legacyFace(value: unknown): string {
  if (typeof value !== "string" || value.startsWith('"Source Sans 3"')) return DEFAULT_APPEARANCE.face;
  if (value === SYSTEM_UI_STACK) return "system-ui";
  return FONT_OPTIONS.find(font => value.startsWith(`"${font.family}",`))?.id ?? DEFAULT_APPEARANCE.face;
}

/** Carry the old paired themes and reading face into the personal settings. */
export function normaliseAppearance(value: unknown): AppearancePreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_APPEARANCE };
  const raw = value as Record<string, unknown>;
  const legacy = "themeFamilyId" in raw || "themeId" in raw || "fontFamily" in raw || "fontSize" in raw;
  const mode = legacy ? raw.themeVariant ?? (legacyLightIds.has(String(raw.themeId)) ? "light"
    : legacyDarkIds.has(String(raw.themeId)) ? "dark" : "system") : raw.theme;
  const theme = mode === "light" || mode === "dark" || mode === "system" ? mode : DEFAULT_APPEARANCE.theme;
  const contrast = legacy ? (raw.themeFamilyId === "high-contrast" || raw.themeId === "high-contrast" ? "high" : "standard")
    : raw.contrast === "high" ? "high" : "standard";
  const face = legacy ? legacyFace(raw.fontFamily) : fontOption(String(raw.face)).id;
  const size = legacy ? raw.fontSize : raw.size;
  return { theme, contrast, face, size: typeof size === "number" && Number.isFinite(size)
    ? Math.min(20, Math.max(12, Math.round(size))) : DEFAULT_APPEARANCE.size };
}

export function readAppearancePreference(): AppearancePreference {
  try {
    const preference = normaliseAppearance(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? "null"));
    if (document.documentElement.dataset.surface === "playground") {
      const theme = localStorage.getItem("theme");
      if (theme === "light" || theme === "dark") preference.theme = theme;
    }
    return preference;
  } catch { return { ...DEFAULT_APPEARANCE }; }
}

function systemVariant(): ThemeVariant {
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
export function activeVariant(preference: AppearancePreference): ThemeVariant {
  return preference.theme === "system" ? systemVariant() : preference.theme;
}

let current = readAppearancePreference();
let fontGeneration = 0;

export function currentAppearance(): AppearancePreference { return { ...current }; }

export function applyAppearancePreference(preference: AppearancePreference): void {
  const next = normaliseAppearance(preference);
  const root = document.documentElement;
  const variant = activeVariant(next);
  root.dataset.theme = `${next.contrast === "high" ? "high-contrast" : "wright"}-${variant}`;
  root.style.setProperty("--cw-font-mono", DEFAULT_MONO_STACK);
  root.style.setProperty("--cw-font-size-base", `${next.size}px`);
  root.style.setProperty("--cw-font-scale", String(next.size / 16));
  const label = `Switch to ${variant === "light" ? "dark" : "light"} variant`;
  dom.themeToggle.title = label;
  dom.themeToggle.setAttribute("aria-label", label);

  const font = fontOption(next.face);
  const generation = ++fontGeneration;
  const setFace = () => {
    if (generation === fontGeneration) root.style.setProperty("--cw-font-corpus", fontStack(font));
  };
  // Measure corpus drawings only after the selected bundled face is loaded.
  if (font.id !== "system-ui" && document.fonts?.load) {
    void document.fonts.load(`400 20px "${font.family}"`).then(setFace, setFace);
  } else setFace();

  if ("__TAURI_INTERNALS__" in window) {
    const titleBarColor = getComputedStyle(root).getPropertyValue("--cw-native-titlebar-color").trim();
    void invoke("set_window_titlebar_color", { color: titleBarColor }).catch(() => {});
  }
}

export function setAppearance(change: Partial<AppearancePreference>): AppearancePreference {
  current = normaliseAppearance({ ...current, ...change });
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(current));
    if (document.documentElement.dataset.surface === "playground") {
      localStorage.setItem("theme", activeVariant(current));
    }
  } catch { /* This window retains the choice. */ }
  applyAppearancePreference(current);
  document.dispatchEvent(new Event("appearance-changed"));
  return currentAppearance();
}

export function toggleLightDarkTheme(): void {
  setAppearance({ theme: activeVariant(current) === "light" ? "dark" : "light" });
}

export function initAppearance(): void {
  current = readAppearancePreference();
  applyAppearancePreference(current);
  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (current.theme === "system") applyAppearancePreference(current);
  });
}
