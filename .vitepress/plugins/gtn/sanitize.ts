// Post-transform sanitizers: fence-aware quote stripping, unknown-tag
// escaping, raw-region restore, comment/script/mustache neutralization.
function scanFences(lines: string[], quotedIsFence: boolean): { mask: Set<number>; boundaries: Set<number> } {
  const mask = new Set<number>()
  const boundaries = new Set<number>()
  let openLen = 0
  let fenceChar = ''
  lines.forEach((line, idx) => {
    if (!quotedIsFence && /^\s*>/.test(line)) {
      if (openLen > 0) mask.add(idx)
      return
    }
    const normalized = line.replace(/^(\s*(?:>\s*)+)/, '')
    const fence = normalized.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (fence && openLen === 0 && (fence[2] || '').includes(fence[1][0].repeat(3))) {
      // single-line fence/code-span (```code```): mask line only, never toggle
      mask.add(idx)
      return
    }
    if (fence) {
      const run = fence[1]
      const rest = fence[2] || ''
      if (openLen === 0) {
        openLen = run.length
        fenceChar = run[0]
        mask.add(idx)
        boundaries.add(idx)
      } else if (run[0] === fenceChar && run.length >= openLen && rest.trim() === '') {
        // closers cannot carry an info string (```bash inside a fence
        // is content, not a closer)
        openLen = 0
        mask.add(idx)
        boundaries.add(idx)
      } else if (openLen > 0) {
        mask.add(idx)
      }
      return
    }
    if (openLen > 0) mask.add(idx)
  })
  return { mask, boundaries }
}

export function fenceMask(lines: string[], quotedIsFence = true): Set<number> {
  return scanFences(lines, quotedIsFence).mask
}

export function fenceBoundaries(lines: string[], quotedIsFence = true): Set<number> {
  return scanFences(lines, quotedIsFence).boundaries
}

export function quoteLevels(line: string): number {
  const m = line.match(/^\s*(?:>\s*)+/)
  return m ? (m[0].match(/>/g) || []).length : 0
}

/** Strip leftover blockquote `>` levels everywhere (outside fences).
 *  In GTN content, blockquotes are either boxes (converted above) or
 *  the `> >` code-tab pattern; residual quotes make markdown-it emit
 *  <blockquote> elements that cross </li>/</div> boundaries and break
 *  Vue's template parser. Plain prose quotes lose quote styling only —
 *  text is preserved. Fence-aware.
 *
 *  Exception: standalone plain blockquotes survive as markdown
 *  blockquotes (VitePress styles them, as the old site did) when the
 *  whole quote run is blank-line/GtnBox bounded, fence-free and has
 *  real content. Everything else (lazy continuations, fence-adjacent
 *  runs, code-tab leftovers followed by an IAL line, runs glued to
 *  lists/HTML) keeps the old strip behaviour so currently-correct
 *  pages render identically. */

export function stripResidualQuotes(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const bounds = fenceBoundaries(lines)
  const preserve = new Set<number>()
  {
    const isQuoteLine = (idx: number) => !mask.has(idx) && quoteLevels(lines[idx]) > 0
    const isBoundaryLine = (idx: number) =>
      idx < 0 ||
      idx >= lines.length ||
      lines[idx].trim() === '' ||
      /^\s*<\/?GtnBox[\s>]/.test(lines[idx])
    let i = 0
    while (i < lines.length) {
      if (!isQuoteLine(i)) {
        i++
        continue
      }
      let j = i
      while (j < lines.length && isQuoteLine(j)) j++
      const hasContent = lines
        .slice(i, j)
        .some((l) => l.replace(/^(\s*(?:>\s*)+)/, '').replace(/\{:[^}]*\}/g, '').trim() !== '')
      if (hasContent && isBoundaryLine(i - 1) && isBoundaryLine(j)) {
        for (let k = i; k < j; k++) preserve.add(k)
      }
      i = j
    }
  }
  let inFence = false
  let strippedFence = false
  const out: string[] = []
  lines.forEach((line, idx) => {
    if (preserve.has(idx)) {
      out.push(line)
      return
    }
    const normalized = line.replace(/^(\s*(?:>\s*)+)/, '')
    if (bounds.has(idx)) {
      if (!inFence) {
        inFence = true
        strippedFence = normalized !== line
        out.push(normalized)
      } else {
        inFence = false
        // Only dedent closers whose opener we dedented; inner example
        // fences keep authored quotes (load-bearing vs outer fence).
        out.push(strippedFence ? normalized : line)
        strippedFence = false
      }
      return
    }
    if (mask.has(idx)) {
      out.push(line)
      return
    }
    out.push(line.replace(/^(\s*(?:>\s*)+)/, ''))
  })
  return out.join('\n')
}

