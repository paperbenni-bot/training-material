// Vite plugin entry: wires the transform into VitePress, plus the
// build step that copies referenced absolute assets into dist.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'
import { scanSite, parseFrontmatter, parseYamlTolerant, colourTagHex, onlyTopics } from '../../gtn-scan.ts'
import { dedupeFrontmatter } from './liquid.ts'
import { expandLiquid } from './expand.ts'
import { fenceMask, KNOWN_TAGS } from './sanitize.ts'

// Page-level components injected by the transform() injection block
// below (feedback/search/privacy pages): register them so
// escapeUnknownTags leaves their tags intact during expansion.
for (const t of ['feedbackembed', 'searchlauncher', 'dataprivacyprefs', 'themeprefs']) KNOWN_TAGS.add(t)
import type { Ctx } from './types.ts'

/** Jekyll `page.dir`: directory portion of page.url (trailing slash).
 *  Content links like `{{ site.baseurl }}{{ page.dir }}workflows/x.ga`
 *  resolved to `/training-materialworkflows/x.ga` while fm.dir was unset. */
function setPageDir(fm: Record<string, any>): void {
  if (fm.dir === undefined && typeof fm.url === 'string' && fm.url.includes('/')) {
    fm.dir = fm.url.slice(0, fm.url.lastIndexOf('/') + 1)
  }
}

/** The gtn_stats snippet's site.* collections/filters are not modelled
 *  by expandLiquid (renders all-zero tiles, both compact/full branches).
 *  On markdown pages replace the snippet tag with the real component. */
function replaceGtnStatsSnippet(text: string): string {
  return text.replace(/\{%\s*snippet\s+faqs\/gtn\/gtn_stats\.md\b[^%]*?%\}/g, (m) =>
    /compact\s*=\s*(?:"true"|'true'|true\b)/.test(m)
      ? '<StatsDashboard compact />'
      : '<StatsDashboard />',
  )
}

/** Deck/plain variant of the stats replacement: a Vue component cannot
 *  render inside static remark decks, so emit the scan totals as text. */
function replaceGtnStatsSnippetPlain(
  text: string,
  data: ReturnType<typeof scanSite>,
): string {
  const t = (data as any).totals || {}
  return text.replace(
    /\{%\s*snippet\s+faqs\/gtn\/gtn_stats\.md\b[^%]*?%\}/g,
    `**Galaxy Training Network in numbers:** ${t.tutorials ?? ''} tutorials · ${t.topics ?? ''} topics · ${t.contributors ?? ''} contributors`,
  )
}

/** Assemble a `layout: faq-page` body, mirroring _layouts/faq-page.html:
 *  authored index files are frontmatter-only stubs; the layout lists
 *  every `layout: faq` snippet under snippets_dir (default: the page's
 *  own directory), grouped by `area`, each rendered as a tip box,
 *  plus (for tutorial pages) the two general Galaxy FAQs, an optional
 *  cited bibliography, and the support buttons. */
