export type PassageScanConfig = {
/**
 * Minimum distinct texts for passages. A passage always needs at least two.
 * Repeated single lines also retain candidates with five occurrences.
 */
minimumTexts: number,
/**
 * Ceiling for the conservative estimate of scan working memory.
 */
memoryCeilingBytes: number, };
