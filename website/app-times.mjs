/**
 * Times of the application in one browser, with the same steps in every browser: the page measures
 * itself and sends the result back, so an ordinary browser needs no driver.
 *
 * Usage: node website/app-times.mjs STAGE_DIR [--corpus FOLDER | --limit] [--program BROWSER [ARGUMENT...]]
 *
 * Without a program the address is printed, and the times appear when a browser opens it. Without
 * a folder the corpus is invented: 500 texts and two million words, or with --limit 4,900 texts and
 * 30 MB, whose rules are not all evaluated. The files stay on this computer.
 */
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { inventedCorpus, serve, temporaryFolder } from "./app-harness.mjs";

const LONGEST = 240_000;

/** Runs in the page, before the application starts. */
function measure(everyRule) {
  const requests = [];
  const line = { "project-worker": "project", "calculation-worker": "calculation" };
  /** Each command, with the worker that answers it and the milliseconds until its answer. */
  window.Worker = class extends Worker {
    #open = new Map();
    constructor(address, options) {
      super(address, options);
      const name = Object.entries(line).find(([part]) => String(address).includes(part))?.[1] ?? "other";
      this.addEventListener("message", ({ data }) => {
        const asked = this.#open.get(data?.id);
        if (!asked || !("answer" in data || "error" in data)) return;
        this.#open.delete(data.id);
        requests.push({ worker: name, command: asked.command, began: asked.at, ms: performance.now() - asked.at });
      });
    }
    postMessage(message, ...rest) {
      if (message?.id) this.#open.set(message.id, { command: message.command ?? message.kind, at: performance.now() });
      super.postMessage(message, ...rest);
    }
  };
  let files = [];
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function () {
    if (this.type !== "file") { click.call(this); return; }
    Object.defineProperty(this, "files", { value: files });
    setTimeout(() => this.dispatchEvent(new Event("change")));
  };
  const find = (selector) => document.querySelector(selector);
  const until = async (test) => {
    for (;;) {
      const found = test();
      if (found) return found;
      await new Promise((done) => setTimeout(done, 10));
    }
  };
  const state = () => find(".prep-top small")?.textContent ?? "";
  // The longest time in which the page would not have answered a click.
  let last = performance.now();
  let longest = 0;
  const gaps = [];
  const beat = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    if (now - last > 60) gaps.push({ from: last, to: now });
    last = now;
    scheduler.postTask(beat, { priority: "user-blocking", delay: 4 });
  };
  beat();
  const run = async () => {
    const times = {};
    const silences = {};
    const pauses = {};
    let former = null;
    const timed = async (name, begin, test) => {
      const start = performance.now();
      // What still goes on belongs to the step before. Before the first, it is this script itself.
      if (former) silences[former] = Math.max(silences[former], Math.round(start - last));
      former = name;
      void fetch("/step", { method: "POST", body: name });
      last = start;
      longest = 0;
      gaps.length = 0;
      begin();
      await until(test);
      times[name] = Math.round(performance.now() - start);
      silences[name] = Math.round(longest);
      // Each long one, and the answers of the workers that came before it.
      const after = (at) => Math.round(at - start);
      pauses[name] = gaps.map(({ from, to }) => `${after(from)} to ${after(to)} ms, after ${requests
        .filter(({ began, ms }) => began >= start && began + ms <= to).slice(-3)
        .map(({ command, began, ms }) => `${command} at ${after(began + ms)}`).join(", ") || "no answer"}`);
    };
    const corpus = await (await fetch("/corpus.json")).json();
    files = Object.entries(corpus).map(([path, text]) => {
      const file = new File([text], path.split("/").pop());
      Object.defineProperty(file, "webkitRelativePath", { value: path });
      return file;
    });
    await until(() => find("#project-create-add-folder"));
    let shown = 0;
    await timed("folder to form", () => find("#project-create-add-folder").click(), () => !find("#project-create-form").hidden);
    find("#project-create-name").value = "Times";
    find("#project-create-name").dispatchEvent(new Event("input", { bubbles: true }));
    find("#project-create-language").value = "en";
    find("#project-create-language").dispatchEvent(new Event("change", { bubbles: true }));
    await timed("create to tokens", () => find("#confirm-project-create-btn").click(),
      () => !find('[data-action="build"]').disabled && /[1-9][\d,]* tokens/.test(find(".prep-top p").textContent) && !/Updating/.test(state()));
    await timed("then to passages", () => {}, () => !/Scanning/.test(state()));
    // The first kind of repeated passage that the corpus has. Some corpora have none.
    find("#prep-tab-repeated").click();
    const kind = find('#preparation [data-action^="bulk:"]')?.dataset.action;
    if (kind) {
      const all = () => find(`#preparation [data-action="${kind}"]`);
      await timed("all repeated lines excluded", () => all().click(),
        () => /Retain all/.test(all().textContent) && !all().disabled && !/Updating/.test(state()));
      await timed("all retained", () => all().click(), () => /Exclude all/.test(all().textContent) && !all().disabled && !/Updating/.test(state()));
    }
    await timed("rule stored and counted", () => {
      find("#prep-tab-cleaning").click();
      find('input[data-field="rule:lowercase"]').click();
    }, () => !find('[data-action="build"]').disabled && !/Updating/.test(state()));
    if (everyRule) await timed("all rules evaluated", () => {}, () => !/Evaluating rules/.test(find("#file-list").textContent));
    await timed("build", () => find('[data-action="build"]').click(), () => /Analysis built/.test(find("#status-bar").textContent));
    await timed("corpus drawn", () => { shown = performance.now(); }, () => performance.now() - shown > 1_500);
    await timed("words", () => find('[data-view="words"]').click(), () => document.querySelectorAll("#words-view tr, #words-view [role=row]").length > 5);
    // The same screen a second time has nothing to load.
    await timed("texts", () => { find('[data-view="prepare"]').click(); find("#prep-tab-texts").click(); }, () => find('#file-list :is([data-action^="fold:"], [data-action^="text:"])'));
    await timed("words again", () => { find('[data-view="words"]').click(); shown = performance.now(); }, () => performance.now() - shown > 500);
    const totals = {};
    for (const { worker, command, ms } of requests) {
      const entry = totals[`${worker} ${command}`] ??= { times: 0, longest: 0 };
      entry.times += 1;
      entry.longest = Math.round(Math.max(entry.longest, ms));
    }
    return { times, silences, pauses, requests: totals, passages: kind?.slice("bulk:".length).replaceAll("_", " ") ?? null };
  };
  window.addEventListener("load", () => {
    const send = (result) => fetch("/times", { method: "POST", body: JSON.stringify({ agent: navigator.userAgent, processors: navigator.hardwareConcurrency, ...result }) });
    run().then(send, (error) => send({ failed: String(error) }));
  });
}