export const PHRASING_TAGS = new Set([
  'kbd', 'b', 'i', 'em', 'strong', 'code', 'span', 'a', 'sub', 'sup', 'small',
  'mark', 'u', 's', 'var', 'samp', 'abbr', 'cite', 'q', 'data', 'time',
])

export const KNOWN_TAGS = new Set([
  'html', 'head', 'body', 'div', 'span', 'p', 'a', 'ul', 'ol', 'li', 'table',
  'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'code', 'pre', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'img', 'br', 'hr', 'strong', 'em', 'b',
  'i', 'u', 's', 'small', 'sub', 'sup', 'mark', 'details', 'summary',
  'section', 'article', 'header', 'footer', 'nav', 'main', 'aside',
  'figure', 'figcaption', 'form', 'input', 'button', 'label', 'select',
  'option', 'textarea', 'script', 'style', 'link', 'meta', 'title', 'time',
  'data', 'abbr', 'cite', 'q', 'kbd', 'samp', 'var', 'wbr', 'bdi', 'bdo',
  'ruby', 'rt', 'rp', 'template', 'slot', 'canvas', 'svg', 'path', 'video',
  'audio', 'source', 'track', 'iframe', 'object', 'embed', 'dl', 'dt', 'dd',
  'caption', 'colgroup', 'col', 'fieldset', 'legend', 'optgroup', 'datalist',
  'output', 'progress', 'meter', 'dialog', 'menu', 'picture',
  // our components
  'gtnbox', 'topiclanding', 'hometopics', 'homesections', 'newsindex',
  'eventsindex', 'pathwaysindex', 'contributorgrid', 'tutorialfooter', 'statsdashboard',
  'experiencesstories',
])

/** Escape stray unknown tags in prose (e.g. a literal `<Global>` in a
 *  table cell). Jekyll/kramdown pass these through as invisible unknown
 *  elements; Vue's SFC compiler rejects unclosed ones. Fence- and
 *  inline-code-aware. */

