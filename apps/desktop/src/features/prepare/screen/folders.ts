/** Mirror analysis/document_groups.rs before an analysis has been built. */
function location(path: string) {
  const unix = path.startsWith("/");
  const network = path.startsWith("\\\\?\\UNC\\") || (path.startsWith("\\\\") && !path.startsWith("\\\\?\\"));
  const prefix = path.startsWith("\\\\?\\UNC\\") ? 8 : path.startsWith("\\\\?\\") ? 4 : network ? 2 : unix ? 1 : 0;
  const skip = network ? 2 : prefix === 4 || path[1] === ":" && !unix ? 1 : 0;
  let anchor = path.slice(0, prefix);
  const folders = [];
  let index = 0;
  for (const match of path.slice(prefix).matchAll(unix ? /([^/]*)\//g : /([^/\\]*)[/\\]/g)) {
    const end = prefix + match.index! + match[1].length;
    if (index++ < skip) anchor = path.slice(0, end + 1);
    else if (match[1]) folders.push({ name: match[1], path: path.slice(0, end) });
  }
  return { anchor, folders };
}

export function subcorpora(paths: string[]) {
  const locations = paths.map(location);
  const first = locations[0];
  let shared = first?.folders.length ?? 0;
  for (const item of locations) {
    if (first.anchor !== item.anchor) shared = 0;
    for (let i = 0; i < shared; i++) {
      if (first.folders[i].name !== item.folders[i]?.name) shared = i;
    }
  }
  const groups = new Map<string, { name: string; paths: string[] }>();
  locations.forEach(({ folders }, i) => {
    const folder = folders[shared];
    const key = folder?.path ?? "";
    const group = groups.get(key) ?? { name: folder?.name ?? "", paths: [] as string[] };
    group.paths.push(paths[i]);
    groups.set(key, group);
  });
  if (groups.size < 2) groups.clear();
  return groups;
}

/** The folder of a text inside its project; empty beside the project file or outside it. */
export function folderInside(root: string, path: string) {
  const folder = path.replace(/[/\\][^/\\]*$/, "");
  const base = root.replace(/[/\\]$/, "");
  return base && folder.startsWith(base) && /^[/\\]/.test(folder.slice(base.length)) ? folder.slice(base.length + 1) : "";
}

/** The shortest common suffix length that distinguishes files with the same name. */
export function sourceLabels(paths: string[]): Map<string, string> {
  const groups = new Map<string, { path: string; parts: string[] }[]>();
  for (const path of paths) {
    const parts = path.startsWith("/") ? path.split("/") : path.split(/[/\\]/);
    const name = parts.at(-1) ?? path;
    const group = groups.get(name) ?? [];
    group.push({ path, parts }); groups.set(name, group);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    const max = Math.max(...group.map(item => item.parts.length));
    for (let count = 1; count <= max; count++) {
      const suffixes = group.map(item => item.parts.slice(-count).join("/"));
      if (new Set(suffixes).size === group.length || count === max) {
        group.forEach((item, index) => labels.set(item.path, suffixes[index]));
        break;
      }
    }
  }
  return labels;
}
