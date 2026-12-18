// Small glob matcher for file ownership: supports **, *, ? and literal paths.
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (g.endsWith('/')) g += '**';
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        // "**/" matches zero or more directories; "**" at the end matches everything.
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(path: string, globs: string[]): boolean {
  const p = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return globs.some((g) => globToRegExp(g).test(p));
}

/** The literal directory part before the first wildcard, e.g. "src/api/**" -> "src/api/". */
export function staticPrefix(glob: string): string {
  const g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  const i = g.search(/[*?]/);
  return i === -1 ? g : g.slice(0, i);
}

/**
 * Conservative overlap check between two globs: true if some path could match both.
 * Exact for literals; for wildcards it compares static prefixes, which may report
 * an overlap that a full check would not. That errs on the side of safety.
 */
export function globsOverlap(a: string, b: string): boolean {
  const pa = staticPrefix(a);
  const pb = staticPrefix(b);
  const aLit = pa === a.replace(/^\.\//, '');
  const bLit = pb === b.replace(/^\.\//, '');
  if (aLit && bLit) return pa === pb;
  if (aLit) return globToRegExp(b).test(pa);
  if (bLit) return globToRegExp(a).test(pb);
  return pa.startsWith(pb) || pb.startsWith(pa);
}
