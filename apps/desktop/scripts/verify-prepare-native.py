"""Drive the compiled Tauri window and real file-system IPC on a Linux X display."""

import argparse
from collections import deque
import base64
import json
import re
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image, ImageDraw, ImageFont


def wait_for(predicate, description: str, timeout: float = 90):
    """Wait until a visible UI condition is satisfied, not for a fixed delay."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        result = predicate()
        if result:
            return result
        time.sleep(0.25)
    raise AssertionError(f"Timed out: {description}")


def xdotool(*args: str) -> str:
    """Use the X display for the native GTK folder chooser."""
    return subprocess.check_output(["xdotool", *args], text=True).strip()


def accessible_nodes():
    """Visit the live AT-SPI tree breadth first; transient nodes can disappear."""
    import pyatspi
    from gi.repository import GLib

    queue = deque([pyatspi.Registry.getDesktop(0)])
    while queue:
        node = queue.popleft()
        try:
            for index in range(node.childCount):
                child = node.getChildAtIndex(index)
                if child is not None:
                    queue.append(child)
            yield node
        except (LookupError, RuntimeError, GLib.Error):
            continue


def click_accessible(name: str, *, role: str | None = None,
                     sensitive: bool = False):
    """Click the named visible native control, not an assumed screen coordinate."""
    import pyatspi
    from gi.repository import GLib

    def position():
        for node in accessible_nodes():
            try:
                if node.name != name or role and node.getRoleName() != role:
                    continue
                states = node.getState()
                if not states.contains(pyatspi.STATE_SHOWING):
                    continue
                if sensitive and not states.contains(pyatspi.STATE_SENSITIVE):
                    continue
                bounds = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                if bounds.x >= 0 and bounds.y >= 0 and bounds.width > 0 and bounds.height > 0:
                    return bounds.x + bounds.width // 2, bounds.y + bounds.height // 2
            except (LookupError, RuntimeError, NotImplementedError, GLib.Error):
                continue
        return None

    try:
        x, y = wait_for(position, f"native control: {name}", 30)
    except AssertionError:
        print("Available native controls:", flush=True)
        for node in accessible_nodes():
            try:
                if node.name and node.getState().contains(pyatspi.STATE_SHOWING):
                    print(f"  {node.getRoleName()}: {node.name}", flush=True)
            except (LookupError, RuntimeError, GLib.Error):
                continue
        raise
    xdotool("mousemove", "--sync", str(x), str(y))
    xdotool("click", "1")
    print(f"Native chooser: {name}", flush=True)


class NativeWindow:
    """WebDriver commands against Tauri's actual WebKit webview."""

    def __init__(self, binary: Path, output: Path):
        self.output = output
        self.session = ""
        self.log = (output / "driver.log").open("w")
        self.manager = subprocess.Popen(["openbox"], stdout=self.log, stderr=self.log)
        self.driver = subprocess.Popen(["tauri-driver"], stdout=self.log, stderr=self.log)
        try:
            wait_for(self.ready, "tauri-driver status", 30)
            result = self.request("POST", "/session", {
                "capabilities": {"alwaysMatch": {
                    "browserName": "wry",
                    "tauri:options": {"application": str(binary.resolve())},
                }},
            })
            self.session = result["sessionId"]
        except Exception:
            self.close()
            raise

    @staticmethod
    def request(method: str, path: str, data=None):
        """Send a W3C WebDriver command and propagate protocol failures."""
        request = Request(
            f"http://127.0.0.1:4444{path}",
            data=None if data is None else json.dumps(data).encode(),
            headers={"Content-Type": "application/json"},
            method=method,
        )
        try:
            with urlopen(request, timeout=180) as response:
                result = json.load(response)
        except HTTPError as error:
            raise RuntimeError(f"{method} {path}: {error.read().decode()}") from error
        value = result["value"]
        if isinstance(value, dict) and value.get("error"):
            raise RuntimeError(value)
        return value

    def ready(self):
        try:
            return self.request("GET", "/status").get("ready", True)
        except (URLError, RuntimeError):
            return False

    def command(self, method: str, path: str, data=None):
        return self.request(method, f"/session/{self.session}{path}", data)

    def script(self, source: str, *args):
        return self.command("POST", "/execute/sync", {"script": source, "args": args})

    def visible(self, selector: str) -> bool:
        return self.script(
            "const el = document.querySelector(arguments[0]);"
            "return !!el && !!el.getClientRects().length && "
            "getComputedStyle(el).visibility !== 'hidden';", selector,
        )

    def text(self, selector: str) -> str:
        return self.script(
            "return document.querySelector(arguments[0])?.innerText ?? '';", selector,
        )

    def click(self, selector: str):
        wait_for(lambda: self.visible(selector), f"visible {selector}")
        element = self.command("POST", "/element", {"using": "css selector", "value": selector})
        self.command("POST", f"/element/{element['element-6066-11e4-a52e-4f735466cecf']}/click", {})

    def field(self, selector: str, value: str):
        wait_for(lambda: self.visible(selector), f"visible {selector}")
        element = self.command("POST", "/element", {"using": "css selector", "value": selector})
        path = f"/element/{element['element-6066-11e4-a52e-4f735466cecf']}"
        if value:
            self.command("POST", path + "/clear", {})
            self.command("POST", path + "/value", {"text": value, "value": list(value)})
        else:
            # WebKitWebDriver rejects an empty send-keys payload. Use the
            # actual input's keyboard clearing action so its input event fires.
            self.click(selector)
            xdotool("key", "--clearmodifiers", "ctrl+a", "BackSpace")
        wait_for(lambda: self.script("return document.querySelector(arguments[0]).value === arguments[1];",
                                     selector, value), f"field value: {selector}")

    def capture(self, name: str):
        """Save both the actual webview image and the complete active native window."""
        # Wait for layout and the compositor to present the updated view.
        self.command("POST", "/execute/async", {
            "script": "const done=arguments[arguments.length-1]; requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));",
            "args": [],
        })
        png = self.command("GET", "/screenshot")
        (self.output / f"{name}-webview.png").write_bytes(base64.b64decode(png))
        subprocess.run(["scrot", "-u", "-o", str(self.output / f"{name}-window.png")], check=True)
        print(f"Captured {name}", flush=True)

    def bundled_fonts(self):
        """Require actual loaded faces, not a successful fallback check."""
        result = self.command("POST", "/execute/async", {
            "script": """
                const done = arguments[arguments.length - 1];
                Promise.all(["Manrope", "Newsreader"].map(async family => {
                    const faces = await document.fonts.load("16px " + family);
                    return [family, faces.length, faces.every(face => face.status === "loaded")];
                })).then(done, error => done(String(error)));
            """,
            "args": [],
        })
        assert isinstance(result, list) and len(result) == 2, f"Bundled fonts: {result}"
        assert all(count > 0 and loaded for _, count, loaded in result), result
        print("Bundled fonts loaded:", result, flush=True)

    def prepare_controls(self, filters=None):
        result = self.script(r"""
            const luminance = colour => {
                const rgb = colour.match(/[\d.]+/g).map(Number).slice(0, 3);
                const linear = rgb.map(value => {
                    const s = value / 255;
                    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
            };
            const tabs = [...document.querySelectorAll("#preparation [role=tab]")];
            return {
                colours: tabs.map(tab => getComputedStyle(tab).color),
                underlines: tabs.map(tab => getComputedStyle(tab).boxShadow !== "none"),
                selected: tabs.map(tab => tab.getAttribute("aria-selected") === "true"),
                filters: [...document.querySelectorAll("#preparation .prep-tabs select")]
                    .map(select => {
                        const style = getComputedStyle(select);
                        const foreground = luminance(style.color);
                        const background = luminance(style.backgroundColor);
                        return [style.appearance, (Math.max(foreground, background) + 0.05) /
                            (Math.min(foreground, background) + 0.05)];
                    }),
            };
        """)
        others = {colour for colour, chosen in zip(result["colours"], result["selected"]) if not chosen}
        assert len(others) == 1 and len(set(result["colours"])) == 2, result
        assert result["underlines"] == result["selected"], result
        if filters is not None:
            assert len(result["filters"]) == filters, result
        assert all(appearance == "none" and contrast >= 4.5
                   for appearance, contrast in result["filters"]), result
        print("Native Prepare controls:", result, flush=True)

    def start_contrast(self):
        """Check the actual start controls against their painted backgrounds."""
        failures = self.script(r"""
            const luminance = colour => {
                const values = colour.match(/[\d.]+/g).map(Number).slice(0, 3);
                const linear = values.map(value => {
                    const s = value / 255;
                    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
            };
            const failures = [];
            const controls = document.querySelectorAll("#welcome-screen button:not(.primary-btn), #project-create-language");
            for (const control of controls) {
                if (!control.getClientRects().length || control.disabled) continue;
                const style = getComputedStyle(control);
                let background = style.backgroundColor;
                for (let node = control.parentElement;
                    background === "rgba(0, 0, 0, 0)" && node; node = node.parentElement) {
                    background = getComputedStyle(node).backgroundColor;
                }
                const contrast = (Math.max(luminance(style.color), luminance(background)) + 0.05) /
                    (Math.min(luminance(style.color), luminance(background)) + 0.05);
                if (style.appearance !== "none" || contrast < 4.5) {
                    failures.push([control.textContent, style.appearance, contrast]);
                }
            }
            return failures;
        """)
        assert not failures, f"Start control contrast: {failures}"

    def resize(self, width: int):
        """Resize the real X11 window; assert the corresponding webview fits."""
        window = xdotool("search", "--onlyvisible", "--name", "^CorpusWright$").splitlines()[0]
        xdotool("windowactivate", "--sync", window)
        xdotool("windowsize", window, str(width), "800")
        wait_for(
            lambda: abs(self.script("return innerWidth") - width) < 40,
            f"window width {width}",
        )
        assert self.script("return document.documentElement.scrollWidth <= innerWidth + 1"), (
            f"Horizontal overflow at {width}"
        )

    def reader_variant(self, variant: str):
        """Select a text mode explicitly before naming its screenshot."""
        selector = f'#preparation [data-action="{variant}"]'
        self.click(selector)
        wait_for(lambda: self.visible(f'{selector}[aria-pressed="true"]'),
                 f"{variant} text mode")

    def theme(self, variant: str):
        if not self.script("return document.documentElement.dataset.theme").endswith(variant):
            self.click("#theme-toggle")
        wait_for(lambda: self.script("return document.documentElement.dataset.theme").endswith(variant),
                 f"{variant} theme")

    def theme_family(self, family: str):
        self.click("#settings-button")
        self.click("#settings-appearance")
        self.click(f'[data-setting="contrast"][data-value="{"high" if family == "high-contrast" else "standard"}"]')
        self.click(".settings-close")
        wait_for(lambda: self.script("return document.documentElement.dataset.theme").startswith(family),
                 f"{family} theme")

    def folder_chooser(self, selector: str, directory: Path):
        """Select a path by its exact name in the real GTK file chooser."""
        before = xdotool("getactivewindow")
        self.script("document.querySelector(arguments[0]).click();", selector)
        dialog = wait_for(
            lambda: (wid if (wid := xdotool("getactivewindow")) != before else None),
            "native folder chooser", 30,
        )
        xdotool("windowfocus", "--sync", dialog)
        # Select the exact fixture directory from Home. No nested navigation
        # or location-entry completion is needed.
        assert directory.resolve().parent == Path.home(), "Stage native fixtures directly in Home"
        click_accessible("Home", role="label")
        click_accessible(directory.name, role="table cell")
        click_accessible("Open", role="push button", sensitive=True)
        wait_for(lambda: xdotool("getactivewindow") != dialog, "folder chooser closes", 30)

    def cancel_chooser(self, selector: str):
        before = xdotool("getactivewindow")
        self.script("document.querySelector(arguments[0]).click();", selector)
        dialog = wait_for(lambda: (wid if (wid := xdotool("getactivewindow")) != before else None),
                          "native chooser to cancel", 30)
        click_accessible("Cancel", role="push button", sensitive=True)
        wait_for(lambda: xdotool("getactivewindow") != dialog, "cancelled chooser closes", 30)

    def open_project(self, directory: Path, name: str, expected_sources: int):
        """Discover files, then create a fresh project through the actual start page."""
        wait_for(lambda: self.visible("#project-create-add-folder"), "welcome page")
        self.folder_chooser("#project-create-add-folder", directory)
        wait_for(lambda: self.visible("#project-create-form"), "new project form")
        assert not (directory / ".corpuswright" / "project.json").exists(), "Inspection created a project prematurely"
        assert self.text("#project-create-source-summary").startswith(f"{expected_sources:,} files"), self.text("#project-create-source-summary")
        assert self.text("#project-create-root") == str(directory.resolve())
        self.start_contrast()
        self.capture("start-found-" + directory.name + "-light")
        self.script("document.querySelector('#project-create-root').scrollIntoView({block:'center'})")
        self.capture("start-form-" + directory.name + "-light")
        self.script("document.querySelector('#welcome-screen').scrollTop = 0")
        self.theme("dark")
        self.start_contrast()
        self.capture("start-found-" + directory.name + "-dark")
        self.script("document.querySelector('#project-create-root').scrollIntoView({block:'center'})")
        self.capture("start-form-" + directory.name + "-dark")
        self.script("document.querySelector('#welcome-screen').scrollTop = 0")
        self.theme("light")
        self.field("#project-create-name", name)
        self.click("#project-create-language")
        xdotool("key", "--clearmodifiers", "Home", "Down", "Return")
        wait_for(lambda: self.script("return document.querySelector('#project-create-language').value === 'en'"),
                 "English project language")
        self.click("#confirm-project-create-btn")

        def imported():
            if self.visible("#confirm-source-import-btn"):
                if "mixed" in directory.name:
                    self.capture("files-to-add-light")
                    self.script("document.querySelector('#theme-toggle').click()")
                    wait_for(lambda: self.script("return document.documentElement.dataset.theme").endswith("dark"), "dark import dialogue")
                    self.capture("files-to-add-dark")
                    self.script("document.querySelector('#theme-toggle').click()")
                    wait_for(lambda: self.script("return document.documentElement.dataset.theme").endswith("light"), "light import dialogue")
                self.click("#confirm-source-import-btn")
            return (
                self.visible("#preparation")
                and self.text("#prep-tab-texts").strip().endswith(str(expected_sources))
            )

        wait_for(imported, f"import {expected_sources} sources", 240)
        self.settled()
        assert (directory / ".corpuswright" / "project.json").is_file(), "No real project manifest"
        print(f"{name}: {self.text('.prep-top p')}", flush=True)

    def settled(self):
        wait_for(
            lambda: bool(re.search(r"[1-9][\d,]* tokens?", self.text(".prep-top p")))
            and not re.search(r"Updating|Scanning", self.text(".prep-top small")),
            "real preparation totals and scan", 240,
        )
        assert not self.text("#preparation [role=alert]").strip()
        assert not self.visible("#preparation .prep-alert"), "An empty alert must not occupy space"

    def open_source(self, name: str):
        self.click("#prep-tab-texts")
        self.field('#preparation [data-field="filter"]', name)
        # Large corpora start with folded groups.
        if self.visible('#file-list [data-action^="fold:"][aria-expanded="false"]'):
            self.click('#file-list [data-action^="fold:"][aria-expanded="false"]')
        self.click('#file-list [data-action^="text:"]')
        wait_for(lambda: name in self.text(".prep-reader h2"), name)

    def close_project(self):
        self.click("#app-menu-button")
        self.click("#menu-close-project")
        wait_for(lambda: self.visible("#project-create-add-folder"), "project closed")

    def close(self):
        if self.session:
            try:
                self.command("DELETE", "")
            except Exception as error:
                print(f"Session cleanup: {error}", flush=True)
        for process in (self.driver, self.manager):
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        self.log.close()


