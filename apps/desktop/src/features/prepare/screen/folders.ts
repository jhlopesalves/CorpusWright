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
