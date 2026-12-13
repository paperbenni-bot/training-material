// Liquid mini-evaluator: expressions, conditions, filters, variable
// resolution, frontmatter deduping. Mirrors the subset of Jekyll/Liquid
// semantics GTN content actually uses.
import { parse as parseYamlLoose, stringify as stringifyYaml } from 'yaml'
import { BASE } from './types.ts'
import type { Ctx } from './types.ts'

/** Mirrors the link-bearing `site.*` settings in _config.yml. Without
 *  these, `{{ site.github_repository }}/issues/new` resolved to
 *  `/issues/new` (404, or `./.html` for a bare `({{ site.github_repository }})`)
 *  and `mailto:{{ site.email }}` to an empty mailto. */
const SITE_CONFIG: Record<string, any> = {
  title: 'Galaxy Training!',
  email: 'galaxytrainingnetwork@gmail.com',
  description:
    'A collection of tutorials generated and maintained by Galaxy Community Members across the world',
  url: 'https://training.galaxyproject.org',
  baseurl: BASE.replace(/\/$/, ''),
  github_repository: 'https://github.com/galaxyproject/training-material',
  github_repository_branch: 'main',
  gitter_url: 'https://gitter.im/Galaxy-Training-Network/Lobby',
  logo: 'assets/images/GTNLogo1000.png',
  small_logo: 'assets/images/GTN-60px.png',
  help_url: 'https://help.galaxyproject.org/',
  slack: {
    invite_link: 'http://gxy.io/gtn-slack',
    general_channel: 'https://gtnsmrgsbord.slack.com/channels/general',
    social_channel: 'https://gtnsmrgsbord.slack.com/channels/social',
    single_cell_channel: 'https://gtnsmrgsbord.slack.com/archives/C06PBRR40D7',
  },
}

export function siteLookup(path: string): any {
  let v: any = SITE_CONFIG
  for (const p of path.split('.')) {
    if (v == null || typeof v !== 'object') return undefined
    v = v[p]
  }
  return v
}

export function dedupeFrontmatter(code: string): string {
  const m = code.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/)
  if (!m) return code
  try {
    parseYamlLoose(m[2])
    return code
  } catch {
    try {
      const obj = parseYamlLoose(m[2], { uniqueKeys: false }) as any
      const fixed = stringifyYaml(obj, { lineWidth: 0 })
      return `---\n${fixed}---\n` + code.slice(m[0].length)
    } catch {
      return code
    }
  }
}

