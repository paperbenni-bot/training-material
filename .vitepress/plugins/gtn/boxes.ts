// Kramdown IAL blockquote boxes -> <GtnBox> components.
import { BOX_CLASSES } from './types.ts'
import { fenceMask } from './sanitize.ts'

export function boxify(text: string, nested = false): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const ial = !mask.has(i) ? lines[i].match(/^\{:\s*\.([\w-]+)[^}]*\}\s*$/) : null
    if (ial && BOX_CLASSES.includes(ial[1])) {
      const boxLines: string[] = []
      let j = out.length - 1
      while (j >= 0 && /^\s*>\s?/.test(out[j])) {
        boxLines.unshift(out[j].replace(/^\s*>\s?/, ''))
        out.pop()
        j--
      }
      if (boxLines.length) {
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
      return BOX_CLASSES.includes(m[2]) || BOX_CLASSES.includes(m[2].replace('-', '_'))
        ? `${m[1]}**${m[3].trim()}**`
        : line
    })
    .join('\n')
  return post
}

/** Build-time step: copy referenced absolute assets into dist. */
