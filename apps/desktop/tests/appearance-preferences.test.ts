type Listener = (event: { key?: string; type: string }) => void;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  add(token: string): void {
    this.tokens.add(token);
  }

  remove(token: string): void {
    this.tokens.delete(token);
  }

  contains(token: string): boolean {
    return this.tokens.has(token);
  }
}

class FakeStyle {
  readonly values = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
}

class FakeElement {
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, Listener[]>();
  readonly style = new FakeStyle();
  readonly attributes = new Map<string, string>();
  children: FakeElement[] = [];
  disabled = false;
  innerHTML = "";
  tabIndex = 0;
  textContent = "";
  title = "";
  value = "";
  valueAsNumber = Number.NaN;
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children = children;
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  focus(): void {}

  dispatch(type: string, event: { key?: string; type: string } = { type }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakeStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const elements = new Map<string, FakeElement>();
const documentListeners = new Map<string, Listener[]>();
const root = new FakeElement("html");

function element(id: string): FakeElement {
  let existing = elements.get(id);
  if (!existing) {
    existing = new FakeElement(id);
    if (id === "appearance-modal") {
      existing.classList.add("hidden");
    }
    elements.set(id, existing);
  }
  return existing;
}

function documentAddEventListener(type: string, listener: Listener): void {
  const listeners = documentListeners.get(type) ?? [];
  listeners.push(listener);
  documentListeners.set(type, listeners);
}

globalThis.document = {
  documentElement: root,
  getElementById: element,
  querySelector: () => new FakeElement("query"),
  querySelectorAll: () => [],
  createElement: (tagName: string) => new FakeElement(tagName),
  addEventListener: documentAddEventListener,
} as unknown as Document;

globalThis.localStorage = new FakeStorage() as unknown as Storage;

const appearance = await import("../src/app/appearance.ts");
const { normaliseAppearance, DEFAULT_APPEARANCE, fontStack, FONT_OPTIONS } = appearance;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
assert(same(normaliseAppearance(null), DEFAULT_APPEARANCE), "No preference uses the defaults");
assert(same(normaliseAppearance({ theme: "invalid", size: "20", face: "unknown" }), DEFAULT_APPEARANCE),
  "Damaged fields use the defaults");
assert(same(normaliseAppearance({ themeFamilyId: "high-contrast", themeVariant: "light", fontFamily: '"Source Sans 3", system-ui', fontSize: 18 }),
  { theme: "light", contrast: "high", face: "newsreader", size: 18 }), "Carry size, contrast and explicit light; replace the old default font");
assert(same(normaliseAppearance({ themeId: "sepia-reading", fontFamily: '"Gentium Plus", Gentium, Georgia, serif', fontSize: 12 }),
  { theme: "light", contrast: "standard", face: "gentium-plus", size: 12 }), "Old aliases and custom faces migrate");
assert(normaliseAppearance({ theme: "system", size: 20, face: "system-ui" }).theme === "system", "System persists");
assert(normaliseAppearance({ size: 99 }).size === 20, "Upper limit");
assert(normaliseAppearance({ size: 5 }).size === 12, "Lower limit");
assert(FONT_OPTIONS.length === 16, "Exactly sixteen choices");
for (const font of FONT_OPTIONS) {
  assert(fontStack(font).includes('"Charis SIL"'), "All choices include the phonetic fallback");
}
localStorage.setItem(appearance.APPEARANCE_STORAGE_KEY, "{bad");
assert(same(appearance.readAppearancePreference(), DEFAULT_APPEARANCE), "Damaged storage uses defaults");
localStorage.setItem(appearance.APPEARANCE_STORAGE_KEY, JSON.stringify({ theme: "dark", contrast: "high", size: 14, face: "roboto" }));
assert(same(appearance.readAppearancePreference(), { theme: "dark", contrast: "high", face: "roboto", size: 14 }), "Current preferences round trip");
