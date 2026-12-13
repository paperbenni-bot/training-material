// Filesystem/metadata scanning shared by config (sidebar) and the
// transform plugin (icons, citations, virtual topic data).
// GTN's Ruby TopicFilter does this work in Jekyll; here it is a
// read-only scan of topics/** + metadata/*.yaml, safe on a sparse clone.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { Hsluv } from 'hsluv'

export interface TutorialLite {
  slug: string
  title: string
  /** True owning topic (differs from the listing topic on by-tag /
   *  tag-based topic pages, whose entries come from other topics). */
  topic: string
  subtopic?: string
  priority?: number
  level?: string
  time_estimation?: string
  description?: string
  tags?: string[]
  slides?: boolean
  handsOn?: boolean
  zenodo?: string
  objectives?: string[]
  recordings?: boolean
  workflows?: string[]
  /** Galaxy tour filenames (basename) under tours/*.yaml|yml, mirroring
   *  _plugins/jekyll-topic-filter.rb L798/L984 (there a boolean; here
   *  the filenames, so consumers can link/copy the actual tours).
   *  Present only when the tutorial has at least one tour file. */
  tours?: string[]
  funding?: string[]
  /** Flat presence flags from the tutorial frontmatter, set (true)
   *  only when present so they cost no payload otherwise. */
  hasContributions?: boolean
  hasRequirements?: boolean
  hasFollowUp?: boolean
  hasNotebook?: boolean
  hasZenodo?: boolean
  /** Base-relative page link (kept for VitePress sidebar/byContributor). */
  link: string
  /** Canonical absolute links, computed once here so components never
   *  rebuild URLs from a (possibly wrong) listing topic + slug. */
  absLink: string
  slidesLink?: string
  plainLink?: string
  faqLink?: string
  recordingsLink?: string
  workflowLinks?: string[]
}

export interface RecordingLite {
  youtubeId: string
  date?: string
  length?: string
  galaxyVersion?: string
  speakers: string[]
  captioners: string[]
}

export interface TopicMeta {
  name: string
  title: string
  summary?: string
  docker_image?: string
  type?: string
  topic_type?: string
  has_references?: boolean
  tag_based?: boolean
  hidden?: boolean
  gitter?: string
  toc?: boolean
  learning_path_cta?: string
  learning_path_ctas?: [string, string][]
  community_ctas?: { width?: number; description?: string; link?: string; link_text?: string; icon?: string; primary_color?: boolean }[]
  references_list?: { authors?: string; title?: string; url?: string; year?: string }[]
  subtopics: { id: string; title: string; description?: string }[]
  requirements?: any[]
  editorial_board?: string[]
  /** True only when metadata/<topic>.yaml sets `draft: true`. */
  draft?: boolean
  /** Sparse per-bucket counts by publication year (2015-current),
   *  mirroring _plugins/jekyll-topic-filter.rb
   *  list_topic_materials_yearly / count_topic_materials_yearly:
   *  bucket -> year -> count, only years with count > 0. */
  materialsByYear?: Record<string, Record<string, number>>
  /** Sparse cumulative counts by bucket: bucket -> year -> cumulative
   *  count at that year (only years where the count increased). */
  cumulativeByYear?: Record<string, Record<string, number>>
}

export interface NewsItem {
  title: string
  date: string
  url: string
  excerpt?: string
  cover?: string
  coverAlt?: string
  tags?: string[]
  authors?: string[]
  external?: string
}

export interface EventItem {
  title: string
  dateStart: string
  dateEnd?: string
  location?: string
  external?: string
  url: string
  description?: string
  tags?: string[]
  /** Topics touched by program[].tutorials[] (unique, from sorted refs). */
  topics?: string[]
  /** Tutorial slugs referenced by the program (unique). */
  tutorialSlugs?: string[]
  /** "topic/slug" refs from program[].tutorials[], sorted+unique,
   *  mirroring get_upcoming_events in _plugins/gtn.rb L718-724.
   *  Present only for events whose program references tutorials. */
  tutorialRefs?: string[]
}

export interface Funder {
  id: string
  /** Display name used by cards/badges (short_name preferred). */
  name: string
  fullName?: string
  shortName?: string
  url?: string
  avatar: string
  statement?: string
  /** Raw funding_statement markdown (org/grant hall pages). */
  fundingStatement?: string
  bio?: string
  joined?: string
  github: boolean
  ror?: string
  email?: string
  funderName?: string
  fundingId?: string
  fundingIdDisplay?: string
  fundingDatabase?: string
  startDate?: string
  endDate?: string
  /** False when `gtn-halloffame: "no"` (upstream generates no
   *  hall-of-fame page for the entity). */
  halloffame: boolean
  /** True when a hall-of-fame/<id>/ page is generated for this
   *  entity (path-safe id + halloffame), mirroring author-page.rb. */
  hasPage: boolean
  /** Contributor ids noting this org/grant as an affiliation
   *  (derived like _plugins/gtn.rb: persons' affiliations inverted). */
  members?: string[]
  formerMembers?: string[]
  /** Which source file the entry came from: GRANTS.yaml vs
   *  ORGANISATIONS.yaml (previously merged without a distinction). */
  kind: 'grant' | 'organisation'
}

export interface SupportedServerLite {
  name: string
  url: string
  usegalaxy: boolean
}

export interface FeedbackResponseLite {
  date: string
  rating: number | null
  pro?: string
  con?: string
}

export interface FeedbackResponsesLite {
  histogram: { stars: number; count: number }[]
  recent: FeedbackResponseLite[]
}

export interface EventSummaryLite {
  title: string
  url: string
  dateStart: string
}

export interface ContributorMaterial {
  title: string
  link: string
  /** Owning topic id when the material lives under a topic (tutorial /
   *  slides / video / topic-FAQ rows show "Topic / Title" upstream). */
  topic?: string
  /** Contribution activities for this contributor on this material
   *  (authorship, editing, reviewing, …), in encounter order. */
  activities: string[]
  date?: string
}

export interface ContributorMaterials {
  tutorials: ContributorMaterial[]
  slides: ContributorMaterial[]
  pathways: ContributorMaterial[]
  faqs: ContributorMaterial[]
  events: ContributorMaterial[]
  videos: ContributorMaterial[]
  news: ContributorMaterial[]
  editors: { title: string; link: string; layout: string }[]
  /** Raw pusher counts mirroring _plugins/author-page.rb: every
   *  contribution-type occurrence counts, so headings (e.g.
   *  "307 Tutorials") match upstream even though lists are grouped. */
  counts: {
    tutorials: number
    slides: number
    pathways: number
    faqs: number
    events: number
    videos: number
    news: number
    editors: number
  }
}

export interface PhilosophyStory {
  username: string
  link: string
  /** Story body rendered to HTML (paragraphs/lists/inline md). */
  html: string
}

export interface GithubActivityLite {
  prsCount: number
  reviewsCount: number
  prsRecent: { title: string; url: string; author: string; labels: string[] }[]
  reviewsRecent: { title: string; url: string; author: string; labels: string[] }[]
}

export interface ContributorMeta {
  id: string
  name: string
  orcid?: string
  url?: string
  email?: string
  affiliations?: string[]
  formerAffiliations?: string[]
  matrix?: string
  twitter?: string
  linkedin?: string
  fediverse?: string
  bluesky?: string
  ror?: string
  elixirNode?: string
  inMemoriam?: string
  /** True when generate-data.ts generates a hall-of-fame/<id>/ page for
   *  this contributor (it does for every contributor with a
   *  path-safe id). Note ContributorGrid/Chip additionally gate their
   *  links on having authored tutorials (byContributor count). */
  hasPage: boolean
  github: boolean
  avatarUrl: string
  bio?: string
  joined?: string
  lat?: number
  lon?: number
  contactForTraining?: boolean
  halloffame: boolean
}

export interface GtnData {
  topics: Record<string, TopicMeta>
  tutorialsByTopic: Record<string, TutorialLite[]>
  tutorialTitles: Record<string, string>
  contributors: Record<string, ContributorMeta>
  byContributor: Record<string, { title: string; link: string; topic: string }[]>
  /** Full per-contributor material lists (all contribution roles,
   *  grouped by material) mirroring _plugins/author-page.rb +
   *  _layouts/contributor_index.html sections. */
  contributorMaterials: Record<string, ContributorMaterials>
  /** Teaching-philosophy stories (layout training_philosophy under
   *  topics/teaching/tutorials/experiences/), filename order. */
  philosophyStories: PhilosophyStory[]
  /** Recent merged PRs / reviews per GitHub login (canonicalised to
   *  contributor ids when known), from metadata/github.yml. */
  githubByAuthor: Record<string, GithubActivityLite>
  icons: Record<string, string>
  bib: Record<string, { title?: string; author?: string; year?: string; doi?: string; url?: string }>
  boxLabels: Record<string, string>
  news: NewsItem[]
  newsAll: NewsItem[]
  events: EventItem[]
  eventsAll: EventItem[]
  funders: Funder[]
  fundAssets: string[]
  servers: { name: string; url: string }[]
  serversFull: { name: string; url: string; id: string; human: string }[]
  pathways: {
    name: string
    title: string
    type?: string
    priority?: number
    description?: string
    tags?: string[]
    cover?: string
    coverAlt?: string
    draft?: boolean
    topics?: string[]
  }[]
  tagColors: Record<string, string>
  gitDates: Record<string, GitDateRec>
  /** Per-tutorial star ratings ingested from metadata/feedback2.yaml when
   *  that file has been generated into the tree (see loadRatingsByPath);
   *  keyed by repo-relative tutorial/slides path. Empty when absent. */
  ratingsByPath: Record<string, { average: number; total: number; recent: number }>
  /** Per-tutorial feedback histogram + recent responses from
   *  metadata/feedback2.yaml (same file as ratingsByPath), keyed by
   *  repo-relative tutorial/slides path incl. lang variants. Empty
   *  when the file is absent (the usual plain-checkout case). */
  feedbackResponsesByPath: Record<string, FeedbackResponsesLite>
  /** Servers supporting a tutorial's tools exactly/inexactly, from
   *  metadata/public-server-tools.json (tool-version inventory built
   *  by bin/supported-fetch.py), keyed by repo-relative
   *  tutorial.md/slides.html path. Empty {} when the inventory is
   *  absent, so consumers fall back to the flat servers list. */
  supportedServersByPath: Record<
    string,
    { exact: SupportedServerLite[]; inexact: SupportedServerLite[] }
  >
  /** Events (with program tutorials) indexed by "topic/slug" tutorial
   *  ref, for the upcoming-events-on-a-tutorial consumer. */
  eventsForTutorial: Record<string, EventSummaryLite[]>
  reviewersByPath: Record<string, string[]>
  whatIsPathway: { img: string; alt: string; text: string }
  totals: { tutorials: number; topics: number; contributors: number; years: number }
}

/** Mirror _plugins/colour-tags.rb: SHA256-derived HSLuv tag colour. */
export function colourTagHex(tag: string): string {
  const d = BigInt('0x' + createHash('sha256').update(tag).digest('hex'))
  const hue = Number((d >> 4n) % 360n)
  let lightness = 75 + Number(d & 0xfn)
  if (hue > 70 && hue < 96 && (d & 0x100n) === 0x100n) {
    lightness += (100 - lightness) * 0.75
  }
  const h = new Hsluv()
  h.hsluv_h = hue
  h.hsluv_s = 100
  h.hsluv_l = lightness
  h.hsluvToHex()
  return h.hex
}

/**
 * Publication/modification dates per .md/.html path, mirroring
 * _plugins/gtn/mod.rb (PublicationTimes / ModificationTimes): pub is the
 * first commit that introduced the file (chasing renames back to the
 * original path), mod the latest commit touching it. Computed in ONE
 * bulk `git log --name-status -M` pass (events replayed oldest-first so
 * a rename carries the original pub date to the new path), restricted
 * to *.md/*.html so rename detection stays cheap on the full history.
 *
 * Full checkouts (sparse included) use the live log. Shallow clones
 * fall back to the committed caches, overlaid with whatever the
 * shallow live window can prove (see gitHistory), since a cache
 * snapshot predates HEAD and would otherwise misdate recent files.
 * Also returns the earliest commit date seen (site-age fallback).
 */