def add_mixed_fixtures(directory: Path):
    """Extend the repository's synthetic fixtures with repeated lines and an image-only PDF."""
    for index, subject in enumerate(("gardens", "trains", "rivers"), 1):
        (directory / f"notice-{index}.txt").write_text(
            "Copyright notice: all rights reserved.\n"
            f"Researchers study {subject} with several different methods.\n",
            encoding="utf-8",
        )
    # A one-page scan can finish before WebDriver opens the preceding text.
    # Use real multipage recognition to exercise progressive reading and
    # cancellation while the application is still doing work, without sleeps
    # or a mocked OCR engine.
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 40)
    pages = []
    for number in range(1, 25):
        image = Image.new("RGB", (1200, 500), "white")
        draw = ImageDraw.Draw(image)
        draw.text((40, 80), f"Synthetic scanned text for testing.\n"
                  f"Amber quartz appears on page {number}.", font=font, fill="black", spacing=20)
        pages.append(image)
    pages[0].save(directory / "scanned.pdf", "PDF", resolution=150,
                  save_all=True, append_images=pages[1:])


def settings_workflow(window: NativeWindow):
    """Use the actual window and real project, including the packaged fonts."""
    window.resize(1200)
    window.theme("light")
    window.click('[data-view="prepare"]')
    window.open_source("basic.docx")
    wait_for(lambda: window.visible(".prep-reader article .file-card-body"), "Word text")
    # Select a repeated letter from the open text and traverse the actual marks.
    query = window.script("""
        const text = document.querySelector(".prep-reader article").innerText.toLowerCase();
        return [..."etaoin"].find(letter => text.split(letter).length > 3);
    """)
    assert query, "No repeated letters in the Word fixture"
    window.field('[data-field="find"]', query)
    wait_for(lambda: window.visible(".prep-reader mark.current"), "first occurrence")
    occurrence = """const mark = document.querySelector(".prep-reader mark.current");
        return mark && [mark.closest("[data-line]")?.dataset.line, mark.offsetLeft, mark.offsetTop];"""
    first = window.script(occurrence)
    xdotool("key", "Return")
    wait_for(lambda: window.script(occurrence) != first, "next occurrence")
    xdotool("key", "shift+Return")
    wait_for(lambda: window.script(occurrence) == first, "previous occurrence")
    window.click('[data-view="prepare"]')
    xdotool("key", "Right")
    wait_for(lambda: window.visible('[data-view="corpus"][aria-current="page"]'), "next view from bar")
    xdotool("key", "Left")
    wait_for(lambda: window.visible('[data-view="prepare"][aria-current="page"]'), "previous view from bar")
    window.click("#app-menu-button")
    xdotool("key", "Escape")
    assert not window.visible("#app-menu"), "Escape did not close the menu"
    window.click('[data-view="corpus"]')
    plot = '[data-figure="coverage"] svg.corpus-plot'
    window.script("document.querySelector(arguments[0]).focus()", plot)
    xdotool("key", "Right")
    tip = '[data-figure="coverage"] .corpus-tip'
    wait_for(lambda: window.visible(tip), "figure point")
    xdotool("key", "Left", "Return")
    wait_for(lambda: window.visible(tip + ".is-open"), "fix figure point")
    xdotool("key", "Escape")
    wait_for(lambda: not window.visible(tip + ".is-open"), "release figure point")
    # Open the panel with the actual keyboard, navigate its tabs and close it.
    window.script("document.querySelector('#settings-button').focus()")
    xdotool("key", "Return")
    wait_for(lambda: window.visible("#settings") and
             window.script("return document.activeElement.id") == "settings-appearance",
             "settings open and Appearance focused")
    xdotool("key", "Right")
    wait_for(lambda: window.visible('#settings-keyboard[aria-selected="true"]') and
             window.script("return document.activeElement.id") == "settings-keyboard",
             "Keyboard tab selected and focused")
    window.capture("settings-keyboard-light")
    xdotool("key", "Right")
    wait_for(lambda: window.visible('#settings-about[aria-selected="true"]') and
             window.script("return document.activeElement.id") == "settings-about",
             "About tab selected and focused")
    assert "Version " in window.text(".settings-about")
    window.capture("settings-about-light")
    window.click("[data-notices]")
    wait_for(lambda: window.visible("#settings-notices[open]"), "offline licences")
    assert window.script("return document.querySelectorAll('#settings-notices details').length > 10")
    window.click("#settings-notices button")
    xdotool("key", "Escape")
    assert not window.visible("#settings")
    assert window.script("return document.activeElement.id") == "settings-button"

    window.click("#settings-button")
    window.click("#settings-appearance")
    wait_for(lambda: window.visible("#settings-sample-text"), "sample from the open project")
    fonts = window.script("""
        return [...document.querySelectorAll('[name=settings-face]')].map(el => el.value);
    """)
    assert len(fonts) == 16, fonts
    for face in fonts:
        window.click(f'[name="settings-face"][value="{face}"]')
        result = window.command("POST", "/execute/async", {
            "script": """
                const done = arguments[arguments.length - 1];
                const label = document.querySelector('[name=settings-face]:checked').closest("label");
                const family = getComputedStyle(label.querySelector("b")).fontFamily.split(",")[0];
                const phonetic = document.querySelector(".settings-sample [lang=und-fonipa]");
                const loaded = f => document.fonts.load("400 20px " + f).then(faces =>
                    faces.length > 0 && faces.every(face => face.status === "loaded"));
                Promise.all([family === "system-ui" ? true : loaded(family), loaded('"Charis SIL"')])
                    .then(values => requestAnimationFrame(() => done({
                        values, stack: getComputedStyle(phonetic).fontFamily, text: phonetic.textContent,
                    })), error => done(String(error)));
            """,
            "args": [],
        })
        assert result["values"] == [True, True], (face, result)
        assert "Charis SIL" in result["stack"] and "ɐ̃" in result["text"], (face, result)
    print("All sixteen corpus choices, including the bundled fallback, loaded", flush=True)
    window.click("[data-reset]")
    for width in (760, 1024, 1200, 1920):
        window.resize(width)
        for size in (12, 16, 20):
            window.script("""
                const slider = document.querySelector("#settings-size");
                slider.value = arguments[0]; slider.dispatchEvent(new Event("input", {bubbles: true}));
            """, size)
            for theme, contrast in (("light", "standard"), ("dark", "standard"), ("dark", "high")):
                window.click(f'[data-setting="theme"][data-value="{theme}"]')
                window.click(f'[data-setting="contrast"][data-value="{contrast}"]')
                dimensions = window.script("""
                    const panel = document.querySelector("#settings-body");
                    return [document.documentElement.scrollWidth, innerWidth, panel.scrollWidth, panel.clientWidth];
                """)
                assert dimensions[0] <= dimensions[1] + 1 and dimensions[2] <= dimensions[3] + 1, (width, size, theme, contrast, dimensions)
                if size == 16 and ((width == 1200) or (width == 760 and contrast == "high")):
                    window.capture(f"settings-appearance-{width}-{theme}-{contrast}")
    window.resize(1200)
    window.click("[data-reset]")
    for theme in ("light", "dark"):
        window.click(f'[data-setting="theme"][data-value="{theme}"]')
        for view in ("prepare", "corpus", "words", "search"):
            window.click(f'[data-view="{view}"]')
            wait_for(lambda: window.visible(f'[data-view="{view}"][aria-current="page"]'), f"{view} stays usable with settings")
            if view == "prepare" and window.visible(".prep-reader.open"):
                edges = window.script("""
                    const reader = document.querySelector(".prep-reader.open");
                    const panel = document.querySelector("#settings");
                    const close = reader.querySelector('[data-action="close"]');
                    return {reader: reader.getBoundingClientRect().right,
                            panel: panel.getBoundingClientRect().left,
                            close: close.getBoundingClientRect().right};
                """)
                assert edges["reader"] <= edges["panel"] + 1, edges
                assert edges["close"] <= edges["panel"], edges
            window.capture(f"settings-{view}-{theme}")
        for tab in ("keyboard", "about"):
            window.click(f"#settings-{tab}")
            window.capture(f"settings-{tab}-{theme}")
        window.click("#settings-appearance")
    window.click("[data-reset]")
    window.click(".settings-close")
    window.theme("light")
    print("Settings: keyboard, fonts, open-panel sizes and themes checked", flush=True)


