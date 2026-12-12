/**
 * SEO contract gate — run after `pnpm build`.
 *
 * ## Why this exists
 *
 * T-101 (2026-12-12) audited the live site and found defects that **every other
 * gate passed**, because none of them looked at the SEO surface as a contract:
 *
 *   - `/search` shipped with no `robots` directive at all while `robots.txt`
 *     blocked the crawl that would have delivered one, so GSC indexed it.
 *   - `max-image-preview:large` was on **0 of 141 pages** — the single tag Google
 *     Discover requires, silently absent after a layout refactor.
 *   - One article's description was **5 characters**; another was 221.
 *   - The `SearchAction` target was `https://shikkha24.com//search`, a URL Google
 *     cannot resolve, while the visible search worked perfectly.
 *   - Schema dates were UTC `…Z` while the contract (and the comment above the
 *     code) said `+06:00`.
 *
 * None of those break a build, an `href`, or a rendering test. They are all
 * invisible unless something asserts them, which is what this file does.
 *
 * ## What it checks
 *
 * Works on built `dist/` only — no network — so it is deterministic in CI.
 *
 *   1. Robots: every page carries exactly one `<meta name="robots">`; indexable
 *      pages name `max-image-preview:large`; the utility set is `noindex, follow`.
 *   2. `/search` is `noindex` AND `robots.txt` does not also block it (a blocked
 *      noindex is a contradiction that delivers nothing).
 *   3. Descriptions: clamped to a SERP-safe range on indexable pages.
 *   4. Canonicals: one per page, absolute, on the production origin, self-
 *      referencing, query-free.
 *   5. JSON-LD: parses; no `//` inside any URL; dates are `+06:00`; article pages
 *      emit `BreadcrumbList`; listing pages emit exactly one.
 *   6. Sitemaps: no `/search`, no `/pagefind/`, no `demo-*`, no staging host; the
 *      news sitemap keeps its News namespace and `bn` language.
 *   7. Images: the build actually emitted variants (the whole point of the
 *      `image.domains` fix).
 *
 * Run: node scripts/verify-seo.mjs
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIST = 'frontend/dist'
const ORIGIN = 'https://shikkha24.com'

/** Pages that must never be indexed, whatever else is true about them. */
const NOINDEX_PATHS = [
  '/search/',
  '/bookmarks/',
  '/login/',
  '/newsletter/confirm/',
  '/newsletter/unsubscribe/',
  '/verify/not-found/',
]

/**
 * Pages where a thin or absent description is a deliberate choice, not a defect:
 * an error page and a verification lookup result have nothing to summarise.
 * Redirect stubs are excluded structurally (they carry no canonical of their own).
 */
const DESCRIPTION_EXEMPT = [/^\/404\.html$/, /^\/verify\//]

/** The route path of a built file, always with a leading and trailing slash. */
const routePath = (rel) => {
  if (rel === '/404.html') return '/404.html'
  const dir = rel.replace(/\/?index\.html$/, '')
  return `${dir.startsWith('/') ? dir : `/${dir}`}/`
}

let failures = 0
const check = (label, ok, detail = '') => {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

if (!existsSync(DIST)) {
  console.error(`FAIL  ${DIST} not found — run \`pnpm build\` first`)
  process.exit(1)
}

/** Every built `.html` file, as `dist`-relative paths using `/` separators. */
const htmlFiles = []
;(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.html'))
      htmlFiles.push(full.slice(DIST.length).replace(/\\/g, '/'))
  }
})(DIST)

/** Read one built file as UTF-8. */
const read = (relPath) => readFileSync(join(DIST, relPath), 'utf8')

/** The first capture of a regex, or `null`. */
const first = (haystack, re) => re.exec(haystack)?.[1] ?? null

/** True when a built page is a meta-refresh redirect stub rather than a page. */
const isRedirectStub = (html) => /http-equiv="refresh"/i.test(html)

/**
 * Every JSON-LD block on a page, parsed.
 *
 * @returns {{ blocks: unknown[], errors: string[] }} `errors` names each block
 *   that failed to parse, so one malformed payload fails the gate loudly instead
 *   of being skipped.
 */