type GitEv = { date: string; status: string; p1: string; p2?: string }

/** Date-only pub/mod (existing consumers) plus full-datetime
 *  pubDt/modDt (`YYYY-MM-DD HH:MM:SS +0000`, the upstream Jekyll
 *  LD/API/DC format) for consumers that need datetimes. Additive:
 *  date-only readers are unaffected. */
export interface GitDateRec {
  pub: string
  mod: string
  pubDt: string
  modDt: string
}

const rec = (dt: string): GitDateRec => ({ pub: dt.slice(0, 10), mod: dt.slice(0, 10), pubDt: dt, modDt: dt })

function replayGitEvents(events: GitEv[]): { lin: Record<string, GitDateRec>; pubExact: Set<string> } {
  const isDoc = (pp: string) => /\.(md|html)$/i.test(pp)
  const lin: Record<string, GitDateRec> = {}
  // Paths whose pub comes from a real add/rename-copy event in this
  // event window (vs. a modify-first sighting at a shallow boundary,
  // where pub is clamped to the boundary commit and untrustworthy).
  const pubExact = new Set<string>()
  // Events arrive newest-first; replay oldest-first so renames move
  // the accumulated lineage (pub of the original add) to the new path.
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev.status === 'A') {
      if (isDoc(ev.p1)) { lin[ev.p1] = rec(ev.date); pubExact.add(ev.p1) }
    } else if (ev.status === 'M' || ev.status === 'T') {
      if (isDoc(ev.p1)) {
        if (lin[ev.p1]) { lin[ev.p1].mod = ev.date.slice(0, 10); lin[ev.p1].modDt = ev.date }
        else lin[ev.p1] = rec(ev.date)
      }
    } else if (ev.status === 'R' && ev.p2) {
      const src = lin[ev.p1]
      const srcExact = pubExact.has(ev.p1)
      delete lin[ev.p1]
      pubExact.delete(ev.p1)
      if (isDoc(ev.p2)) {
        const pubDt = src ? (lin[ev.p2] && lin[ev.p2].pubDt < src.pubDt ? lin[ev.p2].pubDt : src.pubDt) : ev.date
        lin[ev.p2] = { pub: pubDt.slice(0, 10), mod: ev.date.slice(0, 10), pubDt, modDt: ev.date }
        if (srcExact || (src && pubExact.has(ev.p2))) pubExact.add(ev.p2)
      }
    } else if (ev.status === 'C' && ev.p2) {
      if (isDoc(ev.p2)) {
        const pubDt = lin[ev.p1]?.pubDt ?? ev.date
        lin[ev.p2] = { pub: pubDt.slice(0, 10), mod: ev.date.slice(0, 10), pubDt, modDt: ev.date }
        if (pubExact.has(ev.p1)) pubExact.add(ev.p2)
      }
    } else if (ev.status === 'D') {
      delete lin[ev.p1]
      pubExact.delete(ev.p1)
    }
  }
  return { lin, pubExact }
}

/** Events from a committed Jekyll git cache (metadata/git-pub-*.txt /
 *  git-mod-*.txt: `GTN_GTN:<unix>` block headers + name-status lines,
 *  newest first). Works in shallow checkouts where live git log is
 *  truncated. Picks the newest snapshot file. */
function cacheGitEvents(
  root: string,
  kind: 'git-pub' | 'git-mod',
): { events: GitEv[]; earliest: string | null; genTs: number } | null {
  try {
    const dir = path.join(root, 'metadata')
    // Sparse checkouts may not include metadata/ on disk; fall back
    // to reading the committed cache from the object store.
    const readCache = (name: string): string => {
      const p = path.join(dir, name)
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8')
      return execFileSync('git', ['show', `HEAD:metadata/${name}`], {
        cwd: root, timeout: 60000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      }).toString()
    }
    let files: string[] = []
    try {
      files = fs.readdirSync(dir).filter((n) => n.startsWith(kind + '-') && n.endsWith('.txt'))
    } catch {}
    if (!files.length) {
      try {
        files = execFileSync('git', ['ls-tree', '--name-only', 'HEAD', 'metadata/'], {
          cwd: root, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'],
        })
          .toString()
          .split('\n')
          .map((l) => path.basename(l.trim()))
          .filter((n) => n.startsWith(kind + '-') && n.endsWith('.txt'))
      } catch {}
    }
    let best: { ts: number; file: string; text?: string } | null = null
    for (const f of files) {
      const text = readCache(f)
      const head = text.split('\n', 4).join('\n')
      const m = head.match(/GTN_GTN:(\d+)/)
      const ts = m ? Number(m[1]) : 0
      if (!best || ts > best.ts) best = { ts, file: f, text }
    }
    if (!best) return null
    const events: GitEv[] = []
    let earliest: string | null = null
    let cur = ''
    for (const line of (best.text || '').split('\n')) {
      const hm = line.match(/^GTN_GTN:(\d+)\s*$/)
      if (hm) {
        cur = new Date(Number(hm[1]) * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' +0000'
        const day = cur.slice(0, 10)
        if (/^\d{4}-\d{2}-\d{2}$/.test(day) && (!earliest || day < earliest)) earliest = day
        continue
      }
      if (!cur || !line.includes('\t')) continue
      const parts = line.split('\t')
      const status = parts[0] || ''
      if ((status.startsWith('R') || status.startsWith('C')) && parts.length >= 3) {
        events.push({ date: cur, status: status[0], p1: parts[1], p2: parts[2] })
      } else if (parts.length >= 2) {
        events.push({ date: cur, status: status[0], p1: parts[1] })
      }
    }
    return events.length ? { events, earliest, genTs: best.ts } : null
  } catch {
    return null
  }
}

/** One live `git log` pass (TZ=UTC so %ci renders `+0000`, the
 *  upstream datetime format). Returns null on any failure. */
function liveGitEvents(root: string): { events: GitEv[]; earliest: string | null } | null {
  try {
    const out = execFileSync(
      'git',
      [
        '-c',
        'core.quotePath=false',
        'log',
        // Unix timestamp (%ct): %ci would keep each commit's recorded
        // tz offset; upstream format is the instant in UTC (+0000),
        // rendered from the timestamp in JS below.
        '--pretty=format:__C__%ct',
        '--name-status',
        '-M',
        '--diff-filter=AMRCD',
        '--',
        '*.md',
        '*.html',
      ],
      {
        cwd: root,
        timeout: 180000,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, TZ: 'UTC' },
      },
    ).toString()
    if (!out) return null
    const events: GitEv[] = []
    let cur = ''
    let earliest: string | null = null
    for (const line of out.split('\n')) {
      if (line.startsWith('__C__')) {
        const ts = Number(line.slice(5).trim())
        cur = Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' +0000' : ''
        const day = cur.slice(0, 10)
        if (/^\d{4}-\d{2}-\d{2}$/.test(day) && (!earliest || day < earliest)) earliest = day
      } else if (cur && line.includes('\t')) {
        const parts = line.split('\t')
        const status = parts[0] || ''
        const clean = (s: string) => (s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s)
        if ((status.startsWith('R') || status.startsWith('C')) && parts.length >= 3) {
          events.push({ date: cur, status: status[0], p1: clean(parts[1]), p2: clean(parts[2]) })
        } else if (parts.length >= 2) {
          events.push({ date: cur, status: status[0], p1: clean(parts[1]) })
        }
      }
    }
    return events.length ? { events, earliest } : null
  } catch {
    return null
  }
}

export function gitHistory(root: string): {
  dates: Record<string, GitDateRec>
  earliest: string | null
} {
  const empty = { dates: {}, earliest: null as string | null }
  try {
    let isShallow = false
    try {
      isShallow =
        fs.existsSync(path.join(root, '.git', 'shallow')) ||
        execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
          cwd: root,
          timeout: 15000,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .toString()
          .trim() === 'true'
    } catch {}
    // Full (non-shallow, incl. sparse) checkouts: live git log is
    // authoritative and always fresh. (Sparse ≠ shallow: the object
    // store still holds full history.)
    if (!isShallow) {
      const live = liveGitEvents(root)
      if (live) return { dates: replayGitEvents(live.events).lin, earliest: live.earliest }
    }
    // Fallback: committed Jekyll git caches (shallow checkouts, or a
    // failed live pass). A cache is a snapshot as of its generation
    // commit (newest GTN_GTN block timestamp); when HEAD is newer,
    // files changed since are misdated or absent (e.g. a post added
    // in HEAD). Guard: overlay whatever the live log can see (even a
    // shallow window) — live mod is a true lower bound usable via
    // max(), live pub only where an add event was actually seen —
    // and take live entries for paths the cache lacks entirely.
    const pub = cacheGitEvents(root, 'git-pub')
    if (!pub) {
      const live = liveGitEvents(root)
      return live ? { dates: replayGitEvents(live.events).lin, earliest: live.earliest } : empty
    }
    const { lin } = replayGitEvents(pub.events)
    let genTs = pub.genTs
    const mod = cacheGitEvents(root, 'git-mod')
    if (mod) {
      genTs = Math.max(genTs, mod.genTs)
      const modLin = replayGitEvents(mod.events).lin
      for (const k of Object.keys(modLin)) {
        const cur = lin[k]
        lin[k] = cur
          ? { pub: cur.pub, pubDt: cur.pubDt, mod: modLin[k].mod, modDt: modLin[k].modDt }
          : { ...modLin[k] }
      }
    }
    let headTs = 0
    try {
      headTs = Number(
        execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], {
          cwd: root, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'],
        }).toString().trim(),
      ) || 0
    } catch {}
    void genTs
    void headTs
    // Overlay live-window dates (always attempted in the fallback
    // path; a no-op when the live log sees nothing new).
    const live = liveGitEvents(root)
    if (live) {
      const { lin: liveLin, pubExact } = replayGitEvents(live.events)
      for (const k of Object.keys(liveLin)) {
        const cur = lin[k]
        if (!cur) { lin[k] = liveLin[k]; continue }
        if (liveLin[k].modDt > cur.modDt) { cur.mod = liveLin[k].mod; cur.modDt = liveLin[k].modDt }
        if (pubExact.has(k) && liveLin[k].pubDt < cur.pubDt) {
          cur.pub = liveLin[k].pub; cur.pubDt = liveLin[k].pubDt
        }
      }
      const earliest =
        pub.earliest && live.earliest
          ? pub.earliest < live.earliest ? pub.earliest : live.earliest
          : pub.earliest || live.earliest
      return { dates: lin, earliest }
    }
    return { dates: lin, earliest: pub.earliest }
  } catch {
    return empty
  }
}

export function gitDates(root: string): Record<string, GitDateRec> {
  return gitHistory(root).dates
}

/**
 * Per-tutorial ratings + feedback responses from metadata/feedback2.yaml
 * — the file bin/prepare_feedback.rb writes from the Google-Sheets
 * feedback export (Jekyll reads it as site.data['feedback2'] via
 * data_dir: metadata). That pipeline only runs at Jekyll deploy time
 * (see .github/workflows/deploy.yml); the yaml is NOT committed, so in
 * a plain checkout this returns { ratingsByPath: {}, feedbackResponsesByPath: {} }
 * and headers hide the Rating line. When the file has been generated
 * into the tree (deploy CI), ingest it with the same semantics as
 * _plugins/gtn.rb:
 *   ratings total   = all (English / matching-lang) rated feedbacks
 *   ratings recent  = rated feedbacks with pro/con text in last 365 days
 *   ratings average = mean over recent, falling back to all-time when
 *             there are no recent ratings (get_rating_recent), 1dp.
 *   responses.histogram = get_rating_histogram_chart: counts per star
 *             rating over ALL feedbacks, sorted by stars descending.
 *   responses.recent = get_recent_feedbacks: pro/con entries newest
 *             first; last-365-days entries, extended to the newest 20
 *             overall when fewer than 20 are from the last year.
 * Keyed by repo-relative paths for both tutorial.md and slides.html
 * (translated variants under tutorial_<LANG>.md / slides_<LANG>.html).
 */
