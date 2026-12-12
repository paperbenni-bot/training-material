// Kramdown IAL blockquote boxes -> <GtnBox> components.
import { BOX_CLASSES } from './types.ts'
import { fenceMask } from './sanitize.ts'

export function boxify(text: string, nested = false): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const ial = !mask.has(i) ? lines[i].match(/^[ \t]{0,3}\{:\s*\.([\w-]+)[^}]*\}\s*$/) : null
    if (ial && BOX_CLASSES.includes(ial[1])) {
      const isQuoteLine = (l: string) => /^\s*>\s?/.test(l)
      const isBoundaryLine = (l: string) =>
        l.trim() === '' ||
        /^\s*<GtnBox[\s>]/.test(l) ||
        /^\s*<\/GtnBox>/.test(l) ||
        /^\s*\{:/.test(l) ||
        /^#{1,6}\s/.test(l)
      // Extend upward over quote lines and lazy bare continuations
      // (kramdown allows bare lines inside a blockquote paragraph/list;
      // authored boxes use them, e.g. unquoted list steps). Stops at
      // blank/boundary lines; the region must start with a quote line,
      // so preceding bare prose is never swallowed.
      let regionStart = out.length
      let j = out.length - 1
      while (j >= 0 && !isBoundaryLine(out[j])) {
        regionStart = j
        j--
      }
      while (regionStart < out.length && !isQuoteLine(out[regionStart])) regionStart++
      const boxLines: string[] =
        regionStart < out.length
          ? out.slice(regionStart).map((l) => (isQuoteLine(l) ? l.replace(/^\s*>\s?/, '') : l))
          : []
      if (boxLines.length) {
        out.length = regionStart
        const type = ial[1]
        let title = ''
        let firstLine = boxLines[0]
        while (/^\s*>/.test(firstLine)) firstLine = firstLine.replace(/^\s*>\s?/, '')
        const tm = firstLine.trimStart().match(new RegExp(`^<([\\w-]+)-title[^>]*>(.*)</\\1-title>\\s*$`))
        if (tm) {
          if (BOX_CLASSES.includes(tm[1]) || tm[1].replace('-', '_') === type.replace('-', '_')) {
            // Titles become a plain-text attribute: strip inline HTML
            // (icons), markdown links and emphasis markers.
            title = tm[2]
              .replace(/<[^>]*>/g, '')
              .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/[*`]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
          }
          boxLines.shift()
        }
        const inner = boxify(boxLines.join('\n'), true)
        out.push(`<GtnBox type="${type}" title="${title.replace(/"/g, '&quot;')}">`)
        out.push('')
        out.push(inner)
        out.push('')
        out.push('</GtnBox>')
        i++
        continue
      }
    }
    out.push(lines[i])
    i++
  }
  // Post-pass: standalone <box-title> elements that were not first-line
  // (hence not consumed as GtnBox titles) become bold headings.
  // Fence-aware: example <x-title> lines in code blocks stay literal.
  const joined = out.join('\n')
  const jmask = fenceMask(joined.split('\n'))
  const post = joined
    .split('\n')
    .map((line, idx) => {
      if (jmask.has(idx)) return line
      const m = line.match(/^((?:[ \t]*>[ \t]*)*)<([\w-]+)-title[^>]*>(.*)<\/\2-title>\s*$/)
      if (!m) return line
      if (!(BOX_CLASSES.includes(m[2]) || BOX_CLASSES.includes(m[2].replace('-', '_')))) return line
      // Empty titles (e.g. <comment-title></comment-title>) must not
      // leak as `****` empty-bold markers when not consumed as a box
      // title; drop the marker, keep any blockquote prefix.
      const inner = m[3].trim()
      return inner ? `${m[1]}**${inner}**` : m[1]
    })
    .join('\n')
  return post
}

/** Build-time step: copy referenced absolute assets into dist. */
