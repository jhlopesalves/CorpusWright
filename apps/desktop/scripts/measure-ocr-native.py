"""Measure an actual 100-page OCR extraction and its cancellation in the native Prepare window."""

import argparse
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def load_driver(root):
    spec = importlib.util.spec_from_file_location(
        "native_prepare", root / "verify-prepare-native.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def make_scan(directory):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "existing.txt").write_text(
        "This text was available before the PDF extraction.\n", encoding="utf-8"
    )
    pages = []
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 40)
    for number in range(1, 101):
        image = Image.new("RGB", (1200, 500), "white")
        draw = ImageDraw.Draw(image)
        draw.text(
            (40, 80),
            f"Synthetic scanned page number {number}.\nAmber quartz appears on this page.",
            font=font,
            fill="black",
            spacing=20,
        )
        pages.append(image)
    path = directory / "long.pdf"
    pages[0].save(path, "PDF", resolution=150, save_all=True, append_images=pages[1:])
    return path


def app_pid(binary):
    matches = []
    for entry in Path("/proc").iterdir():
        if entry.name.isnumeric():
            try:
                if (entry / "exe").resolve(strict=True) == binary.resolve():
                    matches.append(int(entry.name))
            except OSError:
                continue
    assert len(matches) == 1, matches
    return matches[0]


def snapshot(pid):
    table = {}
    for line in subprocess.check_output(
        ["ps", "-eo", "pid=,ppid=,rss="], text=True
    ).splitlines():
        process, parent, rss = map(int, line.split())
        table[process] = (parent, rss)
    descendants = {pid}
    while True:
        expanded = descendants | {
            p for p, (parent, _) in table.items() if parent in descendants
        }
        if expanded == descendants:
            break
        descendants = expanded
    return {
        "process_count": len(descendants),
        "rss_kib": sum(table.get(p, (0, 0))[1] for p in descendants),
        "app_rss_kib": table.get(pid, (0, 0))[1],
    }


class Monitor:
    def __init__(self, pid):
        self.pid = pid
        self.samples = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.sample, daemon=True)

    def sample(self):
        while not self.stop.is_set():
            self.samples.append(snapshot(self.pid))
            self.stop.wait(0.1)

    def __enter__(self):
        self.baseline = snapshot(self.pid)
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.stop.set()
        self.thread.join()

    def result(self):
        return {
            "baseline": self.baseline,
            "peak_rss_kib": max(s["rss_kib"] for s in self.samples),
            "peak_app_rss_kib": max(s["app_rss_kib"] for s in self.samples),
            "peak_process_count": max(s["process_count"] for s in self.samples),
            "samples": len(self.samples),
        }


def state(directory):
    manifest = json.loads((directory / ".corpuswright" / "sources.json").read_text())
    sources = {s["file_name"]: s for s in manifest["sources"]}
    path = (
        directory
        / ".corpuswright"
        / "cache"
        / "source-text"
        / f"{sources['long.pdf']['id']}.json"
    )
    info = {
        "source_status": sources["long.pdf"]["status"],
        "existing_status": sources["existing.txt"]["status"],
        "cache_exists": path.is_file(),
    }
    if path.is_file():
        raw = path.read_bytes()
        data = json.loads(raw)
        info.update(
            cache_sha256=hashlib.sha256(raw).hexdigest(),
            page_count=data["entry"]["page_count"],
            stored_page_texts=len(data["entry"]["page_texts"]),
            nonempty_pages=sum(bool(t.strip()) for t in data["entry"]["page_texts"]),
            ocr_metadata=len(data.get("ocr_metadata", [])),
        )
    return info


def execute(window, driver, pid, directory, cancel):
    if window.visible("#prep-extraction button"):
        window.click("#prep-extraction button")
    window.click("#prep-tab-texts")
    if window.visible('[data-action="clear"]'):
        window.click('[data-action="clear"]')
    window.field('[data-field="filter"]', "long.pdf")
    window.click('[aria-label="Select long.pdf"]')
    window.click('[data-action="extract"]')
    driver.wait_for(
        lambda: window.visible("#source-import-modal[open]"), "handling long scan"
    )
    before = state(directory)
    with Monitor(pid) as monitor:
        started = time.monotonic()
        window.click("#confirm-source-import-extract-btn")
        cancellation_time = None
        completed = None
        if cancel:

            def halfway():
                title = window.text(".pdf-run-title")
                match = re.search(r"page ([\d,]+) of 100", title)
                return (
                    int(match.group(1).replace(",", ""))
                    if match
                    and int(match.group(1).replace(",", "")) >= 50
                    and window.visible("#prep-extraction progress")
                    else None
                )

            completed = driver.wait_for(halfway, "50 pages processed", 600)
            assert completed < 100, completed
            cancellation_time = time.monotonic()
            window.click("#prep-extraction button")
            driver.wait_for(
                lambda: window.text(".pdf-run-title").startswith(
                    "Extraction cancelled."
                ),
                "cancelled long scan",
                60,
            )
        else:
            driver.wait_for(
                lambda: window.text(".pdf-run-title").startswith("Text extracted from"),
                "all 100 pages extracted",
                600,
            )
        finished = time.monotonic()
    window.settled()
    after = state(directory)
    result = {
        "cancelled": cancel,
        "elapsed_seconds": finished - started,
        "cancellation_at_page": completed,
        "cancel_to_terminal_seconds": None
        if cancellation_time is None
        else finished - cancellation_time,
        "before": before,
        "after": after,
        **monitor.result(),
    }
    window.capture(
        (
            "cancelled-previous-long-scan"
            if before["cache_exists"]
            else "cancelled-fresh-long-scan"
        )
        if cancel
        else "completed-long-scan"
    )
    print(json.dumps(result), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    directory = Path.home() / "cw-long-scan-proof"
    assert not directory.exists(), "Long-scan fixture directory already exists"
    source = make_scan(directory)
    source_sha = hashlib.file_digest(source.open("rb"), "sha256").hexdigest()
    driver = load_driver(Path(__file__).parent)
    import pyatspi

    pyatspi.Registry.getDesktop(0)
    window = driver.NativeWindow(args.binary, args.output)
    try:
        window.resize(1200)
        window.open_project(directory, "Long scan proof", 2)
        pid = app_pid(args.binary)
        fresh_cancel = execute(window, driver, pid, directory, True)
        full = execute(window, driver, pid, directory, False)
        previous_cancel = execute(window, driver, pid, directory, True)
        assert (
            hashlib.file_digest(source.open("rb"), "sha256").hexdigest() == source_sha
        )
        report = {
            "pages": 100,
            "source_bytes": source.stat().st_size,
            "source_sha256": source_sha,
            "memory_metric": "Sum of resident memory across app and descendants sampled every 0.1 seconds, shared pages may be double counted.",
            "fresh_cancellation": fresh_cancel,
            "full_extraction": full,
            "previous_text_cancellation": previous_cancel,
            "runner": str(subprocess.check_output(["uname", "-a"], text=True)).strip(),
            "logical_cpus": len(os.sched_getaffinity(0)),
        }
        (args.output / "long-scan-report.json").write_text(json.dumps(report, indent=2))
    finally:
        window.close()


if __name__ == "__main__":
    main()