export function loadFeedbackByPath(root: string): {
  ratingsByPath: GtnData['ratingsByPath']
  feedbackResponsesByPath: GtnData['feedbackResponsesByPath']
} {
  const ratingsByPath: GtnData['ratingsByPath'] = {}
  const feedbackResponsesByPath: GtnData['feedbackResponsesByPath'] = {}
  const empty = { ratingsByPath, feedbackResponsesByPath }
  try {
    const raw = parseYaml(fs.readFileSync(path.join(root, 'metadata', 'feedback2.yaml'), 'utf8')) as any
    if (!raw || typeof raw !== 'object') return empty
    const cutoff = Date.now() - 365 * 24 * 60 * 60 * 1000
    const slugRe = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
    for (const [topic, byTutorial] of Object.entries<any>(raw)) {
      if (!slugRe.test(topic) || !byTutorial || typeof byTutorial !== 'object') continue
      for (const [tutorial, feedbacks] of Object.entries<any>(byTutorial)) {
        if (!slugRe.test(tutorial) || !Array.isArray(feedbacks)) continue
        // Group by language: null/absent/'en' is the default (English)
        // group, as in get_feedbacks; other codes key translated pages.
        const groups = new Map<string, any[]>()
        for (const f of feedbacks) {
          if (!f || typeof f !== 'object') continue
          const lang = f.lang ? String(f.lang).toLowerCase() : ''
          const key = lang === 'en' ? '' : lang
          ;(groups.get(key) ?? groups.set(key, []).get(key)!).push(f)
        }
        for (const [lang, entries] of groups) {
          const hasText = (f: any) =>
            (typeof f.pro === 'string' && f.pro.length > 0) ||
            (typeof f.con === 'string' && f.con.length > 0)
          const rated = entries.filter(
            (f: any) => f.rating !== null && f.rating !== undefined && f.rating !== '' && Number.isFinite(Number(f.rating)),
          )
          // Responses (get_feedbacks sorts newest-first): all entries,
          // not only rated ones, with pro/con text for `recent`.
          const byDateDesc = [...entries].sort((a: any, b: any) => {
            const ta = Date.parse(dateStr(a.date))
            const tb = Date.parse(dateStr(b.date))
            return (Number.isFinite(tb) ? tb : -Infinity) - (Number.isFinite(ta) ? ta : -Infinity)
          })
          const histCounts = new Map<number, number>()
          for (const f of rated) {
            const stars = Number(f.rating)
            histCounts.set(stars, (histCounts.get(stars) || 0) + 1)
          }
          const histogram = [...histCounts.entries()]
            .sort((a, b) => b[0] - a[0])
            .map(([stars, count]) => ({ stars, count }))
          const textEntries = byDateDesc.filter(hasText)
          const lastYear = textEntries.filter((f: any) => {
            const t = Date.parse(dateStr(f.date))
            return Number.isFinite(t) && t > cutoff
          })
          const chosen = lastYear.length < 20 ? textEntries.slice(0, 20) : lastYear
          const textOrUndef = (v: any) => (typeof v === 'string' && v.length > 0 ? v : undefined)
          const responses: FeedbackResponsesLite = {
            histogram,
            recent: chosen.map((f: any) => ({
              date: dateStr(f.date),
              rating:
                f.rating !== null && f.rating !== undefined && f.rating !== '' && Number.isFinite(Number(f.rating))
                  ? Number(f.rating)
                  : null,
              pro: textOrUndef(f.pro),
              con: textOrUndef(f.con),
            })),
          }
          let rec: GtnData['ratingsByPath'][string] | undefined
          if (rated.length) {
            const recentRated = rated.filter((f: any) => {
              if (!hasText(f)) return false
              const t = Date.parse(dateStr(f.date))
              return Number.isFinite(t) && t > cutoff
            })
            const mean = (list: any[]) => list.reduce((s: number, f: any) => s + Number(f.rating), 0) / list.length
            const average = Math.round(mean(recentRated.length ? recentRated : rated) * 10) / 10
            rec = { average, total: rated.length, recent: recentRated.length }
          }
          const dir = `topics/${topic}/tutorials/${tutorial}`
          const put = (key: string) => {
            if (rec) ratingsByPath[key] = rec
            if (entries.length) feedbackResponsesByPath[key] = responses
          }
          if (!lang) {
            put(`${dir}/tutorial.md`)
            put(`${dir}/slides.html`)
          } else if (/^[a-z][a-z-]*$/.test(lang)) {
            put(`${dir}/tutorial_${lang.toUpperCase()}.md`)
            put(`${dir}/slides_${lang.toUpperCase()}.html`)
          }
        }
      }
    }
  } catch {}
  return { ratingsByPath, feedbackResponsesByPath }
}

/** Tool ids of a Galaxy workflow JSON, mirroring
 *  extract_workflow_tool_list in _plugins/jekyll-topic-filter.rb
 *  L242-248: tool steps, recursing into subworkflows. */
export function extractWorkflowToolIds(data: any, out: Set<string>) {
  if (!data || typeof data !== 'object' || !data.steps || typeof data.steps !== 'object') return
  for (const step of Object.values<any>(data.steps)) {
    if (!step || typeof step !== 'object') continue
    if (step.type === 'tool' && typeof step.tool_id === 'string' && step.tool_id) out.add(step.tool_id)
    else if (step.type === 'subworkflow' && step.subworkflow) extractWorkflowToolIds(step.subworkflow, out)
  }
}

/**
 * Port of Gtn::Supported.calculate (_plugins/gtn/supported.rb L21-89)
 * against the tool-version inventory in
 * metadata/public-server-tools.json (built by bin/supported-fetch.py:
 * servers[] plus tools[tool_id][version] -> server indexes; local
 * tools keyed by their whole id with version "_"). Tool ids with
 * >4 slashes are split id/version at the 5th segment. Exact =
 * servers having every tool at the requested version, inexact =
 * servers having every tool at some version, minus exact; the
 * `usegalaxy` flag marks UseGalaxy.* servers (usegalaxy.rb @@SERVERS),
 * matched by normalised URL. Returns null when the inventory is
 * unusable (caller then leaves supportedServersByPath empty).
 * An empty tool list mirrors Ruby's fallback: no exact servers and
 * the UseGalaxy servers as inexact.
 */
export function calculateSupportedServers(
  inventory: any,
  toolList: string[],
  usegalaxyServers: SupportedServerLite[],
  usegalaxyUrls: Set<string>,
): { exact: SupportedServerLite[]; inexact: SupportedServerLite[] } | null {
  const serversRaw = Array.isArray(inventory?.servers)
    ? inventory.servers
    : inventory?.servers && typeof inventory.servers === 'object'
      ? Object.entries(inventory.servers)
          .sort((a, b) => Number(a[0]) - Number(b[0]))
          .map(([, v]) => v)
      : null
  const tools = inventory?.tools
  if (!serversRaw?.length || !tools || typeof tools !== 'object') return null
  if (!toolList.length) return { exact: [], inexact: usegalaxyServers }
  const normUrl = (u: string) => u.toLowerCase().replace(/\/$/, '')
  const lite = (s: any): SupportedServerLite => {
    const url = String(s?.url || '')
    return { name: String(s?.name || ''), url, usegalaxy: usegalaxyUrls.has(normUrl(url)) }
  }
  const exactByTool = new Map<string, number[]>()
  const inexactByTool = new Map<string, number[]>()
  const unionVersions = (vers: any): number[] => {
    const set = new Set<number>()
    if (vers && typeof vers === 'object') {
      for (const v of Object.values<any>(vers)) {
        if (Array.isArray(v)) for (const i of v) if (Number.isFinite(Number(i))) set.add(Number(i))
      }
    }
    return [...set]
  }
  for (const tool of toolList) {
    const parts = tool.split('/')
    if (parts.length > 5) {
      const toolId = parts.slice(0, 5).join('/')
      const version = parts.slice(5).join('/')
      const vers = tools[toolId]
      if (vers && typeof vers === 'object') {
        if (Array.isArray(vers[version])) {
          exactByTool.set(
            tool,
            vers[version].filter((i: any) => Number.isFinite(Number(i))).map(Number),
          )
        }
        inexactByTool.set(tool, unionVersions(vers))
      }
    } else if (tools[tool] && typeof tools[tool] === 'object') {
      const union = unionVersions(tools[tool])
      exactByTool.set(tool, union)
      inexactByTool.set(tool, union)
    }
  }
  const allIdx = serversRaw.map((_: any, i: number) => i)
  const exactSupport = allIdx.filter((i) => toolList.every((t) => (exactByTool.get(t) || []).includes(i)))
  const inexactSupport = allIdx.filter(
    (i) =>
      toolList.every((t) => [...(exactByTool.get(t) || []), ...(inexactByTool.get(t) || [])].includes(i)) &&
      !exactSupport.includes(i),
  )
  return {
    exact: exactSupport.map((i) => lite(serversRaw[i])),
    inexact: inexactSupport.map((i) => lite(serversRaw[i])),
  }
}

function avatarUrlFor(
  ent: any,
  id: string,
  fundAssets?: string[],
): string {
  if (ent?.avatar) {
    const a = String(ent.avatar)
    if (fundAssets && a.startsWith('/training-material/')) {
      fundAssets.push(a.slice('/training-material/'.length))
    }
    return a
  }
  if (ent?.github !== false) return `https://avatars.githubusercontent.com/${id}?s=72`
  fundAssets?.push('assets/images/avatar.png')
  return '/training-material/assets/images/avatar.png'
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Escape HTML, then turn markdown links into anchors (for summaries
 *  and CTA descriptions rendered with v-html). */
function mdLinkify(s: string): string {
  // A few authored summaries embed <br>/<img> (e.g. EU flag); pass those
  // through (img attributes allow-listed) instead of escaping them raw.
  const held: string[] = []
  const hold = (html: string) => {
    held.push(html)
    return `\u0001${held.length - 1}\u0001`
  }
  const withHeld = s
    // Authored summaries occasionally embed Jekyll {% link %} tags:
    // substitute the resolved URL so surrounding [text](url)/href use works.
    .replace(/\{%-?\s*link\s+([^%]+?)\s*-?%\}/g, (_m, p) => {
      const path = String(p).trim().replace(/^\//, '')
      const url = path.endsWith('.md')
        ? '/training-material/' + path.slice(0, -3).replace(/\/index$/, '/') + (path.endsWith('/index.md') ? '' : '.html')
        : '/training-material/' + path
      return url
    })
    .replace(/<br\s*\/?>/gi, () => hold('<br>'))
    .replace(/<img\b([^>]*)>/gi, (_m, attrs: string) => {
      const keep: Record<string, string> = {}
      for (const am of attrs.matchAll(/([\w-]+)\s*=\s*"([^"]*)"|([\w-]+)\s*=\s*'([^']*)'/g)) {
        const k = (am[1] || am[3] || '').toLowerCase()
        if (['src', 'alt', 'style', 'class'].includes(k)) {
          keep[k] = (am[2] ?? am[4] ?? '').replace(/"/g, '&quot;')
        }
      }
      if (!keep.src) return ''
      const attr = Object.entries(keep)
        .map(([k, v]) => ` ${k}="${v}"`)
        .join('')
      return hold(`<img${attr}>`)
    })
  const esc = withHeld
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  const linked = esc
    .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  return linked.replace(/\u0001(\d+)\u0001/g, (_m, i) => held[Number(i)])
}

function dateStr(v: any): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v ?? '').slice(0, 10)
}

let cache: GtnData | null = null