export function escapeUnknownTags(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      // split out inline code spans, transform only the rest
      const parts = line.split(/(`[^`\n]*`)/g)
      const mapped = parts.map((part, pid) => {
        if (pid % 2 === 1) return part
        let out = part.replace(/<\/?([a-zA-Z][\w-]*)(?=[\s/>])/g, (m, name) =>
          KNOWN_TAGS.has(String(name).toLowerCase()) ? m : `&lt;${m.slice(1)}`,
        )
        // Doubled-opener typos: <kbd>Enter<kbd> -> <kbd>Enter</kbd>
        out = out.replace(
          /<(\w+)>([^<]*)<\1(\s[^>]*)?>/g,
          (m, tag, inner) =>
            PHRASING_TAGS.has(String(tag).toLowerCase()) ? `<${tag}>${inner}</${tag}>` : m,
        )
        return out
      })
      return mapped.join('')
    })
    .join('\n')
}

export function restoreRawRegions(text: string, regions: string[]): string {
  return text.replace(/\u0001RAW(\d+)\u0002/g, (m, i, offset, whole) => {
    const raw = regions[Number(i)]
    if (raw === undefined) return m
    const lineStart = whole.lastIndexOf('\n', (offset as number) - 1) + 1
    const phLevel = quoteLevels(whole.slice(lineStart, offset as number))
    const lines = raw.split('\n')
    const mask = fenceMask(lines)
    return lines
      .map((line, idx) => {
        if (idx === 0 || mask.has(idx)) return line
        let strip = Math.max(0, quoteLevels(line) - phLevel)
        let out = line
        while (strip-- > 0) {
          const next = out.replace(/^\s*>\s?/, '')
          if (next === out) break
          out = next
        }
        return out
      })
      .join('\n')
  })
}

/** Unwrap kramdown `<div markdown="1">` wrappers and authored `<pre>`
 *  blocks that contain fences: markdown-it treats them as raw HTML
 *  blocks, and authored ones routinely cross list/box boundaries
 *  (breaking Vue's template parser). Content stays as markdown. */
/** Strip HTML tags inside markdown image titles: `![alt](src "<i>x</i>")`.
 *  Titles containing quoted attributes break image parsing downstream.
 *  Proper scanner (quote/escape aware), fence-aware. */
export function stripImageTitleTags(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      let out = ''
      let i = 0
      while (i < line.length) {
        const start = line.indexOf('![', i)
        if (start === -1) {
          out += line.slice(i)
          break
        }
        const closeBracket = line.indexOf(']', start)
        if (closeBracket === -1 || line[closeBracket + 1] !== '(') {
          out += line.slice(i, start + 2)
          i = start + 2
          continue
        }
        let j = closeBracket + 2
        while (j < line.length && /\s/.test(line[j])) j++
        const destStart = j
        while (j < line.length && !/\s/.test(line[j]) && line[j] !== ')') j++
        const dest = line.slice(destStart, j)
        while (j < line.length && /\s/.test(line[j])) j++
        if (j >= line.length || line[j] === ')') {
          out += line.slice(i, j)
          i = j
          continue
        }
        const q = line[j]
        if (q !== '"' && q !== "'" && q !== '(') {
          out += line.slice(i, j)
          i = j
          continue
        }
        const closeCh = q === '(' ? ')' : q
        let k = j + 1
        let title = ''
        while (k < line.length) {
          if (line[k] === '\\' && k + 1 < line.length) {
            title += line[k + 1]
            k += 2
            continue
          }
          if (line[k] === closeCh) {
            // real closer only when followed (after spaces) by ')'
            let p = k + 1
            while (p < line.length && /\s/.test(line[p])) p++
            if (p >= line.length || line[p] === ')') break
          }
          title += line[k]
          k++
        }
        if (k >= line.length) {
          out += line.slice(i)
          break
        }
        const clean = title.replace(/<[^>]*>/g, '').trim()
        out += line.slice(i, destStart)
        out += dest
        if (clean) {
          const delim = clean.includes('"') && !clean.includes("'") ? "'" : '"'
          out += ` ${delim}${clean.replace(/\\/g, '\\\\').split(delim).join('\\' + delim)}${delim}`
        }
        i = k + 1
      }
      return out
    })
    .join('\n')
}

/** Dedent tab-indented lines inside authored HTML tables so fences
 *  inside cells parse (markdown-it needs fence lines near column 0
 *  relative to the cell content). */
export function dedentHtmlTables(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  let inTable = false
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      const opens = /<table[\s>]/.test(line)
      const closes = /<\/table\s*>/.test(line)
      const wasIn = inTable
      if (opens) inTable = true
      if (closes) inTable = false
      if (!wasIn && !opens) return line
      return line.replace(/^\t+/, '')
    })
    .join('\n')
}

const HTML_BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'canvas', 'center', 'dd', 'details',
  'dialog', 'div', 'dl', 'dt', 'embed', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'iframe', 'img', 'li',
  'main', 'menu', 'nav', 'object', 'ol', 'p', 'picture', 'pre', 'section', 'summary',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'video', 'audio',
])

function indentColumns(line: string): number {
  let w = 0
  for (const ch of line) {
    if (ch === ' ') w++
    else if (ch === '\t') w += 4 - (w % 4)
    else break
  }
  return w
}

function stripIndentColumns(line: string, cols: number): string {
  let w = 0
  let i = 0
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    const remaining = cols - w
    if (remaining <= 0) break
    const tw = line[i] === '\t' ? 4 - (w % 4) : 1
    if (tw <= remaining) {
      i++
      w += tw
    } else if (line[i] === '\t') {
      return ' '.repeat(tw - remaining) + line.slice(i + 1)
    } else break
  }
  return line.slice(i)
}

/** Dedent indented authored HTML blocks so markdown-it parses them as
 *  HTML instead of indented code (visible `&lt;div …` in <pre><code>).
 *  Strict guard: chunk must start at a blank-line boundary (or BOF) with
 *  >=4 columns of indent, its first line must open a block-level tag and
 *  a strict majority of its non-blank lines must contain a tag. Fenced
 *  regions, quoted (`>`) lines and authored <pre>/<script>/<style>
 *  interiors are never touched, so genuine indented shell/python/output
 *  examples keep rendering as code. Dedent is by the chunk's minimum
 *  indent, preserving relative structure. */
export function dedentIndentedHtml(text: string, allowInlineStart = false): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const out = [...lines]
  let inRaw = false
  const rawUpdate = (line: string) => {
    if (/<\/(pre|script|style)\s*>/.test(line)) inRaw = false
    else if (/<(pre|script|style)[\s>]/.test(line)) inRaw = true
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (mask.has(i)) {
      i++
      continue
    }
    const firstTag =
      !inRaw &&
      quoteLevels(line) === 0 &&
      indentColumns(line) >= 4 &&
      (i === 0 || lines[i - 1].trim() === '')
        ? line.trimStart().match(/^<\/?([a-zA-Z][\w-]*)/)
        : null
    if (
      !firstTag ||
      (!HTML_BLOCK_TAGS.has(firstTag[1].toLowerCase()) && !allowInlineStart)
    ) {
      rawUpdate(line)
      i++
      continue
    }
    // Gather the chunk: blank lines plus >=4-column, unquoted lines.
    let lastNonBlank = i
    let j = i + 1
    while (j < lines.length && !mask.has(j)) {
      if (lines[j].trim() === '') {
        j++
        continue
      }
      if (indentColumns(lines[j]) >= 4 && quoteLevels(lines[j]) === 0) {
        lastNonBlank = j
        j++
        continue
      }
      break
    }
    const nonBlank: string[] = []
    for (let k = i; k <= lastNonBlank; k++) if (lines[k].trim() !== '') nonBlank.push(lines[k])
    const htmlLines = nonBlank.filter((l) => /<\/?[a-zA-Z][\w-]*[\s/>]/.test(l)).length
    // Relaxed (repair) mode: first line may be an inline tag remnant
    // (e.g. <i> left by dropDivPreTags) if the chunk still contains a
    // block-level tag line.
    const hasBlockLine = nonBlank.some((l) => {
      const m = l.trimStart().match(/^<(\/?)([a-zA-Z][\w-]*)/)
      return !!m && HTML_BLOCK_TAGS.has(m[2].toLowerCase())
    })
    if (htmlLines * 2 > nonBlank.length && hasBlockLine) {
      const minCols = Math.min(...nonBlank.map(indentColumns))
      if (minCols > 0) {
        for (let k = i; k <= lastNonBlank; k++) {
          if (lines[k].trim() !== '') out[k] = stripIndentColumns(lines[k], minCols)
        }
      }
    }
    for (let k = i; k <= lastNonBlank; k++) rawUpdate(lines[k])
    i = lastNonBlank + 1
  }
  return out.join('\n')
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
])

/** Repair pass for pathological authored HTML (gated per-file): balance
 *  tags at markdown-source level so Vue's template parser accepts the
 *  rendered output. Drops stray closers, auto-closes intervening tags,
 *  closes everything left open at EOF. Fence- and code-span-aware. */
/** Expand +TERM+ abbreviations (Jekyll abbreviate plugin) using the
 *  page's abbreviations frontmatter. Fence/code-span aware. */
export function expandAbbreviations(text: string, abbrs: Record<string, string>): string {
  const terms = Object.keys(abbrs)
  if (!terms.length) return text
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line
        .split(/(`[^`\n]*`)/g)
        .map((part, i) => {
          if (i % 2 === 1) return part
          return part.replace(/\+([A-Za-z0-9][A-Za-z0-9 ._-]*)\+/g, (m, term) =>
            abbrs[String(term).trim()] ? `<abbr title="${abbrs[String(term).trim()].replace(/"/g, '&quot;')}">${term}</abbr>` : m,
          )
        })
        .join('')
    })
    .join('\n')
}

