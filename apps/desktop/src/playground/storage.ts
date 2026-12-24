/** Best-effort storage. A blocked browser or depleted quota never blocks analysis. */
import type { Resource } from "./catalogue";
import { resourceUrl } from "./catalogue";

const DATABASE = "corpuswright-playground-v1";
const STORE = "downloads";
interface Stored { sha256: string; bytes: ArrayBuffer }
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(DATABASE, 1); } catch (error) { reject(error); return; }
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Browser storage is blocked."));
  });
}
async function transaction<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await database();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = use(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  } catch { return undefined; }
}
export async function stored(key: string, resource: Resource): Promise<boolean> {
  const entry = await transaction<Stored>("readonly", store => store.get(key));
  return entry?.sha256 === resource.sha256 && entry.bytes.byteLength === resource.bytes;
}
export async function checksum(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, "0")).join("");
}
async function matches(bytes: ArrayBuffer, resource: Resource): Promise<boolean> {
  return bytes.byteLength === resource.bytes && await checksum(bytes) === resource.sha256;
}
export async function download(key: string, resource: Resource, signal: AbortSignal, progress: (read: number, total: number) => void): Promise<ArrayBuffer> {
  const entry = await transaction<Stored>("readonly", store => store.get(key));
  if (entry && entry.sha256 === resource.sha256 && await matches(entry.bytes, resource)) {
    progress(resource.bytes, resource.bytes);
    return entry.bytes;
  }
  if (entry) await transaction("readwrite", store => store.delete(key));
  const response = await fetch(resourceUrl(resource.file), { signal, cache: "no-store" });
  if (!response.ok || !response.body) throw Error("The corpus could not be downloaded.");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(resource.bytes);
  let position = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (position + value.length > bytes.length) throw Error("Corpus download has an incorrect size.");
      bytes.set(value, position);
      position += value.length;
      progress(position, resource.bytes);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (position !== bytes.length || !await matches(bytes.buffer, resource)) throw Error("The corpus checksum does not match.");
  await transaction("readwrite", store => store.put({sha256: resource.sha256, bytes: bytes.buffer}, key));
  return bytes.buffer;
}
