#!/usr/bin/env bun
// GTN sparse-checkout setup helper.
//
// Runs before `bun install` (zero static dependencies beyond Node/Bun
// builtins): list topics/tutorials from the git tree without downloading
// them, expand/shrink the sparse checkout on demand, scaffold a new
// tutorial by copying tutorial-template/ whole, and print the preview
// command for your selection. In interactive terminals it offers to run
// `bun install --ignore-scripts` and then upgrades the numbered menus
// to @clack/prompts when that package is installed.
//
// Usage:
//   bun run contribute.ts                      interactive menu
//   bun run contribute.ts --list-topics
//   bun run contribute.ts --list-tutorials <topic>
//   bun run contribute.ts --topic <topic> [--tutorial <slug>]
//   bun run contribute.ts --add-topic <a,b> | --remove-topic <a,b>
//   bun run contribute.ts --new-tutorial --topic <topic> --slug <slug>
//   bun run contribute.ts --everything --yes   (large!)
//   bun run contribute.ts --status [--install]
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createInterface } from 'node:readline/promises'

const BASE_DIRS = [
  'faqs', 'shared', '_includes', '_layouts', 'metadata',
  'assets/css', 'assets/js', 'assets/fonts', 'assets/webfonts',
  '.vitepress', 'tutorial-template',
]
const CONTENT_ROOTS = ['topics', 'news', 'events', 'faqs', 'learning-pathways']
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9-_]*$/

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}
const ROOT = (() => {
  try {
    return git(['rev-parse', '--show-toplevel'], process.cwd())
  } catch {
    return process.cwd()
  }
})()
const GIT_DIR = path.resolve(ROOT, git(['rev-parse', '--git-path', '.'], ROOT))
const STATE_FILE = path.join(GIT_DIR, 'gtn-sparse.json')

interface Selection {
  topics: string[]
  tutorial?: { topic: string; slug: string }
  everything?: boolean
}
interface Opt {
  value: string
  title: string
  hint?: string
}

function loadState(): Selection {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as Selection
    return { topics: Array.isArray(s.topics) ? s.topics : [], tutorial: s.tutorial, everything: !!s.everything }
  } catch {
    return { topics: [] }
  }
}
function saveState(sel: Selection) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(sel, null, 2))
  } catch {}
}

function rootFiles(): string[] {
  try {
    return git(['ls-tree', 'HEAD'], ROOT)
      .split('\n')
      .map((l) => l.match(/^\d+ (\w+) \w+\t(.+)$/))
      .filter((m): m is RegExpMatchArray => !!m && m[1] === 'blob')
      .map((m) => m[2])
  } catch {
    return []
  }
}

function patternsFor(sel: Selection): string[] {
  const pats = new Set<string>()
  for (const f of rootFiles()) pats.add(`/${f}`)
  for (const d of BASE_DIRS) pats.add(`/${d}/**`)
  pats.add('/topics/*.md')
  for (const t of sel.topics) pats.add(`/topics/${t}/**`)
  return [...pats]
}

function runInstall(): boolean {
  console.log('Running: bun install --ignore-scripts')
  try {
    const r = spawnSync('bun', ['install', '--ignore-scripts'], {
      cwd: ROOT,
      stdio: 'inherit',
    })
    return r.status === 0
  } catch {
    console.log('Could not run bun (not installed?). Run manually: bun install --ignore-scripts')
    return false
  }
}

function applySelection(sel: Selection) {
  saveState(sel)
  if (sel.everything) {
    git(['sparse-checkout', 'disable'], ROOT)
  } else {
    execFileSync('git', ['sparse-checkout', 'set', '--no-cone', ...patternsFor(sel)], {
      cwd: ROOT,
      stdio: 'pipe',
    })
  }
  // Fetching the newly included blobs is normally silent/fast for a
  // partial clone; for --everything show progress instead.
  execFileSync('git', ['checkout'], {
    cwd: ROOT,
    stdio: sel.everything ? 'inherit' : 'pipe',
  })
}

