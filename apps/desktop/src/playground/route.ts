import type { KeynessLocation } from "../features/analyse/keyness/screen";
export type View = "corpus" | "words" | "search" | "ngrams" | "keyness";
export interface Route { id: string; view: View; query: string; tab: string; group?: "en" | "pt"; keyness?: KeynessLocation }
export const initial = (id: string): Route => ({id, view:"corpus",query:"",tab:""});
export function parse(hash: string): Route | null {
  const parts = hash.replace(/^#/, "").split("/");
  if (!parts[0]) return null;
  try {
    const [id, view = "corpus", query = "", tab = "", group = ""] = parts.map(decodeURIComponent);
    if (!/^[a-z0-9-]+$/.test(id) || !["corpus","words","search","ngrams","keyness"].includes(view)) return null;
    const route: Route = { id, view: view as View, query, tab };
    // Key words was a tab of Words. Its addresses go on working.
    if (view==="words" && tab==="keyWords") { route.view="keyness"; route.tab="words"; }
    if (view==="ngrams" && (group==="en" || group==="pt")) route.group=group;
    if (route.view==="keyness" && group) {
      try {
        const value: unknown=JSON.parse(group);
        if (typeof value==="object" && value!==null && "a" in value && "b" in value && "view" in value && "word" in value
          && typeof value.a==="string" && typeof value.b==="string"
          && (value.view==="estimates" || value.view==="texts" || value.view==="table" || value.view==="words")
          && (typeof value.word==="string" || value.word===null)) {
          route.keyness={a:value.a,b:value.b,view:value.view,word:value.word};
          if ("include" in value && (value.include==="includeSingles" || value.include==="includeNumerals" || value.include==="all")) route.keyness.include=value.include;
          if ("hideStopwords" in value && value.hideStopwords===true) route.keyness.hideStopwords=true;
          if ("ratioKind" in value && value.ratioKind==="shrunken") route.keyness.ratioKind=value.ratioKind;
          if ("rate" in value && (value.rate==="10000" || value.rate==="100000" || value.rate==="1000000")) route.keyness.rate=value.rate;
          if ("part" in value && typeof value.part==="string" && /^[A-Z]{1,5}$/.test(value.part)) route.keyness.part=value.part;
        }
      } catch {/* Invalid comparison addresses open the first question. */}
    }
    return route;
  } catch { return null; }
}
export function format(route: Route): string {
  const parts = [route.id, route.view, route.query, route.tab];
  if(route.view==="ngrams"&&route.group) parts.push(route.group);
  if(route.view==="keyness"&&route.keyness) {
    const {a,b,view,word,include,hideStopwords,part,ratioKind,rate}=route.keyness;
    parts.push(JSON.stringify({a,b,view,word,...(include&&include!=="alphabetic"?{include}:{}),...(hideStopwords?{hideStopwords:true}:{}),...(part&&route.tab==="parts"?{part}:{}),...(ratioKind==="shrunken"?{ratioKind}:{}),...(rate&&rate!=="none"?{rate}:{})}));
  }
  while (parts.length > 2 && !parts[parts.length-1]) parts.pop();
  return "#" + parts.map(encodeURIComponent).join("/");
}