async function readCorpus(folder) {
  const corpus = {};
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && /\.(txt|html?)$/i.test(entry.name)) {
      corpus[`corpus/${relative(folder, path).replaceAll("\\", "/")}`] = await readFile(path, "utf8");
    }
  }
  return corpus;
}

const args = process.argv.slice(2);
const program = args.includes("--program") ? args.splice(args.indexOf("--program")).slice(1) : [];
const folder = args.includes("--corpus") ? args.splice(args.indexOf("--corpus"), 2)[1] : null;
const limited = args.includes("--limit");
if (limited) args.splice(args.indexOf("--limit"), 1);
if (args.length !== 1) throw new Error("Usage: node website/app-times.mjs STAGE_DIR [--corpus FOLDER | --limit] [--program BROWSER [ARGUMENT...]]");

const corpus = folder
  ? await readCorpus(resolve(folder))
  : Object.fromEntries(Object.entries(inventedCorpus(limited ? { texts: 4_900, words: 870 } : { texts: 500, words: 4_000 })).map(([path, text]) => [`corpus/${path}`, text]));
let received;
let step = "start";
const result = new Promise((done) => { received = done; });
const { server, address } = await serve(resolve(args[0]), {
  "/corpus.json": () => ({ type: "application/json", body: JSON.stringify(corpus) }),
  "/measure.js": () => ({ type: "text/javascript", body: `(${measure})(${!limited});` }),
  "/step": (name) => { step = String(name); return { type: "text/plain", body: "" }; },
  "/times": (body) => { received(JSON.parse(body)); return { type: "text/plain", body: "" }; },
}, (html) => html.replace(/<script/, '<script src="/measure.js"></script><script'));

const profile = await temporaryFolder();
let browser = null;
const collections = [];
if (program.length > 0) {
  browser = spawn(program[0], [...program.slice(1).map((part) => part.replace("PROFILE", profile.folder)), address], {
    // Firefox says how long it stops to collect the memory that is no longer used.
    env: { ...process.env, MOZ_GCTIMER: "stderr", MOZ_CCTIMER: "stderr" }, stdio: ["ignore", "ignore", "pipe"],
  });
  createInterface({ input: browser.stderr }).on("line", (line) => {
    const ms = Number(line.match(/(?:pause|took)\D{0,12}([\d.]+) ?ms/i)?.[1]);
    if (ms >= 20) collections.push({ ms, line: line.trim().slice(0, 160) });
  });
  browser.on("error", (error) => received({ failed: String(error) }));
} else console.log(`Open ${address}`);
const limit = program.length > 0 ? setTimeout(() => received({ failed: `No result after ${LONGEST / 1000} s, in the step "${step}"` }), LONGEST) : null;

const { agent, processors, times, silences, pauses, requests, passages, failed } = await result;
if (limit) clearTimeout(limit);
console.log(`${agent ?? program[0]}, ${processors ?? "?"} processors, ${Object.keys(corpus).length} texts`);
if (failed) {
  console.error(`FAILED  ${failed}`);
  process.exitCode = 1;
} else {
  console.log(passages ? `Repeated passages of the kind "${passages}"` : "No repeated passages: their two steps are left out");
  for (const [name, ms] of Object.entries(times)) {
    console.log(`${(ms / 1000).toFixed(2).padStart(8)} s  ${name}, with at most ${silences[name]} ms before the page answers`);
    for (const pause of pauses[name]) console.log(`${" ".repeat(12)}no answer from ${pause}`);
  }
  for (const [name, { times: count, longest }] of Object.entries(requests).filter(([, entry]) => entry.longest >= 100).sort((a, b) => b[1].longest - a[1].longest)) {
    console.log(`${(longest / 1000).toFixed(2).padStart(8)} s  longest of ${count}: ${name}`);
  }
}
for (const { line } of collections.sort((a, b) => b.ms - a.ms).slice(0, 5)) console.log(`${" ".repeat(12)}memory: ${line}`);
if (browser && browser.exitCode === null) {
  const over = new Promise((done) => browser.once("exit", done));
  browser.kill();
  await over;
}
server.closeAllConnections();
server.close();
await profile.remove().catch(() => undefined);
