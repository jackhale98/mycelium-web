# Mycelium

A fast, accessible web app for reading, linking, capturing and exploring
[org-roam](https://www.orgroam.com/) knowledge bases — straight from a git
repository on GitHub, GitLab or Bitbucket. Static site, deployed to GitHub
Pages, installable on phones.

Successor to the Tauri app [jackhale98/mycelium](https://github.com/jackhale98/mycelium).

> **Status:** preview — see [the plan](docs/PLAN.md). Sign in with GitHub,
> GitLab or Bitbucket (once [set up](docs/setup-git-providers.md)), paste an
> access token, connect Dropbox, OneDrive, SharePoint or a WebDAV server such
> as Nextcloud (once [set up](docs/setup-cloud-storage.md)), open a local
> folder (Chromium desktop), or try the built-in demo vault.

## What it does

- **Read and edit** notes, rendered from org, with a live-preview source
  editor (press <kbd>E</kbd>): markup hides away from the cursor, bullets
  and checkboxes draw as such, and inline maths shows typeset (or switch to
  plain source in Settings). Typing `[[` links to any note — or creates one.
  A formatting bar (above the keyboard on phones) makes headings, TODOs,
  dates, emphasis, lists and checkboxes without typing org markup. On
  phones, tables show drawn, and a tap edits them in a sheet; drawers open
  folded, as in Emacs.
- **Tabs and split view** on wide screens: ⌘/Ctrl-click a link for a new
  tab, Alt-click to open it beside; each pane reads or edits on its own, and
  each vault remembers its layout.
- **Folding, the org way:** in the editor Tab on a heading cycles it (folded,
  its children, everything) and Shift-Tab the whole file (overview, contents,
  show all), as in Emacs; Alt-←/→ promote and demote. Reading, a heading's
  chevron cycles the same way, and the Outline button (or Shift-Tab) folds
  the whole note. `#+STARTUP: overview` or `content` sets how a note opens.
- **Tables, the org way:** Tab, Enter and M-arrows realign and reshape tables
  exactly as `org-table-align` does; on phones, a table sheet edits cells in a
  grid (or one row at a time) and writes the table back aligned.
- **Table formulas (`#+TBLFM`):** sums, averages, prices, times and dates,
  worked out as Emacs does (checked against it). Pick fields instead of typing
  `$2*$3`; formulas follow the rows and columns you move. In the editor, `=…`
  or `:=…` in a field and `C-c C-c` work as in org. Emacs Lisp formulas are
  left as they are.
- **Maths that works first time:** a formula sheet with a palette and a live
  KaTeX preview explains mistakes in plain words; in the editor the formula
  under the cursor is previewed, broken ones are underlined, and `\` offers
  commands.
- **Pictures:** add one from the camera, your photos or a file (paste or drop on
  desktop). It's offered smaller first (2000px, location data removed) to keep
  git and sync light, saved in `images/` and linked from the note.
- **Rich notes:** inline images and attachments (`attachment:` links and
  `#+ATTR_ORG` widths), LaTeX maths, highlighted source blocks, `<<targets>>`,
  `[[file::search]]` links and org-transclusion. Line breaks show as written,
  or join into paragraphs if you prefer.
- **Tasks the org way:** clock in and out with a running-clock bar and a
  clock report, refile and archive subtrees (to `%s_archive`, with org's
  archive properties), habits with their consistency graph (tap it for the
  streak, completion rate and a 4-week view, and to mark today done), and a
  time grid on today's agenda.
- **Rearranging a note:** drag a heading by its grip, with everything under
  it, to another place or level; or tap the grip for arrows. In the editor
  <kbd>Alt ↑/↓</kbd> moves a heading or list item. Sort headings by title,
  state, priority or date.
- **Unlinked references:** notes that mention a note's title or aliases
  without linking it, one tap from becoming a link.
- **Link suggestions:** in the note you're reading or writing, other notes'
  titles and aliases written as plain words are faintly underlined and
  listed under its backlinks: link one (tap it, or <kbd>Ctrl/⌘ .</kbd> in the
  editor), link them all with one Undo, or stop suggesting a note. Select
  words and press <kbd>Ctrl/⌘ .</kbd> (or the Link button) to link them to any
  note, or a new one, keeping your wording; pasting a note's `ROAM_REFS` URL
  offers that note's link instead. Links are plain `[[id:…][words]]`.
- **org-roam's note tools:** rename a note (and the links that used its old
  title), add and remove aliases and refs, edit any property, and extract a
  heading into a note of its own (`org-roam-extract-subtree`), keeping its ID.
- **Headings at a click:** TODO state, priority, tags, SCHEDULED/DEADLINE
  dates through the native date picker, an Effort estimate (typed as
  `1:30`, `45m` or `2h`, written as org writes it), and Turn into habit
  (`:STYLE: habit` and a repeating schedule, as org-habit expects). Click any date to change
  it; from the edit sheet, go to the heading or edit it in source, in any
  file.
- **Capture** (<kbd>⌘/Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd>) with
  org-capture-style templates: a task into the inbox, a note into today's
  daily, a journal entry, or a new note. On Android and desktop Chrome, Mycelium is in the
  share sheet: a shared page arrives as an org link, ready to capture.
- **Quick add in plain language:** "Call Sam tomorrow 3pm #work !A every
  week ~30m" becomes a TODO with its SCHEDULED time and repeater, tags,
  priority and Effort. It reads shorthand and loose dates ("tom", "the
  13th", "11/20", "end of month", "3 days from now", "tomorrow evening",
  "at 3"). It only writes repeaters org itself reads (every day, other
  Friday, 2 weeks, 1st of the month…); for a repeat org can't express
  ("every third Friday", "every weekday") it schedules the next one only
  and says so. What it understood shows as chips
  (tap × to keep words as they are); it works in the agenda's "Add a task…"
  field and any capture template set to read it.
- **Inbox triage and weekly review:** the inbox (a file, `inbox.org` by
  default, or just one heading of a file you already have) is processed one card at a time: done, schedule, state, refile,
  delete (with undo) or later, by tap, swipe or key. The weekly review walks
  the inbox, overdue, the next 7 days, waiting tasks, stuck projects,
  slipped habits and what got done; Home shows when you last did it.
- **Planner (time blocking):** the agenda's Plan view lays timed tasks out
  as blocks, a day at a time or (on a wide screen) a week side by side, with
  early and late hours folded away until you want them; untimed ones wait in
  a tray. Pick a task and a time (or drag it), move and resize blocks, to
  another day too (drag, toolbar or arrow keys), all written back as org
  time ranges with Undo; planned and free time are counted against your
  working hours. A task's `Effort` is its
  whole estimate: longer work is planned in sessions (timestamps in the
  task, one per stretch, which org's agenda shows on their days), with
  "5 h of 12 h" progress and "Plan the rest" to fill free time over the
  coming days. How long a "day" of effort is can match your
  `org-duration-units`.
- **Find things:** command palette (<kbd>⌘K</kbd>), full-text search with
  phrases and snippets, tags, backlinks, dailies, contents for long notes,
  and an agenda (a list, org's week view, stuck projects, a month calendar,
  or a board with a column per TODO state and rows by tag, category or
  note) with org's filters and tag/property match strings. Appointments
  (plain active timestamps in a heading's text) show on their days; drag to
  reschedule or to change state, or use the menus. Rows read as org's do
  (category, `Sched. 2x` or `In 3 d.`, `TODO [#A]` and the heading,
  `:tags:`); tick one to finish it, tap its date to move it, or open it to
  read, tick off and write its notes.
  The notes icon on a task opens what's written under it right there,
  checkboxes and links included. With a mouse, right-click a task or heading
  anywhere for all its details (Shift + right-click for the browser's menu).
  A row's buttons date it (scheduled or deadline, a click for the usual days)
  or delete it, which can be undone.
- **Graph** of the whole vault or the neighbourhood of a note, with a
  random note to wander from.
- **Git, not a sync service.** Edits autosave to the working tree; you review
  diffs (reverting a whole file or just one block of it), write commit
  messages, and pull/push/branch when you choose (auto-commit is opt-in), or
  pull and push in one go with Sync. Pulls never overwrite uncommitted work.
- **Conflicts, settled in the app.** Where both sides changed the same lines,
  each place shows both versions: keep yours, theirs or both, or edit the text
  by hand. A file deleted on one side and changed on the other can be kept or
  deleted. It can wait too: Changes keeps the question until you answer it.
- **Favorites.** Star a note or file to keep it in the menu, on the home page
  and at the top of the jump list. They're saved per vault in this browser, and
  travel to another device in the settings file.
- **Links that keep up.** Backlinks and the graph follow every pull, branch
  switch and change made outside the app. If something looks wrong, Settings →
  Vault → Resync database rebuilds them from your files and lists broken links
  and IDs used twice.
- **Dropbox, OneDrive, SharePoint or WebDAV (Nextcloud…), synced
  automatically:** pick your org-roam folder and edits upload a few seconds
  later; changes from Emacs or another device come in when you open or return
  to the app, and every few minutes while it's open. Edits made while the
  connection is down upload once it's back, and edits on two devices are
  merged line by line
  (overlaps get the same resolver as git). Dropbox and Microsoft are called
  directly from the browser; WebDAV goes through a relay that stores nothing.
- **Reminders** for SCHEDULED and DEADLINE times (repeats included), with a
  task count on the app icon. Optionally they arrive while the app is closed:
  the sync worker sends the next week's reminders, encrypted on your device so
  it can't read them, with no account.
- **Works offline:** after your first visit the app opens with no connection;
  git commits wait for you to push, and cloud edits upload when you're back.
- **Several tabs, one editor:** with a vault open in more than one tab (or the
  installed app and a tab), the one opened last edits it and the others
  follow along read-only, showing its changes as they're saved, until you
  choose "Edit here", so two tabs never overwrite each other's work.
- **Local folders** (Chrome, Edge and friends on desktop): edit an org-roam
  directory in place and commit with your own tools.

## Principles

- **Your files are sacred.** Org files are parsed (with
  [uniorg](https://github.com/rasendubi/uniorg)) only to read them. Every edit
  is a minimal text patch against the original bytes — never a re-serialised
  tree — so indentation, alignment, line endings and syntax we don't understand
  survive untouched. A fidelity suite checks this against real fixtures.
- **org semantics, not approximations.** Per-file `#+TODO:` keywords, planning
  lines, `CLOSED` stamps, all three repeater styles, checkbox cookies,
  `ROAM_ALIASES`, `ROAM_REFS` and `ROAM_EXCLUDE` behave as they do in Emacs.
- **Private by design.** No backend holds your data. Tokens stay on your
  device; the sync worker logs nothing, keeps nothing except the encrypted
  reminders of people who turn on reminders while closed, and is
  self-hostable.
- **Fast and accessible.** Strict CSP, no analytics and no requests beyond the
  git host or storage you connect, self-hosted fonts, keyboard-first
  navigation and WCAG 2.1 AA checks in CI.

## Development

Requires Node 22.23.4+.

```sh
npm install
npm run dev          # http://localhost:4321/mycelium-web/
npm test             # unit + fidelity tests (Vitest)
npm run check        # Astro + Svelte type checks
npm run build && npm run test:e2e   # Playwright end-to-end + axe accessibility
```

Set `SITE_BASE=/` when building for a custom domain.

| Path                                    | What lives there                                                   |
| --------------------------------------- | ------------------------------------------------------------------ |
| `src/lib/org`                           | Pure org logic: parsing, text-patch edits, org-roam extraction     |
| `src/lib/vault`                         | Vault model (backlinks, tags, agenda), layout detection and search |
| `src/lib/git`                           | isomorphic-git repository, org-aware merge, browser workspace      |
| `src/lib/sync`                          | Sync engine for cloud storage (three-way merge, pending uploads)   |
| `src/lib/dropbox`, `onedrive`, `webdav` | Cloud storage clients                                              |
| `src/lib/auth`                          | OAuth sign-in (PKCE) for git hosts and cloud storage               |
| `src/lib/store`                         | Browser storage of vaults, settings and files (IndexedDB)          |
| `worker`                                | Stateless Cloudflare Worker: git CORS proxy, WebDAV relay, OAuth   |
| `src/app`                               | The Svelte app: views, components and the org renderer             |
| `src/pages`                             | Astro pages: landing page and the app shell                        |
| `src/demo/vault`                        | The demo org-roam vault (dated for 2026-10-20, moved to today)     |
| `tests/fixtures`                        | Org files used by the fidelity suite                               |

## Licence

Mycelium is free software under the [GNU General Public License v3.0 or
later](LICENSE). It renders org with [uniorg](https://github.com/rasendubi/uniorg),
which is GPL-3.0-or-later, so the app as a whole is distributed under the same
terms: you may use, study, share and change it, and anything you distribute
that is based on it must stay under the GPL with its source available.

The sync worker in [`worker/`](worker) is a separate program and stays under
the [Apache License 2.0](worker/LICENSE). Bundled third-party components and
their licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Not affiliated with org-roam or the GNU Emacs project.
