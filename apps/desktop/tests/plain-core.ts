/**
 * The core written plainly, for corpora small enough to be counted word by word.
 *
 * It answers what Words and Search ask, in the shape of the generated types. `dom/plain-core.test.ts`
 * holds it against answers recorded from the core itself, so the screens can be tested with it.
 * The function stands alone, because the browser tests write it into the page.
 */
import type { AnnotatedFrequencyQuery } from "../src/generated/AnnotatedFrequencyQuery.js";
import type { AnnotatedFrequencyResult } from "../src/generated/AnnotatedFrequencyResult.js";
import type { AnnotatedGroupFrequencyQuery } from "../src/generated/AnnotatedGroupFrequencyQuery.js";
import type { AnnotatedGroupFrequencyResult } from "../src/generated/AnnotatedGroupFrequencyResult.js";
import type { AnalysisDocumentSelection } from "../src/generated/AnalysisDocumentSelection.js";
import type { ConcordanceCollocateRow } from "../src/generated/ConcordanceCollocateRow.js";
import type { ConcordanceCollocationQuery } from "../src/generated/ConcordanceCollocationQuery.js";
import type { ConcordanceCollocationResult } from "../src/generated/ConcordanceCollocationResult.js";
import type { ConcordanceExpansionQuery } from "../src/generated/ConcordanceExpansionQuery.js";
import type { ConcordanceExpansionResult } from "../src/generated/ConcordanceExpansionResult.js";
import type { ConcordanceProfile } from "../src/generated/ConcordanceProfile.js";
import type { ConcordanceProfileQuery } from "../src/generated/ConcordanceProfileQuery.js";
import type { ConcordanceQuery } from "../src/generated/ConcordanceQuery.js";
import type { ConcordanceResult } from "../src/generated/ConcordanceResult.js";
import type { FrequencyPage } from "../src/generated/FrequencyPage.js";
import type { FrequencyQuery } from "../src/generated/FrequencyQuery.js";
import type { FrequencyRowQuery } from "../src/generated/FrequencyRowQuery.js";
import type { GroupFrequencyQuery } from "../src/generated/GroupFrequencyQuery.js";
import type { GroupFrequencyResult } from "../src/generated/GroupFrequencyResult.js";
import type { TermForms } from "../src/generated/TermForms.js";
import type { TermTopDocuments } from "../src/generated/TermTopDocuments.js";

/** A text by its path and its tokens. Its place among the others is its number. */
export interface PlainText {
  path: string;
  words: string[];
}

export interface PlainOptions {
  /** The stem of each type that is not its own stem. */
  stems?: Record<string, string>;
  /** The lemma and the part of speech of each type, or nothing for a corpus without annotation. */
  annotation?: Record<string, [lemma: string, upos: string]>;
  stopwords?: string[];
}

export interface PlainCore {
  query_frequency_list_command(args: { query: FrequencyQuery }): FrequencyPage;
  query_group_frequencies_command(args: { query: GroupFrequencyQuery }): GroupFrequencyResult;
  query_annotated_frequency_command(args: { query: AnnotatedFrequencyQuery }): AnnotatedFrequencyResult;
  query_annotated_group_frequencies_command(args: { query: AnnotatedGroupFrequencyQuery }): AnnotatedGroupFrequencyResult;
  query_term_forms_command(args: { query: FrequencyRowQuery }): TermForms;
  query_term_top_documents_command(args: { query: FrequencyRowQuery }): TermTopDocuments;
  search_concordance_command(args: { query: ConcordanceQuery }): ConcordanceResult;
  query_concordance_profile_command(args: { query: ConcordanceProfileQuery }): ConcordanceProfile;
  query_concordance_collocations_command(args: { query: ConcordanceCollocationQuery }): ConcordanceCollocationResult;
  expand_concordance_context_command(args: { query: ConcordanceExpansionQuery }): ConcordanceExpansionResult;
}