function buildFaqPageBody(
  root: string,
  fm: Record<string, any>,
  relSlash: string,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;')
  const snippetsDir = fm.snippets_dir
    ? String(fm.snippets_dir).replace(/^\//, '').replace(/\/$/, '')
    : path.posix.dirname(relSlash)
  const files: string[] = []
  const walk = (dirRel: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(path.join(root, dirRel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = `${dirRel}/${e.name}`
      if (e.isDirectory()) walk(r)
      else if (e.isFile() && e.name.endsWith('.md') && e.name !== 'index.md') files.push(r)
    }
  }
  walk(snippetsDir)
  type FaqItem = { path: string; title: string; description?: string; area?: string; url: string }
  const faqs: FaqItem[] = []
  for (const rel of files) {
    try {
      const { fm: f } = parseFrontmatter(
        dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')),
      )
      if (String(f.layout || '') !== 'faq') continue
      faqs.push({
        path: rel,
        title: String(f.title || path.basename(rel, '.md')),
        description: f.description ? String(f.description) : undefined,
        area: f.area ? String(f.area) : undefined,
        url: '/' + rel.replace(/\.md$/, '.html'),
      })
    } catch {}
  }
  let sorted: FaqItem[]
  if (Array.isArray(fm.area_order) && fm.area_order.length) {
    sorted = fm.area_order.flatMap((a: any) => faqs.filter((q) => q.area === String(a)))
  } else {
    sorted = [...faqs]
      .sort((x, y) => x.title.localeCompare(y.title))
      .sort((x, y) => {
        if (x.area === y.area) return 0
        if (!x.area) return -1
        if (!y.area) return 1
        return String(x.area).localeCompare(String(y.area))
      })
  }
  const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s)
  const parts: string[] = []
  let started = false
  let prevArea: string | undefined
  for (const q of sorted) {
    if (!started || q.area !== prevArea) {
      if (!q.area) {
        parts.push('<h3 id="tutorial-faqs"><a href="#tutorial-faqs">Tutorial Questions</a></h3>\n<hr>')
      } else {
        parts.push(`<h3 id="${esc(q.area)}"><a href="#${esc(q.area)}">${esc(cap(q.area))}</a></h3>\n<hr>`)
      }
      prevArea = q.area
      started = true
    }
    parts.push(
      `<h4 class="faq-area"> ${esc(q.title)} <a href="/training-material${q.url}" aria-label="Open FAQ: ${escAttr(q.title)}"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>`,
    )
    if (q.description) parts.push(q.description)
    parts.push(`{% snippet ${q.path} box_type="tip" %}`)
  }
  if (relSlash.includes('/tutorials/')) {
    parts.push(
      '<h3 id="general-faqs"><a href="#general-faqs">General Questions</a></h3>\n<hr>',
      '<h4 class="faq-area"> Can\'t find one of the tools for this tutorial? <a href="/training-material/faqs/galaxy/tools_missing.html" aria-label="Open FAQ: Can\'t find one of the tools for this tutorial?"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>',
      '{% snippet faqs/galaxy/tools_missing.md %}',
      '<h4 class="faq-area"> Running into an error? <a href="/training-material/faqs/galaxy/analysis_troubleshooting.html" aria-label="Open FAQ: Running into an error?"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>',
      '{% snippet faqs/galaxy/analysis_troubleshooting.md %}',
    )
  }
  if (fm.cited) {
    parts.push('<h2 id="bibliography">References</h2>\n\n{% bibliography --cited %}')
  }
  // NOTE: no <br>/<hr> raw HTML here — inside a markdown paragraph that
  // nesting is invalid (<hr> closes the <p>), the browser re-parents it
  // pre-hydration, and Vue drops the mismatched paragraph (buttons lost).
  parts.push(
    '---\n\n<h5>Still have questions?</h5>\n\n' +
      '<a class="gtn-btn" href="https://gitter.im/Galaxy-Training-Network/Lobby" target="_blank" rel="noopener">Gitter Chat Support</a> ' +
      '<a class="gtn-btn gtn-btn-alt" href="https://help.galaxyproject.org" target="_blank" rel="noopener">Galaxy Help Forum</a>',
  )
  return parts.join('\n\n') + '\n'
}

const DECK_DEST_RE = /\/slides(_[A-Z]+)*\.html(?:[?#].*)?$/
const ASSET_DEST_RE = /\.(ga|json|zip|gz|bib|tsv|csv|pdf|ipynb|Rmd)(?:[?#].*)?$/i

/** Post-expand link repair for markdown pages (fence-aware):
 *  1. `]( /training-material/... )` dests (space after paren) and
 *     reference-link definitions escaped expandLiquid's base-strip, so
 *     VitePress doubled the base — strip it here (VP re-adds it for
 *     page links; deck/asset reference usages become anchors).
 *  2. Markdown links to slides decks (static files, not VP pages) and
 *     to non-page assets (.ga etc., which VP rewrites to `.ga.html`)
 *     become raw HTML anchors VitePress leaves alone; deck anchors
 *     also get target="_blank" so the SPA router does not intercept
 *     the click and 404 on the non-page route.
 *  3. Raw-HTML href/src="/..." lost the /training-material base in
 *     expandLiquid's strip (VP only re-bases markdown links, not raw
 *     HTML) — restore it; deck anchors get target="_blank". */
function fixProseLinks(text: string, pageDir = '', absRefs?: Set<string>): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  // Reference-link definitions (`[ref]: /dest`): expandLiquid's strip
  // misses them, so VitePress doubles the base; deck/asset defs also
  // need their full-reference usages `[text][ref]` rewritten below.
  const refDefs = new Map<string, string>()
  lines.forEach((line, idx) => {
    if (mask.has(idx)) return
    const m = line.match(/^\s{0,3}\[([^\]]+)\]:\s*(\/\S+)/)
    if (m) refDefs.set(m[1].trim().toLowerCase(), m[2])
  })
  const refAnchor = (ref: string): string | null => {
    const dest = refDefs.get(ref.trim().toLowerCase())
    if (!dest) return null
    const pathPart = dest.split(/[?#]/)[0]
    const isDeck = DECK_DEST_RE.test(pathPart)
    if (!isDeck && !ASSET_DEST_RE.test(pathPart)) return null
    const href = dest.startsWith('/training-material/') ? dest : '/training-material' + dest
    return isDeck ? `${href}" target="_blank` : href
  }
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      let l = line.replace(/(\]\(\s*)\/training-material\//g, '$1/')
      // Deck slide anchors: authored slides.html#1 must stay #1 for
      // remark's gotoSlide (heading-slug remapping rewrites digit
      // fragments to #_1, which remark would land on slide 0).
      l = l.replace(/(slides(?:_[A-Z]+)*\.html)#_(\d+)/g, '$1#$2')
      l = l.replace(/^(\s{0,3}\[[^\]]+\]:\s*)\/training-material\//, '$1/')
      l = l.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (m, linkText, ref) => {
        const anchored = refAnchor(ref)
        return anchored ? `<a href="${anchored}">${linkText}</a>` : m
      })
      l = l.replace(
        /(?<!!)\[([^\]]+)\]\(\s*(\/[^\s)]*?)\s*((?:"[^"]*"|'[^']*')?)\s*\)/g,
        (m, linkText, dest, titleRaw) => {
          const pathPart = dest.split(/[?#]/)[0]
          const isDeck = DECK_DEST_RE.test(pathPart)
          const isAsset = ASSET_DEST_RE.test(pathPart)
          if (!isDeck && !isAsset) return m
          const href = dest.startsWith('/training-material/')
            ? dest
            : '/training-material' + dest
          const title = titleRaw
            ? ` title="${String(titleRaw).replace(/^["']|["']$/g, '').replace(/"/g, '&quot;')}"`
            : ''
          return `<a href="${href}"${title}${isDeck ? ' target="_blank"' : ''}>${linkText}</a>`
        },
      )
      // Relative asset dests (./workflows/x.ga, homework/y.ipynb):
      // VitePress would rewrite them to .html; resolve to absolute
      // /training-material/ URLs as download anchors instead.
      l = l.replace(
        /(?<!!)\[([^\]]+)\]\(\s*((?:\.\.\/|\.\/)?(?:[\w.-]+\/)*[\w.-]+\.(?:ga|ipynb|Rmd|bib|json|tsv|csv|pdf|zip|gz))([?#][^)\s]*)?\s*((?:"[^"]*"|'[^']*')?)\s*\)/g,
        (m, label, dest, suffix, titleRaw) => {
          const joined = path.posix.normalize(path.posix.join(pageDir || '.', dest))
          if (joined.startsWith('../') || joined === '..') return m
          absRefs?.add(joined)
          const title = titleRaw
            ? ` title="${String(titleRaw).replace(/^["']|["']$/g, '').replace(/"/g, '&quot;')}"`
            : ''
          return `<a href="/training-material/${joined}${suffix || ''}"${title} download>${label}</a>`
        },
      )
      l = l.replace(/(\b(?:href|src)=")\/(?!\/|training-material\/)/g, '$1/training-material/')
      l = l.replace(/<a\b([^>]*?)>/gi, (m, attrs: string) => {
        const hrefM = attrs.match(/\bhref\s*=\s*"([^"]*)"|\bhref\s*=\s*'([^']*)'/i)
        const href = hrefM ? hrefM[1] ?? hrefM[2] ?? '' : ''
        if (!/\/slides(_[A-Z]+)*\.html(?:[?#]|$)/.test(href)) return m
        if (/\btarget\s*=/i.test(attrs)) return m
        return `<a${attrs} target="_blank">`
      })
      return l
    })
    .join('\n')
}

const IMAGE_DEST_RE = /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp)(?:[?#].*)?$/i

/** Sparse-checkout tolerance: markdown image/asset destinations whose
 *  target file is absent from this tree (excluded topic in a sparse
 *  checkout) would fail Vite's import resolution and kill the build.
 *  Rewrite those to raw HTML with absolute /training-material/ URLs
 *  (broken-image degradation in sparse, correct in full builds where
 *  the copy plugin emits the asset). Existing files are untouched so
 *  Vite keeps bundling/hashing them. Fence-aware like fixProseLinks. */
function fixMissingAssets(text: string, fileDir: string, root: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line.replace(
        /(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
        (m, bang, label, dest) => {
          if (/^(https?:)?\/\//.test(dest) || dest.startsWith('data:') || dest.startsWith('#')) return m
          const clean = dest.split(/[?#]/)[0]
          if (!IMAGE_DEST_RE.test(clean) && !ASSET_DEST_RE.test(clean)) return m
          let rootRel: string
          if (clean.startsWith('/training-material/')) rootRel = clean.slice('/training-material/'.length)
          else if (clean.startsWith('/')) rootRel = clean.slice(1)
          else
            rootRel = path
              .relative(root, path.resolve(fileDir, clean))
              .split(path.sep)
              .join('/')
          if (rootRel.startsWith('../') || rootRel === '..') return m
          if (fs.existsSync(path.join(root, rootRel))) return m
          const abs = '/training-material/' + rootRel
          return bang
            ? `<img src="${escAttr(abs)}" alt="${escAttr(label)}">`
            : `<a href="${escAttr(abs)}">${label}</a>`
        },
      )
    })
    .join('\n')
}

/** Deck bodies are rendered by remark on a standalone page (no
 *  VitePress base rewriting): root-relative links/images must carry
 *  the /training-material base explicitly. */
function prefixDeckBaseLinks(text: string): string {
  return text
    .replace(/(\]\()(\/(?!\/|training-material\/))/g, '$1/training-material/')
    .replace(/(\bhref=")(\/(?!\/|training-material\/))/g, '$1/training-material/')
    .replace(/(\bsrc=")(\/(?!\/|training-material\/))/g, '$1/training-material/')
}

/* =====================================================================
 * Generated API / feeds / by-tool / shortlink / social / search files
 * (mirrors _plugins/api.rb, _plugins/feeds.rb, _plugins/gtn/hooks.rb,
 * _plugins/gtn/shortlinks.rb, _plugins/social.rb, bin/lunr-index.js).
 * Everything in this section is pure filesystem -> Map<path, content>
 * so the same builders serve the production bundle (generateBundle in
 * the copy plugin) and the dev server middleware. Authored sources
 * are only read, never written.
 * ===================================================================== */
const GTN_SITE = 'https://training.galaxyproject.org/training-material'
const GTN_BASE = '/training-material'

/** Inline Galaxy-proxy detection + TRS launch wiring for generated
 *  workflow pages. Old Jekyll relied on the Galaxy parent window (same
 *  origin via the /training-material/ proxy) adding the
 *  `galaxy-proxy-active` body class and click handlers itself (the
 *  GTN webhook script accesses the iframe's contentDocument directly;
 *  see _plugins/gtn/shortlinks.rb-era tutorial-mode docs and
 *  faqs/galaxy/tutorial_mode.md). There is no such detection in
 *  assets/js/theme.js (only theme handling); this mirrors the parent
 *  webhook's effects inside the page: unhide .show-when-* elements via
 *  the body class, hide .hide-when-* ones, and wire [data-workflow]
 *  clicks to the same-origin Galaxy router when reachable, else a
 *  postMessage to the parent, else the my.galaxy.training TRS import
 *  URL already used by the workflow dropdown. Proxy signals, in order:
 *  explicit simulation params (?galaxy-proxy / ?galaxy-proxy-active),
 *  the Galaxy webhook's ?utm_medium=proxy marker, a same-origin framed
 *  parent that looks like Galaxy (#gtn-embed / window.Galaxy), a Galaxy
 *  referrer while framed, or being framed under /training-material/ on
 *  a non-GTN, non-local host (the Galaxy proxy serving path). */
const PROXY_SCRIPT = `<script>(function(){try{
var qs=new URLSearchParams(location.search);
var framed=false;try{framed=window.self!==window.top}catch(e){framed=true}
var parentGalaxy=false;
try{if(window.parent&&window.parent!==window){var pd=window.parent.document;parentGalaxy=!!window.parent.Galaxy||!!(pd&&pd.querySelector&&pd.querySelector('#gtn-embed,#gtn-screen'))}}catch(e){}
var refHost='';try{refHost=document.referrer?new URL(document.referrer).hostname:''}catch(e){}
var proxyHost=location.hostname!=='training.galaxyproject.org'&&location.hostname!=='localhost'&&location.hostname!=='127.0.0.1'&&/\\/training-material\\//.test(location.pathname);
var isProxy=qs.has('galaxy-proxy')||qs.has('galaxy-proxy-active')||qs.get('utm_medium')==='proxy'||(framed&&parentGalaxy)||(framed&&/galaxy/i.test(refHost))||(framed&&proxyHost);
if(!isProxy)return;
document.body.classList.add('galaxy-proxy-active');
function launch(el){var trs=el.getAttribute('data-workflow');if(!trs)return;
try{if(window.parent&&window.parent!==window&&window.parent.Galaxy&&window.parent.Galaxy.router){window.parent.Galaxy.router.push({path:'/workflows/trs_import?trs_url='+encodeURIComponent(trs)+'&run_form=true'});return}}catch(e){}
try{if(window.parent&&window.parent!==window){window.parent.postMessage({type:'gtn:workflow',trs_url:trs,workflow:trs},'*');return}}catch(e){}
window.open('https://my.galaxy.training/?path='+encodeURIComponent('/workflows/trs_import?run_form=true&trs_url='+trs),'_blank')}
document.querySelectorAll('[data-workflow]').forEach(function(el){el.addEventListener('click',function(e){e.preventDefault();launch(el)});el.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();launch(el)}})});
}catch(e){}})();</script>`

const PROXY_CSS = `body.galaxy-proxy-active .show-when-galaxy-proxy-active{display:unset!important;cursor:pointer}
body.galaxy-proxy-active .hide-when-galaxy-proxy-active{display:none!important}`

function escXmlTop(s: any): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}
function stripTagsTop(s: any): string {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
function ymdOf(v: any): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const m = String(v ?? '').match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}
function normalizeYamlValue(v: any, key = ''): any {
  if (v instanceof Date) {
    const iso = v.toISOString().slice(0, 10)
    return key === 'joined' ? iso.slice(0, 7) : iso
  }
  if (Array.isArray(v)) return v.map((x) => normalizeYamlValue(x, key))
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {}
    for (const [k, val] of Object.entries(v)) out[k] = normalizeYamlValue(val, k)
    return out
  }
  return v
}
function loadYamlTop(root: string, rel: string): any {
  try {
    return normalizeYamlValue(parseYamlTolerant(fs.readFileSync(path.join(root, rel), 'utf8')))
  } catch {
    return null
  }
}
function loadJsonTop(root: string, rel: string): any {
  try {
    return normalizeYamlValue(JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')))
  } catch {
    return null
  }
}
/** visitAndMarkdownify-lite (api.rb): markdown links/bold become HTML,
 *  <p> wrappers stripped. Full kramdown rendering is not reproduced. */
function mdLiteTop(v: any): any {
  if (Array.isArray(v)) return v.map(mdLiteTop)
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {}
    for (const [k, val] of Object.entries(v)) out[k] = mdLiteTop(val)
    return out
  }
  if (typeof v === 'string') {
    return v
      .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/<\/?p>/g, '')
      .trim()
  }
  return v
}
const genIdsOf = (v: any): string[] => {
  if (!Array.isArray(v)) return v === undefined || v === null ? [] : [String(v)]
  return v
    .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
    .filter(Boolean)
}
const authorsOfFm = (fm: Record<string, any>): string[] =>
  'contributors' in fm ? genIdsOf(fm.contributors) : genIdsOf(fm.contributions?.authorship)
const allContribIdsFm = (fm: Record<string, any>): string[] => {
  if ('contributors' in fm) return genIdsOf(fm.contributors)
  const out: string[] = []
  for (const ids of Object.values<any>(fm.contributions || {}))
    for (const id of genIdsOf(ids)) if (!out.includes(id)) out.push(id)
  return out
}
const nonAuthorsOfFm = (fm: Record<string, any>): string[] => {
  if ('contributors' in fm || !fm.contributions) return []
  const out: string[] = []
  for (const [role, ids] of Object.entries<any>(fm.contributions)) {
    if (role === 'authorship' || role === 'funding') continue
    for (const id of genIdsOf(ids)) if (!out.includes(id)) out.push(id)
  }
  return out
}
const contribCatsFm = (fm: Record<string, any>): string[] => {
  if (fm.contributions) {
    const out: string[] = []
    for (const [role, ids] of Object.entries<any>(fm.contributions))
      for (const id of genIdsOf(ids)) out.push(`contributions:${role}:${id}`)
    return out
  }
  if ('contributors' in fm) return genIdsOf(fm.contributors).map((id) => `contributions:authorship:${id}`)
  return []
}
const summaryOfFm = (fm: Record<string, any>, body: string): string => {
  if (fm.description) return stripTagsTop(fm.description)
  const first = String(body || '').split('\n').find((l) => l.trim()) || ''
  return stripTagsTop(
    first
      .replace(/^#{1,6}\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`>]/g, ''),
  )
}
function walkGenFiles(
  root: string,
  relDir: string,
  exts: string[],
  acc: string[] = [],
  skipSymlinks = false,
): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(path.join(root, relDir), { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `${relDir}/${e.name}`
    if (e.isDirectory()) walkGenFiles(root, rel, exts, acc, skipSymlinks)
    else if (e.isFile() && exts.some((x) => e.name.endsWith(x))) {
      if (skipSymlinks) {
        try {
          if (fs.lstatSync(path.join(root, rel)).isSymbolicLink()) continue
        } catch {
          continue
        }
      }
      acc.push(rel)
    }
  }
  return acc
}

/** git-pub/git-mod committed caches (metadata/git-*.txt), the same
 *  files the workflow-page generator parses. pub = earliest add date
 *  (cachePub.set overwrites newest-first, oldest wins); mod = newest
 *  touch; modCount = lines per path (version counters). */
function loadGitCachesTop(root: string) {
  const pub = new Map<string, string>()
  const mod = new Map<string, string>()
  const modCount = new Map<string, number>()
  const ymd = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10)
  const newest = (prefix: string): string | null => {
    try {
      const f = fs
        .readdirSync(path.join(root, 'metadata'))
        .filter((n) => n.startsWith(prefix + '-') && n.endsWith('.txt'))
        .sort()
        .at(-1)
      return f ? path.join(root, 'metadata', f) : null
    } catch {
      return null
    }
  }
  try {
    const f = newest('git-pub')
    if (f) {
      for (const block of fs.readFileSync(f, 'utf8').split('GTN_GTN:')) {
        const lines = block.split('\n')
        const unix = Number((lines.find((l) => /^\d+$/.test(l.trim())) || '').trim())
        if (!unix) continue
        for (const line of lines) {
          const m = line.match(/^A\t(.+)$/)
          if (m) pub.set(m[1].trim(), ymd(unix))
        }
      }
    }
  } catch {}
  try {
    const f = newest('git-mod')
    if (f) {
      let cur = 0
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const t = line.trim()
        if (t.startsWith('GTN_GTN:')) cur = Number(t.slice(7)) || 0
        else if (t) {
          modCount.set(t, (modCount.get(t) || 0) + 1)
          if (cur && !mod.has(t)) mod.set(t, ymd(cur))
        }
      }
    }
  } catch {}
  return { pub, mod, modCount }
}

interface GenCtx {
  root: string
  data: any
  contributorsRaw: Record<string, any>
  grantsRaw: Record<string, any>
  orgsRaw: Record<string, any>
  mapContributor: (id: string) => Record<string, any>
  nameOf: (id: string) => string
  shortlinks: { id: Record<string, string>; name: Record<string, string> }
  shortIdByUrl: Map<string, string>
  gitCache: ReturnType<typeof loadGitCachesTop>
  inventory: any
  toolshedRevisions: any
  toolcats: any
  toolMeta: any
  hubByKey: Map<string, string>
  fmCache: Map<string, { fm: Record<string, any>; body: string }>
}

function makeGenCtx(root: string, data: any): GenCtx {
  const contributorsRaw = loadYamlTop(root, 'CONTRIBUTORS.yaml') || {}
  const grantsRaw = loadYamlTop(root, 'GRANTS.yaml') || {}
  const orgsRaw = loadYamlTop(root, 'ORGANISATIONS.yaml') || {}
  const shortlinksRaw = loadYamlTop(root, 'metadata/shortlinks.yaml') || {}
  const shortlinks = {
    id: shortlinksRaw.id || {},
    name: shortlinksRaw.name || {},
  }
  const shortIdByUrl = new Map<string, string>()
  for (const [id, target] of Object.entries<string>(shortlinks.id)) {
    if (!shortIdByUrl.has(String(target))) shortIdByUrl.set(String(target), String(id))
  }
  const hubByKey = new Map<string, string>()
  try {
    const wh = loadYamlTop(root, 'metadata/workflowhub.yml') || {}
    for (const [k, v] of Object.entries<any>(wh)) hubByKey.set(String(k), String(v))
  } catch {}
  const ctx: GenCtx = {
    root,
    data,
    contributorsRaw,
    grantsRaw,
    orgsRaw,
    shortlinks,
    shortIdByUrl,
    gitCache: loadGitCachesTop(root),
    inventory: loadJsonTop(root, 'metadata/public-server-tools.json'),
    toolshedRevisions: loadJsonTop(root, 'metadata/toolshed-revisions.json'),
    toolcats: loadYamlTop(root, 'metadata/toolcats.yml') || loadJsonTop(root, 'metadata/toolcats.json'),
    toolMeta: loadJsonTop(root, 'metadata/tool-meta.json'),
    hubByKey,
    fmCache: new Map(),
    mapContributor: () => ({}),
    nameOf: (id: string) => id,
  }
  // mapContributor (api.rb L55-64): type by fetch priority
  // contributor > organisation > grant; unknown ids fall back to a
  // contributor-shaped stub instead of Ruby's nil-merge crash.
  ctx.mapContributor = (idRaw: string) => {
    const id = String(idRaw)
    let type = 'contributor'
    let raw: any = null
    if (Object.prototype.hasOwnProperty.call(ctx.contributorsRaw, id)) {
      type = 'contributor'
      raw = ctx.contributorsRaw[id]
    } else if (Object.prototype.hasOwnProperty.call(ctx.orgsRaw, id)) {
      type = 'organisation'
      raw = ctx.orgsRaw[id]
    } else if (Object.prototype.hasOwnProperty.call(ctx.grantsRaw, id)) {
      type = 'grant'
      raw = ctx.grantsRaw[id]
    } else if (ctx.data.contributors?.[id]) {
      raw = { name: ctx.data.contributors[id].name, orcid: ctx.data.contributors[id].orcid }
    } else {
      raw = { name: id }
    }
    return {
      ...mdLiteTop(normalizeYamlValue(raw || {})),
      id,
      url: `${GTN_SITE}/api/${type}s/${id}.json`,
      page: `${GTN_SITE}/hall-of-fame/${id}/`,
    }
  }
  ctx.nameOf = (id: string) => {
    const key = ctx.data.contributors?.[id] ? id : undefined
    if (key) return String(ctx.data.contributors[key].name || key)
    const mapped = ctx.mapContributor(id)
    return String(mapped.name || id)
  }
  return ctx
}
function readFmGen(ctx: GenCtx, rel: string): { fm: Record<string, any>; body: string } {
  if (!ctx.fmCache.has(rel)) {
    try {
      const parsed = parseFrontmatter(
        dedupeFrontmatter(fs.readFileSync(path.join(ctx.root, rel), 'utf8')),
      )
      ctx.fmCache.set(rel, { fm: normalizeYamlValue(parsed.fm) || {}, body: parsed.body })
    } catch {
      ctx.fmCache.set(rel, { fm: {}, body: '' })
    }
  }
  return ctx.fmCache.get(rel)!
}
const pubOfGen = (ctx: GenCtx, rel: string): string =>
  ctx.gitCache.pub.get(rel) || ctx.data.gitDates?.[rel]?.pub || ''
const modOfGen = (ctx: GenCtx, rel: string): string =>
  ctx.gitCache.mod.get(rel) || ctx.data.gitDates?.[rel]?.mod || ''
const epochOfYmd = (ymd: string): number => {
  const t = Date.parse(`${ymd}T00:00:00Z`)
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0
}
const rfc3339Gen = (ymd: string): string => `${ymd}T00:00:00+00:00`
const spaceDateGen = (ymd: string): string => `${ymd} 00:00:00 +0000`
const MONTHS_GEN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG_GEN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const fmtLongGen = (ymd: string): string => {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${Number(m[3])} ${MONTHS_LONG_GEN[Number(m[2]) - 1]} ${m[1]}` : ymd
}
const fmtDayGen = (ymd: string): string => {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${MONTHS_GEN[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : ymd
}
const slugifyGen = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function minimalShellTop(title: string, body: string, extraScripts = '', opts?: { path?: string; description?: string; image?: string }): string {
  const headMeta = opts?.path
    ? `<link rel="canonical" href="${escXmlTop(GTN_SITE + opts.path)}">
<meta property="og:site_name" content="Galaxy Training Network">
<meta property="og:title" content="${escXmlTop(title)}">
${opts.description ? `<meta property="og:description" content="${escXmlTop(opts.description)}">\n` : ''}<meta property="og:image" content="${escXmlTop(opts.image || `${GTN_SITE}/assets/images/GTNLogo1000.png`)}">
`
    : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
<title>${escXmlTop(title)}</title>
${headMeta}<link rel="shortcut icon" href="/training-material/assets/images/GTN-60px.png" type="image/x-icon">
<link rel="stylesheet" href="/training-material/assets/css/bootstrap.min.css">
<link rel="stylesheet" href="/training-material/assets/css/vars.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/themes.gen.css">
<link rel="stylesheet" href="/training-material/assets/fontawesome/css/all.min.css">
<style>
body{background:var(--background-color,#fff);color:var(--text-color,#212529)}
img{max-width:100%}
.contributor-badge-inline img{width:36px;height:36px;border-radius:50%;vertical-align:middle}
.show-when-galaxy-proxy-active{display:none!important}
${PROXY_CSS}
</style>
</head>
<body>
<div class="container" style="padding-top:1.5rem;padding-bottom:3rem">
${body}
</div>
${extraScripts}</body>
</html>
`
}

function extractWorkflowToolsGen(wf: any, out: Set<string>): void {
  if (!wf || typeof wf !== 'object') return
  for (const step of Object.values<any>(wf.steps || {})) {
    if (!step || typeof step !== 'object') continue
    if (step.type === 'tool' && step.tool_id) out.add(String(step.tool_id))
    else if (step.type === 'subworkflow' && step.subworkflow) extractWorkflowToolsGen(step.subworkflow, out)
  }
}
function workflowInfoGen(ctx: GenCtx, rel: string): any {
  let wf: any = null
  try {
    wf = JSON.parse(fs.readFileSync(path.join(ctx.root, rel), 'utf8'))
  } catch {
    return null
  }
  const dirRel = rel.slice(0, rel.lastIndexOf('/'))
  const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.ga$/, '')
  const toolSet = new Set<string>()
  extractWorkflowToolsGen(wf, toolSet)
  const steps: any[] = Object.values(wf.steps || {})
  let tests = false
  let testFiles: string[] = []
  try {
    const rx = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\..+\\.json$`)
    for (const f of fs.readdirSync(path.join(ctx.root, dirRel))) {
      if (f.startsWith(`${base}-test`)) tests = true
      if (rx.test(f)) testFiles.push(f)
    }
  } catch {}
  return {
    wf,
    base,
    dirRel,
    rel,
    title: String(wf.name || base),
    tests,
    testFiles: testFiles.sort(),
    report: !!wf.report,
    comments: Array.isArray(wf.comments) && wf.comments.length > 0,
    subworkflows: steps.some((s: any) => s?.type === 'subworkflow'),
    parameters: steps.some((s: any) => s?.type === 'parameter_input'),
    tools: [...toolSet].sort(),
    inputs: steps.filter((s: any) =>
      ['data_input', 'data_collection_input', 'parameter_input'].includes(s?.type),
    ),
    outputs: steps.filter((s: any) => Array.isArray(s?.workflow_outputs) && s.workflow_outputs.length > 0),
    license: wf.license ? String(wf.license) : null,
    annotation: wf.annotation ? String(wf.annotation) : null,
    tags: Array.isArray(wf.tags) ? wf.tags.map(String) : null,
    creators: Array.isArray(wf.creator) ? wf.creator : [],
  }
}
const shortToolGen = (tool: string): string => {
  const parts = tool.split('/')
  return parts.length > 5 ? `${parts[2]}/${parts[3]}/${parts[4]}` : tool
}
const toolVersionGen = (tool: string): string => {
  const parts = tool.split('/')
  return parts.length > 5 ? parts[parts.length - 1] : tool
}
function fixVersionGen(version: string): string {
  return String(version)
    .replace(/_beta\+galaxy/g, '+galaxy')
    .replace(/^([0-9]+)_([0-9]+)_([0-9]+)\+galaxy(.+)/, '$1.$2.$3galaxy$4')
    .replace(/^([0-9]+)\+galaxy(.+)/, '$1.0.0galaxy$2')
    .replace(/^([0-9.]+)_([0-9]+)/, '$1galaxy$2')
    .replace(/_rc(.*)galaxy/, 'rc$1galaxy')
    .replace(/\+/g, '')
    .replace(/^v/, '')
}
function cmpVersionGen(a: string, b: string): number {
  const pa = fixVersionGen(a).split(/[^a-zA-Z0-9]+/).filter(Boolean)
  const pb = fixVersionGen(b).split(/[^a-zA-Z0-9]+/).filter(Boolean)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? ''
    const y = pb[i] ?? ''
    const nx = /^\d+$/.test(x) ? Number(x) : NaN
    const ny = /^\d+$/.test(y) ? Number(y) : NaN
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx - ny
    } else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}
function serversRawGen(ctx: GenCtx): any[] | null {
  const inv = ctx.inventory
  if (!inv) return null
  if (Array.isArray(inv.servers)) return inv.servers
  if (inv.servers && typeof inv.servers === 'object')
    return Object.entries(inv.servers)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([, v]) => v)
  return null
}
const USEGALAXY_URLS = new Set(
  ['https://usegalaxy.eu', 'https://usegalaxy.org', 'https://usegalaxy.org.au', 'https://usegalaxy.fr', 'https://usegalaxy.ca'].map(
    (u) => u.toLowerCase().replace(/\/$/, ''),
  ),
)
function calcSupportedGen(ctx: GenCtx, toolList: string[]): any {
  const fallback = () =>
    (ctx.data.serversFull || []).map((s: any) => ({
      name: s.name,
      url: s.url,
      id: s.id,
      human: s.human,
      usegalaxy: true,
    }))
  const servers = serversRawGen(ctx)
  const tools = ctx.inventory?.tools
  if (!servers?.length || !tools || typeof tools !== 'object' || !toolList.length) {
    return { exact: [], inexact: fallback() }
  }
  const norm = (u: string) => u.toLowerCase().replace(/\/$/, '')
  const lite = (s: any) => ({
    url: String(s?.url || ''),
    name: String(s?.name || ''),
    usegalaxy: USEGALAXY_URLS.has(norm(String(s?.url || ''))),
  })
  const unionVers = (vers: any): number[] => {
    const set = new Set<number>()
    if (vers && typeof vers === 'object')
      for (const v of Object.values<any>(vers))
        if (Array.isArray(v)) for (const i of v) if (Number.isFinite(Number(i))) set.add(Number(i))
    return [...set]
  }
  const exactBy = new Map<string, number[]>()
  const inexactBy = new Map<string, number[]>()
  for (const tool of toolList) {
    const parts = tool.split('/')
    if (parts.length > 5) {
      const toolId = parts.slice(0, 5).join('/')
      const version = parts.slice(5).join('/')
      const vers = tools[toolId]
      if (vers && typeof vers === 'object') {
        if (Array.isArray(vers[version]))
          exactBy.set(tool, vers[version].filter((i: any) => Number.isFinite(Number(i))).map(Number))
        inexactBy.set(tool, unionVers(vers))
      }
    } else if (tools[tool] && typeof tools[tool] === 'object') {
      const union = unionVers(tools[tool])
      exactBy.set(tool, union)
      inexactBy.set(tool, union)
    }
  }
  const allIdx = servers.map((_: any, i: number) => i)
  const exactSupport = allIdx.filter((i) => toolList.every((t) => (exactBy.get(t) || []).includes(i)))
  const inexactSupport = allIdx.filter(
    (i) =>
      toolList.every((t) => [...(exactBy.get(t) || []), ...(inexactBy.get(t) || [])].includes(i)) &&
      !exactSupport.includes(i),
  )
  return {
    exact: exactSupport.map((i) => lite(servers[i])),
    inexact: inexactSupport.map((i) => lite(servers[i])),
  }
}
function calcMatrixGen(ctx: GenCtx, toolList: string[]): any {
  const servers = serversRawGen(ctx)
  const tools = ctx.inventory?.tools
  if (!servers?.length || !tools || typeof tools !== 'object') return { servers: [], tools: [] }
  const outTools: any[] = []
  for (const tool of toolList) {
    const parts = tool.split('/')
    let toolId: string
    let version: string
    if (parts.length > 5) {
      toolId = parts.slice(0, 5).join('/')
      version = parts.slice(5).join('/')
    } else {
      toolId = tool
      version = 'local'
    }
    const perServer: any[] = []
    servers.forEach((server: any, sIndex: number) => {
      let res: any
      if (!tools[toolId]) res = { state: 'missing' }
      else if (Array.isArray(tools[toolId][version]) && tools[toolId][version].includes(sIndex))
        res = { state: 'exact', version }
      else {
        const vers = Object.keys(tools[toolId]).filter((k) =>
          Array.isArray(tools[toolId][k]) ? tools[toolId][k].includes(sIndex) : false,
        )
        if (vers.length === 1 && vers[0] === '_') res = { state: 'local' }
        else if (!vers.length) res = { state: 'missing' }
        else res = { state: 'inexact', versions: vers }
      }
      res.server = server?.url
      perServer.push(res)
    })
    outTools.push({ id: tool, version, servers: perServer })
  }
  return { servers: ctx.inventory.servers, tools: outTools }
}
function adminInstallGen(ctx: GenCtx, toolList: string[], topicHuman: string): any {
  const entries: any[] = []
  // Deviations when metadata/toolshed-revisions.json is absent (the
  // usual plain-checkout case; CI fetches it via `make annotate`):
  // revisions are derived from the toolshed-path version segment,
  // exactly as TutorialFooter.vue derives its Ephemeris YAML, and
  // tool_panel_section_label falls back to the topic title (no
  // toolcats data). When the revisions file is present the Ruby
  // Gtn::Toolshed.format_admin_install logic is followed verbatim.
  for (const tool of toolList) {
    const info = ctx.toolshedRevisions?.[tool]
    if (Array.isArray(info) && info.length >= 3) {
      entries.push({
        name: String(info[1]),
        owner: String(info[0]),
        revisions: String(info[2]),
        tool_panel_section_label: String(ctx.toolcats?.[`${info[0]}/${info[1]}`] || topicHuman),
        tool_shed_url: 'https://toolshed.g2.bx.psu.edu/',
      })
    } else {
      const m = String(tool).match(/\/repos\/([^/]+)\/[^/]+\/([^/]+)\/(.+)$/)
      if (m)
        entries.push({
          name: m[2],
          owner: m[1],
          revisions: m[3],
          tool_panel_section_label: topicHuman,
          tool_shed_url: 'https://toolshed.g2.bx.psu.edu/',
        })
    }
  }
  return {
    install_tool_dependencies: true,
    install_repository_dependencies: true,
    install_resolver_dependencies: true,
    tools: entries,
  }
}
function yamlScalarGen(v: any): string {
  const s = String(v ?? '')
  if (s === '') return '""'
  if (/:(?:\s|$)|[#\n\r\t]|^\s|\s$|^[-?:,\[\]{}#&*!|>'"%@`]/.test(s)) return JSON.stringify(s)
  return s
}
function adminInstallYamlGen(ai: any): string {
  if (!ai || !Object.keys(ai).length) return '{}\n'
  const lines = [
    '---',
    `install_tool_dependencies: ${ai.install_tool_dependencies ? 'true' : 'false'}`,
    `install_repository_dependencies: ${ai.install_repository_dependencies ? 'true' : 'false'}`,
    `install_resolver_dependencies: ${ai.install_resolver_dependencies ? 'true' : 'false'}`,
  ]
  if (!ai.tools?.length) {
    lines.push('tools: []')
  } else {
    lines.push('tools:')
    for (const t of ai.tools) {
      lines.push(`- name: ${yamlScalarGen(t.name)}`)
      lines.push(`  owner: ${yamlScalarGen(t.owner)}`)
      lines.push(`  revisions: ${yamlScalarGen(t.revisions)}`)
      lines.push(`  tool_panel_section_label: ${yamlScalarGen(t.tool_panel_section_label)}`)
      lines.push(`  tool_shed_url: ${yamlScalarGen(t.tool_shed_url)}`)
    }
  }
  return lines.join('\n') + '\n'
}

interface GenMaterial {
  topic: string
  slug: string
  dirRel: string
  handsOn: boolean
  slides: boolean
  tutFm: Record<string, any>
  sliFm: Record<string, any>
  tutBody: string
  sliBody: string
  chosenFm: Record<string, any>
  url: string
  tools: string[]
  workflowApis: any[]
  workflowInfos: { file: string; info: any; api: any }[]
  pub: string
  mod: string
  version: number
  api: Record<string, any>
  priority: number
  draft: boolean
  title: string
  topicTitle: string
}

function buildMaterialsGen(ctx: GenCtx): { byTopic: Map<string, GenMaterial[]>; all: GenMaterial[] } {
  const byTopic = new Map<string, GenMaterial[]>()
  const root = ctx.root
  const realTopics = Object.keys(ctx.data.topics || {})
    .filter(
      (t) =>
        !ctx.data.topics[t]?.tag_based &&
        !t.startsWith('by_tag_') &&
        (ctx.data.tutorialsByTopic?.[t]?.length ||
          fs.existsSync(path.join(root, 'topics', t, 'tutorials'))),
    )
    .sort()
  for (const topic of realTopics) {
    const topicTitle = String(ctx.data.topics[topic]?.title || topic)
    const topicType = String(ctx.data.topics[topic]?.type || '')
    const lites: any[] = [...((ctx.data.tutorialsByTopic || {})[topic] || [])]
    const seen = new Set(lites.map((l: any) => l.slug))
    // Draft materials (absent from the scan listing) are included by
    // Ruby's list_all_materials/topic_filter without draft rejection.
    let dirSlugs: string[] = []
    try {
      dirSlugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials')).sort()
    } catch {}
    for (const slug of dirSlugs) {
      if (seen.has(slug)) continue
      const dirRel = `topics/${topic}/tutorials/${slug}`
      const hasTut = fs.existsSync(path.join(root, dirRel, 'tutorial.md'))
      const hasSli = fs.existsSync(path.join(root, dirRel, 'slides.html'))
      if (!hasTut && !hasSli) continue
      const fm = readFmGen(ctx, hasTut ? `${dirRel}/tutorial.md` : `${dirRel}/slides.html`).fm
      lites.push({
        slug,
        topic,
        title: String(fm.title || slug),
        handsOn: hasTut,
        slides: hasSli,
        link: hasTut
          ? `/topics/${topic}/tutorials/${slug}/tutorial.html`
          : `/topics/${topic}/tutorials/${slug}/slides.html`,
      })
    }
    const mats: GenMaterial[] = []
    for (const lite of lites) {
      const slug = String(lite.slug)
      const dirRel = `topics/${topic}/tutorials/${slug}`
      const tutRel = `${dirRel}/tutorial.md`
      const sliRel = `${dirRel}/slides.html`
      const hasTut = fs.existsSync(path.join(root, tutRel))
      const hasSli = fs.existsSync(path.join(root, sliRel))
      if (!hasTut && !hasSli) continue
      const tut = hasTut ? readFmGen(ctx, tutRel) : null
      const sli = hasSli ? readFmGen(ctx, sliRel) : null
      const tutFm = tut?.fm || {}
      const sliFm = sli?.fm || {}
      const chosenFm = tut?.fm || sli?.fm || {}
      const chosenBody = tut?.body || sli?.body || ''
      const url = hasTut
        ? `/topics/${topic}/tutorials/${slug}/tutorial.html`
        : `/topics/${topic}/tutorials/${slug}/slides.html`
      // tools: Ruby scans only the {% tool [Name](id) %} bracket form
      // on the chosen (hands-on preferred) page, plus workflow tools.
      const toolSet = new Set<string>()
      if (hasTut) {
        for (const m of chosenBody.matchAll(/\{% tool \[[^\]]*\]\(([^)]*)\)\s*%\}/g)) {
          const id = m[1].trim()
          if (id) toolSet.add(id)
        }
      }
      const workflowApis: any[] = []
      const workflowInfos: { file: string; info: any; api: any }[] = []
      let wfFiles: string[] = []
      try {
        wfFiles = fs
          .readdirSync(path.join(root, dirRel, 'workflows'))
          .filter((f) => f.endsWith('.ga'))
          .sort()
      } catch {}
      for (const file of wfFiles) {
        const rel = `${dirRel}/workflows/${file}`
        const info = workflowInfoGen(ctx, rel)
        if (!info) continue
        for (const t of info.tools) toolSet.add(t)
        const wfid = `${topic}-${slug}`
        const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
        let testResults: any = null
        if (info.testFiles?.length) {
          testResults = {}
          const code =
            (info.testFiles[0].match(/\.(..)\.json$/) || [])[1] || ''
          for (const tf of info.testFiles) {
            try {
              testResults[code] = JSON.parse(
                fs.readFileSync(path.join(root, dirRel, 'workflows', tf), 'utf8'),
              )
            } catch {}
          }
          if (!Object.keys(testResults).length) testResults = null
        }
        let mtime: string | null = null
        try {
          mtime = fs.statSync(path.join(root, rel)).mtime.toISOString()
        } catch {}
        const apiWf: any = {
          workflow: file,
          tests: info.tests,
          url: `${GTN_SITE}/${rel}`,
          url_html: `${GTN_SITE}/${rel.replace(/\.ga$/, '.html')}`,
          path: rel,
          wfid,
          wfname,
          trs_endpoint: `${GTN_SITE}/api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`,
          license: info.license,
          parent_id: `${topic}/${slug}`,
          topic_id: topic,
          tutorial_id: slug,
          creators: info.creators,
          name: info.wf?.name ?? null,
          title: info.wf?.name ?? null,
          version: ctx.gitCache.modCount.get(rel) || 0,
          description: info.annotation,
          tags: info.tags,
          features: {
            report: info.wf?.report ?? null,
            subworkflows: info.subworkflows,
            comments: info.comments,
            parameters: info.parameters,
          },
          workflowhub_id: ctx.hubByKey.get(`${topic}/${slug}/${wfname}`) || null,
          test_results: testResults,
          modified: mtime,
          workflow_tools: info.tools,
          inputs: info.inputs,
          outputs: info.outputs,
          // mermaid / graph_dot / history omitted: graph_dot needs
          // Graphviz (unavailable here, same deviation as the RO-Crate
          // graph.png); the workflow HTML pages carry the mermaid graph.
        }
        workflowApis.push(apiWf)
        workflowInfos.push({ file, info, api: apiWf })
      }
      const tools = [...toolSet].sort()
      // dates + version over all collated resources (main + variants)
      const resourceRels: string[] = []
      if (hasTut) resourceRels.push(tutRel)
      if (hasSli) resourceRels.push(sliRel)
      try {
        for (const f of fs.readdirSync(path.join(root, dirRel))) {
          if (/^tutorial(_[A-Z_]+)?\.md$/.test(f) && !resourceRels.includes(`${dirRel}/${f}`))
            resourceRels.push(`${dirRel}/${f}`)
          else if (/^slides(_[A-Z]+)*\.html$/.test(f) && !resourceRels.includes(`${dirRel}/${f}`))
            resourceRels.push(`${dirRel}/${f}`)
        }
      } catch {}
      const pubs = resourceRels.map((r) => pubOfGen(ctx, r)).filter(Boolean)
      const mods = resourceRels.map((r) => modOfGen(ctx, r)).filter(Boolean)
      const pub = pubs.length ? [...pubs].sort()[0] : ''
      const mod = mods.length ? [...mods].sort().at(-1)! : ''
      const version = Math.max(0, ...resourceRels.map((r) => ctx.gitCache.modCount.get(r) || 0))
      let symlink: any = null
      try {
        symlink = fs.lstatSync(path.join(ctx.root, dirRel)).isSymbolicLink() ? true : null
      } catch {}
      let toursBool = false
      try {
        toursBool = fs.readdirSync(path.join(root, dirRel, 'tours')).length > 0
      } catch {}
      let quiz: any = undefined
      try {
        const qfiles = fs
          .readdirSync(path.join(root, dirRel, 'quiz'))
          .filter((f) => /\.(yml|yaml)$/.test(f))
          .sort()
        if (qfiles.length) {
          quiz = qfiles.map((q) => {
            const qd = loadYamlTop(root, `${dirRel}/quiz/${q}`) || {}
            qd.id = q
            qd.path = `${dirRel}/quiz/${q}`
            return qd
          })
        }
      } catch {}
      const shortId =
        ctx.shortIdByUrl.get(url) || (chosenFm.short_id ? String(chosenFm.short_id) : null)
      const jsReq = {
        mathjax: /\$\$|\\\(/.test(chosenBody) ? true : null,
        mermaid: /```mermaid|pre class="mermaid"/.test(chosenBody) ? true : false,
      }
      const isUseTopic = topicType === 'use' || topicType === 'basics'
      let supported: any = []
      let matrix: any = []
      if (isUseTopic) {
        const relKey = hasTut ? tutRel : sliRel
        const scanSup = (ctx.data.supportedServersByPath || {})[relKey]
        supported = scanSup
          ? { exact: scanSup.exact, inexact: scanSup.inexact }
          : calcSupportedGen(ctx, tools)
        matrix = calcMatrixGen(ctx, tools)
      }
      const videoVal: any = hasSli ? (sliFm.video ?? false) : false
      const obj: Record<string, any> = { ...normalizeYamlValue({ ...chosenFm }) }
      obj.js_requirements = jsReq
      obj.short_id = shortId
      obj.symlink = symlink
      obj.url = url
      obj.topic_name = topic
      obj.tutorial_name = slug
      obj.dir = dirRel
      obj.id = `${topic}/${slug}`
      if (!('hands_on' in obj)) obj.hands_on = hasTut
      if (!('slides' in obj)) obj.slides = hasSli
      obj.mod_date = spaceDateGen(mod)
      obj.pub_date = spaceDateGen(pub)
      obj.version = version
      if (quiz) obj.quiz = quiz
      if (workflowApis.length) obj.workflows = workflowApis
      obj.api = `${GTN_SITE}/api/topics/${topic}/tutorials/${slug}/tutorial.json`
      obj.tools = tools
      obj.supported_servers = supported
      obj.supported_servers_matrix = matrix
      obj.topic_name_human = topicTitle
      const ai = adminInstallGen(ctx, tools, topicTitle)
      obj.admin_install = ai
      obj.admin_install_yaml = adminInstallYamlGen(ai)
      obj.tours = toursBool
      obj.video = videoVal === true || videoVal === 'true' ? true : videoVal === false ? false : videoVal
      obj.slides_recordings = hasSli && sliFm.recordings !== undefined ? normalizeYamlValue(sliFm.recordings) : false
      obj.translations = {
        tutorial: tutFm.translations ?? [],
        slides: sliFm.translations ?? [],
        video: obj.video === true,
      }
      obj.license = chosenFm.license ? String(chosenFm.license) : 'CC-BY-4.0'
      obj.type = 'tutorial'
      const draft = chosenFm.draft === true || chosenFm.draft === 'true'
      if (draft) {
        if (!Array.isArray(obj.tags)) obj.tags = []
        if (!obj.tags.includes('work-in-progress')) obj.tags = [...obj.tags, 'work-in-progress']
      }
      mats.push({
        topic,
        slug,
        dirRel,
        handsOn: hasTut,
        slides: hasSli,
        tutFm,
        sliFm,
        tutBody: tut?.body || '',
        sliBody: sli?.body || '',
        chosenFm,
        url,
        tools,
        workflowApis,
        workflowInfos,
        pub,
        mod,
        version,
        api: obj,
        priority: typeof chosenFm.priority === 'number' ? chosenFm.priority : 999,
        draft,
        title: stripTagsTop(chosenFm.title || lite.title || slug),
        topicTitle,
      })
    }
    mats.sort((a, b) => a.priority - b.priority || a.slug.localeCompare(b.slug))
    byTopic.set(topic, mats)
  }
  return { byTopic, all: [...byTopic.values()].flat() }
}

/** list_materials_by_tool (jekyll-topic-filter.rb L1246-1274) */
function buildTopToolsGen(ctx: GenCtx, materials: GenMaterial[]): Record<string, any> {
  void ctx
  const map = new Map<string, { tool_id: [string, string][]; tutorials: [string, string, string, string][] }>()
  for (const m of materials) {
    for (const tool of m.tools) {
      const sid = shortToolGen(tool)
      if (!map.has(sid)) map.set(sid, { tool_id: [], tutorials: [] })
      const e = map.get(sid)!
      e.tool_id.push([tool, toolVersionGen(tool)])
      e.tutorials.push([m.api.id, m.title, m.topicTitle, m.url])
    }
  }
  const entries = [...map.entries()].map(([k, v]) => {
    const tool_id = [...new Map(v.tool_id.map((x) => [x.join('\0'), x])).values()].sort(
      (a, b) => cmpVersionGen(a[1], b[1]) || a[0].localeCompare(b[0]),
    )
    tool_id.reverse()
    const tutorials = [...new Map(v.tutorials.map((x) => [x.join('\0'), x])).values()].sort((a, b) =>
      a.join('\0') < b.join('\0') ? -1 : 1,
    )
    return [k, { tool_id, tutorials }] as const
  })
  entries.sort((a, b) => b[1].tutorials.length - a[1].tutorials.length)
  return Object.fromEntries(entries)
}

function parseCsvGen(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else inQ = false
      } else field += c
    } else if (c === '"') inQ = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else field += c
  }
  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }
  const clean = rows.filter((r) => r.length > 1 || (r[0] || '').trim() !== '')
  if (!clean.length) return []
  const head = clean[0]
  return clean.slice(1).map((r) => {
    const o: Record<string, string> = {}
    head.forEach((h, i) => (o[h] = r[i] ?? ''))
    return o
  })
}
const MONTHS_FULL_Y = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
function toStarsGen(rating: any): string {
  const n = Number(rating)
  if (!Number.isFinite(n) || n < 1)
    return '<span class="sr-only">0 stars</span><i class="far fa-star" aria-hidden="true"></i>'
  return `<span class="sr-only">#{rating} stars</span>`.replace(
    '#{rating}',
    String(n),
  ) + '<i class="fa fa-star" aria-hidden="true"></i>'.repeat(Math.floor(n))
}

type GenFileMap = Map<string, { content: string | Buffer; contentType: string }>
function setGenFile(map: GenFileMap, path: string, content: string | Buffer) {
  let contentType = 'application/octet-stream'
  if (path.endsWith('.json')) contentType = 'application/json'
  else if (path.endsWith('.xml') || path.endsWith('.opml')) contentType = 'application/xml'
  else if (path.endsWith('.html')) contentType = 'text/html; charset=utf-8'
  else if (path.endsWith('.svg')) contentType = 'image/svg+xml'
  else if (path === 'api/metrics' || path.endsWith('.csv') || path.endsWith('.yaml') || path.endsWith('.bib'))
    contentType = 'text/plain; charset=utf-8'
  map.set(path, { content, contentType })
}

/* ---------------- api.rb L109/L115/L118 + gtn/metrics.rb ---------------- */
function toPrometheusGen(attrs: Record<string, any>): string {
  const entries = Object.entries(attrs)
  return entries.length ? `{${entries.map(([k, v]) => `${k}="${v}"`).join(',')}}` : ''
}
function histogramDatesGen(values: number[]): { value: number; attrs: Record<string, any> }[] {
  const bins = [1, 7, 28, 90, 365, 365 * 2, 365 * 3, 365 * 5, Infinity]
  let last = 0
  return bins.map((bin) => {
    const count = values.filter((x) => last <= x && x < bin).length
    last = bin
    return { value: count, attrs: { le: bin === Infinity ? '+Inf' : String(bin) } }
  })
}
function segmentGen(values: Record<string, any>[], attr: string): { value: number; attrs: Record<string, any> }[] {
  return [
    { value: values.filter((v) => attr in v).length, attrs: { [attr]: true } },
    { value: values.filter((v) => !(attr in v)).length, attrs: { [attr]: false } },
  ]
}
function daysSinceYmdGen(ymd: string): number | null {
  const t = Date.parse(`${ymd}T00:00:00Z`)
  return Number.isFinite(t) ? (Date.now() - t) / 86400000 : null
}
function buildMetricsTextGen(
  ctx: GenCtx,
  mats: ReturnType<typeof buildMaterialsGen>,
  topTools: Record<string, any>,
): string {
  const { root } = ctx
  // gtn_pages_total: segment_page_by_key(site.pages, 'layout'). VP page
  // inventory is approximated from the scan: tutorial/slides layouts from
  // materials, faq/event/pathway layouts from source frontmatter, topic
  // pages from the scan's topic map, and generated layouts (by_tool /
  // contributor_* / workflow / workflow-list / recordings / redirect)
  // from the API builders' counts. News posts are Jekyll collection docs,
  // not site.pages, and are excluded upstream (no `news` layout key).
  const counts = new Map<string, number>()
  const bump = (layout: string, n = 1) => counts.set(layout, (counts.get(layout) || 0) + n)
  for (const m of mats.all) {
    if (m.handsOn) bump(String(m.tutFm.layout || 'tutorial_hands_on'))
    if (m.slides) bump(String(m.sliFm.layout || 'tutorial_slides'))
  }
  let faqCount = 0
  for (const rel of walkGenFiles(root, 'faqs', ['.md'])) {
    const l = String(readFmGen(ctx, rel).fm.layout || '')
    bump(l)
    if (l === 'faq') faqCount++
  }
  for (const rel of walkGenFiles(root, 'topics', ['.md']).filter(
    (r) => r.includes('/faqs/') && r.endsWith('/faqs/index.md'),
  )) {
    bump(String(readFmGen(ctx, rel).fm.layout || 'faq-page'))
  }
  // Tutorial-local FAQ snippets (topics/**/faqs/*.md, layout: faq) are
  // site.pages upstream and make up roughly half of gtn_faqs_total.
  for (const rel of walkGenFiles(root, 'topics', ['.md']).filter(
    (r) => r.includes('/faqs/') && !r.endsWith('/faqs/index.md'),
  )) {
    const l = String(readFmGen(ctx, rel).fm.layout || '')
    bump(l)
    if (l === 'faq') faqCount++
  }
  for (const rel of walkGenFiles(root, 'events', ['.md']))
    bump(String(readFmGen(ctx, rel).fm.layout || ''))
  for (const rel of walkGenFiles(root, 'learning-pathways', ['.md']))
    bump(String(readFmGen(ctx, rel).fm.layout || ''))
  try {
    for (const e of fs.readdirSync(path.join(root)).sort()) {
      if (!e.endsWith('.md') || !fs.statSync(path.join(root, e)).isFile()) continue
      bump(String(readFmGen(ctx, e).fm.layout || ''))
    }
  } catch {}
  bump('topic', Object.keys(ctx.data.topics || {}).length)
  const pfoTotal =
    Object.keys(ctx.contributorsRaw).length +
    Object.keys(ctx.orgsRaw).length +
    Object.keys(ctx.grantsRaw).length
  bump('contributor_index', pfoTotal)
  bump('contributor_card', pfoTotal)
  bump('by_tool', Object.keys(topTools || {}).length)
  let workflowCount = 0
  let workflowListCount = 0
  let recordingsCount = 0
  for (const m of mats.all) {
    workflowCount += m.workflowInfos?.length || 0
    if (m.workflowInfos?.length) workflowListCount++
    const hasRec =
      (Array.isArray(m.tutFm.recordings) && m.tutFm.recordings.length) ||
      (Array.isArray(m.tutFm.slide_recordings) && m.tutFm.slide_recordings.length) ||
      (Array.isArray(m.sliFm.recordings) && m.sliFm.recordings.length) ||
      m.sliFm.video === true ||
      m.sliFm.video === 'true'
    if (hasRec) recordingsCount++
  }
  bump('workflow', workflowCount)
  bump('workflow-list', workflowListCount)
  bump('recordings', recordingsCount)
  // Redirect pages upstream come from jekyll-redirect-from (per-page
  // redirect_from) plus the shortlink generator; approximate with the
  // emitted shortlink count (id + name + misc entries).
  bump(
    'redirect',
    Object.keys(ctx.shortlinks.id || {}).length +
      Object.keys(ctx.shortlinks.name || {}).length +
      walkGenFiles(root, 'short', ['.md', '.html']).length,
  )
  const pagesTotal = [...counts.entries()]
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([layout, n]) => ({ value: n, attrs: { layout } }))
  const tutorials = mats.all.filter((m) => m.handsOn)
  const now = new Date()
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const projectYears =
    Math.round((todayUtc - Date.parse('2015-06-29T00:00:00Z')) / 86400000) / 365
  const notHallNo = (v: any) => v && typeof v === 'object' && v.halloffame !== 'no'
  const contributorVals = Object.values<any>(ctx.contributorsRaw).filter(notHallNo)
  const joinAges = contributorVals
    .map((c) => {
      // joined is "YYYY-MM" in CONTRIBUTORS.yaml (Ruby appends "-01").
      const jm = String(c.joined ?? '').match(/^(\d{4}-\d{2})(?:-(\d{2}))?/)
      if (!jm) return null
      return daysSinceYmdGen(jm[2] ? `${jm[1]}-${jm[2]}` : `${jm[1]}-01`)
    })
    .filter((x): x is number => x !== null)
  const metrics: { name: string; help: string; type: string; value: any }[] = [
    { name: 'gtn_pages_total', help: 'Total number of Pages', type: 'counter', value: pagesTotal },
    {
      name: 'gtn_contributors_total',
      help: 'Total number of contributors',
      type: 'counter',
      value: segmentGen(contributorVals, 'orcid'),
    },
    {
      name: 'gtn_organisations_total',
      help: 'Total number of organisations',
      type: 'counter',
      value: segmentGen(Object.values<any>(ctx.orgsRaw).filter(notHallNo), 'orcid'),
    },
    {
      name: 'gtn_grants_total',
      help: 'Total number of grants',
      type: 'counter',
      value: segmentGen(Object.values<any>(ctx.grantsRaw).filter(notHallNo), 'orcid'),
    },
    {
      name: 'gtn_tutorials_total',
      help: 'Total number of Hands-on Tutorials',
      type: 'counter',
      value: tutorials.length,
    },
    { name: 'gtn_faqs_total', help: 'Total number of FAQs', type: 'counter', value: faqCount },
    {
      name: 'gtn_project_years_total',
      help: 'Total years of project lifetime',
      type: 'counter',
      value: projectYears,
    },
    {
      name: 'tutorial_update_age_days',
      help:
        'How recently was every single Hands-on Tutorial touched within the GTN, grouped by days since last edited.',
      type: 'histogram',
      value: histogramDatesGen(
        tutorials.map((m) => (m.mod ? daysSinceYmdGen(m.mod) : null)).filter((x): x is number => x !== null),
      ),
    },
    {
      name: 'tutorial_published_age_days',
      help:
        'How recently was every single Hands-on Tutorial published within the GTN, grouped by days since first published.',
      type: 'histogram',
      value: histogramDatesGen(
        tutorials.map((m) => (m.pub ? daysSinceYmdGen(m.pub) : null)).filter((x): x is number => x !== null),
      ),
    },
    {
      name: 'contributor_join_age_days',
      help: 'When did contributors join? Buckets of their ages by days since joined.',
      type: 'histogram',
      value: histogramDatesGen(joinAges),
    },
  ]
  return (
    metrics
      .map((m) => {
        let out = `# HELP ${m.name} ${m.help}\n# TYPE ${m.name} ${m.type}\n`
        if (Array.isArray(m.value)) {
          for (const v of m.value) out += `${m.name}${toPrometheusGen(v.attrs)} ${v.value}\n`
        } else {
          out += `${m.name} ${m.value}\n`
        }
        return out
      })
      .join('\n') + '\n'
  )
}

function buildApiFilesGen(ctx: GenCtx, mats: ReturnType<typeof buildMaterialsGen>, topTools: Record<string, any>): GenFileMap {
  const map: GenFileMap = new Map()
  const { root } = ctx
  const pretty = (v: any) => JSON.stringify(v, null, 2) + '\n'
  const compact = (v: any) => JSON.stringify(v) + '\n'
  // --- topics index + per-topic files (api.rb L167-238) ---
  const topicsIndex: Record<string, any> = {}
  for (const topic of [...mats.byTopic.keys()].sort()) {
    const rawTopic = normalizeYamlValue(loadYamlTop(root, `metadata/${topic}.yaml`) || {})
    const topicMats = mats.byTopic.get(topic) || []
    const materials = topicMats.map((m) => {
      const q: Record<string, any> = { ...m.api }
      q.contributors = allContribIdsFm(m.api).map((c) => ctx.mapContributor(c))
      const urls: Record<string, string> = {}
      const tutApi = `${GTN_SITE}/api/topics/${topic}/tutorials/${m.slug}/tutorial.json`
      if (m.handsOn) urls.hands_on = tutApi
      if (m.slides) urls.slides = tutApi
      q.urls = urls
      return q
    })
    const out: Record<string, any> = { ...rawTopic }
    out.materials = materials
    out.editorial_board = (rawTopic.editorial_board || []).map((c: any) =>
      ctx.mapContributor(String(c)),
    )
    if (rawTopic.type !== undefined && rawTopic.editorial_board !== undefined) {
      topicsIndex[topic] = {
        name: rawTopic.name,
        title: rawTopic.title,
        summary: rawTopic.summary,
        url: `${GTN_SITE}/api/topics/${topic}.json`,
        editorial_board: out.editorial_board,
      }
    }
    setGenFile(map, `api/topics/${topic}.json`, pretty(out))
    // per-tutorial files (api.rb post_write L315-349)
    for (const m of topicMats) {
      const mappedContribs = allContribIdsFm(m.api).map((c) => ctx.mapContributor(c))
      if (m.handsOn) {
        const p: Record<string, any> = { ...m.api, contributors: mappedContribs }
        setGenFile(map, `api/topics/${topic}/tutorials/${m.slug}/tutorial.json`, compact(p))
      }
      if (m.slides) {
        const slidesUrl = `/topics/${topic}/tutorials/${m.slug}/slides.html`
        const overlay: Record<string, any> = {
          ...normalizeYamlValue({ ...m.sliFm }),
          url: slidesUrl,
          topic_name: topic,
          tutorial_name: m.slug,
          dir: m.dirRel,
          id: `${topic}/${m.slug}`,
          short_id: ctx.shortIdByUrl.get(slidesUrl) || (m.sliFm.short_id ? String(m.sliFm.short_id) : null),
          symlink: m.api.symlink ?? null,
        }
        const p: Record<string, any> = { ...m.api, ...overlay, contributors: mappedContribs }
        setGenFile(map, `api/topics/${topic}/tutorials/${m.slug}/slides.json`, compact(p))
      }
    }
  }
  setGenFile(map, 'api/topics.json', pretty(topicsIndex))
  // --- contributors / grants / organisations (api.rb L134-143) ---
  // Note the upstream bug faithfully: the per-id loop iterates the
  // contributors collection for every type prefix, and mapContributor
  // resolves each id by fetch priority regardless of collection.
  const collections: [string, Record<string, any>][] = [
    ['contributors', ctx.contributorsRaw],
    ['grants', ctx.grantsRaw],
    ['organisations', ctx.orgsRaw],
  ]
  for (const [type, coll] of collections) {
    const list = Object.keys(coll).map((id) => ctx.mapContributor(id))
    setGenFile(map, `api/${type}.json`, compact(list))
  }
  for (const [type] of collections) {
    for (const id of Object.keys(ctx.contributorsRaw)) {
      setGenFile(map, `api/${type}/${id}.json`, pretty(ctx.mapContributor(id)))
    }
  }
  // --- feedback (api.rb L129-132, L243) ---
  // metadata/feedback.csv + feedback2.yaml are generated in deploy CI
  // (bin/prepare_feedback.rb from a Google Sheet) and are not committed.
  // When absent: feedback.json is [] (old shape is an array; Jekyll
  // would have written null for missing data) and feedback2.json {}.
  const fb2: any = loadYamlTop(root, 'metadata/feedback2.yaml')
  if (fb2 && typeof fb2 === 'object') {
    setGenFile(map, 'api/feedback2.json', compact(fb2))
    try {
      setGenFile(map, 'api/feedback2.yaml', fs.readFileSync(path.join(root, 'metadata/feedback2.yaml'), 'utf8'))
    } catch {}
  } else {
    setGenFile(map, 'api/feedback2.json', '{}\n')
  }
  let feedbackRows: any[] | null = null
  try {
    const csvText = fs.readFileSync(path.join(root, 'metadata/feedback.csv'), 'utf8')
    feedbackRows = parseCsvGen(csvText)
  } catch {}
  if (!feedbackRows && fb2 && typeof fb2 === 'object') {
    feedbackRows = []
    let idx = 0
    for (const [topicId, byTut] of Object.entries<any>(fb2)) {
      for (const [tutId, entries] of Object.entries<any>(byTut || {})) {
        const tutTitle =
          ctx.data.tutorialTitles?.[`${topicId}/${tutId}`] || tutId
        const topicTitle = ctx.data.topics?.[topicId]?.title || topicId
        for (const e of entries || []) {
          const d = ymdOf(e?.date)
          feedbackRows.push({
            '': String(idx++),
            note: String(e?.rating ?? ''),
            pro: e?.pro ?? null,
            con: e?.con ?? null,
            anonymous: null,
            tutorial: tutTitle,
            topic: topicTitle,
            month: d.slice(0, 7),
            date: d,
          })
        }
      }
    }
  }
  setGenFile(map, 'api/feedback.json', pretty(feedbackRows || []))
  try {
    setGenFile(map, 'api/feedback.csv', fs.readFileSync(path.join(root, 'metadata/feedback.csv'), 'utf8'))
  } catch {}
  // --- top tools (api.rb L247) ---
  setGenFile(map, 'api/top-tools.json', pretty(topTools))
  // --- public server tools / toolcats / toolshed revisions ---
  // These datasets are fetched in CI (`make annotate`); when absent
  // Jekyll would have written `null` for nil site.data entries.
  setGenFile(map, 'api/psl.json', compact(ctx.inventory ?? null))
  if (ctx.inventory?.tools && typeof ctx.inventory.tools === 'object') {
    const servers = serversRawGen(ctx) || []
    for (const [tool, versionData] of Object.entries<any>(ctx.inventory.tools)) {
      const d: Record<string, any> = {}
      for (const [k, v] of Object.entries<any>(versionData || {})) {
        d[k] = (Array.isArray(v) ? v : []).map((i: any) => servers[Number(i)] ?? null)
      }
      setGenFile(map, `api/psl/${tool}.json`, compact(d))
    }
  }
  setGenFile(map, 'api/toolcats.json', compact(ctx.toolcats ?? null))
  setGenFile(map, 'api/toolshed-revisions.json', compact(ctx.toolshedRevisions ?? null))
  // --- swagger / version / configuration / bibliography / metrics ---
  // (api.rb L109-L118: configuration.json = site.config minus cached_*;
  // gtn.bib = cached_global_bib; metrics = Gtn::Metrics Prometheus text)
  try {
    setGenFile(map, 'api/swagger.json', fs.readFileSync(path.join(root, 'api/swagger.json'), 'utf8'))
  } catch {}
  let versionInfo: Record<string, any> = {}
  try {
    const head = execSync('git rev-parse HEAD', { cwd: root, timeout: 10000 }).toString().trim()
    let tags: string[] = []
    try {
      tags = execSync('git tag -l', { cwd: root, timeout: 10000 }).toString().trim().split('\n').filter(Boolean).sort()
    } catch {}
    const founding = '2015-06-29'
    const age = (Date.now() - Date.parse(founding + 'T00:00:00Z')) / (365.25 * 24 * 3600 * 1000)
    versionInfo = {
      git_revision: head || 'none',
      git_revision_short: (head || 'none').slice(0, 7),
      gtn_fork: process.env.GTN_FORK || 'galaxyproject',
      git_tags: tags,
      git_tags_recent: [...tags].reverse().slice(0, 3),
      age,
      founding_date: founding,
    }
    setGenFile(map, 'api/version.json', pretty(versionInfo))
  } catch {}
  try {
    // Jekyll site.config equivalent: _config.yml values win over the
    // Jekyll defaults subset below; Gtn::Git version keys are merged
    // into site.config upstream. Runtime cache keys upstream
    // (citation_cache, __rendered_notebook_cache, serving) are not
    // reproduced — they are Jekyll-internal state, not configuration.
    const cfgRaw: Record<string, any> = loadYamlTop(root, '_config.yml') || {}
    const configuration: Record<string, any> = {
      source: '.',
      destination: './_site',
      collections_dir: '',
      cache_dir: '.jekyll-cache',
      safe: false,
      markdown_ext: 'markdown,mkdown,mkdn,mkd,md',
      strict_front_matter: true,
      show_drafts: null,
      limit_posts: 0,
      future: false,
      unpublished: false,
      whitelist: [],
      lsi: false,
      excerpt_separator: '\n\n',
      incremental: false,
      detach: false,
      port: '4000',
      host: '127.0.0.1',
      show_dir_listing: false,
      paginate_path: '/page:num',
      permalink: 'date',
      timezone: null,
      quiet: false,
      verbose: false,
      defaults: [],
      collections: {
        posts: { output: true, permalink: '/:categories/:year/:month/:day/:title:output_ext' },
      },
      ...cfgRaw,
      kramdown: {
        entity_output: 'as_char',
        smart_quotes: 'lsquo,rsquo,ldquo,rdquo',
        hard_wrap: false,
        guess_lang: true,
        footnote_nr: 1,
        show_warnings: false,
        syntax_highlighter_opts: { default_lang: 'plaintext', guess_lang: true },
        ...(cfgRaw.kramdown && typeof cfgRaw.kramdown === 'object' ? cfgRaw.kramdown : {}),
      },
      liquid: {
        error_mode: 'warn',
        strict_filters: false,
        strict_variables: false,
        ...(cfgRaw.liquid && typeof cfgRaw.liquid === 'object' ? cfgRaw.liquid : {}),
      },
      ...versionInfo,
    }
    for (const k of Object.keys(configuration)) if (k.startsWith('cached_')) delete configuration[k]
    setGenFile(map, 'api/configuration.json', pretty(configuration))
  } catch {}
  try {
    // gtn.bib: upstream serializes the BibTeX::Bibliography built from
    // every *.bib under topics/faqs/learning-pathways/news (scholar.rb
    // discover_bib, with convert_latex). Raw concatenation preserves
    // every entry verbatim (formatting/latex conversion differ).
    const bibFiles = ['topics', 'faqs', 'learning-pathways', 'news'].flatMap((d) =>
      walkGenFiles(root, d, ['.bib']),
    )
    const bibText = bibFiles
      .map((f) => {
        try {
          const t = fs.readFileSync(path.join(root, f), 'utf8')
          return t.endsWith('\n') ? t : t + '\n'
        } catch {
          return ''
        }
      })
      .join('\n')
    setGenFile(map, 'api/gtn.bib', bibText)
  } catch {}
  try {
    setGenFile(map, 'api/metrics', buildMetricsTextGen(ctx, mats, topTools))
  } catch (e) {
    console.error('[gtn] api/metrics generation failed', e)
  }
  // --- videos index for dev (production videos.json is emitted by the
  // copy plugin's existing block; this matches its shape) ---
  const videos: { id: string; topic: string; title: string }[] = []
  for (const m of mats.all) {
    if (!(m.sliFm && (m.sliFm.video === true || m.sliFm.video === 'true'))) continue
    videos.push({
      id: `${m.topic}/tutorials/${m.slug}/slides`,
      topic: m.topicTitle,
      title: stripTagsTop(m.sliFm.title || m.title),
    })
  }
  setGenFile(map, 'api/videos.json', pretty(videos))
  // --- webfinger (jekyll-webfinger.rb): contributors with fediverse
  // fields. The scan drops these fields, so CONTRIBUTORS.yaml is read
  // directly (ctx.contributorsRaw). Upstream these files 404 on GitHub
  // Pages hosting (the `=`/`@` filename segments); emitted for parity.
  for (const [id, raw] of Object.entries<any>(ctx.contributorsRaw)) {
    const fedi = raw?.fediverse ? String(raw.fediverse) : ''
    if (!fedi) continue
    const flavor = raw?.fediverse_flavor ? String(raw.fediverse_flavor) : ''
    const subscribe_url =
      flavor === 'mastodon'
        ? `${fedi.replace(/\/@[a-z]*$/, '')}/authorize_interaction?uri={uri}`
        : `${fedi.replace(/\/[a-z]*$/, '')}/ostatus_subscribe?acct={uri}`
    const f2 = fedi.replace(/https:\/\/(.*)\/@?(.*)/, 'https://$1/users/$2')
    const profile = {
      subject: `acct:${id}@training.galaxyproject.org`,
      aliases: [f2],
      links: [
        { rel: 'http://webfinger.net/rel/profile-page', type: 'text/html', href: f2 },
        { rel: 'self', type: 'application/activity+json', href: f2 },
        {
          rel: 'self',
          type: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
          href: f2,
        },
        { rel: 'http://ostatus.org/schema/1.0/subscribe', template: subscribe_url },
      ],
    }
    setGenFile(map, `api/fedi/resource=acct:${id}@training.galaxyproject.org.json`, JSON.stringify(profile))
    setGenFile(map, `api/fedi/resource=acct:@${id}@training.galaxyproject.org.json`, JSON.stringify(profile))
  }
  return map
}

/* ---------------- feeds.rb: events + matrix + OPML ---------------- */
const FEED_PRIO = [
  'news', 'events', 'learning-pathways', 'tutorials', 'slides', 'recordings',
  'faqs', 'workflows', 'contributors', 'grants', 'organisations',
]
const FEED_ICON: Record<string, string> = {
  contributors: '🧑‍🏫', grants: '💰', organisations: '🏢', events: '📅',
  tutorials: '📚', slides: '🖼️', news: '📰', faqs: '❓', workflows: '🛠️',
  'learning-pathways': '🛤️', recordings: '🎥',
}
const FEED_TRACK = '?utm_source=matrix&utm_medium=newsbot&utm_campaign=matrix-news'
function trackGen(url: string): string {
  if (url.includes('utm_source=')) return url
  if (url.includes('#')) return url.replace('#', FEED_TRACK + '#')
  return url + FEED_TRACK
}
interface BucketItemGen {
  date: string
  group: string
  title: string
  url: string
  summary: string
  tags: string[]
  authors: string[]
  nonAuthors: string[]
  cats: string[]
  layout: string
}
function weekKeyGen(ymd: string): string {
  // %Y-%W (Monday-first, zero-padded week number)
  const d = new Date(`${ymd}T00:00:00Z`)
  const day = (d.getUTCDay() + 6) % 7 // Mon=0
  const thursday = new Date(d)
  thursday.setUTCDate(d.getUTCDate() - day + 3)
  const year = thursday.getUTCFullYear()
  const firstThu = new Date(Date.UTC(year, 0, 4))
  const fdow = (firstThu.getUTCDay() + 6) % 7
  firstThu.setUTCDate(4 - fdow + 3)
  const week = 1 + Math.round((thursday.getTime() - firstThu.getTime()) / (7 * 24 * 3600 * 1000))
  return `${year}-${String(week).padStart(2, '0')}`
}
function collapseEventDatePrettyGen(start: string, end: string): string {
  const s = start
  const e = end || start
  const pm = (x: string) => x.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const a = pm(s)
  const b = pm(e)
  if (!a || !b) return s
  const dash = ' – '
  const mon = (mm: string) => MONTHS_LONG_GEN[Number(mm) - 1]
  if (a[1] === b[1]) {
    if (a[2] === b[2]) {
      if (a[3] === b[3]) return `${mon(a[2])} ${Number(a[3])}, ${a[1]}`
      return `${mon(a[2])} ${Number(a[3])}${dash}${Number(b[3])}, ${a[1]}`
    }
    return `${mon(a[2])} ${Number(a[3])}${dash}${mon(b[2])} ${Number(b[3])}, ${a[1]}`
  }
  return `${mon(a[2])} ${Number(a[3])}, ${a[1]}${dash}${mon(b[2])} ${Number(b[3])}, ${b[1]}`
}
let widgetCssGenCache: string | null = null
function widgetCssGen(root: string): string {
  if (widgetCssGenCache !== null) return widgetCssGenCache
  try {
    const xslt = fs.readFileSync(path.join(root, 'feed-widget.xslt.xml'), 'utf8')
    widgetCssGenCache = xslt.match(/<style type="text\/css">([\s\S]*?)<\/style>/)?.[1] || ''
  } catch {
    widgetCssGenCache = ''
  }
  return widgetCssGenCache
}
function widgetHtmlGen(
  root: string,
  feedTitle: string,
  selfUrl: string,
  entries: { title: string; link: string; id: string; date: string; summary: string; tags: string[] }[],
): string {
  const css = widgetCssGen(root)
  const items = entries
    .map(
      (it) => `<div class="entry" data-has-link="true" id="${escXmlTop(it.id)}">
<h2><a target="_blank" href="${escXmlTop(it.link)}">${escXmlTop(it.title)}</a></h2>
<div class="meta"><time datetime="${escXmlTop(it.date)}">${escXmlTop(it.date)}</time></div>
<p class="summary">${escXmlTop(it.summary || '')}</p>
<small>Tags: ${it.tags.map(escXmlTop).join(', ')}</small>
<a target="_blank" class="cover" href="${escXmlTop(it.link)}"></a>
</div>`,
    )
    .join('\n')
  return `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"></meta>
<title>${escXmlTop(feedTitle)} • GTN News </title>
<link rel="icon" type="image/png" href="${escXmlTop(GTN_SITE)}/assets/images/GTN-60px.png"></link>
<link href="https://fonts.googleapis.com/css2?family=Recursive:slnt,wght,CASL,CRSV,MONO@-15..0,300..800,0..1,0..1,1&amp;display=swap" rel="stylesheet"/>
<style type="text/css">${css}</style>
</head>
<body>
<header><hgroup><h1><a class="head_link" target="_blank" href="${escXmlTop(GTN_SITE)}/">${escXmlTop(feedTitle)}</a></h1></hgroup></header>
<main>
${items}
</main>
<footer><a target="_blank" href="${escXmlTop(selfUrl)}">🔗</a> • <a target="_blank" href="https://spdx.org/licenses/CC-BY-4.0">CC-BY 4.0</a></footer>
<script data-domain="training.galaxyproject.org" src="https://plausible.galaxyproject.eu/js/plausible.js"></script>
</body>
</html>
`
}
function serialiseFeedGen(
  map: GenFileMap,
  root: string,
  feedPath: string,
  feedTitle: string,
  xmlBody: string,
  plainEntries: { title: string; link: string; id: string; date: string; summary: string; tags: string[] }[],
) {
  const selfUrl = `${GTN_SITE}/${feedPath}`
  const pi = (href: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xml" href="${href}"?>\n`
  setGenFile(map, feedPath, pi(`${GTN_SITE}/feed.xslt.xml`) + xmlBody)
  setGenFile(map, feedPath.replace(/\.xml$/, '.w.xml'), pi(`${GTN_SITE}/feed-widget.xslt.xml`) + xmlBody)
  setGenFile(
    map,
    feedPath.replace(/\.xml$/, '.w.html'),
    widgetHtmlGen(root, feedTitle, selfUrl, plainEntries),
  )
}
function buildBucketGen(ctx: GenCtx, mats: ReturnType<typeof buildMaterialsGen>): BucketItemGen[] {
  const items: BucketItemGen[] = []
  const today = new Date().toISOString().slice(0, 10)
  const push = (it: BucketItemGen) => {
    if (!it.date || it.date > today) return
    items.push(it)
  }
  const byOrcid = new Map<string, string>()
  for (const [id, raw] of Object.entries<any>(ctx.contributorsRaw)) {
    if (raw?.orcid) byOrcid.set(String(raw.orcid).replace(/^https:\/\/orcid\.org\//, ''), id)
  }
  for (const m of mats.all) {
    const dirRel = m.dirRel
    if (!m.draft) {
      if (m.handsOn) {
        push({
          date: pubOfGen(ctx, `${dirRel}/tutorial.md`),
          group: 'tutorials',
          title: stripTagsTop(m.tutFm.title || m.title),
          url: m.url,
          summary: summaryOfFm(m.tutFm, m.tutBody),
          tags: [m.topic, ...genIdsOf(m.tutFm.tags).map(String)],
          authors: authorsOfFm(m.tutFm),
          nonAuthors: nonAuthorsOfFm(m.tutFm),
          cats: contribCatsFm(m.tutFm),
          layout: String(m.tutFm.layout || 'tutorial_hands_on'),
        })
      }
      if (m.slides) {
        push({
          date: pubOfGen(ctx, `${dirRel}/slides.html`),
          group: 'slides',
          title: stripTagsTop(m.sliFm.title || m.title),
          url: `/${dirRel}/slides.html`,
          summary: summaryOfFm(m.sliFm, m.sliBody),
          tags: [m.topic, ...genIdsOf(m.tutFm.tags).map(String)],
          authors: authorsOfFm(m.sliFm),
          nonAuthors: nonAuthorsOfFm(m.sliFm),
          cats: contribCatsFm(m.sliFm),
          layout: String(m.sliFm.layout || 'tutorial_slides'),
        })
      }
      const pushRec = (rec: any, fmTitle: any, kind: 'tutorial' | 'slides') => {
        const d = ymdOf(rec?.date)
        const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
        // Anchor matches recordingsPageHtml (build generator), not the
        // Ruby bucket's always-`tutorial-recording-` prefix.
        push({
          date: d,
          group: 'recordings',
          title: `Recording of ${stripTagsTop(fmTitle || m.title)}`,
          url: `/${dirRel}/recordings/#${rtype.toLowerCase()}-recording-${slugifyGen(fmtLongGen(d))}`,
          summary: `A ${rec?.length ?? ''} long recording is now available.`,
          tags: [m.topic, ...genIdsOf(m.tutFm.tags).map(String)],
          authors: [...genIdsOf(rec?.speakers), ...genIdsOf(rec?.captions)],
          nonAuthors: [],
          cats: [...genIdsOf(rec?.speakers), ...genIdsOf(rec?.captions)].map(
            (a) => `contributions:authorship:${a}`,
          ),
          layout: '',
        })
      }
      for (const r of Array.isArray(m.tutFm.recordings) ? m.tutFm.recordings : []) pushRec(r, m.tutFm.title, 'tutorial')
      for (const r of Array.isArray(m.sliFm.recordings) ? m.sliFm.recordings : []) pushRec(r, m.sliFm.title, 'slides')
      for (const r of Array.isArray(m.tutFm.slide_recordings) ? m.tutFm.slide_recordings : []) pushRec(r, m.tutFm.title, 'slides')
    }
    // workflows: Dir.glob in Ruby, drafts included
    for (const wf of m.workflowInfos) {
      const auth: string[] = []
      for (const c of wf.info.creators || []) {
        const orcid = String(c?.identifier || '').replace(/^https:\/\/orcid\.org\//, '')
        auth.push((orcid && byOrcid.get(orcid)) || String(c?.name || ''))
      }
      const rel = `${dirRel}/workflows/${wf.file}`
      push({
        date: pubOfGen(ctx, rel),
        group: 'workflows',
        title: stripTagsTop(wf.info.wf?.name || wf.info.base),
        url: `/${rel.replace(/\.ga$/, '.html')}`,
        summary: wf.info.annotation ? stripTagsTop(wf.info.annotation) : '',
        tags: ['workflows', m.topic, ...genIdsOf(wf.info.tags).map(String)],
        authors: auth.filter(Boolean),
        nonAuthors: [],
        cats: auth.filter(Boolean).map((a) => `contributions:authorship:${a}`),
        layout: '',
      })
    }
  }
  // events
  for (const ev of ctx.data.eventsAll || []) {
    const rel = String(ev.url || '').replace(/^\//, '').replace(/\.html$/, '.md')
    const efm = readFmGen(ctx, rel).fm
    push({
      date: pubOfGen(ctx, rel),
      group: 'events',
      title: stripTagsTop(ev.title),
      url: ev.url,
      summary: ev.description ? stripTagsTop(ev.description) : '',
      tags: ['event', ...genIdsOf(efm.tags).map(String)],
      authors: authorsOfFm(efm),
      nonAuthors: nonAuthorsOfFm(efm),
      cats: contribCatsFm(efm),
      layout: String(efm.layout || 'event'),
    })
  }
  // news
  for (const n of ctx.data.newsAll || []) {
    push({
      date: ymdOf(n.date),
      group: 'news',
      title: stripTagsTop(n.title),
      url: String(n.url || ''),
      summary: n.excerpt || '',
      tags: ['news', ...genIdsOf(n.tags).map(String)],
      authors: (n.authors || []).map(String),
      nonAuthors: [],
      cats: (n.authors || []).map((a: any) => `contributions:authorship:${String(a)}`),
      layout: 'news',
    })
  }
  // faqs (non-symlink, layout faq, non-draft)
  const faqRels = new Set<string>()
  for (const rel of walkGenFiles(ctx.root, 'faqs', ['.md'], [], true)) faqRels.add(rel)
  for (const topic of mats.byTopic.keys()) {
    for (const rel of walkGenFiles(ctx.root, `topics/${topic}`, ['.md'], [], true))
      if (rel.includes('/faqs/')) faqRels.add(rel)
  }
  for (const rel of [...faqRels].sort()) {
    const pf = readFmGen(ctx, rel)
    if (String(pf.fm.layout || '') !== 'faq') continue
    if (pf.fm.draft === true || pf.fm.draft === 'true') continue
    if (/index\.md$/.test(rel) || /README\.md$/.test(rel)) continue
    const seg = rel.split('/')[1] || ''
    push({
      date: pubOfGen(ctx, rel),
      group: 'faqs',
      title: stripTagsTop(pf.fm.title || rel),
      url: '/' + rel.replace(/\.md$/, '.html'),
      summary: summaryOfFm(pf.fm, pf.body),
      tags: ['faqs', seg],
      authors: authorsOfFm(pf.fm),
      nonAuthors: nonAuthorsOfFm(pf.fm),
      cats: contribCatsFm(pf.fm),
      layout: 'faq',
    })
  }
  // learning pathways
  for (const p of ctx.data.pathways || []) {
    const rel = `learning-pathways/${p.name}.md`
    const pf = readFmGen(ctx, rel)
    if (String(pf.fm.layout || '') !== 'learning-pathway') continue
    push({
      date: pubOfGen(ctx, rel),
      group: 'learning-pathways',
      title: stripTagsTop(pf.fm.title || p.title || p.name),
      url: `/learning-pathways/${p.name}.html`,
      summary: pf.fm.description
        ? stripTagsTop(pf.fm.description)
        : stripTagsTop((p as any).description || ''),
      tags: ['learning-pathway', ...genIdsOf(pf.fm.tags || (p as any).tags).map(String)],
      authors: authorsOfFm(pf.fm),
      nonAuthors: nonAuthorsOfFm(pf.fm),
      cats: contribCatsFm(pf.fm),
      layout: 'learning-pathway',
    })
  }
  // contributors / grants / organisations by joined month
  const joinedItems = (
    coll: Record<string, any>,
    group: string,
    tag: string,
  ) => {
    for (const [id, raw] of Object.entries<any>(coll)) {
      const joined = raw?.joined ? ymdOf(String(raw.joined).slice(0, 7) + '-01') : ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(joined)) continue
      push({
        date: joined,
        group,
        title: `@${id}`,
        url: `/hall-of-fame/${id}/`,
        summary: `GTN Contributions from ${id}`,
        tags: [tag],
        authors: [],
        nonAuthors: [],
        cats: [],
        layout: '',
      })
    }
  }
  joinedItems(ctx.contributorsRaw, 'contributors', 'contributor')
  joinedItems(ctx.grantsRaw, 'grants', 'grant')
  joinedItems(ctx.orgsRaw, 'organisations', 'organisation')
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  items.reverse()
  return items
}
function feedHeaderGen(
  selfPath: string,
  alternatePath: string,
  title: string,
  subtitle: string,
  updated: string,
): string {
  const selfUrl = `${GTN_SITE}/${selfPath}`
  return `<feed xmlns="http://www.w3.org/2005/Atom">
  <generator uri="https://jekyllrb.com/">Jekyll</generator>
  <link href="${escXmlTop(selfUrl)}" rel="self"/>
  <link href="${escXmlTop(`${GTN_SITE}/${alternatePath}`)}" rel="alternate"/>
  <updated>${escXmlTop(updated)}</updated>
  <id>${escXmlTop(selfUrl)}</id>
  <title>${escXmlTop(title)}</title>
  <subtitle>${escXmlTop(subtitle)}</subtitle>
  <logo>${GTN_SITE}/assets/images/GTN-60px.png</logo>
`
}
function nowRfcGen(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00')
}
function matrixDigestGen(
  ctx: GenCtx,
  bucket: BucketItemGen[],
  groupBy: 'day' | 'week' | 'month',
  filterTopic?: string,
): { xml: string; title: string; plain: any[] } {
  void ctx
  const today = new Date().toISOString().slice(0, 10)
  let mats = filterTopic ? bucket.filter((x) => x.tags.includes(filterTopic)) : [...bucket]
  mats = mats.filter((x) => {
    if (groupBy === 'day') return x.date !== today
    if (groupBy === 'week') return weekKeyGen(x.date) !== weekKeyGen(today)
    return x.date.slice(0, 7) !== today.slice(0, 7)
  })
  const groups = new Map<string, BucketItemGen[]>()
  for (const it of mats) {
    const key =
      groupBy === 'day' ? it.date : groupBy === 'week' ? weekKeyGen(it.date) : it.date.slice(0, 7)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(it)
  }
  const lookup = { day: 'Daily', week: 'Weekly', month: 'Monthly' } as const
  const filterTitle = filterTopic
    ? filterTopic.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())
    : null
  const title = [filterTitle, `${lookup[groupBy]} Updates`].filter(Boolean).join(' — ')
  const path = `feeds/${filterTopic ? `${filterTopic}-` : 'matrix-'}${groupBy}.xml`
  const plain: any[] = []
  const entries: string[] = []
  for (const parts of groups.values()) {
    const dates = parts.map((p) => p.date).sort()
    const bucketDate = dates[0]
    const titleDate =
      groupBy === 'day'
        ? `${MONTHS_LONG_GEN[Number(bucketDate.slice(5, 7)) - 1]} ${bucketDate.slice(8, 10)}, ${bucketDate.slice(0, 4)}`
        : groupBy === 'week'
          ? `W${weekKeyGen(bucketDate).slice(5)}, ${bucketDate.slice(0, 4)}`
          : `${MONTHS_LONG_GEN[Number(bucketDate.slice(5, 7)) - 1]} ${bucketDate.slice(0, 4)}`
    const byType = new Map<string, BucketItemGen[]>()
    for (const p of parts) {
      if (!byType.has(p.group)) byType.set(p.group, [])
      byType.get(p.group)!.push(p)
    }
    const typeKeys = [...byType.keys()].sort(
      (a, b) => (FEED_PRIO.indexOf(a) < 0 ? 99 : FEED_PRIO.indexOf(a)) - (FEED_PRIO.indexOf(b) < 0 ? 99 : FEED_PRIO.indexOf(b)),
    )
    let contentInner = ''
    const plainParts: string[] = []
    for (const type of typeKeys) {
      const itemsT = byType.get(type)!
      if (!itemsT.length) continue
      const heading = `${FEED_ICON[type] || ''} ${type.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())}`
      let lis = ''
      for (const it of itemsT) {
        const href = trackGen(GTN_SITE + it.url)
        const text = it.title + (groupBy !== 'day' ? ` (${fmtLongGen(it.date)})` : '')
        lis += `          <li>
            <a href="${escXmlTop(href)}">${escXmlTop(text)}</a>
          </li>
`
        plainParts.push(it.title)
      }
      contentInner += `        <h4>${escXmlTop(heading)}</h4>
        <ul>
${lis}        </ul>
`
    }
    const id = `${GTN_SITE}/${groupBy}/${bucketDate}`
    entries.push(`  <entry>
    <title>${escXmlTop(titleDate)}</title>
    <id>${escXmlTop(id)}</id>
    <published>${rfc3339Gen(dates[0])}</published>
    <updated>${rfc3339Gen(dates.at(-1)!)}</updated>
    <content type="xhtml">
      <div xmlns="http://www.w3.org/1999/xhtml">
${contentInner}      </div>
    </content>
    <author>
      <name>GTN</name>
      <uri>${GTN_SITE}/hall-of-fame/</uri>
      <email>galaxytrainingnetwork@gmail.com</email>
    </author>
  </entry>`)
    plain.push({
      title: titleDate,
      link: id,
      id,
      date: rfc3339Gen(bucketDate),
      summary: plainParts.join('; '),
      tags: [],
    })
  }
  const xml =
    feedHeaderGen(
      path,
      '',
      title,
      'The latest events, tutorials, slides, blog posts, FAQs, workflows, learning paths, recordings, and contributors in the GTN.',
      nowRfcGen(),
    ) + entries.join('\n') + '\n</feed>\n'
  return { xml, title, plain }
}
function matrixItemizedGen(
  ctx: GenCtx,
  bucket: BucketItemGen[],
  groupBy: 'day' | null,
  filterTopic?: string,
): { xml: string; title: string; plain: any[] } {
  const today = new Date().toISOString().slice(0, 10)
  let mats = filterTopic ? bucket.filter((x) => x.tags.includes(filterTopic)) : [...bucket]
  if (groupBy === 'day') mats = mats.filter((x) => x.date !== today)
  const lookup: Record<string, string> = { day: 'Daily', week: 'Weekly', month: 'Monthly', all: 'All' } as any
  const filterTitle = filterTopic
    ? filterTopic.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())
    : null
  const title = ['GTN', filterTitle, lookup[groupBy || 'all'], 'Updates'].filter(Boolean).join(' ')
  const path = `feeds/${filterTopic ? `${filterTopic}-` : 'matrix-'}${groupBy ? `${groupBy}.i` : 'all.i'}.xml`
  // buckets: group_by nil in Ruby gives each item its own bucket
  const buckets = new Map<string, BucketItemGen[]>()
  for (const it of mats) {
    const key = groupBy === 'day' ? it.date : `${it.date}|${buckets.size}`
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(it)
  }
  const plain: any[] = []
  const entries: string[] = []
  for (const parts of buckets.values()) {
    const dates = parts.map((p) => p.date).sort()
    const bucketDate = dates[0]
    const published =
      groupBy === 'day' ? `${bucketDate}T14:24:00+00:00` : rfc3339Gen(bucketDate)
    const byType = new Map<string, BucketItemGen[]>()
    for (const p of parts) {
      if (!byType.has(p.group)) byType.set(p.group, [])
      byType.get(p.group)!.push(p)
    }
    const typeKeys = [...byType.keys()].sort(
      (a, b) => (FEED_PRIO.indexOf(a) < 0 ? 99 : FEED_PRIO.indexOf(a)) - (FEED_PRIO.indexOf(b) < 0 ? 99 : FEED_PRIO.indexOf(b)),
    )
    for (const type of typeKeys) {
      for (const it of byType.get(type)!) {
        const href = `${GTN_SITE}${it.url}`
        const prefixRaw = type
          .replace(/s$/, '')
          .replace(/-/g, ' ')
          .replace(/^./, (c) => c.toUpperCase())
          .replace(/Faq$/, 'FAQ')
          .replace(/New$/, 'Post')
        const entryTitle = `${FEED_ICON[it.group] || ''} New ${prefixRaw}: ${it.title}`
        const catLines = [...new Set(it.tags)].map(
          (t) => `    <category term="${escXmlTop(t)}"/>`,
        )
        const person = (id: string, tag: string) => {
          const uri = id.includes(' ')
            ? ''
            : `\n      <${tag === 'author' ? 'uri' : 'uri'}>${GTN_SITE}/hall-of-fame/${escXmlTop(id)}/</${tag === 'author' ? 'uri' : 'uri'}>`
          return `    <${tag}>\n      <name>${escXmlTop(id.includes(' ') ? id : stripTagsTop(id))}</name>${uri}\n    </${tag}>`
        }
        // author names via fetch_name are applied by caller-provided
        // ids only in bucket items; names resolved in entries below
        void person
        entries.push('')
        plain.push({
          title: entryTitle,
          link: trackGen(href),
          id: href,
          date: published,
          summary: it.summary || '',
          tags: [...new Set(it.tags)],
        })
        ;(entries as any).__items = (entries as any).__items || []
        ;(entries as any).__items.push({ it, entryTitle, href, published, catLines })
      }
    }
  }
  const itemsArr: any[] = (entries as any).__items || []
  const entryXmls = itemsArr.map(({ it, entryTitle, href, published, catLines }: any) => {
    const authorBlock = (ids: string[], tag: string) =>
      ids
        .map((id) => {
          const uri = id.includes(' ')
            ? ''
            : `\n      <uri>${GTN_SITE}/hall-of-fame/${escXmlTop(id)}/</uri>`
          return `    <${tag}>\n      <name>${escXmlTop(ctx.nameOf(id))}</name>${uri}\n    </${tag}>`
        })
        .join('\n')
    let authorsXml = authorBlock(it.authors, 'author')
    if (!it.authors.length) {
      authorsXml = `    <author>
      <name>GTN</name>
      <uri>${GTN_SITE}/hall-of-fame/</uri>
      <email>galaxytrainingnetwork@gmail.com</email>
    </author>`
    }
    const contribsXml = authorBlock(it.nonAuthors, 'contributor')
    const contribCats = (it.cats || []).map(
      (c: string) => `    <category term="${escXmlTop(c)}"/>`,
    )
    return `  <entry>
    <published>${escXmlTop(published)}</published>
    <updated>${escXmlTop(published)}</updated>
    <id>${escXmlTop(href)}</id>
    <link href="${escXmlTop(trackGen(href))}"/>
${catLines.join('\n')}
    <category term="new ${escXmlTop(it.layout || '')}"/>
    <summary>${escXmlTop(it.summary || '')}</summary>
    <title>${escXmlTop(entryTitle)}</title>
${authorsXml}
${contribsXml}
${contribCats.join('\n')}
  </entry>`
  })
  const xml =
    feedHeaderGen(
      path,
      '',
      title,
      'The latest events, tutorials, slides, blog posts, FAQs, workflows, and contributors in the GTN.',
      nowRfcGen(),
    ) + entryXmls.join('\n') + '\n</feed>\n'
  return { xml, title, plain }
}
function buildFeedsGen(
  ctx: GenCtx,
  bucket: BucketItemGen[],
  topics: string[],
): GenFileMap {
  const map: GenFileMap = new Map()
  const { root } = ctx
  // events feed (feeds.rb generate_event_feeds)
  const evEntries: { xml: string; plain: any }[] = []
  const evList: any[] = []
  for (const ev of ctx.data.eventsAll || []) {
    const rel = String(ev.url || '').replace(/^\//, '').replace(/\.html$/, '.md')
    const efm = readFmGen(ctx, rel).fm
    if (efm.draft === true || efm.draft === 'true') continue
    if (efm.event_over === true) continue
    evList.push({ ev, efm, rel, pub: pubOfGen(ctx, rel) })
  }
  evList.sort((a, b) => (a.pub < b.pub ? -1 : a.pub > b.pub ? 1 : 0))
  evList.reverse()
  const evUpdated = evList.length ? rfc3339Gen(evList.map((x) => x.pub).filter(Boolean).sort().at(-1)!) : nowRfcGen()
  for (const { ev, efm, pub } of evList) {
    const link = `${GTN_SITE}${ev.url}`
    const pubDate = pub ? rfc3339Gen(pub) : nowRfcGen()
    const start = ymdOf(efm.date_start || ev.dateStart)
    const end = ymdOf(efm.date_end || ev.dateEnd || start)
    const pdate = collapseEventDatePrettyGen(start, end)
    const cats: string[] = [
      `starts:${rfc3339Gen(start)}`,
      `ends:${rfc3339Gen(end)}`,
      `days:${efm.duration ?? ''}`,
    ]
    let extLink = ''
    if (efm.external && typeof efm.external === 'string') extLink = `\n    <link href="${escXmlTop(efm.external)}"/>`
    const geo = efm.location?.geo
    const geoXml =
      geo && geo.lat !== undefined && geo.lon !== undefined
        ? `\n    <georss>point</georss>`
        : ''
    const geoPoint =
      geo && geo.lat !== undefined && geo.lon !== undefined
        ? `\n    <georss>${escXmlTop(`${geo.lat} ${geo.lon}`)}</georss>`
        : ''
    void geoXml
    const authorXml = (ids: string[], tag: string, withEmail: boolean) =>
      ids
        .map((id) => {
          const email =
            withEmail && efm.contact_email ? `\n      <email>${escXmlTop(efm.contact_email)}</email>` : ''
          const uri = id.includes(' ')
            ? ''
            : `\n      <uri>${GTN_SITE}/hall-of-fame/${escXmlTop(id)}/</uri>`
          return `    <${tag}>\n      <name>${escXmlTop(ctx.nameOf(id))}</name>${uri}${email}\n    </${tag}>`
        })
        .join('\n')
    const organisers = genIdsOf(efm.contributions?.organisers)
    const instructors = genIdsOf(efm.contributions?.instructors)
    const contribCats: string[] = []
    if (efm.contributions)
      for (const [role, ids] of Object.entries<any>(efm.contributions))
        for (const id of genIdsOf(ids)) contribCats.push(`contributions:${role}:${id}`)
    const entryXml = `  <entry>
    <title>${escXmlTop(`[${pdate}] ${stripTagsTop(ev.title)}`)}</title>
    <link href="${escXmlTop(link)}"/>${extLink}
    <id>${escXmlTop(link)}</id>
    <published>${escXmlTop(pubDate)}</published>
    <updated>${escXmlTop(pubDate)}</updated>
${cats.map((c) => `    <category term="${escXmlTop(c)}"/>`).join('\n')}
    <category term="new ${escXmlTop(String(efm.layout || 'event'))}"/>
    <summary>${escXmlTop(efm.description ? String(efm.description) : '')}</summary>${geoPoint}
${authorXml(organisers, 'author', true)}
${authorXml(instructors, 'contributor', false)}
${contribCats.map((c) => `    <category term="${escXmlTop(c)}"/>`).join('\n')}
  </entry>`
    evEntries.push({
      xml: entryXml,
      plain: {
        title: `[${pdate}] ${stripTagsTop(ev.title)}`,
        link,
        id: link,
        date: pubDate,
        summary: efm.description ? stripTagsTop(String(efm.description)) : '',
        tags: cats,
      },
    })
  }
  const evXml =
    feedHeaderGen('events/feed.xml', 'events/', 'Events', 'Events in the Inter-Galactic Network', evUpdated) +
    evEntries.map((e) => e.xml).join('\n') +
    '\n</feed>\n'
  serialiseFeedGen(map, root, 'events/feed.xml', 'Events', evXml, evEntries.map((e) => e.plain))
  // matrix digest + itemized, global and per-topic (feeds.rb post_write)
  for (const gb of ['day', 'week', 'month'] as const) {
    const d = matrixDigestGen(ctx, bucket, gb)
    serialiseFeedGen(map, root, `feeds/matrix-${gb}.xml`, d.title, d.xml, d.plain)
  }
  for (const gb of [null, 'day'] as const) {
    const d = matrixItemizedGen(ctx, bucket, gb)
    const fname = gb === null ? 'feeds/matrix-all.i.xml' : `feeds/matrix-${gb}.i.xml`
    serialiseFeedGen(map, root, fname, d.title, d.xml, d.plain)
  }
  for (const topic of topics) {
    const d = matrixDigestGen(ctx, bucket, 'month', topic)
    serialiseFeedGen(map, root, `feeds/${topic}-month.xml`, d.title, d.xml, d.plain)
    const di = matrixItemizedGen(ctx, bucket, null, topic)
    serialiseFeedGen(map, root, `feeds/${topic}-all.i.xml`, di.title, di.xml, di.plain)
  }
  // OPML (feeds.rb generate_opml + post_write opml hash, including the
  // upstream URL bugs: /topic/feed.xml singular and matrix-daily etc.)
  const now = nowRfcGen()
  const outline = (text: string, url: string) =>
    `      <outline text="${escXmlTop(text)}" type="rss" version="RSS" xmlUrl="${escXmlTop(url)}" htmlUrl="${escXmlTop(url)}"/>`
  const groups: [string, [string, string][]][] = [
    ['GTN Events', [['Events', `${GTN_SITE}/events/feed.xml`]]],
    [
      'GTN Topics',
      topics.map((t) => [`${t} all changes`, `${GTN_SITE}/topic/feed.xml`] as [string, string]),
    ],
    [
      'GTN Topics - Digests',
      topics.map(
        (t) => [`${t} monthly changes`, `${GTN_SITE}/feeds/${t}-month.xml`] as [string, string],
      ),
    ],
    [
      'GTN Digests',
      [
        ['GTN Firehose', `${GTN_SITE}/feeds/matrix.i.xml`],
        ['GTN daily changes', `${GTN_SITE}/feeds/matrix-daily.xml`],
        ['GTN daily changes (itemized, one change per entry)', `${GTN_SITE}/feeds/matrix-daily.i.xml`],
        ['GTN weekly changes', `${GTN_SITE}/feeds/matrix-weekly.xml`],
        ['GTN monthly changes', `${GTN_SITE}/feeds/matrix-monthly.xml`],
      ],
    ],
  ]
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>Galaxy Training Network</title>
    <dateCreated>${now}</dateCreated>
    <dateModified>${now}</dateModified>
    <ownerEmail>galaxytrainingnetwork@gmail.com</ownerEmail>
  </head>
  <body>
${groups
  .map(
    ([g, items]) =>
      `    <outline text="${escXmlTop(g)}">\n${items.map(([t, u]) => outline(t, u)).join('\n')}\n    </outline>`,
  )
  .join('\n')}
  </body>
</opml>
`
  setGenFile(map, 'feeds/gtn.opml', opml)
  return map
}

/* ------------- by-tool, shortlinks, social, search, raw pages ------------- */
function buildByToolFilesGen(ctx: GenCtx, topTools: Record<string, any>): GenFileMap {
  const map: GenFileMap = new Map()
  const metaFor = (toolId: string) => (ctx.toolMeta && typeof ctx.toolMeta === 'object' ? ctx.toolMeta[toolId] : null)
  for (const [tool, data] of Object.entries<any>(topTools)) {
    if (tool.includes('{{')) continue
    // ordered_tool_ids (hooks.rb): fake 0.0.0 for bare ids, sort by
    // Gem::Version(fix_version(v)), then reverse for display.
    const ordered = (data.tool_id as [string, string][])
      .map((x) => (x[0] === x[1] ? ([x[0], '0.0.0'] as [string, string]) : x))
      .filter((x) => x[0] !== x[1])
      .sort((a, b) => cmpVersionGen(a[1], b[1]))
    const observed = [...ordered].reverse()
    const latest =
      ordered.length && ordered[ordered.length - 1][0]
        ? ordered[ordered.length - 1][0]
        : (data.tool_id?.[0]?.[0] ?? tool)
    const meta = metaFor(latest) || metaFor(tool)
    const displayName = meta?.name ? String(meta.name) : tool.split('/').at(-1) || tool
    const displayDesc = meta?.desc ? String(meta.desc) : ''
    const tsInfo = Array.isArray(ctx.toolshedRevisions?.[latest]) ? ctx.toolshedRevisions[latest] : null
    const links: string[] = []
    if (meta?.['bio.tools'])
      links.push(
        `<li><a href="https://bio.tools/${escXmlTop(meta['bio.tools'])}">bio.tools: ${escXmlTop(meta['bio.tools_name'] || meta['bio.tools'])}</a></li>`,
      )
    if (tsInfo)
      links.push(
        `<li><a href="https://toolshed.g2.bx.psu.edu/view/${escXmlTop(tsInfo[0])}/${escXmlTop(tsInfo[1])}/${escXmlTop(tsInfo[2])}">Galaxy ToolShed Repository</a></li>`,
      )
    const edamSection = (key: string, heading: string) => {
      const terms: string[] = Array.isArray(meta?.[key]) ? meta[key].map(String) : []
      if (!terms.length) return ''
      return `<h3>${heading}</h3><ul>${terms
        .map(
          (t) =>
            `<li><a href="https://www.ebi.ac.uk/ols4/ontologies/edam/classes/http%253A%252F%252Fedamontology.org%252F${escXmlTop(t)}">${escXmlTop(t)}</a></li>`,
        )
        .join('')}</ul>`
    }
    const observedHtml = observed
      .map(([tid, ver]) => {
        let serversHtml = ''
        if (ctx.inventory) {
          const sup = calcSupportedGen(ctx, [ver === '0.0.0' && tid === toolVersionGen(tid) && tid.split('/').length <= 5 ? tid : `${tid}/${ver}`])
          const exact = (sup.exact || []).map(
            (s: any) =>
              `<li><a href="${escXmlTop(s.url)}?tool_id=${escXmlTop(tid)}&amp;version=${escXmlTop(ver)}">${escXmlTop(s.name)}${s.usegalaxy ? ' <abbr title="This is a UseGalaxy.* server which meets minimum requirements for a public Galaxy">⭐️</abbr>' : ''}</a></li>`,
          )
          serversHtml = `<ul>${exact.join('')}</ul>`
        }
        return `<details><summary>${escXmlTop(ver)}</summary>${serversHtml}</details>`
      })
      .join('\n')
    const tutRows = (data.tutorials as any[])
      .map(
        ([_id, title, topicTitle, url]) =>
          `<li>${escXmlTop(topicTitle)} / <a href="${GTN_SITE}${escXmlTop(url)}">${escXmlTop(stripTagsTop(title))}</a></li>`,
      )
      .join('\n')
    const body = `<section>
<hgroup><h1>${escXmlTop(displayName)}${displayDesc ? `: ${escXmlTop(displayDesc)}` : ''}</h1><pre>${escXmlTop(latest)}</pre></hgroup>
<div class="row"><div class="col-md-3">
<h2>Metadata</h2>
<h3>Links</h3>
<ul>${links.join('')}</ul>
${edamSection('edam_operations', 'EDAM Operations')}
${edamSection('edam_topics', 'EDAM Topics')}
<h3>Observed Tool Versions</h3>
<p>Within GTN tutorials</p>
${observedHtml}
</div>
<div class="col-md-9"><h2>Relevant Tutorials</h2><ul>
${tutRows}
</ul></div></div>
</section>`
    const html = minimalShellTop(
      `${displayName} / By Tool / Galaxy Training`,
      body,
      '',
      { path: `/by-tool/${tool.replace(/%20/g, ' ')}.html` },
    )
    setGenFile(map, `by-tool/${tool.replace(/%20/g, ' ')}.html`, html)
    // Previous (shorter) id page: hooks.rb emits a second full by_tool
    // page (not a redirect) at owner/toolname.
    if (tool.includes('/')) {
      const parts = tool.split('/')
      const previousId = `${parts[0]}/${parts[2]}`
      if (previousId !== tool) {
        const prevHtml = minimalShellTop(
          `${displayName} / By Tool / Galaxy Training`,
          body,
          '',
          { path: `/by-tool/${previousId}.html` },
        )
        setGenFile(map, `by-tool/${previousId}.html`, prevHtml)
      }
    }
  }
  return map
}

const SHORTLINK_TEMPLATE = `<!DOCTYPE html>
<html lang="en-US">
  <meta charset="utf-8">
  <title>Redirecting&hellip;</title>
  <link rel="canonical" href="REDIRECT_URL">
  <script>location="REDIRECT_URL"</script>
  <meta http-equiv="refresh" content="0; url=REDIRECT_URL">
  <meta name="robots" content="noindex">
  <h1>Redirecting&hellip;</h1>
  <a href="REDIRECT_URL">Click here if you are not redirected.</a>
</html>
`
function buildShortlinksGen(ctx: GenCtx): GenFileMap {
  const map: GenFileMap = new Map()
  // Emit every mapping even in subset builds: redirects are cheap
  // and ids like short/T00001.html must exist in any artifact.
  const emit = (file: string, target: string) => {
    const dest = String(target).startsWith('http')
      ? String(target)
      : `/training-material${String(target).startsWith('/') ? '' : '/'}${target}`
    setGenFile(map, file, SHORTLINK_TEMPLATE.split('REDIRECT_URL').join(dest.replace(/"/g, '%22')))
  }
  for (const [id, target] of Object.entries<string>(ctx.shortlinks.id)) {
    emit(`short/${id}.html`, String(target))
  }
  for (const [name, target] of Object.entries<string>(ctx.shortlinks.name)) {
    emit(`short/${name}.html`, String(target))
  }
  return map
}

function buildSocialGen(ctx: GenCtx, mats: ReturnType<typeof buildMaterialsGen>): GenFileMap {
  const map: GenFileMap = new Map()
  const { root } = ctx
  const meta: Record<string, number> = {}
  const templates = new Map<string, string>()
  const tplOf = (name: string): string | null => {
    if (!templates.has(name)) {
      try {
        templates.set(name, fs.readFileSync(path.join(root, `assets/branding/social/${name}.svg`), 'utf8'))
      } catch {
        templates.set(name, '')
      }
    }
    return templates.get(name) || null
  }
  const epochFor = (rels: string[]): number => {
    const epochs = rels.map((r) => epochOfYmd(modOfGen(ctx, r)) || epochOfYmd(pubOfGen(ctx, r))).filter(Boolean)
    return epochs.length ? Math.max(...epochs) : 0
  }
  const emitCard = (opts: {
    template: string
    url: string
    title: string
    authors: string[]
    shortId?: string | null
    modEpoch: number
    genericTopicName: string
    specific?: (tpl: string) => string
  }) => {
    const base = tplOf(opts.template)
    if (!base) return
    let tpl = opts.specific ? opts.specific(base) : base
    tpl = tpl.split('TOPIC_NAME').join(opts.genericTopicName)
    tpl = tpl.replace(/gxy\.io\/GTN:....../g, `gxy.io/GTN:${opts.shortId || ''}`)
    tpl = tpl.split('TITLE2TITLE2').join('').split('TITLE3TITLE3').join('').split('TITLE4TITLE4').join('')
    tpl = tpl
      .split('TITLE1TITLE1')
      .join(escXmlTop(String(opts.title || '').replace(/_/g, ' ')))
    const a = opts.authors
    tpl = tpl.split('AUTHOR1').join(a.length > 0 ? escXmlTop(a[0]) : '')
    tpl = tpl.split('AUTHOR2').join(a.length > 1 ? escXmlTop(a[1]) : '')
    tpl = tpl.split('AUTHOR3').join(a.length > 2 ? escXmlTop(a[2]) : '')
    tpl = tpl.split('AUTHOR4').join(a.length > 4 ? 'et al.' : a.length > 3 ? escXmlTop(a[3]) : '')
    const svgPath = opts.url.endsWith('.html') ? opts.url.slice(0, -5) + '.svg' : `${opts.url}index.svg`
    setGenFile(map, svgPath.replace(/^\//, ''), tpl)
    meta[svgPath] = opts.modEpoch
  }
  const genericTopicForUrl = (url: string): string => {
    const parts = url.split('/')
    const i = parts.indexOf('topics')
    if (i < 0) return ''
    const tid = parts[i + 1]
    return String(ctx.data.topics?.[tid]?.title || tid || '').toUpperCase()
  }
  const authorNames = (ids: string[]): string[] => ids.map((id) => ctx.nameOf(id))
  // topics
  for (const topic of [...mats.byTopic.keys()].sort()) {
    const topicMeta = ctx.data.topics?.[topic]
    const fm = readFmGen(ctx, `topics/${topic}/index.md`).fm
    if (String(fm.layout || '') !== 'topic') continue
    emitCard({
      template: 'topic',
      url: `/topics/${topic}/`,
      title: String(topicMeta?.title || topic),
      authors: authorNames(genIdsOf(topicMeta?.editorial_board)),
      shortId: ctx.shortIdByUrl.get(`/topics/${topic}/`) || null,
      modEpoch: epochFor([
        `topics/${topic}/index.md`,
        `topics/${topic}/metadata.yaml`,
        `metadata/${topic}.yaml`,
      ]),
      genericTopicName: genericTopicForUrl(`/topics/${topic}/`),
      specific: (t) => t.split('TOPIC_NAME').join('Topic'),
    })
  }
  // tutorials / slides / recordings / workflows
  for (const m of mats.all) {
    const tutUrl = `/${m.dirRel}/tutorial.html`
    if (m.handsOn && String(m.tutFm.layout || '') === 'tutorial_hands_on') {
      emitCard({
        template: 'tutorial',
        url: tutUrl,
        title: String(m.tutFm.title || m.title),
        authors: authorNames(authorsOfFm(m.tutFm)),
        shortId: ctx.shortIdByUrl.get(tutUrl) || (m.tutFm.short_id ? String(m.tutFm.short_id) : null),
        modEpoch: epochFor([`${m.dirRel}/tutorial.md`]),
        genericTopicName: genericTopicForUrl(tutUrl),
      })
    }
    const sliLayout = String(m.sliFm.layout || '')
    if (m.slides && (sliLayout === 'tutorial_slides' || sliLayout === 'introduction_slides')) {
      const sliUrl = `/${m.dirRel}/slides.html`
      emitCard({
        template: 'slides',
        url: sliUrl,
        title: String(m.sliFm.title || m.title),
        authors: authorNames(authorsOfFm(m.sliFm)),
        shortId: ctx.shortIdByUrl.get(sliUrl) || (m.sliFm.short_id ? String(m.sliFm.short_id) : null),
        modEpoch: epochFor([`${m.dirRel}/slides.html`]),
        genericTopicName: genericTopicForUrl(sliUrl),
      })
    }
    // recordings (generator-recordings emits for every material)
    {
      const recUrl = `/${m.dirRel}/recordings/`
      const chosenRecs = Array.isArray(m.chosenFm.recordings) ? [...m.chosenFm.recordings].reverse() : []
      const ids: string[] = []
      for (const r of chosenRecs)
        for (const id of [...genIdsOf(r?.speakers), ...genIdsOf(r?.captioners)])
          if (!ids.includes(id)) ids.push(id)
      emitCard({
        template: 'recording',
        url: recUrl,
        title: `Recordings for ${stripTagsTop(m.chosenFm.title || m.title)}`,
        authors: authorNames(ids),
        shortId: ctx.shortIdByUrl.get(recUrl) || null,
        modEpoch: epochFor([m.handsOn ? `${m.dirRel}/tutorial.md` : `${m.dirRel}/slides.html`]),
        genericTopicName: genericTopicForUrl(recUrl),
      })
    }
    for (const wf of m.workflowInfos) {
      const wfUrl = `/${m.dirRel}/workflows/${wf.info.base}.html`
      // workflow pages use the .ga basename (not the slugified wfname)
      const realUrl = `/${wf.info.rel.replace(/\.ga$/, '.html')}`
      let modEpoch = 0
      try {
        modEpoch = Math.floor(fs.statSync(path.join(root, wf.info.rel)).mtimeMs / 1000)
      } catch {}
      emitCard({
        template: 'workflow',
        url: realUrl,
        title: String(wf.info.wf?.name || wf.info.base),
        authors: (wf.info.creators || []).map((c: any) => String(c?.name || '')).filter(Boolean),
        shortId: ctx.shortIdByUrl.get(realUrl) || null,
        modEpoch,
        genericTopicName: genericTopicForUrl(realUrl),
        specific: (t) => t.split('TOPIC_NAME').join(String(m.topicTitle).toUpperCase()),
      })
      void wfUrl
    }
  }
  // faqs
  const faqRels = new Set<string>()
  for (const rel of walkGenFiles(root, 'faqs', ['.md'])) faqRels.add(rel)
  for (const topic of mats.byTopic.keys()) {
    for (const rel of walkGenFiles(root, `topics/${topic}`, ['.md']))
      if (rel.includes('/faqs/')) faqRels.add(rel)
  }
  for (const rel of [...faqRels].sort()) {
    const pf = readFmGen(ctx, rel)
    if (String(pf.fm.layout || '') !== 'faq') continue
    if (pf.fm.draft === true || pf.fm.draft === 'true') continue
    const url = '/' + rel.replace(/\.md$/, '.html')
    emitCard({
      template: 'faq',
      url,
      title: String(pf.fm.title || rel),
      authors: authorNames(authorsOfFm(pf.fm)),
      shortId: ctx.shortIdByUrl.get(url) || (pf.fm.short_id ? String(pf.fm.short_id) : null),
      modEpoch: epochFor([rel]),
      genericTopicName: genericTopicForUrl(url),
      specific: (t) => {
        if (url.includes('faqs/gtn')) return t.split('TOPIC_NAME').join('GTN FAQ')
        if (url.includes('faqs/galaxy')) return t.split('TOPIC_NAME').join('Galaxy FAQ')
        return t
      },
    })
  }
  // events (layout event only; event-external falls through Ruby's
  // case and is skipped, as are news posts — no news/default branch)
  for (const ev of ctx.data.eventsAll || []) {
    const rel = String(ev.url || '').replace(/^\//, '').replace(/\.html$/, '.md')
    const efm = readFmGen(ctx, rel).fm
    if (String(efm.layout || '') !== 'event') continue
    emitCard({
      template: 'event',
      url: ev.url,
      title: String(efm.title || ev.title),
      authors: authorNames(genIdsOf(efm.contributions?.organisers)),
      shortId: ctx.shortIdByUrl.get(ev.url) || (efm.short_id ? String(efm.short_id) : null),
      modEpoch: epochFor([rel]),
      genericTopicName: genericTopicForUrl(ev.url),
      specific: (t) => {
        let out = t.split('TOPIC_NAME').join('EVENT')
        if (efm.mode === 'online') out = out.split('In-Person').join('Online')
        if (efm.async === false) out = out.split('Asynchronous').join('Synchronous')
        return out
      },
    })
  }
  // learning pathways
  for (const p of ctx.data.pathways || []) {
    const rel = `learning-pathways/${p.name}.md`
    const pf = readFmGen(ctx, rel)
    if (String(pf.fm.layout || '') !== 'learning-pathway') continue
    emitCard({
      template: 'learning-pathway',
      url: `/learning-pathways/${p.name}.html`,
      title: String(pf.fm.title || p.title || p.name),
      authors: authorNames(genIdsOf(pf.fm.editorial_board)),
      shortId: ctx.shortIdByUrl.get(`/learning-pathways/${p.name}.html`) || null,
      modEpoch: epochFor([rel]),
      genericTopicName: genericTopicForUrl(`/learning-pathways/${p.name}.html`),
      specific: (t) => t.split('TOPIC_NAME').join('LP'),
    })
  }
  setGenFile(map, 'api/social-meta.json', JSON.stringify(meta))
  return map
}

let lunrCache: any = undefined
function loadLunrGen(): any {
  if (lunrCache !== undefined) return lunrCache
  try {
    lunrCache = createRequire(import.meta.url)('lunr')
  } catch {
    lunrCache = null
  }
  return lunrCache
}
function buildSearchJsonGen(ctx: GenCtx, mats: ReturnType<typeof buildMaterialsGen>): string {
  const stub = JSON.stringify({
    version: '2.3.9',
    fields: ['title', 'meta', 'contributors', 'content'],
    fieldVectors: [],
    invertedIndex: {},
    pipeline: [],
  })
  const lunr = loadLunrGen()
  if (!lunr) return stub
  const props = ['tags', 'questions', 'objectives', 'key_points']
  const metaOf = (fm: Record<string, any>): string =>
    props
      .map((p) => (Array.isArray(fm[p]) ? fm[p].join(' ') : ''))
      .filter(Boolean)
      .join('\n')
  const docs: any[] = []
  for (const m of mats.all) {
    if (!m.handsOn) continue
    const rel = `${m.dirRel}/tutorial.md`
    const filtered = m.tutBody
      .split('\n')
      .filter((x) => x[0] !== '>')
      .filter((x) => x[0] !== '{')
      .filter((x) => x !== '')
      .join('\n')
    docs.push({
      id: rel,
      title: String(m.tutFm.title || ''),
      content: filtered,
      contributors: genIdsOf(m.tutFm.contributors).join(' '),
      meta: metaOf(m.tutFm),
    })
  }
  const faqRels = new Set<string>()
  for (const rel of walkGenFiles(ctx.root, 'faqs', ['.md'], [], true)) faqRels.add(rel)
  for (const topic of mats.byTopic.keys()) {
    for (const rel of walkGenFiles(ctx.root, `topics/${topic}`, ['.md'], [], true))
      if (rel.includes('faqs/')) faqRels.add(rel)
  }
  for (const rel of [...faqRels].sort()) {
    const pf = readFmGen(ctx, rel)
    if (String(pf.fm.layout || '') !== 'faq') continue
    docs.push({
      id: rel,
      title: String(pf.fm.title || ''),
      content: pf.body,
      contributors: genIdsOf(pf.fm.contributors).join(' '),
      meta: metaOf(pf.fm),
    })
  }
  try {
    const idx = lunr(function (this: any) {
      this.ref('id')
      this.field('title')
      this.field('meta')
      this.field('contributors')
      this.field('content')
      for (const d of docs) this.add(d)
    })
    return JSON.stringify(idx)
  } catch (e) {
    console.warn('[gtn] lunr index build failed, emitting empty stub:', e)
    return stub
  }
}

function buildRawTemplatePagesGen(
  ctx: GenCtx,
  mats: ReturnType<typeof buildMaterialsGen>,
  topTools: Record<string, any>,
): GenFileMap {
  const map: GenFileMap = new Map()
  const { root } = ctx
  const readBody = (rel: string) => {
    try {
      const p = parseFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8'))
      return p
    } catch {
      return { fm: {} as Record<string, any>, body: '' }
    }
  }
  const extractScript = (body: string): string => {
    const m = body.match(/<script>([\s\S]*)<\/script>\s*$/)
    return m ? `\n<script>${m[1]}</script>\n` : ''
  }
  // --- search-tools.html (metadata/public-server-tools.json) ---
  {
    const { fm, body } = readBody('search-tools.html')
    const servers = serversRawGen(ctx)
    const hasPsl = !!(ctx.inventory?.tools && servers)
    let rows = ''
    let nServers = 0
    let nTools = 0
    if (hasPsl) {
      nServers = servers!.length
      nTools = Object.keys(ctx.inventory.tools).length
      for (const [tool, versions] of Object.entries<any>(ctx.inventory.tools)) {
        for (const [version, idxs] of Object.entries<any>(versions || {})) {
          const guid = version && version !== '_' ? `${tool}/${version}` : tool
          const srv = (Array.isArray(idxs) ? idxs : [])
            .map((i: any) => servers![Number(i)])
            .filter(Boolean)
            .map(
              (s: any, i2: number, arr: any[]) =>
                `<a href="${escXmlTop(s.url)}?tool_id=${escXmlTop(guid)}">${escXmlTop(s.name)}</a>${i2 < arr.length - 1 ? ', ' : ''}`,
            )
            .join('')
          rows += `<tr><td>${escXmlTop(guid)}</td><td>${srv}</td></tr>\n`
        }
      }
    } else {
      // Fallback inventory: tools referenced by tutorials/workflows in
      // this tree; server availability per version is unknown without
      // the PSL dataset, so servers are listed as candidates to check.
      const toolSet = new Set<string>()
      for (const m of mats.all) for (const t of m.tools) toolSet.add(t)
      const sorted = [...toolSet].sort()
      nServers = (ctx.data.serversFull || []).length
      nTools = sorted.length
      for (const tool of sorted) {
        const srv = (ctx.data.serversFull || [])
          .map(
            (s: any, i2: number, arr: any[]) =>
              `<a href="${escXmlTop(s.url)}?tool_id=${escXmlTop(tool)}">${escXmlTop(s.name)}</a>${i2 < arr.length - 1 ? ', ' : ''}`,
          )
          .join('')
        rows += `<tr><td>${escXmlTop(tool)}</td><td>${srv}</td></tr>\n`
      }
    }
    const spinner = fs.existsSync(path.join(root, 'assets/jbrowse/img/spinner.gif'))
      ? `<img src="/training-material/assets/jbrowse/img/spinner.gif" id="spinner" alt="Loading spinner">`
      : ''
    const gapNote = hasPsl
      ? ''
      : `<p><em>Note: the public-server tool inventory (metadata/public-server-tools.json, generated by bin/supported-fetch.py in CI) was not present in this build, so this page lists tools referenced by GTN tutorials/workflows with candidate servers to check, rather than confirmed per-version server availability. See GalaxyCat above for the maintained search.</em></p>`
    const bodyHtml = `<blockquote>
<a href="https://galaxycat.france-bioinformatique.fr/">GalaxyCat</a> does the
same thing as this search, but better! Please go use that. Their search includes EDAM operation filtering as well as other nice features.
</blockquote>
<p>This allows you to search the list of tools available on the <a href="https://galaxyproject.org/use/">public Galaxy servers</a>,
known to the Galaxy Hub. The list of tools is updated daily. These results
include tools from the ${nServers}
responding Galaxy servers, including ${nTools} tools total.</p>
${gapNote}
<div class="row" id="search-form"><div class="col-md-12"><div class="form-group">
<label for="title">Tool ID</label>
<input type="text" class="form-control" id="title" placeholder="toolshed.g2.bx.psu.edu/repos/simon-gladman/velvetoptimiser/velvetoptimiser" oninput="onInputDebounced()">
<button class="btn btn-primary" onclick="search()">Search</button>
</div></div></div>
${spinner}
<table class="table" id="results" style="table-layout: fixed; display: none">
<thead><tr><th scope="col">GUID</th><th scope="col">Servers</th></tr></thead>
<tbody>
${rows}</tbody>
</table>`
    setGenFile(
      map,
      'search-tools.html',
      minimalShellTop(
        String(fm.title || 'GTN Pan-Galactic Tool Search'),
        bodyHtml,
        `<script src="/training-material/assets/js/jquery.slim.min.js"></script>${extractScript(body)}`,
        { path: '/search-tools.html' },
      ),
    )
  }
  // --- workflows/list.html + embed.html (metadata/workflows.yml) ---
  const wfData: any[] | null = (() => {
    const y = loadYamlTop(root, 'metadata/workflows.yml')
    return Array.isArray(y) ? y : null
  })()
  const workflowRows = (embed: boolean): { rows: string; count: number } => {
    const tgt = embed ? ' target="_top"' : ''
    if (wfData) {
      const rows = wfData
        .map((w: any) => {
          const tags = (Array.isArray(w.tags) ? w.tags : [])
            .map(
              (t: any) =>
                `<span class="label label-default tutorial_tag" style="--color-primary: ${colourTagHex(String(t))}; --color-darker: ${colourTagHex(String(t))}; --color-dimmed: ${colourTagHex(String(t))};">${escXmlTop(String(t))}</span>`,
            )
            .join('')
          const links = (Array.isArray(w.ids) ? w.ids : [])
            .map(([srv, id]: any) => {
              if (String(srv) === 'https://workflowhub.eu')
                return `<a href="${escXmlTop(srv)}/workflows/${escXmlTop(id)}"${tgt}>${escXmlTop(srv)} <i class="fa fa-external-link-alt" aria-hidden="true"></i></a><br/>
<a href="https://my.galaxy.training/?path=/workflows/trs_import%3ftrs_server=workflowhub.eu%26run_form=true%26trs_id=${escXmlTop(id)}%26trs_version=1"${tgt}>Load in Galaxy</a>`
              return `<a href="${escXmlTop(srv)}/published/workflow?id=${escXmlTop(id)}"${tgt}>${escXmlTop(srv)} <i class="fa fa-external-link-alt" aria-hidden="true"></i></a>`
            })
            .join('')
          return `<tr><td><div>${escXmlTop(stripTagsTop(w.name || ''))}</div><div class="tags">${tags}</div></td><td>${escXmlTop(w.owner || '')}</td><td>${escXmlTop(w.updated || '')}</td><td>${links}</td></tr>`
        })
        .join('\n')
      return { rows, count: wfData.length }
    }
    // Fallback: workflows declared in this tree (.ga files). The live
    // UseGalaxy/WorkflowHub inventory (bin/workflows-fetch.rb) is a
    // CI-generated dataset and was not present in this build.
    const rowsArr: string[] = []
    for (const m of mats.all) {
      for (const wf of m.workflowInfos) {
        const tags = (wf.info.tags || [])
          .map((t: any) => String(t).replace(/^name:/, ''))
          .map(
            (t: string) =>
              `<span class="label label-default tutorial_tag" style="--color-primary: ${colourTagHex(t)}; --color-darker: ${colourTagHex(t)}; --color-dimmed: ${colourTagHex(t)};">${escXmlTop(t)}</span>`,
          )
          .join('')
        const owner = (wf.info.creators || []).map((c: any) => String(c?.name || '')).filter(Boolean).join(', ')
        const relHtml = `/${wf.info.rel.replace(/\.ga$/, '.html')}`
        const updated = fmtDayGen(modOfGen(ctx, wf.info.rel))
        const links =
          `<a href="${GTN_SITE}${escXmlTop(relHtml)}"${tgt}>GTN workflow page</a><br/>` +
          `<a href="https://my.galaxy.training/?path=/workflows/trs_import%3Frun_form=true%26trs_url=${encodeURIComponent(wf.api.trs_endpoint)}"${tgt}>Load in Galaxy</a>` +
          (wf.api.workflowhub_id
            ? `<br/><a href="https://workflowhub.eu/workflows/${escXmlTop(wf.api.workflowhub_id)}"${tgt}>WorkflowHub</a>`
            : '')
        rowsArr.push(
          `<tr><td><div>${escXmlTop(stripTagsTop(wf.info.wf?.name || wf.info.base))}</div><div class="tags">${tags}</div></td><td>${escXmlTop(owner)}</td><td>${escXmlTop(updated)}</td><td>${links}</td></tr>`,
        )
      }
    }
    return { rows: rowsArr.join('\n'), count: rowsArr.length }
  }
  for (const kind of ['list', 'embed'] as const) {
    const rel = kind === 'list' ? 'workflows/list.html' : 'workflows/embed.html'
    const { fm, body } = readBody(rel)
    const { rows, count } = workflowRows(kind === 'embed')
    const serverNames = (ctx.data.serversFull || []).map((s: any) => escXmlTop(s.name)).join(', ')
    const gapNote = wfData
      ? ''
      : `<p><em>Note: the live cross-server workflow inventory (metadata/workflows.yml, generated by bin/workflows-fetch.rb in CI) was not present in this build, so workflows declared in GTN tutorials are listed instead, with TRS “Load in Galaxy” links.</em></p>`
    const intro =
      kind === 'list'
        ? `<p>We are testing a new search experience. Tell us what you think!</p>
<p>This site currently lists ${count} workflows from ${serverNames} and WorkflowHub.eu. It is updated weekly.</p>
${gapNote}
<label for="title">Search</label>
<div class="row" id="search-form">
<div class="col-md-8"><div class="form-group"><input type="text" class="form-control" id="title" placeholder="Search Materials" oninput="onInputDebounced()"></div></div>
<div class="col-md-2"><button style="width: 100%" class="btn btn-primary" onclick="search()">Search</button></div>
<div class="col-md-2">Results: <span id="results-count">${count}</span></div>
</div>`
        : gapNote
    const bodyHtml = `${intro}
<style>#results{table-layout:fixed}#results .tags{display:flex;flex-wrap:wrap}</style>
<table class="table" id="results" style="table-layout:fixed">
<thead><tr><th scope="col">Name</th><th scope="col">Owner</th><th scope="col">Updated</th><th scope="col">Links</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>`
    setGenFile(
      map,
      rel,
      minimalShellTop(String(fm.title || 'GTN Pan-Galactic Workflow Search'), bodyHtml, extractScript(body), {
        path: `/${rel}`,
      }),
    )
  }
  // --- stats/top-tools.html ---
  {
    const rows = Object.entries<any>(topTools)
      .filter(([tool]) => !tool.includes('{{'))
      .map(([tool, data]) => {
        const tuts = (data.tutorials as any[])
          .map(
            ([_id, title, topicTitle, url]) =>
              `<li>${escXmlTop(topicTitle)} / <a href="${GTN_SITE}${escXmlTop(url)}">${escXmlTop(stripTagsTop(title))}</a></li>`,
          )
          .join('')
        return `<tr><td><a href="/training-material/by-tool/${escXmlTop(tool)}.html">${escXmlTop(tool)}</a></td><td><ul>${tuts}</ul></td></tr>`
      })
      .join('\n')
    const bodyHtml = `<table class="table table-striped"><thead><tr><th>Tool</th><th>Tutorials</th></tr></thead><tbody>
${rows}
</tbody></table>`
    setGenFile(
      map,
      'stats/top-tools.html',
      minimalShellTop('Top Tools', bodyHtml, '', { path: '/stats/top-tools.html' }),
    )
  }
  void mats
  return map
}

/** Build every generated file (API, feeds, by-tool, shortlinks,
 *  social cards, search index, raw-template pages) as one map.
 *  Used by the copy plugin at build time and by the dev middleware. */
function buildGeneratedFilesGen(root: string, data: any): GenFileMap {
  const ctx = makeGenCtx(root, data)
  const mats = buildMaterialsGen(ctx)
  const topTools = buildTopToolsGen(ctx, mats.all)
  const out: GenFileMap = new Map()
  const merge = (m: GenFileMap) => {
    for (const [k, v] of m) out.set(k, v)
  }
  merge(buildApiFilesGen(ctx, mats, topTools))
  const topics = [...mats.byTopic.keys()].sort()
  const bucket = buildBucketGen(ctx, mats)
  merge(buildFeedsGen(ctx, bucket, topics))
  merge(buildByToolFilesGen(ctx, topTools))
  merge(buildShortlinksGen(ctx))
  merge(buildSocialGen(ctx, mats))
  setGenFile(out, 'search.json', buildSearchJsonGen(ctx, mats))
  merge(buildRawTemplatePagesGen(ctx, mats, topTools))
  return out
}

/* ---------------- dev-mode lightweight page renderers ----------------
 * The production recordings/workflow pages are generated inside the
 * copy plugin's emitGenerated closure (deeply bundle-bound: git
 * history, RO-Crate, mermaid port). These dev renderers reuse the
 * same URL scheme, anchors, TRS endpoints and proxy script so dev
 * clicks never 404, with simpler bodies (no version history/mermaid
 * graph rendering beyond the raw graph text). */
function devBadgeGen(ctx: GenCtx, idRaw: any): string {
  const id = String(idRaw)
  const person = ctx.data.contributors?.[id]
  const name = person?.name ? String(person.name) : id
  let avatar = `https://avatars.githubusercontent.com/${id}?s=36`
  if (person?.avatarUrl) {
    const a = String(person.avatarUrl)
    avatar = /^https?:\/\//.test(a) ? a.replace(/\?s=72$/, '?s=36') : GTN_BASE + '/' + a.replace(/^\//, '')
  }
  return `<a href="/training-material/hall-of-fame/${escXmlTop(id)}/" class="contributor-badge-inline contributor-${escXmlTop(id)}"><img src="${escXmlTop(avatar)}" alt="${escXmlTop(name)} avatar" width="36" class="avatar" /> ${escXmlTop(name)}</a>`
}
function devRecordingsPageGen(root: string, topic: string, slug: string): string | null {
  const dirRel = `topics/${topic}/tutorials/${slug}`
  const tutPath = path.join(root, dirRel, 'tutorial.md')
  const sliPath = path.join(root, dirRel, 'slides.html')
  if (!fs.existsSync(tutPath) && !fs.existsSync(sliPath)) return null
  const ctx = makeGenCtx(root, scanSite(root))
  const tutFm = fs.existsSync(tutPath) ? readFmGen(ctx, `${dirRel}/tutorial.md`).fm : {}
  const sliFm = fs.existsSync(sliPath) ? readFmGen(ctx, `${dirRel}/slides.html`).fm : {}
  const title = stripTagsTop(tutFm.title || sliFm.title || slug)
  const merged: { rec: any; kind: 'tutorial' | 'slides' }[] = []
  const seen = new Set<string>()
  const add = (rec: any, kind: 'tutorial' | 'slides') => {
    const key = `${rec?.youtube_id || ''}|${ymdOf(rec?.date)}|${rec?.type || ''}`
    if (seen.has(key)) return
    seen.add(key)
    merged.push({ rec, kind })
  }
  for (const r of Array.isArray(tutFm.recordings) ? tutFm.recordings : []) add(r, 'tutorial')
  for (const r of Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []) add(r, 'slides')
  for (const r of Array.isArray(sliFm.recordings) ? sliFm.recordings : []) add(r, 'slides')
  merged.sort((a, b) => (ymdOf(a.rec?.date) < ymdOf(b.rec?.date) ? 1 : -1))
  const recHtml = merged
    .map(({ rec, kind }) => {
      const ymd = ymdOf(rec?.date)
      const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
      const anchor = `${rtype.toLowerCase()}-recording-${slugifyGen(fmtLongGen(ymd))}`
      return `<h2 id="${escXmlTop(anchor)}"> ${escXmlTop(`${rtype} Recording - ${fmtLongGen(ymd)}`)} </h2>
<div class="row recording"><div class="col-md-6 recording-video"><iframe width="100%" height="300" src="https://www.youtube-nocookie.com/embed/${escXmlTop(String(rec?.youtube_id || ''))}" title="${escXmlTop(title)} recording" frameborder="0" loading="lazy" allowfullscreen></iframe></div>
<div class="col-md-6"><table class="table table-striped"><tbody>
<tr><th colspan="2" style="text-align: center"> About this Recording </th></tr>
<tr><td><strong>Speakers</strong></td><td>${genIdsOf(rec?.speakers).map((id) => devBadgeGen(ctx, id)).join(' ')}</td></tr>
<tr><td><strong>Captioners</strong></td><td>${genIdsOf(rec?.captioners).map((id) => devBadgeGen(ctx, id)).join(' ')}</td></tr>
<tr><td><strong>Length</strong></td><td>${escXmlTop(String(rec?.length || ''))}</td></tr>
<tr><td><strong>Created</strong></td><td>${escXmlTop(fmtLongGen(ymd))}</td></tr>
</tbody></table></div></div><br><br>`
    })
    .join('\n')
  const body = `<section class="tutorial"><h1 data-toc-skip>Recordings - ${escXmlTop(title)} </h1>
<p>Dev rendering of the recordings page (production build renders the full metadata table). The tutorial may have changed after the recording was made.</p>
${recHtml || '<p>No recordings for this material.</p>'}
</section>`
  return minimalShellTop(`Recordings for ${title}`, body, '', {
    path: `/${dirRel}/recordings/index.html`,
  })
}
function devWorkflowListGen(root: string, topic: string, slug: string): string | null {
  const dirRel = `topics/${topic}/tutorials/${slug}`
  const wfDir = path.join(root, dirRel, 'workflows')
  let files: string[] = []
  try {
    files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.ga')).sort()
  } catch {
    return null
  }
  if (!fs.existsSync(path.join(root, dirRel, 'tutorial.md')) && !files.length) return null
  const ctx = makeGenCtx(root, scanSite(root))
  const tutFm = readFmGen(ctx, `${dirRel}/tutorial.md`).fm
  const rows = files
    .map((f) => {
      const info = workflowInfoGen(ctx, `${dirRel}/workflows/${f}`)
      const name = stripTagsTop(info?.wf?.name || f.replace(/\.ga$/, ''))
      const updated = fmtDayGen(modOfGen(ctx, `${dirRel}/workflows/${f}`))
      return `<tr><td><a href="${escXmlTop(f.replace(/\.ga$/, '.html'))}">${escXmlTop(name)}</a></td><td>${escXmlTop(updated)}</td></tr>`
    })
    .join('\n')
  const body = `<section><h1 data-toc-skip>Workflows</h1>
<p>These workflows are associated with <a href="../tutorial.html">${escXmlTop(stripTagsTop(tutFm.title || slug))}</a> (dev rendering).</p>
<table class="table table-striped"><thead><tr><th>Workflow</th><th>Updated</th></tr></thead><tbody>
${rows}
</tbody></table></section>`
  return minimalShellTop('Workflows', body, '', { path: `/${dirRel}/workflows/index.html` })
}
function devWorkflowPageGen(root: string, topic: string, slug: string, htmlName: string): string | null {
  const dirRel = `topics/${topic}/tutorials/${slug}`
  const base = htmlName.replace(/\.html$/, '')
  const gaRel = `${dirRel}/workflows/${base}.ga`
  if (!fs.existsSync(path.join(root, gaRel))) return null
  const ctx = makeGenCtx(root, scanSite(root))
  const info = workflowInfoGen(ctx, gaRel)
  if (!info) return null
  const tutFm = readFmGen(ctx, `${dirRel}/tutorial.md`).fm
  const wfid = `${topic}-${slug}`
  const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
  const trs = `${GTN_SITE}/api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`
  const servers = ((ctx.data as any).serversFull || []).map(
    (s: any) =>
      `<li class="dropdown-item"><a href="${escXmlTop(s.url)}/workflows/trs_import?run_form=true&amp;trs_url=${escXmlTop(trs)}">${escXmlTop(s.human || s.name)}</a></li>`,
  )
  const body = `<section>
<hgroup><h1 data-toc-skip>${escXmlTop(stripTagsTop(info.wf?.name || info.base))}</h1><p>${escXmlTop(wfid)}/${escXmlTop(wfname)}</p></hgroup>
${info.annotation ? `<p>${escXmlTop(String(info.annotation))}</p>` : ''}
<p><span tabindex="0" role="button" class="workflow show-when-galaxy-proxy-active" data-workflow="${escXmlTop(trs)}">Launch in Tutorial Mode</span>
<a href="/training-material/faqs/galaxy/tutorial_mode.html" class="show-when-galaxy-proxy-active"><i class="fas fa-question-circle" aria-hidden="true"></i></a></p>
<p><span class="dropdown"><button class="btn btn-primary dropdown-toggle" type="button" data-toggle="dropdown" aria-expanded="false">Run Workflow in Galaxy</button>
<ul class="dropdown-menu">
${servers.join('\n')}
<li class="dropdown-item hide-when-galaxy-proxy-active"><a href="https://my.galaxy.training/?path=/workflows/trs_import%3Frun_form=true%26trs_url=${encodeURIComponent(trs)}">Import to another server (≥23.0+ only!)</a></li>
</ul></span>
<a class="btn btn-primary" href="/training-material/${escXmlTop(gaRel)}">Download</a></p>
<p>Associated tutorial: <a href="../tutorial.html">${escXmlTop(stripTagsTop(tutFm.title || slug))}</a> (dev rendering; the production build adds inputs/outputs/tools tables, version history and the mermaid graph).</p>
<h2>Tools</h2>
<table class="table table-striped"><thead><tr><th>Tool</th></tr></thead><tbody>
${info.tools.map((t: string) => `<tr><td>${escXmlTop(t)}</td></tr>`).join('\n')}
</tbody></table>
</section>`
  const scripts = `<script src="/training-material/assets/js/jquery.slim.min.js"></script>
<script src="/training-material/assets/js/bootstrap.min.js"></script>
${PROXY_SCRIPT}`
  return minimalShellTop(
    `${stripTagsTop(info.wf?.name || info.base)} / ${stripTagsTop(tutFm.title || slug)}`,
    body,
    scripts,
    { path: `/${gaRel.replace(/\.ga$/, '.html')}` },
  )
}
function devVideoLibraryGen(root: string): Record<string, any> {
  const data: any = scanSite(root)
  const ctx = makeGenCtx(root, data)
  const mats = buildMaterialsGen(ctx)
  const libraryData: Record<string, any> = {}
  const idList = genIdsOf
  for (const m of mats.all) {
    const isVideo = m.sliFm && (m.sliFm.video === true || m.sliFm.video === 'true')
    const recs = Array.isArray(m.tutFm.recordings) ? m.tutFm.recordings : []
    const srecs = [
      ...(Array.isArray(m.tutFm.slide_recordings) ? m.tutFm.slide_recordings : []),
      ...(Array.isArray(m.sliFm.recordings) ? m.sliFm.recordings : []),
    ]
    if (!isVideo && !recs.length && !srecs.length) continue
    const entry = (libraryData[m.topic] ??= {
      topic_id: m.topic,
      topic_name: m.topicTitle,
      automated_videos: [] as any[],
      manual_videos: [] as any[],
    })
    if (isVideo) {
      entry.automated_videos.push({
        title: stripTagsTop(m.sliFm.title || m.title),
        vid: `${m.topic}/tutorials/${m.slug}/slides`,
        type: 'internal',
        speakers: ['awspolly'],
        captioners: idList(m.sliFm.contributions?.authorship || m.tutFm.contributions?.authorship || m.tutFm.contributors),
        cover: `https://training.galaxyproject.org/videos/topics/${m.topic}/tutorials/${m.slug}/slides.mp4.png`,
      })
    }
    const pushManual = (arr: any[]) => {
      if (!arr.length) return
      const rec = [...arr].sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || ''))).at(-1)
      if (!rec?.youtube_id) return
      entry.manual_videos.push({
        title: stripTagsTop(m.sliFm.title || m.title),
        vid: String(rec.youtube_id),
        type: 'youtube',
        speakers: idList(rec.speakers),
        captioners: idList(rec.captioners),
        cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
      })
    }
    pushManual(srecs)
    pushManual(recs)
  }
  for (const k of Object.keys(libraryData)) {
    if (!libraryData[k].automated_videos.length) delete libraryData[k].automated_videos
    if (!libraryData[k].manual_videos.length) delete libraryData[k].manual_videos
  }
  return libraryData
}
function devWatchPageGen(root: string): string | null {
  const src = path.join(root, 'videos/watch.html')
  if (!fs.existsSync(src)) return null
  const data: any = scanSite(root)
  const libraryData = devVideoLibraryGen(root)
  const jsJson = (v: any) => JSON.stringify(v).replace(/</g, '\\u003c')
  let html = parseFrontmatter(fs.readFileSync(src, 'utf8')).body
  html = html
    .replace(/\{\{\s*site\s*\|\s*get_videos_for_videos_page\s*\|\s*jsonify\s*\}\}/g, jsJson(libraryData))
    .replace(/\{\{\s*site\.data\.contributors\s*\|\s*jsonify\s*\}\}/g, jsJson(data.contributors || {}))
    .replace(/\{%-?\s*link\s+videos\/index\.md\s*-?%\}/g, '/training-material/videos/index.html')
    .replace(/\{\{\s*site\.baseurl\s*\}\}/g, '/training-material')
  return html
}
function devVideosIndexGen(root: string): string | null {
  if (!fs.existsSync(path.join(root, 'videos/index.html'))) return null
  const data: any = scanSite(root)
  const ctx = makeGenCtx(root, data)
  const lib = devVideoLibraryGen(root)
  const sections = Object.keys(lib)
    .sort()
    .map((k) => {
      const t = lib[k]
      let s = `<h2 id="${escXmlTop(String(t.topic_id))}">${escXmlTop(String(t.topic_name))}</h2>\n`
      if (t.automated_videos?.length)
        s += `<h3>Automated Videos from Slides</h3><ul>${t.automated_videos.map((v: any) => `<li><a href="/training-material/videos/watch.html?v=${escXmlTop(String(v.vid))}">${escXmlTop(String(v.title || ''))}</a></li>`).join('')}</ul>\n`
      if (t.manual_videos?.length)
        s += `<h3>Human Recordings</h3><ul>${t.manual_videos.map((v: any) => `<li><a href="/training-material/videos/watch.html?v=${escXmlTop(String(v.vid))}&amp;player=youtube">${escXmlTop(String(v.title || ''))}</a></li>`).join('')}</ul>\n`
      return s
    })
    .join('\n')
  void ctx
  return minimalShellTop(
    'GTN Video Library',
    `<h1>GTN Video Library</h1>\n${sections}`,
    '',
    { path: '/videos/index.html' },
  )
}

/** Files whose authored HTML crosses markdown boundaries in ways Vue's
 *  template parser rejects; balanceHtml repair pass applies to these. */
const REPAIR_FILES = new Set([
  'topics/admin/tutorials/wireguard-headscale/tutorial.md',
  'topics/contributing/tutorials/admin-knitting/tutorial.md',
  'topics/contributing/tutorials/create-new-tutorial-content/tutorial.md',
  'topics/contributing/tutorials/fair-by-design/tutorial.md',
  'topics/dev/tutorials/tool-generators-advanced/tutorial.md',
  'topics/visualisation/tutorials/circos/tutorial.md',
  'topics/introduction/tutorials/galaxy-intro-ngs-data-managment/tutorial.md',
  'topics/metabolomics/tutorials/lcms-dataprocessing/tutorial.md',
  'topics/microbiome/tutorials/pathogen-detection-from-nanopore-foodborne-data/tutorial.md',
  'topics/single-cell/tutorials/scrna-preprocessing/tutorial.md',
  'topics/teaching/tutorials/experiences/tutorial.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_DE.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_ES.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_IT.md',
  'topics/galaxy-interface/tutorials/collections/tutorial.md',
  'topics/single-cell/tutorials/scrna-case_monocle3-rstudio/preamble.md',
  'topics/climate/tutorials/jupytergis_collaboration/tutorial.md',
  'topics/ecology/tutorials/PAMPA-toolsuite-tutorial/tutorial.md',
])

export function gtnMdPlugin(root: string) {
  let isProd = false
  const plugin: Plugin & {
    absRefs: Set<string>
    notebooks: Map<
      string,
      { fm: Record<string, any>; text: string; dir: string; byline: string; lastModified: string }
    >
  } = {
    name: 'gtn-md',
    enforce: 'pre',
    absRefs: new Set<string>(),
    notebooks: new Map(),
    configResolved(config) {
      isProd = config.mode === 'production'
    },

    transform(code: string, id: string) {
      const relSlashPre = path.relative(root, id).split(path.sep).join('/')
      // Slides decks: authored slides*.html (remark) -> full deck HTML,
      // mirroring _layouts/base_slides.html + tutorial_slides.html.
      if (/\/slides(_[A-Z]+)*\.html$/.test('/' + relSlashPre) && relSlashPre.startsWith('topics/')) {
        const data = scanSite(root)
        code = dedupeFrontmatter(code)
        const { fm, body } = parseFrontmatter(code)
        if (!fm.url) fm.url = '/' + relSlashPre
        setPageDir(fm)
        const ctx: Ctx = {
          fm,
          vars: {},
          includeParams: {},
          fileDir: path.dirname(id),
          citedKeys: [],
          servers: (data as any).serversFull,
        }
        const expanded = prefixDeckBaseLinks(
          expandLiquid(replaceGtnStatsSnippetPlain(body, data), ctx, data, root, 0, plugin.absRefs),
        )
        for (const a of [
          'assets/js/remark-latest.min.js',
          'assets/js/clipboard.min.js',
          'assets/css/slides.gen.css',
          'assets/css/themes.gen.css',
          'assets/fontawesome/css/all.min.css',
          'assets/images/GTNLogo1000.png',
          'assets/images/GTN-60px.png',
        ]) plugin.absRefs.add(a)
        for (const p of [fm.logo, fm.small_logo]) {
          const s = String(p || '').trim()
          if (s && s !== 'GTN' && !/^https?:\/\//.test(s)) plugin.absRefs.add(s.replace(/^\//, ''))
        }
        return { code: buildSlidesDeck(fm, expanded, relSlashPre, data), map: null }
      }
      if (!id.endsWith('.md')) return null
      const rel = path.relative(root, id)
      if (
        rel.startsWith('node_modules') ||
        rel.startsWith('.vitepress') ||
        rel.startsWith('.git') ||
        rel.startsWith('_site')
      )
        return null

      const data = scanSite(root)
      code = dedupeFrontmatter(code)
      const { fm, body } = parseFrontmatter(code)
      if (!fm.url) fm.url = '/' + rel.replace(/\.md$/, '.html')
      setPageDir(fm)
      const ctx: Ctx = {
        fm,
        vars: {},
        includeParams: {},
        fileDir: path.dirname(id),
        citedKeys: [],
        repair:
          REPAIR_FILES.has(rel.split(path.sep).join('/')) ||
          /\/slides(-plain)?(_[A-Z]+)*\.md$/.test(rel.split(path.sep).join('/')),
        servers: (data as any).serversFull,
      }

      // Index pages whose bodies are pure Liquid listings in Jekyll:
      // keep authored intro text, swap the listing for a component.
      let workBody = body
      const relSlash = rel.split(path.sep).join('/')
      const trimHead = (head: string) => {
        const lines = head.split('\n')
        while (lines.length) {
          const last = lines[lines.length - 1].trim()
          if (
            last === '' ||
            /^<(div|section|ul|ol|span)[\s>]/.test(last) ||
            /^<!--/.test(last) ||
            /^#{1,6}\s/.test(last)
          ) {
            lines.pop()
            continue
          }
          break
        }
        return lines.join('\n')
      }
      if (relSlash === 'news.md') {
        const cut = workBody.indexOf('{% for')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<NewsIndex />\n'
      } else if (relSlash === 'events/index.md') {
        const cut = workBody.indexOf('{% assign upcoming_events')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<EventsIndex />\n'
      } else if (relSlash === 'learning-pathways/index.md') {
        const cut = workBody.indexOf('{% for path in pathways_science')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<PathwaysIndex />\n'
      } else if (relSlash === 'stats/index.md') {
        const cut = workBody.indexOf('{% assign tutorials')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<StatsDashboard />\n'
      } else if (String(fm.layout || fm.gtn_layout || '') === 'faq-page') {
        // Frontmatter-only stub: Jekyll's faq-page layout assembles the
        // listing (local FAQ snippets + general FAQs for tutorials).
        workBody = buildFaqPageBody(root, fm, relSlash)
      } else if (relSlash === 'feedback.md') {
        // Authored body is a Chart.js dashboard over site.data.feedback
        // (not modelled by the scan); keep its intro sentiment, swap the
        // dashboard for the generic (unattributed) feedback form link.
        workBody =
          'Aggregation of feedback submitted using the embed feedback form at the bottom of tutorials. Thank you everyone who submitted feedback!\n\n' +
          'The detailed per-topic and per-tutorial feedback charts are available on the legacy site during the migration.\n\n<FeedbackEmbed />\n'
      } else if (relSlash === 'search.md') {
        // Authored body is a Lunr page over search.json; VitePress local
        // search replaces it — keep the URL working via a launcher button.
        workBody =
          'Search GTN tutorials and FAQs using the site search (or press Ctrl+K anywhere on the site).\n\n<SearchLauncher />\n'
      } else if (relSlash === 'user/privacy.md') {
        // Keep the authored prose; swap the three inline-<script> widgets
        // (opt-out selects + storage dumps) for the Vue component.
        const plausibleCut = workBody.indexOf('Opt out from plausible:')
        const sentryCut = workBody.indexOf('### Sentry')
        const sentryOptCut = workBody.indexOf('Opt out from sentry:')
        const settingsCut = workBody.indexOf('## Settings')
        const storageCut = workBody.indexOf('### LocalStorage')
        if (
          plausibleCut >= 0 &&
          sentryCut > plausibleCut &&
          sentryOptCut > sentryCut &&
          settingsCut > sentryOptCut &&
          storageCut > settingsCut
        ) {
          workBody =
            trimHead(workBody.slice(0, plausibleCut)) +
            '\n\nOpt out from plausible:\n\n<DataPrivacyPrefs part="plausible" />\n\n' +
            trimHead(workBody.slice(sentryCut, sentryOptCut)) +
            '\n\nOpt out from sentry:\n\n<DataPrivacyPrefs part="sentry" />\n\n' +
            trimHead(workBody.slice(settingsCut, storageCut)) +
            '\n\n<DataPrivacyPrefs part="storage" />\n'
        }
      } else if (relSlash === 'user/theme.md') {
        // Keep authored prose/headings; swap inline <select>/<script>
        // preference widgets for the Vue component (same storage keys).
        const colourCut = workBody.indexOf('<select')
        const fontsCut = workBody.indexOf('## Fonts')
        const fontSelectCut = fontsCut >= 0 ? workBody.indexOf('<select', fontsCut) : -1
        if (colourCut >= 0 && fontsCut > colourCut && fontSelectCut > fontsCut) {
          workBody =
            workBody.slice(0, colourCut).trimEnd() +
            '\n\n<ThemePrefs part="brightness" />\n\n' +
            workBody.slice(fontsCut, fontSelectCut).trimEnd() +
            '\n\n<ThemePrefs part="fonts" />\n'
        }
      }
      // gtn_stats snippet (embedded by about.md etc.): its site.*
      // collections are not modelled by expandLiquid, so swap the tag
      // for the component before expansion.
      workBody = replaceGtnStatsSnippet(workBody)
      if (relSlash === 'faqs/gtn/gtn_stats.md') workBody = '<StatsDashboard />\n'

      // Generated hall-of-fame stubs embed raw GitHub PR titles as link
      // text; a title containing e.g. `</td>` breaks Vue template
      // parsing ("Invalid end tag"). Escape markup chars in link text
      // on those generated pages only.
      if (relSlash.startsWith('hall-of-fame/')) {
        workBody = workBody.replace(/\[([^\]\n]*)\]\(([^)\s]+)/g, (_m, t, d) =>
          `[${String(t).replace(/</g, '&lt;').replace(/>/g, '&gt;')}](${String(d)}`,
        )
      }
      // Missing-asset tolerance (sparse checkouts) is dev/subset-only:
      // production builds let Vite fail on unresolved imports instead.
      let text = fixProseLinks(
        expandLiquid(workBody, ctx, data, root, 0, plugin.absRefs),
        path.posix.dirname(relSlash),
        plugin.absRefs,
      )
      if (!isProd || process.env.GTN_ONLY_TOPIC || process.env.GTN_ONLY_TOPICS)
        text = fixMissingAssets(text, path.dirname(id), root)

      // Rename layout -> gtn_layout (VitePress reserves `layout: home|doc|page`).
      const fmMatch = code.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
      const fmText = fmMatch ? fmMatch[0] : ''
      // (keep VitePress-native layouts intact so home/doc/page render)
      let newFm = fmText.replace(/^layout:(?!\s*home\s*$)/m, 'gtn_layout:')

      // Hide VitePress prev/next pagers on custom-layout pages (they render
      // mid-page, e.g. on learning pathways); home keeps its native layout.
      const layoutVal = String(fm.gtn_layout || fm.layout || '').trim()
      if (fmMatch && layoutVal && layoutVal !== 'home') {
        const pn: string[] = []
        if (!/^prev:/m.test(fmText)) pn.push('prev: false')
        if (!/^next:/m.test(fmText)) pn.push('next: false')
        if (pn.length) newFm = newFm.replace(/\n---\s*$/, `\n${pn.join('\n')}\n---\n`)
      }

      // FAQ listing pages carry no authored title; mirror Jekyll's
      // og-title ("FAQs / <Tutorial> / <Topic>", reversed for <title>).
      if (fmMatch && layoutVal === 'faq-page' && !fm.title) {
        const parts = relSlash.split('/')
        const topicSlug = parts[0] === 'topics' ? parts[1] : ''
        const topicTitle = (data as any).topics?.[topicSlug]?.title
        const tutSlug =
          parts[0] === 'topics' && parts[2] === 'tutorials' ? parts[3] : ''
        const tutTitle = tutSlug
          ? ((data as any).tutorialsByTopic?.[topicSlug] || []).find(
              (t: any) => t.slug === tutSlug,
            )?.title
          : undefined
        const og: string[] = []
        if (topicTitle) og.push(String(topicTitle))
        if (tutTitle) og.push(String(tutTitle))
        og.push(
          relSlash.startsWith('faqs/gtn/')
            ? 'GTN FAQs'
            : relSlash.startsWith('faqs/galaxy/')
              ? 'Galaxy FAQs'
              : 'FAQs',
        )
        const pageTitle = og.reverse().join(' / ')
        newFm = newFm.replace(/\n---\s*$/, `\ntitle: ${JSON.stringify(pageTitle)}\n---\n`)
      }

      // Tutorial asset/citation facts for header/footer components.
      const gl0 = String(fm.gtn_layout || fm.layout || '')
      if (gl0 === 'tutorial_hands_on' && fmText.startsWith('---')) {
        const extra: string[] = []
        const uniqueCites = [...new Set(ctx.citedKeys)]
        if (uniqueCites.length) extra.push(`gtn_citations: ${JSON.stringify(uniqueCites)}`)
        // Tool ids from {% tool %} tags, for the admin install section.
        // Forms in the wild: {% tool [Name](id-or-toolshed-path) %} (the
        // Jekyll scan only counted these), {% tool "id" %}, {% tool id="..." %},
        // and plain single-token {% tool fastp %}. Multi-word plain tags
        // carry a display name, not an id, and are skipped.
        const toolIds: string[] = []
        const seenTools = new Set<string>()
        for (const m of body.matchAll(/\{%-?\s*tool\s+([^%]+?)\s*-?%\}/g)) {
          const inner = m[1].trim()
          let toolId = ''
          const link = inner.match(/\[[^\]]*\]\(([^)]*)\)/)
          const idAttr = inner.match(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/)
          const quoted = inner.match(/^["']([^"']+)["']/)
          if (link) toolId = link[1].trim()
          else if (idAttr) toolId = (idAttr[1] ?? idAttr[2] ?? '').trim()
          else if (quoted) toolId = quoted[1].trim()
          else if (/^\S+$/.test(inner)) toolId = inner
          toolId = toolId.replace(/^["']|["']$/g, '').trim()
          if (toolId && !seenTools.has(toolId)) {
            seenTools.add(toolId)
            toolIds.push(toolId)
          }
        }
        if (toolIds.length) extra.push(`gtn_tools: ${JSON.stringify(toolIds)}`)
        const wfDir = path.join(path.dirname(id), 'workflows')
        let workflows: string[] = []
        try {
          workflows = fs
            .readdirSync(wfDir)
            .filter((f) => f.endsWith('.ga'))
            .sort()
        } catch {}
        if (workflows.length) {
          extra.push(`gtn_workflows: ${JSON.stringify(workflows)}`)
          for (const f of workflows) {
            plugin.absRefs.add(path.relative(root, path.join(wfDir, f)).split(path.sep).join('/'))
          }
        }
        if (fs.existsSync(path.join(path.dirname(id), 'faqs', 'index.md'))) {
          extra.push(`gtn_has_faqs: true`)
        }
        if (fs.existsSync(path.join(path.dirname(id), 'slides.html'))) {
          extra.push(`gtn_has_slides: true`)
        }
        const gd = (data as any).gitDates?.[relSlash]
        if (gd) {
          extra.push(`gtn_pub: ${JSON.stringify(gd.pub)}`)
          extra.push(`gtn_mod: ${JSON.stringify(gd.mod)}`)
        }
        if (extra.length) {
          newFm = newFm.replace(/\n---\s*$/, `\n${extra.join('\n')}\n---\n`)
        }
      }
      let out = newFm + text

      // Inject topic landing component for topic index pages.
      const gl = (fm.gtn_layout || fm.layout) as string | undefined
      if (gl && ['topic', 'community', 'topic-maintainer'].includes(gl) && fm.topic_name) {
        out += `\n\n<TopicLanding topicName="${fm.topic_name}" />\n`
      }

      // Collect notebook tutorials for ipynb/Rmd emission at build time
      // (mirrors Jekyll's notebook generators in _plugins/notebook*.rb).
      // The byline mirrors Gtn::Contributors.construct_byline: authors
      // are fm.contributors if present, else contributions.authorship
      // (see contributors.rb get_authors), named via the contributor
      // scan and linked to the hall of fame.
      if (fm.notebook) {
        const authorEntries: any[] =
          (fm.contributors as any[]) ||
          (fm.contributions?.authorship as any[]) ||
          []
        const byline = authorEntries
          .map((x: any) => {
            const id = String(typeof x === 'object' && x !== null ? x.userid ?? x.id ?? '' : x)
            if (!id) return ''
            const person =
              (data.contributors as any)[id] ||
              Object.values(data.contributors as any).find(
                (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
              ) ||
              // Ruby's fetch_name searches contributors merged with
              // grants/organisations; here orgs live in funders.
              ((data as any).funders as any[])?.find(
                (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
              )
            const name = String(person?.name || id)
            return `[${name}](https://training.galaxyproject.org/hall-of-fame/${id}/)`
          })
          .filter(Boolean)
          .join(', ')
        plugin.notebooks.set(relSlash, {
          fm,
          text,
          dir: relSlash.slice(0, relSlash.lastIndexOf('/') + 1),
          byline,
          lastModified: String((data as any).gitDates?.[relSlash]?.mod || ''),
        })
      }

      return { code: out, map: null }
    },

    configureServer(server: any) {
      // Lazily built generated-files map (API/feeds/by-tool/shortlinks/
      // social/search/raw-template pages), shared with the production
      // bundle emission. Built once per dev server; restart the dev
      // server to pick up content changes (scanSite is cached anyway).
      let devFiles: GenFileMap | null = null
      const getDevFiles = (): GenFileMap => {
        if (!devFiles) devFiles = buildGeneratedFilesGen(root, scanSite(root))
        return devFiles
      }
      server.middlewares.use((req: any, res: any, next: any) => {
        const url: string = req.url || ''
        const clean = url.split('?')[0].replace(/^\/training-material\//, '')
        const send = (html: string, type = 'text/html; charset=utf-8') => {
          res.setHeader('Content-Type', type)
          res.end(html)
        }
        if (/^topics\/.*\/slides(_[A-Z]+)*\.html$/.test(clean)) {
          try {
            const html = renderDeckForFile(root, plugin, clean)
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            // Not silent: a throwing deck used to fall through to the
            // SPA 404 page with no trace in the dev log.
            console.error(`[gtn] failed to render slides deck for ${clean}:`, e)
          }
        }
        // Recordings pages (topics/<t>/tutorials/<s>/recordings/)
        let m = clean.match(
          /^topics\/([^/]+)\/tutorials\/([^/]+)\/recordings\/?(?:index\.html)?$/,
        )
        if (m) {
          try {
            const html = devRecordingsPageGen(root, m[1], m[2])
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev recordings page failed for ${clean}:`, e)
          }
        }
        // Per-tutorial workflow list + per-workflow pages
        m = clean.match(/^topics\/([^/]+)\/tutorials\/([^/]+)\/workflows\/?(?:index\.html)?$/)
        if (m) {
          try {
            const html = devWorkflowListGen(root, m[1], m[2])
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev workflow list failed for ${clean}:`, e)
          }
        }
        m = clean.match(/^topics\/([^/]+)\/tutorials\/([^/]+)\/workflows\/([^/]+)\.html$/)
        if (m) {
          try {
            const html = devWorkflowPageGen(root, m[1], m[2], `${m[3]}.html`)
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev workflow page failed for ${clean}:`, e)
          }
        }
        // Videos: watch page (transformed like the copy plugin) + index
        if (clean === 'videos/watch.html') {
          try {
            const html = devWatchPageGen(root)
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev watch page failed:`, e)
          }
        }
        if (clean === 'videos/index.html' || clean === 'videos/' || clean === 'videos') {
          try {
            const html = devVideosIndexGen(root)
            if (html) {
              send(html)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev videos index failed:`, e)
          }
        }
        // Generated static files shared with production builds
        const isGeneratedPath =
          clean.startsWith('api/') ||
          clean.startsWith('feeds/') ||
          clean.startsWith('by-tool/') ||
          clean.startsWith('short/') ||
          clean === 'search.json' ||
          clean.startsWith('events/feed') ||
          clean === 'search-tools.html' ||
          clean === 'workflows/list.html' ||
          clean === 'workflows/embed.html' ||
          clean === 'stats/top-tools.html' ||
          (clean.endsWith('.svg') &&
            /^(topics|faqs|events|learning-pathways)\//.test(clean))
        if (isGeneratedPath) {
          try {
            const ent = getDevFiles().get(clean)
            if (ent) {
              send(String(ent.content), ent.contentType)
              return
            }
          } catch (e) {
            console.error(`[gtn] dev generated file failed for ${clean}:`, e)
          }
        }
        next()
      })
    },

    generateBundle() {
      // Slides decks (source .html files are emitted as rendered decks)
      const walkSlides = (dir: string, acc: string[] = []): string[] => {
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return acc
        }
        for (const e of entries) {
          if (e.name === 'node_modules' || e.name.startsWith('.')) continue
          const p = path.join(dir, e.name)
          if (e.isDirectory()) walkSlides(p, acc)
          else if (/^slides(_[A-Z]+)*\.html$/.test(e.name)) acc.push(p)
        }
        return acc
      }
      // Subset builds (GTN_ONLY_TOPIC) exclude other topics' pages via
      // srcExclude, but this walk ignores that and emitted orphan decks
      // for every topic on disk (their slides-plain pages were excluded,
      // so deck footnote links 404'd in the subset dist). Filter here.
      const onlyDeckTopics = onlyTopics()
      // Referenced decks from excluded topics (prerequisite slides
      // linked from included tutorials) are in absRefs: still
      // render those, else the copy plugin would emit the raw
      // authored slides.html (frontmatter/Liquid) verbatim.
      // absRefs captures are messy (extensionless deck links,
      // trailing punctuation), so normalize before matching.
      const normRefSet = new Set(
        [...plugin.absRefs].map((s) =>
          s
            .split(/[?#]/)[0]
            .replace(/^\.?\//, '')
            .replace(/^training-material\//, '')
            .replace(/[.,;:]+$/, ''),
        ),
      )
      for (const file of walkSlides(path.join(root, 'topics'))) {
        const relSlash = path.relative(root, file).split(path.sep).join('/')
        if (
          onlyDeckTopics &&
          !onlyDeckTopics.includes(relSlash.split('/')[1]) &&
          !normRefSet.has(relSlash) &&
          !normRefSet.has(relSlash.replace(/\.html$/, ''))
        )
          continue
        const html = renderDeckForFile(root, plugin, relSlash)
        if (html) this.emitFile({ type: 'asset', fileName: relSlash, source: html })
      }
      for (const [relSlash, nb] of plugin.notebooks) {
        // Jekyll named files {topic_id}-{tutorial_id} from the page
        // URL path segments (dir.split('/')[-3] / [-1]); authored fm
        // has no top-level topic_name (it is nested under
        // follow_up_training), so derive both from the path.
        const dirParts = nb.dir.split('/').filter(Boolean)
        const topic = dirParts[1] || nb.fm.topic_name || 'tutorial'
        const slug = dirParts[3] || relSlash.split('/').slice(-2, -1)[0]
        const base = `${topic}-${slug}`
        const opts: NbOpts = {
          fm: nb.fm,
          byline: nb.byline,
          dir: nb.dir,
          root,
          url: String(nb.fm.url || ''),
          lastModified: nb.lastModified,
        }
        // Jekyll's notebook-jupyter generator emitted the ipynb pair
        // for every notebook language (r included, albeit with the
        // 'etadata' typo leaving it kernel-less); notebook-rmarkdown
        // additionally emitted the .Rmd for language: r. Mirror that:
        // ipynb pair always, .Rmd (+ bibliography) only for r.
        this.emitFile({
          type: 'asset',
          fileName: `${nb.dir}${base}.ipynb`,
          source: mdToIpynb(nb.text, false, opts),
        })
        this.emitFile({
          type: 'asset',
          fileName: `${nb.dir}${base}-course.ipynb`,
          source: mdToIpynb(nb.text, true, opts),
        })
        if (String(nb.fm.notebook?.language || '').toLowerCase() === 'r') {
          this.emitFile({
            type: 'asset',
            fileName: `${nb.dir}${base}.Rmd`,
            source: mdToRmd(nb.text, opts),
          })
          // The Rmd YAML references {topic}-{slug}.bib (Jekyll never
          // actually emitted it: prod returns 404); emit the tutorial
          // bibliography under that name so the download is usable.
          const bibPath = path.join(root, nb.dir, 'tutorial.bib')
          if (fs.existsSync(bibPath)) {
            this.emitFile({
              type: 'asset',
              fileName: `${nb.dir}${base}.bib`,
              source: fs.readFileSync(bibPath),
            })
          }
        }
      }
    },
  }
  return plugin
}

/**
 * Notebook emission, mirroring the Jekyll generators in
 * _plugins/notebook.rb (+ notebook-jupyter.rb / notebook-rmarkdown.rb)
 * as closely as the post-expansion text allows. Key original rules:
 *  - Segmentation (convert_notebook_markdown): only fences whose
 *    language is the notebook language (+ bash for python) open code
 *    cells; every other fence (other languages, fences inside boxes)
 *    stays in the markdown segment and its language tag is stripped.
 *    Empty segments between fences are kept as empty cells.
 *  - A metadata cell (title/byline/license/questions/objectives/
 *    time estimation) is unshifted first, a Key Points + feedback
 *    cell appended last; segment ids are cell-{n} in order.
 *  - Language fixes before rendering: python prefixes bash code-cell
 *    lines with `!`, r strips a leading %%R line, bash strips %%bash,
 *    sql prepends %%sql to each code cell (unless it loads the ext).
 *  - Markdown cells get metadata {editable:false, collapsed:false};
 *    code cells metadata.attributes.classes = [language]. (Ruby wrote
 *    data[2] instead of data2[2], so production files carry the
 *    document's third line there instead of the language; we emit the
 *    intended language, which is also what fixPythonNotebook checks.)
 *  - Solutions: with-solutions wraps them in <details>/<summary>;
 *    the course version was meant to hide them (display:none) — in
 *    production a shallow-clone bug makes both files identical. We
 *    implement the intended display:none (identical segmentation).
 *  - Images were embedded as base64 data URIs (png/jpg/svg) with an
 *    absolute-URL fallback; $ was escaped to &#36; in markdown cells.
 * Deviations forced by the VitePress pipeline: the Jekyll input was
 * raw authored markdown rendered to HTML by kramdown, so production
 * markdown cells hold HTML strings; ours hold markdown source (the
 * post-expansion text is already liquid-free: {% tool %} spans,
 * {% icon %} tags, boxes as <GtnBox>, includes expanded). Kernelspecs
 * follow the intended Ruby values (Ruby's `etadata` typo left r
 * kernel-less and python/sql with empty metadata in production).
 */
interface NbOpts {
  fm: Record<string, any>
  byline: string
  dir: string
  root: string
  url: string
  lastModified: string
}

const NB_SITE = 'https://training.galaxyproject.org/training-material'
// ICONS / ICONS_FA from notebook.rb
const NB_BOX_EMOJI: Record<string, string> = {
  tip: '💡',
  'code-in': '⌨️',
  'code-out': '🖥',
  question: '❓',
  solution: '👁',
  warning: '⚠️',
  comment: '💬',
  feedback: '⁉️',
  details: '💬',
  hands_on: '✏️',
}
const NB_FA_EMOJI: Record<string, string> = {
  'far fa-keyboard': '⌨️',
  'fas fa-laptop-code': '🖥',
  'far fa-comment-dots': '💬',
  'fas fa-info-circle': '💬',
  'far fa-comments': '⁉️',
  'fas fa-pencil-alt': '✏️',
  'far fa-question-circle': '❓',
  'far fa-eye': '👁',
  'far fa-lightbulb': '💡',
  'fas fa-exclamation-triangle': '⚠️',
  'fas fa-wrench': '',
}
// metadata/lang/en.yml box labels
const NB_BOX_LABELS_EN: Record<string, string> = {
  tip: 'Tip',
  hands_on: 'Hands On',
  agenda: 'Agenda',
  'code-in': 'Code In',
  'code-out': 'Code Out',
  comment: 'Comment',
  details: 'Details',
  solution: 'Solution',
  warning: 'Warning',
  question: 'Question',
  feedback: 'Feedback',
  overview: 'Overview',
}
const nbLabelCache = new Map<string, Record<string, string>>()

function nbNormType(t: string): string {
  return t === 'hands-on' ? 'hands_on' : t
}

function nbBoxLabels(opts: NbOpts): Record<string, string> {
  const lang = String(opts.fm.lang || 'en').toLowerCase()
  const cached = nbLabelCache.get(lang)
  if (cached) return cached
  const labels = { ...NB_BOX_LABELS_EN }
  if (lang && lang !== 'en') {
    try {
      const yml = fs.readFileSync(path.join(opts.root, 'metadata/lang', `${lang}.yml`), 'utf8')
      for (const type of Object.keys(labels)) {
        const key = type === 'hands_on' ? 'hands-on' : type
        const m = yml.match(new RegExp(`^${key}:\\s*(?:"([^"]+)"|'([^']+)'|([^\\n#]+))\\s*$`, 'm'))
        if (m) labels[type] = (m[1] || m[2] || m[3]).trim()
      }
    } catch {}
  }
  nbLabelCache.set(lang, labels)
  return labels
}

function nbBoxHeading(type: string, title: string, labels: Record<string, string>): string {
  const norm = nbNormType(type)
  const label =
    labels[norm] || labels[type] || norm.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
  const emoji = NB_BOX_EMOJI[norm] || NB_BOX_EMOJI[type] || ''
  return `### ${emoji ? emoji + ' ' : ''}${label}${title ? ': ' + title : ''}`
}

function nbDecodeTitle(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

/** Ruby cell source shape: lines verbatim, "\n"-terminated except last. */
function splitCellLines(s: string): string[] {
  if (s === '') return []
  const arr = s.split('\n')
  return arr.map((l, i) => (i < arr.length - 1 ? l + '\n' : l))
}

function nbLanguage(opts: NbOpts): string {
  return String(opts.fm.notebook?.language || 'python').toLowerCase()
}

function nbAcceptedLangs(opts: NbOpts): string[] {
  const lang = nbLanguage(opts)
  return lang === 'python' ? [lang, 'bash'] : [lang]
}

/** Resolve an image/link destination for notebook use. Images embed
 *  as base64 data URIs in ipynb (png/jpg/svg, as Jekyll did); other
 *  destinations become absolute production URLs. In Rmd mode relative
 *  destinations are kept (the .Rmd sits next to the tutorial), only
 *  root-relative ones are absolutized. */
function nbResolveDest(dest: string, opts: NbOpts, mode: 'ipynb' | 'rmd', image: boolean): string {
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(dest) || /^(?:data:|mailto:|tel:|#)/i.test(dest)) {
    return dest.startsWith('//') ? 'https:' + dest : dest
  }
  const m = dest.match(/^([^?#]*)([\s\S]*)?$/)
  const p = (m?.[1] || dest).trim()
  const suffix = m?.[2] || ''
  if (!p) return dest
  let rootRel: string
  if (p.startsWith('/training-material/')) rootRel = p.slice('/training-material/'.length)
  else if (p.startsWith('/')) rootRel = p.slice(1)
  else {
    if (mode === 'rmd') return dest
    rootRel = path.posix.normalize(opts.dir + p)
  }
  if (rootRel === '..' || rootRel.startsWith('../')) return dest
  if (image && mode === 'ipynb') {
    const lower = rootRel.toLowerCase()
    const mime = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : lower.endsWith('.svg')
          ? 'image/svg+xml'
          : ''
    if (mime) {
      const file = path.join(opts.root, rootRel)
      try {
        if (fs.statSync(file).isFile()) {
          return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
        }
      } catch {}
    }
  }
  return `${NB_SITE}/${rootRel}${suffix}`
}

/** Inline transforms for one non-fence markdown line: tool/workflow/
 *  citation/icon spans (already expanded by expandLiquid) flattened
 *  to text, <img> tags to markdown images, destinations absolutized
 *  (or embedded), and — ipynb only — $ escaped as &#36;. */
function nbInline(line: string, opts: NbOpts, mode: 'ipynb' | 'rmd'): string {
  let l = line
  // <img ...> -> markdown image
  l = l.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*"([^"]*)"|\bsrc\s*=\s*'([^']*)'/i)
    if (!src) return tag
    const alt = tag.match(/\balt\s*=\s*"([^"]*)"|\balt\s*=\s*'([^']*)'/i)
    const resolved = nbResolveDest(src[1] ?? src[2] ?? '', opts, mode, true)
    return `![${alt?.[1] ?? alt?.[2] ?? ''}](${resolved})`
  })
  // FontAwesome icons (with the visually-hidden companion span that
  // expandLiquid emits) -> emoji, mirroring notebook.rb ICONS_FA.
  l = l.replace(
    /<i class="([^"]+)"[^>]*><\/i>(?:<span class="visually-hidden">[^<]*<\/span>)?/g,
    (_m, cls) => NB_FA_EMOJI[String(cls).trim()] ?? '',
  )
  l = l.replace(/<span class="visually-hidden">[^<]*<\/span>/g, '')
  l = l.replace(/<span class="gtn-icon-missing">([^<]*)<\/span>/g, '$1')
  // {% tool %} / {% workflow %} spans -> bold text (+ version text)
  const flattenStrong = (inner: string) =>
    inner
      .replace(/<i\b[^>]*><\/i>/g, '')
      .replace(/<strong>(.*?)<\/strong>/g, '**$1**')
      .trim()
  l = l.replace(/<span class="(?:tool|workflow)"[^>]*>(.*?)<\/span>/g, (_m, inner) =>
    flattenStrong(String(inner)),
  )
  // {% cite %} spans: ipynb keeps the human label, Rmd wants @key
  l = l.replace(/<span class="citation">(.*?)<\/span>/g, (_m, inner) => {
    const s = String(inner)
    if (mode === 'rmd') {
      const key = s.match(/href="#([^"]+)"/)?.[1] || s.replace(/<[^>]*>/g, '').trim().replace(/^@/, '')
      return key ? `@${key}` : s.replace(/<[^>]*>/g, '')
    }
    return s.replace(/<[^>]*>/g, '')
  })
  // Markdown images (before links so the link regex can skip them)
  l = l.replace(
    /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g,
    (_m, alt, dest, t1, t2) => {
      const resolved = nbResolveDest(String(dest), opts, mode, true)
      const title = t1 ?? t2
      return title && !resolved.startsWith('data:') ? `![${alt}](${resolved} "${title}")` : `![${alt}](${resolved})`
    },
  )
  // Markdown links
  l = l.replace(
    /(?<!!)\[([^\]]+)\]\(\s*([^)\s]+)((?:\s+(?:"[^"]*"|'[^']*'))?)\s*\)/g,
    (_m, text, dest, titleRaw) => `[${text}](${nbResolveDest(String(dest), opts, mode, false)}${titleRaw || ''})`,
  )
  // Reference-link definitions
  l = l.replace(
    /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)(.*)$/,
    (_m, pre, dest, rest) => `${pre}${nbResolveDest(String(dest), opts, mode, false)}${rest}`,
  )
  // Raw HTML href/src root-relative -> absolute production URL
  const absolutizeAttr = (dest: string) =>
    dest.startsWith('/training-material/')
      ? `https://training.galaxyproject.org${dest}`
      : `${NB_SITE}${dest}`
  l = l
    .replace(/(\b(?:href|src)=")(\/[^"]*)"/g, (_m, pre, dest) => `${pre}${absolutizeAttr(String(dest))}"`)
    .replace(/(\b(?:href|src)=')(\/[^']*)'/g, (_m, pre, dest) => `${pre}${absolutizeAttr(String(dest))}'`)
  if (mode === 'ipynb') l = l.replace(/\$/g, '&#36;')
  return l
}

const NB_SOLUTION_DETAILS_OPEN =
  '<br/><details style="border: 2px solid #B8C3EA; margin: 1em 0.2em;padding: 0.5em; cursor: pointer;"><summary>👁 View solution</summary>'
const NB_HIDDEN_OPEN = '<div style="display:none">'

/** Process one markdown segment (fence-aware): <GtnBox> blocks become
 *  box headings (ipynb) / pandoc fenced divs (Rmd), solutions become
 *  <details> (or hidden in the course version), agenda boxes are
 *  hidden (ipynb) / dropped (Rmd, as group_doc_by_first_char does),
 *  and language tags on fences that stay in the segment are stripped
 *  (Ruby's gsub of ```lang -> ```). */
function nbProcessMarkdown(text: string, opts: NbOpts, mode: 'ipynb' | 'rmd', course: boolean): string {
  const labels = nbBoxLabels(opts)
  const accepted = mode === 'ipynb' ? nbAcceptedLangs(opts) : []
  const out: string[] = []
  const stack: string[] = []
  let inFence = false
  let skipAgenda = 0
  const openReplacement = (type: string, title: string, ownLine: boolean): string[] => {
    const norm = nbNormType(type)
    if (mode === 'rmd') {
      return [`:::{.${type}}`, '', nbBoxHeading(type, title, labels), '']
    }
    if (norm === 'solution') {
      const lines = [course ? NB_HIDDEN_OPEN : NB_SOLUTION_DETAILS_OPEN]
      if (title) lines.push('', `**Solution: ${title}**`)
      return lines
    }
    if (norm === 'agenda') return [NB_HIDDEN_OPEN]
    if (ownLine) return [nbBoxHeading(type, title, labels)]
    const label = labels[norm] || type
    return [`**${label}${title ? ': ' + title : ''}**`]
  }
  const closeReplacement = (type: string): string => {
    const norm = nbNormType(type)
    if (mode === 'rmd') return ':::'
    if (norm === 'solution') return course ? '</div>' : '</details>'
    if (norm === 'agenda') return '</div>'
    return ''
  }
  for (const line of text.split('\n')) {
    if (skipAgenda) {
      if (/^\s*<GtnBox[\s>]/.test(line)) skipAgenda++
      else if (/^\s*<\/GtnBox>/.test(line)) {
        skipAgenda--
        if (skipAgenda === 0) out.push('')
      }
      continue
    }
    if (!inFence && /^\s{0,3}```/.test(line)) {
      inFence = true
      if (mode === 'rmd' && /^\s{0,3}```[Rr](?:\s|$)/.test(line)) {
        out.push('```{r}')
      } else {
        const fm2 = line.match(/^(\s{0,3})```([^\s`]*)\s*$/)
        if (fm2 && accepted.includes(fm2[2].toLowerCase())) out.push(`${fm2[1]}\`\`\``)
        else out.push(line)
      }
      continue
    }
    if (inFence) {
      out.push(line)
      if (/^\s{0,3}```\s*$/.test(line)) inFence = false
      continue
    }
    const own = line.match(/^\s*<GtnBox\s+type="([^"]+)"(?:\s+title="([^"]*)")?\s*>\s*$/)
    if (own) {
      const type = own[1]
      const title = nbDecodeTitle(own[2] || '').trim()
      if (mode === 'rmd' && nbNormType(type) === 'agenda') {
        skipAgenda = 1
        continue
      }
      stack.push(type)
      out.push(...openReplacement(type, title, true))
      continue
    }
    if (/^\s*<\/GtnBox>\s*$/.test(line)) {
      out.push(closeReplacement(stack.pop() || ''))
      continue
    }
    let l = line
    if (l.includes('<GtnBox') || l.includes('</GtnBox>')) {
      l = l
        .replace(/<GtnBox\s+type="([^"]+)"(?:\s+title="([^"]*)")?\s*>/g, (_m, t, ti) => {
          stack.push(String(t))
          return openReplacement(String(t), nbDecodeTitle(String(ti || '')).trim(), false).join('\n')
        })
        .replace(/<\/GtnBox>/g, () => closeReplacement(stack.pop() || ''))
    }
    out.push(nbInline(l, opts, mode))
  }
  return out.join('\n')
}

function nbTrimEdges(lines: string[]): string[] {
  const a = [...lines]
  while (a.length && a[0].trim() === '') a.shift()
  while (a.length && a[a.length - 1].trim() === '') a.pop()
  return a
}

function nbPlainTitle(opts: NbOpts): string {
  return String(opts.fm.title || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function nbMetadataCellSource(opts: NbOpts): string[] {
  const fm = opts.fm
  const license = fm.license || 'CC-BY'
  const list = (xs: any) =>
    (Array.isArray(xs) ? xs : []).map((x: any) => `- ${String(x)}\n`)
  const header = [
    '<div style="border: 2px solid #8A9AD0; margin: 1em 0.2em; padding: 0.5em;">\n\n',
    `# ${nbPlainTitle(opts)}\n`,
    '\n',
    `by ${opts.byline}\n`,
    '\n',
    `${license} licensed content from the [Galaxy Training Network](https://training.galaxyproject.org/)\n`,
    '\n',
    '**Objectives**\n',
    '\n',
    ...list(fm.questions),
    '\n',
    '**Objectives**\n',
    '\n',
    ...list(fm.objectives),
    '\n',
    `**Time Estimation: ${fm.time_estimation ?? ''}**\n`,
    '\n',
    '</div>\n',
  ]
  const processed = nbProcessMarkdown(header.join(''), opts, 'ipynb', false)
  return splitCellLines(nbTrimEdges(processed.split('\n')).join('\n'))
}

function nbFinalCellSource(opts: NbOpts): string[] {
  const kps: any[] = Array.isArray(opts.fm.key_points) ? opts.fm.key_points : []
  return [
    '# Key Points\n\n',
    ...kps.map((k: any) => `- ${String(k)}\n`),
    '\n# Congratulations on successfully completing this tutorial!\n\n',
    `Please [fill out the feedback on the GTN website](https://training.galaxyproject.org/training-material${opts.url}#feedback) and check there for further resources!\n`,
  ]
}

function nbKernelMetadata(lang: string): Record<string, any> {
  switch (lang) {
    case 'bash':
      return {
        kernelspec: { display_name: 'Bash', language: 'bash', name: 'bash' },
        language_info: {
          codemirror_mode: 'shell',
          file_extension: '.sh',
          mimetype: 'text/x-sh',
          name: 'bash',
        },
      }
    case 'r':
      // Intended fixRNotebook values (production lost them to the
      // `notebook['etadata']` typo, leaving metadata {}).
      return {
        kernelspec: { display_name: 'R', language: 'R', name: 'r' },
        language_info: {
          codemirror_mode: 'r',
          file_extension: '.r',
          mimetype: 'text/x-r-source',
          name: 'R',
          pygments_lexer: 'r',
          version: '4.1.0',
        },
      }
    default:
      // python (and sql, whose %%sql magic runs in a python kernel).
      // Production left these {} (fixPythonNotebook/fixSqlNotebook set
      // no kernelspec); a python3 kernelspec is what Jupyter expects.
      return {
        kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
        language_info: {
          codemirror_mode: 'ipython3',
          file_extension: '.py',
          mimetype: 'text/x-python',
          name: 'python',
          pygments_lexer: 'ipython3',
        },
      }
  }
}

/** Markdown -> .ipynb mirroring _plugins/notebook.rb
 *  convert_notebook_markdown + notebook-jupyter.rb. */
function mdToIpynb(md: string, courseVersion: boolean, opts: NbOpts): string {
  const lang = nbLanguage(opts)
  const accepted = nbAcceptedLangs(opts)
  type Seg = { type: 'markdown' | 'code'; lang: string; lines: string[] }
  const segs: Seg[] = []
  let buf: string[] = []
  let inCode = false
  let codeLang = ''
  let mdFence = false
  let boxDepth = 0
  for (const line of md.split('\n')) {
    // Ruby: /^```(#{accepted_languages.join('|')})\s*$/ — column-0 only,
    // so list-indented fences stay in markdown cells (SQL tutorial).
    if (!inCode && boxDepth === 0 && !mdFence) {
      const m = line.match(/^```([^\s`]*)\s*$/)
      if (m && accepted.includes(m[1].toLowerCase())) {
        segs.push({ type: 'markdown', lang: '', lines: buf })
        buf = []
        inCode = true
        codeLang = m[1]
        continue
      }
    }
    if (inCode) {
      if (/^```\s*$/.test(line)) {
        segs.push({ type: 'code', lang: codeLang, lines: buf })
        buf = []
        inCode = false
        codeLang = ''
      } else {
        buf.push(line)
      }
      continue
    }
    buf.push(line)
    if (!mdFence && /^\s{0,3}```/.test(line)) mdFence = true
    else if (mdFence && /^\s{0,3}```\s*$/.test(line)) mdFence = false
    else if (!mdFence) {
      if (/^\s*<GtnBox[\s>]/.test(line)) boxDepth++
      else if (/^\s*<\/GtnBox>/.test(line)) boxDepth = Math.max(0, boxDepth - 1)
    }
  }
  segs.push({ type: inCode ? 'code' : 'markdown', lang: codeLang, lines: buf })

  const cells: any[] = [
    {
      id: 'metadata',
      cell_type: 'markdown',
      metadata: { editable: false, collapsed: false },
      source: nbMetadataCellSource(opts),
    },
  ]
  segs.forEach((seg, idx) => {
    if (seg.type === 'code') {
      let body = [...seg.lines]
      const segLang = seg.lang.toLowerCase()
      if (lang === 'python' && segLang === 'bash') {
        body = body.map((l) => (l.trim() === '' || l.startsWith('!') ? l : `!${l}`))
      } else if (lang === 'r' && body[0]?.trim() === '%%R') {
        body = body.slice(1)
      } else if (lang === 'bash' && body[0]?.trim() === '%%bash') {
        body = body.slice(1)
      } else if (
        lang === 'sql' &&
        body[0]?.trim() !== '%%sql' &&
        !body.join('\n').includes('load_ext')
      ) {
        body = ['%%sql', ...body]
      }
      cells.push({
        id: `cell-${idx}`,
        cell_type: 'code',
        execution_count: null,
        metadata: { attributes: { classes: [seg.lang], id: '' } },
        outputs: [],
        source: splitCellLines(body.join('\n')),
      })
    } else {
      const processed = nbProcessMarkdown(seg.lines.join('\n'), opts, 'ipynb', courseVersion)
      cells.push({
        id: `cell-${idx}`,
        cell_type: 'markdown',
        metadata: { editable: false, collapsed: false },
        source: splitCellLines(nbTrimEdges(processed.split('\n')).join('\n')),
      })
    }
  })
  cells.push({
    id: 'final-ending-cell',
    cell_type: 'markdown',
    metadata: { editable: false, collapsed: false },
    source: nbFinalCellSource(opts),
  })
  return JSON.stringify(
    { cells, metadata: nbKernelMetadata(lang), nbformat: 4, nbformat_minor: 5 },
    null,
    2,
  )
}

/** Markdown -> .Rmd mirroring _plugins/notebook.rb render_rmarkdown:
 *  group_doc_by_first_char's blockquote->::: conversion becomes
 *  <GtnBox>->::: here (agenda boxes dropped, as there), {% icon %}
 *  tags are already emoji-mapped by nbInline, ```R becomes ```{r},
 *  and the YAML header + Introduction/References/Key Points framing
 *  matches the original. */
function mdToRmd(md: string, opts: NbOpts): string {
  const body = nbTrimEdges(nbProcessMarkdown(md, opts, 'rmd', false).split('\n')).join('\n')
  const dirParts = opts.dir.split('/').filter(Boolean)
  const bibliography =
    dirParts.length >= 4 ? `${dirParts[1]}-${dirParts[3]}.bib` : 'tutorial.bib'
  const license = opts.fm.license || 'CC-BY'
  const author = `${opts.byline}, ${license} licensed content from the [Galaxy Training Network](https://training.galaxyproject.org/)`
  const outputBlock = [
    '  html_notebook:',
    '    toc: true',
    '    toc_depth: 2',
    '    css: gtn.css',
    '    toc_float:',
    '      collapsed: false',
    '      smooth_scroll: false',
    '  word_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    latex_engine: xelatex',
    '  pdf_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    latex_engine: xelatex',
    '  html_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    css: gtn.css',
    '    toc_float:',
    '      collapsed: false',
    '      smooth_scroll: false',
  ]
  const yaml = [
    `title: ${JSON.stringify(nbPlainTitle(opts))}`,
    `author: ${JSON.stringify(author)}`,
    `bibliography: ${JSON.stringify(bibliography)}`,
    'output:',
    ...outputBlock,
    `date: ${JSON.stringify(opts.lastModified)}`,
    'link-citations: true',
    'anchor_sections: true',
    'code_download: true',
  ].join('\n')
  const kps: any[] = Array.isArray(opts.fm.key_points) ? opts.fm.key_points : []
  return [
    '---',
    yaml,
    '---',
    '# Introduction',
    '',
    body,
    '',
    '# References',
    '',
    '<div id="refs"></div>',
    '',
    '# Key Points',
    ...(kps.length ? ['', ...kps.map((k: any) => `- ${String(k)}`)] : []),
    '',
    '# Congratulations on successfully completing this tutorial!',
    '',
    `Please [fill out the feedback on the GTN website](https://training.galaxyproject.org/training-material${opts.url}#feedback) and check there for further resources!`,
    '',
  ].join('\n')
}

/** Minimal deterministic ZIP writer (STORE, no compression, no
 *  external deps) for RO-Crate emission. DOS timestamps fixed at
 *  2024-01-01 so output is byte-stable for unchanged inputs. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function zipStore(files: { name: string; data: Buffer }[]): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  // 2024-01-01 00:00:00 DOS date/time: ((2024-1980)<<9)|(1<<5)|1, time 0
  const dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1
  const dosTime = 0
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x800, 6) // UTF-8 filename flag
    local.writeUInt16LE(0, 8) // STORE
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(f.data.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBuf, f.data)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x800, 8)
    cen.writeUInt16LE(0, 10)
    cen.writeUInt16LE(dosTime, 12)
    cen.writeUInt16LE(dosDate, 14)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(f.data.length, 20)
    cen.writeUInt32LE(f.data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += 30 + nameBuf.length + f.data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, centralBuf, end])
}

export function copyAbsoluteAssetsPlugin(
  root: string,
  absRefs: Set<string>,
  extraRefs: string[] = [],
  opts: { extraDirs?: string[]; news?: any[]; geojson?: string } = {},
): Plugin {
  const xmlEsc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  let isProd = false
  let isSsr = false
  let outDir = path.join(root, '.vitepress', 'dist')
  // Copied .css files must NOT enter the Rollup bundle via emitFile:
  // VitePress alpha links only the FIRST .css asset in bundle output
  // as the page stylesheet (render.ts cssChunk), and a copied file
  // (assets/css/bootstrap.min.css) sorts ahead of the generated
  // assets/style.<hash>.css, leaving every built page unstyled (dev
  // is unaffected: Vite injects CSS from JS modules). Defer CSS
  // copies to closeBundle and write them to disk directly instead.
  const deferredCss = new Map<string, string>()
  return {
    name: 'gtn-copy-assets',
    apply: 'build',
    configResolved(config: any) {
      isProd = config.mode === 'production'
      isSsr = Boolean(config.build?.ssr)
      if (!isSsr && config.build?.outDir) outDir = config.build.outDir
    },
    closeBundle() {
      if (isSsr) return
      for (const [clean, src] of deferredCss) {
        try {
          const dest = path.join(outDir, clean)
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          fs.copyFileSync(src, dest)
        } catch {}
      }
    },
    generateBundle(_options: any, bundle: Record<string, any>) {
      const emitCopy = (fileName: string, src: string) => {
        const clean = path.posix.normalize(fileName.split(/[?#]/)[0])
        // Never clobber a file an earlier plugin already emitted at the
        // same path (rendered slides decks, generated notebooks): the
        // source copy would otherwise overwrite the rendered output
        // for exactly those decks that prose links reference.
        if (Object.prototype.hasOwnProperty.call(bundle, clean)) return
        // Deck sources are Jekyll templates rendered by gtnMdPlugin;
        // never copy one verbatim (raw frontmatter/Liquid deck in
        // dist). If gtnMdPlugin did not render it (excluded topic in
        // a subset build), leave it absent rather than wrong.
        if (/^topics\/.*\/slides(_[A-Z]+)*\.html$/.test(clean)) return
        if (/\.css$/i.test(clean)) deferredCss.set(clean, src)
        else this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(src) })
      }
      // Video library data for videos/index.html (mirrors the
      // watch.html construction below + get_videos_for_videos_page):
      // per topic, automated_videos (video:true slides decks) and
      // manual_videos (latest recording + latest slides recording).
      // Includes draft tutorials (list_all_materials), respecting
      // subset topic filters.
      const buildVideoLibraryData = (vdata: any): Record<string, any> => {
        const libraryData: Record<string, any> = {}
        const idList = (v: any): string[] =>
          (Array.isArray(v) ? v : [])
            .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
            .filter(Boolean)
        const readPageFm = (rel: string): Record<string, any> => {
          try {
            return parseFrontmatter(dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8'))).fm
          } catch {
            return {}
          }
        }
        const titleOf = (f: any): string =>
          f?.title ? String(f.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : ''
        const latest = (arr: any[]) =>
          [...arr].sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || ''))).at(-1)
        const addMaterial = (topic: string, slug: string, liteTitle: string) => {
          const tutFm = readPageFm(`topics/${topic}/tutorials/${slug}/tutorial.md`)
          const sliFm = readPageFm(`topics/${topic}/tutorials/${slug}/slides.html`)
          const isVideo = sliFm.video === true || sliFm.video === 'true'
          const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
          const srecs = [
            ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
            ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
            ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
          ]
          if (!isVideo && !recs.length && !srecs.length) return
          const entry = (libraryData[topic] ??= {
            topic_id: topic,
            topic_name: vdata.topics?.[topic]?.title || topic,
            automated_videos: [] as any[],
            manual_videos: [] as any[],
          })
          if (isVideo) {
            const vid = `${topic}/tutorials/${slug}/slides`
            entry.automated_videos.push({
              title: titleOf(sliFm) || titleOf(tutFm) || liteTitle,
              vid,
              type: 'internal',
              speakers: ['awspolly'],
              captioners: idList(sliFm.contributions?.authorship || tutFm.contributions?.authorship || tutFm.contributors),
              cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
            })
          }
          const pushManual = (arr: any[]) => {
            if (!arr.length) return
            const rec = latest(arr)
            if (!rec?.youtube_id) return
            entry.manual_videos.push({
              title: titleOf(sliFm) || titleOf(tutFm) || liteTitle,
              vid: String(rec.youtube_id),
              type: 'youtube',
              speakers: idList(rec.speakers),
              captioners: idList(rec.captioners),
              cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
            })
          }
          pushManual(srecs)
          pushManual(recs)
        }
        for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
          for (const lite of lites || []) addMaterial(topic, lite.slug, lite.title)
        }
        const onlyV = onlyTopics()
        let topicDirs: string[] = []
        try {
          topicDirs = fs.readdirSync(path.join(root, 'topics'))
        } catch {}
        for (const topic of topicDirs.sort()) {
          if (onlyV && !onlyV.includes(topic)) continue
          const known = new Set(((vdata.tutorialsByTopic || {})[topic] || []).map((x: any) => x.slug))
          let slugs: string[] = []
          try {
            slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
          } catch {
            continue
          }
          for (const slug of slugs.sort()) {
            if (!known.has(slug)) addMaterial(topic, slug, slug)
          }
        }
        for (const k of Object.keys(libraryData)) {
          if (!libraryData[k].automated_videos.length) delete libraryData[k].automated_videos
          if (!libraryData[k].manual_videos.length) delete libraryData[k].manual_videos
        }
        return libraryData
      }
      // Production full builds must fail loudly on missing referenced
      // assets (sparse trees are a dev/subset workflow). Subset builds
      // (GTN_ONLY_TOPIC set) stay tolerant by design.
      const strict =
        isProd && !process.env.GTN_ONLY_TOPIC && !process.env.GTN_ONLY_TOPICS
      const missing: string[] = []
      for (const ref of new Set([...absRefs, ...extraRefs])) {
        const clean = ref.split(/[?#]/)[0]
        const src = path.join(root, clean)
        try {
          if (fs.existsSync(src) && fs.statSync(src).isFile()) {
            if (clean === 'videos/watch.html') {
              // Static copy of a Jekyll-templated page: strip frontmatter
              // and embed the data its inline script expects (mirrors
              // get_videos_for_videos_page + site.data.contributors).
              if (!Object.prototype.hasOwnProperty.call(bundle, clean)) {
                const vdata: any = scanSite(root)
                const libraryData: Record<string, any> = {}
                const idList = (v: any): string[] =>
                  (Array.isArray(v) ? v : [])
                    .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
                    .filter(Boolean)
                const readPageFm = (rel: string): Record<string, any> => {
                  try {
                    return parseFrontmatter(
                      dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')),
                    ).fm
                  } catch {
                    return {}
                  }
                }
                const titleOf = (f: any): string =>
                  f?.title ? String(f.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : ''
                for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
                  for (const lite of lites || []) {
                    const tutFm = lite.handsOn
                      ? readPageFm(`topics/${topic}/tutorials/${lite.slug}/tutorial.md`)
                      : {}
                    const sliFm = lite.slides
                      ? readPageFm(`topics/${topic}/tutorials/${lite.slug}/slides.html`)
                      : {}
                    const isVideo = sliFm.video === true || sliFm.video === 'true'
                    const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
                    const srecs = [
                      ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
                      ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
                      // Slides decks carry their recordings under
                      // fm.recordings (e.g. atac-seq slides.html);
                      // recordingsPageHtml treats those as slides
                      // recordings too.
                      ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
                    ]
                    if (!isVideo && !recs.length && !srecs.length) continue
                    const entry = (libraryData[topic] ??= {
                      topic_id: topic,
                      topic_name: vdata.topics?.[topic]?.title || topic,
                      automated_videos: [] as any[],
                      manual_videos: [] as any[],
                    })
                    if (isVideo) {
                      const vid = `${topic}/tutorials/${lite.slug}/slides`
                      entry.automated_videos.push({
                        title: titleOf(sliFm) || lite.title,
                        vid,
                        type: 'internal',
                        speakers: ['awspolly'],
                        captioners: idList(
                          sliFm.contributions?.authorship ||
                            tutFm.contributions?.authorship ||
                            tutFm.contributors,
                        ),
                        cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
                      })
                    }
                    const pushManual = (arr: any[]) => {
                      if (!arr.length) return
                      const rec = [...arr]
                        .sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')))
                        .at(-1)
                      if (!rec?.youtube_id) return
                      entry.manual_videos.push({
                        title: titleOf(sliFm) || titleOf(tutFm) || lite.title,
                        vid: String(rec.youtube_id),
                        type: 'youtube',
                        speakers: idList(rec.speakers),
                        captioners: idList(rec.captioners),
                        cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
                      })
                    }
                    pushManual(srecs)
                    pushManual(recs)
                  }
                }
                // Draft tutorials (absent from tutorialsByTopic) are
                // included by Ruby's get_videos_for_videos_page
                // (list_all_materials): add their automated/manual
                // videos too, respecting subset topic filters.
                {
                  const onlyW = onlyTopics()
                  let topicDirs: string[] = []
                  try {
                    topicDirs = fs.readdirSync(path.join(root, 'topics'))
                  } catch {}
                  for (const topic of topicDirs.sort()) {
                    if (onlyW && !onlyW.includes(topic)) continue
                    const known = new Set(
                      ((vdata.tutorialsByTopic || {})[topic] || []).map((x: any) => x.slug),
                    )
                    let slugs: string[] = []
                    try {
                      slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
                    } catch {
                      continue
                    }
                    for (const slug of slugs.sort()) {
                      if (known.has(slug)) continue
                      const tutFm = readPageFm(`topics/${topic}/tutorials/${slug}/tutorial.md`)
                      const sliFm = readPageFm(`topics/${topic}/tutorials/${slug}/slides.html`)
                      const isVideo = sliFm.video === true || sliFm.video === 'true'
                      const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
                      const srecs = [
                        ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
                        ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
                        ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
                      ]
                      if (!isVideo && !recs.length && !srecs.length) continue
                      const entry = (libraryData[topic] ??= {
                        topic_id: topic,
                        topic_name: vdata.topics?.[topic]?.title || topic,
                        automated_videos: [] as any[],
                        manual_videos: [] as any[],
                      })
                      if (isVideo) {
                        const vid = `${topic}/tutorials/${slug}/slides`
                        entry.automated_videos.push({
                          title: titleOf(sliFm) || String(tutFm.title || slug),
                          vid,
                          type: 'internal',
                          speakers: ['awspolly'],
                          captioners: idList(
                            sliFm.contributions?.authorship || tutFm.contributions?.authorship || tutFm.contributors,
                          ),
                          cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
                        })
                      }
                      const pushManualD = (arr: any[]) => {
                        if (!arr.length) return
                        const rec = [...arr]
                          .sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')))
                          .at(-1)
                        if (!rec?.youtube_id) return
                        entry.manual_videos.push({
                          title: titleOf(sliFm) || titleOf(tutFm) || slug,
                          vid: String(rec.youtube_id),
                          type: 'youtube',
                          speakers: idList(rec.speakers),
                          captioners: idList(rec.captioners),
                          cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
                        })
                      }
                      pushManualD(srecs)
                      pushManualD(recs)
                    }
                  }
                }
                for (const k of Object.keys(libraryData)) {
                  if (!libraryData[k].automated_videos.length) delete libraryData[k].automated_videos
                  if (!libraryData[k].manual_videos.length) delete libraryData[k].manual_videos
                }
                const jsJson = (v: any) => JSON.stringify(v).replace(/</g, '\\u003c')
                let html = parseFrontmatter(fs.readFileSync(src, 'utf8')).body
                html = html
                  .replace(
                    /\{\{\s*site\s*\|\s*get_videos_for_videos_page\s*\|\s*jsonify\s*\}\}/g,
                    jsJson(libraryData),
                  )
                  .replace(
                    /\{\{\s*site\.data\.contributors\s*\|\s*jsonify\s*\}\}/g,
                    jsJson(vdata.contributors || {}),
                  )
                  .replace(/\{%-?\s*link\s+videos\/index\.md\s*-?%\}/g, '/training-material/videos/index.html')
                  .replace(/\{\{\s*site\.baseurl\s*\}\}/g, '/training-material')
                this.emitFile({ type: 'asset', fileName: clean, source: html })
              }
            } else if (clean === 'videos/index.html') {
              // Video library listing (linked from watch.html): the
              // authored page is a Liquid loop over
              // get_videos_for_videos_page. Render it from the same
              // library data instead of copying the raw template.
              if (!Object.prototype.hasOwnProperty.call(bundle, clean)) {
                const vdata: any = scanSite(root)
                const lib = buildVideoLibraryData(vdata)
                const badgeHtml = (idRaw: string): string => {
                  const id = String(idRaw)
                  const person = (vdata.contributors || {})[id]
                  const name = xmlEsc(String(person?.shortName || person?.name || id))
                  let avatar = `https://avatars.githubusercontent.com/${id}?s=36`
                  if (person?.avatarUrl) {
                    const a = String(person.avatarUrl)
                    avatar = /^https?:\/\//.test(a)
                      ? a.replace(/\?s=72$/, '?s=36')
                      : '/training-material/' + a.replace(/^\//, '')
                  }
                  return `<a href="/training-material/hall-of-fame/${xmlEsc(id)}/" class="contributor-badge-inline contributor-${xmlEsc(id)}"><img src="${xmlEsc(avatar)}" alt="${name} avatar" width="36" class="avatar" /> ${name}</a>`
                }
                const itemHtml = (video: any, kind: 'automated' | 'manual'): string => {
                  const href =
                    kind === 'automated'
                      ? `/training-material/videos/watch.html?v=${xmlEsc(String(video.vid))}&amp;utm_source=videos_page&amp;utm_medium=automated_video&amp;utm_campaign=`
                      : `/training-material/videos/watch.html?v=${xmlEsc(String(video.vid))}&amp;utm_source=videos_page&amp;utm_medium=manual_video&amp;utm_campaign=&amp;player=youtube`
                  const people = (kind === 'automated' ? video.captioners : video.speakers) || []
                  const badges = people.map(badgeHtml).join(' ')
                  const cover = `<div class="cover"><img src="${xmlEsc(String(video.cover || ''))}" width="200px" alt="cover"/></div>`
                  const detail = `<div><div class="title">${xmlEsc(String(video.title || ''))}</div><div class="description">${badges}</div></div>`
                  return kind === 'automated'
                    ? `<div class="pl-item"><a href="${href}">${cover}${detail}</a></div>`
                    : `<div class="pl-item"><a href="${href}">${cover}</a>${detail}</div>`
                }
                const sections = Object.keys(lib)
                  .sort()
                  .map((k) => {
                    const t = lib[k]
                    let s = `<h2 id="${xmlEsc(String(t.topic_id))}">${xmlEsc(String(t.topic_name))}</h2>\n`
                    if (t.automated_videos?.length)
                      s += `<h3>Automated Videos from Slides</h3>\n<div class="playlist">\n${t.automated_videos.map((v: any) => itemHtml(v, 'automated')).join('\n')}\n</div>\n`
                    if (t.manual_videos?.length)
                      s += `<h3>Human Recordings</h3>\n<div class="playlist">\n${t.manual_videos.map((v: any) => itemHtml(v, 'manual')).join('\n')}\n</div>\n`
                    return s
                  })
                  .join('\n')
                const intro = parseFrontmatter(fs.readFileSync(src, 'utf8')).body
                  .split(/\{%-?\s*assign\s+vids\b/)[0]
                  .trim()
                const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>GTN Video Library</title>
<style>
body{font-family:sans-serif;margin:2rem auto;max-width:1100px;padding:0 1rem}
.playlist{display:flex;flex-wrap:wrap;gap:1rem}
.pl-item{width:220px}
.pl-item img{max-width:100%}
.contributor-badge-inline img{width:36px;height:36px;border-radius:50%;vertical-align:middle}
</style>
</head>
<body>
<h1>GTN Video Library</h1>
${intro}
${sections}
</body>
</html>
`
                this.emitFile({ type: 'asset', fileName: clean, source: html })
              }
            } else if (
              clean === 'search-tools.html' ||
              clean === 'workflows/list.html' ||
              clean === 'workflows/embed.html' ||
              clean === 'stats/top-tools.html'
            ) {
              // Raw Liquid/JS templates: rendered data-backed from the
              // generated-files map emitted below (mirrors the old
              // Jekyll pages); never copied verbatim.
            } else {
              emitCopy(clean, src)
            }
          } else if (strict && !fs.existsSync(src)) {
            // Only real asset files count: absRefs also collects page
            // links (.html) and code-example fragments, which are not
            // source files. Files emitted by this build (.ipynb/.Rmd
            // notebooks, feeds) don't exist on disk either.
            // Strict scope: site-chrome assets under assets/ only.
            // Topic content files (workflows, images) missing in prod
            // still fail via Vite's import resolution for markdown
            // images; raw-HTML/workflow links degrade (upstream
            // content bugs, e.g. metatranscriptomics .ga references).
            const isAssetFile =
              clean.startsWith('assets/') &&
              !clean.includes('${') &&
              !clean.includes('`') &&
              /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|css|m?js)$/i.test(clean)
            if (isAssetFile) missing.push(clean)
          }
        } catch {}
      }
      if (missing.length) {
        const list = [...new Set(missing)].sort()
        throw new Error(
          `Production build: ${list.length} referenced asset(s) missing from source tree ` +
            `(sparse checkout? use the dev server or a GTN_ONLY_TOPIC subset build):\n` +
            list.slice(0, 20).join('\n') +
            (list.length > 20 ? `\n… and ${list.length - 20} more` : ''),
        )
      }
      // static directories (quiz app etc.)
      const walk = (dir: string, rel: string) => {
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const e of entries) {
          const p = path.join(dir, e.name)
          const r = `${rel}/${e.name}`
          if (e.isDirectory()) walk(p, r)
          else if (e.isFile()) {
            try {
              emitCopy(r, p)
            } catch {}
          }
        }
      }
      for (const d of opts.extraDirs || []) walk(path.join(root, d), d)

      // Atom feed of recent news (mirrors _plugins/feeds.rb main feed)
      if (opts.news?.length) {
        const siteUrl = 'https://training.galaxyproject.org/training-material'
        const items = opts.news
          .slice(0, 20)
          .map(
            (n: any) => `  <entry>
    <title>${xmlEsc(n.title)}</title>
    <link href="${xmlEsc(siteUrl + n.url)}"/>
    <id>${xmlEsc(siteUrl + n.url)}</id>
    <updated>${n.date}T00:00:00Z</updated>
    <summary>${xmlEsc(n.excerpt || '')}</summary>
  </entry>`,
          )
          .join('\n')
        const feed = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Galaxy Training Network News</title>
  <link href="${siteUrl}/feed.xml" rel="self"/>
  <link href="${siteUrl}/news.html"/>
  <id>${siteUrl}/feed.xml</id>
  <updated>${opts.news[0].date}T00:00:00Z</updated>
${items}
</feed>
`
        this.emitFile({ type: 'asset', fileName: 'feed.xml', source: feed })
      }
      if (opts.geojson) {
        this.emitFile({ type: 'asset', fileName: 'api/contributors.geojson', source: opts.geojson })
      }
      // api/videos.json for /videos/watch.html (mirrors _plugins/api.rb
      // + TopicFilter.list_videos: slides materials with video: true).
      try {
        const vdata: any = scanSite(root)
        const videos: { id: string; topic: string; title: string }[] = []
        const seenV = new Set<string>()
        for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
          for (const lite of lites || []) {
            if (!lite.slides) continue
            const id = `${topic}/tutorials/${lite.slug}/slides`
            if (seenV.has(id)) continue
            let sfm: Record<string, any> = {}
            try {
              sfm = parseFrontmatter(
                dedupeFrontmatter(
                  fs.readFileSync(
                    path.join(root, 'topics', topic, 'tutorials', lite.slug, 'slides.html'),
                    'utf8',
                  ),
                ),
              ).fm
            } catch {}
            if (!(sfm.video === true || sfm.video === 'true')) continue
            seenV.add(id)
            const stitle = sfm.title
              ? String(sfm.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
              : ''
            videos.push({
              id,
              topic: vdata.topics?.[topic]?.title || topic,
              title: stitle || lite.title,
            })
          }
        }
        // Draft tutorials are absent from tutorialsByTopic but Ruby's
        // list_videos (process_pages) includes their video:true slides
        // (verified on the old site's videos.json). Walk slides.html
        // files not covered above, respecting subset topic filters.
        {
          const onlyV = onlyTopics()
          let topicDirs: string[] = []
          try {
            topicDirs = fs.readdirSync(path.join(root, 'topics'))
          } catch {}
          for (const topic of topicDirs.sort()) {
            if (onlyV && !onlyV.includes(topic)) continue
            let slugs: string[] = []
            try {
              slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
            } catch {
              continue
            }
            for (const slug of slugs.sort()) {
              const id = `${topic}/tutorials/${slug}/slides`
              if (seenV.has(id)) continue
              let sfm: Record<string, any> = {}
              try {
                sfm = parseFrontmatter(
                  dedupeFrontmatter(
                    fs.readFileSync(path.join(root, 'topics', topic, 'tutorials', slug, 'slides.html'), 'utf8'),
                  ),
                ).fm
              } catch {
                continue
              }
              if (!(sfm.video === true || sfm.video === 'true')) continue
              seenV.add(id)
              const stitle = sfm.title
                ? String(sfm.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
                : ''
              videos.push({ id, topic: vdata.topics?.[topic]?.title || topic, title: stitle || slug })
            }
          }
        }
        this.emitFile({
          type: 'asset',
          fileName: 'api/videos.json',
          source: JSON.stringify(videos, null, 2) + '\n',
        })
      } catch {}
      // robots.txt: authored robots.html is a Jekyll template
      // (permalink: robots.txt + a Liquid fork conditional), so
      // copying it verbatim served raw frontmatter/Liquid at
      // /robots.html and no /robots.txt at all. Emit the rendered
      // galaxyproject branch (config gtn_fork == 'galaxyproject').
      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: 'User-agent: *\nAllow: /\n\nDisallow: /archive/\nDisallow: /api/\n',
      })
      // Legacy search page URL → VitePress search launcher page.
      this.emitFile({
        type: 'asset',
        fileName: 'search2.html',
        source:
          '<!DOCTYPE html><html><head><meta charset="utf-8">' +
          '<meta http-equiv="refresh" content="0; url=/training-material/search.html">' +
          '<title>Search — Galaxy Training</title></head><body>' +
          '<p>Search moved to <a href="/training-material/search.html">the search page</a>.</p>' +
          '</body></html>',
      })
      // Old Jekyll news permalinks (/news/Y/M/D/<slug>.html) referenced
      // from prose across the site -> redirect to the VP post URLs.
      if (opts.news?.length) {
        for (const n of opts.news as any[]) {
          const m = String(n.url || '').match(
            /^\/news\/_posts\/(\d{4})-(\d{2})-(\d{2})-(.+)\.html$/,
          )
          if (!m) continue
          const target = `news/${m[1]}/${m[2]}/${m[3]}/${m[4]}.html`
          if (Object.prototype.hasOwnProperty.call(bundle, target)) continue
          const dest = `https://training.galaxyproject.org/training-material${n.url}`
          this.emitFile({
            type: 'asset',
            fileName: target,
            source:
              '<!DOCTYPE html><html><head><meta charset="utf-8">' +
              `<meta http-equiv="refresh" content="0; url=${dest}">` +
              '<title>News — Galaxy Training</title></head><body>' +
              `<p>Moved to <a href="${dest}">the news post</a>.</p>` +
              '</body></html>',
          })
        }
      }

      // ---- Jekyll-generated feeds/pages (bundle emission) ----
      // Mirrors, by URL:
      //  * _plugins/feeds.rb generate_topic_feeds: per-topic Atom at
      //    topics/<topic>/feed.xml (+ feed.w.xml widget variant and
      //    feed.w.html XSLT-rendered widget page), items from the
      //    TopicFilter date bucket (tutorials, slides, recordings,
      //    workflows, events tagged with the topic).
      //  * _plugins/generator-workflows.rb + _layouts/workflow*.html:
      //    one page per .ga (workflows/<name>.html) and the
      //    workflows/index.html list table. Authored workflows/
      //    index.md files exist for every tutorial with workflows,
      //    but VitePress renders them empty (no workflow-list layout
      //    handling), so an existing bundle page without a <table>
      //    has its source replaced here; pages that already contain
      //    a table were built by other means and are left untouched,
      //    as is any other pre-existing bundle entry. VitePress
      //    renders authored pages to dist AFTER bundle generation,
      //    overwriting emitted assets at the same path, so list
      //    pages are additionally queued for a post-render overwrite
      //    by a short-lived detached watcher (see below).
      //  * _plugins/generator-recordings.rb + _layouts/recordings.html:
      //    recordings/index.html for every material (the Ruby
      //    generator emits it for all materials, recordings or not).
      // Authored source files are never modified; output is static
      // HTML (precedent: the slides decks emitted by gtnMdPlugin).
      const emitGenerated = () => {
        const siteUrl = 'https://training.galaxyproject.org/training-material'
        const data: any = scanSite(root)
        const gitDates: Record<string, { pub: string; mod: string }> = data.gitDates || {}
        const has = (fn: string) => Object.prototype.hasOwnProperty.call(bundle, fn)
        const emitNew = (fileName: string, source: string | Buffer) => {
          if (!has(fileName)) this.emitFile({ type: 'asset', fileName, source })
        }
        const esc = xmlEsc
        const stripTags = (s: any) =>
          String(s ?? '')
            // Titles sourced from .ga/fm data may carry HTML entities
            // (e.g. workflow name "CUT&amp;RUN"); Jekyll emitted them
            // unescaped so browsers rendered "&". Decode before the
            // esc() call sites re-escape, else we double-escape to
            // "&amp;amp;" (literal "&amp;" in page/feed titles).
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        const arrOf = (v: any): any[] => (Array.isArray(v) ? v : [])
        const strList = (v: any): string[] =>
          arrOf(v).map((x: any) => String(x)).filter(Boolean)
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        const MONTHS_LONG = [
          'January', 'February', 'March', 'April', 'May', 'June',
          'July', 'August', 'September', 'October', 'November', 'December',
        ]
        const toYmd = (v: any): string => {
          if (v instanceof Date) return v.toISOString().slice(0, 10)
          const m = String(v ?? '').match(/^(\d{4}-\d{2}-\d{2})/)
          return m ? m[1] : ''
        }
        const fmtDay = (ymd: string): string => {
          const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
          return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : ymd
        }
        const fmtLong = (ymd: string): string => {
          const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
          return m ? `${Number(m[3])} ${MONTHS_LONG[Number(m[2]) - 1]} ${m[1]}` : ymd
        }
        const slugify = (s: string) =>
          s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        const rfc3339 = (ymd: string) => `${ymd}T00:00:00+00:00`
        const fmCache = new Map<string, { fm: Record<string, any>; body: string }>()
        const readFm = (rel: string) => {
          if (!fmCache.has(rel)) {
            try {
              fmCache.set(rel, parseFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')))
            } catch {
              fmCache.set(rel, { fm: {}, body: '' })
            }
          }
          return fmCache.get(rel)!
        }
        // contributor helpers (mirror _plugins/gtn/contributors.rb)
        const byLowerId = new Map<string, string>()
        const byOrcid = new Map<string, string>()
        for (const [id, p] of Object.entries<any>(data.contributors || {})) {
          byLowerId.set(id.toLowerCase(), id)
          if (p?.orcid) byOrcid.set(String(p.orcid).replace(/^https:\/\/orcid\.org\//, ''), id)
        }
        const nameOf = (id: string): string => {
          const key = (data.contributors || {})[id] ? id : byLowerId.get(id.toLowerCase()) || ''
          return key ? String(data.contributors[key].name || key) : id
        }
        const idsOf = (v: any): string[] => {
          if (!Array.isArray(v)) return v === undefined || v === null ? [] : [String(v)]
          return v
            .map((x: any) => String(typeof x === 'object' && x !== null ? (x.userid ?? x.id ?? '') : x))
            .filter(Boolean)
        }
        const authorsOf = (fm: Record<string, any>): string[] =>
          'contributors' in fm ? idsOf(fm.contributors) : idsOf(fm.contributions?.authorship)
        const nonAuthorsOf = (fm: Record<string, any>): string[] => {
          if ('contributors' in fm || !fm.contributions) return []
          const out: string[] = []
          for (const [role, ids] of Object.entries<any>(fm.contributions)) {
            if (role === 'authorship' || role === 'funding') continue
            for (const id of idsOf(ids)) if (!out.includes(id)) out.push(id)
          }
          return out
        }
        const contribCats = (fm: Record<string, any>): string[] => {
          if (fm.contributions) {
            const out: string[] = []
            for (const [role, ids] of Object.entries<any>(fm.contributions))
              for (const id of idsOf(ids)) out.push(`contributions:${role}:${id}`)
            return out
          }
          if ('contributors' in fm)
            return idsOf(fm.contributors).map((id) => `contributions:authorship:${id}`)
          return []
        }
        // per-file git history (workflow Version History tables) and
        // modification counts from the committed git-mod cache
        // (mirrors obtain_modification_count / git_log in the Ruby)
        type Hist = { hash: string; unix: number; message: string }
        const ymdOfUnix = (u: number) => new Date(u * 1000).toISOString().slice(0, 10)
        const gitHistory = new Map<string, Hist[]>()
        const livePub = new Map<string, string>()
        const liveMod = new Map<string, string>()
        try {
          const out = execSync("git log --pretty='format:__C__%H %at %s' --name-only", {
            cwd: root,
            timeout: 120000,
            maxBuffer: 256 * 1024 * 1024,
          }).toString()
          let cur: Hist | null = null
          for (const line of out.split('\n')) {
            if (line.startsWith('__C__')) {
              const m = line.slice(5).match(/^(\S+) (\d+) ?(.*)$/)
              cur = m ? { hash: m[1], unix: Number(m[2]), message: m[3] || '' } : null
            } else if (line.trim() && cur) {
              const f = line.trim()
              const hit = gitHistory.get(f)
              if (hit) hit.push(cur)
              else gitHistory.set(f, [cur])
              const y = ymdOfUnix(cur.unix)
              if (!liveMod.has(f)) liveMod.set(f, y)
              livePub.set(f, y)
            }
          }
        } catch {}
        const modCounts = new Map<string, number>()
        const cacheMod = new Map<string, string>()
        try {
          const f = fs
            .readdirSync(path.join(root, 'metadata'))
            .filter((n) => n.startsWith('git-mod-') && n.endsWith('.txt'))
            .sort()[0]
          if (f) {
            let curUnix = 0
            for (const line of fs.readFileSync(path.join(root, 'metadata', f), 'utf8').split('\n')) {
              const t = line.trim()
              if (t.startsWith('GTN_GTN:')) {
                curUnix = Number(t.slice('GTN_GTN:'.length)) || 0
              } else if (t) {
                modCounts.set(t, (modCounts.get(t) || 0) + 1)
                if (curUnix && !cacheMod.has(t)) cacheMod.set(t, ymdOfUnix(curUnix))
              }
            }
          }
        } catch {}
        // Publication dates from the committed git-pub cache (mirrors
        // PublicationTimes.obtain_time; full-history dates even in a
        // shallow checkout where a live git log is truncated).
        const cachePub = new Map<string, string>()
        try {
          const f = fs
            .readdirSync(path.join(root, 'metadata'))
            .filter((n) => n.startsWith('git-pub-') && n.endsWith('.txt'))
            .sort()[0]
          if (f) {
            for (const block of fs
              .readFileSync(path.join(root, 'metadata', f), 'utf8')
              .split('GTN_GTN:')) {
              const lines = block.split('\n')
              const unix = Number(
                (lines.find((l) => /^\d+$/.test(l.trim())) || '').trim(),
              )
              if (!unix) continue
              for (const line of lines) {
                const m = line.match(/^A\t(.+)$/)
                if (m) cachePub.set(m[1].trim(), ymdOfUnix(unix))
              }
            }
          }
        } catch {}
        const pubOf = (rel: string) =>
          cachePub.get(rel) || livePub.get(rel) || gitDates[rel]?.pub || ''
        const modOf = (rel: string) =>
          cacheMod.get(rel) || liveMod.get(rel) || gitDates[rel]?.mod || ''
        const shortIdByPath = new Map<string, string>()
        try {
          const sl = parseYamlTolerant(
            fs.readFileSync(path.join(root, 'metadata/shortlinks.yaml'), 'utf8'),
          )
          for (const [id, target] of Object.entries<any>(sl?.id || {}))
            shortIdByPath.set(String(target), String(id))
        } catch {}
        const hubByKey = new Map<string, string>()
        try {
          const wh = parseYamlTolerant(
            fs.readFileSync(path.join(root, 'metadata/workflowhub.yml'), 'utf8'),
          )
          for (const [k, v] of Object.entries<any>(wh || {})) hubByKey.set(String(k), String(v))
        } catch {}
        // duration_to_human (mirrors _plugins/jekyll-duration.rb)
        const durationHuman = (v: any): string => {
          const m = String(v ?? '').match(/^T?(?:([0-9]*)[Hh])*(?:([0-9]*)[Mm])*(?:([0-9.]*)[Ss])*$/)
          if (!m) return String(v ?? '')
          const total =
            (parseInt(m[1] || '0', 10) || 0) * 3600 +
            (parseInt(m[2] || '0', 10) || 0) * 60 +
            (parseInt(m[3] || '0', 10) || 0)
          const hours = Math.floor(total / 3600)
          const minutes = Math.floor((total % 3600) / 60)
          const seconds = total % 60
          const parts: string[] = []
          if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`)
          if (minutes > 0) parts.push(`${minutes} minutes`)
          if (seconds > 0) parts.push(`${seconds} seconds`)
          return parts.join(' ')
        }
        // workflow (.ga) data
        const gaCache = new Map<string, any>()
        const readGa = (rel: string): any => {
          if (!gaCache.has(rel)) {
            try {
              gaCache.set(rel, JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')))
            } catch {
              gaCache.set(rel, null)
            }
          }
          return gaCache.get(rel)
        }
        const wfInfo = (rel: string) => {
          const wf = readGa(rel)
          if (!wf) return null
          const dirRel = rel.slice(0, rel.lastIndexOf('/'))
          const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.ga$/, '')
          let tests = false
          let results = false
          try {
            const rx = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\..+\\.json$`)
            for (const f of fs.readdirSync(path.join(root, dirRel))) {
              if (f.startsWith(`${base}-test`)) tests = true
              if (rx.test(f)) results = true
            }
          } catch {}
          const steps: any[] = Object.values(wf.steps || {})
          const toolList = (w: any, acc: string[] = []): string[] => {
            for (const s of Object.values<any>(w?.steps || {})) {
              if (s?.type === 'tool' && s.tool_id) acc.push(String(s.tool_id))
              else if (s?.type === 'subworkflow' && s.subworkflow) toolList(s.subworkflow, acc)
            }
            return acc
          }
          return {
            wf,
            base,
            dirRel,
            title: String(wf.name || base),
            tests,
            results,
            report: !!wf.report,
            comments: Array.isArray(wf.comments) && wf.comments.length > 0,
            subworkflows: steps.some((s: any) => s?.type === 'subworkflow'),
            tools: [...new Set(toolList(wf))].sort(),
            inputs: steps.filter((s: any) =>
              ['data_input', 'data_collection_input', 'parameter_input'].includes(s?.type),
            ),
            outputs: steps.filter(
              (s: any) => Array.isArray(s?.workflow_outputs) && s.workflow_outputs.length > 0,
            ),
          }
        }
        // mermaid graph (port of TopicFilter.mermaid)
        const mermaidSafe = (s: any) =>
          String(s ?? '')
            .replace(/\(/g, '')
            .replace(/\)/g, '')
            .replace(/\[/g, '')
            .replace(/\]/g, '')
            .replace(/"/g, '”')
            .replace(/'/g, '’')
        const uuidFrom = (seed: string): string => {
          const fnv = (str: string, h0: number) => {
            let h = h0
            for (let i = 0; i < str.length; i++) {
              h ^= str.charCodeAt(i)
              h = Math.imul(h, 16777619)
            }
            return h >>> 0
          }
          const hx = (n: number) => n.toString(16).padStart(8, '0')
          const raw = hx(fnv(seed, 2166136261)) + hx(fnv(seed + '#2', 2166136261)) + hx(fnv(seed + '#3', 2166136261)) + hx(fnv(seed + '#4', 2166136261))
          return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`
        }
        const mermaidOf = (wf: any, seed: string): string => {
          const statements: string[] = []
          for (const [id, step] of Object.entries<any>(wf?.steps || {})) {
            const label = mermaidSafe(step.label || step.name)
            if (step.type === 'data_collection_input')
              statements.push(`${id}["ℹ️ Input Collection\\n${label}"];`)
            else if (step.type === 'data_input')
              statements.push(`${id}["ℹ️ Input Dataset\\n${label}"];`)
            else if (step.type === 'parameter_input')
              statements.push(`${id}["ℹ️ Input Parameter\\n${label}"];`)
            else if (step.type === 'subworkflow')
              statements.push(`${id}["🛠️ Subworkflow\\n${label}"];`)
            else statements.push(`${id}["${label}"];`)
            if (step.type === 'data_collection_input' || step.type === 'data_input')
              statements.push(`style ${id} stroke:#2c3143,stroke-width:4px;`)
            else if (step.type === 'parameter_input')
              statements.push(`style ${id} fill:#ded,stroke:#393,stroke-width:4px;`)
            else if (step.type === 'subworkflow')
              statements.push(`style ${id} fill:#edd,stroke:#900,stroke-width:4px;`)
            for (const v of Object.values<any>(step.input_connections || {})) {
              for (const c of Array.isArray(v) ? v : [v])
                statements.push(`${c.id} -->|${mermaidSafe(c.output_name)}| ${id};`)
            }
            for (const wo of arrOf(step.workflow_outputs).filter((w: any) => w?.label != null)) {
              const uuid = String(wo.uuid || uuidFrom(`${seed}/${id}/${wo.label}`))
              statements.push(`${uuid}["Output\\n${mermaidSafe(wo.label)}"];`)
              statements.push(`${id} --> ${uuid};`)
              statements.push(`style ${uuid} stroke:#2c3143,stroke-width:4px;`)
            }
          }
          return 'flowchart TD\n' + statements.map((q) => `  ${q}`).join('\n')
        }
        const youtubeIframe = (id: string, title: string, cyoa: any) =>
          `<iframe credentialless allowfullscreen referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-popups" allow="accelerometer 'none'; ambient-light-sensor 'none'; autoplay 'none'; battery 'none'; bluetooth 'none'; browsing-topics 'none'; camera 'none'; ch-ua 'none'; display-capture 'none'; domain-agent 'none'; document-domain 'none'; encrypted-media 'none'; gyroscope; picture-in-picture" csp="sandbox allow-scripts allow-same-origin;" width="100%" height="100%" src="https://www.youtube${cyoa ? '' : '-nocookie'}.com/embed/${esc(id)}" title="${esc(title)}" frameborder="0" loading="lazy"></iframe>`
        const inlineMd = (t: string): string =>
          esc(t)
            .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
            .replace(/`([^`]+)`/g, '<code>$1</code>')
        const mdParas = (t: string): string =>
          String(t)
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => `<p>${inlineMd(p.replace(/\n/g, ' '))}</p>`)
            .join('')
        const badge = (idRaw: any): string => {
          const id = String(idRaw)
          const key = (data.contributors || {})[id] ? id : byLowerId.get(id.toLowerCase()) || ''
          const person = key ? data.contributors[key] : null
          const name = person?.name ? String(person.name) : id
          let avatar = `https://avatars.githubusercontent.com/${id}?s=36`
          if (person?.avatarUrl) {
            const a = String(person.avatarUrl)
            avatar = /^https?:\/\//.test(a)
              ? a.replace(/\?s=72$/, '?s=36')
              : '/training-material/' + a.replace(/^\//, '')
          }
          return `<a href="/training-material/hall-of-fame/${esc(id)}/" class="contributor-badge-inline contributor-${esc(id)}"><img src="${esc(avatar)}" alt="${esc(name)} avatar" width="36" class="avatar" /> ${esc(name)}</a>`
        }
        // faqs/galaxy/workflows_import.md snippet, minimal rendering
        // (else-branch of the import_url conditional; icons via scan)
        const snippetHtml = (): string => {
          let body = readFm('faqs/galaxy/workflows_import.md').body
          body = body.replace(
            /\{%-?\s*if\s+include\.import_url\s*-?%\}[\s\S]*?\{%-?\s*else\s*-?%\}([\s\S]*?)\{%-?\s*endif\s*-?%\}/g,
            '$1',
          )
          body = body
            .replace(
              /\{%-?\s*include\s+_includes\/youtube\.html\s+id="([^"]+)"[^%]*%\}/g,
              (_m, id) => `\n\n<youtuberef:${id}>\n\n`,
            )
            .replace(/\{%-?\s*icon\s+([\w-]+)\s*-?%\}/g, (_m, name) => {
              const cls = (data.icons || {})[name]
              return cls ? `<i class="${esc(String(cls))}"></i>` : ''
            })
            .replace(/\{%[^%]*%\}/g, '')
          const out: string[] = []
          let inOl = false
          const closeOl = () => {
            if (inOl) {
              out.push('</ol>')
              inOl = false
            }
          }
          for (const raw of body.split('\n')) {
            const line = raw.trimEnd()
            const yt = line.match(/^<youtuberef:([^>]+)>$/)
            if (yt) {
              closeOl()
              out.push(`<p>${youtubeIframe(yt[1].trim(), '', false)}</p>`)
              continue
            }
            const li = line.match(/^\s*\d+\.\s+(.*)$/)
            if (li) {
              if (!inOl) {
                out.push('<ol>')
                inOl = true
              }
              out.push(`<li>${inlineMd(li[1])}`)
              continue
            }
            const sub = line.match(/^\s+-\s+(.*)$/)
            if (sub && inOl) {
              out.push(`<ul><li>${inlineMd(sub[1])}</li></ul></li>`)
              continue
            }
            if (!line.trim()) {
              closeOl()
              continue
            }
            closeOl()
            out.push(`<p>${inlineMd(line.trim())}</p>`)
          }
          closeOl()
          return `<blockquote class="hands_on"><div class="box-title hands_on-title" id="hands-on-importing-a-workflow"><i class="fas fa-pencil-alt"></i> Hands On: Importing a workflow</div>\n${out.join('\n')}\n</blockquote>`
        }
        const pageShell = (
          title: string,
          body: string,
          extraScripts = '',
          opts?: { path?: string; description?: string; image?: string },
        ) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
<title>${esc(title)}</title>
${opts?.path ? `<link rel="canonical" href="${esc(siteUrl + opts.path)}">
<meta property="og:site_name" content="Galaxy Training Network">
<meta property="og:title" content="${esc(title)}">
${opts.description ? `<meta property="og:description" content="${esc(opts.description)}">\n` : ''}<meta property="og:image" content="${esc(opts.image || `${siteUrl}/assets/images/GTNLogo1000.png`)}">
` : ''}
<link rel="shortcut icon" href="/training-material/assets/images/GTN-60px.png" type="image/x-icon">
<link rel="stylesheet" href="/training-material/assets/css/bootstrap.min.css">
<link rel="stylesheet" href="/training-material/assets/css/vars.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/themes.gen.css">
<link rel="stylesheet" href="/training-material/assets/fontawesome/css/all.min.css">
<style>
body{background:var(--background-color,#fff);color:var(--text-color,#212529)}
img{max-width:100%}
.visually-hidden{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
hgroup{margin-bottom:2rem;border-bottom:1px solid var(--border-light,#dee2e6)}
hgroup p{font-family:monospace;font-size:0.8rem}
.meta ul{padding-left:1em}
.recording-video iframe{width:100%;height:100%;min-height:300px;border:0}
.contributor-badge-inline img{width:36px;height:36px;border-radius:50%;vertical-align:middle}
pre.mermaid{background:transparent}
.show-when-galaxy-proxy-active{display:none!important}
${PROXY_CSS}
.tutorial_tag{background:var(--color-darker,#6c757d);color:#fff;border-radius:.25em;padding:.1em .4em;display:inline-block;margin:.1em 0}
</style>
</head>
<body>
<div class="container" style="padding-top:1.5rem;padding-bottom:3rem">
${body}
</div>
${extraScripts}</body>
</html>
`
        for (const a of [
          'assets/css/bootstrap.min.css',
          'assets/css/vars.gen.css',
          'assets/css/themes.gen.css',
          'assets/fontawesome/css/all.min.css',
          'assets/fontawesome/webfonts/fa-solid-900.woff2',
          'assets/fontawesome/webfonts/fa-regular-400.woff2',
          'assets/fontawesome/webfonts/fa-brands-400.woff2',
          'assets/fontawesome/webfonts/fa-v4compatibility.woff2',
          'assets/js/mermaid@10.6.1.js',
          'assets/js/jquery.slim.min.js',
          'assets/js/bootstrap.min.js',
          'assets/images/galaxylogo.png',
          'assets/images/gtn-videolibrary-logo.png',
          'assets/images/ro-crate.png',
          'assets/images/workflowhub-icon.svg',
          'assets/images/GTN-60px.png',
          'feed.xslt.xml',
          'feed-widget.xslt.xml',
        ]) {
          if (has(a)) continue
          try {
            const src = path.join(root, a)
            if (fs.existsSync(src) && fs.statSync(src).isFile()) emitCopy(a, src)
          } catch {}
        }
        const ICON_FOR: Record<string, string> = {
          contributors: '🧑‍🏫',
          grants: '💰',
          organisations: '🏢',
          events: '📅',
          tutorials: '📚',
          slides: '🖼️',
          news: '📰',
          faqs: '❓',
          workflows: '🛠️',
          'learning-pathways': '🛤️',
          recordings: '🎥',
        }
        const todayStr = new Date().toISOString().slice(0, 10)
        const stripLiquid = (s: string): string =>
          s
            .replace(/\{%-?[\s\S]*?-?%\}/g, '')
            .replace(/\{\{[\s\S]*?\}\}/g, '')
            .replace(/\s+/g, ' ')
            .trim()
        const summaryOf = (fm: Record<string, any>, body: string): string => {
          if (fm.description) return stripTags(fm.description)
          const first = String(body || '').split('\n').find((l) => l.trim()) || ''
          return stripTags(
            first
              .replace(/^#{1,6}\s+/, '')
              .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/[*_`>]/g, ''),
          )
        }
        const widgetCss = (() => {
          try {
            const xslt = fs.readFileSync(path.join(root, 'feed-widget.xslt.xml'), 'utf8')
            return xslt.match(/<style type="text\/css">([\s\S]*?)<\/style>/)?.[1] || ''
          } catch {
            return ''
          }
        })()
        // Tutorials present on disk but absent from
        // data.tutorialsByTopic (scanSite excludes fm draft: true).
        // Jekyll's recordings/workflow generators and the feed
        // workflow bucket (Dir.glob topics/**/*.ga) include drafts;
        // its tutorial/slides/recordings feed buckets do not.
        const draftLitesFor = (topic: string): any[] => {
          const base = (data.tutorialsByTopic || {})[topic] || []
          const seen = new Set(base.map((t: any) => t.slug))
          const out: any[] = []
          let slugs: string[] = []
          try {
            slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
          } catch {
            return out
          }
          for (const slug of slugs.sort()) {
            if (seen.has(slug)) continue
            const dirRel = `topics/${topic}/tutorials/${slug}`
            if (!fs.existsSync(path.join(root, dirRel, 'tutorial.md'))) continue
            const tutFm = readFm(`${dirRel}/tutorial.md`).fm
            let workflows: string[] = []
            try {
              workflows = fs
                .readdirSync(path.join(root, dirRel, 'workflows'))
                .filter((f) => f.endsWith('.ga'))
                .sort()
            } catch {}
            out.push({
              slug,
              topic,
              title: String(tutFm.title || slug),
              handsOn: true,
              slides: fs.existsSync(path.join(root, dirRel, 'slides.html')),
              workflows,
              link: `/topics/${topic}/tutorials/${slug}/tutorial.html`,
            })
          }
          return out
        }
        const allLitesFor = (topic: string): any[] => [
          ...((data.tutorialsByTopic || {})[topic] || []),
          ...draftLitesFor(topic),
        ]
        // ---- per-topic Atom feeds ----
        for (const topic of Object.keys(data.topics || {}).sort()) {
          // Synthetic tag topics (by_tag_*) have no feeds/pages in the
          // Jekyll build (their tutorial pages live under the real topics).
          if (data.topics[topic]?.tag_based || topic.startsWith('by_tag_')) continue
          const topicTitle = String(data.topics[topic].title || topic)
          const items: any[] = []
          const pushItem = (it: any) => {
            if (!it.date || it.date > todayStr) return
            items.push(it)
          }
          // scanSite's tutorialsByTopic excludes draft tutorials
          // (fm draft: true), but VitePress still renders their pages
          // and the Jekyll recordings/workflow generators (which
          // iterate list_all_materials without a draft rejection)
          // emitted recordings pages, workflow list+detail pages,
          // TRS endpoints and feed workflow entries for them.
          // Discover those on-disk tutorials here so this generator
          // covers the same set. Defined in the first topic iteration
          // scope but assigned per-topic via draftLitesFor below.
          const pushWorkflowFeedItems = (lite: any) => {
            const dirRel2 = `topics/${topic}/tutorials/${lite.slug}`
            for (const wfName of lite.workflows || []) {
              const rel = `${dirRel2}/workflows/${wfName}`
              const info = wfInfo(rel)
              if (!info) continue
              const auth: string[] = []
              for (const c of arrOf(info.wf.creator)) {
                const orcid = String(c?.identifier || '').replace(/^https:\/\/orcid\.org\//, '')
                auth.push((orcid && byOrcid.get(orcid)) || String(c?.name || ''))
              }
              const authClean = auth.filter(Boolean)
              pushItem({
                date: pubOf(rel),
                group: 'workflows',
                title: stripTags(info.wf.name || info.base),
                url: '/' + rel.replace(/\.ga$/, '.html'),
                summary: info.wf.annotation ? stripTags(info.wf.annotation) : '',
                tags: ['workflows', topic, ...strList(info.wf.tags)],
                authors: authClean,
                nonAuthors: [],
                cats: authClean.map((a) => `contributions:authorship:${a}`),
              })
            }
          }
          for (const lite of (data.tutorialsByTopic || {})[topic] || []) {
            const dirRel = `topics/${topic}/tutorials/${lite.slug}`
            const tutRel = `${dirRel}/tutorial.md`
            const sliRel = `${dirRel}/slides.html`
            const tut = lite.handsOn ? readFm(tutRel) : null
            const sli = lite.slides ? readFm(sliRel) : null
            const mainFm = tut?.fm || sli?.fm || {}
            const matTags = strList(mainFm.tags)
            if (lite.handsOn) {
              pushItem({
                date: pubOf(tutRel),
                group: 'tutorials',
                title: stripTags(lite.title || mainFm.title || lite.slug),
                url: lite.link,
                summary: lite.description || summaryOf(mainFm, tut?.body || ''),
                tags: [topic, ...matTags],
                authors: authorsOf(mainFm),
                nonAuthors: nonAuthorsOf(mainFm),
                cats: contribCats(mainFm),
              })
            }
            if (lite.slides) {
              pushItem({
                date: pubOf(sliRel),
                group: 'slides',
                title: stripTags(sli?.fm?.title || lite.title || lite.slug),
                url: `/${dirRel}/slides.html`,
                summary: summaryOf(sli?.fm || {}, sli?.body || ''),
                tags: [topic, ...matTags],
                authors: authorsOf(sli?.fm || {}),
                nonAuthors: nonAuthorsOf(sli?.fm || {}),
                cats: contribCats(sli?.fm || {}),
              })
            }
            const recAnchor = (d: string) => {
              const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/)
              return m ? `${Number(m[3])}-${MONTHS_LONG[Number(m[2]) - 1].toLowerCase()}-${m[1]}` : ''
            }
            const pushRec = (rec: any, fmTitle: any, kind: 'tutorial' | 'slides') => {
              const d = toYmd(rec?.date)
              const auth = [...idsOf(rec?.speakers), ...idsOf(rec?.captions)]
              // Anchor must match recordingsPageHtml below: slides
              // recordings default to type Lecture ->
              // #lecture-recording-<date>, not #tutorial-recording-.
              // (The Ruby feed bucket always used tutorial-recording;
              // that anchor only resolved when a tutorial recording
              // shared the date.)
              const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
              pushItem({
                date: d,
                group: 'recordings',
                title: `Recording of ${stripTags(fmTitle || lite.title || lite.slug)}`,
                url: `/${dirRel}/recordings/#${rtype.toLowerCase()}-recording-${slugify(fmtLong(d))}`,
                summary: `A ${rec?.length ?? ''} long recording is now available.`,
                tags: [topic, ...matTags],
                authors: auth,
                nonAuthors: [],
                cats: auth.map((a) => `contributions:authorship:${a}`),
              })
            }
            for (const rec of arrOf(tut?.fm?.recordings)) pushRec(rec, mainFm.title, 'tutorial')
            for (const rec of arrOf(sli?.fm?.recordings)) pushRec(rec, sli?.fm?.title, 'slides')
            for (const rec of arrOf(tut?.fm?.slide_recordings)) pushRec(rec, mainFm.title, 'slides')
            pushWorkflowFeedItems(lite)
            // translations (tutorial_XX.md / slides_XX.html lesson variants)
            try {
              for (const f of fs.readdirSync(path.join(root, dirRel))) {
                const isTut = /^tutorial_[A-Z_]+\.md$/.test(f)
                const isSli = /^slides(_[A-Z]+)+\.html$/.test(f)
                if (!isTut && !isSli) continue
                const pf = readFm(`${dirRel}/${f}`)
                if (pf.fm.draft === true || pf.fm.draft === 'true') continue
                pushItem({
                  date: pubOf(`${dirRel}/${f}`),
                  group: isTut ? 'tutorials' : 'slides',
                  title: stripTags(pf.fm.title || lite.title || lite.slug),
                  url: isTut
                    ? `/${dirRel}/${f.replace(/\.md$/, '.html')}`
                    : `/${dirRel}/${f}`,
                  summary: summaryOf(pf.fm, pf.body),
                  tags: [topic, ...matTags],
                  authors: authorsOf(pf.fm),
                  nonAuthors: nonAuthorsOf(pf.fm),
                  cats: contribCats(pf.fm),
                })
              }
            } catch {}
          }
          // Feed workflow entries come from Dir.glob('topics/**/*.ga')
          // in Ruby (no draft rejection): include draft tutorials'
          // workflows here, but not their tutorial/slides/recording
          // entries above (those buckets reject drafts).
          for (const lite of draftLitesFor(topic)) pushWorkflowFeedItems(lite)
          for (const ev of data.eventsAll || []) {
            if (!(ev.tags || []).includes(topic)) continue
            const rel = String(ev.url || '').replace(/^\//, '').replace(/\.html$/, '.md')
            const efm = readFm(rel).fm
            pushItem({
              date: pubOf(rel),
              group: 'events',
              title: stripTags(ev.title),
              url: ev.url,
              summary: ev.description ? stripTags(ev.description) : '',
              tags: ['event', ...strList(ev.tags)],
              authors: authorsOf(efm),
              nonAuthors: nonAuthorsOf(efm),
              cats: contribCats(efm),
            })
          }
          // FAQs under this topic (bucket tags are ['faqs', <path segment>])
          const pushFaq = (rel: string) => {
            try {
              // Ruby bucket rejects symlinked pages (shared FAQs)
              if (fs.lstatSync(path.join(root, rel)).isSymbolicLink()) return
            } catch {
              return
            }
            const pf = readFm(rel)
            if (String(pf.fm.layout || '') !== 'faq') return
            if (pf.fm.draft === true || pf.fm.draft === 'true') return
            pushItem({
              date: pubOf(rel),
              group: 'faqs',
              title: stripTags(pf.fm.title || rel),
              url: '/' + rel.replace(/\.md$/, '.html'),
              summary: summaryOf(pf.fm, pf.body),
              tags: ['faqs', topic],
              authors: authorsOf(pf.fm),
              nonAuthors: nonAuthorsOf(pf.fm),
              cats: contribCats(pf.fm),
            })
          }
          try {
            for (const f of fs.readdirSync(path.join(root, 'topics', topic, 'faqs')))
              if (f.endsWith('.md')) pushFaq(`topics/${topic}/faqs/${f}`)
          } catch {}
          for (const lite of (data.tutorialsByTopic || {})[topic] || []) {
            try {
              for (const f of fs.readdirSync(
                path.join(root, `topics/${topic}/tutorials/${lite.slug}/faqs`),
              ))
                if (f.endsWith('.md'))
                  pushFaq(`topics/${topic}/tutorials/${lite.slug}/faqs/${f}`)
            } catch {}
          }
          // news posts tagged with this topic. Use the scan's url
          // (the actual VitePress page path, /news/_posts/<date>-<slug>.html
          // — same URL the main feed.xml and news index link to). The
          // fabricated Jekyll permalink (/news/Y/M/D/<slug>.html)
          // 404s on the VitePress site.
          for (const n of data.newsAll || []) {
            if (!(n.tags || []).includes(topic)) continue
            pushItem({
              date: toYmd(n.date),
              group: 'news',
              title: stripTags(n.title),
              url: String(n.url || ''),
              summary: n.excerpt || '',
              tags: ['news', ...strList(n.tags)],
              authors: arrOf(n.authors).map(String),
              nonAuthors: [],
              cats: arrOf(n.authors).map((a: any) => `contributions:authorship:${String(a)}`),
            })
          }
          // learning pathways tagged with this topic
          for (const p of data.pathways || []) {
            const rel = `learning-pathways/${p.name}.md`
            const pf = readFm(rel)
            const ptags = strList(pf.fm.tags || (p as any).tags)
            if (!ptags.includes(topic)) continue
            pushItem({
              date: pubOf(rel),
              group: 'learning-pathways',
              title: stripTags(pf.fm.title || p.title || p.name),
              url: `/learning-pathways/${p.name}.html`,
              summary: pf.fm.description
                ? stripTags(pf.fm.description)
                : stripTags((p as any).description || ''),
              tags: ['learning-pathway', ...ptags],
              authors: authorsOf(pf.fm),
              nonAuthors: nonAuthorsOf(pf.fm),
              cats: contribCats(pf.fm),
            })
          }
          items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
          items.reverse()
          for (const it of items) {
            it.summary = stripLiquid(it.summary || '')
            it.title = stripLiquid(it.title || '')
          }
          if (!items.length) continue
          const selfUrl = `${siteUrl}/topics/${topic}/feed.xml`
          const entryXml = (it: any) => {
            const link = siteUrl + it.url
            const catLines = [...new Set(it.tags)].map(
              (t) => `    <category term="${esc(t)}"/>`,
            )
            const personXml = (arr: string[], tag: string) =>
              arr.map((id) => {
                const uri = id.includes(' ')
                  ? ''
                  : `\n      <uri>${esc(siteUrl)}/hall-of-fame/${esc(id)}/</uri>`
                return `    <${tag}>\n      <name>${esc(nameOf(id))}</name>${uri}\n    </${tag}>`
              })
            const contribLines = (it.cats || []).map(
              (c: string) => `    <category term="${esc(c)}"/>`,
            )
            return `  <entry>
    <title>${esc(`${ICON_FOR[it.group] || ''} ${it.title}`)}</title>
    <link href="${esc(link)}"/>
    <id>${esc(link)}</id>
    <updated>${rfc3339(it.date)}</updated>
${catLines.join('\n')}
    <summary>${esc(it.summary || '')}</summary>
${[...personXml(it.authors, 'author'), ...personXml(it.nonAuthors, 'contributor')].join('\n')}
${contribLines.join('\n')}
  </entry>`
          }
          const feedDoc = (piHref: string) => `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xml" href="${esc(piHref)}"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <generator uri="https://jekyllrb.com/">Jekyll</generator>
  <link href="${esc(selfUrl)}" rel="self"/>
  <link rel="alternate" href="${esc(`${siteUrl}/topics/${topic}/`)}"/>
  <updated>${rfc3339(items[0].date)}</updated>
  <id>${esc(selfUrl)}</id>
  <title>${esc(topicTitle)}</title>
  <subtitle>Recently added tutorials, slides, FAQs, and events in the ${esc(topic)} topic</subtitle>
  <logo>${esc(siteUrl)}/assets/images/GTN-60px.png</logo>
${items.map(entryXml).join('\n')}
</feed>
`
          emitNew(`topics/${topic}/feed.xml`, feedDoc(`${siteUrl}/feed.xslt.xml`))
          emitNew(`topics/${topic}/feed.w.xml`, feedDoc(`${siteUrl}/feed-widget.xslt.xml`))
          const widgetEntry = (it: any) => {
            const link = `${siteUrl}${it.url}?utm_source=embed&utm_medium=rss-widget&utm_campaign=rss`
            const authors =
              it.authors.length && it.authors.some((a: string) => nameOf(a) !== 'GTN')
                ? `<span class="authors"><i>By: </i>${it.authors.map((a: string) => `<a href="${esc(siteUrl)}/hall-of-fame/${esc(a)}/">${esc(nameOf(a))}</a>`).join(', ')}</span>`
                : ''
            return `<div class="entry" data-has-link="true" id="${esc(siteUrl + it.url)}">
<h2><a target="_blank" href="${esc(link)}">${esc(`${ICON_FOR[it.group] || ''} ${it.title}`)}</a></h2>
<div class="meta">${authors}<time datetime="${esc(rfc3339(it.date))}">${esc(rfc3339(it.date))}</time></div>
<p class="summary">${esc(it.summary || '')}</p>
<small>Published: ${esc(rfc3339(it.date))} <br/>Tags: ${[...new Set(it.tags)].map(esc).join(', ')}</small>
<a target="_blank" class="cover" href="${esc(link)}"></a>
</div>`
          }
          const widgetHtml = `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"></meta>
<title>${esc(topicTitle)} • GTN News </title>
<link rel="icon" type="image/png" href="${esc(siteUrl)}/assets/images/GTN-60px.png"></link>
<link href="https://fonts.googleapis.com/css2?family=Recursive:slnt,wght,CASL,CRSV,MONO@-15..0,300..800,0..1,0..1,1&amp;display=swap" rel="stylesheet"/>
<style type="text/css">${widgetCss}</style>
</head>
<body>
<header><hgroup><h1><a class="head_link" target="_blank" href="${esc(`${siteUrl}/topics/${topic}/`)}?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">${esc(topicTitle)}</a></h1><p>Recently added tutorials, slides, FAQs, and events in the ${esc(topic)} topic</p></hgroup><a class="head_link" target="_blank" href="https://training.galaxyproject.org?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss"><img width="30px" alt="gtn logo" src="${esc(siteUrl)}/assets/images/GTN-60px.png"></img></a></header>
<main>
${items.map(widgetEntry).join('\n')}
</main>
<footer><a target="_blank" href="https://training.galaxyproject.org/training-material/news/2024/06/04/gtn-standards-rss.html?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">GTN RSS</a> • <a target="_blank" href="https://spdx.org/licenses/CC-BY-4.0">CC-BY 4.0</a> • <a target="_blank" href="https://training.galaxyproject.org/training-material/faqs/gtn/fair_training.html?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">FAIR</a> • <a target="_blank" href="${esc(selfUrl)}?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">🔗</a></footer>
<script data-domain="training.galaxyproject.org" src="https://plausible.galaxyproject.eu/js/plausible.js"></script>
</body>
</html>
`
          emitNew(`topics/${topic}/feed.w.html`, widgetHtml)
        }
        // ---- workflow pages / lists and recordings pages ----
        const pendingLists: { file: string; html: string }[] = []
        const tagStyle = (tag: string) => {
          // scan's colourTagHex mirrors the primary colour of
          // _plugins/colour-tags.rb colour_tag; darker/dimmed in the
          // Ruby version are shades of it, approximated here with the
          // primary colour.
          const primary = colourTagHex(tag)
          return `--color-primary: ${primary}; --color-darker: ${primary}; --color-dimmed: ${primary};`
        }
        const servers: any[] = data.serversFull || []
        const workflowPageHtml = (
          topic: string,
          lite: any,
          wfName: string,
          info: any,
          totalCount: number,
        ) => {
          const wf = info.wf
          const rel = `${info.dirRel}/${wfName}`
          const wfid = `${topic}-${lite.slug}`
          const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
          const trs = `${siteUrl}/api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`
          const version = modCounts.get(rel) || 0
          const creators = arrOf(wf.creator)
            .map((c: any) => String(c?.name || ''))
            .filter(Boolean)
          const hubId = hubByKey.get(`${topic}/${lite.slug}/${wfname}`)
          const shortId = shortIdByPath.get('/' + rel.replace(/\.ga$/, '.html'))
          const hist = gitHistory.get(rel) || []
          const pad = (n: number) => String(n).padStart(2, '0')
          const histRows = hist
            .map((c, i) => {
              const d = new Date(c.unix * 1000)
              const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
              return `<tr><td>${hist.length - i}</td><td><a href="https://github.com/galaxyproject/training-material/commit/${esc(c.hash)}">${esc(c.hash.slice(0, 9))}</a></td><td>${esc(when)}</td><td>${esc(c.message)}</td></tr>`
            })
            .join('\n')
          const features: string[] = []
          // NB: no Tests bullet — the Ruby sets top-level workflow.tests
          // but workflow.html checks workflow.features.tests (never set),
          // so that bullet never renders upstream.
          if (info.report)
            features.push(
              `<li>Includes a <a href="/training-material/faqs/galaxy/workflows_report_view.html">Galaxy Workflow Report</a></li>`,
            )
          if (info.comments)
            features.push(
              `<li>Uses <a href="https://galaxyproject.org/news/2024-04-26-workflows-workflows-workflows/#-workflow-comments">Galaxy Workflow Comments</a></li>`,
            )
          if (info.subworkflows)
            features.push(
              `<li>Uses <a href="/training-material/topics/galaxy-interface/tutorials/workflow-editor/tutorial.html#embedding-a-workflow-within-a-workflow">subworkflows</a></li>`,
            )
          const license = wf.license ? String(wf.license) : ''
          const body = `<section>
<hgroup><h1 data-toc-skip>${esc(stripTags(info.title))}</h1><p>${esc(wfid)}/${esc(wfname)}</p></hgroup>
${wf.annotation ? `<p>${esc(String(wf.annotation))}</p>` : ''}
<div class="row">
<div class="col-md-3 meta">
${creators.length ? `<b>Author(s)</b><br/>${creators.map(esc).join(', ')}<br/>` : ''}
<i class="fas fa-code-commit" aria-hidden="true"></i><span class="visually-hidden">version</span> <b>Version</b><br/>${version}<br/>
<i class="far fa-calendar" aria-hidden="true"></i><span class="visually-hidden">last_modification</span> <b>Last updated</b><br/>${esc(fmtDay(modOf(rel)))}<br/>
<i class="fas fa-balance-scale" aria-hidden="true"></i><span class="visually-hidden">license</span> <b>License</b><br/>${license ? `<a href="https://spdx.org/licenses/${esc(license)}">${esc(license)}</a>` : `None Specified, defaults to <a href="https://spdx.org/licenses/CC-BY-4.0">CC-BY-4.0</a>`}<br/>
${arrOf(wf.tags).length ? `<i class="fas fa-tags" aria-hidden="true"></i><span class="visually-hidden">galaxy-tags</span> <b>Tags</b><br/>${arrOf(wf.tags).map((t: any) => `<div class="label label-default tutorial_tag" style="${esc(tagStyle(String(t)))}">${esc(String(t))}</div>`).join(' ')}</br>` : ''}
<b>Features</b>
<ul>
${features.join('\n')}
</ul>
<hr/>
<b>Tutorial</b><br/>
<i class="fas fa-pencil-alt" aria-hidden="true"></i><span class="visually-hidden">hands_on</span> <a href="../tutorial.html">${esc(stripTags(lite.title))}</a></br>
${totalCount > 1 ? `<i class="fas fa-sitemap" aria-hidden="true"></i><span class="visually-hidden">workflow</span> <a href="index.html">Other workflows associated with this material</a>` : ''}
<hr/>
<b>Workflow Testing</b><br/>
Tests: ${info.tests ? '✅' : '❌'} <br/>
Results: ${info.results ? '' : 'Not yet automated'}
<hr/>
<b>FAIRness</b><br/>
<i class="fas fa-fingerprint" aria-hidden="true"></i><span class="visually-hidden">purl</span> <b><abbr title="Persistent URL">PURL</abbr></b><br/>
${shortId ? `<a href="https://gxy.io/GTN:${esc(shortId)}">https://gxy.io/GTN:${esc(shortId)}</a><br/>` : ''}
<a style="margin-bottom: 0.2rem" href="/training-material/api/workflows/${esc(topic)}/${esc(lite.slug)}/${esc(wfname)}/rocrate.zip" class="btn btn-secondary"><img src="/training-material/assets/images/ro-crate.png" style="height: 32px" alt="RO-Crate logo with flask"/> Download Workflow RO-Crate</a>
${hubId ? `<a style="margin-bottom: 0.2rem" href="https://workflowhub.eu/workflows/${esc(hubId)}" class="btn btn-secondary"><img src="/training-material/assets/images/workflowhub-icon.svg" style="height: 32px" alt="Workflowhub cloud with gears logo"/> View on WorkflowHub</a>` : ''}
</div>
<div class="col-md-9">
<span tabindex="0" role="button" class="workflow show-when-galaxy-proxy-active" data-workflow="${esc(trs)}">Launch in Tutorial Mode</span>
<a href="/training-material/faqs/galaxy/tutorial_mode.html" class="show-when-galaxy-proxy-active"><i class="fas fa-question-circle" aria-hidden="true"></i></a>
<br/>
<span class="dropdown">
<button class="btn btn-primary dropdown-toggle" type="button" data-toggle="dropdown" aria-expanded="false"><img src="/training-material/assets/images/galaxylogo.png" style="height: 16px" alt="galaxy logo"/> Run Workflow in Galaxy</button>
<ul class="dropdown-menu">
${servers.map((s: any) => `<li class="dropdown-item"><a href="${esc(s.url)}/workflows/trs_import?run_form=true&amp;trs_url=${esc(trs)}">${esc(s.human || s.name)}</a></li>`).join('\n')}
<li class="dropdown-item hide-when-galaxy-proxy-active"><a href="https://my.galaxy.training/?path=/workflows/trs_import%3Frun_form=true%26trs_url=${encodeURIComponent(trs)}">Import to another server (≥23.0+ only!)</a></li>
</ul>
</span>
<a class="btn btn-primary" href="/training-material/${esc(rel)}"><i class="fas fa-download" aria-hidden="true"></i><span class="visually-hidden">galaxy-download</span> Download</a>
<pre class="mermaid">${esc(mermaidOf(wf, rel))}</pre>
<h2>Inputs</h2>
<table class="table table-striped"><thead><tr><th>Input</th><th>Label</th></tr></thead><tbody>
${info.inputs.map((s: any) => `<tr><td>${esc(String(s?.name || ''))}</td><td>${esc(String(s?.label || ''))}</td></tr>`).join('\n')}
</tbody></table>
<h2>Outputs</h2>
<table class="table table-striped"><thead><tr><th>From</th><th>Output</th><th>Label</th></tr></thead><tbody>
${info.outputs.map((s: any) => `<tr><td>${esc(String(s?.tool_id || ''))}</td><td>${esc(String(s?.name || ''))}</td><td>${esc(String(s?.label || ''))}</td></tr>`).join('\n')}
</tbody></table>
<h2>Tools</h2>
<table class="table table-striped"><thead><tr><th>Tool</th><th>Links</th></tr></thead><tbody>
${info.tools.map((t: string) => `<tr><td><a href="https://my.galaxy.training/?path=?tool_id=${esc(t)}">${esc(t)}</a></td><td></td></tr>`).join('\n')}
</tbody></table>
<p>To use these workflows in Galaxy you can either click the links to download the workflows, or you can right-click and copy the link to the workflow which can be used in the Galaxy form to import workflows.</p>
<h2>Importing into Galaxy</h2>
<p>Below are the instructions for importing these workflows directly into your Galaxy server of choice to start using them!</p>
${snippetHtml()}
<h2>Version History</h2>
<table class="table table-striped"><thead><tr><th>Version</th><th>Commit</th><th>Time</th><th>Comments</th></tr></thead><tbody>
${histRows}
</tbody></table>
<h2>For Admins</h2>
<h3>Installing the workflow tools</h3>
<pre>
wget ${esc(siteUrl)}/${esc(rel)} -O workflow.ga
workflow-to-tools -w workflow.ga -o tools.yaml
shed-tools install -g GALAXY -a API_KEY -t tools.yaml
workflow-install -g GALAXY -a API_KEY -w workflow.ga --publish-workflows
</pre>
</div>
</div>
</section>`
          const scripts = `<script src="/training-material/assets/js/jquery.slim.min.js"></script>
<script src="/training-material/assets/js/bootstrap.min.js"></script>
<script src="/training-material/assets/js/mermaid@10.6.1.js"></script>
<script>mermaid.initialize({startOnLoad:true});</script>
${PROXY_SCRIPT}
`
          return pageShell(
            `${stripTags(info.title)} / ${stripTags(lite.title)} / ${String(data.topics[topic]?.title || topic)}`,
            body,
            scripts,
            {
              path: `/${rel.replace(/\.ga$/, '.html')}`,
              description: stripTags(wf.annotation || ''),
              image: `${siteUrl}/${rel.replace(/\.ga$/, '.svg')}`,
            },
          )
        }
        const workflowListHtml = (
          topic: string,
          lite: any,
          infos: { name: string; info: any }[],
        ) => {
          const rows = infos
            .map(({ name, info }) => {
              const rel = `${info.dirRel}/${name}`
              const license = info.wf.license ? String(info.wf.license) : ''
              return `<tr><td><a href="${esc(siteUrl)}/${esc(rel.replace(/\.ga$/, '.html'))}">${esc(stripTags(info.title))}</a></td><td>${esc(fmtDay(modOf(rel)))}</td><td>${modCounts.get(rel) || 0}</td><td>${license ? `<a href="https://spdx.org/licenses/${esc(license)}">${esc(license)}</a>` : `<a href="https://spdx.org/licenses/CC-BY-4.0">CC-BY-4.0</a>`}</td><td>${info.tests ? ' ✅ ' : ' ❌ '}</td><td>${info.report ? ' ✅ ' : ' ❌ '}</td><td>${info.comments ? ' ✅ ' : ' ❌ '}</td></tr>`
            })
            .join('\n')
          const body = `<section>
<h1 data-toc-skip>Workflows</h1>
<p>These workflows are associated with <a href="../tutorial.html">${esc(stripTags(lite.title))}</a></p>
<table class="table table-striped">
<thead><tr><th>Workflow</th><th>Updated</th><th>Version</th><th>License</th><th>Tests</th><th>Reports</th><th>Comments</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</section>`
          return pageShell(
            `Workflows / ${stripTags(lite.title)} / ${String(data.topics[topic]?.title || topic)}`,
            body,
            '',
            { path: `/topics/${topic}/tutorials/${lite.slug}/workflows/index.html` },
          )
        }
        const recordingsPageHtml = (topic: string, lite: any) => {
          const dirRel = `topics/${topic}/tutorials/${lite.slug}`
          const tut = lite.handsOn ? readFm(`${dirRel}/tutorial.md`) : null
          const sli = lite.slides ? readFm(`${dirRel}/slides.html`) : null
          const title = stripTags(lite.title || tut?.fm?.title || lite.slug)
          const merged: { rec: any; kind: 'tutorial' | 'slides' }[] = []
          const seen = new Set<string>()
          const addRec = (rec: any, kind: 'tutorial' | 'slides') => {
            const key = `${rec?.youtube_id || ''}|${toYmd(rec?.date)}|${rec?.type || ''}`
            if (seen.has(key)) return
            seen.add(key)
            merged.push({ rec, kind })
          }
          for (const r of arrOf(tut?.fm?.recordings)) addRec(r, 'tutorial')
          for (const r of arrOf(tut?.fm?.slide_recordings)) addRec(r, 'slides')
          for (const r of arrOf(sli?.fm?.recordings)) addRec(r, 'slides')
          merged.sort((a, b) => {
            const da = toYmd(a.rec?.date)
            const db = toYmd(b.rec?.date)
            return da < db ? 1 : da > db ? -1 : 0
          })
          const recHtml = merged
            .map(({ rec, kind }) => {
              const ymd = toYmd(rec?.date)
              const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
              const isPlaylist = String(rec?.youtube_id || '').includes('videoseries')
              const heading = `${rtype} ${isPlaylist ? 'Playlist' : 'Recording'} - ${fmtLong(ymd)}`
              const anchor = `${rtype.toLowerCase()}-recording-${slugify(fmtLong(ymd))}`
              const am = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
              const archiveDate = am
                ? new Date(Date.UTC(Number(am[1]), Number(am[2]), 1)).toISOString().slice(0, 10)
                : ymd
              const archiveUrl = `https://training.galaxyproject.org/archive/${archiveDate}/topics/${topic}/tutorials/${lite.slug}/${kind === 'slides' ? 'slides' : 'tutorial'}.html`
              const speakers = arrOf(rec?.speakers)
              const captioners = arrOf(rec?.captioners)
              return `<h2 id="${esc(anchor)}"> ${esc(heading)} </h2>
<div class="row recording">
<div class="col-md-6 recording-video">
${youtubeIframe(String(rec?.youtube_id || ''), '', rec?.cyoa)}
</div>
<div class="col-md-6 recording-metadata">
<table class="table table-striped">
<tbody>
<tr><th colspan="2" style="text-align: center"> About this Recording </th></tr>
${rec?.description ? `<tr><td><strong>Description</strong></td><td>${mdParas(String(rec.description))}</td></tr>` : ''}
${rec?.type ? `<tr><td><strong>Type</strong></td><td>${esc(String(rec.type))}</td></tr>` : ''}
<tr><td><strong>Speaker${speakers.length > 1 ? 's' : ''}</strong></td><td>${speakers.map(badge).join(' ')}</td></tr>
<tr><td><strong>Captioner${captioners.length > 1 ? 's' : ''}</strong></td><td>${captioners.map(badge).join(' ')}</td></tr>
<tr><td><strong>Length</strong></td><td>${esc(durationHuman(rec?.length))}</td></tr>
<tr><td><strong>Created</strong></td><td>${esc(fmtLong(ymd))}</td></tr>
<tr><td><strong>Archive</strong></td><td><a href="${esc(archiveUrl)}">View ${kind === 'slides' ? 'slides' : 'tutorial'} at time of recording</a></td></tr>
<tr><td><strong>License</strong></td><td><a href="https://creativecommons.org/licenses/by/4.0/">CC-BY</a></td></tr>
${rec?.cyoa ? `<tr><td><strong>Note</strong></td><td>This is a <b>Choose-your-own-adventure</b> video. This means the recording consists of multiple videos, and you will be able to choose your next video at the end of each segment.</td></tr>` : ''}
</tbody>
</table>
</div>
</div>
<br><br>`
            })
            .join('\n')
          const body = `<section class="tutorial">
<h1 data-toc-skip>Recordings - ${esc(title)} </h1>
<div class="row">
<div class="col-md-10">
<p>This is a collection of recordings from various training events where the <b>${esc(title)}</b> tutorial was taught by members of the GTN community. The tutorial may have changed after the recording was made; below each video you will find a link to the tutorial as it appeared at the time of recording.</p>
<p><b>Want to add your own recording?</b> We would love to have it to our library!</p>
<a class="btn btn-info" href="/training-material/faqs/gtn/recordings_add.html">Add your Recording!</a>
</div>
<div class="col-md-2">
<img src="/training-material/assets/images/gtn-videolibrary-logo.png" style="float: right" alt="GTN video library logo" />
</div>
</div>
${recHtml}
</section>`
          return pageShell(
            `Recordings for ${title} / ${title} / ${String(data.topics[topic]?.title || topic)}`,
            body,
            '',
            {
              path: `/topics/${topic}/tutorials/${lite.slug}/recordings/index.html`,
              image: `${siteUrl}/topics/${topic}/tutorials/${lite.slug}/recordings/index.svg`,
            },
          )
        }
        // GA4GH TRS endpoints + RO-Crate zip per workflow, mirroring
        // _plugins/api.rb (TRS) + _plugins/gtn/ro-crate.rb. Workflow
        // pages link both (trs_url for Galaxy import; rocrate.zip
        // download button); neither was emitted, so both 404'd on the
        // new site while resolving on the old. Files are emitted with
        // .json keys exactly as the Ruby generator wrote them: the
        // extensionless version URL cannot coexist on disk with the
        // {wfname}/GALAXY/ directory (file-vs-directory collision,
        // which fails the Rolldown write), and old hosting served
        // the extensionless URL from the .json file ($uri.json
        // fallback; direct .json URLs 404 there). Plain static
        // servers without that fallback only resolve the .json form.
        // Deviation: no graph.png sketch in the crate (Ruby renders
        // it via Graphviz `dot`, unavailable in this build env), so
        // the crate omits graph.png hasPart/image references.
        const emitTrsAndCrate = (topic: string, lite: any, wfName: string, info: any, rel: string) => {
          const wf = info.wf
          const wfid = `${topic}-${lite.slug}`
          const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
          const trsBase = `api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`
          const blob = JSON.stringify({
            id: wfname,
            url: `${siteUrl}/topics/${topic}/tutorials/${lite.slug}/tutorial.html`,
            name: 'v1',
            author: [],
            descriptor_type: ['GALAXY'],
          })
          emitNew(`${trsBase}.json`, blob)
          let gaText = ''
          try {
            gaText = fs.readFileSync(path.join(root, rel), 'utf8')
          } catch {}
          const descriptor = JSON.stringify({ content: gaText, checksum: [], url: null })
          emitNew(`${trsBase}/GALAXY/descriptor.json`, descriptor)
          // RO-Crate
          const tutFm = readFm(`topics/${topic}/tutorials/${lite.slug}/tutorial.md`).fm
          const creators = arrOf(wf.creator)
          const creatorId = (c: any, i: number): string => {
            const id = String(c?.identifier || '')
            if (id) return /^https?:\/\//.test(id) ? id : `https://orcid.org/${id.replace(/^https:\/\/orcid\.org\//, '')}`
            return `#creator-${wfname}-${i}`
          }
          const name2md = (id: string) =>
            `[${nameOf(id)}](https://training.galaxyproject.org/training-material/hall-of-fame/${id}/)`
          const contribLines: string[] = []
          const pushContrib = (label: string, parts: string[]) => {
            const clean = parts.filter(Boolean)
            if (clean.length) contribLines.push(`**${label}**: ${clean.join(', ')}`)
          }
          pushContrib('Workflow Author(s)', creators.map((c: any) => String(c?.name || '')))
          pushContrib('Tutorial Author(s)', authorsOf(tutFm).map(name2md))
          pushContrib('Tutorial Contributor(s)', nonAuthorsOf(tutFm).map(name2md))
          pushContrib('Funder(s)', idsOf(tutFm.contributions?.funding).map(name2md))
          const featureLines: string[] = []
          if (info.tests)
            featureLines.push('* Includes [Galaxy Workflow Tests](https://training.galaxyproject.org/training-material/faqs/gtn/gtn_workflow_testing.html)')
          if (info.report)
            featureLines.push('* Includes a [Galaxy Workflow Report](https://training.galaxyproject.org/training-material/faqs/galaxy/workflows_report_view.html)')
          if (info.comments)
            featureLines.push('* Uses [Galaxy Workflow Comments](https://galaxyproject.org/news/2024-04-26-workflows-workflows-workflows/#-workflow-comments)')
          if (info.subworkflows)
            featureLines.push('* Uses [subworkflows](https://training.galaxyproject.org/training-material/topics/galaxy-interface/tutorials/workflow-editor/tutorial.html#embedding-a-workflow-within-a-workflow)')
          const description = [
            String(wf.annotation || ''),
            '',
            '## Associated Tutorial',
            '',
            `This workflows is part of the tutorial [${stripTags(lite.title)}](${siteUrl}/topics/${topic}/tutorials/${lite.slug}/tutorial.html), available in the [GTN](https://training.galaxyproject.org)`,
            ...(featureLines.length ? ['', '## Features', '', ...featureLines] : []),
            ...(contribLines.length ? ['', '## Thanks to...', '', contribLines.join('\n\n')] : []),
          ].join('\n').trim()
          const wfurlid = `${siteUrl}/${rel.replace(/\.ga$/, '.html')}`
          const modYmd = modOf(rel)
          const crate: any = {
            '@context': ['https://w3id.org/ro/crate/1.1/context'],
            '@graph': [
              {
                '@id': 'ro-crate-metadata.json',
                '@type': 'CreativeWork',
                about: { '@id': wfurlid },
                conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' },
              },
              {
                '@id': wfurlid,
                '@type': 'Dataset',
                name: String(wf.name || info.base),
                description,
                version: `${modCounts.get(rel) || 0}.0`,
                license: wf.license ? `https://spdx.org/licenses/${wf.license}` : 'https://spdx.org/licenses/CC-BY-4.0',
                datePublished: modYmd ? `${modYmd}T00:00:00.000+00:00` : '',
                mainEntity: { '@id': `${wfname}.ga` },
                hasPart: [{ '@id': `${wfname}.ga` }],
              },
              {
                '@id': `${wfname}.ga`,
                '@type': ['File', 'SoftwareSourceCode', 'ComputationalWorkflow'],
                author: creators.map((c: any, i: number) => ({ '@id': creatorId(c, i) })),
                name: String(wf.name || info.base),
                programmingLanguage: { '@id': 'https://w3id.org/workflowhub/workflow-ro-crate#galaxy' },
              },
              {
                '@id': 'https://w3id.org/workflowhub/workflow-ro-crate#galaxy',
                '@type': 'ComputerLanguage',
                identifier: { '@id': 'https://galaxyproject.org/' },
                name: 'Galaxy',
                url: { '@id': 'https://galaxyproject.org/' },
                version: '23.1',
              },
              ...creators.map((c: any, i: number) => ({
                '@id': creatorId(c, i),
                '@type': String(c?.class || 'Person'),
                name: String(c?.name || ''),
              })),
            ],
          }
          const modGa: any = JSON.parse(JSON.stringify(wf))
          const cap = (t: string) => {
            const s = t.replace(/^\^name:/i, '')
            return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s
          }
          modGa.tags = [...new Set([...arrOf(modGa.tags).map((t: any) => cap(String(t))), 'GTN', 'Galaxy'])]
          delete modGa.creator
          const zip = zipStore([
            { name: 'ro-crate-metadata.json', data: Buffer.from(JSON.stringify(crate, null, 2) + '\n', 'utf8') },
            { name: `${wfname}.ga`, data: Buffer.from(JSON.stringify(modGa, null, 2) + '\n', 'utf8') },
          ])
          emitNew(`api/workflows/${topic}/${lite.slug}/${wfname}/rocrate.zip`, zip)
        }
        for (const topic of Object.keys(data.topics || {}).sort()) {
          // Synthetic tag topics (by_tag_*) have no feeds/pages in the
          // Jekyll build (their tutorial pages live under the real topics).
          if (data.topics[topic]?.tag_based || topic.startsWith('by_tag_')) continue
          // allLitesFor includes draft tutorials (see draftLitesFor):
          // Jekyll emitted recordings + workflow pages for every
          // material regardless of draft.
          for (const lite of allLitesFor(topic)) {
            try {
              emitNew(
                `topics/${topic}/tutorials/${lite.slug}/recordings/index.html`,
                recordingsPageHtml(topic, lite),
              )
            } catch (e) {
              console.warn(`[gtn] recordings page failed for ${topic}/${lite.slug}:`, e)
            }
            const wfNames: string[] = lite.workflows || []
            if (!wfNames.length) continue
            const infos: { name: string; info: any }[] = []
            for (const wfName of wfNames) {
              const rel = `topics/${topic}/tutorials/${lite.slug}/workflows/${wfName}`
              const info = wfInfo(rel)
              if (!info) continue
              infos.push({ name: wfName, info })
              try {
                emitNew(
                  rel.replace(/\.ga$/, '.html'),
                  workflowPageHtml(topic, lite, wfName, info, wfNames.length),
                )
              } catch (e) {
                console.warn(`[gtn] workflow page failed for ${rel}:`, e)
              }
              try {
                emitTrsAndCrate(topic, lite, wfName, info, rel)
              } catch (e) {
                console.warn(`[gtn] TRS/RO-Crate emission failed for ${rel}:`, e)
              }
            }
            if (!infos.length) continue
            try {
              const listRel = `topics/${topic}/tutorials/${lite.slug}/workflows/index.html`
              const html = workflowListHtml(topic, lite, infos)
              const existing = bundle[listRel]
              if (existing) {
                const src = existing.source ? String(existing.source) : ''
                if (!src.includes('<table')) existing.source = html
              } else {
                this.emitFile({ type: 'asset', fileName: listRel, source: html })
              }
              // VitePress renders the authored page to this same path
              // after bundle generation, overwriting the emitted
              // asset; queue the post-render overwrite (watcher below).
              pendingLists.push({ file: listRel, html })
            } catch (e) {
              console.warn(`[gtn] workflow list page failed for ${topic}/${lite.slug}:`, e)
            }
          }
        }
        // Post-render overwrite for workflow list pages: VitePress
        // writes authored pages to dist after generateBundle runs,
        // clobbering the assets emitted above at the same paths.
        // A detached watcher replaces each list page once stable,
        // unless the rendered page already contains a <table>
        // (built by other means). Bounded by a 15-minute deadline;
        // manifest/script live in the gitignored .generated dir.
        if (pendingLists.length) {
          try {
            const genDir = path.join(root, '.vitepress', '.generated')
            fs.mkdirSync(genDir, { recursive: true })
            const manifestPath = path.join(genDir, 'gtn-workflow-lists.json')
            fs.writeFileSync(
              manifestPath,
              JSON.stringify({
                outDir: path.join(root, '.vitepress', 'dist'),
                lists: pendingLists,
              }),
            )
            const watcherPath = path.join(genDir, 'gtn-workflow-lists-watcher.mjs')
            // Gate on hashmap.json: VitePress writes it only after
            // every page has been rendered, i.e. after the authored
            // pages have overwritten the emitted assets. Requiring
            // it to be newer than the manifest (written just before
            // spawn) distinguishes this build from a previous one.
            fs.writeFileSync(
              watcherPath,
              [
                "import * as fs from 'node:fs'",
                "import * as path from 'node:path'",
                'const manifestPath = process.argv[2]',
                'const manifest = JSON.parse(fs.readFileSync(manifestPath, \'utf8\'))',
                'const manifestMtime = fs.statSync(manifestPath).mtimeMs',
                'const hashmap = path.join(manifest.outDir, \'hashmap.json\')',
                'const deadline = Date.now() + 15 * 60 * 1000',
                'const tick = () => {',
                '  let fresh = false',
                '  try { fresh = fs.statSync(hashmap).mtimeMs > manifestMtime } catch {}',
                '  if (!fresh) {',
                '    if (Date.now() > deadline) process.exit(0)',
                '    return',
                '  }',
                '  for (const l of manifest.lists) {',
                '    const dest = path.join(manifest.outDir, l.file)',
                '    try {',
                "      const cur = fs.readFileSync(dest, 'utf8')",
                "      if (!cur.includes('<table')) fs.writeFileSync(dest, l.html)",
                '    } catch {}',
                '  }',
                '  process.exit(0)',
                '}',
                'setInterval(tick, 500)',
                '',
              ].join('\n'),
            )
            const child = spawn(process.execPath, [watcherPath, manifestPath], {
              detached: true,
              stdio: 'ignore',
            })
            child.unref()
          } catch (e) {
            console.warn('[gtn] workflow-list post-render watcher not started:', e)
          }
        }
      }
      try {
        emitGenerated()
      } catch (e) {
        console.error('[gtn] Jekyll-generated pages/feeds emission failed:', e)
        if (strict) throw e
      }
      // API JSON, events/matrix feeds + OPML, by-tool pages, shortlink
      // redirects, social cards + social-meta, search.json (Lunr), and
      // the raw-template pages (search-tools, workflows list/embed,
      // stats/top-tools) — all from the shared builders above, which
      // the dev middleware also serves. Existing bundle entries are
      // only replaced for the raw-template pages (the copy loop above
      // skipped them, so this is normally a no-op guard).
      try {
        const genFiles = buildGeneratedFilesGen(root, scanSite(root))
        const rawTemplates = new Set([
          'search-tools.html',
          'workflows/list.html',
          'workflows/embed.html',
          'stats/top-tools.html',
        ])
        for (const [fileName, ent] of genFiles) {
          const fname = fileName.split(/[?#]/)[0]
          if (Object.prototype.hasOwnProperty.call(bundle, fname)) {
            if (rawTemplates.has(fname)) bundle[fname].source = ent.content
            continue
          }
          this.emitFile({ type: 'asset', fileName: fname, source: ent.content })
        }
      } catch (e) {
        console.error('[gtn] generated API/feeds/by-tool/social emission failed:', e)
        if (strict) throw e
      }
    },
  }
}

/** Build a full remark deck document (mirrors base_slides.html). */
function buildSlidesDeck(
  fm: Record<string, any>,
  body: string,
  relSlash: string,
  data: ReturnType<typeof scanSite>,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const topicName =
    fm.topic_name || relSlash.split('/')[1] || ''
  const slug = relSlash.split('/').slice(-2, -1)[0] || ''
  const langSuffix = relSlash.match(/slides((?:_[A-Z]+)*)\.html$/)?.[1] || ''
  const authorIds = ((fm.contributions?.authorship || fm.contributors || []) as any[]).map(
    (x: any) => String(typeof x === 'object' ? x?.userid ?? x?.id ?? '' : x),
  )
  const authorBadges = authorIds
    .map((id) => {
      if (!id) return ''
      const person =
        (data.contributors as any)[id] ||
        Object.values(data.contributors as any).find(
          (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
        )
      if (!person) return esc(id)
      const pid = String(person.id || id)
      const name = String(person.name || pid)
      const orcidImg = person.orcid
        ? `<img src="/training-material/assets/images/orcid.png" alt="orcid logo" width="36" height="36"/>`
        : ''
      return `<a href="/training-material/hall-of-fame/${esc(pid)}/" class="contributor-badge contributor-${esc(pid)}">${orcidImg}<img src="${esc(String(person.avatarUrl || '/training-material/assets/images/avatar.png'))}" alt="${esc(name)}"/>${esc(name)}</a>`
    })
    .filter(Boolean)
  const authorLine = authorBadges.length
    ? `<div class="contributors-line">${authorBadges.join(' ')}</div>`
    : ''
  const listSlide = (heading: string, items: any[] | undefined, icon: string) =>
    items?.length
      ? `### ${icon} ${heading}\n\n${items.map((x) => `- ${x}`).join('\n')}\n\n---\n`
      : ''
  const reqs: string[] = []
  const pushReqs = (list: any) => {
    if (!Array.isArray(list)) return
    for (const r of list) {
      if (typeof r === 'string') reqs.push(`- ${r}`)
      else if (r?.type === 'internal' && r.topic_name) {
        if (!r.tutorials?.length)
          reqs.push(
            `- [${(data.topics as any)[r.topic_name]?.title || r.topic_name}](/training-material/topics/${r.topic_name}/)`,
          )
        else
          for (const t of r.tutorials)
            reqs.push(
              `- [${r.topic_name} / ${t}](/training-material/topics/${r.topic_name}/tutorials/${t}/tutorial.html)`,
            )
      } else if (r?.title) reqs.push(`- [${r.title}](${r.url || '#'})`)
    }
  }
  pushReqs((data.topics as any)[topicName]?.requirements)
  pushReqs(fm.requirements)

  const escapedBody = body
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  // Drop leading/trailing slide separators left by frontmatter/includes so
  // assembly below cannot produce empty slides from doubled `---` lines.
  const cleanBody = escapedBody
    .replace(/^\s*(?:---[ \t]*\n\s*)+/, '\n')
    .replace(/(?:\s*---[ \t]*)+\s*$/, '\n')
  const hasBody = cleanBody.trim().length > 0
  const hasPreBody = Boolean(
    reqs.length || fm.questions?.length || fm.objectives?.length,
  )
  const bodySep = hasBody && !hasPreBody ? '---\n\n' : ''
  const keySep = hasBody || !hasPreBody ? '---\n\n' : ''

  const rawTitle = String(fm.title || slug)
  const titleParts = rawTitle
    .split(/<br\s*\/?>/gi)
    .map((part) => part.replace(/<[^>]*>/g, '').trim())
    .filter(Boolean)
  const titleText = titleParts.join(' ').replace(/\s+/g, ' ').trim()
  // <br> in fm.title -> one <h1> with <br/>s (markdown `# line` would
  // demote every part after the first to body text, as upstream Jekyll
  // renders the whole title inside a single <h1>).
  const titleHeading = `<h1>${titleParts.map(esc).join('<br/>')}</h1>`
  const footnoteParts: string[] = []
  if (fm.short_id)
    footnoteParts.push(
      `<i class="fa fa-fingerprint"></i><abbr title="Persistent URL">PURL</abbr>: <a href="https://gxy.io/GTN:${esc(String(fm.short_id))}">gxy.io/GTN:${esc(String(fm.short_id))}</a>`,
    )
  if (fm.video)
    footnoteParts.push(
      `<i class="fa fa-video"></i> <a href="/training-material/videos/watch.html?v=/${topicName}/tutorials/${slug}/slides${langSuffix}">Video slides</a>`,
    )
  footnoteParts.push(
    `<i class="fa fa-file-alt"></i> <a href="slides-plain${langSuffix}.html">Plain-text slides</a>`,
  )
  footnoteParts.push(
    `Human authored (<a href="/training-material/AI-policy.html">GTN AI Policy</a>)`,
  )
  const footnoteLine = footnoteParts.filter(Boolean).join(' | ')

  // Deck logo mirrors base_slides.html: fm.logo "GTN" (or unset) uses the
  // site GTN logo, any other value is a path/URL; fm.small_logo overrides
  // the footer logo, which otherwise falls back to GTN-60px for GTN decks.
  const logoRaw = String(fm.logo || 'GTN').trim()
  const logoUrl = (p: string) =>
    /^https?:\/\//.test(p) ? p : `/training-material/${p.replace(/^\//, '')}`
  const coverLogo =
    logoRaw === 'GTN' ? '/training-material/assets/images/GTNLogo1000.png' : logoUrl(logoRaw)
  const smallLogo = fm.small_logo
    ? logoUrl(String(fm.small_logo))
    : logoRaw === 'GTN'
      ? '/training-material/assets/images/GTN-60px.png'
      : coverLogo
  const logoAlt = logoRaw === 'GTN' ? 'Galaxy Training Network' : 'page logo'
  // No .inverse rule exists in themes/slides.gen.css or remark's built-in
  // styles, so scope one to the first (title) slide container only; remark
  // propagates the layout slide's class to every slide.
  return `<!DOCTYPE html>
<html lang="${esc(String(fm.lang || 'en'))}">
<head>
<meta charset="utf-8">
<meta http-equiv="x-ua-compatible" content="ie=edge">
<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
<title>${esc(titleText)}</title>
<link rel="shortcut icon" href="/training-material/favicon.ico" type="image/x-icon">
<link rel="stylesheet" href="/training-material/assets/fontawesome/css/all.min.css">
<link rel="stylesheet" href="/training-material/assets/css/vars.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/themes.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/slides.gen.css">
<style>
body.remark-container a{color:var(--hyperlink)}
body.remark-container :not(pre)>code{color:var(--text-color-inline-code);background-color:var(--background-color-inline-code)}
body.remark-container .contributor-badge{margin:.2em}
body.remark-container .contributor-badge img{width:2em;height:2em;flex:none;object-fit:cover}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse{background:#272822;color:#cccccc}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse h1,.remark-slide-container:nth-child(1) .remark-slide-content.inverse h2{color:#f3f3f3}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse a{color:#77bbff}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse .footnote{color:#aaaaaa}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse img.cover-logo{background:#ffffff!important;border-radius:.5em;padding:.4em .8em}
/* Portrait phones: remark scales the 1210x681 slide to viewport width
   (0.32x at 390px), so base type rendered at ~6px and footnotes at
   ~5px. Counter-scale inside the slide (design px) and reclaim the
   4em side padding; header/footer chrome gets the same bump. Title
   slide footnotes flow after the badges instead of sitting absolute
   (bottom:2em/4em inline) where the larger type overlapped the h1. */
@media (max-width:640px) and (orientation:portrait){
body.remark-container .remark-slide-content{font-size:30px;padding:24px 40px;overflow-y:auto}
body.remark-container h1{font-size:58px}
body.remark-container h2{font-size:50px}
body.remark-container h3{font-size:40px}
body.remark-container p,body.remark-container li{line-height:1.35}
body.remark-container .remark-code{font-size:22px}
body.remark-container img{max-width:100%;max-height:500px}
body.remark-container img.cover-logo{max-height:5.2em}
body.remark-container .footnote{font-size:25px;line-height:1.35;width:94%;left:3%}
body.remark-container .my-header span{font-size:28px;top:14px;left:22px}
body.remark-container .my-header a{padding:6px 8px}
body.remark-container .my-footer img{height:68px!important}
body.remark-container .remark-slide-number{font-size:26px}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content h1{font-size:52px}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content img.cover-logo{max-height:4.4em}
body.remark-container .remark-slide-container:nth-child(1) .contributors-line{margin-bottom:.4rem}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content .footnote{position:static!important;width:auto;font-size:21px;line-height:1.3;margin-top:.45em}
}
</style>
<meta name="theme-color" content="#2c3143">
</head>
<body data-brightness="auto" data-contrast="auto" data-baseurl="/training-material">
<textarea id="source">
name: inverse
layout: true
class: center, middle, inverse

<div class="my-header"><span>
<a href="/training-material/topics/${topicName}" title="Return to topic page"><i class="fa fa-level-up" aria-hidden="true"></i></a>
<a href="https://github.com/galaxyproject/training-material/edit/main/topics/${topicName}/tutorials/${slug}/slides${langSuffix}.html"><i class="fa fa-pencil" aria-hidden="true"></i></a>
</span></div>

<div class="my-footer"><span>
<img src="${smallLogo}" alt="${logoAlt}" style="height: 40px;"/>
</span></div>

---
class: center, middle, inverse

<img src="${coverLogo}" alt="${logoAlt}" class="cover-logo"/>
<br/>

${titleHeading}

<br/>
<br/>

${authorLine}

<div class="footnote" style="bottom: 4em;">
  ${footnoteLine}
</div>

<div class="footnote" style="bottom: 2em;">
    <strong>Tip: </strong>press <kbd>P</kbd> to view the presenter notes | <i class="fa fa-arrows"></i> Use arrow keys to move between slides
</div>

???
Presenter notes contain extra information which might be useful if you intend to use these slides for teaching.

Press \`P\` again to switch presenter notes off

Press \`C\` to create a new window where the same presentation will be displayed.
This window is linked to the main window. Changing slides on one will cause the
slide to change on the other.

Useful when presenting.

${reqs.length ? `---\n\n## Requirements\n\nBefore diving into this slide deck, we recommend you to have a look at:\n\n${reqs.join('\n')}\n\n---\n` : ''}${listSlide('Questions', fm.questions, '')}${listSlide('Objectives', fm.objectives, '')}${bodySep}${cleanBody}

${keySep}${listSlide('Key points', fm.key_points, '')}
## Thank You!

This material is the result of a collaborative work. Thanks to the [Galaxy Training Network](https://training.galaxyproject.org) and all the contributors!

${authorLine}

<div style="display: flex;flex-direction: row;align-items: center;justify-content: center;">
<img src="${coverLogo}" alt="${logoAlt}" style="height: 100px;"/>
</div>

Tutorial Content is licensed under <a rel="license" href="https://spdx.org/licenses/${esc(String(fm.license || 'CC-BY-4.0'))}">${esc(String(fm.license || 'Creative Commons Attribution 4.0 International License'))}</a>.<br/>
${fm.copyright ? esc(String(fm.copyright)) : ''}
</textarea>
<script src="/training-material/assets/js/remark-latest.min.js"></script>
<script src="/training-material/assets/js/clipboard.min.js"></script>
<script>
  var slideshow = remark.create({navigation: {scroll: false}, ratio: '16:9'});
  var hljs = remark.highlighter.engine;
  var snippets = document.querySelectorAll('code.remark-code');
  [].forEach.call(snippets,function(snippet){
    snippet.firstChild.insertAdjacentHTML('beforebegin','<button class="btn btn-light" data-clipboard-snippet><i class="fa fa-copy"></i>&nbsp;Copy</button>');
  });
  var clipboardSnippets = new ClipboardJS('[data-clipboard-snippet]',{
    target: function(trigger){ return trigger.parentElement; }
  });
</script>
</body>
</html>
`
}

/** Render one slides source file to a deck HTML string. */
function renderDeckForFile(
  root: string,
  plugin: { absRefs: Set<string> },
  relSlash: string,
): string | null {
  const file = path.join(root, relSlash)
  let code: string
  try {
    code = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const data = scanSite(root)
  code = dedupeFrontmatter(code)
  const { fm, body } = parseFrontmatter(code)
  if (!fm.url) fm.url = '/' + relSlash
  setPageDir(fm)
  const ctx: Ctx = {
    fm,
    vars: {},
    includeParams: {},
    fileDir: path.dirname(file),
    citedKeys: [],
    servers: (data as any).serversFull,
  }
  let expanded = expandLiquid(
    replaceGtnStatsSnippetPlain(body, data),
    ctx,
    data,
    root,
    0,
    plugin.absRefs,
  )
  // Resolve relative asset URLs against the slides file location and
  // register them for copying (decks are static HTML, no asset imports).
  // Root-relative URLs re-gain the /training-material base that
  // expandLiquid strips (remark decks get no VitePress base rewriting).
  const dirSlash = relSlash.slice(0, relSlash.lastIndexOf('/') + 1)
  const resolveRel = (target: string): string => {
    if (/^(https?:)?\/\//.test(target) || target.startsWith('#') || target.startsWith('data:')) return target
    if (target.startsWith('/training-material/')) return target
    if (target.startsWith('/')) return '/training-material' + target
    const joined = path.posix.normalize(dirSlash + target.split(/[?#]/)[0])
    const suffix = target.slice(target.split(/[?#]/)[0].length)
    plugin.absRefs.add(joined)
    return '/training-material/' + joined + suffix
  }
  expanded = expanded
    .replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (_m, pre, url) => pre + resolveRel(url))
    .replace(/(src|href)="([^"]+)"/g, (_m, attr, url) =>
      /^(https?:)?\/\//.test(url) || url.startsWith('#')
        ? _m
        : `${attr}="${resolveRel(url)}"`,
    )
  for (const a of [
    'assets/js/remark-latest.min.js',
    'assets/js/clipboard.min.js',
    'assets/css/slides.gen.css',
    'assets/css/themes.gen.css',
    'assets/css/vars.gen.css',
    'assets/fontawesome/css/all.min.css',
    'assets/images/GTNLogo1000.png',
    'assets/images/GTN-60px.png',
  ]) plugin.absRefs.add(a)
  for (const p of [fm.logo, fm.small_logo]) {
    const s = String(p || '').trim()
    if (s && s !== 'GTN' && !/^https?:\/\//.test(s)) plugin.absRefs.add(s.replace(/^\//, ''))
  }
  expanded = prefixDeckBaseLinks(expanded)
  return buildSlidesDeck(fm, expanded, relSlash, data)
}
