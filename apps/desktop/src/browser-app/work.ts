/** Work that a worker does in slices, so that it hears what arrives in the meantime. */

/** How long a slice is, in milliseconds. */
export const SLICE = 12;

/** Let the messages that arrived in the meantime in. A timer would wait for some milliseconds. */
const turn = new MessageChannel();
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    turn.port1.onmessage = () => resolve();
    turn.port2.postMessage(null);
  });
}

/** The most files in one message. With thousands of them the page could not answer in the meantime. */
const PART = 200;

/** The files in parts, each with the place where it begins. */
export function* parts<File>(files: readonly File[]): Generator<[number, File[]]> {
  for (let at = 0; at < files.length; at += PART) yield [at, files.slice(at, at + PART)];
}