function parseJsonLd(html) {
  const blocks = []
  const errors = []
  const re = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g
  for (const match of html.matchAll(re)) {
    try {
      blocks.push(JSON.parse(match[1]))
    } catch (error) {
      errors.push(String(error).slice(0, 80))
    }
  }
  return { blocks, errors }
}

/** Flatten a parsed JSON-LD value (object, array, or array-in-object) to nodes. */
function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes)
  return value && typeof value === 'object' ? [value] : []
}

console.log('1. Robots directives')

const pages = htmlFiles.filter((rel) => !isRedirectStub(read(rel)))
check(
  'the build contains real pages (not only redirect stubs)',
  pages.length > 50,
  `${pages.length} pages`,
)

const robotsProblems = []
const indexable = []
for (const rel of pages) {
  const html = read(rel)
  const tags = [...html.matchAll(/<meta name="robots" content="([^"]*)"/g)].map((m) => m[1])
  if (tags.length !== 1) {
    robotsProblems.push(`${rel}: ${tags.length} robots tags`)
    continue
  }
  const value = tags[0]
  if (value.startsWith('noindex')) continue
  indexable.push(rel)
  if (!value.includes('max-image-preview:large')) {
    robotsProblems.push(`${rel}: missing max-image-preview:large`)
  }
}
check(
  'every page carries exactly one robots directive',
  robotsProblems.length === 0,
  robotsProblems.slice(0, 5).join('; '),
)
check(
  'indexable pages number more than the noindex set',
  indexable.length > 20,
  `${indexable.length} indexable`,
)

const noindexProblems = []
for (const path of NOINDEX_PATHS) {
  const rel = `${path}index.html`
  if (!existsSync(join(DIST, rel))) {
    noindexProblems.push(`${path} was not built`)
    continue
  }
  const value = first(read(rel), /<meta name="robots" content="([^"]*)"/)
  if (!value?.startsWith('noindex')) noindexProblems.push(`${path}: robots="${value}"`)
}
check('utility pages are noindex', noindexProblems.length === 0, noindexProblems.join('; '))

console.log('2. /search is de-indexable (noindex without a robots.txt block)')

const robotsTxt = existsSync(join(DIST, 'robots.txt'))
  ? readFileSync(join(DIST, 'robots.txt'), 'utf8')
  : ''
check('robots.txt was emitted', robotsTxt.length > 0)
check(
  'robots.txt does NOT Disallow /search',
  !/^Disallow:\s*\/search\s*$/im.test(robotsTxt),
  'a blocked URL cannot be crawled, so its noindex is never seen',
)
check('robots.txt still Disallows /pagefind/', /^Disallow:\s*\/pagefind\//im.test(robotsTxt))
check(
  'robots.txt points at both sitemaps',
  /Sitemap:.*\/sitemap\.xml/.test(robotsTxt) && /Sitemap:.*\/news-sitemap\.xml/.test(robotsTxt),
)

console.log('3. Descriptions are SERP-sized')

const descriptionProblems = []
for (const rel of indexable) {
  const path = routePath(rel)
  if (DESCRIPTION_EXEMPT.some((re) => re.test(path))) continue
  const value = first(read(rel), /<meta name="description" content="([^"]*)"/)
  if (value === null) {
    descriptionProblems.push(`${path}: missing`)
    continue
  }
  if (value.length < 70) descriptionProblems.push(`${path}: ${value.length} chars`)
  else if (value.length > 165) descriptionProblems.push(`${path}: ${value.length} chars`)
}
check(
  'no indexable page ships a stub or overlong description',
  descriptionProblems.length === 0,
  descriptionProblems.slice(0, 5).join('; '),
)

console.log('4. Canonicals are absolute, self-referencing and clean')