def mixed_workflow(window: NativeWindow, directory: Path):
    """Create, inspect, exclude, OCR and build an actual mixed-format project."""
    window.theme("light")
    window.bundled_fonts()
    window.start_contrast()
    window.capture("00-welcome-light")
    window.theme("dark")
    window.start_contrast()
    window.capture("00-welcome-dark")
    window.theme("light")
    # Test native file selection, mixed discovery, folder-picker cancellation
    # and cancellation before a single project manifest exists.
    extra = Path.home() / "cw-intake-only.txt"
    extra.write_text("A file selected separately.\n", encoding="utf-8")
    try:
        window.cancel_chooser("#project-create-add-files")
        assert not window.visible("#project-create-form")
        window.folder_chooser("#project-create-add-files", extra)
        wait_for(lambda: window.text("#project-create-source-summary") == "1 file.", "one selected file")
        assert window.text("#project-create-root") == "No folder selected."
        window.cancel_chooser("#project-create-change-root")
        assert window.text("#project-create-root") == "No folder selected."
        window.folder_chooser("#project-create-add-folder", directory)
        wait_for(lambda: window.text("#project-create-source-summary").startswith("13 files"), "files and folder")
        assert not (directory / ".corpuswright" / "project.json").exists()
        window.click("#cancel-project-create-btn")
        assert not window.visible("#project-create-form")
    finally:
        extra.unlink()
    window.open_project(directory, "Mixed format verification", 12)
    window.open_source("basic.docx")
    wait_for(lambda: window.visible(".prep-reader article .file-card-body"), "Word text")
    window.reader_variant("original")
    window.capture("01-word-original")
    window.reader_variant("processed")
    window.capture("02-word-processed")
    window.open_source("scanned.pdf")
    wait_for(lambda: "pending OCR" in window.text(".prep-reader header"), "image-only PDF awaiting OCR")
    window.capture("03-scanned-pdf-pending")
    window.click('#preparation [data-action="ocr"]')
    wait_for(lambda: window.visible("#prep-extraction") and window.visible("#prep-extraction progress"), "nonmodal extraction strip")
    window.capture("extraction-running-light")
    window.click('[data-view="corpus"]')
    wait_for(lambda: window.visible('[data-view="corpus"][aria-current="page"]'), "Corpus available during extraction")
    window.click('[data-view="prepare"]')
    window.open_source("basic.docx")
    wait_for(lambda: window.visible(".prep-reader article .file-card-body"), "Existing text available during extraction")
    wait_for(lambda: window.text(".pdf-run-title").startswith("Text extracted from"), "actual scanned PDF extraction", 240)
    window.open_source("scanned.pdf")
    wait_for(lambda: window.visible(".prep-reader article .file-card-body"), "completed scanned text visible")
    window.capture("04-scanned-pdf-extracted")
    window.click("#prep-extraction button")
    window.click("#prep-tab-repeated")
    window.settled()
    wait_for(lambda: window.visible('#file-list [data-action^="bulk:"]'), "repeated material")
    window.prepare_controls()
    window.theme("dark")
    window.prepare_controls()
    window.capture("05-repeated-dark")
    window.theme("light")
    window.capture("05-repeated")
    before = window.text(".prep-top p")
    # Two choices in the same event turn exercise the real IPC write queue.
    # Restore the line before the normal exclusion and analysis checks.
    assert window.script("""
        const line = document.querySelector('#file-list [data-field^="line:"]');
        if (!line || line.checked) return false;
        line.click();
        line.click();
        return true;
    """), "Expected a repeated line to toggle"
    window.settled()
    assert window.text(".prep-top p") == before, "Quick retain did not restore the count"
    assert window.script("return !document.querySelector('#file-list [data-field^=line]').checked;")
    window.click('#file-list [data-action^="bulk:"]')
    wait_for(lambda: window.text(".prep-top p") != before and "excluded" in window.text(".prep-top p"),
             "retained-token count changes after exclusion")
    window.settled()
    window.capture("06-exclusions-applied")
    window.click("#prep-tab-cleaning")
    wait_for(lambda: "Evaluating rules" not in window.text("#file-list"), "cleaning-rule counts")
    window.capture("07-cleaning")
    window.resize(760)
    window.capture("08-reader-narrow")
    window.click('#preparation [data-action="close"]')
    assert not window.visible(".prep-reader"), "Narrow reader did not close"
    window.capture("08-cleaning-narrow")
    window.resize(1200)
    window.theme("dark")
    window.capture("09-cleaning-dark")
    window.theme("light")
    window.settled()
    expected = re.search(r"([\d,]+) tokens?", window.text(".prep-top p")).group(1)
    window.click('#preparation [data-action="build"]')
    wait_for(lambda: window.visible(".corpus-totals"), "real analysis completed", 240)
    actual = re.search(r"([\d,]+) tokens?", window.text(".corpus-totals")).group(1)
    assert actual == expected, f"Prepare {expected} tokens, analysis {actual} tokens"
    print("Analysis:", window.text(".corpus-totals"), flush=True)
    window.capture("10-built-analysis")
    settings_workflow(window)
    for variant in ("light", "dark"):
        window.theme(variant)
        for name in ("corpus", "words", "search"):
            window.click(f'[data-view="{name}"]')
            wait_for(lambda: window.script(
                "return document.querySelector(arguments[0]).getAttribute('aria-current') === 'page';",
                f'[data-view="{name}"]'), f"{name} view")
            window.capture(f"font-{name}-{variant}")
    window.theme("light")
    window.click('[data-view="corpus"]')
    # New Project does not close the active corpus; Cancel returns to the same view.
    window.click("#app-menu-button")
    window.click("#menu-new-project")
    wait_for(lambda: window.visible("#project-create-add-folder"), "new project screen")
    assert window.text("#app-menu-project") == "Mixed format verification"
    window.click("#cancel-project-create-btn")
    assert window.visible(".corpus-totals"), "Cancel did not return to the original analysis"
    window.close_project()
    window.start_contrast()
    window.capture("start-recent-light")
    window.theme("dark")
    window.start_contrast()
    window.capture("start-recent-dark")
    window.theme("light")
    window.click(".recent-project-open")
    wait_for(lambda: window.text("#app-menu-project") == "Mixed format verification", "reopen recent project")
    window.settled()


