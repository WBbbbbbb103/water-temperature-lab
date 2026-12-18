function kind(name) {
  if (!/\.rpt$/i.test(name)) return '';
  if (/clock[_ -]?utilization/i.test(name)) return '';
  if (/timing(?:[_ -]?summary)?/i.test(name)) return 'timing';
  return /utilization/i.test(name) ? 'utilization' : '';
}

async function readFolder(folder, path, candidates, depth, outputTree = false) {
  const timing = [], utilization = [];
  const dirs = [];
  for await (const entry of folder.values()) {
    if (entry.kind === 'file') {
      const bucket = kind(entry.name);
      if (bucket === 'timing') timing.push(await entry.getFile());
      if (bucket === 'utilization') utilization.push(await entry.getFile());
    } else if (depth < 3 && (outputTree || /(?:\.runs|^reports?$|^output$|^outputs$|^(?:impl|synth)_\d+$)/i.test(entry.name))) {
      dirs.push(entry);
    }
  }
  const select = list => list.sort((a, b) => {
    const rank = file => /(?:timing_summary_routed|utilization_routed)\.rpt$/i.test(file.name) ? 3
      : /(?:timing_summary|utilization_placed)\.rpt$/i.test(file.name) ? 2
      : /routed/i.test(file.name) ? 1 : 0;
    return rank(b) - rank(a) || b.lastModified - a.lastModified;
  })[0];
  const files = [select(timing), select(utilization)].filter(Boolean);
  if (files.length) candidates.push({
    path, files, complete: files.length === 2,
    newest: Math.max(...files.map(file => file.lastModified)),
    implementation: /(?:impl_\d+|routed)/i.test(path + files.map(file => file.name).join(' ')),
  });
  for (const subdir of dirs) {
    await readFolder(subdir, path + '/' + subdir.name, candidates, depth + 1,
      outputTree || /^outputs?$/i.test(subdir.name));
  }
}

export async function findVivadoReports(directory) {
  const candidates = [];
  await readFolder(directory, directory.name, candidates, 0);
  return candidates.sort((a, b) =>
    Number(b.complete) - Number(a.complete) ||
    Number(b.implementation) - Number(a.implementation) ||
    b.newest - a.newest)[0] ?? null;
}
