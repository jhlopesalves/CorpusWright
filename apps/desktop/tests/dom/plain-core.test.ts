/** The plain core gives the answers that the core itself gave for the same texts. */
import { expect, it } from "vitest";
import recordedAnswers from "../known-answers-words.json";
import { knownTexts } from "../known-texts.js";
import { STEMS, STOPWORDS } from "../known-words.js";
import { plainCore, type PlainCore } from "../plain-core.js";

type Recorded = [command: keyof PlainCore, query: never, answer: unknown];
const recorded = recordedAnswers as Recorded[];
/** The project in which they were recorded had the texts in the order of their file names. */
const name = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const texts = [...knownTexts].sort((left, right) => name(left.path) < name(right.path) ? -1 : 1);
const core = plainCore(texts, { stems: STEMS, stopwords: STOPWORDS });

/** The same facts, with numbers to nine digits and without the words that the core writes for a person. */
const facts = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, part: unknown) =>
  key === "dispersionLabel" || key === "relativePath" ? undefined
    : key === "queryError" ? part !== null
      : typeof part === "number" ? Number(part.toPrecision(9)) + 0 : part));

for (const [index, [command, query, answer]] of recorded.entries()) {
  it(`answers as the core does: ${index + 1}, ${command}`, () => {
    expect(facts(core[command]({ query }))).toEqual(facts(answer));
  });
}
