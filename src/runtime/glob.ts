/**
 * Minimal glob. `**` as a whole path segment crosses directories; `*` and `?`
 * stay inside one segment. Braces, character classes and negation are not
 * supported and are rejected by `unsupportedGlobSyntax`, so a scope written
 * with them fails loudly instead of silently matching nothing.
 */
export function globToRegExp(glob: string): RegExp {
  let re = '^';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      const double = glob[i + 1] === '*';
      const segmentStart = i === 0 || glob[i - 1] === '/';
      if (double && segmentStart && glob[i + 2] === '/') {
        re += '(?:[\\s\\S]*/)?';
        i += 2;
      } else if (double && segmentStart && i + 2 === glob.length) {
        re += '[\\s\\S]*';
        i += 1;
      } else {
        re += '[^/]*';
        if (double) i += 1;
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(re + '$');
}

export function unsupportedGlobSyntax(glob: string): string | null {
  const bad = glob.match(/[{}[\]!\\]/);
  if (bad) return `"${glob}" uses "${bad[0]}", which this glob syntax does not support (only *, ** and ?)`;
  if (glob.startsWith('/') || glob.split('/').includes('..')) return `"${glob}" must be relative to the workspace root`;
  return null;
}

/** `relPath` must already use forward slashes, relative to the workspace root. */
export function matchesAny(relPath: string, globs: string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(relPath));
}
