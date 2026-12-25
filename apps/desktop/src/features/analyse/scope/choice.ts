/**
 * The texts that Words and Search describe: the whole corpus, one subcorpus, or texts chosen one by one.
 *
 * One choice holds for both screens. It lasts until the next build.
 */
import type { AnalysisDocumentSelection, DocumentGroup } from "../ipc";
import { TOP_FOLDER } from "../corpus/profile";
import { texts } from "../corpus/format";

export interface Subcorpus {
  name: string;
  ids: readonly number[];
  tokens: number;
  path?: string | null;
}

/** What a list or a search is asked about. */
export interface Scope {
  selection: AnalysisDocumentSelection;
  /** Place of the chosen subcorpus, or null. */
  subcorpus: number | null;
  /** The chosen texts, or null for the whole corpus. */
  ids: ReadonlySet<number> | null;
  /** The name of the choice, or null for the whole corpus. */
  name: string | null;
}

export const WHOLE_CORPUS: Scope = {
  selection: { allDocuments: true, ids: [], excludedIds: [] },
  subcorpus: null,
  ids: null,
  name: null,
};

export class TextChoice {
  #subcorpora: readonly Subcorpus[] = [];
  #documentCount = 0;
  #scope = WHOLE_CORPUS;
  readonly #listeners: Array<() => void> = [];

  /** The subcorpora of the build, or none when the corpus has fewer than two. */
  get subcorpora(): readonly Subcorpus[] {
    return this.#subcorpora;
  }

  get documentCount(): number {
    return this.#documentCount;
  }

  /** The same object until the choice changes. */
  get scope(): Scope {
    return this.#scope;
  }

  onChange(listener: () => void): void {
    this.#listeners.push(listener);
  }

  /** Forget the choice, for a build that begins or a project that closes. */
  reset(): void {
    this.#subcorpora = [];
    this.#documentCount = 0;
    this.#scope = WHOLE_CORPUS;
    this.#tell();
  }

  /** Receive the texts of a build. */
  receive(groups: readonly DocumentGroup[], documentCount: number): void {
    this.#documentCount = documentCount;
    this.#subcorpora = groups.length < 2 ? [] : groups.map((group) => ({
      name: group.name ?? TOP_FOLDER,
      ids: group.documentIds,
      tokens: group.tokenCount,
      path: group.path,
    }));
    this.#tell();
  }

  chooseWhole(): void {
    this.#set(WHOLE_CORPUS);
  }

  chooseSubcorpus(index: number): void {
    const { ids, name } = this.#subcorpora[index];
    if (this.#scope.subcorpus === index) return;
    this.#set({ selection: selectionOf(ids), subcorpus: index, ids: new Set(ids), name });
  }

  /** Go back to a former choice of the same build. */
  restore(scope: Scope): void {
    this.#set(scope);
  }

  /** Choose texts one by one. All of them, or exactly one subcorpus, is the choice that the menu offers. */
  chooseTexts(ids: ReadonlySet<number>): void {
    if (ids.size === 0) return;
    if (ids.size === this.#documentCount) return this.chooseWhole();
    const index = this.#subcorpora.findIndex((subcorpus) =>
      subcorpus.ids.length === ids.size && subcorpus.ids.every((id) => ids.has(id)));
    if (index >= 0) return this.chooseSubcorpus(index);
    const sorted = [...ids].sort((left, right) => left - right);
    this.#set({ selection: selectionOf(sorted), subcorpus: null, ids: new Set(sorted), name: texts(sorted.length) });
  }

  #set(scope: Scope): void {
    if (this.#scope === scope) return;
    this.#scope = scope;
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) listener();
  }
}

const selectionOf = (ids: readonly number[]): AnalysisDocumentSelection =>
  ({ allDocuments: false, ids: [...ids], excludedIds: [] });
