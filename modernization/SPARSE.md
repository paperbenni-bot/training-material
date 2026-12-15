# Editing a GTN tutorial locally — without downloading the whole site

The full GTN repository is big: on a maintainer machine the
`topics/` tree alone is ~900 MB, mostly other people's tutorials
and their images. You do not need any of that to work on your
tutorial. Git supports *partial clones* with *sparse checkouts*:
you download only your topic's folder (about 85–130 MB total
tree for a typical topic), preview your page locally with hot
reload, and push your edit back as a normal branch/PR — no
GitHub web editor required, and you see exactly how the page
renders before you commit.

Verified end-to-end on the POC branch (numbers from a real
sparse `introduction` checkout):

| Step | Time / size |
|---|---|
| Download (sparse, your topic only) | ~85–130 MB total tree |
| `bun install --ignore-scripts` | seconds |
| Dev preview to first rendered page | under a minute |
| Optional subset build check | ~30 s |

## Fastest path: the setup helper

From a minimal clone (only root files + the helper checked out):

```bash
git clone --filter=blob:none --no-checkout --sparse <repo-url> galaxy-training
cd galaxy-training
git sparse-checkout set --no-cone '/contribute.ts' '/package.json' '/bun.lock'
git checkout
bun run contribute.ts
```

`bun install` is *not* needed for the helper itself (it runs on Bun
builtins alone, with numbered menus); on a terminal it offers to run
`bun install --ignore-scripts` for you and then upgrades to
`@clack/prompts` menus. (`package.json`/`bun.lock` are included from
the start — they're tiny; the expensive part of a full clone is the
multi-GB git history/blobs, which the partial+sparse clone avoids:
you fetch blobs only for the patterns you select.)

The helper:

- lists topics and tutorials from the git tree (nothing downloaded),
- checks out your selection via sparse patterns (shared site dirs —
  `.vitepress`, `metadata`, `faqs`, `shared`, `_includes`, `_layouts`,
  css/js/fonts — always included; forgetting them is the classic
  manual-setup breakage),
- changes selection later (add/remove topics, shrink back down),
- scaffolds a new tutorial by copying `tutorial-template/` whole
  (you fill in the content; see the guides it prints),
- prints the `GTN_ONLY_TOPIC=…` preview command/URL and offers to
  start the dev server for you (Ctrl-C returns to the menu),
- is scriptable: `--list-topics`, `--list-tutorials <topic>`,
  `--topic <t> --tutorial <s>`, `--add-topic`, `--remove-topic`,
  `--new-tutorial --slug <s>`, `--status`, `--everything --yes`.

The manual recipe below is exactly what it automates.

## What you need

- `git` and [Bun](https://bun.sh) (one-time installs)
- Any text editor
- No Ruby, Jekyll, or bundler — the preview loop is Bun only

## 1. Clone only what you need

```bash
git clone --filter=blob:none --no-checkout --sparse \
  https://github.com/paperbenni-bot/training-material.git gtn-my-topic
cd gtn-my-topic
```

`--filter=blob:none` makes it a partial clone: git fetches file
contents on demand instead of up front. `--no-checkout --sparse`
prepares an empty working tree that you fill in the next step.

(Once the VitePress migration lands upstream, use
`https://github.com/galaxyproject/training-material.git` — the
steps are identical.)

## 2. Check out your topic (and the shared bits the site needs)

```bash
git sparse-checkout set topics/<your-topic> faqs shared _includes \
  _layouts metadata assets/css assets/js assets/fonts .vitepress
git checkout
```

Replace `<your-topic>` with your folder, e.g. `introduction` or
`sequence-analysis`. This downloads just those blobs. `.vitepress`
(the site code) and `metadata` (topic/contributor data the build
reads) are required — everything else is your topic plus the
shared includes/layouts it depends on.

Want the shared image library too? Add `assets/images` to the
list. It's optional: in dev/preview, missing images degrade to
empty placeholders instead of failing the build.

## 3. Install (once)

```bash
bun install --ignore-scripts
```

`--ignore-scripts` skips one optional native add-on (`canvas`)
that needs system graphics headers most people don't have. The
preview loop and subset builds don't use it. (If you happen to
have those headers, plain `bun install` works too — the unused
dependency is being removed.)

## 4. Preview your page while you edit

```bash
GTN_ONLY_TOPIC=<your-topic> bunx vitepress dev . --port 5173 --host 127.0.0.1
```

Then open, for example:
`http://127.0.0.1:5173/training-material/topics/<your-topic>/tutorials/<your-tutorial>/tutorial.html`

- Keep the `/training-material/` prefix — bare paths 404 by design.
- `GTN_ONLY_TOPIC` limits the dev server to your topic, which is
  what keeps startup fast.
- Edit → save → browser reloads automatically. No commit needed
  to preview, and what you see is the real rendered page
  (headers, boxes, workflow links and all) — unlike the GitHub
  web editor, which shows raw markdown.

First search in dev can be slow (the local search index is
large); on localhost it warms up quickly. Everything else works
offline once installed.

## 5. Optional: sanity-check a subset build

```bash
GTN_ONLY_TOPIC=<your-topic> bunx vitepress build .
```

~30 s. Subset/dev builds tolerate files outside your topic
being absent (that's the point of sparse). Only full production
builds are strict about missing assets — and those run in CI,
not on your laptop.

## 6. Work on a second topic later

```bash
git sparse-checkout add topics/<another-topic>
git checkout   # fetches just the new blobs
```

Nothing is re-downloaded except the new folder.

## 7. Contribute the edit back

Normal git flow, same as before:

```bash
git checkout -b my-tutorial-fix
# ...edit, preview (step 4)...
git add topics/<your-topic>
git commit -m "Fix typo in <tutorial>"
git push origin my-tutorial-fix
```

Then open a pull request as usual. (Repository rules in
`AGENTS.md` still apply — e.g. the `assisted-by:` commit trailer
if you used an AI assistant.)

## Troubleshooting

- **Page 404s at `http://127.0.0.1:5173/...`** — you're missing
  the `/training-material/` prefix, or the topic isn't in your
  sparse patterns (step 2/6).
- **Blank page although the server says 200** — dev caches can
  wedge after branch switches. Restart clean:
  ```bash
  # stop the dev server (Ctrl+C), then:
  rm -rf node_modules/.vite .vitepress/cache
  GTN_ONLY_TOPIC=<your-topic> bunx vitepress dev . --port 5173 --host 127.0.0.1
  ```
- **`Module not found` for another topic's image during a build**
  — you're running a full build in a sparse tree. Use the
  `GTN_ONLY_TOPIC=...` subset build (step 5) or add that topic
  (step 6). Full builds are intentionally strict.
- **Title/links look right but pictures are broken icons** —
  `assets/images` isn't in your sparse patterns (step 2).
  Harmless during editing; add it if you need the pictures.

---
*Maintainer notes (build internals, measured numbers, publishing
recipes) live in [RESULTS.md](RESULTS.md).*