export function plainCore(texts: PlainText[], { stems = {}, annotation, stopwords = [] }: PlainOptions = {}): PlainCore {
  const compare = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
  const folder = (path: string): string => path.slice(0, path.lastIndexOf("/"));
  const folderSize = (name: string): number => texts.reduce((sum, { path, words }) => sum + (folder(path) === name ? words.length : 0), 0);
  const folders = [...new Set(texts.map(({ path }) => folder(path)))].sort((left, right) => folderSize(right) - folderSize(left));
  const inside = (selection: AnalysisDocumentSelection): number[] => texts.map((_, id) => id)
    .filter((id) => selection.allDocuments ? !selection.excludedIds.includes(id) : selection.ids.includes(id));
  const size = (ids: number[]): number => ids.reduce((sum, id) => sum + texts[id].words.length, 0);
  const allowed = (word: string, tokenClass: string): boolean => tokenClass === "all"
    || (tokenClass === "includeNumerals" ? /^\p{N}+$/u.test(word) || (/^\p{L}/u.test(word) && word.length > 1)
      : /^\p{L}/u.test(word) && (tokenClass === "includeSingles" || word.length > 1));

  /** The occurrences of what `name` calls each word, by text. A word without a name is left out. */
  const count = (ids: number[], name: (word: string) => string | null): Map<string, Map<number, number>> => {
    const counts = new Map<string, Map<number, number>>();
    for (const id of ids) {
      for (const word of texts[id].words) {
        const key = name(word);
        if (key === null) continue;
        const byText = counts.get(key) ?? new Map<number, number>();
        counts.set(key, byText.set(id, (byText.get(id) ?? 0) + 1));
      }
    }
    return counts;
  };
  const total = (byText: Map<number, number>): number => [...byText.values()].reduce((sum, value) => sum + value, 0);
  const deviation = (byText: Map<number, number>, ids: number[]): number => {
    const all = total(byText);
    return ids.reduce((sum, id) =>
      sum + Math.abs((byText.get(id) ?? 0) / all - texts[id].words.length / size(ids)), 0) / 2;
  };
  // Independent binomial summation for the deliberately small test corpora.
  const randomDP = (frequency: number, ids: number[]): number | null => {
    const n = size(ids);
    if (!frequency || !n) return null;
    return ids.reduce((sum, id) => {
      const p = texts[id].words.length / n;
      if (p === 0 || p === 1) return sum;
      let probability = (1 - p) ** frequency, deviation = 0;
      for (let k = 0; k <= frequency; k++) {
        deviation += probability * Math.abs(k / frequency - p);
        probability *= (frequency - k) / (k + 1) * p / (1 - p);
      }
      return sum + deviation / 2;
    }, 0);
  };
  const named = (groupBy: string, caseFold: boolean, tokenClass: string) => (word: string): string | null => {
    if (!allowed(word, tokenClass)) return null;
    const key = caseFold ? word.toLowerCase() : word;
    return groupBy === "stem" ? stems[key] ?? key : key;
  };
  const lemmaOf = (word: string): string | null => annotation?.[word.toLowerCase()]?.join("\t") ?? null;
  const uposOf = (word: string): string | null => annotation?.[word.toLowerCase()]?.[1] ?? null;

  type Listed = { token: string; byText: Map<number, number>; frequency: number; dispersion: number };
  const order = (rows: Listed[], key: string, ascending: boolean): Listed[] => {
    const value = (row: Listed): number => key === "range" ? row.byText.size : key === "dispersion" ? row.dispersion : row.frequency;
    return rows.sort((left, right) => key === "token"
      ? compare(left.token, right.token) * (ascending ? 1 : -1)
      : (value(left) - value(right)) * (ascending ? 1 : -1) || compare(left.token, right.token));
  };
  const list = (
    query: Pick<FrequencyQuery, "query" | "matchMode" | "minimumFrequency" | "hideStopwords" | "caseFold" | "sortKey" | "sortDirection">,
    ids: number[],
    name: (word: string) => string | null,
    keep: (key: string) => boolean = () => true,
  ): Listed[] | null => {
    const fold = (text: string): string => query.caseFold ? text.toLowerCase() : text;
    const wanted = fold(query.query.trim());
    let pattern: RegExp | null = null;
    if (query.matchMode === "regex" && wanted !== "") {
      try {
        pattern = new RegExp(query.query.trim(), query.caseFold ? "iu" : "u");
      } catch {
        return null;
      }
    }
    const matches = (key: string): boolean => {
      const word = fold(key.split("\t")[0]);
      if (pattern) return pattern.test(word);
      if (wanted === "") return true;
      return query.matchMode === "exact" ? word === wanted
        : query.matchMode === "startsWith" ? word.startsWith(wanted) : word.includes(wanted);
    };
    const rows = [...count(ids, name)]
      .filter(([key]) => keep(key) && matches(key)
        && !(query.hideStopwords && stopwords.includes(key.split("\t")[0].toLowerCase())))
      .map(([token, byText]) => ({ token, byText, frequency: total(byText), dispersion: deviation(byText, ids) }))
      .filter(({ frequency }) => frequency >= query.minimumFrequency);
    return order(rows, query.sortKey, query.sortDirection === "asc");
  };
  const byFolder = (byText: Map<number, number> | undefined): number[] => folders.map((name) =>
    [...byText ?? []].reduce((sum, [id, value]) => sum + (folder(texts[id].path) === name ? value : 0), 0));
  /** The name that the row of a list gives a word, or null when the word is not of that row. */
  const ofRow = ({ row }: FrequencyRowQuery) => (word: string): string | null => {
    const same = row.unit === "type" ? named("surface", row.caseFold, row.tokenClass)(word) === row.token
      : row.unit === "stem" ? named("stem", true, row.tokenClass)(word) === row.token
        : row.unit === "lemma" ? lemmaOf(word) === `${row.lemma}\t${row.upos}` : uposOf(word) === row.upos;
    return same ? word.toLowerCase() : null;
  };

  type Hit = { id: number; at: number };
  const terms = (query: string): string[] => query.trim().split(/\s+/).filter((term) => term !== "");
  const folded = (caseSensitive: boolean) => (word: string): string => caseSensitive ? word : word.toLowerCase();
  const find = (query: string, caseSensitive: boolean, ids: number[]): Hit[] => {
    const fold = folded(caseSensitive);
    const wanted = terms(query).map(fold);
    return ids.flatMap((id) => texts[id].words.flatMap((_, at) =>
      wanted.every((term, next) => at + next < texts[id].words.length && fold(texts[id].words[at + next]) === term) ? [{ id, at }] : []));
  };
  /** The words around an occurrence, and the text as it was written, with its spaces. */
  const around = ({ id, at }: Hit, length: number, window: number) => {
    const { words, path } = texts[id];
    const left = words.slice(Math.max(0, at - window), at);
    const node = words.slice(at, at + length);
    const right = words.slice(at + length, at + length + window);
    return {
      documentIndex: id,
      sourcePath: path,
      displayName: path.slice(path.lastIndexOf("/") + 1),
      tokenIndex: at,
      nodeTokenLength: length,
      leftContext: left,
      node: node.join(" "),
      rightContext: right,
      leftText: left.map((word) => `${word} `).join(""),
      nodeText: node.join(" "),
      // The file ends with a line break.
      rightText: right.map((word) => ` ${word}`).join("") + (at + length + window < words.length ? " " : "\n"),
    };
  };

  return {
    query_frequency_list_command({ query }) {
      const ids = inside(query.selection);
      const name = named(query.groupBy, query.caseFold, query.tokenClass);
      const rows = list(query, ids, name);
      return {
        totalTerms: rows?.length ?? 0,
        scopedTotalTypes: rows ? count(ids, name).size : 0,
        offset: query.offset,
        limit: query.limit,
        items: (rows ?? []).slice(query.offset, query.offset + query.limit).map((row) => ({
          token: row.token,
          frequency: row.frequency,
          documentFrequency: row.byText.size,
          ratePer10k: row.frequency / size(ids) * 10_000,
          ratePerMillion: row.frequency / size(ids) * 1_000_000,
          dispersion: row.dispersion,
          randomDp: randomDP(row.frequency, ids),
        })),
        selectedDocumentCount: ids.length,
        totalDocumentCount: texts.length,
        scopedTotalTokens: size(ids),
        queryError: rows ? null : "Invalid regex pattern.",
        notices: [],
      };
    },
    query_group_frequencies_command({ query }) {
      const counts = count(texts.map((_, id) => id), named(query.groupBy, query.caseFold, query.tokenClass));
      return { rows: query.tokens.map((token) => ({ token, counts: byFolder(counts.get(token)) })), notices: [] };
    },
    query_annotated_frequency_command({ query }) {
      const ids = inside(query.selection);
      const lemmas = query.mode === "lemmaPos";
      const rows = annotation ? list(query, ids, lemmas ? lemmaOf : uposOf,
        (key) => !lemmas || query.posFilter === null || key.endsWith(`\t${query.posFilter}`)) : [];
      const page = (rows ?? []).slice(query.offset, query.offset + query.limit).map((row) => ({
        upos: row.token.split("\t").at(-1)!,
        raw: row.frequency,
        per10k: row.frequency / size(ids) * 10_000,
        docFreq: row.byText.size,
        docTotal: ids.length,
        dp: row.dispersion,
        randomDp: randomDP(row.frequency, ids),
        dispersionLabel: "",
        topDocShare: Math.max(...row.byText.values()) / row.frequency,
        lemma: row.token.split("\t")[0],
      }));
      return {
        mode: query.mode,
        cache: { state: annotation ? "ready" : "missing", detail: null },
        unavailableMessage: annotation ? null : "Annotation cache missing.",
        queryError: rows ? null : "Invalid regex pattern.",
        totalTokens: size(ids),
        selectedDocumentCount: ids.length,
        totalDocumentCount: texts.length,
        totalRows: rows?.length ?? 0,
        offset: query.offset,
        limit: query.limit,
        posRows: lemmas ? [] : page.map(({ lemma: _, ...row }) => row),
        lexRows: lemmas ? page : [],
      };
    },
    query_annotated_group_frequencies_command({ query }) {
      const ids = texts.map((_, id) => id);
      const lemmas = count(ids, lemmaOf);
      const parts = count(ids, uposOf);
      return {
        counts: query.rows.map((row) =>
          byFolder(row.mode === "pos" ? parts.get(row.upos) : lemmas.get(`${row.lemma}\t${row.upos}`))),
      };
    },
    query_term_forms_command({ query }) {
      const forms = [...count(inside(query.selection), ofRow(query))]
        .map(([token, byText]) => ({ token, frequency: total(byText) }))
        .sort((left, right) => right.frequency - left.frequency || compare(left.token, right.token));
      return {
        totalForms: forms.length,
        frequency: forms.reduce((sum, { frequency }) => sum + frequency, 0),
        items: forms.slice(0, query.limit),
      };
    },
    query_term_top_documents_command({ query }) {
      const wanted = ofRow(query);
      const byText = count(inside(query.selection), (word) => wanted(word) === null ? null : "").get("") ?? new Map<number, number>();
      const documents = [...byText].sort((left, right) => right[1] - left[1] || left[0] - right[0]);
      return {
        documentsWithTerm: documents.length,
        items: documents.slice(0, query.limit).map(([id, value]) => ({
          documentId: id,
          sourcePath: texts[id].path,
          relativePath: texts[id].path,
          tokenCount: texts[id].words.length,
          count: value,
          ratePer10k: value / texts[id].words.length * 10_000,
          ratePerMillion: value / texts[id].words.length * 1_000_000,
        })),
      };
    },
    search_concordance_command({ query }) {
      const ids = inside(query.selection);
      const length = terms(query.query).length;
      const fold = folded(query.caseSensitive);
      const wordAt = ({ id, at }: Hit, key: string): string => {
        if (key === "node") return texts[id].words.slice(at, at + length).map(fold).join(" ");
        const distance = Number(key.at(-1));
        return fold(texts[id].words[key.startsWith("left") ? at - distance : at + length - 1 + distance] ?? "");
      };
      const filter = query.contextFilter === null ? null : fold(query.contextFilter.trim());
      const window = query.contextFilterWindowTokens ?? query.windowTokens;
      const kept = find(query.query, query.caseSensitive, ids).filter(({ id, at }) => {
        if (filter === null) return true;
        const { words } = texts[id];
        const left = query.contextFilterDirection === "right" ? [] : words.slice(Math.max(0, at - window), at);
        const right = query.contextFilterDirection === "left" ? [] : words.slice(at + length, at + length + window);
        return [...left, ...right].some((word) => fold(word) === filter);
      });
      const keys = query.sortKeys.filter((key) => key !== "filePosition");
      const lines = kept.map((hit) => ({ hit, by: keys.map((key) => wordAt(hit, key)) }))
        .sort((left, right) => left.by.map((word, key) => compare(word, right.by[key])).find((side) => side !== 0) ?? 0);
      const byText = new Map<number, number>();
      for (const { id } of kept) byText.set(id, (byText.get(id) ?? 0) + 1);
      return {
        query: query.query.trim(),
        contextFilter: query.contextFilter,
        caseSensitive: query.caseSensitive,
        sortKeys: query.sortKeys,
        windowTokens: query.windowTokens,
        totalHits: kept.length,
        documentsWithHits: byText.size,
        selectedDocumentsTotal: ids.length,
        selectedTokensTotal: size(ids),
        dp: kept.length === 0 ? 0 : deviation(byText, ids),
        randomDp: randomDP(kept.length, ids),
        dispersionLabel: "",
        topDocumentShare: kept.length === 0 ? 0 : Math.max(...byText.values()) / kept.length,
        offset: query.offset,
        limit: query.limit,
        rows: query.includeRows
          ? lines.slice(query.offset, query.offset + query.limit).map(({ hit }) => around(hit, length, query.windowTokens)) : null,
        distribution: null,
      };
    },
    query_concordance_profile_command({ query }) {
      const ids = inside(query.selection);
      const fold = folded(query.caseSensitive);
      const length = terms(query.query).length;
      const found = find(query.query, query.caseSensitive, ids);
      const byText = new Map<number, number>();
      for (const { id } of found) byText.set(id, (byText.get(id) ?? 0) + 1);
      // One interval for each subcorpus, and the others by size. What rounding leaves goes to the largest remainders.
      const spare = Math.max(0, query.intervals - folders.length);
      const exact = folders.map((name) => folderSize(name) * spare / size(texts.map((_, id) => id)));
      const shares = exact.map((share) => 1 + Math.floor(share));
      const left = query.intervals - shares.reduce((sum, share) => sum + share, 0);
      exact.map((share, index) => ({ rest: share - Math.floor(share), index }))
        .sort((one, other) => other.rest - one.rest || one.index - other.index)
        .slice(0, left).forEach(({ index }) => { shares[index] += 1; });
      const beside = (word: (hit: Hit) => string | undefined) => {
        const counts = new Map<string, number>();
        for (const hit of found) {
          const token = word(hit);
          if (token !== undefined) counts.set(fold(token), (counts.get(fold(token)) ?? 0) + 1);
        }
        const frequency = (token: string): number => ids.reduce((sum, id) =>
          sum + texts[id].words.filter((other) => fold(other) === token).length, 0);
        return [...counts].map(([token, count]) => ({ token, count }))
          .sort((one, other) => other.count - one.count || frequency(other.token) - frequency(one.token) || compare(one.token, other.token))
          .slice(0, 20);
      };
      return {
        query: query.query.trim(),
        caseSensitive: query.caseSensitive,
        totalHits: found.length,
        groups: folders.map((name, index) => {
          const own = texts.flatMap(({ path }, id) => folder(path) === name ? [id] : []);
          const intervals = new Array<number>(shares[index]).fill(0);
          for (const { id, at } of found.filter((hit) => own.includes(hit.id))) {
            const position = size(own.filter((other) => other < id)) + at;
            intervals[Math.floor(position * shares[index] / size(own))] += 1;
          }
          const chosen = own.filter((id) => ids.includes(id));
          return {
            occurrences: intervals.reduce((sum, value) => sum + value, 0),
            selectedDocuments: chosen.length,
            documentsWithHits: chosen.filter((id) => byText.has(id)).length,
            selectedTokens: size(chosen),
            intervals,
          };
        }),
        documentIds: [...byText.keys()],
        documentCounts: [...byText.values()],
        left: beside(({ id, at }) => texts[id].words[at - 1]),
        right: beside(({ id, at }) => texts[id].words[at + length]),
      };
    },
    query_concordance_collocations_command({ query }) {
      const ids = inside(query.selection);
      const fold = folded(query.caseSensitive);
      const length = terms(query.query).length;
      const found = find(query.query, query.caseSensitive, ids);
      type Near = { left: number[]; right: number[]; inside: number; frequency: number };
      const near = new Map<string, Near>();
      let n = 0;
      let r1 = 0;
      for (const id of ids) {
        const own = found.filter((hit) => hit.id === id).map(({ at }) => at);
        texts[id].words.forEach((word, at) => {
          if (own.some((start) => at >= start && at < start + length)) return;
          n += 1;
          const row = near.get(fold(word)) ?? { left: [0, 0, 0, 0, 0], right: [0, 0, 0, 0, 0], inside: 0, frequency: 0 };
          near.set(fold(word), row);
          row.frequency += 1;
          // How far the word stands from the next occurrence and from the last one.
          const before = query.direction === "right" ? Infinity : Math.min(...own.map((start) => start - at).filter((distance) => distance > 0));
          const after = query.direction === "left" ? Infinity : Math.min(...own.map((start) => at - start - length + 1).filter((distance) => distance > 0));
          const distance = Math.min(before, after);
          if (distance > query.span) return;
          r1 += 1;
          row.inside += 1;
          if (distance <= 5) (before <= after ? row.left : row.right)[distance - 1] += 1;
        });
      }
      const finite = (value: number): number | null => Number.isFinite(value) ? value : null;
      const rows = [...near].flatMap(([surface, { left, right, inside: o11, frequency }]): ConcordanceCollocateRow[] => {
        if (o11 === 0 || o11 < query.minCooccurrence || frequency < query.minCollocateFrequency
          || (query.hideStopwords && stopwords.includes(surface.toLowerCase()))) return [];
        const o21 = frequency - o11;
        const expected = r1 * frequency / n;
        const cells = [[o11, r1, frequency], [r1 - o11, r1, n - frequency], [o21, n - r1, frequency], [n - r1 - o21, n - r1, n - frequency]];
        return [{
          surface,
          o11,
          o12: r1 - o11,
          o21,
          o22: n - r1 - o21,
          collocateFrequency: frequency,
          positionCounts: { left: query.direction === "right" ? [0, 0, 0, 0, 0] : left, right: query.direction === "left" ? [0, 0, 0, 0, 0] : right },
          mi: Math.log2(o11 / expected),
          mi3: Math.log2(o11 ** 3 / expected),
          tScore: (o11 - expected) / Math.sqrt(o11),
          zScore: (o11 - expected) / Math.sqrt(expected),
          g2: 2 * cells.reduce((sum, [seen, row, column]) => sum + (seen === 0 ? 0 : seen * Math.log(seen * n / (row * column))), 0),
          logRatio: o21 === 0 ? null : finite(Math.log2((o11 / r1) / (o21 / (n - r1)))),
        }];
      });
      const direction = query.sortDirection === "asc" ? 1 : -1;
      const byScore = (one: ConcordanceCollocateRow, other: ConcordanceCollocateRow, way: number): number => {
        const [first, second] = [one[query.sortMeasure], other[query.sortMeasure]];
        return first === null || second === null ? Number(first === null) - Number(second === null) : (first - second) * way;
      };
      rows.sort((one, other) => (query.sortKey === "nearQuery" ? (one.o11 - other.o11) * direction
        : query.sortKey === "corpusFrequency" ? (one.collocateFrequency - other.collocateFrequency) * direction : byScore(one, other, direction))
        || byScore(one, other, -1) || other.o11 - one.o11 || other.collocateFrequency - one.collocateFrequency || compare(one.surface, other.surface));
      const associated = query.sortKey === "association" ? rows.filter(row => row[query.sortMeasure] !== null && row.o11 * row.o22 > row.o21 * row.o12) : [];
      const { selection: _, language: __, ...asked } = query;
      return { ...asked, query: query.query.trim(), r1, n, fNode: found.length, totalCandidates: rows.length, rows: rows.slice(0, query.limit),
        associationRows: associated.slice(0, query.limit), associationCandidates: associated.length };
    },
    expand_concordance_context_command({ query }) {
      const { documentIndex, tokenIndex, nodeTokenLength, windowTokens } = query;
      return {
        ...around({ id: documentIndex, at: tokenIndex }, nodeTokenLength, windowTokens),
        windowTokens,
        nodeTokens: texts[documentIndex].words.slice(tokenIndex, tokenIndex + nodeTokenLength),
      };
    },
  };
}
