/**
 * Canonical-host + stale-URL redirects for the storefront Worker.
 *
 * Two SEO defects this fixes, both evidenced in GSC (2026-10-28):
 *
 * 1. **Non-canonical hosts answered 200.** The zone serves `http://` (Cloudflare
 *    always-https is not enabled on the account) and `www.` serves the same
 *    content as the apex. GSC listed 12 `http://` URLs with impressions —
 *    duplicate-protocol indexing. The canonical host is the apex over https
 *    (every canonical tag and sitemap URL already says `https://shikkha24.com`),
 *    so anything else gets a 301 to the same path there.
 *
 * 2. **Old-ID article URLs 404.** The T-18 clean start renumbered article IDs,
 *    so `/admission/23/admission-policy-2027` (indexed) 404s while the article
 *    lives at `/admission/10/admission-policy-2027`. `src/pages/redirects.json.ts`
 *    ships a build-time slug → canonical-path manifest; on a 404 whose path is
 *    article-shaped, the Worker looks the slug up and 301s to the canonical
 *    path when it exists.
 *
 * Pure functions only — the Worker calls them, `verify-cloudflare.mjs` asserts
 * them, and neither side needs a runtime.
 */

/** The one host readers and crawlers should see. Canonical tags + sitemap agree. */
export const CANONICAL_HOST = 'shikkha24.com'

/**
 * True when the request's scheme+host is not the canonical one and must 301.
 * `workers.dev` previews are excluded — they already carry `X-Robots-Tag:
 * noindex`, and redirecting them would break the deploy's live probe.
 *
 * @param protocol - `https:` or `http:`, from `new URL(request.url).protocol`.
 * @param host - The request's `Host` header / URL host.
 */
export function needsCanonicalHost(protocol: string, host: string): boolean {
  if (host.endsWith('.workers.dev')) return false
  return protocol !== 'https:' || host !== CANONICAL_HOST
}

/**
 * The article-shaped path matcher: `/:category/:id/:slug` — three segments
 * where the middle is numeric. This is the S11 article URL shape; only those
 * can go stale via an ID renumber. Non-matching 404s are real 404s.
 *
 * @param pathname - The request path, no query string.
 */
function articlePartsFromStalePath(pathname: string): { id: string; slug: string } | null {
  const m = /^\/([^/]+)\/(\d+)\/([^/?#]+)\/?$/.exec(pathname)
  if (!m) return null
  // A malformed percent-sequence throws URIError; this runs in the Worker's
  // fetch handler where a throw becomes a Cloudflare 1101 error page instead
  // of a 404 (pentest 2026-10-29, L4). An undecodable slug cannot match the
  // manifest anyway — treat it as "no slug".
  try {
    return { id: m[2], slug: decodeURIComponent(m[3]) }
  } catch {
    return null
  }
}

export function articleSlugFromStalePath(pathname: string): string | null {
  return articlePartsFromStalePath(pathname)?.slug ?? null
}

/**
 * The redirect target for a stale article path, or `null`.
 *
 * @param pathname - The 404ing request path.
 * @param manifest - The parsed `redirects.json` (slug or `id:<n>` → canonical path).
 */
export function staleArticleRedirect(
  pathname: string,
  manifest: Record<string, string>,
): string | null {
  const parts = articlePartsFromStalePath(pathname)
  if (!parts) return null
  // A `__proto__`/`constructor` slug would read from Object.prototype instead
  // of the manifest's own keys. Own-property check keeps the manifest the only
  // source (pentest 2026-10-29, L4 hardening).
  const key = Object.hasOwn(manifest, parts.slug)
    ? parts.slug
    : Object.hasOwn(manifest, `id:${parts.id}`)
      ? `id:${parts.id}`
      : null
  if (!key) return null
  const target = manifest[key]
  // Never redirect to the path that is already being requested.
  if (!target || target === pathname.replace(/\/$/, '')) return null
  return target
}

/**
 * Legacy paths that answer from a small static map, with no manifest needed.
 *
 * ## What these are and why they 301 rather than 404
 *
 * GSC still lists the demo-era institution and study-abroad URLs
 * (`/institutions/demo-nsu`, `/study-abroad/demo-south-korea`, …) with
 * impressions. Production CMS data was purged long ago and is clean today
 * (verified 2026-12-12: 1 institution, 0 study-abroad guides), so each of those
 * URLs now returns 404 — but a 404 on an already-indexed URL is a signal the
 * crawler has to re-learn page by page, and any inbound link to it dies.
 *
 * A 301 to the section hub consolidates the old URL into a live, relevant page,
 * which is the whole point. A per-slug map was rejected: the demo seed names
 * thirteen+ destinations and grew over time, so a prefix rule cannot miss one.
 *
 * ## Why the demo articles are mapped to a category, not the article
 *
 * A demo article has no real equivalent — there is nothing to redirect *to* at
 * story level. Its category page is the nearest honest destination, and the
 * category segment of the old path is a real category slug (the seed used the
 * production taxonomy).
 *
 * Pure function; `verify-cloudflare.mjs` asserts it.
 *
 * @param pathname - The request path, no query string.
 * @returns The site-relative 301 target, or `null` when the path is not legacy.
 */
export function legacyPrefixRedirect(pathname: string): string | null {
  // Institution and study-abroad dirs: /<dir>/demo-<anything>
  const section = /^\/(institutions|study-abroad)\/demo-[^/?#]+\/?$/.exec(pathname)
  if (section) return `/${section[1]}`

  // Demo article under a real category: /<category>/<numeric id>/demo-<anything>
  const article = /^\/([^/]+)\/\d+\/demo-[^/?#]+\/?$/.exec(pathname)
  if (article) return `/category/${article[1]}`

  return null
}

/**
 * The 301 target for the legacy `/article/:slug` route, or `null`.
 *
 * `/article/<slug>` is the pre-S11 URL shape. The built static pages for it are
 * `200 OK` shells with a `<meta http-equiv="refresh">` — they work for a reader,
 * but a crawler sees a 200 duplicate with a canonical, not a redirect. A real
 * 301 is one hop cheaper and unambiguous, and the build already ships the
 * slug → canonical manifest the resolver needs (`redirects.json`).
 *
 * The static shells stay in the build as the fallback for the Apache rollback
 * path, where this Worker does not run.
 *
 * @param pathname - The request path, no query string.
 * @param manifest - The build-time slug → canonical-path map.
 */
export function legacyArticleRedirect(
  pathname: string,
  manifest: Record<string, string>,
): string | null {
  const match = /^\/article\/([^/?#]+)\/?$/.exec(pathname)
  if (!match) return null

  let slug: string
  try {
    slug = decodeURIComponent(match[1])
  } catch {
    return null
  }
  if (!Object.hasOwn(manifest, slug)) return null

  const target = manifest[slug]
  // Never redirect a path to itself; that would be a loop.
  if (!target || target === pathname.replace(/\/$/, '')) return null
  return target
}