/** Repair-mode only: drop authored div/pre wrapper tags (outside
 *  fences) whose nesting crosses markdown boundaries. */
export function dropDivPreTags(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line.replace(/<\/?(div|pre)\b[^>]*>/g, '')
    })
    .join('\n')
}

/** Unescape \\" inside HTML tags (authors write href=\\"…" inside
 *  captions); breaks markdown-it inline HTML parsing. Tag-scoped so
 *  image titles and prose escapes stay intact. Fence/code-aware. */
export function unescapeQuotes(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line
        .split(/(`[^`\n]*`)/g)
        .map((part, i) => {
          if (i % 2 === 1) return part
          return part.replace(/<[^>\n]*>/g, (tag) => tag.replace(/\\"/g, '"'))
        })
        .join('')
    })
    .join('\n')
}

/** Repair mode: dedent GtnBox bodies by their common indentation so
 *  list/fence structure parses consistently after box conversion. */
export function dedentGtnBoxBodies(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  const out = [...lines]
  let depth = 0
  let regionStart = -1
  const flush = (endIdx: number) => {
    if (regionStart < 0) return
    let min = Infinity
    for (let i = regionStart + 1; i < endIdx; i++) {
      if (mask.has(i) || !lines[i].trim()) continue
      const m = lines[i].match(/^ +/)
      if (m) min = Math.min(min, m[0].length)
    }
    if (min !== Infinity && min > 0) {
      for (let i = regionStart + 1; i < endIdx; i++) {
        if (mask.has(i)) continue
        out[i] = out[i].replace(new RegExp(`^ {1,${min}}`), '')
      }
    }
    regionStart = -1
  }
  lines.forEach((line, idx) => {
    if (mask.has(idx)) return
    if (/<GtnBox[\s>]/.test(line)) {
      if (depth === 0) regionStart = idx
      depth++
    }
    if (/<\/GtnBox>/.test(line)) {
      depth = Math.max(0, depth - 1)
      if (depth === 0) flush(idx)
    }
  })
  return out.join('\n')
}

/** Normalize indented fences: content/closer lines get the opener's
 *  indentation so fences inside list items stay inside the item. */
export function normalizeFenceIndent(text: string): string {
  const lines = text.split('\n')
  const { mask, boundaries } = scanFences(lines, false)
  let indent = 0
  let inFence = false
  return lines
    .map((line, idx) => {
      if (boundaries.has(idx)) {
        if (!inFence) {
          inFence = true
          indent = (line.match(/^ */) || [''])[0].length
          return line
        }
        inFence = false
        return ' '.repeat(indent) + line.trimStart()
      }
      if (mask.has(idx) && inFence && line.trim() !== '') {
        const cur = (line.match(/^ +/) || [''])[0].length
        return cur < indent ? ' '.repeat(indent - cur) + line : line
      }
      return line
    })
    .join('\n')
}

/** Ensure blank lines around <GtnBox> blocks so markdown-it closes
 *  paragraphs/list items before the component (html_block). */
export function separateGtnBoxes(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  const out: string[] = []
  lines.forEach((line, idx) => {
    const isOpen = !mask.has(idx) && /^\s*<GtnBox[\s>]/.test(line)
    const isClose = !mask.has(idx) && /^\s*<\/GtnBox>\s*$/.test(line)
    if (isOpen && out.length && out[out.length - 1].trim() !== '') out.push('')
    out.push(isOpen || isClose ? line.trimStart() : line)
    if (isClose) {
      const next = lines[idx + 1]
      if (next !== undefined && next.trim() !== '' && !/^\s*<GtnBox[\s>]/.test(next) && !/^\s*<\/GtnBox>/.test(next)) {
        out.push('')
      }
    }
  })
  return out.join('\n')
}

export function balanceHtml(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  const stack: string[] = []
  const out: string[] = []
  const tagRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    if (mask.has(li)) {
      out.push(line)
      continue
    }
    const codeSpans: [number, number][] = []
    const codeRe = /`[^`\n]*`/g
    let cm: RegExpExecArray | null
    while ((cm = codeRe.exec(line))) codeSpans.push([cm.index, cm.index + cm[0].length])
    const inCode = (pos: number) => codeSpans.some(([s, e]) => pos >= s && pos < e)
    let result = ''
    let idx = 0
    let m: RegExpExecArray | null
    tagRe.lastIndex = 0
    while ((m = tagRe.exec(line))) {
      if (inCode(m.index)) continue
      const [full, name, , selfClose] = m
      if (!name) continue
      const tag = name.toLowerCase()
      if (full.startsWith('</')) {
        const at = stack.lastIndexOf(tag)
        if (at === -1) {
          result += line.slice(idx, m.index)
          idx = m.index + full.length
          continue
        }
        while (stack.length > at + 1) {
          result += line.slice(idx, m.index) + `</${stack[stack.length - 1]}>`
          idx = m.index
          stack.pop()
        }
        stack.pop()
      } else if (!selfClose && !VOID_TAGS.has(tag)) {
        stack.push(tag)
      }
    }
    result += line.slice(idx)
    // Repair: auto-close phrasing tags opened on this line but left
    // open (e.g. `<small>(<strong>…</strong>)` missing </small>).
    while (stack.length) {
      const top = stack[stack.length - 1]
      if (!PHRASING_AUTOCLOSE.has(top)) break
      result += `</${top}>`
      stack.pop()
    }
    out.push(result)
  }
  while (stack.length) out.push(`</${stack.pop()}>`)
  return out.join('\n')
}

const PHRASING_AUTOCLOSE = new Set(['small', 'sub', 'sup', 'mark', 'u', 's'])

export function unwrapMarkdownDivs(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  type Entry = { tag: string; drop: boolean; hasFence: boolean; lineIdx: number; start: number; len: number }
  const stack: Entry[] = []
  const spans = new Map<number, [number, number][]>()
  const addSpan = (lineIdx: number, start: number, len: number) => {
    const arr = spans.get(lineIdx) || []
    arr.push([start, start + len])
    spans.set(lineIdx, arr)
  }
  lines.forEach((line, idx) => {
    if (mask.has(idx)) {
      for (const s of stack) if (s.tag === 'pre') s.hasFence = true
      return
    }
    const re = /<\/?(div|pre)\b[^>]*>/g
    let m: RegExpExecArray | null
    while ((m = re.exec(line))) {
      const tagText = m[0]
      const name = m[1]
      const isClose = tagText.startsWith('</')
      const selfClose = /\/>\s*$/.test(tagText)
      if (!isClose) {
        const drop = name === 'div' && /\bmarkdown\s*=\s*["']1["']/.test(tagText)
        if (!selfClose) stack.push({ tag: name, drop, hasFence: false, lineIdx: idx, start: m.index, len: tagText.length })
        else if (drop) addSpan(idx, m.index, tagText.length)
      } else {
        // pop to matching opener (tolerant of minor misnesting)
        let open: Entry | undefined
        while (stack.length) {
          const top = stack.pop() as Entry
          if (top.tag === name) { open = top; break }
        }
        if (open && (open.drop || (name === 'pre' && open.hasFence))) {
          addSpan(open.lineIdx, open.start, open.len)
          addSpan(idx, m.index, tagText.length)
        }
      }
    }
  })
  // EOF sweep: unclosed <pre> wrappers containing fences still drop
  for (const e of stack) {
    if (e.tag === 'pre' && e.hasFence) addSpan(e.lineIdx, e.start, e.len)
  }
  return lines
    .map((line, idx) => {
      const arr = spans.get(idx)
      if (!arr) return line
      let out = line
      for (const [s, e] of arr.sort((a, b) => b[0] - a[0])) {
        out = out.slice(0, s) + out.slice(e)
      }
      return out
    })
    .join('\n')
}


export function stripCommentsOutsideFences(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  let inComment = false
  const out: string[] = []
  lines.forEach((line, idx) => {
    if (mask.has(idx) && !inComment) {
      out.push(line)
      return
    }
    let result = ''
    let rest = line
    for (;;) {
      if (inComment) {
        const end = rest.indexOf('-->')
        if (end === -1) {
          rest = ''
          break
        }
        rest = rest.slice(end + 3)
        inComment = false
      } else {
        const start = rest.indexOf('<!--')
        if (start === -1) break
        result += rest.slice(0, start)
        rest = rest.slice(start + 4)
        inComment = true
      }
    }
    out.push(result + rest)
  })
  return out.join('\n')
}

/** Escape opening braces of multi-line {…} blocks (Python dicts etc.)
 *  that markdown-it-attrs would otherwise swallow as attributes. */
export function escapeBraceBlocks(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  const out = [...lines]
  let i = 0
  let inStyle = false
  while (i < lines.length) {
    if (/<style[\s>]/.test(lines[i])) inStyle = true
    if (inStyle) {
      if (/<\/style\s*>/.test(lines[i])) inStyle = false
      i++
      continue
    }
    if (mask.has(i)) { i++; continue }
    const line = lines[i]
    let searchFrom = 0
    let changed = false
    while (searchFrom < line.length) {
      const open = line.indexOf('{', searchFrom)
      if (open === -1) break
      // find closing brace within next 6 lines, no nested '{' before it
      let closed = -1
      let closeLine = -1
      let closeCol = -1
      outer: for (let j = i; j < Math.min(lines.length, i + 6); j++) {
        if (mask.has(j) && j !== i) break
        const from = j === i ? open + 1 : 0
        for (let c = from; c < lines[j].length; c++) {
          const ch = lines[j][c]
          if (ch === '{') break outer
          if (ch === '}') { closed = c; closeLine = j; closeCol = c; break outer }
        }
      }
      if (closed === -1) { searchFrom = open + 1; continue }
      const inner = i === closeLine ? line.slice(open + 1, closed) : line.slice(open + 1) + '\n' + lines.slice(i + 1, closeLine).join('\n') + lines[closeLine].slice(0, closeCol)
      if (/\s/.test(inner) && !/^\s*$/.test(inner)) {
        out[i] = out[i].slice(0, open) + '&#123;' + out[i].slice(open + 1)
        changed = true
        break
      }
      searchFrom = closeCol + 1
      if (closeLine !== i) break
    }
    void changed
    i++
  }
  return out.join('\n')
}

export function fixMustaches(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const bounds = fenceBoundaries(lines)
  return lines
    .map((line, idx) => {
      if (bounds.has(idx)) return line
      if (mask.has(idx)) {
        // fence content: text trick only (Vue interpolates in <pre> too)
        return line.replace(/\{\{(?! '{{' \}\})/g, "{{ '{{' }}")
      }
      const parts = line.split(/(`[^`\n]*`)/g)
      const mapped = parts.map((part, pid) => {
        if (pid % 2 === 1) {
          // inline code: text trick only (no tag logic)
          return part.replace(/\{\{(?! '{{' \}\})/g, "{{ '{{' }}")
        }
        // inside tags: entities; outside tags: {{ '{{' }} trick
        return part.replace(/<[^>\n]*>|[^<]+/g, (tok) => {
          if (tok.startsWith('<')) return tok.replace(/\{\{/g, '&#123;&#123;')
          // Literal {…} placeholders/code (ADR templates, Python dicts)
          // get misparsed as markdown-it-attrs blocks; escape the brace
          // when the block contains whitespace (valid attrs don't).
          const deb = tok.replace(/\{([^\n{}]*)\}/g, (m, inner) => {
            const s2 = String(inner)
            return /\s/.test(s2) ? `&#123;${s2}}` : m
          })
          return deb.replace(/\{\{(?! '{{' \}\})/g, "{{ '{{' }}")
        })
      })
      return mapped.join('')
    })
    .join('\n')
}

export function escapeScriptsOutsideFences(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line.replace(/<(\/?script[\s>])/gi, '&lt;$1')
    })
    .join('\n')
}

/** Convert kramdown `> ... {: .hands_on}` blockquote boxes to <GtnBox>.
 *  Col-0 IALs convert outermost-first; gathered lines are dedented one
 *  quote level and recursed into, which unwraps authored nesting and
 *  snippet boxes (lifted to the authored depth by the snippet expander). */
/** Lines inside fenced code blocks (incl. opener/closer), quote-aware
 *  and fence-length-aware (```` ``` ```` blocks containing ``` examples). */
