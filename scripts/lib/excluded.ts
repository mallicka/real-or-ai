/**
 * Sources we never use (IMAGE-SOURCING.md): recognisable / dated generators and
 * datasets with unclear consent or licensing.
 */
export const EXCLUDED_SOURCE_PATTERNS: readonly RegExp[] = [
  /thispersondoesnotexist/i,
  /craiyon/i,
  /ffhq/i,
  /generated[\s._-]*photos/i,
];

/** Returns the matching excluded term if any of the given fields hit, else null. */
export function excludedSourceMatch(fields: readonly (string | null | undefined)[]): string | null {
  for (const f of fields) {
    if (!f) continue;
    for (const re of EXCLUDED_SOURCE_PATTERNS) {
      const m = f.match(re);
      if (m) return m[0];
    }
  }
  return null;
}

export function entryExcludedMatch(e: {
  source: string;
  source_url?: string;
  generator_model?: string;
  author_url?: string;
}): string | null {
  return excludedSourceMatch([e.source, e.source_url, e.generator_model, e.author_url]);
}
