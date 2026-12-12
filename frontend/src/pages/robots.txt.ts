import type { APIRoute } from 'astro'

import { FALLBACK_SETTINGS, getSiteSettings } from '../lib/cms'

/**
 * robots.txt
 *
 * Points crawlers at the sitemaps. Deliberately permissive: a news site wants
 * to be indexed.
 *
 * ## Why `/search` is NOT disallowed here (changed 2026-12-12, T-101)
 *
 * It used to be. That was the wrong tool and it caused the exact outcome it was
 * meant to prevent: GSC reported `/search` as indexed. A URL blocked in
 * `robots.txt` can still be indexed from links, and — critically — Google cannot
 * fetch the page, so it never sees the `noindex` that would remove it. The
 * `noindex, follow` directive is now emitted by `search.astro` through `Layout`,
 * which only works if the page is crawlable. `/pagefind/` stays disallowed: those
 * are index shards, not pages, and nothing links to them.
 *
 * AI crawlers are allowed. `docs/seo-plan.md` covers the llms.txt side of AI
 * discoverability; blocking the crawlers while publishing an llms.txt would be
 * contradictory.
 */
export const GET: APIRoute = async () => {
  const site = (import.meta.env.PUBLIC_SITE_URL || 'https://shikkha24.com').replace(/\/$/, '')
  const settings = await getSiteSettings().catch(() => FALLBACK_SETTINGS)

  const body = `# ${settings.siteName} — robots.txt

User-agent: *
Allow: /
Disallow: /pagefind/

Sitemap: ${site}/sitemap.xml
Sitemap: ${site}/news-sitemap.xml
`

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