export function onlyTopics(): string[] | null {
  const raw = process.env.GTN_ONLY_TOPIC || process.env.GTN_ONLY_TOPICS
  if (!raw) return null
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

/** Parse YAML, tolerating one observed authoring error: an unclosed
 *  double-quoted scalar whose continuation lines run into the next
 *  top-level key (metadata/contributing.yaml `summary:`). The strict
 *  parser rejects the whole file, which silently dropped the entire
 *  topic; close the scalar at the last line before the next key and
 *  retry. Returns null when the text is still unparseable. */
export function parseYamlTolerant(text: string): any {
  try {
    return parseYaml(text)
  } catch {
    const lines = text.split('\n')
    const out: string[] = []
    let inDq = false
    for (const line of lines) {
      if (inDq && /^[\w][\w-]*:(?:\s|$)/.test(line)) {
        // New top-level key while a double-quoted scalar is still open:
        // close the scalar at the end of the previous line.
        out[out.length - 1] += '"'
        inDq = false
        out.push(line)
        continue
      }
      const quotes = (line.match(/(?<!\\)"/g) || []).length
      if (inDq) {
        // Continuation line of a multi-line double-quoted scalar: YAML
        // requires it to be indented past the parent key.
        out.push('  ' + line)
      } else {
        out.push(line)
      }
      if (quotes % 2 === 1) inDq = !inDq
    }
    if (inDq && out.length) out[out.length - 1] += '"'
    try {
      return parseYaml(out.join('\n'))
    } catch {
      return null
    }
  }
}

export function parseFrontmatter(text: string): { fm: Record<string, any>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { fm: {}, body: text }
  let fm: Record<string, any> = {}
  try {
    fm = (parseYaml(m[1]) as Record<string, any>) || {}
  } catch {
    fm = {}
  }
  return { fm, body: text.slice(m[0].length) }
}

function readFm(file: string): Record<string, any> {
  try {
    return parseFrontmatter(fs.readFileSync(file, 'utf8')).fm
  } catch {
    return {}
  }
}

function parseBibFile(file: string, out: GtnData['bib']) {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return
  }
  // Capture the entry type (for CSL branch selection via `bibtype`) and
  // parse braced, quoted and bare values alike: many GTN entries use
  // bare `year = 2015` / `volume = 13`, which the old braced-only field
  // regex silently dropped. Brace counting keeps nested values (e.g.
  // abstracts) aligned with the fields that follow them.
  const entryRe = /@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,/g
  let m: RegExpExecArray | null
  while ((m = entryRe.exec(text))) {
    const bibtype = m[1].toLowerCase()
    const key = m[2].trim()
    let i = entryRe.lastIndex
    const bodyStart = i
    let depth = 1
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++
      else if (text[i] === '}') {
        depth--
        if (depth === 0) break
      }
      i++
    }
    const body = text.slice(bodyStart, i)
    entryRe.lastIndex = i + 1
    if (bibtype === 'string' || bibtype === 'preamble' || bibtype === 'comment') continue
    if (out[key]) continue
    const fields: Record<string, string> = { bibtype }
    let p = 0
    while (p < body.length) {
      while (p < body.length && /[\s,]/.test(body[p])) p++
      if (p >= body.length) break
      const nameM = /^[A-Za-z][\w-]*/.exec(body.slice(p))
      if (!nameM) {
        p++
        continue
      }
      const fname = nameM[0].toLowerCase()
      p += nameM[0].length
      while (p < body.length && /\s/.test(body[p])) p++
      if (body[p] !== '=') continue
      p++
      while (p < body.length && /\s/.test(body[p])) p++
      let value = ''
      if (body[p] === '{') {
        p++
        const vStart = p
        let d = 1
        while (p < body.length && d > 0) {
          if (body[p] === '{') d++
          else if (body[p] === '}') {
            d--
            if (d === 0) break
          }
          p++
        }
        value = body.slice(vStart, p)
        if (body[p] === '}') p++
      } else if (body[p] === '"') {
        p++
        const vStart = p
        let d = 0
        while (p < body.length) {
          const c = body[p]
          if (c === '\\') {
            p += 2
            continue
          }
          if (c === '{') d++
          else if (c === '}') {
            if (d > 0) d--
          } else if (c === '"' && d === 0) break
          p++
        }
        value = body.slice(vStart, p)
        if (body[p] === '"') p++
      } else {
        const vStart = p
        while (p < body.length && body[p] !== ',') p++
        value = body.slice(vStart, p)
      }
      fields[fname] = value.replace(/\s+/g, ' ').trim()
    }
    out[key] = fields as any
  }
}

function walk(dir: string, ext: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      walk(p, ext, acc)
    } else if (e.name.endsWith(ext)) acc.push(p)
  }
  return acc
}

/** Minimal markdown->HTML for teaching-philosophy story bodies
 *  (paragraphs, headings, nested bullet lists, bold/italic/code and
 *  links). Deliberately narrow: authored story files use only these. */
function storyMdToHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, t, u) => `<a href="${String(u).replace(/"/g, '&quot;')}">${t}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<![*\w])\*([^*\n]+)\*/g, '<em>$1</em>')
  const lines = md.split('\n')
  const out: string[] = []
  let i = 0
  const isListLine = (l: string) => /^\s*[-*]\s+/.test(l)
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) { out.push(`<h${h[1].length}>${inline(h[2].trim())}</h${h[1].length}>`); i++; continue }
    if (isListLine(line)) {
      // Nested bullet list by indentation (2 spaces per level).
      const items: { depth: number; text: string }[] = []
      while (i < lines.length && (isListLine(lines[i]) || (!lines[i].trim() && items.length && isListLine(lines[i + 1] || '')))) {
        if (!lines[i].trim()) { i++; continue }
        const m = lines[i].match(/^(\s*)[-*]\s+(.*)$/)!
        items.push({ depth: Math.floor(m[1].length / 2), text: m[2] })
        i++
      }
      const renderList = (from: number, depth: number): [string, number] => {
        let html = '<ul>'
        let j = from
        while (j < items.length && items[j].depth >= depth) {
          if (items[j].depth > depth) {
            const [sub, nj] = renderList(j, items[j].depth)
            html = html.replace(/<\/li>$/, '') + sub + '</li>'
            j = nj
          } else {
            html += `<li>${inline(items[j].text)}</li>`
            j++
          }
        }
        return [html + '</ul>', j]
      }
      out.push(renderList(0, items[0]?.depth || 0)[0])
      continue
    }
    const para: string[] = [line.trim()]
    i++
    while (i < lines.length && lines[i].trim() && !isListLine(lines[i]) && !/^#{1,6}\s/.test(lines[i])) {
      para.push(lines[i].trim()); i++
    }
    out.push(`<p>${inline(para.join(' '))}</p>`)
  }
  return out.join('\n')
}

export function scanSite(root: string): GtnData {
  if (cache) return cache
  const only = onlyTopics()
  const data: GtnData = {
    topics: {},
    tutorialsByTopic: {},
    tutorialTitles: {},
    contributors: {},
    byContributor: {},
    contributorMaterials: {},
    philosophyStories: [],
    githubByAuthor: {},
    icons: {},
    bib: {},
    boxLabels: {},
    news: [],
    newsAll: [],
    events: [],
    eventsAll: [],
    funders: [],
    fundAssets: [],
    servers: [],
    // Mirrors _plugins/gtn/usegalaxy.rb @@SERVERS
    serversFull: [
      { name: 'UseGalaxy.eu', url: 'https://usegalaxy.eu', id: 'eu', human: 'Galaxy Europe' },
      { name: 'UseGalaxy.org', url: 'https://usegalaxy.org', id: 'us', human: 'Galaxy Main' },
      { name: 'UseGalaxy.org.au', url: 'https://usegalaxy.org.au', id: 'au', human: 'Galaxy Australia' },
      { name: 'UseGalaxy.fr', url: 'https://usegalaxy.fr', id: 'fr', human: 'Galaxy France' },
      { name: 'UseGalaxy.ca', url: 'https://usegalaxy.ca', id: 'ca', human: 'Galaxy Canada' },
    ],
    pathways: [],
    tagColors: {},
    gitDates: {},
    ratingsByPath: {},
    feedbackResponsesByPath: {},
    supportedServersByPath: {},
    eventsForTutorial: {},
    reviewersByPath: {},
    whatIsPathway: { img: '', alt: '', text: '' },
    totals: { tutorials: 0, topics: 0, contributors: 0, years: 0 },
  }

  // icon-tag map from _config.yml ("icon-tag:" section)
  try {
    const cfg = parseYaml(fs.readFileSync(path.join(root, '_config.yml'), 'utf8')) as any
    data.icons = cfg?.['icon-tag'] || {}
  } catch {}

  // box labels from metadata/lang/en.yml
  try {
    const lang = parseYaml(fs.readFileSync(path.join(root, 'metadata/lang/en.yml'), 'utf8')) as any
    data.boxLabels = lang?.en || lang || {}
  } catch {}

  // contributors (userid -> record) from CONTRIBUTORS.yaml
  // (a map keyed by userid; tolerate an array shape too)
  try {
    const c = parseYaml(fs.readFileSync(path.join(root, 'CONTRIBUTORS.yaml'), 'utf8')) as any
    const add = (id: string, p: any) => {
      if (!id || id.startsWith('contributor')) return // template placeholders
      data.contributors[id] = {
        id,
        name: String(p?.name || id),
        orcid: p?.orcid ? String(p.orcid) : undefined,
        url: p?.url ? String(p.url) : undefined,
        email: p?.email ? String(p.email) : undefined,
        // generateContributorPages (generate-data.ts) writes a
        // hall-of-fame page for every contributor whose id is
        // path-safe; mirror that check here.
        hasPage: /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id),
        github: p?.github !== false,
        affiliations: Array.isArray(p?.affiliations) ? p.affiliations.map(String) : undefined,
        formerAffiliations: Array.isArray(p?.former_affiliations)
          ? p.former_affiliations.map(String)
          : undefined,
        matrix: p?.matrix ? String(p.matrix) : undefined,
        twitter: p?.twitter ? String(p.twitter) : undefined,
        linkedin: p?.linkedin ? String(p.linkedin) : undefined,
        fediverse: p?.fediverse ? String(p.fediverse) : undefined,
        bluesky: p?.bluesky ? String(p.bluesky) : undefined,
        ror: p?.ror ? String(p.ror) : undefined,
        elixirNode: p?.elixir_node ? String(p.elixir_node) : undefined,
        inMemoriam: p?.in_memoriam ? String(p.in_memoriam) : undefined,
        avatarUrl: avatarUrlFor(p, id, data.fundAssets),
        bio: p?.bio ? stripHtml(String(p.bio)) : undefined,
        joined: p?.joined ? String(p.joined).slice(0, 7) : undefined,
        lat: typeof p?.location?.lat === 'number' ? p.location.lat : undefined,
        lon: typeof p?.location?.lon === 'number' ? p.location.lon : undefined,
        contactForTraining: p?.contact_for_training === true,
        halloffame: p?.['gtn-halloffame'] !== 'no',
      }
    }
    if (Array.isArray(c)) {
      for (const p of c) if (p?.userid) add(String(p.userid), p)
    } else if (c && typeof c === 'object') {
      for (const [id, p] of Object.entries<any>(c)) add(id, p)
    }
  } catch {}

  // Reviewers per page path, mirroring _plugins/author-page.rb: ingested
  // from the committed GitHub PR snapshot (metadata/github.yml). Keys are
  // repo-relative paths; logins canonicalized to contributor ids when known.
  try {
    const gh = parseYaml(fs.readFileSync(path.join(root, 'metadata/github.yml'), 'utf8')) as any
    const byLower = new Map(
      Object.keys(data.contributors).map((k) => [k.toLowerCase(), k] as const),
    )
    if (gh && typeof gh === 'object') {
      // Per-author GitHub activity for contributor pages, mirroring
      // author-page.rb's prs/reviews tallies (recent 5 kept; PR
      // counts are raw merged counts, review counts de-duplicated
      // per PR to the latest review, as upstream).
      const act = (id: string): GithubActivityLite & { _prs: any[]; _revs: any[] } =>
        ((data.githubByAuthor[id] ||= {
          prsCount: 0,
          reviewsCount: 0,
          prsRecent: [],
          reviewsRecent: [],
          _prs: [],
          _revs: [],
        } as any) as any)
      const prLite = (pr: any, author: string) => ({
        title: String(pr?.title || ''),
        url: String(pr?.url || ''),
        author,
        labels: Array.isArray(pr?.labels)
          ? pr.labels.map((l: any) => String(typeof l === 'object' ? l?.name || '' : l)).filter(Boolean)
          : [],
      })
      for (const pr of Object.values<any>(gh)) {
        const authorLogin = pr?.author?.login ? String(pr.author.login) : ''
        if (authorLogin && authorLogin !== 'github-actions' && pr?.mergedAt) {
          const a = act(byLower.get(authorLogin.toLowerCase()) || authorLogin)
          a.prsCount++
          a._prs.push({ date: String(pr.mergedAt), lite: prLite(pr, authorLogin) })
        }
        const revByLogin = new Map<string, any>()
        for (const rev of pr?.reviews || []) {
          const login = rev?.author?.login ? String(rev.author.login) : ''
          if (!login || login === 'github-actions' || !rev?.submittedAt) continue
          const cur = revByLogin.get(login)
          if (!cur || String(rev.submittedAt) > String(cur.submittedAt)) revByLogin.set(login, rev)
        }
        for (const [login] of revByLogin) {
          const a = act(byLower.get(login.toLowerCase()) || login)
          a.reviewsCount++
          a._revs.push({ date: String(revByLogin.get(login).submittedAt), lite: prLite(pr, login) })
        }
        const reviewers: string[] = []
        for (const rev of pr?.reviews || []) {
          const login = rev?.author?.login ? String(rev.author.login) : ''
          if (!login || login === 'github-actions') continue
          const canon = byLower.get(login.toLowerCase()) || login
          if (!reviewers.includes(canon)) reviewers.push(canon)
        }
        if (!reviewers.length) continue
        for (const f of pr?.files || []) {
          const p = f?.path ? String(f.path) : ''
          if (!/\.(md|html)$/.test(p)) continue
          const list = (data.reviewersByPath[p] ||= [])
          for (const r of reviewers) if (!list.includes(r)) list.push(r)
        }
      }
      for (const a of Object.values(data.githubByAuthor) as any[]) {
        a.prsRecent = (a._prs || [])
          .sort((x: any, y: any) => (x.date < y.date ? 1 : -1))
          .slice(0, 5)
          .map((x: any) => x.lite)
        a.reviewsRecent = (a._revs || [])
          .sort((x: any, y: any) => (x.date < y.date ? 1 : -1))
          .slice(0, 5)
          .map((x: any) => x.lite)
        delete a._prs
        delete a._revs
      }
    }
  } catch {}

  // topics from metadata/<topic>.yaml
  const metaDir = path.join(root, 'metadata')
  for (const file of walk(metaDir, '.yaml')) {
    if (path.basename(file) === 'contributors.yaml') continue
    let y: any
    try {
      y = parseYamlTolerant(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    if (!y) continue
    if (!y?.name || !y?.title) continue
    if (!y.editorial_board && !fs.existsSync(path.join(root, 'topics', y.name))) continue
    if (only && !only.includes(y.name)) continue
    data.topics[y.name] = {
      name: y.name,
      title: y.title,
      summary: y.summary ? mdLinkify(String(y.summary)) : undefined,
      docker_image: y.docker_image,
      type: y.type ? String(y.type) : undefined,
      topic_type: y.topic_type ? String(y.topic_type) : undefined,
      has_references: Array.isArray(y.references) && y.references.length > 0,
      tag_based: y.tag_based === true,
      gitter: y.gitter ? String(y.gitter) : undefined,
      toc: y.toc === true,
      learning_path_cta: y.learning_path_cta ? String(y.learning_path_cta) : undefined,
      learning_path_ctas: Array.isArray(y.learning_path_ctas)
        ? y.learning_path_ctas.map((c: any) => [String(c[0]), String(c[1])] as [string, string])
        : undefined,
      community_ctas: Array.isArray(y.community_ctas)
        ? y.community_ctas.map((c: any) => ({
            width: c?.width,
            description: c?.description ? mdLinkify(String(c.description)) : undefined,
            link: c?.link ? String(c.link) : undefined,
            link_text: c?.link_text ? String(c.link_text) : undefined,
            icon: c?.icon ? String(c.icon) : undefined,
            primary_color: !!c?.primary_color,
          }))
        : undefined,
      references_list: Array.isArray(y.references)
        ? y.references.map((r: any) => ({
            authors: r?.authors ? String(r.authors) : undefined,
            title: r?.title ? String(r.title) : undefined,
            url: r?.url ? String(r.url) : undefined,
            year: r?.year ? String(r.year) : undefined,
          }))
        : undefined,
      subtopics: Array.isArray(y.subtopics) ? y.subtopics : [],
      requirements: y.requirements,
      editorial_board: y.editorial_board,
      draft: y.draft === true || y.draft === 'true' ? true : undefined,
    }
  }

  // Tool-version inventory for supported-server calculation
  // (metadata/public-server-tools.json, built by
  // bin/supported-fetch.py from the public servers' /api/tools;
  // not committed, so absent in a plain checkout -> no entries and
  // consumers fall back to the flat servers list).
  let serverInventory: any = null
  try {
    const inv = JSON.parse(
      fs.readFileSync(path.join(root, 'metadata', 'public-server-tools.json'), 'utf8'),
    )
    if (inv && typeof inv === 'object' && inv.tools && typeof inv.tools === 'object') {
      serverInventory = inv
    }
  } catch {}
  const usegalaxyServers: SupportedServerLite[] = data.serversFull.map((s) => ({
    name: s.name,
    url: s.url,
    usegalaxy: true,
  }))
  const usegalaxyUrls = new Set(data.serversFull.map((s) => s.url.toLowerCase().replace(/\/$/, '')))
  // Recording dates per tutorial ("topic/slug"), for the yearly
  // community aggregates below (recordings have no file of their own
  // in gitDates; Jekyll dates them by the recording itself).
  const recordingDatesByTutorial = new Map<string, string[]>()

  // Per-contributor material index mirroring _plugins/author-page.rb's
  // pusher(): legacy `contributors:` lists push once (no activity),
  // otherwise every contributions-type occurrence pushes (activity =
  // type key), plus top-level maintainers/funding. Lists are grouped
  // by material (activities merged, in encounter order); counts are
  // the raw push counts upstream headings use.
  const contribByLower = new Map(
    Object.keys(data.contributors).map((k) => [k.toLowerCase(), k] as const),
  )
  const canonId = (raw: any): string => {
    const id =
      typeof raw === 'object' && raw !== null
        ? String((raw as any).userid ?? (raw as any).id ?? '').trim()
        : String(raw ?? '').trim()
    if (!id) return ''
    return data.contributors[id]?.id || contribByLower.get(id.toLowerCase()) || id
  }
  type CmCat = 'tutorials' | 'slides' | 'pathways' | 'faqs' | 'events' | 'videos' | 'news'
  const cmEntry = (id: string): ContributorMaterials =>
    (data.contributorMaterials[id] ||= {
      tutorials: [],
      slides: [],
      pathways: [],
      faqs: [],
      events: [],
      videos: [],
      news: [],
      editors: [],
      counts: { tutorials: 0, slides: 0, pathways: 0, faqs: 0, events: 0, videos: 0, news: 0, editors: 0 },
    })
  const pushMaterial = (
    fm: Record<string, any>,
    cat: CmCat,
    mat: { title: string; link: string; topic?: string; date?: string },
  ) => {
    const pushes: { id: string; act: string }[] = []
    if (Array.isArray(fm.contributors)) {
      for (const c of fm.contributors) { const id = canonId(c); if (id) pushes.push({ id, act: '' }) }
    } else if (fm.contributions && typeof fm.contributions === 'object') {
      for (const [type, list] of Object.entries<any>(fm.contributions)) {
        if (!Array.isArray(list)) continue
        for (const c of list) { const id = canonId(c); if (id) pushes.push({ id, act: type }) }
      }
    }
    if (Array.isArray(fm.maintainers))
      for (const c of fm.maintainers) { const id = canonId(c); if (id) pushes.push({ id, act: 'maintainer' }) }
    if (Array.isArray(fm.funding))
      for (const c of fm.funding) { const id = canonId(c); if (id) pushes.push({ id, act: 'funding' }) }
    for (const p of pushes) pushOne(p.id, cat, mat, p.act)
  }
  const pushOne = (
    id: string,
    cat: CmCat,
    mat: { title: string; link: string; topic?: string; date?: string },
    act: string,
  ) => {
    const e = cmEntry(id)
    e.counts[cat]++
    const list = e[cat] as ContributorMaterials[CmCat]
    const found = list.find((x) => x.link === mat.link)
    if (found) { if (act && !found.activities.includes(act)) found.activities.push(act) }
    else list.push({ ...mat, activities: act ? [act] : [] })
  }

  // tutorials by scanning topics/<topic>/tutorials/<slug>/tutorial.md
  const topicsDir = path.join(root, 'topics')
  for (const topicName of Object.keys(data.topics).sort()) {
    const tutDir = path.join(topicsDir, topicName, 'tutorials')
    const list: TutorialLite[] = []
    let slugs: string[] = []
    try {
      slugs = fs.readdirSync(tutDir).filter((d) => fs.statSync(path.join(tutDir, d)).isDirectory())
    } catch {}
    for (const slug of slugs.sort()) {
      const lessonDir = path.join(tutDir, slug)
      const tutorialFile = path.join(lessonDir, 'tutorial.md')
      const slidesFile = path.join(lessonDir, 'slides.html')
      const hasTutorial = fs.existsSync(tutorialFile)
      const hasSlides = fs.existsSync(slidesFile)
      if (!hasTutorial && !hasSlides) continue
      const fm = readFm(hasTutorial ? tutorialFile : slidesFile)
      // Record titles even for drafts so requirement links can resolve
      // human titles for draft lessons (excluded from listings below).
      if (fm.title) data.tutorialTitles[`${topicName}/${slug}`] = String(fm.title)
      // Full per-contributor materials (author-page.rb pushes include
      // drafts; grouped lists built from all contribution roles).
      {
        const plainT = stripHtml(String(fm.title || slug))
        if (hasTutorial && String(fm.layout || '') === 'tutorial_hands_on') {
          pushMaterial(fm, 'tutorials', {
            title: plainT,
            link: `/training-material/topics/${topicName}/tutorials/${slug}/tutorial.html`,
            topic: topicName,
          })
          for (const rl of [fm.recordings, fm.slide_recordings]) {
            if (!Array.isArray(rl)) continue
            for (const r of rl) {
              for (const [key, act] of [['speakers', 'speaker'], ['captioners', 'captioner']] as const) {
                const people = Array.isArray(r?.[key]) ? r[key] : []
                for (const person of people) {
                  const id = canonId(person)
                  if (!id) continue
                  const e = cmEntry(id)
                  e.counts.videos++
                  const found = e.videos.find(
                    (x) => x.link === `/training-material/topics/${topicName}/tutorials/${slug}/tutorial.html`,
                  )
                  const entry = {
                    title: plainT,
                    link: `/training-material/topics/${topicName}/tutorials/${slug}/tutorial.html`,
                    topic: topicName,
                    activities: [act],
                  }
                  if (found) { if (!found.activities.includes(act)) found.activities.push(act) }
                  else e.videos.push(entry)
                }
              }
            }
          }
        }
        if (hasSlides) {
          const slidesFm = readFm(slidesFile)
          if (['base_slides', 'introduction_slides', 'tutorial_slides'].includes(String(slidesFm.layout || ''))) {
            pushMaterial(slidesFm, 'slides', {
              title: stripHtml(String(slidesFm.title || fm.title || slug)),
              link: `/training-material/topics/${topicName}/tutorials/${slug}/slides.html`,
              topic: topicName,
            })
          }
        }
        // Translated sibling pages are separate site.pages upstream
        // (own list rows, own links): tutorial_<LANG>.md /
        // slides_<LANG>.html in the same lesson directory.
        try {
          for (const fn of fs.readdirSync(lessonDir).sort()) {
            const tm = fn.match(/^tutorial_([A-Z]+)\.md$/)
            const sm = fn.match(/^slides(_[A-Z]+)*\.html$/)
            if (tm && hasTutorial) {
              const tfm = readFm(path.join(lessonDir, fn))
              if (String(tfm.layout || '') === 'tutorial_hands_on') {
                pushMaterial(tfm, 'tutorials', {
                  title: stripHtml(String(tfm.title || slug)),
                  link: `/training-material/topics/${topicName}/tutorials/${slug}/${fn.replace(/\.md$/, '.html')}`,
                  topic: topicName,
                })
              }
            } else if (sm && fn !== 'slides.html') {
              const sfm = readFm(path.join(lessonDir, fn))
              if (['base_slides', 'introduction_slides', 'tutorial_slides'].includes(String(sfm.layout || ''))) {
                pushMaterial(sfm, 'slides', {
                  title: stripHtml(String(sfm.title || slug)),
                  link: `/training-material/topics/${topicName}/tutorials/${slug}/${fn}`,
                  topic: topicName,
                })
              }
            }
          }
        } catch {}
        // Production reviewer ingestion (author-page.rb post_read
        // hook): GitHub reviewers of a file join its reviewing
        // contributors, so they appear (🧐) in contributor lists.
        if (hasTutorial) {
          const rel = `topics/${topicName}/tutorials/${slug}/tutorial.md`
          for (const rid of data.reviewersByPath[rel] || []) {
            pushOne(rid, 'tutorials', {
              title: plainT,
              link: `/training-material/topics/${topicName}/tutorials/${slug}/tutorial.html`,
              topic: topicName,
            }, 'reviewing')
          }
        }
        if (hasSlides) {
          const rel = `topics/${topicName}/tutorials/${slug}/slides.html`
          const sTitle = stripHtml(String(fm.title || slug))
          for (const rid of data.reviewersByPath[rel] || []) {
            pushOne(rid, 'slides', {
              title: sTitle,
              link: `/training-material/topics/${topicName}/tutorials/${slug}/slides.html`,
              topic: topicName,
            }, 'reviewing')
          }
        }
      }
      if (fm.draft === true || fm.draft === 'true') continue
      const wfNames = hasTutorial
        ? (() => {
            try {
              return fs
                .readdirSync(path.join(tutDir, slug, 'workflows'))
                .filter((f) => f.endsWith('.ga'))
                .sort()
            } catch {
              return undefined
            }
          })()
        : undefined
      // Galaxy interactive tours on disk (Jekyll: material resources
      // of type 'tour' from tours/, tours/*.yaml|yml pages).
      const tourNames = (() => {
        try {
          return fs
            .readdirSync(path.join(tutDir, slug, 'tours'))
            .filter((f) => /\.(yaml|yml)$/i.test(f))
            .sort()
        } catch {
          return undefined
        }
      })()
      const flagOn = (v: any) =>
        Array.isArray(v) ? v.length > 0 : !!v && (typeof v !== 'object' || Object.keys(v).length > 0)
      const baseRel = `/topics/${topicName}/tutorials/${slug}`
      const lite: TutorialLite = {
        slug,
        topic: topicName,
        title: hasTutorial
          ? String(fm.title || slug)
          : stripHtml(String(fm.title || slug)),
        subtopic: fm.subtopic ? String(fm.subtopic) : undefined,
        priority: typeof fm.priority === 'number' ? fm.priority : undefined,
        level: fm.level ? String(fm.level) : undefined,
        time_estimation: fm.time_estimation ? String(fm.time_estimation) : undefined,
        description: fm.description ? stripHtml(String(fm.description)) : undefined,
        tags: Array.isArray(fm.tags) ? fm.tags.map(String) : undefined,
        slides: hasSlides,
        handsOn: hasTutorial,
        zenodo: fm.zenodo_link ? String(fm.zenodo_link) : undefined,
        objectives: Array.isArray(fm.objectives) ? fm.objectives.map(String) : undefined,
        recordings: hasTutorial
          ? !!(fm.recordings?.length || fm.slide_recordings?.length)
          : false,
        workflows: wfNames,
        tours: tourNames?.length ? tourNames : undefined,
        hasContributions:
          flagOn(fm.contributions) || flagOn(fm.contributors) ? true : undefined,
        hasRequirements: flagOn(fm.requirements) ? true : undefined,
        hasFollowUp:
          flagOn(fm.follow_up_training) || flagOn(fm.follow_up) ? true : undefined,
        hasNotebook: flagOn(fm.notebook) ? true : undefined,
        hasZenodo: fm.zenodo_link ? true : undefined,
        funding: Array.isArray(fm.contributions?.funding)
          ? fm.contributions.funding.map(String)
          : undefined,
        link: hasTutorial ? `${baseRel}/tutorial.html` : `${baseRel}/slides.html`,
        absLink: hasTutorial
          ? `/training-material${baseRel}/tutorial.html`
          : `/training-material${baseRel}/slides.html`,
        slidesLink: hasSlides ? `/training-material${baseRel}/slides.html` : undefined,
        plainLink: hasSlides ? `/training-material${baseRel}/slides-plain.html` : undefined,
        faqLink: fs.existsSync(path.join(lessonDir, 'faqs', 'index.md'))
          ? `/training-material${baseRel}/faqs/`
          : undefined,
        recordingsLink: hasTutorial && (fm.recordings?.length || fm.slide_recordings?.length)
          ? `/training-material${baseRel}/recordings/`
          : undefined,
        workflowLinks: wfNames?.length
          ? wfNames.map((w) => `/training-material${baseRel}/workflows/${w}`)
          : undefined,
      }
      list.push(lite)
      // Recording dates for the yearly aggregates (not exported per lite).
      if (hasTutorial) {
        const recDates: string[] = []
        const recLists = [fm.recordings, fm.slide_recordings]
        for (const rl of recLists) {
          if (!Array.isArray(rl)) continue
          for (const r of rl) {
            const ds = r?.date ? dateStr(r.date) : ''
            if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) recDates.push(ds)
          }
        }
        if (recDates.length) recordingDatesByTutorial.set(`${topicName}/${slug}`, recDates)
      }
      // Supported servers: tool ids from {% tool %} tags in the
      // tutorial (Jekyll marks only hands-on pages' content, L954)
      // plus workflow tool ids, intersected with the inventory in
      // calculateSupportedServers. Jekyll only computes this for
      // use/basics topics (L964). Tutorials with no tools are left
      // out; consumers fall back to the flat servers list, which is
      // also Ruby's empty-tools result (the UseGalaxy servers).
      if (serverInventory && ['use', 'basics'].includes(String(data.topics[topicName]?.type || ''))) {
        const toolIds = new Set<string>()
        if (hasTutorial) {
          try {
            const content = fs.readFileSync(tutorialFile, 'utf8')
            for (const m of content.matchAll(/{%-?\s*tool\s+\[[^\]]*\]\(([^)]*)\)\s*-?%}/g)) {
              const id = m[1].trim()
              if (id) toolIds.add(id)
            }
          } catch {}
        }
        let wfFiles: string[] = []
        try {
          wfFiles = fs
            .readdirSync(path.join(lessonDir, 'workflows'))
            .filter((f) => f.endsWith('.ga'))
            .sort()
        } catch {}
        for (const wf of wfFiles) {
          try {
            extractWorkflowToolIds(
              JSON.parse(fs.readFileSync(path.join(lessonDir, 'workflows', wf), 'utf8')),
              toolIds,
            )
          } catch {}
        }
        if (toolIds.size) {
          const calc = calculateSupportedServers(
            serverInventory,
            [...toolIds].sort(),
            usegalaxyServers,
            usegalaxyUrls,
          )
          if (calc) {
            if (hasTutorial) {
              data.supportedServersByPath[`topics/${topicName}/tutorials/${slug}/tutorial.md`] = calc
            }
            if (hasSlides) {
              data.supportedServersByPath[`topics/${topicName}/tutorials/${slug}/slides.html`] = calc
            }
          }
        }
      }
      // index tutorials by contributor (authorship + contributors)
      const ids = new Set<string>()
      const collect = (v: any) => {
        if (Array.isArray(v)) {
          for (const x of v) {
            const id = typeof x === 'string' ? x : x?.userid || x?.id
            if (id) ids.add(String(id))
          }
        }
      }
      collect(fm.contributions?.authorship)
      collect(fm.contributors)
      for (const id of ids) {
        const canonical =
          data.contributors[id] || data.contributors[Object.keys(data.contributors).find((k) => k.toLowerCase() === id.toLowerCase()) || '']
        const key = canonical ? canonical.id : id
        ;(data.byContributor[key] ||= []).push({
          title: lite.title,
          link: lite.absLink,
          topic: topicName,
        })
      }
    }
    // Jekyll orders materials by [priority, title] within a subtopic.
    list.sort(
      (a, b) => (a.priority ?? 999) - (b.priority ?? 999) || a.title.localeCompare(b.title),
    )
    data.tutorialsByTopic[topicName] = list
  }

  // global bibliography, mirroring _plugins/gtn/scholar.rb discover_bib
  for (const base of ['topics', 'faqs', 'learning-pathways', 'news']) {
    for (const f of walk(path.join(root, base), '.bib')) parseBibFile(f, data.bib)
  }

  // news posts (newest first)
  const newsDir = path.join(root, 'news', '_posts')
  const newsItems: NewsItem[] = []
  for (const file of walk(newsDir, '.md')) {
    const base = path.basename(file)
    const dm = base.match(/^(\d{4}-\d{2}-\d{2})-/)
    if (!dm) continue
    const parsed = parseFrontmatter(fs.readFileSync(file, 'utf8'))
    const fm = parsed.fm
    if (fm.draft === true || fm.draft === 'true') continue
    const firstPara = parsed.body
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .find((p) => p && !p.startsWith('#') && !p.startsWith('!') && !p.startsWith('<'))
    const excerpt = firstPara
      ? stripHtml(firstPara.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]/g, '')).slice(0, 220)
      : undefined
    const tags: string[] = Array.isArray(fm.tags) ? fm.tags.map(String) : []
    let cover: string
    let coverAlt: string
    if (fm.cover) {
      cover = String(fm.cover)
      coverAlt = fm.coveralt ? String(fm.coveralt) : ''
    } else if (tags.includes('cofest')) {
      cover = '/assets/images/cofest.png'
      coverAlt = "CoFest logo with two generic people shapes conversing next to the GTN logo and text 'gtn cofest'"
    } else if (tags.includes('galaxy')) {
      cover = '/assets/images/GalaxyNews.png'
      coverAlt = "Galaxy News logo on dark blue background with Galaxy logo and words 'Galaxy News'"
    } else if (tags.includes('gat')) {
      cover = '/assets/images/gat.png'
      coverAlt = "GTN Logo on a spiral galaxy background with text 'galaxy admin training'"
    } else {
      cover = '/assets/images/GTNLogo1000.png'
      coverAlt = 'GTN logo with a multi-coloured star and the words Galaxy Training Network'
    }
    if (!/^https?:\/\//.test(cover)) {
      cover = '/training-material/' + cover.replace(/^\.?\//, '')
      if (!cover.startsWith('http')) data.fundAssets.push(cover.slice('/training-material/'.length))
    }
    pushMaterial(fm, 'news', {
      title: String(fm.title || base.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')),
      link: `/training-material/news/_posts/${base.replace(/\.md$/, '.html')}`,
      date: dm[1],
    })
    newsItems.push({
      title: String(fm.title || base.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')),
      date: dm[1],
      url: `/news/_posts/${base.replace(/\.md$/, '.html')}`,
      excerpt,
      cover,
      coverAlt,
      tags,
      authors: Array.isArray(fm.contributions?.authorship)
        ? fm.contributions.authorship.map((x: any) => String(typeof x === 'object' ? x?.userid ?? x?.id ?? '' : x)).filter(Boolean)
        : undefined,
      // News posts flag external content with `external: true` + `link:`;
      // events use a URL string. Never propagate the boolean as a URL.
      external:
        typeof fm.external === 'string' && /^https?:\/\//.test(fm.external)
          ? fm.external
          : (fm.external === true || fm.external === 'true') && typeof fm.link === 'string'
            ? fm.link
            : undefined,
    })
  }
  newsItems.sort((a, b) => b.date.localeCompare(a.date))
  data.news = newsItems.slice(0, 8)
  data.newsAll = newsItems

  // events (all; homepage + events index group by state client-side)
  const today = new Date().toISOString().slice(0, 10)
  const eventItems: EventItem[] = []
  for (const file of walk(path.join(root, 'events'), '.md')) {
    const fm = readFm(file)
    const layout = String(fm.layout || '')
    if (!layout.startsWith('event')) continue
    if (fm.draft === true || fm.draft === 'true') continue
    if (!fm.date_start) continue
    const rel = path.relative(root, file)
    const locRaw = fm.location ?? fm.event_location
    // format_location_simple order: name, address, city, region,
    // country, postcode (city/country were being dropped).
    const location =
      typeof locRaw === 'string'
        ? locRaw
        : locRaw && typeof locRaw === 'object'
          ? [locRaw.name, locRaw.address, locRaw.city, locRaw.region, locRaw.country, locRaw.postcode]
              .filter(Boolean)
              .join(', ') || undefined
          : undefined
    // Program tutorial refs ("topic/slug"), mirroring
    // get_upcoming_events (_plugins/gtn.rb L718-724): flatten
    // program[].tutorials[], drop `type: custom` entries, map to
    // "<topic>/<name>", sort+uniq. Malformed shapes are skipped.
    let evTopics: string[] | undefined
    let evTutorialSlugs: string[] | undefined
    let evTutorialRefs: string[] | undefined
    if (Array.isArray(fm.program)) {
      const refs = new Set<string>()
      for (const section of fm.program) {
        if (!section || typeof section !== 'object' || !Array.isArray(section.tutorials)) continue
        for (const x of section.tutorials) {
          if (!x || typeof x !== 'object' || x.type === 'custom') continue
          const tName = typeof x.name === 'string' ? x.name.trim() : ''
          const tTopic = typeof x.topic === 'string' ? x.topic.trim() : ''
          if (!/^[\w-]+$/.test(tName) || !/^[\w-]+$/.test(tTopic)) continue
          refs.add(`${tTopic}/${tName}`)
        }
      }
      if (refs.size) {
        evTutorialRefs = [...refs].sort()
        evTopics = [...new Set(evTutorialRefs.map((r) => r.split('/')[0]))]
        evTutorialSlugs = [...new Set(evTutorialRefs.map((r) => r.split('/')[1]))]
      }
    }
    pushMaterial(fm, 'events', {
      title: String(fm.title || path.basename(file)),
      link: `/training-material/${path.relative(root, file).replace(/\.md$/, '.html')}`,
      date: dateStr(fm.date_start),
    })
    eventItems.push({
      title: String(fm.title || path.basename(file)),
      dateStart: dateStr(fm.date_start),
      dateEnd: fm.date_end ? dateStr(fm.date_end) : undefined,
      location,
      external:
        typeof fm.external === 'string' && /^https?:\/\//.test(fm.external)
          ? fm.external
          : undefined,
      url: '/' + rel.replace(/\.md$/, '.html'),
      description: fm.description
        ? stripHtml(String(fm.description)).slice(0, 240)
        : undefined,
      tags: Array.isArray(fm.tags) ? fm.tags.map(String) : undefined,
      topics: evTopics,
      tutorialSlugs: evTutorialSlugs,
      tutorialRefs: evTutorialRefs,
    })
  }
  eventItems.sort((a, b) => a.dateStart.localeCompare(b.dateStart))
  data.eventsAll = eventItems
  // Index events by referenced tutorial for the
  // upcoming-events-on-a-tutorial consumer (get_upcoming_events_for_this).
  // Only events with program tutorial refs are included.
  for (const e of eventItems) {
    if (!e.tutorialRefs?.length) continue
    const summary: EventSummaryLite = { title: e.title, url: e.url, dateStart: e.dateStart }
    for (const ref of e.tutorialRefs) {
      ;(data.eventsForTutorial[ref] ||= []).push(summary)
    }
  }
  data.events = eventItems.filter((e) => (e.dateEnd || e.dateStart) >= today).slice(0, 5)

  // supported Galaxy servers (nav dropdown)
  try {
    const gs = parseYaml(fs.readFileSync(path.join(root, 'metadata/galaxy-servers.yaml'), 'utf8')) as any
    if (Array.isArray(gs?.galaxies)) {
      data.servers = gs.galaxies
        .filter((g: any) => g?.name && g?.url)
        .map((g: any) => ({ name: String(g.name), url: String(g.url) }))
    }
  } catch {}

  // learning pathways
  const pathwayBoards: { id: string; title: string; name: string }[] = []
  for (const file of walk(path.join(root, 'learning-pathways'), '.md')) {
    const fm = readFm(file)
    if (String(fm.layout || '') !== 'learning-pathway') continue
    pushMaterial(fm, 'pathways', {
      title: String(fm.title || path.basename(file)),
      link: `/training-material/learning-pathways/${path.basename(file).replace(/\.md$/, '.html')}`,
    })
    for (const b of Array.isArray(fm.editorial_board) ? fm.editorial_board : []) {
      pathwayBoards.push({
        id: canonId(b),
        title: String(fm.title || path.basename(file)),
        name: path.basename(file).replace(/\.md$/, ''),
      })
    }
    const coverRaw = fm['cover-image'] ? String(fm['cover-image']) : '/assets/images/GTNLogo1000.png'
    if (!/^https?:\/\//.test(coverRaw)) {
      data.fundAssets.push(coverRaw.replace(/^\//, ''))
    }
    data.pathways.push({
      name: path.basename(file).replace(/\.md$/, ''),
      title: String(fm.title || path.basename(file)),
      type: fm.type ? String(fm.type) : undefined,
      priority: typeof fm.priority === 'number' ? fm.priority : undefined,
      description: fm.description ? stripHtml(String(fm.description)) : undefined,
      tags: Array.isArray(fm.tags) ? fm.tags.map(String) : undefined,
      cover: /^https?:\/\//.test(coverRaw) ? coverRaw : '/training-material/' + coverRaw.replace(/^\//, ''),
      topics: Array.isArray(fm.topics) ? fm.topics.map(String) : undefined,
      coverAlt: fm['cover-image-alt']
        ? String(fm['cover-image-alt'])
        : 'GTN logo with a multi-coloured star and the words Galaxy Training Network',
      draft: fm.draft === true || fm.draft === 'true',
    })
  }
  data.pathways.sort(
    (a, b) => (a.priority ?? 999) - (b.priority ?? 999) || a.title.localeCompare(b.title),
  )

  // funders (grants + organisations) with avatar resolution mirroring
  // _plugins/gtn.rb fetch_entity_avatar_url. The output shape is the
  // long-standing merged list; each entry now also carries `kind`
  // recording which source file it came from. Joined years are kept
  // aside for the yearly aggregates (grants/organisations are dated
  // by their `joined` field there, as in Jekyll).
  const funderJoinedYear = new Map<string, string>()
  const loadFunders = (file: string, kind: Funder['kind']) => {
    try {
      const y = parseYaml(fs.readFileSync(path.join(root, file), 'utf8')) as any
      if (!y || typeof y !== 'object') return
      for (const [id, e] of Object.entries(y)) {
        if (id === 'an-example') continue
        const ent = e as any
        let avatar: string
        if (ent.avatar) {
          avatar = String(ent.avatar)
          if (avatar.startsWith('/training-material/')) {
            data.fundAssets.push(avatar.slice('/training-material/'.length))
          }
        } else if (ent.github !== false) {
          avatar = `https://avatars.githubusercontent.com/${id}?s=170`
        } else {
          avatar = '/training-material/assets/images/avatar.png'
          data.fundAssets.push('assets/images/avatar.png')
        }
        data.funders.push({
          id,
          name: String(ent.short_name || ent.name || id),
          fullName: ent.name ? String(ent.name) : undefined,
          shortName: ent.short_name ? String(ent.short_name) : undefined,
          url: ent.url ? String(ent.url) : undefined,
          avatar,
          statement: ent.funding_statement ? stripHtml(String(ent.funding_statement)) : undefined,
          fundingStatement: ent.funding_statement ? String(ent.funding_statement) : undefined,
          bio: ent.bio ? String(ent.bio) : undefined,
          joined: ent.joined ? String(ent.joined).slice(0, 7) : undefined,
          github: ent.github !== false,
          ror: ent.ror ? String(ent.ror) : undefined,
          email: ent.email ? String(ent.email) : undefined,
          funderName: ent.funder_name ? String(ent.funder_name) : undefined,
          fundingId: ent.funding_id ? String(ent.funding_id) : undefined,
          fundingIdDisplay: ent.funding_id_display ? String(ent.funding_id_display) : undefined,
          fundingDatabase: ent.funding_database ? String(ent.funding_database) : undefined,
          startDate: ent.start_date ? String(ent.start_date) : undefined,
          endDate: ent.end_date ? String(ent.end_date) : undefined,
          halloffame: ent['gtn-halloffame'] !== 'no',
          hasPage:
            ent['gtn-halloffame'] !== 'no' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id),
          kind,
        })
        const jy = ent.joined ? String(ent.joined).slice(0, 4) : ''
        if (/^\d{4}$/.test(jy)) funderJoinedYear.set(id, jy)
      }
    } catch {}
  }
  loadFunders('GRANTS.yaml', 'grant')
  loadFunders('ORGANISATIONS.yaml', 'organisation')
  // Members/former members per org/grant, inverting persons'
  // affiliations like _plugins/gtn.rb (site.data augmentation).
  {
    const byId = new Map(data.funders.map((f) => [f.id, f] as const))
    for (const c of Object.values(data.contributors)) {
      for (const a of c.affiliations || []) {
        const f = byId.get(a)
        if (f) (f.members ||= []).push(c.id)
      }
      for (const a of c.formerAffiliations || []) {
        const f = byId.get(a)
        if (f) (f.formerMembers ||= []).push(c.id)
      }
    }
  }

  // by-tag synthetic topics + tag-based metadata topics (mirrors
  // _plugins/by-tag-pages.rb and synthetic tag_based topics)
  const allTutorials: TutorialLite[] = Object.values(data.tutorialsByTopic).flat()
  const allTags = new Set<string>()
  for (const t of allTutorials) for (const tag of t.tags || []) allTags.add(tag)
  // list_all_tags also includes topic names, so e.g. tags/contributing/
  // lists the contributing topic's materials (filter_by_tag fallback).
  // News/pathway/standalone-faq tags get no page upstream (verified:
  // old tags/event/, tags/cofest/, tags/ai/ all 404).
  for (const name of Object.keys(data.topics)) allTags.add(name)
  for (const tag of allTags) {
    const name = `by_tag_${tag}`
    // Topic-name tags inherit the real topic's title/summary (old
    // tags/contributing/ titles as the contributing topic page).
    const realTopic = data.topics[tag]
    data.topics[name] = {
      name,
      title: realTopic?.title || tag,
      summary: realTopic?.summary || `Tutorials covering ${tag}`,
      type: 'use',
      tag_based: true,
      hidden: true,
      subtopics: [],
    }
    // filter_by_tag: materials in the topic OR carrying the tag, by priority.
    const inTopic = data.tutorialsByTopic[tag] || []
    const merged = [
      ...inTopic,
      ...allTutorials.filter((t) => (t.tags || []).includes(tag) && !inTopic.includes(t)),
    ]
    data.tutorialsByTopic[name] = merged.sort(
      (a, b) =>
        (a.priority ?? 999) - (b.priority ?? 999) || a.title.localeCompare(b.title),
    )
  }
  for (const topic of Object.values(data.topics)) {
    if (topic.tag_based && !topic.name.startsWith('by_tag_')) {
      data.tutorialsByTopic[topic.name] = allTutorials.filter((t) =>
        (t.tags || []).includes(topic.name),
      )
    }
  }

  // tag colours (mirrors _plugins/colour-tags.rb)
  const tagSet = new Set<string>([...allTags])
  for (const n of data.newsAll) for (const t of n.tags || []) tagSet.add(t)
  for (const p of data.pathways) for (const t of p.tags || []) tagSet.add(t)
  for (const tag of tagSet) data.tagColors[tag] = colourTagHex(tag)

  const gitHist = gitHistory(root)
  data.gitDates = gitHist.dates
  const feedbackByPath = loadFeedbackByPath(root)
  data.ratingsByPath = feedbackByPath.ratingsByPath
  data.feedbackResponsesByPath = feedbackByPath.feedbackResponsesByPath

  // Per-topic materials-by-year aggregates, mirroring
  // _all_date_sorted_resources + list/count_topic_materials_yearly in
  // _plugins/jekyll-topic-filter.rb (L1300-1422, L1581-1615) and the
  // bucket list in _layouts/community.html L13. File-backed buckets
  // are keyed by gitDates pub year (Jekyll's PublicationTimes); years
  // are clamped to 2015..current (Jekyll fills 2015..today, future
  // dated items excluded) and stored sparsely. Recordings are dated
  // by their recording date and contributors/grants/organisations by
  // their `joined` year, as in Jekyll. Workflows (.ga files are not
  // in the md/html gitDates index) use their tutorial's pub year.
  // Attribution mirrors Jekyll's tag plumbing: own-topic tutorials /
  // slides / recordings / workflows, events+news+pathways by tag
  // (pathways also by their topics list), faqs under the topic,
  // contributors+funders via the topic's tutorial authorship/funding.
  {
    const buckets = [
      'news',
      'events',
      'learning-pathways',
      'tutorials',
      'slides',
      'recordings',
      'faqs',
      'workflows',
      'grants',
      'organisations',
      'contributors',
    ] as const
    const maxYear = new Date().getFullYear()
    const yearOf = (rel: string): string | null => {
      const pub = data.gitDates[rel]?.pub || ''
      const m = pub.match(/^(\d{4})/)
      if (!m) return null
      const y = Number(m[1])
      if (y > maxYear) return null
      return String(Math.max(2015, y))
    }
    const yearOfDate = (d: string): string | null => {
      const m = String(d || '').match(/^(\d{4})/)
      if (!m) return null
      const y = Number(m[1])
      if (y > maxYear) return null
      return String(Math.max(2015, y))
    }
    for (const topic of Object.values(data.topics)) {
      if (topic.hidden) continue
      const topicName = topic.name
      const counts = new Map<string, Map<string, number>>()
      const bump = (bucket: string, year: string | null) => {
        if (!year) return
        let byYear = counts.get(bucket)
        if (!byYear) counts.set(bucket, (byYear = new Map()))
        byYear.set(year, (byYear.get(year) || 0) + 1)
      }
      // Tutorials of this topic (deduped by link for tag-based lists).
      const lites: TutorialLite[] = []
      {
        const seen = new Set<string>()
        for (const lite of data.tutorialsByTopic[topicName] || []) {
          if (seen.has(lite.link)) continue
          seen.add(lite.link)
          lites.push(lite)
        }
      }
      const fundingIds = new Set<string>()
      for (const lite of lites) {
        for (const f of lite.funding || []) fundingIds.add(f)
        const tutRel = `topics/${lite.topic}/tutorials/${lite.slug}/tutorial.md`
        const slidesRel = `topics/${lite.topic}/tutorials/${lite.slug}/slides.html`
        const tutYear = yearOf(tutRel)
        if (lite.handsOn) bump('tutorials', tutYear)
        if (lite.slides) bump('slides', yearOf(slidesRel) || tutYear)
        if (lite.workflows?.length) {
          const wfYear = tutYear || yearOf(slidesRel)
          if (wfYear) {
            let byYear = counts.get('workflows')
            if (!byYear) counts.set('workflows', (byYear = new Map()))
            byYear.set(wfYear, (byYear.get(wfYear) || 0) + lite.workflows.length)
          }
        }
        for (const ds of recordingDatesByTutorial.get(`${lite.topic}/${lite.slug}`) || []) {
          bump('recordings', yearOfDate(ds))
        }
      }
      // Contributors of this topic's tutorials, by joined year.
      {
        const ids = new Set<string>()
        for (const [cid, entries] of Object.entries(data.byContributor)) {
          if (entries.some((e) => e.topic === topicName)) ids.add(cid)
        }
        for (const cid of ids) {
          const c = data.contributors[cid]
          if (c?.joined) bump('contributors', yearOfDate(c.joined))
        }
      }
      // Grants/organisations funding this topic's tutorials.
      for (const f of data.funders) {
        if (!fundingIds.has(f.id)) continue
        bump(f.kind === 'grant' ? 'grants' : 'organisations', funderJoinedYear.get(f.id) ? yearOfDate(funderJoinedYear.get(f.id)!) : null)
      }
      // News + events carry the topic as a tag (Jekyll bucket tags).
      for (const n of data.newsAll) {
        if (!(n.tags || []).includes(topicName)) continue
        const rel = n.url.replace(/^\//, '').replace(/\.html$/, '.md')
        bump('news', yearOf(rel) || yearOfDate(n.date))
      }
      for (const e of data.eventsAll) {
        if (!(e.tags || []).includes(topicName)) continue
        const rel = e.url.replace(/^\//, '').replace(/\.html$/, '.md')
        bump('events', yearOf(rel) || yearOfDate(e.dateStart))
      }
      // Learning pathways: topics list (authoritative in the scan)
      // or a matching tag (Jekyll bucket tags).
      for (const p of data.pathways) {
        if (p.draft) continue
        if (!(p.topics || []).includes(topicName) && !(p.tags || []).includes(topicName)) continue
        bump('learning-pathways', yearOf(`learning-pathways/${p.name}.md`))
      }
      // FAQs owned by the topic: layout `faq` pages under
      // topics/<topic>/.../faqs/ (and faqs/<topic>/, whose Jekyll
      // bucket tag is likewise the topic name).
      for (const faqRoot of [
        path.join(root, 'topics', topicName),
        path.join(root, 'faqs', topicName),
      ]) {
        for (const file of walk(faqRoot, '.md')) {
          const rel = path.relative(root, file).split(path.sep).join('/')
          if (!rel.includes('/faqs/')) continue
          if (String(readFm(file).layout || '') !== 'faq') continue
          bump('faqs', yearOf(rel))
        }
      }
      if (!counts.size) continue
      const materialsByYear: Record<string, Record<string, number>> = {}
      const cumulativeByYear: Record<string, Record<string, number>> = {}
      for (const bucket of buckets) {
        const byYear = counts.get(bucket)
        if (!byYear?.size) continue
        const years = [...byYear.keys()].sort()
        const sparse: Record<string, number> = {}
        const cumulative: Record<string, number> = {}
        let running = 0
        for (const y of years) {
          sparse[y] = byYear.get(y)!
          running += byYear.get(y)!
          cumulative[y] = running
        }
        materialsByYear[bucket] = sparse
        cumulativeByYear[bucket] = cumulative
      }
      if (Object.keys(materialsByYear).length) {
        topic.materialsByYear = materialsByYear
        topic.cumulativeByYear = cumulativeByYear
      }
    }
  }

  // Homepage hero illustrations are referenced by URL from HomeSections
  // (not bundled imports, so sparse trees without assets/images build);
  // register them for copying into dist.
  for (const a of [
    'assets/images/galaxy-for-scientists.svg',
    'assets/images/galaxy-for-admins.svg',
    'assets/images/galaxy-for-developers.svg',
    'assets/images/galaxy-for-trainers.svg',
  ]) {
    if (!data.fundAssets.includes(a)) data.fundAssets.push(a)
  }

  // "What is a learning pathway?" snippet (image + text), structured
  try {
    const raw = fs.readFileSync(path.join(root, 'faqs/gtn/what-is-a-learning-pathway.md'), 'utf8')
    const body = parseFrontmatter(raw).body.replace(/\{\{\s*site\.baseurl\s*\}\}/g, '/training-material')
    const imgM = body.match(/<img[^>]*\ssrc="([^"]+)"[^>]*>/i)
    const altM = body.match(/<img[^>]*\salt="([^"]*)"/i)
    if (imgM) {
      data.whatIsPathway.img = imgM[1]
      data.whatIsPathway.alt = altM?.[1] || ''
      if (!/^https?:\/\//.test(imgM[1])) {
        data.fundAssets.push(imgM[1].replace(/^\/training-material\//, '').replace(/^\//, ''))
      }
    }
    data.whatIsPathway.text = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  } catch {}

  // Topic-level slide decks (topics/<topic>/slides/*.html,
  // introduction_slides) are slides materials upstream too.
  for (const topicName of Object.keys(data.topics)) {
    const sdir = path.join(root, 'topics', topicName, 'slides')
    let files: string[] = []
    try { files = fs.readdirSync(sdir).filter((n) => n.endsWith('.html')) } catch {}
    for (const fn of files.sort()) {
      const fm = readFm(path.join(sdir, fn))
      if (!['base_slides', 'introduction_slides', 'tutorial_slides'].includes(String(fm.layout || ''))) continue
      pushMaterial(fm, 'slides', {
        title: stripHtml(String(fm.title || fn)),
        link: `/training-material/topics/${topicName}/slides/${fn}`,
        topic: topicName,
      })
    }
  }

  // FAQ materials for contributor pages (layout `faq` under faqs/ or
  // topics/<topic>/.../faqs/), mirroring author-page.rb + the yearly
  // bucket walk above.
  {
    const faqFiles: string[] = []
    for (const f of walk(path.join(root, 'faqs'), '.md')) faqFiles.push(f)
    for (const f of walk(path.join(root, 'topics'), '.md')) {
      if (f.split(path.sep).join('/').includes('/faqs/')) faqFiles.push(f)
    }
    for (const file of faqFiles) {
      const fm = readFm(file)
      if (String(fm.layout || '') !== 'faq') continue
      const rel = path.relative(root, file).split(path.sep).join('/')
      const segs = rel.split('/')
      const topic =
        segs[0] === 'topics' ? segs[1] : segs[0] === 'faqs' && segs.length > 2 ? segs[1] : undefined
      if (only && topic && !only.includes(topic)) continue
      pushMaterial(fm, 'faqs', {
        title: stripHtml(String(fm.title || path.basename(file))),
        link: `/training-material/${rel.replace(/\.md$/, '.html')}`,
        topic: topic && data.topics[topic] ? topic : undefined,
      })
    }
  }

  // Editorial roles: topics whose editorial_board includes the
  // contributor, plus learning pathways likewise (author-page.rb).
  for (const topic of Object.values(data.topics)) {
    for (const b of topic.editorial_board || []) {
      const id = canonId(b)
      if (!id) continue
      const e = cmEntry(id)
      e.editors.push({
        title: topic.title,
        link: `/training-material/topics/${topic.name}/`,
        layout: 'topic',
      })
      e.counts.editors++
    }
  }
  for (const b of pathwayBoards) {
    if (!b.id) continue
    const e = cmEntry(b.id)
    e.editors.push({
      title: b.title,
      link: `/training-material/learning-pathways/${b.name}.html`,
      layout: 'learning-pathway',
    })
    e.counts.editors++
  }

  // Teaching-philosophy stories for the experiences listing page
  // (topics/teaching/tutorials/experiences/tutorial.md gathers
  // site.pages where layout == training_philosophy upstream).
  try {
    const expDir = path.join(root, 'topics', 'teaching', 'tutorials', 'experiences')
    for (const name of fs.readdirSync(expDir).filter((n) => n.endsWith('.md')).sort()) {
      const parsed = parseFrontmatter(fs.readFileSync(path.join(expDir, name), 'utf8'))
      if (String(parsed.fm.layout || '') !== 'training_philosophy') continue
      const username = parsed.fm.username ? String(parsed.fm.username) : ''
      if (!username) continue
      data.philosophyStories.push({
        username,
        link: `/training-material/topics/teaching/tutorials/experiences/${name.replace(/\.md$/, '.html')}`,
        html: storyMdToHtml(parsed.body),
      })
    }
  } catch {}

  const uniqueLinks = new Set<string>()
  for (const list of Object.values(data.tutorialsByTopic)) {
    for (const lite of list) uniqueLinks.add(lite.link)
  }
  const round1 = (n: number) => Math.round(n * 10) / 10
  const joinedTimes = Object.values(data.contributors)
    .map((c) => (c.joined && /^\d{4}-\d{2}(-\d{2})?$/.test(c.joined) ? Date.parse(c.joined.slice(0, 7) + '-01') : NaN))
    .filter((t) => Number.isFinite(t))
  // Prefer the git-based site age (now - earliest commit/root time from
  // the same log pass as gitDates) when available; fall back to the
  // earliest contributor `joined` date, as before.
  const earliestMs = gitHist.earliest ? Date.parse(gitHist.earliest) : NaN
  const years =
    Number.isFinite(earliestMs) && earliestMs < Date.now()
      ? round1((Date.now() - earliestMs) / (365.25 * 24 * 60 * 60 * 1000))
      : joinedTimes.length
        ? round1((Date.now() - Math.min(...joinedTimes)) / (365.25 * 24 * 60 * 60 * 1000))
        : 0
  data.totals = {
    tutorials: uniqueLinks.size,
    topics: Object.values(data.topics).filter((t) => !t.hidden).length,
    contributors: Object.values(data.contributors).filter((c) => c.halloffame).length,
    years,
  }

  cache = data
  return data
}