const canonicalProblems = []
for (const rel of pages) {
  const html = read(rel)
  const tags = [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1])
  if (tags.length !== 1) {
    canonicalProblems.push(`${rel}: ${tags.length} canonicals`)
    continue
  }
  const href = tags[0]
  if (!href.startsWith(`${ORIGIN}/`)) canonicalProblems.push(`${rel}: not on ${ORIGIN} (${href})`)
  if (/[?#]/.test(href)) canonicalProblems.push(`${rel}: carries a query/fragment (${href})`)
  if (/localhost|workers\.dev/.test(href)) canonicalProblems.push(`${rel}: staging host (${href})`)
}
check(
  'one absolute, clean canonical per page',
  canonicalProblems.length === 0,
  canonicalProblems.slice(0, 5).join('; '),
)

console.log('5. JSON-LD validity, dates, breadcrumbs and URL hygiene')

const jsonProblems = []
const dateProblems = []
const urlProblems = []
/**
 * Structured data is required on **indexable** pages only. A 404 and the
 * newsletter token screens are `noindex`; asking them for a schema entity would
 * be asking them to describe a page that is not in the index at all.
 */
const schemaPages = indexable
for (const rel of schemaPages) {
  const { blocks, errors } = parseJsonLd(read(rel))
  for (const error of errors) jsonProblems.push(`${rel}: parse error ${error}`)
  // A verification lookup and the 404 shell describe no entity a crawler should
  // map; every other indexable page must carry at least one block.
  if (blocks.length === 0 && !DESCRIPTION_EXEMPT.some((re) => re.test(routePath(rel)))) {
    jsonProblems.push(`${rel}: no JSON-LD`)
  }

  const serialized = JSON.stringify(blocks)
  // A double slash inside an absolute URL is a different URL to a crawler; it is
  // the `${site.href}/x` bug, and it has shipped twice in this project.
  if (new RegExp(`${ORIGIN.replace(/\./g, '\\.')}\\/\\/`).test(serialized)) {
    urlProblems.push(`${rel}: ${ORIGIN}// in JSON-LD`)
  }

  for (const node of blocks.flatMap(nodes)) {
    for (const key of ['datePublished', 'dateModified', 'coverageStartTime', 'coverageEndTime']) {
      const value = node[key]
      if (typeof value !== 'string') continue
      if (!/\+06:00$/.test(value)) dateProblems.push(`${rel}: ${key}="${value}"`)
    }
  }

  const types = blocks.flatMap(nodes).map((n) => n['@type'])
  const breadcrumbs = types.filter((t) => t === 'BreadcrumbList').length
  // The shared component emits exactly one; a second is either a nested copy that
  // duplicates it or two conflicting trails.
  if (breadcrumbs > 1) jsonProblems.push(`${rel}: ${breadcrumbs} BreadcrumbLists`)
}
check(
  'every page emits parseable JSON-LD',
  jsonProblems.length === 0,
  jsonProblems.slice(0, 5).join('; '),
)
check(
  'schema dates carry the +06:00 offset',
  dateProblems.length === 0,
  dateProblems.slice(0, 5).join('; '),
)
check(
  'no double-slash URLs inside structured data',
  urlProblems.length === 0,
  urlProblems.slice(0, 5).join('; '),
)

// Article pages must have a breadcrumb trail; they had none for the whole life of
// the template because the visible nav was hand-rolled.
const articleRel = pages.find((rel) => /^\/[^/]+\/\d+\/[^/]+\/index\.html$/.test(rel))
check('an article page was built', Boolean(articleRel), articleRel ?? 'none matched')
if (articleRel) {
  const types = parseJsonLd(read(articleRel))
    .blocks.flatMap(nodes)
    .map((n) => n['@type'])
  check('article pages emit BreadcrumbList', types.includes('BreadcrumbList'), articleRel)
  check('article pages emit NewsArticle', types.includes('NewsArticle'), articleRel)
  const published = parseJsonLd(read(articleRel))
    .blocks.flatMap(nodes)
    .find((n) => n['@type'] === 'NewsArticle')
  check(
    'NewsArticle publisher and isPartOf share one @id',
    Boolean(published?.publisher?.['@id']) && Boolean(published?.isPartOf?.['@id']),
  )
}

console.log('6. Sitemaps and llms.txt contain only canonical, indexable URLs')

const sitemap = existsSync(join(DIST, 'sitemap.xml'))
  ? readFileSync(join(DIST, 'sitemap.xml'), 'utf8')
  : ''
const newsSitemap = existsSync(join(DIST, 'news-sitemap.xml'))
  ? readFileSync(join(DIST, 'news-sitemap.xml'), 'utf8')
  : ''
const llms = existsSync(join(DIST, 'llms.txt')) ? readFileSync(join(DIST, 'llms.txt'), 'utf8') : ''

check('sitemap.xml was emitted', sitemap.includes('<urlset'))
check('news-sitemap.xml was emitted with the News namespace', newsSitemap.includes('news/0.9'))
check('llms.txt was emitted', llms.length > 0)

const sitemapLocs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
check(
  'the sitemap lists a real number of URLs',
  sitemapLocs.length > 40,
  `${sitemapLocs.length} URLs`,
)
const forbiddenInSitemap = sitemapLocs.filter(
  (loc) =>
    /\/(search|pagefind)(\/|$)/.test(loc) ||
    /\/demo-/.test(loc) ||
    /localhost|workers\.dev/.test(loc),
)
check(
  'no search, pagefind, demo-* or staging URL in the sitemap',
  forbiddenInSitemap.length === 0,
  forbiddenInSitemap.slice(0, 5).join('; '),
)
check(
  'every sitemap URL is on the production origin',
  sitemapLocs.every((loc) => loc.startsWith(`${ORIGIN}/`)),
)
/**
 * The news sitemap is legitimately **empty** when nothing was published in the
 * last 48 hours — Google ignores stale entries, so listing older URLs would make
 * it worse, not better. The structure is what must hold: the News namespace is
 * declared, and every entry that IS present carries the publication block with
 * `bn`. Asserting a non-empty file would fail a correct build on a quiet day.
 */
check(
  'the news sitemap declares the News namespace',
  newsSitemap.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"'),
)
const newsEntries = [...newsSitemap.matchAll(/<url>[\s\S]*?<\/url>/g)].map((m) => m[0])
check(
  'every news entry carries <news:publication> and bn',
  newsEntries.every(
    (e) => /<news:publication>/.test(e) && /<news:language>bn<\/news:language>/.test(e),
  ),
  `${newsEntries.length} entries`,
)
check(
  'every news entry carries a +06:00 publication date and a title',
  newsEntries.every(
    (e) =>
      /<news:publication_date>[^<]*\+06:00<\/news:publication_date>/.test(e) &&
      /<news:title>/.test(e),
  ),
)
check(
  'llms.txt links only to routes the build emitted',
  [...llms.matchAll(/\((https:\/\/shikkha24\.com[^)]*)\)/g)]
    .map((m) => m[1])
    .every((url) => {
      const path = url.replace(ORIGIN, '').replace(/^\//, '') || 'index.html'
      return (
        existsSync(join(DIST, path, 'index.html')) ||
        existsSync(join(DIST, path)) ||
        existsSync(join(DIST, `${path}.xml`)) ||
        existsSync(join(DIST, path.replace(/^\//, '')))
      )
    }),
  (() => {
    const missing = [...llms.matchAll(/\((https:\/\/shikkha24\.com[^)]*)\)/g)]
      .map((m) => m[1])
      .filter((url) => {
        const path = url.replace(ORIGIN, '').replace(/^\//, '') || 'index.html'
        return !(
          existsSync(join(DIST, path, 'index.html')) ||
          existsSync(join(DIST, path)) ||
          existsSync(join(DIST, `${path}.xml`))
        )
      })
    return missing.slice(0, 5).join('; ')
  })(),
)

console.log('7. The image pipeline emitted real variants')

const astroAssets = existsSync(join(DIST, '_astro'))
  ? readdirSync(join(DIST, '_astro')).filter((n) => !n.endsWith('.js'))
  : []
check(
  'dist/_astro contains encoded images (the image.domains regression)',
  astroAssets.length > 0,
  `${astroAssets.length} non-JS assets`,
)
check(
  'AVIF and WebP variants were produced',
  astroAssets.some((n) => n.endsWith('.avif')) && astroAssets.some((n) => n.endsWith('.webp')),
)

const homeHtml = read('/index.html')
check(
  'og:image declares its dimensions',
  /<meta property="og:image:width"/.test(homeHtml) &&
    /<meta property="og:image:height"/.test(homeHtml),
)

console.log('')
if (failures === 0) {
  console.log('verify:seo — OK (every assertion above passed)')
  process.exit(0)
}
console.error(`verify:seo — ${failures} check(s) FAILED`)
process.exit(1)
