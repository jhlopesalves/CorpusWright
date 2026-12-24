export type DispersionReference = { frequency: number,
/**
 * DP when the occurrences are shared out as closely to the document lengths as whole
 * occurrences allow.
 */
lowestDispersion: number,
/**
 * Mean DP over every way to place the occurrences at random among the tokens.
 */
randomDispersion: number, };
