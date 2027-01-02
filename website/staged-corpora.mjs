/**
 * The published Playground reads the corpora from their own site. In the checks and the pictures
 * those requests are answered from the staged folder corpuswright-corpora, as GitHub Pages
 * answers them, so that the staged files are the ones that are published.
 */
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

const { corpora } = JSON.parse(await readFile(new URL("pages.json", import.meta.url), "utf8"));

/** Answers the requests of a browser context for corpora with the files of the stage. */
export async function serveCorpora(context, stage) {
  const folder = resolve(stage, "corpuswright-corpora");
  await context.route((url) => url.href.startsWith(corpora), async (route) => {
    const headers = { "access-control-allow-origin": "*" };
    const path = resolve(join(folder, decodeURIComponent(route.request().url().slice(corpora.length))));
    const body = path.startsWith(folder + sep) ? await readFile(path).catch(() => null) : null;
    // A cancelled download no longer waits for its answer.
    await route.fulfill(body ? { headers, body } : { status: 404, headers }).catch(() => {});
  });
  return context;
}