function listTopics(): string[] {
  const names = new Set<string>()
  try {
    for (const n of git(['ls-tree', '-d', '--name-only', 'HEAD:topics/'], ROOT).split('\n'))
      if (n.trim()) names.add(n.trim())
  } catch {}
  try {
    for (const e of fs.readdirSync(path.join(ROOT, 'topics'), { withFileTypes: true }))
      if (e.isDirectory()) names.add(e.name)
  } catch {}
  return [...names].sort()
}

function listTutorials(topic: string): string[] {
  const names = new Set<string>()
  try {
    for (const n of git(['ls-tree', '-d', '--name-only', `HEAD:topics/${topic}/tutorials/`], ROOT).split('\n'))
      if (n.trim()) names.add(n.trim())
  } catch {}
  try {
    const dir = path.join(ROOT, 'topics', topic, 'tutorials')
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) names.add(e.name)
  } catch {}
  return [...names].sort()
}

function findTemplate(): string | null {
  for (const c of ['tutorial-template', 'gtn-templates/tutorial', 'gtn-templates']) {
    const p = path.join(ROOT, c)
    if (fs.existsSync(path.join(p, 'tutorial.md'))) return p
  }
  return null
}

function previewText(sel: Selection): string {
  const lines: string[] = ['', 'To preview (leave it running; the browser reloads on save):']
  if (sel.tutorial) {
    const { topic, slug } = sel.tutorial
    lines.push(`  GTN_ONLY_TOPIC=${topic} bunx vitepress dev . --port 5173 --host 127.0.0.1`)
    lines.push(`  Open: http://127.0.0.1:5173/training-material/topics/${topic}/tutorials/${slug}/tutorial.html`)
    lines.push(`  Edit: topics/${topic}/tutorials/${slug}/tutorial.md`)
  } else if (sel.topics.length === 1) {
    const t = sel.topics[0]
    lines.push(`  GTN_ONLY_TOPIC=${t} bunx vitepress dev . --port 5173 --host 127.0.0.1`)
    lines.push(`  Open your tutorial under: http://127.0.0.1:5173/training-material/topics/${t}/`)
  } else if (sel.topics.length > 1) {
    lines.push(`  GTN_ONLY_TOPIC=${sel.topics[0]} bunx vitepress dev . --port 5173 --host 127.0.0.1`)
    lines.push(`  Selected topics: ${sel.topics.join(', ')}`)
  } else {
    lines.push('  (nothing selected yet — pick a topic first)')
  }
  if (!fs.existsSync(path.join(ROOT, 'node_modules')))
    lines.push('  First run also needs: bun install --ignore-scripts')
  lines.push('')
  return lines.join('\n')
}

function statusText(sel: Selection): string {
  const onDisk = sel.topics.map((t) => `${t}: ${fs.existsSync(path.join(ROOT, 'topics', t)) ? 'checked out' : 'MISSING'}`)
  return [
    `Selection: ${sel.everything ? 'everything (sparse disabled)' : sel.topics.length ? sel.topics.join(', ') : '(none — only helper/root files)'}`,
    sel.tutorial ? `Tutorial: ${sel.tutorial.topic}/${sel.tutorial.slug}` : 'Tutorial: (none selected)',
    `node_modules: ${fs.existsSync(path.join(ROOT, 'node_modules')) ? 'present' : 'absent (run bun install --ignore-scripts)'}`,
    ...onDisk,
  ].join('\n')
}

// ---------- UI adapters (numbered fallback + @clack/prompts) ----------

interface UI {
  intro(t: string): void
  outro(t: string): void
  note(t: string): void
  select(msg: string, options: Opt[]): Promise<string | null>
  multi(msg: string, options: Opt[], initial: string[]): Promise<string[] | null>
  text(msg: string, initial?: string): Promise<string>
  confirm(msg: string, initial?: boolean): Promise<boolean>
  close(): void
}