def panels_workflow(window: NativeWindow, directory: Path):
    """Inspect each Prepare panel in both themes, at the narrow and wide sizes and in high contrast."""
    for name in ("texts", "repeated", "cleaning"):
        window.click(f"#prep-tab-{name}")
        if name == "cleaning":
            wait_for(lambda: "Evaluating rules" not in window.text("#file-list"), "rule counts", 240)
        for variant in ("light", "dark"):
            window.theme(variant)
            window.prepare_controls(3 if name == "repeated" else 0)
            window.capture(f"panel-{name}-{variant}")
        window.theme("light")
    window.open_source(sorted(directory.rglob("*.txt"))[0].name)
    wait_for(lambda: window.visible(".prep-reader article .file-card-body"), "filtered text")
    # The reader is a fixed overlay only below 1000 px; that is where Close exists.
    window.resize(760)
    window.click('#preparation [data-action="close"]')
    assert not window.visible(".prep-reader"), "Narrow reader did not close"
    window.resize(1200)
    window.field('#preparation [data-field="filter"]', "")
    wait_for(lambda: window.script("return document.querySelectorAll('#file-list .prep-group').length === 2"),
             "both groups restored after clearing the filter")
    assert "Other texts" in window.text("#file-list"), "Texts beside the subfolder need a group of their own"
    window.theme_family("high-contrast")
    for width in (760, 1920):
        window.resize(width)
        for tab in ("texts", "repeated"):
            window.click(f"#prep-tab-{tab}")
            window.capture(f"panel-{tab}-high-contrast-{width}")


