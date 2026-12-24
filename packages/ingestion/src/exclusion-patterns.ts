import { createHash } from "node:crypto";

/**
 * ING-003 (owner decision Q6): add-only exclusion patterns, a bounded gitignore subset.
 *
 * - `*` matches any characters except `/`; `?` matches one character except `/`.
 * - A whole segment `**` matches zero or more segments.
 * - A leading `/` anchors the pattern at the snapshot root. A pattern that contains a `/`
 *   elsewhere is anchored too (gitignore semantics); one without a `/` matches a name at any
 *   depth.
 * - A trailing `/` matches directories only (and so everything below them).
 * - A pattern without a trailing `/` matches a file or a directory of that name.
 *
 * There is no negation, character class or escape: patterns can only add exclusions, and
 * nothing can re-include a file another rule excluded. Matching is segment-wise with an
 * O(n·m) wildcard algorithm, so no input can make it backtrack exponentially.
 */
export const MAX_EXCLUSION_PATTERNS = 100;
export const MAX_EXCLUSION_PATTERN_LENGTH = 200;
const MAX_PATTERN_SEGMENTS = 32;

export class ExclusionPatternError extends Error {
  readonly pattern: string;

  constructor(pattern: string, reason: string) {
    super(reason);
    this.name = "ExclusionPatternError";
    this.pattern = pattern;
  }
}

type CompiledPattern = {
  segments: string[];
  anchored: boolean;
  directoryOnly: boolean;
};

// Printable characters only; no backslash, `!`, `[`, `]` or control characters.
const ALLOWED = /^[\x20-\x7e\u00a0-\uffff]+$/u;
const FORBIDDEN = /[\\![\]\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

function compile(pattern: string): CompiledPattern {
  if (pattern.length === 0 || pattern.length > MAX_EXCLUSION_PATTERN_LENGTH)
    throw new ExclusionPatternError(
      pattern,
      `Each pattern must be 1 to ${MAX_EXCLUSION_PATTERN_LENGTH} characters.`,
    );
  if (!ALLOWED.test(pattern) || FORBIDDEN.test(pattern))
    throw new ExclusionPatternError(
      pattern,
      "Patterns may not contain control characters, \\, !, [ or ].",
    );
  if (pattern.trim() !== pattern)
    throw new ExclusionPatternError(
      pattern,
      "Patterns may not start or end with a space.",
    );
  let body = pattern;
  const directoryOnly = body.endsWith("/");
  if (directoryOnly) body = body.slice(0, -1);
  const leadingSlash = body.startsWith("/");
  if (leadingSlash) body = body.slice(1);
  if (body.length === 0)
    throw new ExclusionPatternError(pattern, "A pattern needs a name.");
  const segments = body.split("/");
  if (segments.length > MAX_PATTERN_SEGMENTS)
    throw new ExclusionPatternError(pattern, "The pattern is too deep.");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..")
      throw new ExclusionPatternError(
        pattern,
        "Empty, . and .. segments are not allowed.",
      );
    if (segment.includes("**") && segment !== "**")
      throw new ExclusionPatternError(
        pattern,
        "** must be a whole segment (for example a/**/b).",
      );
  }
  return {
    segments,
    anchored: leadingSlash || segments.length > 1,
    directoryOnly,
  };
}

/** Validates and normalises a list (deduplicated, order kept). Throws on the first problem. */
export function normalizeExclusionPatterns(
  patterns: readonly string[],
): string[] {
  if (patterns.length > MAX_EXCLUSION_PATTERNS)
    throw new ExclusionPatternError(
      "",
      `At most ${MAX_EXCLUSION_PATTERNS} patterns are allowed.`,
    );
  const seen = new Set<string>();
  const result: string[] = [];
  for (const pattern of patterns) {
    compile(pattern);
    if (!seen.has(pattern)) {
      seen.add(pattern);
      result.push(pattern);
    }
  }
  return result;
}

/** SHA-256 of the normalised list; the empty list has a fixed digest. */
export function exclusionPatternsDigest(patterns: readonly string[]): Buffer {
  const hash = createHash("sha256").update("revfolio-exclusions-v1\n");
  for (const pattern of patterns) hash.update(pattern).update("\n");
  return hash.digest();
}

/** Classic linear-space wildcard match of one segment (`*`, `?`), O(n·m) worst case. */
function segmentMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      mark = t;
      p += 1;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      t = mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

/**
 * True when the pattern matches the path or a directory that contains it. One forward pass:
 * `reached` holds the pattern positions reachable after the segments read so far, so each
 * path segment is looked at once per position (at most {@link MAX_PATTERN_SEGMENTS}) and the
 * cost grows linearly with depth. Paths come from untrusted archives and repositories.
 */
function matchesPathOrParent(
  { segments: pattern, directoryOnly }: CompiledPattern,
  path: string[],
  isDirectory: boolean,
): boolean {
  const end = pattern.length;
  let reached = new Uint8Array(end + 1);
  let next = new Uint8Array(end + 1);
  // `**` spans zero or more segments, so the position after it is reached as well.
  const reach = (positions: Uint8Array, position: number) => {
    let at = position;
    positions[at] = 1;
    while (at < end && pattern[at] === "**") positions[(at += 1)] = 1;
  };
  reach(reached, 0);
  for (let index = 0; index < path.length; index += 1) {
    next.fill(0);
    let any = false;
    for (let at = 0; at < end; at += 1) {
      if (reached[at] === 0) continue;
      if (pattern[at] === "**") reach(next, at);
      else if (segmentMatches(pattern[at]!, path[index]!)) reach(next, at + 1);
      else continue;
      any = true;
    }
    if (!any) return false;
    // Everything before the last segment is a directory.
    const directory = index < path.length - 1 || isDirectory;
    if (next[end] === 1 && (directory || !directoryOnly)) return true;
    [reached, next] = [next, reached];
  }
  return false;
}

export type ExclusionMatcher = {
  readonly patterns: readonly string[];
  readonly digest: Buffer;
  /** True when the path (a file or, with `isDirectory`, a directory) is excluded. */
  matches(path: string, isDirectory?: boolean): boolean;
};

export function createExclusionMatcher(
  patterns: readonly string[],
): ExclusionMatcher {
  const normalized = normalizeExclusionPatterns(patterns);
  const compiled = normalized.map(compile);
  const digest = exclusionPatternsDigest(normalized);
  return {
    patterns: normalized,
    digest,
    matches(path, isDirectory = false) {
      if (compiled.length === 0) return false;
      const segments = path.split("/");
      const last = segments.length - 1;
      return compiled.some((pattern) =>
        pattern.anchored
          ? matchesPathOrParent(pattern, segments, isDirectory)
          : segments.some(
              (segment, index) =>
                (index < last || isDirectory || !pattern.directoryOnly) &&
                segmentMatches(pattern.segments[0]!, segment),
            ),
      );
    },
  };
}
