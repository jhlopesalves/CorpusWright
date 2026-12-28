/** The most files in one message. With thousands of them the page could not answer in the meantime. */
const PART = 200;

/** The files in parts, each with the place where it begins. */
export function* parts<File>(files: readonly File[]): Generator<[number, File[]]> {
  for (let at = 0; at < files.length; at += PART) yield [at, files.slice(at, at + PART)];
}
