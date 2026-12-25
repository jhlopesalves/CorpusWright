export type View = "corpus" | "words" | "search" | "ngrams";
export interface Route { id: string; view: View; query: string; tab: string }
export const initial = (id: string): Route => ({id, view:"corpus",query:"",tab:""});
export function parse(hash: string): Route | null {
  const parts = hash.replace(/^#/, "").split("/");
  if (!parts[0]) return null;
  try {
    const [id, view = "corpus", query = "", tab = ""] = parts.map(decodeURIComponent);
    if (!/^[a-z0-9-]+$/.test(id) || !["corpus","words","search","ngrams"].includes(view)) return null;
    return { id, view: view as View, query, tab };
  } catch { return null; }
}
export function format(route: Route): string {
  const parts = [route.id, route.view, route.query, route.tab];
  while (parts.length > 2 && !parts[parts.length-1]) parts.pop();
  return "#" + parts.map(encodeURIComponent).join("/");
}
