// Profile the production plot and pointer handler in a real browser.
import { bindPlot, estimatePlot } from "../apps/desktop/src/features/analyse/keyness/figures";
import type { KeynessResult } from "../apps/desktop/src/features/analyse/ipc";

const fixture = JSON.parse(document.getElementById("fixture")!.textContent!) as KeynessResult;
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const dist = (xs: number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return {median: sorted[Math.floor(sorted.length * .5)], p90: sorted[Math.floor(sorted.length * .9)], maximum: sorted.at(-1)};
};

async function profile(count: number) {
  const rows = Array.from({length: count}, (_, i) => {
    const row = fixture.rows[i % fixture.rows.length];
    return count === fixture.rows.length ? row : {...row, word: row.word + "-" + i};
  });
  const longTasks: number[] = [];
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  observer.observe({entryTypes: ["longtask"]});
  const began = performance.now();
  const plot = estimatePlot({...fixture, rows}, rows, null, "observed", ["Fiction", "Non-fiction"], "none", 1100, 650);
  document.getElementById("plot")!.replaceChildren(plot.element);
  const current = () => rows[0].word;
  bindPlot(plot, current, () => {}, () => rows);
  await frame(); await frame();
  const renderMs = performance.now() - began;
  const rect = plot.element.getBoundingClientRect();
  const processingMs: number[] = [], frameMs: number[] = [];
  let last = await frame();
  const countEvents = 180;
  for (let i = 0; i < countEvents; i++) {
    const point = plot.points[(i * 101) % plot.points.length];
    const before = performance.now();
    plot.element.dispatchEvent(new PointerEvent("pointermove", {
      clientX: rect.left + point.x * rect.width / 1100,
      clientY: rect.top + point.y * rect.height / 650,
      bubbles: true,
    }));
    processingMs.push(performance.now() - before);
    const next = await frame(); frameMs.push(next - last); last = next;
  }
  await frame();
  observer.disconnect();
  return {points: plot.points.length, events: countEvents, renderMs,
    processingMs: dist(processingMs), frameMs: dist(frameMs),
    longTaskCount: longTasks.length, longestTaskMs: longTasks.length ? Math.max(...longTasks) : 0};
}

(async () => {
  const measurements = [await profile(fixture.rows.length), await profile(50000)];
  document.getElementById("result")!.textContent = JSON.stringify({measurements,userAgent:navigator.userAgent});
})().catch(error => { document.getElementById("result")!.textContent=JSON.stringify({error:String(error)}); });
