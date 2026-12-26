export type SpeakerLabelPlace = {
/**
 * Position of the label in the list of the same answer.
 */
label: number,
/**
 * Line of the original text, from 0.
 */
line: number,
/**
 * Where the label begins and ends in its line, in the units of JavaScript strings.
 */
start: number, end: number, };