class NumberedUI implements UI {
  private rl = createInterface({ input: process.stdin, output: process.stdout })
  intro(t: string) { console.log(`\n=== ${t} ===`) }
  outro(t: string) { console.log(`\n${t}\n`) }
  note(t: string) { console.log(t) }
  close() { this.rl.close() }
  async text(msg: string, initial = ''): Promise<string> {
    const a = await this.rl.question(initial ? `${msg} [${initial}] ` : `${msg} `)
    return a.trim() || initial
  }
  async confirm(msg: string, initial = true): Promise<boolean> {
    const a = (await this.rl.question(`${msg} ${initial ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase()
    if (!a) return initial
    return a === 'y' || a === 'yes'
  }
  async select(msg: string, options: Opt[]): Promise<string | null> {
    console.log(`\n${msg}`)
    options.forEach((o, i) => console.log(`  ${i + 1}) ${o.title}${o.hint ? ` — ${o.hint}` : ''}`))
    for (;;) {
      const a = (await this.rl.question(`Select [1-${options.length}] (q = cancel): `)).trim().toLowerCase()
      if (a === 'q' || a === '') return null
      const n = parseInt(a, 10)
      if (n >= 1 && n <= options.length) return options[n - 1].value
      console.log('  Please enter a number from the list, or q.')
    }
  }
  async multi(msg: string, options: Opt[], initial: string[]): Promise<string[] | null> {
    const chosen = new Set(initial)
    console.log(`\n${msg} (comma list, e.g. 1,3 — Enter keeps, "all", "none", q cancels)`)
    options.forEach((o, i) => console.log(`  ${i + 1}) ${chosen.has(o.value) ? '[x]' : '[ ]'} ${o.title}`))
    const a = (await this.rl.question('Select: ')).trim().toLowerCase()
    if (a === 'q') return null
    if (!a) return [...chosen]
    if (a === 'all') return options.map((o) => o.value)
    if (a === 'none') return []
    const out = new Set<string>()
    for (const part of a.split(',')) {
      const n = parseInt(part.trim(), 10)
      if (n >= 1 && n <= options.length) out.add(options[n - 1].value)
    }
    return [...out]
  }
}

class ClackUI implements UI {
  constructor(private p: any) {}
  intro(t: string) { this.p.intro(t) }
  outro(t: string) { this.p.outro(t) }
  note(t: string) { this.p.note(t) }
  close() {}
  private cancelled(v: unknown) { return this.p.isCancel(v) }
  async select(msg: string, options: Opt[]): Promise<string | null> {
    const v = await this.p.select({
      message: msg,
      options: options.map((o) => ({ value: o.value, label: o.title, hint: o.hint })),
    })
    return this.cancelled(v) ? null : String(v)
  }
  async multi(msg: string, options: Opt[], initial: string[]): Promise<string[] | null> {
    const v = await this.p.multiselect({
      message: msg,
      required: false,
      initialValues: initial,
      options: options.map((o) => ({ value: o.value, label: o.title, hint: o.hint })),
    })
    return this.cancelled(v) ? null : (v as unknown[]).map(String)
  }
  async text(msg: string, initial = ''): Promise<string> {
    const v = await this.p.text({
      message: msg,
      initialValue: initial || undefined,
      validate: (val: string | undefined) => (val?.trim() ? undefined : 'Please enter a value'),
    })
    return this.cancelled(v) ? '' : String(v).trim()
  }
  async confirm(msg: string, initial = true): Promise<boolean> {
    const v = await this.p.confirm({ message: msg, initialValue: initial })
    return this.cancelled(v) ? false : Boolean(v)
  }
}

async function loadClack(): Promise<any | null> {
  try {
    const p: any = await import('@clack/prompts')
    return typeof p.select === 'function' && typeof p.multiselect === 'function' ? p : null
  } catch {
    return null
  }
}

async function makeUI(): Promise<UI> {
  const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY)
  let p = isTTY ? await loadClack() : null
  if (!p && isTTY) {
    const fallback = new NumberedUI()
    const want = await fallback.confirm(
      'Nicer menus are available after installing this repo\'s dependencies (bun install --ignore-scripts, ~140 MB). Install now?',
      true,
    )
    if (want && runInstall()) p = await loadClack()
    if (!p) return fallback
    fallback.close()
  }
  return p ? new ClackUI(p) : new NumberedUI()
}

// ---------- flows ----------

async function offerInstall(ui: UI) {
  if (fs.existsSync(path.join(ROOT, 'node_modules'))) return
  if (await ui.confirm('Run `bun install --ignore-scripts` now so the preview works?', true)) {
    ui.note(runInstall() ? 'Install done.' : 'Install failed — run it manually: bun install --ignore-scripts')
  }
}

function startPreview(topic: string | undefined, port = 5173): Promise<void> {
  return new Promise((resolve) => {
    const env = topic ? { ...process.env, GTN_ONLY_TOPIC: topic } : process.env
    const cmd = `${topic ? `GTN_ONLY_TOPIC=${topic} ` : ''}bunx vitepress dev . --port ${port} --host 127.0.0.1`
    console.log(
      `\nStarting preview server${topic ? ` for ${topic}` : ' (all topics)'} — Ctrl-C stops it and returns here:\n  ${cmd}\n`,
    )
    const child = spawn('bunx', ['vitepress', 'dev', '.', '--port', String(port), '--host', '127.0.0.1'], {
      cwd: ROOT,
      stdio: 'inherit',
      env,
    })
    const onSigint = () => child.kill('SIGINT')
    process.once('SIGINT', onSigint)
    const done = () => {
      process.removeListener('SIGINT', onSigint)
      resolve()
    }
    child.on('error', (e) => {
      console.log(`Could not start preview server (${e.message}). Run manually:\n  ${cmd}`)
      done()
    })
    child.on('exit', done)
  })
}

async function offerPreview(sel: Selection, ui: UI) {
  const topic = sel.tutorial?.topic ?? (sel.everything ? undefined : sel.topics[0])
  if (!topic && !sel.everything) return
  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) {
    ui.note('Preview needs dependencies first: bun install --ignore-scripts')
    return
  }
  const what = topic ? `for ${topic}` : '(all topics)'
  if (await ui.confirm(`Start the preview server ${what} now?`, true)) {
    await startPreview(topic)
  }
}

async function flowExisting(sel: Selection, ui: UI) {
  const topics = listTopics()
  if (!topics.length) return ui.note('No topics found (offline? could not list topics/ from git).')
  const topic = await ui.select('Which topic?', topics.map((t) => ({ value: t, title: t })))
  if (!topic) return
  const tutorials = listTutorials(topic)
  const slug = await ui.select(
    `Which tutorial in ${topic}?`,
    [{ value: '', title: '(topic only — decide later)' }, ...tutorials.map((t) => ({ value: t, title: t }))],
  )
  if (slug === null) return
  sel.topics = [topic]
  sel.everything = false
  sel.tutorial = slug ? { topic, slug } : undefined
  ui.note(`Checking out ${topic} (and the shared site files)…`)
  applySelection(sel)
  await offerInstall(ui)
  ui.note(previewText(sel))
  await offerPreview(sel, ui)
}

async function flowNew(sel: Selection, ui: UI) {
  const topics = listTopics()
  let topic = await ui.select('Which topic for the new tutorial?', [
    ...topics.map((t) => ({ value: t, title: t })),
    { value: '__new__', title: '(create a new topic)' },
  ])
  if (!topic) return
  if (topic === '__new__') {
    topic = await ui.text('New topic name (lowercase slug, e.g. my-topic):')
    if (!SLUG_RE.test(topic)) return ui.note('Invalid topic name (letters/digits/-/_ only).')
  }
  const slug = await ui.text('Tutorial slug (e.g. my-first-tutorial):')
  if (!SLUG_RE.test(slug)) return ui.note('Invalid slug (letters/digits/-/_ only).')
  const dest = path.join(ROOT, 'topics', topic, 'tutorials', slug)
  if (fs.existsSync(dest) || listTutorials(topic).includes(slug))
    return ui.note(`topics/${topic}/tutorials/${slug} already exists — pick another slug.`)
  if (!sel.topics.includes(topic)) sel.topics.push(topic)
  sel.everything = false
  ui.note('Checking out the topic and the template…')
  applySelection(sel)
  const tpl = findTemplate()
  if (!tpl) return ui.note('Template not found (tutorial-template/ missing from checkout).')
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.cpSync(tpl, dest, { recursive: true })
  sel.tutorial = { topic, slug }
  saveState(sel)
  ui.note(
    [
      `Created topics/${topic}/tutorials/${slug}/ as a copy of the template (whole files — fill them in yourself).`,
      'Guides: creating a tutorial: https://training.galaxyproject.org/training-material/topics/contributing/tutorials/create-new-tutorial/tutorial.html',
      'Already have a Galaxy workflow? Skeleton first: https://ptdk.apps.galaxyproject.eu/, then format it as a tutorial.',
    ].join('\n'),
  )
  await offerInstall(ui)
  ui.note(previewText(sel))
  await offerPreview(sel, ui)
}

async function flowChange(sel: Selection, ui: UI) {
  const topics = listTopics()
  const picked = await ui.multi('Select topics to check out:', topics.map((t) => ({ value: t, title: t })), sel.topics)
  if (!picked) return
  sel.topics = picked
  sel.everything = false
  if (sel.tutorial && !picked.includes(sel.tutorial.topic)) sel.tutorial = undefined
  ui.note('Updating checkout (removed topics are deleted from disk; git keeps them recoverable)…')
  applySelection(sel)
  ui.note(previewText(sel))
  await offerPreview(sel, ui)
}

async function flowEverything(sel: Selection, ui: UI) {
  const ok = await ui.confirm(
    'Download EVERYTHING (all topics; several GB for a non-partial clone, lazy only for blob:none clones)?',
    false,
  )
  if (!ok) return
  sel.everything = true
  sel.topics = listTopics()
  ui.note('Disabling sparse checkout and checking out everything…')
  applySelection(sel)
  ui.note(previewText(sel))
  await offerPreview(sel, ui)
}

async function interactive() {
  const sel = loadState()
  const ui = await makeUI()
  ui.intro('GTN sparse setup')
  try {
    for (;;) {
      const choice = await ui.select('What do you want to work on?', [
        { value: 'existing', title: 'Work on an existing tutorial' },
        { value: 'new', title: 'Start a new tutorial' },
        { value: 'change', title: 'Add / remove topics', hint: 'change current selection' },
        { value: 'status', title: 'Show current selection' },
        { value: 'everything', title: 'Download everything', hint: 'large!' },
        { value: 'exit', title: 'Print preview commands & exit' },
      ])
      if (!choice || choice === 'exit') break
      if (choice === 'existing') await flowExisting(sel, ui)
      else if (choice === 'new') await flowNew(sel, ui)
      else if (choice === 'change') await flowChange(sel, ui)
      else if (choice === 'status') ui.note(statusText(sel))
      else if (choice === 'everything') await flowEverything(sel, ui)
    }
    if (sel.topics.length || sel.everything) ui.note(previewText(sel))
  } finally {
    ui.outro('Happy training — preview with the command above, edit, save, browser reloads.')
    ui.close()
  }
}

// ---------- flags ----------

function usage() {
  console.log(
    [
      'GTN sparse setup helper',
      '',
      '  bun run contribute.ts                          interactive menu',
      '  bun run contribute.ts --list-topics',
      '  bun run contribute.ts --list-tutorials <topic>',
      '  bun run contribute.ts --topic <topic> [--tutorial <slug>] [--install]',
      '  bun run contribute.ts --topic <topic> --preview [--preview-port 5173]',
      '  bun run contribute.ts --add-topic <a,b> | --remove-topic <a,b>',
      '  bun run contribute.ts --new-tutorial --topic <t> --slug <s>',
      '  bun run contribute.ts --everything --yes',
      '  bun run contribute.ts --status',
      '  --no-checkout  only record selection/patterns, skip git checkout',
    ].join('\n'),
  )
}

async function flagsMode(args: string[]) {
  const get = (name: string) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }
  const has = (name: string) => args.includes(name)
  const sel = loadState()
  if (has('--help') || has('-h')) return usage()
  if (has('--list-topics')) return console.log(listTopics().join('\n'))
  const lt = get('--list-tutorials')
  if (lt) return console.log(listTutorials(lt).join('\n'))
  if (has('--status')) return console.log(statusText(sel))

  let changed = false
  const topic = get('--topic')
  if (topic) {
    sel.topics = [topic]
    sel.everything = false
    changed = true
  }
  if (get('--add-topic')) {
    for (const t of get('--add-topic')!.split(',').map((s) => s.trim()).filter(Boolean))
      if (!sel.topics.includes(t)) sel.topics.push(t)
    sel.everything = false
    changed = true
  }
  if (get('--remove-topic')) {
    const drop = get('--remove-topic')!.split(',').map((s) => s.trim()).filter(Boolean)
    sel.topics = sel.topics.filter((t) => !drop.includes(t))
    if (sel.tutorial && drop.includes(sel.tutorial.topic)) sel.tutorial = undefined
    changed = true
  }
  const tutorial = get('--tutorial')
  if (tutorial) {
    const t = topic || sel.topics[0]
    if (!t) throw new Error('--tutorial needs --topic (or a selected topic)')
    sel.tutorial = { topic: t, slug: tutorial }
    if (!sel.topics.includes(t)) sel.topics.push(t)
    changed = true
  }
  if (has('--everything')) {
    if (!has('--yes')) throw new Error('--everything downloads the full tree; re-run with --yes to confirm')
    sel.everything = true
    sel.topics = listTopics()
    changed = true
  }
  if (has('--new-tutorial')) {
    const slug = get('--slug')
    const t = topic || sel.topics[0]
    if (!slug || !SLUG_RE.test(slug)) throw new Error('--new-tutorial needs a valid --slug')
    if (!t) throw new Error('--new-tutorial needs --topic')
    if (!sel.topics.includes(t)) sel.topics.push(t)
    sel.everything = false
    changed = true
    if (!has('--no-checkout')) {
      applySelection(sel)
      const dest = path.join(ROOT, 'topics', t, 'tutorials', slug)
      if (fs.existsSync(dest)) throw new Error(`topics/${t}/tutorials/${slug} already exists`)
      const tpl = findTemplate()
      if (!tpl) throw new Error('tutorial-template/ not found after checkout')
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.cpSync(tpl, dest, { recursive: true })
      console.log(`Created topics/${t}/tutorials/${slug}/ from the template (fill it in yourself).`)
    }
    sel.tutorial = { topic: t, slug }
  }
  if (changed && !has('--new-tutorial')) {
    if (has('--no-checkout')) saveState(sel)
    else applySelection(sel)
  } else if (has('--new-tutorial') && has('--no-checkout')) {
    saveState(sel)
  }
  if (has('--preview')) {
    const topic = sel.tutorial?.topic ?? (sel.everything ? undefined : sel.topics[0])
    if (!topic && !sel.everything)
      throw new Error('--preview needs a selected topic (--topic or --tutorial)')
    if (!fs.existsSync(path.join(ROOT, 'node_modules'))) runInstall()
    const portRaw = get('--preview-port')
    const port = portRaw !== undefined ? parseInt(portRaw, 10) : 5173
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error(`Invalid --preview-port: ${portRaw}`)
    await startPreview(topic, port)
  }
  if (has('--install') && !fs.existsSync(path.join(ROOT, 'node_modules'))) runInstall()
  if (changed || has('--topic')) console.log(previewText(sel))
}

async function main() {
  const args = process.argv.slice(2)
  if (!args.length) return interactive()
  return flagsMode(args)
}

main().catch((e) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
