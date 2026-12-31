/**
 * What the core answers about one build of the corpus.
 *
 * Every question is asked once for each build. When a newer build arrives, the answers still on
 * their way belong to the older one and are thrown away.
 */
import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import { GenerationCounter } from "../../../app/generation";
import {
  defaultAnalysisDocumentSelection,
  queryAnalysisDocuments,
  queryCorpusProfile,
  queryDocumentGroups,
  queryOverviewDistribution,
  queryOverviewDistributionEvidence,
  queryVocabularyMap,
  type CorpusOverview,
  type CorpusProfile,
  type DocumentGroup,
  type OverviewDistributionEvidencePage,
  type OverviewDistributionEvidenceQuery,
  type OverviewDistributionResult,
  type VocabularyMap,
} from "../ipc";

const MAP_MINIMUM_FREQUENCY = 10;
/** The most that the core returns in one page. */
const DOCUMENTS_PER_PAGE = 500;

export interface TextSize {
  id: number;
  path: string;
  /** The whole path of the file, by which its source is known. */
  sourcePath: string;
  tokens: number;
  types?: number;
}

/** The answers that fill the screen, each as it arrives. */
export interface CorpusAnswers {
  map: VocabularyMap;
  profile: CorpusProfile;
  lengths: OverviewDistributionResult;
  groups: DocumentGroup[];
  sizes: TextSize[];
}

export type Received = {
  [Name in keyof CorpusAnswers]: (answer: CorpusAnswers[Name]) => void;
};

const builds = new GenerationCounter<"corpus-answers">();

/** One build of the corpus, with the settings that it was built with. */
export class BuiltCorpus {
  readonly overview: CorpusOverview;
  readonly #config: CleaningConfig;
  readonly #build = builds.next();
  readonly #pages = new Map<string, Promise<OverviewDistributionEvidencePage>>();

  constructor(overview: CorpusOverview, config: CleaningConfig) {
    this.overview = overview;
    this.#config = config;
  }

  /** Whether no newer build has arrived since. */
  get isCurrent(): boolean {
    return builds.isCurrent(this.#build);
  }

  /** Ask for everything at once. Each part of the screen is drawn when its own answer arrives. */
  ask(received: Received, failed: (name: keyof CorpusAnswers, message: string) => void): void {
    const questions: { [Name in keyof CorpusAnswers]: () => Promise<CorpusAnswers[Name]> } = {
      map: () => queryVocabularyMap(MAP_MINIMUM_FREQUENCY, this.#config),
      groups: () => queryDocumentGroups(this.#config),
      profile: () => queryCorpusProfile(this.#config),
      lengths: () => queryOverviewDistribution({
        metric: "documentLength",
        histogramRule: "manual",
        // Rice's rule: twice the cube root of the number of texts.
        manualBinCount: Math.max(8, Math.ceil(2 * Math.cbrt(this.overview.documentCount))),
        xScale: "log",
        qqReference: "lognormal",
        maximumReturnedPointCount: 2000,
      }, this.#config),
      sizes: () => readTexts(this.overview.documentCount, this.#config, () => this.isCurrent),
    };
    const receive = <Name extends keyof CorpusAnswers>(name: Name): void => {
      questions[name]().then(
        (answer) => { if (this.isCurrent) received[name](answer); },
        (error: unknown) => { if (this.isCurrent) failed(name, `Could not be computed: ${error}`); },
      );
    };
    (Object.keys(questions) as Array<keyof CorpusAnswers>).forEach((name) => receive(name));
  }

  /** A page of the table of texts. A page already seen is not asked for again. */
  page(query: OverviewDistributionEvidenceQuery): Promise<OverviewDistributionEvidencePage> {
    const key = JSON.stringify(query);
    const known = this.#pages.get(key);
    if (known) return known;
    const page = queryOverviewDistributionEvidence(query, this.#config);
    this.#pages.set(key, page);
    page.catch(() => this.#pages.delete(key));
    return page;
  }
}

/** Every text of a build with its size, for as long as they are wanted. */
export async function readTexts(
  documentCount: number,
  config: CleaningConfig,
  wanted: () => boolean = () => true,
): Promise<TextSize[]> {
  const sizes: TextSize[] = [];
  while (wanted()) {
    const page = await queryAnalysisDocuments(
      defaultAnalysisDocumentSelection(), "", sizes.length, DOCUMENTS_PER_PAGE, config,
    );
    sizes.push(...page.items.map((item) => ({
      id: item.id, path: item.relativePath, sourcePath: item.sourcePath, tokens: Number(item.tokenCount), types: item.typeCount,
    })));
    if (page.items.length === 0 || sizes.length >= documentCount) break;
  }
  return sizes;
}

/** Forget the build on screen, so that nothing still on its way is drawn. */
export function forgetBuild(): void {
  builds.invalidate();
}
