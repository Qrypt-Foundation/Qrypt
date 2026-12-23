/**
 * The scenarios a run of an offline suite covers: all of them, those whose names contain one of the arguments, or with `2/3`
 * the second of three shares. CI runs shares, so a new scenario is always in one of them.
 */
export function pick(names: string[], args: string[]): string[] {
  const share = args.map((a) => /^(\d+)\/(\d+)$/.exec(a)).find(Boolean);
  if (share) {
    const [part, of] = [Number(share[1]), Number(share[2])];
    if (args.length > 1 || part < 1 || part > of || of > names.length) throw Error(`cannot run share ${args.join(" ")} of ${names.length} scenarios`);
    return names.filter((_, i) => i % of === part - 1);
  }
  const unknown = args.find((a) => !names.some((n) => n.includes(a)));
  if (unknown) throw Error(`no scenario is called "${unknown}". There are: ${names.join(", ")}`);
  return args.length ? names.filter((n) => args.some((a) => n.includes(a))) : names;
}
