import { toBnDigits } from './bangla-date'

/**
 * SEO primitives shared by every template.
 *
 * ## Why this is a module and not one-off strings
 *
 * The audit (T-101, 2026-12-12) found the same three defects repeated across
 * templates: an `<h1>`-only robots policy (no `max-image-preview:large`), meta
 * descriptions that were either 5 or 221 characters, and Bengali titles with no
 * year intent. Fixing those in fourteen files separately is how they drift back
 * apart, so the rules live here and the templates call them.
 *
 * Everything here is pure and build-time only — no browser API, no CMS call —
 * so it is safe in `getStaticPaths` and in `astro build` alike.
 */

/**
 * What indexable pages must advertise.
 *
 * `max-image-preview:large` is the Discover requirement (a page without it is
 * limited to a thumbnail-sized preview). `max-snippet:-1` / `max-video-preview:-1`
 * remove Google's truncation caps; they are the documented "show all of it"
 * values and cost nothing.
 */
export const ROBOTS_INDEXABLE =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'

/**
 * What non-indexable pages (search, utility, private) must advertise.
 *
 * `follow` is explicit rather than implied: `/search` is excluded from the index
 * but its category links are still worth crawling, and stating it keeps the
 * intent obvious to the next reader of the HTML.
 */
export const ROBOTS_NOINDEX = 'noindex, follow'

/** A description shorter than this reads as a stub in a SERP snippet. */
export const MIN_DESCRIPTION = 70

/**
 * Longest description worth emitting. Google truncates around 155–160
 * characters on mobile; longer text is wasted bytes and hides the useful part.
 */
export const MAX_DESCRIPTION = 158

/**
 * Bengali digit year for build-time intent keywords (`২০২৬`, `২০২৭`).
 *
 * Deliberately derived from the build clock rather than hard-coded: a title that
 * says ২০২৬ in a ২০২৭ build is worse than one with no year at all.
 *
 * @param year Gregorian year; defaults to the current one.
 */
export function yearBn(year: number = new Date().getFullYear()): string {
  return toBnDigits(year)
}

/** Strip tags/entities that must never reach a meta description. */
function plainText(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Clamp a description to SERP length without cutting a Bengali word in half.
 *
 * @param value Raw text (may contain HTML from a rich-text field).
 * @param max Maximum characters, defaults to {@link MAX_DESCRIPTION}.
 */
export function clampDescription(value: string, max: number = MAX_DESCRIPTION): string {
  const text = plainText(value)
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const lastSpace = cut.lastIndexOf(' ')
  // A very long unbroken token (a URL, a hashtag) has no space to cut on; the
  // hard cut is then the only option and is still better than an over-long tag.
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

/**
 * Compose a usable description from a preferred source and a template fallback.
 *
 * The preferred value wins only when it is substantial (≥ {@link MIN_DESCRIPTION});
 * otherwise the fallback fills the gap and the two are joined. This is what stops
 * a one-word CMS excerpt from shipping as the page's entire description.
 *
 * @param preferred Excerpt / CMS description, may be short or empty.
 * @param fallback Template sentence that always reads as a complete summary.
 */
export function composeDescription(
  preferred: string | null | undefined,
  fallback: string,
): string {
  const primary = preferred ? plainText(preferred) : ''
  if (primary.length >= MIN_DESCRIPTION) return clampDescription(primary)

  const tail = plainText(fallback)
  if (!primary) return clampDescription(tail)
  return clampDescription(`${primary} ${tail}`)
}

/**
 * Absolute URL for a site-relative path.
 *
 * Uses `URL` rather than string concatenation because `Astro.site.href` ends in a
 * slash — `${site}/search` produced `https://shikkha24.com//search`, which is the
 * exact bug this helper replaced (a different URL to a crawler).
 *
 * @param path Site-relative path beginning with `/`.
 * @param site The build's site URL (`Astro.site` or `Astro.url`).
 */
export function absoluteUrl(path: string, site: URL | string): string {
  return new URL(path, site).href
}