def pdf_dialog_workflow(window: NativeWindow, directory: Path):
    """Read the first committed PDF while the next is still extracting, then cancel."""
    window.resize(1200)
    window.theme_family("wright")
    window.theme("light")
    window.click("#prep-tab-texts")
    window.field('[data-field="filter"]', ".pdf")
    window.click('[aria-label="Select born-digital.pdf"]')
    window.click('[aria-label="Select scanned.pdf"]')
    window.click('[data-action="handling"]')
    wait_for(lambda: window.visible("#source-import-modal[open]"), "PDF handling dialogue")
    window.capture("pdf-handling-light")
    window.click('[data-group="embedded_text"]')
    assert window.visible(".pdf-one"), "Expanded file controls"
    window.click("#cancel-source-import-btn")
    wait_for(lambda: not window.visible("#source-import-modal[open]"), "handling cancelled")
    window.theme("dark")
    window.click('[data-action="extract"]')
    wait_for(lambda: window.visible("#source-import-modal[open]"), "PDF handling for extraction")
    window.capture("pdf-handling-dark")
    window.click("#confirm-source-import-extract-btn")
    wait_for(lambda: window.visible("#prep-extraction progress") and "scanned.pdf" in window.text(".pdf-run-detail"),
             "second PDF running", 240)
    window.capture("extraction-running-dark")
    def first_complete():
        sources = json.loads((directory / ".corpuswright" / "sources.json").read_text())["sources"]
        return any(source["file_name"] == "born-digital.pdf" and source["status"].startswith("text_extracted") for source in sources)
    wait_for(first_complete, "first source committed before the second finished")
    wait_for(lambda: window.script("""
        const source = document.querySelector('[aria-label="Select born-digital.pdf"]');
        return source && !source.closest(".prep-source").innerText.includes("Extracting text");
    """), "first PDF no longer marked extracting")
    # Selected texts use the bulk toolbar instead of the filter. Open the
    # completed text directly without clearing the running batch's selection.
    window.click('.prep-source:has([aria-label="Select born-digital.pdf"]) [data-action^="text:"]')
    wait_for(lambda: "born-digital.pdf" in window.text(".prep-reader h2") and
             window.visible(".prep-reader article .file-card-body"), "first completed PDF readable")
    assert window.visible("#prep-extraction progress"), "Second extraction ended before progressive reading"
    window.click("#prep-extraction button")
    wait_for(lambda: window.text(".pdf-run-title").startswith("Extraction cancelled."), "cooperative cancellation", 240)
    assert first_complete(), "Cancelling the second file removed the completed first file"
    window.capture("extraction-cancelled-dark")
    window.click("#prep-extraction button")
    expected = window.text(".prep-top p")

    # A file can disappear after registration. The command must report the
    # failure without losing the first successfully extracted PDF.
    extra = Path.home() / "cw-pdf-failure.pdf"
    extra.write_bytes((directory / "born-digital.pdf").read_bytes())
    try:
        if window.visible('[data-action="clear"]'):
            window.click('[data-action="clear"]')
        window.click('[data-action="add"]')
        window.folder_chooser('[data-action="files"]', extra)
        wait_for(lambda: window.visible("#source-import-modal[open]"), "new PDF import")
        window.click("#confirm-source-import-btn")
        wait_for(lambda: window.text("#prep-tab-texts").strip().endswith("13"), "new PDF inventory loaded")
        window.settled()
        window.field('[data-field="filter"]', "")
        window.field('[data-field="filter"]', extra.name)
        selector = f'[aria-label="Select {extra.name}"]'
        wait_for(lambda: window.visible(selector), "new PDF registered")
        window.click(selector)
        extra.unlink()
        window.click('[data-action="extract"]')
        wait_for(lambda: window.visible("#source-import-modal[open]"), "handling for missing PDF")
        window.click("#confirm-source-import-extract-btn")
        wait_for(lambda: window.text(".pdf-run-title").startswith("Extraction stopped."), "actual missing PDF failure", 120)
        assert first_complete(), "Failed PDF affected a committed text"
        sources = json.loads((directory / ".corpuswright" / "sources.json").read_text())["sources"]
        assert any(source["file_name"] == extra.name and source["status"] == "failed" for source in sources)
        window.settled()
        assert window.text(".prep-top p") == expected, "A failed source retained its old token count"
        window.capture("extraction-failed-dark")
    finally:
        extra.unlink(missing_ok=True)
    window.close_project()


