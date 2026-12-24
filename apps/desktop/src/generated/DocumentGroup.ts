export type DocumentGroup = {
/**
 * Name of the folder. Absent for documents that lie directly in the shared folder.
 */
name: string | null,
/**
 * Path of the folder, as `source_path` writes it. It tells apart folders of the same name
 * and is absent when the name is.
 */
path: string | null,
/**
 * Analysis document IDs, in ascending order.
 */
documentIds: Array<number>, tokenCount: number, };