export function evalExpr(expr: string, ctx: Ctx): any {
  expr = expr.trim()
  // filter pipeline: base | filter: arg | filter2
  if (expr.includes('|')) {
    const stages = expr.split('|').map((s) => s.trim())
    let val = evalExpr(stages[0], ctx)
    for (const stage of stages.slice(1)) {
      const fm = stage.match(/^(\w+)(?::\s*(["'])(.*?)\2)?$/)
      if (!fm) continue
      const arg = fm[3] ?? ''
      switch (fm[1]) {
        case 'split':
          val = typeof val === 'string' ? val.split(arg) : []
          break
        case 'remove':
          val = typeof val === 'string' ? val.split(arg).join('') : val
          break
        case 'replace':
          val = typeof val === 'string' ? val.split(arg).join('') : val
          break
        case 'default':
          val = val === undefined || val === '' ? arg : val
          break
        case 'size':
          val = Array.isArray(val) || typeof val === 'string' ? val.length : 0
          break
        case 'upcase':
          val = typeof val === 'string' ? val.toUpperCase() : val
          break
        case 'downcase':
          val = typeof val === 'string' ? val.toLowerCase() : val
          break
        case 'join':
          val = Array.isArray(val) ? val.join(arg || ',') : val
          break
        case 'strip':
          val = typeof val === 'string' ? val.trim() : val
          break
        case 'list_usegalaxy_servers':
          val = [...(ctx.servers || [])]
          break
        case 'list_usegalaxy_servers_shuffle': {
          const arr = [...(ctx.servers || [])]
          for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[arr[i], arr[j]] = [arr[j], arr[i]]
          }
          val = arr
          break
        }
      }
    }
    return val
  }
  const idxM = expr.match(/^([\w.]+)\[(\d+)\]$/)
  if (idxM) {
    const arr = evalExpr(idxM[1], ctx)
    return Array.isArray(arr) ? arr[Number(idxM[2])] : undefined
  }
  if (/^["'].*["']$/.test(expr)) return expr.slice(1, -1)
  if (/^\d+$/.test(expr)) return Number(expr)
  if (/^page\./.test(expr)) return ctx.fm[expr.slice(5)]
  if (/^include\./.test(expr)) return ctx.includeParams[expr.slice(8)]
  if (/^site\./.test(expr)) return siteLookup(expr.slice(5))
  const dotM = expr.match(/^([A-Za-z_]\w*)((?:\.\w+)+)$/)
  if (dotM && ctx.vars[dotM[1]] !== undefined) {
    let v: any = ctx.vars[dotM[1]]
    for (const part of dotM[2].split('.').filter(Boolean)) {
      if (v == null) return undefined
      v = v[part]
    }
    return v
  }
  if (ctx.vars[expr] !== undefined) return ctx.vars[expr]
  return undefined
}

export function str(v: any): string {
  if (v === undefined || v === null) return ''
  return String(v)
}

/** Evaluate the tiny Liquid-condition subset found in GTN content. */
export function evalCond(cond: string, ctx: Ctx): boolean | null {
  cond = cond.trim()
  const lookup = (expr: string): any => {
    expr = expr.trim()
    if (/^page\./.test(expr)) return ctx.fm[expr.slice(5)]
    if (/^include\./.test(expr)) return ctx.includeParams[expr.slice(8)]
    if (/^site\./.test(expr)) return siteLookup(expr.slice(5))
    if (ctx.vars[expr] !== undefined) return ctx.vars[expr]
    // Dotted loop vars (material.hands_on, topic.tag_based, ...):
    // resolve through evalExpr instead of treating them as unknown
    // (which kept both if/else branches and emitted broken links).
    return evalExpr(expr, ctx)
  }
  const parts = cond.split(/\s+(and|or)\s+/)
  if (parts.length > 2) return null // keep it simple; caller unwraps
  const evalAtom = (a: string): boolean | null => {
    const m = a.match(/^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/)
    if (m) {
      const l = lookup(m[1])
      let r: any = m[3].trim()
      if (/^["'].*["']$/.test(r)) r = r.slice(1, -1)
      else if (/^\d+$/.test(r)) r = Number(r)
      else r = lookup(r)
      switch (m[2]) {
        case '==': return l == r
        case '!=': return l != r
        case '>': return l > r
        case '<': return l < r
        case '>=': return l >= r
        case '<=': return l <= r
      }
    }
    const bareExpr = a.trim()
    // Liquid literals: only false/nil are falsy.
    if (bareExpr === 'true') return true
    if (bareExpr === 'false' || bareExpr === 'nil' || bareExpr === 'null') return false
    const bare = lookup(bareExpr)
    if (bare === undefined) {
      // Jekyll/Liquid: an undefined variable is nil, and bare nil in a
      // condition is falsy (`{% if include.x %}` with no x passed takes
      // the else branch). Returning null here made every caller keep
      // BOTH branches, leaking e.g. both arms of
      // `**Continue**{% else %}**Import**`. Only a clean, parseable
      // variable path gets nil semantics; anything else (operators
      // like `contains`, modelled-poorly filters/pipes, bracket
      // lookups like site.data[t]) stays null so callers keep their
      // conservative both-branches fallback for those.
      return /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*|\[\d+\])*$/.test(bareExpr) ? false : null
    }
    return !(bare === '' || bare === false || bare === null)
  }
  const v = evalAtom(cond)
  return v
}

export function resolveVar(expr: string, ctx: Ctx): string {
  expr = expr.trim()
  if (expr === 'site.baseurl') return BASE.replace(/\/$/, '')
  if (expr === 'site.url') return 'https://training.galaxyproject.org'
  const v = evalExpr(expr, ctx)
  return v === undefined || Array.isArray(v) ? '' : str(v)
}

export function resolveCollection(expr: string, ctx: Ctx): any[] | null {
  const v = evalExpr(expr, ctx)
  return Array.isArray(v) ? v : null
}

/* ------------------------------------------------------------------ */
/* Bibliography formatting, mirroring _layouts/g3.csl as rendered by   */
/* _plugins/gtn/scholar.rb (CiteProc) + Jekyll scholar tags on the old */
/* site:                                                               */
/*  - in-text: author-short (family/von only), et-al-min=3/use-first=1 */
/*    -> "Cowman <i>et al.</i> 1988", "Grzywacz and Moore 2017".       */
/*  - bibliography: et-al-min=6/use-first=5, first author inverted     */
/*    ("Last, F. M." + trailing von particle), rest natural-order      */
/*    initials, bold title, per-type container/publisher branches.     */
/*  - render_citation appendages after the CSL text: note, DOI link,   */
/*    URL link (suppressed when it is a doi.org URL and a DOI exists), */
/*    ISBN.                                                            */
/* ------------------------------------------------------------------ */

export interface BibEntryLike {
  [key: string]: any
}

interface BibName {
  given: string[]
  von: string[]
  family: string
  suffix: string
}

interface BibNameList {
  names: BibName[]
  etAl: boolean
}

interface NormBib {
  bibtype: string
  title: string
  author: string
  editor: string
  translator: string
  yearRaw: string
  journal: string
  booktitle: string
  volume: string
  number: string
  pages: string
  publisher: string
  address: string
  series: string
  doi: string
  url: string
  isbn: string
  note: string
  howpublished: string
  genre: string
}

const BIB_TYPES = new Set([
  'article', 'book', 'inbook', 'incollection', 'inproceedings', 'proceedings',
  'manual', 'misc', 'online', 'software', 'dataset', 'techreport',
  'phdthesis', 'mastersthesis', 'thesis', 'unpublished', 'inpress',
  'wholejournal',
])

const LATEX_ACCENTS: Record<string, string> = {
  "'a": 'á', "'e": 'é', "'i": 'í', "'o": 'ó', "'u": 'ú', "'y": 'ý', "'n": 'ń', "'c": 'ć', "'s": 'ś', "'z": 'ź', "'r": 'ŕ', "'l": 'ĺ',
  '`a': 'à', '`e': 'è', '`i': 'ì', '`o': 'ò', '`u': 'ù',
  '^a': 'â', '^e': 'ê', '^i': 'î', '^o': 'ô', '^u': 'û',
  '"a': 'ä', '"e': 'ë', '"i': 'ï', '"o': 'ö', '"u': 'ü', '"y': 'ÿ',
  '~a': 'ã', '~n': 'ñ', '~o': 'õ',
  '=a': 'ā', '=e': 'ē', '=i': 'ī', '=o': 'ō', '=u': 'ū',
  '.c': 'ċ', '.e': 'ė', '.g': 'ġ', '.z': 'ż',
  'Ha': 'ő', 'Ho': 'ő', 'Hu': 'ű',
}

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
}

/** Clean a raw .bib value for display: decode common LaTeX, strip braces. */
export function cleanBibText(value: any): string {
  if (value === undefined || value === null) return ''
  let s = String(value)
  s = s.replace(/\\url\s*\{([^}]*)\}/gi, '$1')
  const accent = (cmd: string, letter: string) => {
    if (letter === 'i' || letter === 'j') letter = letter
    const hit = LATEX_ACCENTS[`${cmd}${letter.toLowerCase()}`]
    if (hit) return letter === letter.toUpperCase() && /[A-Z]/.test(letter) ? hit.toUpperCase() : hit
    return letter
  }
  s = s.replace(/\\c\{([cC])\}/g, (_m, c: string) => (c === 'C' ? 'Ç' : 'ç'))
  s = s.replace(/\\([`'^"~=.H])\{\\?(.)\}/g, (_m, cmd: string, letter: string) => accent(cmd, letter))
  s = s.replace(/\\([`'^"~=.H])([A-Za-z])/g, (_m, cmd: string, letter: string) => accent(cmd, letter))
  s = s
    .replace(/\\AA(?![A-Za-z])/g, 'Å')
    .replace(/\\aa(?![A-Za-z])/g, 'å')
    .replace(/\\AE(?![A-Za-z])/g, 'Æ')
    .replace(/\\ae(?![A-Za-z])/g, 'æ')
    .replace(/\\OE(?![A-Za-z])/g, 'Œ')
    .replace(/\\oe(?![A-Za-z])/g, 'œ')
    .replace(/\\O(?![A-Za-z])/g, 'Ø')
    .replace(/\\o(?![A-Za-z])/g, 'ø')
    .replace(/\\ss(?![A-Za-z])/g, 'ß')
    .replace(/\\L(?![A-Za-z])/g, 'Ł')
    .replace(/\\l(?![A-Za-z])/g, 'ł')
  s = s
    .replace(/\\textbar(?![A-Za-z])/g, '|')
    .replace(/\\textless(?![A-Za-z])/g, '<')
    .replace(/\\textgreater(?![A-Za-z])/g, '>')
    .replace(/\\textendash(?![A-Za-z])/g, '–')
    .replace(/\\textemdash(?![A-Za-z])/g, '—')
    .replace(/\\less(?![A-Za-z])/g, '<')
    .replace(/\\greater(?![A-Za-z])/g, '>')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\\$/g, '$')
    .replace(/\\#/g, '#')
    .replace(/\\_/g, '_')
  s = s.replace(/\\([A-Za-z]+)/g, (_m, cmd: string) => {
    const g = GREEK[cmd.toLowerCase()]
    if (g) return /^[A-Z]/.test(cmd) ? g.toUpperCase() : g
    if (cmd === 'i') return 'i'
    if (cmd === 'j') return 'j'
    return ''
  })
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/\{([^{}]*)\}/g, '$1')
    if (next === s) break
    s = next
  }
  s = s
    .replace(/\$/g, '')
    .replace(/~/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
  return s
}

function escBibHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escBibAttr(s: string): string {
  return escBibHtml(s).replace(/"/g, '&quot;')
}

function bibRawField(e: any, ...names: string[]): string {
  for (const n of names) {
    const v = e?.[n]
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v)
  }
  return ''
}

function normalizeBibEntry(entry: any): NormBib {
  const e: any = entry || {}
  let bibtype = String(e.bibtype || e._bibtype || '').toLowerCase().trim()
  let genre = String(e.genre || '').trim()
  const typeField = String(e.type || '').trim()
  if (!bibtype && typeField && BIB_TYPES.has(typeField.toLowerCase())) {
    bibtype = typeField.toLowerCase()
  } else if (!genre) {
    genre = typeField
  }
  return {
    bibtype,
    title: bibRawField(e, 'title', 't'),
    author: bibRawField(e, 'author', 'a'),
    editor: bibRawField(e, 'editor'),
    translator: bibRawField(e, 'translator'),
    yearRaw: bibRawField(e, 'year', 'y', 'date'),
    journal: bibRawField(e, 'journal', 'journaltitle'),
    booktitle: bibRawField(e, 'booktitle'),
    volume: bibRawField(e, 'volume'),
    number: bibRawField(e, 'number', 'issue'),
    pages: bibRawField(e, 'pages', 'pagination'),
    publisher: bibRawField(e, 'publisher', 'institution', 'organization', 'school'),
    address: bibRawField(e, 'address', 'location'),
    series: bibRawField(e, 'series'),
    doi: bibRawField(e, 'doi', 'd'),
    url: bibRawField(e, 'url', 'u'),
    isbn: bibRawField(e, 'isbn'),
    note: bibRawField(e, 'note'),
    howpublished: bibRawField(e, 'howpublished'),
    genre,
  }
}

function yearFromNorm(e: NormBib): string {
  const clean = cleanBibText(e.yearRaw)
  if (/^\d{4}[a-zA-Z]?$/.test(clean)) return clean
  const m = clean.match(/\d{4}/)
  return m ? m[0] : ''
}

/** Year for sorting/legacy fields: `year`, else first 4-digit run of `date`. */
export function bibEntryYear(entry: any): string {
  return yearFromNorm(normalizeBibEntry(entry))
}

function doiFromNorm(e: NormBib): string {
  return cleanBibText(e.doi)
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
}

/** Cleaned DOI (no resolver prefix), or '' when absent. */
export function bibDoi(entry: any): string {
  return doiFromNorm(normalizeBibEntry(entry))
}

function urlFromNorm(e: NormBib): string {
  let u = cleanBibText(e.url).trim()
  if (!u && e.howpublished) {
    const m = cleanBibText(e.howpublished).match(/https?:\/\/[^\s]+/)
    if (m) u = m[0]
  }
  return u
}

/** DOI resolver URL when a DOI exists, else the entry URL (slides/cite_url). */
export function bibExternalUrl(entry: any): string | undefined {
  const e = normalizeBibEntry(entry)
  const doi = doiFromNorm(e)
  if (doi) return `https://doi.org/${doi}`
  const u = urlFromNorm(e)
  return u || undefined
}

function isWholeBraced(s: string): boolean {
  const t = s.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return false
  let depth = 0
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '{') depth++
    else if (t[i] === '}') depth--
    if (depth === 0 && i < t.length - 1) return false
  }
  return depth === 0
}

function startsLower(tok: string): boolean {
  const m = tok.match(/\p{L}/u)
  return !!m && m[0] === m[0].toLowerCase() && m[0] !== m[0].toUpperCase()
}

function initialsForToken(tok: string): string[] {
  if (tok.includes('-')) {
    const joined = tok
      .split('-')
      .map((p) => initialsForToken(p).join(' '))
      .filter(Boolean)
    return joined.length ? [joined.join('-')] : []
  }
  if (/\./.test(tok) && /^(?:\p{L}\.)+\p{L}?\.?$/u.test(tok)) {
    return (tok.match(/\p{L}/gu) || []).map((c) => c.toUpperCase() + '.')
  }
  const stripped = tok.replace(/\./g, '')
  if (/^\p{L}$/u.test(stripped)) return [stripped.toUpperCase() + '.']
  if (tok === stripped && /^[A-Z]{2,4}$/.test(stripped)) {
    return [...stripped].map((c) => c + '.')
  }
  const m = tok.match(/\p{L}/u)
  return m ? [m[0].toUpperCase() + '.'] : []
}

function initialsOf(given: string[]): string[] {
  const out: string[] = []
  for (const tok of given) out.push(...initialsForToken(tok))
  return out
}

/** BibTeX name parsing approximating citeproc-ruby's BibTeX conversion:
 *  "Last, First" / "von Last, First" comma forms and "First von Last"
 *  free forms (lowercase-start tokens form the von particle, which
 *  the old site renders trailing the initials when inverted:
 *  "van Oers, M. M." -> bib "Oers, M. M. van", in-text "van Oers"). */
export function parseBibNames(rawAuthor: any): BibNameList {
  const names: BibName[] = []
  let etAl = false
  if (rawAuthor === undefined || rawAuthor === null) return { names, etAl }
  const raw = String(rawAuthor)
  for (let seg of raw.split(/\s+and\s+/i)) {
    seg = seg.trim()
    if (!seg) continue
    if (/^others\.?$/i.test(seg) || /^et\s+al\.?$/i.test(seg)) {
      etAl = true
      continue
    }
    const stripped = seg.replace(/,?\s*et\s+al\.?\s*$/i, '')
    if (stripped !== seg) {
      etAl = true
      seg = stripped.trim()
      if (!seg) continue
    }
    if (isWholeBraced(seg)) {
      const family = cleanBibText(seg)
      if (family) names.push({ given: [], von: [], family, suffix: '' })
      continue
    }
    const cleaned = cleanBibText(seg)
    if (!cleaned) continue
    if (cleaned.includes(',')) {
      const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean)
      if (!parts.length) continue
      let familyPart = parts[0]
      let givenPart = ''
      let suffix = ''
      if (parts.length >= 3) {
        suffix = parts.slice(1, -1).join(' ')
        givenPart = parts[parts.length - 1]
      } else if (parts.length === 2) {
        givenPart = parts[1]
      }
      const famToks = familyPart.split(/\s+/).filter(Boolean)
      let vi = 0
      while (vi < famToks.length - 1 && startsLower(famToks[vi])) vi++
      names.push({
        given: givenPart ? givenPart.split(/\s+/).filter(Boolean) : [],
        von: famToks.slice(0, vi),
        family: famToks.slice(vi).join(' '),
        suffix,
      })
    } else {
      const toks = cleaned.split(/\s+/).filter(Boolean)
      if (toks.length === 1) {
        names.push({ given: [], von: [], family: toks[0], suffix: '' })
        continue
      }
      let firstLower = -1
      for (let i = 1; i < toks.length; i++) {
        if (startsLower(toks[i])) {
          firstLower = i
          break
        }
      }
      if (firstLower < 0) {
        names.push({ given: toks.slice(0, -1), von: [], family: toks[toks.length - 1], suffix: '' })
        continue
      }
      let j = firstLower
      while (j < toks.length && startsLower(toks[j])) j++
      let von = toks.slice(firstLower, j)
      const rest = toks.slice(j)
      let family: string
      if (!rest.length) {
        family = toks[toks.length - 1]
        von = von.slice(0, -1)
      } else if (rest.length === 1) {
        family = rest[0]
      } else if (/^[^A-Za-z]/.test(rest[rest.length - 1])) {
        family = rest.slice(-2).join(' ')
        von = von.concat(rest.slice(0, -2))
      } else {
        family = rest[rest.length - 1]
        von = von.concat(rest.slice(0, -1))
      }
      names.push({ given: toks.slice(0, firstLower), von, family, suffix: '' })
    }
  }
  return { names, etAl }
}

function shortNameText(n: BibName): string {
  return [n.von.join(' '), n.family].filter(Boolean).join(' ')
}

/** Short (von + family) form of the first author, for legacy `a` fields. */
export function bibFirstAuthorShort(entry: any): string {
  const e = normalizeBibEntry(entry)
  const parsed = parseBibNames(e.author)
  return parsed.names[0] ? shortNameText(parsed.names[0]) : ''
}

function bibNameInverted(n: BibName): string {
  const init = initialsOf(n.given)
  const von = n.von.join(' ')
  if (!n.family) return escBibHtml([init.join(' '), von].filter(Boolean).join(' '))
  let s = escBibHtml(n.family)
  if (init.length) s += `, ${escBibHtml(init.join(' '))}`
  if (von) s += ` ${escBibHtml(von)}`
  if (n.suffix) s += ` ${escBibHtml(n.suffix)}`
  return s
}

function bibNameNaturalInitials(n: BibName): string {
  const init = initialsOf(n.given)
  const parts = [init.join(' '), n.von.join(' '), n.family].filter(Boolean)
  return escBibHtml(parts.join(' '))
}

function bibNameNaturalFull(n: BibName): string {
  const parts = [n.given.join(' '), n.von.join(' '), n.family].filter(Boolean)
  return escBibHtml(parts.join(' '))
}

function bibAuthorListHtml(parsed: BibNameList): string {
  const truncated = parsed.etAl || parsed.names.length >= 6
  const shown = truncated ? parsed.names.slice(0, 5) : parsed.names
  const parts = shown.map((n, i) => (i === 0 ? bibNameInverted(n) : bibNameNaturalInitials(n)))
  if (!parts.length) return ''
  if (truncated) return `${parts.join(', ')} <i>et al.</i>`
  if (parts.length === 1) return parts[0]
  if (parts.length === 2) return `${parts[0]}, and ${parts[1]}`
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`
}

function joinAndNatural(parts: string[]): string {
  if (parts.length <= 1) return parts[0] || ''
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`
}

function editorTranslatorParenHtml(e: NormBib): string {
  const ed = parseBibNames(e.editor)
  if (ed.names.length) {
    const label = ed.names.length > 1 ? 'Eds.' : 'Ed.'
    return `(${ed.names.map(bibNameNaturalInitials).join(', ')}, ${label})`
  }
  const tr = parseBibNames(e.translator)
  if (tr.names.length) {
    const label = tr.names.length > 1 ? 'Trs.' : 'Tr.'
    return `(${tr.names.map(bibNameNaturalInitials).join(', ')}, ${label})`
  }
  return ''
}

function cleanPages(raw: string): string {
  let s = cleanBibText(raw)
  s = s.replace(/\s+-\s+/g, '–').replace(/--+/g, '–').replace(/(\d)-(\d)/g, '$1–$2')
  return s.trim()
}

function strippedEndsWith(html: string, re: RegExp): boolean {
  return re.test(html.replace(/<[^>]*>/g, '').trim())
}

function addDot(html: string): string {
  if (!html) return html
  return strippedEndsWith(html, /[.!?]$/) ? html : `${html}.`
}

function publisherMacroHtml(e: NormBib, italic: boolean): string {
  const pub = cleanBibText(e.publisher)
  const place = cleanBibText(e.address)
  if (!pub && !place) return ''
  const pubHtml = pub ? (italic ? `<i>${escBibHtml(pub)}</i>` : escBibHtml(pub)) : ''
  return [pubHtml, place ? escBibHtml(place) : ''].filter(Boolean).join(', ')
}

/** In-text CSL citation (g3.csl author-short macro), as an old-site
 *  `<span class="citation">` with an anchor to the bibliography entry
 *  (or, on slides layouts, a link to the DOI/URL like the old deck). */
export function formatInTextCitation(
  entry: any,
  key: string,
  opts: { external?: boolean } = {},
): string {
  const fallback = `<span class="citation">@${escBibHtml(String(key))}</span>`
  if (!entry) return fallback
  const e = normalizeBibEntry(entry)
  const year = yearFromNorm(e)
  const title = cleanBibText(e.title)
  const parsed = parseBibNames(e.author)
  let label = ''
  const shortList = (p: BibNameList): string => {
    if (p.etAl || p.names.length >= 3) return `${escBibHtml(shortNameText(p.names[0]))} <i>et al.</i>`
    if (p.names.length === 2) {
      return `${escBibHtml(shortNameText(p.names[0]))} and ${escBibHtml(shortNameText(p.names[1]))}`
    }
    return escBibHtml(shortNameText(p.names[0]))
  }
  if (parsed.names.length) {
    label = shortList(parsed)
  } else {
    const sub = parseBibNames(e.editor)
    const subList = sub.names.length ? sub : parseBibNames(e.translator)
    if (subList.names.length) {
      label = shortList(subList)
    } else if (title) {
      label = `“<b>${escBibHtml(title)}</b>”`
    }
  }
  if (year) label = label ? `${label} ${escBibHtml(year)}` : escBibHtml(year)
  if (!label) return fallback
  let inner = label
  if (opts.external) {
    const furl = bibExternalUrl(entry)
    if (furl) inner = `<a href="${escBibAttr(furl)}">${label}</a>`
  } else {
    inner = `<a href="#${escBibAttr(String(key))}">${label}</a>`
  }
  return `<span class="citation">${inner}</span>`
}

/** Full bibliography entry HTML (g3.csl bibliography branch plus the
 *  scholar.rb appendages), without the surrounding <li>. */
export function formatBibliographyEntry(entry: any, key = ''): string {
  if (!entry) return escBibHtml(String(key))
  const e = normalizeBibEntry(entry)
  const title = cleanBibText(e.title)
  const year = yearFromNorm(e)
  const titleBold = title ? `<b>${escBibHtml(title)}</b>` : ''
  const authors = parseBibNames(e.author)
  const editors = parseBibNames(e.editor)
  const translators = parseBibNames(e.translator)

  let authHtml = ''
  let titleInHeader = false
  if (authors.names.length) {
    authHtml = bibAuthorListHtml(authors)
  } else if (editors.names.length) {
    authHtml = `${bibAuthorListHtml(editors)} (${editors.names.length > 1 ? 'Eds.' : 'Ed.'})`
  } else if (translators.names.length) {
    authHtml = `${bibAuthorListHtml(translators)} (${translators.names.length > 1 ? 'Trs.' : 'Tr.'})`
  } else if (titleBold) {
    authHtml = titleBold
    titleInHeader = true
  }
  const header = [authHtml, year ? escBibHtml(year) : ''].filter(Boolean).join(', ')

  const containerArticle = cleanBibText(e.journal || e.booktitle)
  const containerChapter = cleanBibText(e.booktitle || e.journal)
  const pages = e.pages ? cleanPages(e.pages) : ''
  const volume = cleanBibText(e.volume)
  const edParen =
    authors.names.length && (editors.names.length || translators.names.length)
      ? editorTranslatorParenHtml(e)
      : ''

  let bt = e.bibtype
  if (!bt) {
    if (e.booktitle) bt = 'incollection'
    else if (e.journal) bt = 'article'
    else if (e.publisher) bt = 'book'
    else bt = 'misc'
  }

  let body = ''
  if (bt === 'book' || bt === 'proceedings' || bt === 'wholejournal') {
    let tseg = ''
    if (!titleInHeader && titleBold) {
      tseg = addDot(edParen ? `${titleBold} ${edParen}` : titleBold)
    }
    const pub = publisherMacroHtml(e, true)
    const pubSeg = pub ? addDot(pub) : ''
    body = [tseg, pubSeg].filter(Boolean).join(' ')
  } else if (bt === 'inbook' || bt === 'incollection' || bt === 'inproceedings') {
    const inParts: string[] = []
    if (pages) inParts.push(`pp. ${escBibHtml(pages)}`)
    if (containerChapter) {
      inParts.push(
        `<span style="font-style: normal">in</span> <i>${escBibHtml(containerChapter)}</i>,`,
      )
    }
    if (editors.names.length) {
      inParts.push(`edited by ${joinAndNatural(editors.names.map(bibNameNaturalFull))}`)
    } else if (translators.names.length) {
      inParts.push(`translated by ${joinAndNatural(translators.names.map(bibNameNaturalFull))}`)
    }
    const series = cleanBibText(e.series)
    if (series) {
      const num = cleanBibText(e.number)
      inParts.push(`${escBibHtml(series)}${num ? ` ${escBibHtml(num)}` : ''},`)
    }
    const pub = publisherMacroHtml(e, true)
    if (pub) inParts.push(pub)
    let inJoined = inParts.join(' ')
    if (inJoined) {
      inJoined = inJoined.endsWith(',') ? `${inJoined.slice(0, -1)}.` : addDot(inJoined)
    }
    if (!titleInHeader && titleBold) {
      body = inJoined ? `${titleBold}, ${inJoined}` : addDot(titleBold)
    } else {
      body = inJoined
    }
  } else if (bt === 'techreport') {
    const pub = cleanBibText(e.publisher)
    const plainParts = [
      pub ? escBibHtml(pub) : '',
      cleanBibText(e.series) ? escBibHtml(cleanBibText(e.series)) : '',
      e.genre ? escBibHtml(cleanBibText(e.genre)) : '',
      cleanBibText(e.number) ? escBibHtml(cleanBibText(e.number)) : '',
    ].filter(Boolean)
    let tseg = ''
    if (!titleInHeader && titleBold) tseg = `${titleBold}:`
    let seg = [tseg, plainParts.join(' ')].filter(Boolean).join(' ')
    if (pages) seg += `${seg ? ', ' : ''}${escBibHtml(pages)} p.`
    body = seg && !strippedEndsWith(seg, /[.!?:]$/) ? addDot(seg) : seg
    if (body && tseg && !plainParts.length && !pages) body = addDot(body)
  } else if (bt === 'phdthesis' || bt === 'mastersthesis' || bt === 'thesis') {
    const genre = cleanBibText(e.genre) ||
      (bt === 'phdthesis' ? 'PhD thesis' : bt === 'mastersthesis' ? "Master's thesis" : 'Thesis')
    const pub = cleanBibText(e.publisher)
    let seg = titleInHeader ? '' : titleBold
    if (seg && genre) seg += ` [${escBibHtml(genre)}]`
    if (pub) seg += `${seg ? ': ' : ''}${escBibHtml(pub)}`
    if (pages) seg += `${seg ? ', ' : ''}${escBibHtml(pages)} p.`
    body = seg ? addDot(seg) : ''
  } else {
    let tseg = ''
    if (!titleInHeader && titleBold) {
      tseg = addDot(edParen ? `${titleBold} ${edParen}` : titleBold)
    }
    const contParts = [
      containerArticle ? escBibHtml(containerArticle) : '',
      volume ? `${escBibHtml(volume)}:` : '',
      pages ? escBibHtml(pages) : '',
    ].filter(Boolean)
    let contSeg = contParts.join(' ')
    if (contSeg && !strippedEndsWith(contSeg, /:$/) && !strippedEndsWith(contSeg, /[.!?]$/)) {
      contSeg = addDot(contSeg)
    }
    body = [tseg, contSeg].filter(Boolean).join(' ')
  }

  let main = [header, body].filter(Boolean).join(' ')
  if (main && !strippedEndsWith(main, /[.:]$/)) main = addDot(main)

  const appends: string[] = []
  const note = cleanBibText(e.note)
  if (note) appends.push(addDot(escBibHtml(note)))
  const doi = doiFromNorm(e)
  if (doi) appends.push(`<a href="https://doi.org/${escBibAttr(doi)}">${escBibHtml(doi)}</a>`)
  const url = urlFromNorm(e)
  if (url && !(url.includes('doi.org') && doi)) {
    appends.push(`<a href="${escBibAttr(url)}">${escBibHtml(url)}</a>`)
  }
  const isbn = cleanBibText(e.isbn)
  if (isbn) appends.push(`ISBN: ${escBibHtml(isbn)}`)

  const out = [main, ...appends].filter(Boolean).join(' ')
  return out || escBibHtml(String(key))
}

/** Sort key mirroring jekyll-scholar's BibTag sort (date, then names). */
export function bibSortKey(entry: any): string {
  const e = normalizeBibEntry(entry)
  const year = yearFromNorm(e)
  const who = cleanBibText(e.author || e.editor || e.title).toLowerCase()
  return `${year} ${who} ${cleanBibText(e.title).toLowerCase()}`
}

export function sortBibKeys(keys: string[], bib: Record<string, any>): string[] {
  return [...keys].sort((a, b) => {
    const ka = bibSortKey(bib[a] || { title: a })
    const kb = bibSortKey(bib[b] || { title: b })
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
}