def project_language_workflow(window: NativeWindow):
    """Open an actual version-one project, cancel, then save its language."""
    root = Path.home() / "cw-settings-legacy"
    metadata = root / ".corpuswright"
    metadata.mkdir(parents=True, exist_ok=True)
    manifest = metadata / "project.json"
    original = json.dumps({
        "project_version": 1, "name": "Legacy Corpus", "root_path": str(root),
        "created_at": "2025-01-01T00:00:00Z", "updated_at": "2025-01-01T00:00:00Z",
        "source_roots": [], "notes": "Legacy fixture",
    })
    manifest.write_text(original)
    for theme in ("light", "dark"):
        window.theme(theme)
        window.click("#app-menu-button")
        window.folder_chooser("#menu-open-project", root)
        wait_for(lambda: window.visible("#project-language-upgrade-modal[open]"), "language upgrade")
        assert window.script("return document.querySelector('#confirm-project-language-upgrade-btn').disabled")
        window.capture("project-language-" + theme)
        if theme == "light":
            window.click("#cancel-project-language-upgrade-btn")
            wait_for(lambda: not window.visible("#project-language-upgrade-modal[open]"), "language upgrade cancelled")
            assert manifest.read_text() == original, "Cancelling changed language metadata"
        else:
            window.click("#project-language-upgrade-select")
            xdotool("key", "Home", "Down", "Down", "Return")
            wait_for(lambda: window.script("return document.querySelector('#project-language-upgrade-select').value === 'fr'"), "French selected")
            window.click("#confirm-project-language-upgrade-btn")
            wait_for(lambda: window.text("#app-menu-project") == "Legacy Corpus", "legacy project opened")
            assert json.loads(manifest.read_text())["language"] == "fr"
            window.close_project()
    window.theme("light")
    print("PDF handling, progressive extraction, cancellation and language upgrade checked", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("mixed", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    add_mixed_fixtures(args.mixed)
    # Start the accessibility bus before GTK loads.
    import pyatspi

    pyatspi.Registry.getDesktop(0)
    window = NativeWindow(args.binary, args.output)
    try:
        wait_for(lambda: window.visible("#project-create-add-folder"), "actual application loaded")
        window.resize(1200)
        mixed_workflow(window, args.mixed)
        panels_workflow(window, args.mixed)
        pdf_dialog_workflow(window, args.mixed)
        project_language_workflow(window)
        print("Native Prepare workflow passed.", flush=True)
    except Exception:
        try:
            window.capture("failure")
        except Exception as error:
            print(f"Failure screenshot unavailable: {error}", flush=True)
        raise
    finally:
        window.close()


if __name__ == "__main__":
    main()
