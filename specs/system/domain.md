---
title: "Domain: karpathy.app"
created: 2026-10-01
edited: 2026-12-22
---

# Domain: karpathy.app

As of 2026-10-02 (MVP milestone M4 implemented, deployed to production; milestones in
[functional.md](functional.md#scope)). The canonical glossary for the team is
[`CONTEXT.md`](../../CONTEXT.md); this page restates it with the rules the code enforces and adds the terms the code
uses beyond it.

## Purpose

karpathy.app lets one person read, edit and talk to an AI about their **Markdown notes stored in GitHub repos**, from a
phone, iPad or Mac, in the browser. It brings the Obsidian + Claude Code + wiki-skills setup to devices that have no
terminal. The app keeps no content of its own: the notes stay in git, and Obsidian on other devices syncs through the
same GitHub remote. The motivation is in the [README](../../README.md#problem).

## Vocabulary

| Term | Meaning | In code |
|---|---|---|
| **Vault** | A GitHub repo (optionally a subfolder of it) whose Markdown notes the app works on. *Avoid:* workspace, project, notebook. | `VaultConfig` / `Vault` (`packages/shared`) |
| **Vault root** | The folder inside the repo that the vault starts at; the repo root unless a subfolder was configured. Nothing outside it is visible. | `VaultConfig.root` (`''` = repo root) |
| **Vault structure** | The folders a vault is expected to have under its vault root: `Sources/` and `Wiki/` (required) and `Schema/` (optional, only mentioned in the help). `Input/` is not part of it: it appears when something waits. Only the required ones are checked, and only when a vault is attached; existing vaults are never checked or repaired. Names match case-insensitively (`wiki/` counts as `Wiki/`). | `REQUIRED_FOLDERS` (`preflight.ts`) |
| **Sources** | `Sources/`: the archive of ingested sources (articles, mails, PDFs, clips), not rewritten afterwards. Fetched mail and links no longer land here: they wait in `Input/` and are moved here once ingested ([Ingest](#ingest)). Chat uploads (`Sources/upload-…`) and research source files still land here directly. | |
| **Wiki** | `Wiki/`: the knowledge base the AI maintains from the sources (entities, concepts, topics, syntheses, index, log). | |
| **Schema** | `Schema/`: optional instructions for the AI (e.g. `Schema/CLAUDE.md`, methodology). | |
| **Attach preflight** | The check that runs when a vault is added, before anything is stored or cloned into the vault directory: repo and branch reachable with the GitHub token, vault root exists, required folders present. A vault that fails it was never attached. | `preflight()` |
| **Missing folders** | The required folders absent from the vault root of a repo being attached. The user decides whether to create them. | `409 missing-folders` |
| **Folder placeholder** | An empty `.gitkeep` that makes a created folder exist in git. It is an uncommitted change like any other; nothing is committed for the user. | `Vaults.createFolders` |
| **GitHub token** | The single, server-wide credential for every git operation against GitHub (clone, pull, push, preflight). Set in admin mode › Secrets & keys or, as fallback, the deployment's `github_token` secret (setting `git.github_token`). Never sent to the client in full (last 4 characters only), never given to the AI, never written into a repo. | `GitHubToken`, `config.githubToken` |
| **Token source** | Where the active token comes from: `settings` (set in the app, wins), `secret` (the deployment secret, used while none is set in the app) or `none`. | `SettingsView.githubToken.source` |
| **Token test** | A check of a token, the stored one or one typed but not saved: does GitHub accept it, whose is it, its scopes and expiry, and can it reach each configured vault's repo and branch. Stores nothing. | `TokenTest` |
| **User mode** | The app as used day to day: file tree, note, search, chat, changes, and switching between vaults. The default. *Avoid:* main mode, normal view. | `Shell` (`admin === null`) |
| **Admin mode** | The full-screen view for configuring and watching the installation: six admin sections, no notes or chat. Entered from the sidebar gear, **Manage vaults…** and **Edit vault**; left with **Done**. Holds the vault list and details, the settings, the secret status, the usage and the server charts. Replaced the Vaults and Settings dialogs. Rule of thumb: what applies to every vault, or to the installation, is admin; anything a user does to work (notes, chat, switching vaults) is user mode. *Avoid:* settings dialog, vaults dialog, admin area, configuration mode. | `AdminMode`, route `#admin/<section>`, store `admin` |
| **Admin section** | One page of admin mode: `general`, `vaults`, `secrets` (Secrets & keys), `ai`, `usage`, `server`. A rail entry on wide screens and tablets, a row of the section list on the phone. `#admin` alone is the phone's list (wider screens open `general`); an unknown section falls back to `general`. *Avoid:* tab (the phone has none). | `AdminSection`, `ADMIN_SECTIONS` (`lib/route.ts`) |
| **Role** (planned) | Who someone is to the installation: **User** (works in user mode, switches between the vaults they have access to) or **Admin** (may also enter admin mode). Not enforced: the one bearer token is both. The UI already splits along the line. | — |
| **Secret status** | For one secret the deployment references: its name, the component that uses it, what it is for, whether it is optional and whether a value is set. Computed when the settings are rendered (active gateway's secrets only); never contains the value or a part of it. `github_token` adds where the token in use comes from (`app` or `deployment`) and its last four characters, and reads set whenever either source has one. Shown in Secrets & keys. | `SecretStatus`, `secrets` in `settings.json`, `GET /api/settings/secrets` |
| **Token usage** | The tokens the AI used, summed from the assistant messages stored in opencode's sessions (child sessions included): input, output, reasoning, cache read, cache write, and cost when the provider reports one. Grouped by day (in the deployment's timezone), model and vault. Counts only chats that still exist. Not the context fill (#140), which is the size of one chat's last request. *Avoid:* consumption, context. | `UsageReport`, `usage.ts` |
| **Metrics sample** | One reading of the server taken by the backend every 30 s: CPU %, memory used and total, 1-minute load, disk used and total of the vaults volume and the config volume, opencode up or down. | `MetricsSample`, `metrics.ts` |
| **Metrics history** | The samples of the last 7 days, kept in memory and in `metrics.jsonl` on the config volume so a restart keeps them. Older samples are dropped. Read in three ranges (1 h, 24 h, 7 d), averaged into at most 240 points each. | `metrics.jsonl`, `GET /api/metrics?range=` |
| **Active vault** | The one vault the UI is currently scoped to. | web `store.tsx` |
| **Vault state** | `cloning` → `ready` or `clone-failed`; `ready` ↔ `conflict`. The attach preflight comes before the vault exists, so it is not a state. | `VaultState` |
| **Vault file** | Any file in the vault: a text file (note, HTML page, code file), a media file or a binary file. The file tree, Delete, the Changes list and commits work on vault files. *Avoid:* note (for anything that isn't Markdown), document, item. | `FileEntry`; web store `note` (identifier kept) |
| **Text file** | A vault file the backend reads as text (no NUL byte, valid UTF-8) that is not a media file. Every text file can be edited. Kinds, by name: note, HTML page, code file. *Avoid:* note (for a text file that isn't Markdown). | `fileKind(path, binary)` (web `lib/lang.ts`) |
| **Note** | A text file named `*.md` / `*.markdown` (any case). Only notes get live preview, the properties form, the outline, wikilinks, embeds and the note graph. *Avoid:* Markdown note (just "note"). | `fileKind(…) === 'note'` |
| **HTML page** | A text file named `*.html` / `*.htm`. Two modes: Write (the source, highlighted) and Read (the page rendered in a sandboxed frame: no scripts, forms or remote resources; vault images and stylesheets inlined). | `fileKind(…) === 'html'`; web `HtmlView` |
| **Code file** | Any other text file, incl. `.txt` and `.mdx`. Shown in the editor with the language picked from its name, or as plain text. One view, no modes; its title keeps the extension. | `fileKind(…) === 'code'` |
| **Email** | A vault file named `*.eml` (any case): one mail in MIME format. An email whether its bytes are UTF-8 or not. Shown read-only in one view (subject, header block, body, attachments); the app never edits it, and a local draft of one is dropped. *Avoid:* mail file, message. | `fileKind(…) === 'email'`; web `EmailView`, `lib/email.ts` |
| **Header block** | The top of an opened email: From, To, Cc, Reply-To (each only if present, as `Name <address>`) and the Date. The **subject** is the email's title. | `.email-head` |
| **Body** (email) | What a mail says: its HTML part, rendered inert like an HTML page in Read mode, or, without one, its text part with its line breaks. | `bodyHtml` → `preparePage` |
| **Inline image** | An image part (at most 10 MB) the HTML body names by `src="cid:…"`. Shown in place, not listed as an attachment. | `ParsedEmail.inline` |
| **Attachment** (email) | Every other part of an email, incl. a forwarded mail, an image named only from CSS and one too big to inline. A card with name and size; a tap downloads it. Not a vault file. *Avoid:* attached file (a vault file attached to a note). | `ParsedEmail.attachments` |
| **Language** | The syntax that colors a code file or an HTML page's source, found by file name (extension or a full name like `Dockerfile`). None found → plain text. | `languageFor(path)` (`@codemirror/language-data`) |
| **Media file** | A vault file whose extension is in the media table: an image, video or audio file. Shown, never edited; may be created by an upload or by the AI's media download. The media table decides before the text check, so an `.svg` is a media file although its bytes are text. *Avoid:* attachment, asset, resource. | `mediaKind(path)` → `image` · `video` · `audio` · `null` |
| **Media kind** | `image`, `video` or `audio`, from the extension alone (case-insensitive), never from content sniffing. Decides the HTML element and the Content-Type the backend sends. | `MEDIA` (`packages/shared/src/media.ts`) |
| **Binary file** | A vault file that isn't text and isn't a media file (`.pdf`, `.zip`, …). Shown as a file card. | `FileContent.binary && !mediaKind(path)` |
| **Embed** | Markdown that asks for a file to be shown inside a note: `![[target]]`, `![[target\|300]]` (width in px) or `![alt](path)`. Showing it never changes the note. *Avoid:* attachment (that's the file), inline image, transclusion (embedding a note's text, not built). | web `lib/media.ts` `parseEmbed` |
| **File card** | What shows instead of a player: name, size and **Download**, plus **Open** for a PDF (browser's PDF viewer in a new tab), plus **Load anyway (N MB)** for a media file over the preview limit. Also for missing embeds (marked missing, no buttons) and offline. *Avoid:* placeholder. | web `lib/embed.ts` |
| **Preview limit** | 50 MB. A media file up to this size loads by itself; a bigger one loads only on **Load anyway**. | `MAX_PREVIEW_BYTES` |
| **Raw file** | The bytes of a vault file as stored, with a Content-Type from the media table. `GET /raw` reads one; `POST /raw` creates one by upload. The same path rules as a note. *Avoid:* download (the user action), blob (the browser object). | `GET`/`POST /vaults/:id/raw` |
| **Upload** | The user putting a file from the device into the vault: a photo or a PDF. It creates a new vault file and never overwrites one; the result is an uncommitted change. *Avoid:* import, add file, attach (that's the button). | `POST /vaults/:id/raw?name=&note=` / `&source=`, `Vaults.upload` |
| **Attach button** | The **+** in the editor's toolbar (Write mode) and in the chat composer: **Take photo** and **Choose file**, both ending in an upload. | web `AttachButton` |
| **Drop** | Dragging files from the device onto the note in Write mode; each becomes an upload, embedded at the drop point. | web `Editor` drop handler |
| **Uploadable file** | A file whose extension is `jpg`, `jpeg`, `png`, `gif`, `webp` or `pdf`: what opencode reads as an image or PDF and model providers accept. HEIC, SVG, video and audio are not uploadable. | `UPLOADABLE`, `isUploadable` |
| **Own folder** | A folder that belongs to one page and holds its attachments. A page is in its own folder when the folder carries its name (`Wiki/foo/foo.md`, case-insensitive) or it is the folder's `index.md`; otherwise it is **flat** (`Wiki/foo.md`). | `attachmentFolder` |
| **Move into own folder** | What the app does to a flat page before its first upload from the editor: `Wiki/foo.md` → `Wiki/foo/foo.md` (into an existing `foo/` folder in any case), plus the link rewrite. The only move the app makes. *Avoid:* rename. | `Vaults.moveIntoOwnFolder` |
| **Path-form link** | A link that names a folder on the way to its target (`[[serien/foo]]`, `[Foo](../serien/foo.md)`), as opposed to a **bare link** (`[[foo]]`). A move breaks path-form links to the page in Obsidian, so the app rewrites them; percent-encoded links keep their encoding. | `rewriteLinks` (`packages/shared`) |
| **Note graph** | The vault's notes (`.md` files) as nodes and the links between them as edges: wikilinks, embeds and relative Markdown links, resolved like the editor resolves them; links in code, self links and links to non-notes don't count. Read when the graph dialog opens, never cached. A view only. | `noteLinks` (`packages/shared`), `GET /vaults/:id/graph` |
| **Base** | A fenced ` ```base ` block (or a `.base` file) in Obsidian Bases syntax: filters, a table view and display names. Shown as a live, read-only table of the files it matches; the text is never changed. v1 understands a subset and says "not supported in v1" for the rest. | `apps/backend/src/bases.ts`, web `lib/base.ts`, `POST /vaults/:id/base` |
| **Local graph** | The part of the note graph around the open note: the notes within 1 or 2 links of it, either direction (its links and its backlinks), and the links between them. *Avoid:* neighbourhood graph. | `localGraph` (`apps/web/src/lib/graph.ts`) |
| **Source folder (upload)** | Where a chat message's attachments go: `Sources/upload-YYYY-MM-DD-HHMMSS/` (the device's local time of the first upload, `-2` … if taken), one per message. The AI writes the source page into it when it ingests. | `Vaults.upload` with `source` |
| **Upload name** | The device's file name, cleaned (`<>:"\|?*\#^[]` and control characters → `-`, no leading dot, at most 80 characters), or `photo-YYYYMMDD-HHMMSS.jpg` for a camera photo. A name taken anywhere in the vault (case-insensitive) gets `-2`, `-3` …, so the bare `![[name]]` is unambiguous. | web `uploadName`; server `writeNew` |
| **Photo preparation** | What the browser does to a JPEG or HEIC before upload: at most 2048 px on the long edge, re-encoded as JPEG 0.85, metadata (GPS, camera) dropped. Other formats go as they are. | web `lib/attach.ts` `prepare` |
| **Upload cap / growth warning** | 50 MB per file (413 above); above 10 MB the browser asks first, because the file stays in the git history for good. | `MAX_UPLOAD_BYTES`, `WARN_UPLOAD_BYTES` |
| **Chat attachment** | A vault file sent with a prompt, so the model receives its content (image or PDF), not only its path. Uploaded first; the prompt carries its vault path. Up to 5 per prompt, each at most 20 MB. *Avoid:* attachment for a file in general. | `attachments` in the prompt body; harness file parts |
| **Model input** | What the chat's model reads besides text: images, PDFs, both or neither, from opencode's model list. An attachment the model can't read reaches it only as a note that it couldn't read the file. | `SettingsView.modelInput` |
| **Version (of a file)** | The first 16 hex characters of the SHA-256 of a file's content. Saves, deletes and discards carry the version they started from. | `files.ts` `versionOf` |
| **Chat** | A resumable conversation with the AI, bound to exactly one vault; its reach is that vault's root. *Avoid:* session, thread, conversation. | one opencode session |
| **Last entry (chat)** | The time of the chat's last message (user or AI), shown with date and time in the chat list, which is sorted by it (newest first). While unknown (its fetch failed) the chat's updated time stands in; a rename doesn't change it. | `ChatSummary.lastEntryAt` |
| **Context window** | The most tokens the chat's model takes in one request: opencode's `limit.context` of the model, from the provider config, never from a table in the app. May be unknown. | `ContextUsage.limit` |
| **Context used** | The tokens of the chat's **last AI reply** (input + output + reasoning + cache read + cache write): what the next request starts from. Measured against the window of the model that reply ran with. | `ContextUsage.used` |
| **Context usage** | *used / window* of a chat, e.g. `3,560 / 16,384`; only *used* when the window is unknown. Levels: normal < 70 % ≤ warning < 90 % ≤ critical. | `ContextUsage`; web `ContextMeter` |
| **Compaction** | opencode summarizing a long chat to free its context; the next reply's context used drops, and the meter's tooltip says so. | opencode |
| **Turn** | One user message of a chat and the AI's reply to it. A chat's turn count is its number of user messages (a queued prompt sent while a turn ends counts for the next turn). | `messages.filter(m => m.role === 'user').length` |
| **Preliminary title** | A chat's first title: its first prompt (or the first attachment's name), set when the prompt is sent. | `titleFromFirstPrompt` |
| **Title model** | The model that writes chat titles (#148). Unset in the settings (`ai.title_model`) it is the chat model in effect, an admin override of the chat model included; an admin may set another model of `ai.gateway` in admin mode › AI (stored as `titleModelOverride` only while it differs from the default). | `ai.title_model`, `Settings.titleModel` |
| **Generated title** | The title the title model writes when turn 2 ends, from what has been discussed (short, in the chat's language); it replaces the preliminary title. Never an error: a failing or slow title model leaves the title as it is. | `ChatTitles.afterTurn` |
| **Drift check** | When turn 10, 20, 30, … ends: the title model titles the last ten turns afresh; the chat drifted unless at least half of the fresh title's significant words (4+ letters, first four compared) are in the current one. A word-overlap rule in code, not a question to the model: small models answered "keep" even after a complete change of topic. | `ChatTitles.afterTurn`, `sameTopic` |
| **Title suggestion** | The fresh title of a drift check, kept per chat until the user answers: **Rename** (it becomes the title) or **Keep** (it is dropped); the next drift check replaces it. Shown as a bar above the composer; survives a reload and shows on every device. | `ChatSummary.titleSuggestion`, `ConfigData.titleSuggestions` |
| **Turn** | One user prompt in a chat plus everything the AI reads and changes in response. States `idle`, `queued` (waiting for its chat's turn or for a sync), `running`. One per chat; the chats of a vault run side by side (#174). A running chat may have more prompts queued; it stays `running` until its turn ends. | `TurnState` |
| **Queued prompt** | A prompt waiting in the vault's turn queue, with its own id (#155): sent while its chat's turn ran (type ahead), or waiting for a sync. **Send now** moves it to the front of its chat and interrupts the chat's turn. Shown as a queued bubble; taken back by Edit or ✕ (`DELETE …/queue/:promptId`) or by Stop (all of the chat's), which return its text and files. At most 10 per chat. Never given to a running turn. *Avoid:* pending message (the pending bubble is the prompt that already left the queue). | `QueuedPrompt`, `ChatDetail.queued`, `ReturnedPrompt` |
| **Prompt (body)** | What the web app posts to start a turn: `{ text, attachments?, openPage?, tabId?, timeZone?, locale? }`. `tabId`, `timeZone` and `locale` are the sending tab's id and the [user time zone](#vocabulary); they are queued with the turn, so a queued turn still knows its answering tab and its zone. | `promptBody` (`app.ts`) |
| **Vault event stream** | The never-ending NDJSON stream a browser keeps open while it shows a vault: `status`, `files-changed`, the agents move, and the browser calls (`browser-call`, `browser-call-done`). On connect it sends the current status, the last agents move and the still pending browser calls before the live events, so a reload or a PWA back in the foreground still answers. | `GET /vaults/:id/events`, `VaultEvent` |
| **Consulted file / changed file / opened note** | The three tool-chip kinds of a turn: files the AI read (read tools), wrote (edit/write/patch tools), or asked the app to show (`open_note`). An opened note is neither consulted nor changed: opening reads and writes nothing. A fourth chip kind belongs to browser tools: `ToolCall.browser` with the call id, showing a waiting state while the call is pending. | `ToolCall.writes`, `ToolCall.opens`, `ToolCall.browser` |
| **Open page** | The file the user has open in the note pane when a prompt is sent: vault-root-relative path, view mode (`read` / `write`) and whether it has unsaved edits; none while nothing is open. A snapshot per chat, replaced by every prompt; it is not updated mid-turn. | `OpenPage` (shared), `<vaults>/.open-page/<chatId>.json` |
| **Page request** | One call of the AI's `current_page` tool: answers with the open page of the chat's latest prompt (re-checked against the vault), or that nothing is open. Reads and changes nothing in the vault; not a consulted or changed file. | `current_page` tool |
| **Open request** | One call of the AI's `open_note` tool. It succeeds only for a file the file tree lists inside the chat's vault root; otherwise it fails as a tool error the AI sees, and nothing opens. Only `open_note`: a link offer is not an open request, because it never opens anything by itself. | `open_note` tool |
| **Browser tool** | A tool the AI calls in opencode whose answer comes from the user's browser while the call waits. Today only `user_location` (local time is not one: see *Local time*). Read-only for the vault: it never writes a file. *Avoid:* client tool, frontend tool, device service. | `BROWSER_TOOLS` (shared, harness), `browserTools` (web) |
| **Browser call** | One running call of a browser tool: chat, call id (opencode's `callID`), tool, input, the answering tab, its deadline. Pending until the tab answers, the deadline passes (90 s) or the turn ends (abort included). Announced on the vault event stream (`browser-call`, then `browser-call-done`). | `BrowserCall`, `browser-calls.ts` |
| **Answering tab** | The browser tab that sent the turn's prompt, named by a random **tab id** it keeps in `sessionStorage` (survives a reload, not a new tab; a duplicated tab copies it, and then the first answer wins). Only it answers that turn's browser calls. *Avoid:* client, device (a device can have several tabs). | `tabId` (prompt body, `browser-call` event, `BrowserCall`) |
| **Browser call result** | What the tab answers: a tool-specific object, validated by that tool's schema, or `unavailable` with a reason (`denied`, `no-position`, `unsupported`). Becomes the text the model reads. | `BrowserCallResult` |
| **User time zone** | The IANA time zone and locale of the tab that sent the prompt, captured when it is sent and kept with the turn (also a queued one). | `timeZone`, `locale` (prompt body) |
| **Local time** | The current date, time, weekday and UTC offset in the user time zone, computed on the server from the server clock when the turn is sent to opencode, and given to the model as a hidden line with every prompt (no tool). Needs no answer from the browser, so it works with the phone locked and for a queued turn. Without a user time zone: the deployment's `timezone` setting. | `localTimeLine` (harness), synthetic text part |
| **User location** | The answering device's position from the Geolocation API (high accuracy), as precise as the device reports it, with accuracy in meters and the age of the fix. No place name. | `user_location` tool |
| **Vision model** | The model that looks at images for the chat model (`ai.vision_model`, on the gateway its prefix names), reached through the `look_at_image` tool. Selectable in admin mode › AI (#148), but only a model of the deployment's vision gateway (same base URL and key): the override is stored as `visionModelOverride` while it differs from the default and reaches the tool as `/vaults/.vision.json`. A vision model on another gateway is a settings change. | `ai.vision_model`, `Settings.visionModel`, `VISION_*` |
| **Suggestion / ghost text** | One short prompt the AI proposes as the user's next message: the latest completed `suggest_next` call after the last user message, shown greyed out in the empty composer while no turn runs. Not a tool chip. **Accepting** it (Tab, or a tap on the button) copies it into the composer; only Enter sends. Derived from the chat history, so it survives a reload. | `ToolCall.suggestion`, `nextSuggestion` |
| **Live event vs. history** | Live events arrive on the chat stream while a turn runs; history is the stored chat loaded on reload or when a chat is opened. Only a live open request moves the UI; history shows the chip and moves nothing. | `ChatEvent` vs. `api.chat` |
| **AI-touched** | The set of paths the AI changed since the last commit. A commit that includes one of them gets the `Co-authored-by: karpathy.app agent` trailer. When a pull turns unpushed commits back into uncommitted changes, the files of those carrying the trailer join the set again. | `config.aiTouched`; `PullResult.aiPaths` |
| **Edit stamp** | The time the app last saw the AI (**AI stamp**) or a person (**human stamp**) write a file. Per vault and path in the backend config; survives commits and restarts, unlike the AI-touched set. | `config.editStamps` |
| **Last modified (of a vault file)** | Uncommitted: its server-side write time (mtime). Otherwise: the commit time (committer date) of the last commit that changed it. Never the clone's mtime of a committed file. | `FileEntry.modified` |
| **Last modified by AI / by human** | AI: the file's AI stamp. Human: the newer of its human stamp and the last commit that changed it **without** the AI trailer (Obsidian and GitHub edits count as human). No value → no date. | `FileEntry.ai`, `FileEntry.human` |
| **Uncommitted change** | A file that differs from its last commit, whether the user or the AI changed it; both are pooled. *Avoid:* draft, pending edit, dirty file. | `Change` |
| **Unsaved change** | An edit held only in the editor (and in a local draft) that hasn't been written to the vault yet. | web `drafts.ts` |
| **Draft** | The local browser copy of an unsaved change (`{base, text}`), kept until the server has the text. Internal term; to the user it's still an unsaved change. | localStorage `karpathy.draft:*` |
| **Commit** | The user-triggered act of recording all uncommitted changes of a vault and pushing them to GitHub in one step. There is no commit without a push attempt. *Avoid:* sync, save, publish. | `Vaults.commit` |
| **Unpushed commit** | A commit whose push failed; it is pushed again on the next pull, commit or manual retry. If GitHub has moved on meanwhile, the next pull turns it back into uncommitted changes. | `VaultStatus.unpushedCount` |
| **Commit reminder** | A prompt that appears once the number of uncommitted changes passes a threshold (default 4), offering to commit. Changes under `Input/` don't count: waiting input items are pending work, not unsaved results. | `Settings.commitReminderThreshold`, `VaultStatus.inputChangedCount` |
| **Stale save** | A save rejected because the file changed (by the AI or a pull) since the editor loaded it. *Avoid:* conflict (reserved for git). | HTTP 409 `stale` |
| **Conflict** | A git-level clash between the vault's uncommitted changes and changes pulled from GitHub. It blocks all writes to the vault until the user resolves each clashing file: keep **mine**, **theirs** or **both**. | `VaultState` `conflict`, `conflictPaths` |
| **Busy** | What the vault is doing right now: `none`, `turn` (an AI turn holds it) or `sync` (a git operation holds it or waits for it). | `VaultStatus.busy` |
| **Pull** | The backend's sync with GitHub (fetch, fast-forward, re-apply uncommitted changes; uncommitted changes under `Input/` stay in place instead of being stashed). Runs on open, before every commit and push, before every AI turn, and when the user taps the incoming count (pill segment, Changes banner, open-note bar). The same pull every time: a pull never commits. | `Repo.pull`, `POST /vaults/:id/pull` |
| **Incoming change** | A vault file that GitHub's branch changed since the last commit the vault and GitHub share, and that the vault doesn't have yet. Counted in files, not commits; only files inside the vault root count. Known as of the last fetch (at most one fetch interval old). The mirror image of an uncommitted change. *Avoid:* incoming commit, behind, remote change, pending change. | `VaultStatus.incomingCount`, `incomingPaths` |
| **Background fetch** | A `git fetch` of the vault's branch that the backend runs on its own while a browser has the vault open: every 2 minutes and on every connect to the vault's event stream. It only updates the clone's copy of GitHub's branch; files, uncommitted changes and unpushed commits stay as they are. Never shown as "Syncing…". *Avoid:* sync, poll, auto-pull. | `Vaults.fetchRemote` |
| **pullError** | Set when the last contact with GitHub failed: a pull or a background fetch. Cleared by the next one that succeeds, and when the vault's repo changes. Shown as "· offline". | `VaultStatus.pullError` |
| **Main column / side column** | On the wide layout (≥ 1024 px, chat open): the main column is the flexible one in the middle, the side column the fixed 380 px one on the right. | CSS `#app.wide` |
| **Main pane** | Which of note and chat is in the main column: **note in main** (default) or **chat in main**; the other is in the side column. A per-browser preference, not part of a vault or a chat. *Avoid:* focus (taken by keyboard focus), mode, layout. | web `chatMain`; localStorage `karpathy.chatMain` |
| **Swap button** | The round ⇄ button on the divider between main and side column, at the top; toggles the main pane. Icon only; its label says what a click does ("Move chat to main column" / "Move note to main column"). | `data-testid="main-swap"` |
| **Write mode / Read mode** | Notes and HTML pages have both. Write mode: the editable source (a note's raw Markdown with live preview, a page's highlighted HTML). Read mode: the rendered, non-editable view (a note through Markdown, a page in a sandboxed frame). Code, media and binary files and emails have no mode. *Avoid:* edit mode, source mode, preview. | web `NotePane` |
| **Tree sort** | How the file tree orders each folder: criterion `name` or `changed` (**Last changed**) and direction `asc`/`desc`. Picking a criterion sets its natural direction (A → Z, newest first). *Avoid:* order by, view. | web `TreeSort`; localStorage `karpathy.treeSort` |
| **Tree filter** | Whose changes the tree shows: `any`, `ai`, `human`. A file matches when it has a date for that author; folders show when a match is inside. The filter also chooses which date **Last changed** means (last modified / by AI / by human). *Avoid:* view, scope. | web `TreeFilter`; localStorage `karpathy.treeFilter` |
| **Folder rank** | Under Last changed: the newest Last-changed date of any matching file inside the folder, at any depth; a folder without one goes last. | web `buildTree` |
| **Mode preference** | The Write/Read mode the user last chose on a note. It applies to every note opened afterwards (tree, search, links, chat chips, AI opens) and survives a reload; Write for a new browser. One per browser, not per vault or note. *Avoid:* default mode. | web store `mode`; localStorage `karpathy.mode` |
| **Page mode preference** | The Write/Read mode last chosen on an HTML page; applies to every HTML page opened afterwards and survives a reload; Read for a new browser. Toggling on a page never changes the mode preference, and the other way round. | web store `pageMode`; localStorage `karpathy.pageMode` |
| **Vault search** | The user's search over one vault (sidebar Search): ranked, forgiving about case, accents and word forms (`handtuch` finds "Handtücher"). Never the AI's web search. | `GET /vaults/:id/search`, `SearchPanel` |
| **Search index** | The backend's in-memory index of one vault root behind the vault search: built on first use, caught up with every change before a search, never stored. Its terms are stems in each note's detected language. | `SearchIndex` (`search.ts`) |
| **Hit position** | Where an opened note should land: a line (search hit) or a heading (`[[note#heading]]`). Write mode puts the cursor on the line; Read mode scrolls to the rendered top-level block that contains the line and briefly highlights it. | store `note.goto`; Read-mode blocks carry `data-line` |
| **Place** | Where the user left a note: scroll position and mode. Back to a note seen in this session restores it; switching Write ↔ Read keeps the same source line. In memory only. | store `places`; web `lib/place.ts` |
| **File history** | The in-app part of the browser history of this tab: one entry per vault file opened in the note pane (any kind) by a tree tap, link, search hit, chip or AI open. Outline jumps and moves into an own folder replace the entry instead of adding one. | `history.state = { prev }` (store `syncRoute`) |
| **Previous file** | The file of the history entry just before the current one, if that entry is a file of **the same vault**. The back arrow (↩) shows only while there is one and does exactly what browser Back does. *Avoid:* previous note, previous page. | store `canGoBack` / `goBack` |
| **Web access** | The global setting, on by default. On: the AI may web search and web fetch in every vault. Off: it has neither tool. | `Settings.webAccess` |
| **Web search / web fetch** | One call of `websearch` (a query to the search backend, results with titles, URLs and page text) or `webfetch` (one URL downloaded as Markdown, text or an image into the chat). Never just "search" (that's the user's vault search) or "fetch". | `ToolCall.query`, `ToolCall.url` |
| **Known URL** | A URL that appears verbatim in the chat as the model saw it: user messages and earlier tool outputs (notes read, results, fetched pages; a truncated output counts as its preview). Only known URLs may be fetched or offered as a link; scheme/host case, default port and fragment don't matter, path and query must match. The hidden instructions of a command turn count as user text, so a URL written in a skill is known. | `deploy/opencode/lib/known-url.ts` |
| **Web caps** | At most N web fetches and N web searches per turn, counted separately (20 each; a setting per environment). A media download counts as a web fetch. | settings `ai.web.fetch_cap` / `search_cap` → `WEB_FETCH_CAP`, `WEB_SEARCH_CAP` |
| **Media download** | One call of the AI's `save_url` tool: a known http(s) URL saved into the vault as a **new** media file or PDF (never an overwrite, at most 50 MB, wrong Content-Type refused, no SVG), at the path the AI picks next to the note, so the AI can embed it with `![[path]]`. Needs Web access and no conflict; counts as a web fetch; always goes through the egress proxy. Streams as a changed chip. *Avoid:* attach, upload (that's the user's). | `save_url` tool, `ToolCall.url`, `ToolCall.writes` |
| **Web content** | Search results and fetched pages: untrusted input, like an ingested note. Lives only in the chat; reaches the vault only if the AI writes about it. | tool output |
| **Search backend** | Exa, the one recipient of web search queries; fixed by the release (opencode image env). | `OPENCODE_WEBSEARCH_PROVIDER=exa` |
| **Egress proxy** | The only path from the AI's container to the internet; refuses internal addresses. | compose service `egress` |
| **Web chips** | `searched the web: "<query>"` (label) and `fetched <url>` (link to the page); the fourth and fifth chip kinds next to consulted, changed and opened. | web `toolLabel` |
| **Link offer** | One call of the AI's `open_url` tool: it offers a web page to the user and fetches nothing. It succeeds only for a known http(s) URL (else a tool error the AI sees, no chip), needs no Web access (the user's browser loads the page, not the server), counts against no cap, and opens nothing until the user taps. The AI makes one only when the user asks to see a page. | `open_url` tool, `ToolCall.url` |
| **Open chip** | `open <host/path>`: the chip of a completed link offer, a link that opens the page in a new tab (the user's own browser, cookies and network; the egress proxy isn't involved). The sixth chip kind. | `ToolCall` with `tool: 'open_url'`, `toolHref` |
| **Command** | A skill the chat can start by name with `/name`: a vault skill or an app skill. The UI says "command"; the code says `skill` only where it means opencode's skill. opencode's built-ins `init`, `review` and `customize-opencode` are never commands. | `Command { name, description, source, replaces? }` |
| **Vault skill** | A skill in the vault's skill folder `.agents/skills/<name>/SKILL.md`: written by the vault author, synced by git, only in that vault, also seen by Claude Code on the Mac. Examples: `query`, `lint`, `ingest`. Palette group "This vault", tag `vault`. | `Command.source = 'vault'` |
| **App skill** | A skill that ships in the opencode image, so every vault has it; changes only with an app release; Claude Code on the Mac doesn't see it. Today only `research`. Palette group "karpathy.app", tag `app`. | `Command.source = 'app'` |
| **Markdown check** | The check that runs after every AI write of a note: it reads the whole file, finds Markdown Obsidian shows broken and reports it to the AI in that write's result, so the AI fixes it. It never changes or refuses a write. Two rules: **wrapped wikilink** (a `[[…]]` broken across lines) and **table pipe** (an aliased wikilink in a table row whose alias bar has no backslash before it). Frontmatter, comments and code are not checked. | `lintMarkdown`, `Finding { rule, line, text, fix }`, rules `wikilink-wrapped` / `table-wikilink-pipe` |
| **Table-safe wikilink** | An aliased wikilink written with a backslash before the alias bar, the spelling Obsidian needs inside a table row, where a bare bar would split the cell. The backslash belongs to the bar, not to the target; the link works like the plain form. | `parseWikilink` |
| **Replacing vault skill** | A vault skill with the same name as an app skill. The vault skill wins (the backend decides; opencode's own pick isn't stable); the app skill doesn't run as a command in that vault, and the palette says so. | `Command.replaces = true` |
| **Skill folder** | `.agents/skills/` in the vault root: the only place a vault's skills are read from, by the palette and by the AI. Shared with other harnesses (Codex, Cursor, Gemini CLI). | `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1` |
| **`.agents` standard** | The open, cross-harness layout a vault follows in this app: instructions in `AGENTS.md`, skills in the skill folder. Anthropic's `CLAUDE.md` / `.claude/` remain only as pointers for Claude Code on the Mac. | |
| **Agents move** | What the app does by itself after every clone, pull and open of a vault that isn't in the `.agents` standard yet: moves `.claude/skills/*` into the skill folder, turns `.claude/commands/*.md` into skills, turns `CLAUDE.md` into `AGENTS.md` with its `@` imports pasted in, rewrites `CLAUDE.md` to `@AGENTS.md` (or writes it when only `AGENTS.md` exists) and leaves the **skill link** `.claude/skills → ../.agents/skills`. Never overwrites (clashes stay and are listed), skipped in conflict, commits nothing. Its result is uncommitted changes, announced by a notice and reviewed like any edit. | `agents-standard.ts`, event `agents-move` |
| **Skill link** | The git symlink `.claude/skills → ../.agents/skills`. On the server (`core.symlinks=false`) it is a plain stub file staged with mode 120000; the Mac checks it out as a real link. | `Repo.stageSymlink` |
| **Command list** | The commands of one vault. Differs per vault; refreshed after a pull or edit changed a skill file. | `GET /vaults/:id/commands` |
| **Command palette** | The popover over the composer while the text is `/` plus a partial name. Filters the command list; picking an entry fills in `/name `. | `ChatPane`, `lib/commands.ts` |
| **Command chip** | One of up to four buttons in an empty chat. A tap puts `/name ` in front of the composer's text (empty or a draft) and focuses it; it sends nothing. Order: last used in this browser and vault first (localStorage), then A–Z. | `lib/commands.ts` |
| **Command turn** | A turn whose text starts with `/name` where `name` is in the vault's command list. The user's text is what the chat shows; the skill's instructions go to the AI as a hidden part of the same message. Any other text (an unknown `/word`) is a plain turn. | `chat.ts`, `harness/command.ts` |
| **Research run** | The work started by `/research <topic>`: a plan turn, then one or more run turns. `/research <plan note or its topic>` resumes a run in any chat, skipping the plan. | `research` skill |
| **Plan note** | The research plan: 3–6 sub-questions as a checklist in `Research/<YYYY-MM-DD>-<slug>.md` (folder per the vault's rules). The user may edit it before confirming; run turns tick off answered questions and link the answering pages, so a run can resume later. It stays after the run as its record. In conflict (read-only) the plan goes into the reply instead. | `research` skill |
| **Plan turn / run turn** | Plan turn: the first turn of a research run; reads the wiki, scouts the web a little (≤ 3 searches, ≤ 2 fetches), writes the plan note and stops for the user's "go". Run turn: any later turn; reads the plan note, searches, fetches, saves source files (≤ 8 per turn), writes cited pages, ticks off the note, and ends by asking to continue when questions remain. The scouting budget and the stop are skill instructions, not a backend rule; the hard bound is the web caps. | `research` skill |
| **Source file** | A file in `Sources/` that a research run saved for one web page: frontmatter `url`, `title`, `fetched`, then a summary with short quotes, never the full page (the vault's own rules may change folder, name and frontmatter only). A URL already in `Sources/` isn't saved again. Wiki pages cite it in `sources:` and with `[[Sources/…]]`. | `research` skill |
| **Harness config** | An `.opencode/`, `opencode.json` or `opencode.jsonc` inside a vault. Its presence disables chat for that vault, because it could override the AI's restrictions. | `HARNESS_CONFIG` |
| **Outline** | The note's headings in document order, nested by level, from the same Markdown parser in Write and Read mode. Headings in code, the frontmatter and `%%comments%%` are not part of it. *Avoid:* table of contents, TOC, navigator. | web `lib/outline.ts`, `OutlinePanel` |
| **Heading** *(outline entry)* | One ATX (`## Title`) or setext (`Title` + `===`) heading: level 1–6, display text (wikilinks by their label, no emphasis marks, "(untitled)" when empty), source line. Its **section** runs to the next heading of the same or a higher level. | `OutlineItem { level, text, line }` |
| **Current section** | The heading whose section holds the line at the top of the visible pane; marked in the outline while scrolling. | `currentHeading(items, topLine)` |
| **Jump** | Scrolling the open note so a heading is at the top of the pane (in Read mode its top-level block, briefly highlighted). Not a navigation: no history entry, the cursor doesn't move, the phone keyboard stays closed. *Avoid:* go to, navigate. | NotePane `jumpTo(line)` |
| **Note info** | Words, characters and reading time of the note's body, or of the selection when there is one; the frontmatter is never counted. Words and characters by the browser's segmenter (the user's language rules); characters without line breaks. *Avoid:* statistics. | web `lib/noteinfo.ts` |
| **Reading time** | Words ÷ 220, rounded up to whole minutes, shown with "~". One rate for every language. | `WORDS_PER_MINUTE` |
| **Frontmatter** | The YAML block between `---` lines at the very start of a note. Part of the note's text: the AI and Obsidian edit it as text, and the app keeps it byte for byte unless the user changes a property. | `splitFrontmatter`, `frontmatterEndLine` |
| **Property** | One top-level key of the frontmatter with its value. *Avoid:* field (that's the form element), metadata, attribute. | `Prop` (`lib/frontmatter.ts`) |
| **Properties form** | The typed view of a note's properties in Write mode, one field per property; it writes back through the editor, one edit at a time. Read mode keeps the properties table. | web `PropertiesPanel` |
| **Properties view** | How Write mode shows the frontmatter: `open` (the form), `closed` (the form collapsed to one line) or `yaml` (the raw lines in the editor). Per browser, survives a reload. A note can show its YAML lines without changing the preference (unreadable frontmatter, "Edit in YAML", a refused edit, a hit or a blocked keystroke in the hidden lines). | localStorage `karpathy.propsView`; NotePane `yamlFor` |
| **Property kind** | How a property is shown and edited: `text`, `enum`, `date`, `number`, `boolean`, `list`, `links`, or `raw` (read-only, edit in YAML). From the schema rule when the value's shape fits it, else from the value. | `PropertyKind` |
| **Link list** | A `links` property: each item names a note, either bare (`dolomites`) or as a quoted wikilink (`"[[openai]]"`); a new item follows the list's existing style. | `sources`, `related` by default |
| **Wiki schema** | The rules a wiki page's properties should follow: per property its kind, allowed values and whether it is required, plus the folders the rules apply to. *Avoid:* template, frontmatter spec. | web `lib/schema.ts` `Schema` |
| **Default schema** | The LLM-wiki schema built into the app: `type` (entity, concept, topic, source, synthesis), `tags`, `updated` required; `sources`, `related` (link lists), `confidence` (high, medium, low) optional; for notes in `Wiki/`. | `DEFAULT_SCHEMA` |
| **Schema file** | `.karpathy/schema.json` in the vault root. If present and valid it replaces the default schema for that vault (`appliesTo` `""` or `/` = the whole vault). A vault file like any other: hidden in the tree, editable by the AI, committed by the user; not harness config. A broken one is reported once and the default applies. | store `schema`, `SCHEMA_PATH` |
| **Schema violation** | A property that doesn't follow the schema: a missing required property, a value outside an enum, not a calendar date, a value of the wrong kind ("should be a number", "should be true or false", "should be a list", "should be a single value"), an unquoted wikilink in a list. Shown, never fixed by the app, never blocks saving. *Avoid:* error (saving still works), lint (the AI skill). | `validate()` → `Violation[]` |
| **Refused edit** | A form edit the app can't make while keeping every other byte of the frontmatter. Nothing is written; the note shows its YAML lines. | `editFrontmatter()` → `{ refused }` |

### Ingest

Terms for getting mails, links and Instagram posts into a wiki ([Ingest an input item](#ingest-an-input-item)).

| Term | Meaning | In code |
|---|---|---|
| **Input** | `Input/` in the vault root: the queue of sources not yet ingested, one sub-folder per item. Written by the ingest service and by the user (Obsidian, a folder pushed from the Mac), emptied by the AI's ingest. Created on demand; not part of the vault structure, so a vault without it simply has nothing waiting. Tracked by git like any folder: waiting items are uncommitted changes, and a folder pushed into `Input/` from the Mac arrives with the next pull. *Avoid:* inbox. | `INPUT_DIR = 'Input'` (`packages/shared`) |
| **Input item** | One direct sub-folder of `Input/`: an `index.md` (frontmatter + body) and its files (`original.eml`, attachments, images, video, PDF and its text). Named `<kind>-YYYY-MM-DD-<slug>` (`mail-…`, `insta-…`, `web-…`, `youtube-…`, `gh-…`). Loose files directly in `Input/` are not items. | folder |
| **Input count** | The number of direct sub-folders of `Input/` (with or without `index.md`; hidden folders such as `.tmp-*` and loose files don't count), shown as the red badge on `Input`. It is the queue length, not the processing state: items whose links are still being fetched count too. | web `inputCount(tree)` |
| **Open link** | A URL in an item's `index.md` the ingest service hasn't fetched yet (frontmatter `unresolved_links`). It becomes a `resolved_links` entry `{url, source}`, whose source is a **sibling item** in `Input/`, or a `failed_links` entry `{url, attempts, reason}`. An item with open links is still being processed. | ingest-email frontmatter |
| **Waiting link** | An Instagram link that can't be fetched yet for a reason outside the post. Local mode: no live Instagram session (reason `no-session`). Worker mode: every unresolved Instagram link (reason `worker`, no result yet, or the reason of a failure that is backing off). Shown as "N links waiting" in Secrets & keys › Instagram. In worker mode a waiting link keeps its `attempts`: **waiting is not trying.** | `waitingLinks`; ingest-email `Outcome.wait(reason)` |
| **Attempt** | One try at resolving an open link, counted in its `attempts`; at `resolve_max_attempts` it moves to `failed_links`. In worker mode Instagram links never count attempts: the post's **failure marker** counts instead, once per post across vaults. | `attempts` in `unresolved_links` |
| **Ingest service** | The compose service `ingest`: fetches mail into `Input/` every 15 minutes and resolves open links every minute. Deterministic, no LLM, never commits, never touches an item that has no open links. *Avoid:* pipeline (that's the whole path from mail to wiki). | `deploy/ingest/` |
| **Ingest profile** | One Gmail label → one vault: the label (with its sub-labels `/processed`, `/failed`, `/rejected`), the gog account, the allowed senders, ingest-email options and the vault id (plus its root) whose `Input/` it fills. A setting per environment; only production may have any. | `ingest.profiles` (`deploy/settings/`) |
| **Ingest** | The AI step: the vault's `ingest` skill turns ready input items into wiki pages and moves each finished item to `Sources/`. It never fetches anything. *Avoid:* import. | vault skill `.agents/skills/ingest/` |
| **Ingest button** | The button next to the input count: a new chat that sends `/ingest` in one tap. Shown only when the vault has an `ingest` command. | web `ingestNow()` |
| **Move to sources** | One call of the AI's `move_to_sources` tool: `Input/<name>` becomes `Sources/<name>` in one rename, its `index.md` the folder note `<name>.md`. Never overwrites, never deletes, refuses an item with open links. | `move_to_sources` tool |
| **Instagram source** | Who scrapes Instagram for a deployment: `local` (the ingest service itself, with the Instagram connection) or `worker` (Instagram workers; the server holds no session). One value per target, for all profiles: production and dev `worker`, prodtest and tests `local`. | `ingest.defaults.instagram_source` (`deploy/settings/`), `INGEST_INSTAGRAM_SOURCE`, `InstagramStatus.source` |
| **Instagram connection** | Local mode: the ingest service's logged-in Instagram session, one account per deployment. States `not-connected`, `waiting-for-code` (Instagram asked for a 2FA or challenge code, at most 5 min), `connected` (as `@account`), `expired` (a session exists, but the resolver still reported `no-session` for an Instagram link after it was made). Made and renewed in admin mode › Secrets & keys › Instagram; the password is used once and never kept. Worker mode: no server session; the panel lists the workers instead of Connect. | ingest service `/instagram/*`, `InstagramStatus` (`source`, `workers`, `queue`) |
| **Instagram worker** | A service on a user's machine (macOS or Linux, home IP) that scrapes Instagram posts for the server, one at a time, with instascraper and its own Instagram session; it talks to the server only as an HTTPS client. Has a **name** (default: the short host name) and exactly one Instagram account. | `tools/instagram-worker/`, command `karpathy-instagram-worker`, LaunchAgent `app.karpathy.instagram-worker`, systemd user unit `karpathy-instagram-worker.service` |
| **Job** | "Scrape this post": a shortcode some item still wants. Derived on every claim from the vaults' `Input/*/index.md` `unresolved_links`, never stored; the same post in two vaults is one job. The worker sees only `{id, url}` with a URL rebuilt from the shortcode (`https://www.instagram.com/p/<id>/`); the mail's own URL never leaves the server. | `server.py` `jobs()`; `{id, url, leaseUntil}` |
| **Wanted** | A shortcode is wanted while some item has it in `unresolved_links`, or a worker holds its lease. Its job state: `waiting`, `leased`, `backingOff`, `ready` (a result is in the dropbox) or `failed` (permanent marker). | `server.py` `_job_state` |
| **Lease** | A claimed job belongs to one worker for 30 minutes; it ends with a result, a failure, a release or the timeout. Leases live in memory: a restart frees them, which is harmless. | `server.py` `leases` |
| **Release** | The worker hands a claimed job back without a verdict on the post (needs a login, rate-limited). Counts nothing. | `POST …/jobs/:id/release` |
| **Result** / **dropbox** | A scraped post: instascraper's files (`post.md`, `metadata.json`, media), uploaded as a tar.gz and kept flat in the dropbox for 7 days, so another vault's mail with the same link reuses it. ingest-email maps it into `Input/insta-…/` like a local scrape. | `/state/instagram/results/<shortcode>/` (ingest volume) |
| **Failure marker** | What the server knows about a post a worker couldn't scrape: `{reason, permanent, at, count}`. A non-permanent one blocks the job for `min(count, 24)` hours (**backoff**); the 5th failure makes it permanent, and ingest-email then gives the link up into `failed_links`. Pruned after 7 days. | `/state/instagram/results/<shortcode>.failed.json` |
| **Heartbeat** / **worker state** | What a worker reports on every poll and state change: `{name, version, state, message}`. States `idle`, `scraping`, `night` (outside its active hours), `resting` (a day ceiling or pacing), `needs-login`, `rate-limited`, `error`. The server keeps the last one per name (persisted; dropped after 30 days unseen). Not the ingest service's healthchecks.io heartbeat. | `POST …/worker/heartbeat`; `/state/instagram/workers.json` |
| **Worker token** | The deploy secret a worker authenticates with. Valid only on the five job and heartbeat routes; it can't read or write a vault, chat or change settings. One per deployment, for all its workers. | secret `ingest_worker_token`, settings `ingest.worker_token`; `just instagram-worker-token <target>` |
| **Last-run file** | `/state/last-run` in the ingest container, touched around every ingest-email call; the container is unhealthy when it is older than 20 minutes. Not the **heartbeat** (the healthchecks.io ping). | compose healthcheck |

### Operations

Terms for running the app, not for using it ([deployment.md](deployment.md)).

| Term | Meaning | In code |
|---|---|---|
| **Release** | A git tag `vX.Y.Z` with the five images CI built from it and the `compose.yml` attached to the GitHub release. Never changes once published; a tag whose images failed to build isn't one. *Avoid:* build, deployment. | `.github/workflows/release.yml` |
| **Pre-release** | A release from a `vX.Y.Z-rc.N` tag, from any commit. Deployable by name, never GitHub's "Latest" or `:latest`. | `guard` job |
| **Version (of a release)** | `X.Y.Z`, the tag without the `v`; also the image tag and what `/api/health` reports. Local builds report `dev`. | `APP_VERSION` |
| **Target** | A named place a release is deployed to: today only `hetzner`. One host with its own secrets (Ansible Vault) and host provisioning (inventory); its app settings are the **environment** of the same name (`deploy/settings/<target>.yaml`). Every target is an environment, not every environment a target. *Avoid:* stage, server. | `deploy/ansible/inventories/<target>`, `deploy/settings/<target>.yaml` |
| **Deployment** | One `just deploy <target> [version]`: brings the host to the desired state, starts the release, ends with the smoke check. *Avoid:* rollout, ship. | `site.yml` |
| **Current release** | The release a target runs now; earlier ones stay for rollback. | `/opt/karpathy.app/current` |
| **Rollback** | A deployment of an older release, with today's playbook. | — |
| **Smoke check** | The end of every deployment: containers healthy, `/api/health` through the proxy with the token, the requested version. | `roles/app/tasks/smoke.yml` |
| **Alert** | A push to the operator's phone (ntfy) when something needs a person. | Beszel, Gatus, healthchecks.io |
| **Heartbeat** | A ping to healthchecks.io every 5 minutes; when it stops or reports a failure, healthchecks.io raises the alert. *Avoid:* uptime check. | `karpathy-heartbeat` |
| **Website** | The public product page at `https://karpathy.app`; static, no login, no user data. Not the app, which runs at `app.karpathy.app` (or another target). *Avoid:* homepage, landing page, web app. | `site/` |
| **Website deploy** | Publishing the current `site/` from `main` to GitHub Pages. Independent of releases; the website has no version. *Avoid:* release. | `.github/workflows/pages.yml` |
| **Website screenshot** | A picture of the app on one device class (Mac 1440 × 900 @2, iPad landscape 1180 × 820 @2, iPhone 393 × 852 @3) with the demo vault open, for the website; light mode, no admin screens or secrets. Retaken with `site/capture.mjs`. *Avoid:* screen capture, mockup. | `site/screenshots/` |
| **Origin** | Andrej Karpathy's post "LLM Knowledge Bases" (2026-04-02) and gist "LLM Wiki" (2026-04-04), the idea the app is built on; shown on the website. *Avoid:* inspiration, credits. | `site/index.html` › `#origin` |
| **Demo vault** | The public example vault `tillg/karpathy_demo_wiki` (coffee, mountains, topology) with the demo run book `Karpathy Demo.md`; the website screenshots show it. *Avoid:* sample vault, test vault. | `~/git/karpathy_demo_wiki` |
| **Login link** | `<app url>/#token=…`, shown as a QR code by `just token <target> --qr`; logs a device in. | `lib/login-code.ts` |

### Development

Terms for running the app on a dev host (the developer's Mac or the remote dev host), where several agents work
side by side, one per checkout ([architecture.md](architecture.md#dev-stacks)). Not targets: prod and the deploy
targets are `deploy/compose.yml` alone (project `karpathy-app`), not numbered stacks.

| Term | Meaning | In code |
|---|---|---|
| **Dev host** | The machine a checkout and its dev stacks run on: the Mac or the remote dev host. Every dev host runs stacks with `just dev up` and owns stacks 1–9 on its own ports; stacks on different dev hosts never collide. Not a deploy target: it gets tools, not a release. | |
| **Remote dev host** | A dev host that isn't the Mac: our own always-on server `karpathy-dev` (Hetzner CAX41), separate from prod, reached only over Tailscale. One developer, several agents in parallel worktrees. Set up by Ansible (`just devhost`). Tagged `tag:server-dev` in the tailnet; also serves the browser editor at its tailnet URL. | `deploy/ansible/dev.yml` |
| **Host secrets** | The API keys a dev host keeps once for all its checkouts, in `~/.config/karpathy/secrets/` (mode 600). `just dev up` copies a `*_api_key` missing in the checkout's `deploy/secrets/` from there; a checkout's own key wins. Filled by Ansible on the remote dev host, by hand on the Mac. | `secrets_from_host` |
| **Port forward** | How the Mac's browser reaches a port on a remote dev host. The SSH entry's `LocalForward` maps the nine stack ports 8010, 8020, …, 8090 to the same port on the Mac; a remote editor window's VS Code leaves those alone. Any other port a process on the remote dev host opens (prodtest's 80N5, the `just site` preview on 8099) a remote editor window forwards itself, at the same number if that is free on the Mac. A Mac stack holding a port blocks its forward. | `~/.ssh/config` `karpathy-dev`, `.vscode/settings.json` |
| **Remote editor window** | A VS Code window on the Mac connected to the remote dev host through Remote-SSH, on one checkout. Files, terminals, git, language servers and extensions run on the server; the Mac shows the UI. One window per checkout, like one stack per checkout. A client of the dev host, like a terminal: it owns no stack. Opened with `just code [worktree]`. One of two editors on the remote dev host, next to the browser editor; both may be open on the same checkout. | `deploy/code.sh` |
| **VS Code Server** | What Remote-SSH installs on the remote dev host the first time a window connects (`~/.vscode-server/`). VS Code installs and updates it, not Ansible. It runs the window's extensions and terminals. | |
| **Browser editor** | VS Code running on the remote dev host and shown in a browser tab: code-server. Files, terminals, git and extensions run on the server, like in a remote editor window, but the client is any browser on a tailnet device, the iPad first. One service per dev host and user, not one per checkout: the folder is picked in the UI or in the URL (`?folder=`). A client of the dev host: it owns no stack. Not the **VS Code Server** (what Remote-SSH installs in `~/.vscode-server/`): a separate program with its own extensions and user settings. Opened with `just code-web [worktree]`, which knows the address. | role `code_server`, `just code-web` |
| **Tailnet URL** | An `https://<host>.<tailnet>.ts.net[:port]/` address that `tailscale serve` publishes on a dev host, with a certificate Tailscale gets from Let's Encrypt. Reachable from every device in the tailnet that the tailnet policy lets through, nowhere else. The browser editor is the first one (port 443); the dev stacks may follow (phase 2 of #171). | `tailscale serve status` |
| **Tailnet HTTPS** | The tailnet-wide setting (*HTTPS Certificates*, Tailscale admin console › DNS) that lets a node get `*.ts.net` certificates. Tailnet URLs need it. Only the tailnet owner can turn it on; turning it on puts node names into public Certificate Transparency logs. | `tailscale status --json` › `CertDomains` |
| **Own device** | A tailnet device logged in as the user (`autogroup:member`): the Mac, the iPad, the iPhone. The opposite of a **server**, which is tagged instead of owned. Only own devices reach the browser editor. | `autogroup:member` |
| **Server tag** | The tag that names a server's role in the tailnet: `tag:server-prod` for the prod server, `tag:server-dev` for the remote dev host. One tag per role, so the tailnet policy can tell them apart; a rebuilt server gets the same tag through its auth key, while its tailnet IP changes. | auth keys, admin console › Machines |
| **Tailnet policy** | The rules for who may **start** a connection to whom in the tailnet (admin console › Access controls). Explicit grants: own devices reach everything, the dev host reaches prod, prod reaches nothing. Its built-in tests refuse an edit that would let prod reach the dev host. Kept as text in `docs/dev-server.md`, pasted by the user; not managed as code. | admin console › Access controls |
| **Workspace settings** | The committed `.vscode/settings.json` and `.vscode/extensions.json`: the project rules every checkout needs (which ports VS Code leaves alone, what it doesn't watch, which extensions it recommends). Personal preferences don't belong there. | `.vscode/` |
| **Checkout** | A working copy of the repo: the main clone or a worktree under `.worktrees/<name>`. | `git rev-parse --show-toplevel` |
| **Dev stack N** | The dev compose stack (`compose.yml` + `compose.dev.yml`) as compose project `karpathy-app-N`, N ∈ 1…9, built from one checkout's bind-mounted sources. Started only with `just dev up [N]`. *Avoid:* "the dev stack" on 8443 (gone). | `deploy/dev.sh`, `deploy/stack.sh` |
| **Port block** | The host ports 80N0–80N9 of stack N: 80N0 the app (proxy, HTTPS), 80N1 the backend's HTTP API (loopback only, for debugging), 80N5 the paired prodtest; 80N3/80N4 reserved for opencode and web but never published (internal network only); the rest spare. Nothing else binds them. | `stack_ports` |
| **Owner** | The checkout whose `deploy/compose.yml` project `karpathy-app-N` was started from (Docker's `ConfigFiles`); a stopped project still counts. Before the containers exist (a build takes minutes), the checkout whose remembered stack is N: its **claim**, from `just dev up` until `just dev down`. Only the owner may `down`, restart or exec into a stack. | `stack_owner_in`, `stack_claimant` |
| **Free stack** | No project `karpathy-app-N`, no claim by another checkout, and nothing listening on 80N0, 80N1 or 80N5 (else *port-busy*). A bare `just dev up` takes the first free one. | `stack_state`, `stack_first_free` |
| **Orphan stack** | A project `karpathy-app-N` whose owning checkout was deleted. Any checkout's `just dev up N` may take it over. | `stack_state` |
| **Remembered stack** | The number in `<checkout>/tmp/dev/stack`, written by `just dev up` and deleted by `just dev down`. Every later `dev`, `e2e` and `prodtest` command in that checkout uses it. A checkout holds at most one stack. | `stack_resolve`, `stack_remember` |
| **Paired prodtest** | The prod images as project `karpathy-app-N-prodtest` on 80N5, taking N from the checkout's dev stack (remembered in `tmp/prodtest/stack` while it runs, so it outlives `just dev down`). | `just prodtest` |
| **Test model** | The model the tests run on: always OpenRouter, everywhere (backend `@llm` locally and weekly in CI, e2e, prodtest): the production models, inherited by `deploy/settings/test.yaml`; `LLM_TEST_MODEL` / `LLM_VISION_MODEL` pick other OpenRouter models. No key (`OPENROUTER_API_KEY` or `deploy/secrets/openrouter_api_key`) → the `@llm` tests stop with a message before any container starts. | `testModels()`, `pickTestModels()` |
| **Dead model** | A declared model the provider doesn't have: every turn on it fails at once with a non-retryable error, so the default tier exercises the whole turn lifecycle without an LLM. It sits on a test-only provider `dead` pointing at opencode's own port (401): offline, no key, not a model source. | `DEAD_MODEL`, `DEAD_MODEL_2` |
| **Stack label** | `karpathy #N`, the header brand (vault switcher) on dev stack N, so a browser tab shows which stack it is. Everywhere else the brand is `karpathy.app`. | `lib/brand.ts` › `brandName` |

### Settings

Terms for configuring the app per environment ([architecture.md](architecture.md#settings)).

| Term | Meaning | In code |
|---|---|---|
| **Setting** | A value an operator chooses per environment and the app reads at start: gateway, model, domain, TLS mode, timezone, git identity and remote base, web caps, visible dot-dirs, ingest profiles, which secret each component needs. Never changed by the app itself. *Avoid:* config (that's `config.json`, runtime state). | `Settings` (`packages/settings`) |
| **Environment** | A named way the stack runs: `dev` (dev stack N), `prodtest`, `test` (CI and the backend's integration tests) and `hetzner` (production). It exists exactly when `deploy/settings/<env>.yaml` exists. Every target is an environment; not every environment is a target. | `environments()` |
| **Central settings file** | `deploy/settings/settings.yaml`, committed: every setting with the value all environments share. Must validate on its own as complete settings. | `settingsSchema` |
| **Environment file** | `deploy/settings/<env>.yaml`, committed: the same shape, but only what that environment overrides (all keys optional, unknown keys still fail). | `partialSettingsSchema` |
| **Local overlay** | Optional, gitignored `deploy/settings/dev.local.yaml` or `prodtest.local.yaml`: one developer's own choices on top (e.g. another model). Never read for `test` or a target (a `local.local.yaml` or `hetzner.local.yaml` is an error) and ignored by the tests (`--no-local`). Replaces the hand-edited `deploy/.env`. | `loadSettings(env, { overlay })` |
| **Effective settings** | The central file deep-merged with the environment file and (dev, prodtest) the local overlay: maps merge key by key; scalars, lists and secret references replace. Validated as complete again, plus cross-field rules. `just settings show <env>` prints them. | `loadSettings()` |
| **Secret reference** | A setting value `{ secret: <name> }`, optionally `optional: true`: *which* secret a component needs, never its value. The name (`[a-z][a-z0-9_]*`) is a file name in the secret store. Any string setting may be one (production's git author is). | `secretRef`, `secretRefs()` |
| **Secret store** | A directory with one file per secret name, read when rendering: `deploy/secrets/` (dev), `tmp/prodtest/secrets/` (prodtest), and on a deployment a private temp dir on the Ansible controller filled from the target's vault. A missing or empty file fails unless the reference is optional. | `resolveSecrets()` |
| **Gateway** | A named way to reach LLMs, the key is opencode's provider id: a kind (`openrouter`, `anthropic`, `openai`: built into opencode, any model id is valid; `openai-compatible`: only its listed models), optional base URL, API key (a secret reference) and per-model options (e.g. OpenRouter's zero-data-retention routing). `ai.gateway` picks one per environment; `openrouter` is the only one configured. | `gateways`, `BUILT_IN_KINDS` |
| **Default model** | `ai.model` of the effective settings, `<gateway>/<model id>`. What the backend and opencode use unless an admin overrode it.  | `settings.json` `ai.model`, `ConfigStore.defaultModel` |
| **Model override** | The model an admin typed in admin mode › AI (free text, no picker), stored in `config.json` only while it differs from the default model; choosing the default again removes it, so the next default change reaches the installation. | `modelOverride`, `SettingsView.modelOverridden` |
| **Rendered files** | What the renderer writes from the effective settings for components that can't read YAML: the compose `.env`, `opencode.env` (API key, web caps, model, provider config), the backend's `settings.json` and the ingest service's `ingest.json`. Generated, never edited, never committed. | `just settings render`, `tmp/settings/<env>/` |

Three kinds of configuration exist; only settings live in `deploy/settings/`:

```mermaid
flowchart TB
  subgraph S["Settings: chosen per environment, read at start"]
    s1[gateway, default model]
    s2[domain, TLS, timezone]
    s3[git identity, remote base]
    s4[web caps, visible dot-dirs, secret references]
    s5[ingest profiles]
  end
  subgraph R["Runtime state: written by the app"]
    r1[vaults]
    r2[model override, GitHub token, threshold, web access]
    r3[aiTouched, edit stamps, queued prompts]
    r4[metrics history: metrics.jsonl]
  end
  subgraph P["Policy: versioned with the code, same everywhere"]
    p1[opencode agents and permissions]
    p2[egress rules]
    p3[Caddy headers, CSP]
  end
  S -->|deploy/settings/| F[(central file +<br/>environment files)]
  R -->|config.json, metrics.jsonl| C[(config volume)]
  P -->|baked into images| I[(images)]
```

The **model** spans the first two: the settings hold the default, `config.json` an optional override. Which model a
turn uses:

```mermaid
flowchart LR
  D[effective settings<br/>ai.model] --> E{model override<br/>in config.json?}
  E -- no --> U[model used]
  E -- yes --> O[override] --> U
  A[admin saves a model] -->|= default| X[override removed]
  A -->|≠ default| Y[override stored]
```

The commit reminder threshold and Web access also take their first value from the settings
(`commit_reminder_threshold`, `ai.web.access`), but there a value saved in the app keeps winning; only the model
has override semantics. The GitHub token is similar: the secret reference names the deployment's token, a token set
in the app wins.

### Prompts

Text that *the app* writes for a model, as opposed to the **prompt body** the user sends
([ADR 0007](../../docs/adr/0007-prompts-as-markdown-files.md), [architecture.md](architecture.md#prompt-files-prompts)).

| Term | Meaning | In code |
|---|---|---|
| **Model instruction** | Text the app writes to tell a model what to do. That is an agent's system prompt, the hidden parts of a turn (local-time line, command-turn wrapper), the request of a one-shot task (commit message, chat title) and the default question to the vision model. *Avoid:* "prompt" on its own, which is the prompt body. | the `.md` files in `prompts/` |
| **Tool description** | What the model reads about a tool: its description and the description of each argument. It is part of the tool's definition, together with its signature, so it stays in the tool's code. It is not a prompt file. | `description:` / `.describe(…)` in `deploy/opencode/tools/<id>.ts` |
| **Tool output** | Text a tool returns to the model as the result of a call (results, errors, refusals, the md-lint report). It is data about the call, not an instruction, and stays in the tool's code. | `deploy/opencode/lib/*.ts` |
| **Prompt file** | One model instruction as one Markdown file in `prompts/`. The body is the exact text the model receives. Optional YAML frontmatter lists only its prompt variables. The name is the agent id (`agents/commit-message.md`), otherwise the topic in kebab-case; the folder says who uses it. | `prompts/**/*.md` |
| **Prompt variable** | A `{{name}}` placeholder in a prompt file, filled in on every use: the time, the command name, the diff. Declared under `variables:`; a missing, undeclared or unused one is refused. Values only, no logic. | `prompt(name).render({…})` |

```mermaid
flowchart TD
  T[text the app sends to a model] --> D{part of a tool's<br/>definition?}
  D -- yes --> TD[Tool description] --> TC["stays in tools/&lt;id&gt;.ts"]
  D -- no --> Q{tells the model<br/>what to do?}
  Q -- yes --> MI[Model instruction] --> PF[(prompt file in prompts/)]
  Q -- "no: a call's result" --> TO[Tool output] --> C[stays in the tool's code]
```

## Concepts and entities

```mermaid
erDiagram
  SETTINGS ||--o{ VAULT : "server-wide for all"
  VAULT ||--|| CLONE : "has one local"
  VAULT ||--o{ VAULT_FILE : contains
  VAULT_FILE ||--o| NOTE : "is a (text)"
  VAULT_FILE ||--o| MEDIA_FILE : "is a (image, video, audio)"
  NOTE ||--o{ EMBED : "shows via"
  EMBED }o--o| VAULT_FILE : "resolves to"
  VAULT ||--o{ CHAT : "has, scoped to its root"
  CHAT ||--o{ TURN : "consists of"
  TURN ||--o{ TOOL_CALL : "reads / changes notes via"
  VAULT ||--o{ UNCOMMITTED_CHANGE : pools
  UNCOMMITTED_CHANGE }o--o| NOTE : "is a changed"
  VAULT ||--o{ COMMIT : "user records"
  COMMIT ||--o{ UNCOMMITTED_CHANGE : "records all of"
  VAULT ||--o| CONFLICT : "may be in"
  CONFLICT ||--|{ NOTE : "lists clashing"
  CLONE }o--|| GITHUB_REPO : "tracks branch of"
  GITHUB_TOKEN ||--o{ VAULT : "authenticates git for"
  SECRET ||--o| GITHUB_TOKEN : "fallback"
  VAULT ||--|| VAULT_ROOT : has
  VAULT_ROOT ||--|| SOURCES : "requires"
  VAULT_ROOT ||--|| WIKI : "requires"
  VAULT_ROOT ||--o| SCHEMA : "may have"
  VAULT_ROOT ||--o| INPUT : "may have"
  INPUT ||--o{ INPUT_ITEM : "queues"
  INPUT_ITEM }o--o| SOURCES : "moved to when ingested"
  INGEST_PROFILE }o--|| VAULT : "fills Input/ of"
  VAULT ||--o{ VAULT_SKILL : "has, in .agents/skills"
  VAULT_SKILL }o--o| APP_SKILL : "replaces (same name)"
  VAULT_SKILL ||--o{ COMMAND : "is listed as"
  APP_SKILL ||--o{ COMMAND : "is listed as"
  TURN }o--o| COMMAND : "may start with"
```

- **Settings** (the app's, in admin mode › General and AI) are server-wide: the commit reminder threshold, Web access and
  the **model** (`provider/model`). The default model comes from the environment's settings (`ai.model`, see
  [Settings](#settings)); admin mode stores a **model override** only while it differs from it. There is no per-chat
  model. The **GitHub token** is managed next to them but is stored separately from them (never part of `Settings`).
- The **GitHub token** is optional in the app: with none set, the deployment's `github_token` secret is used.
  Removing the stored token falls back to the secret again. A token changed in the app applies to the next git
  operation without a restart. There is one token for all vaults; one per owner would be the follow-up if vaults ever
  span several owners (a fine-grained token covers one owner's repos).
- A **vault** is identified by a slug `id`, and configured by `name`, `repo` (`owner/name`), `branch` and `root`.
  The same repo + branch + root can't be added twice, also not while the first add's preflight is still running.
  A vault exists in the config only after its attach preflight passed and, if folders were missing, the user agreed
  to create them.
- A **vault file** is identified by its path relative to the vault root; dot-files and `.git` are never listed, dot-folders only when the setting
  `files.visible_dot_dirs` names them (today `.agents`).

### Media kinds

Modeled on Obsidian's accepted formats, limited to what browsers can play:

| Kind | Extensions | Shown as |
|---|---|---|
| Image | `png` `jpg` `jpeg` `gif` `webp` `avif` `bmp` `svg` | `<img>` (SVG sanitized, only ever inside `<img>`) |
| Video | `mp4` `webm` `mov` `m4v` `ogv` | `<video controls playsinline>` |
| Audio | `mp3` `m4a` `wav` `ogg` `flac` `opus` | `<audio controls>` |
| PDF | `pdf` | File card with **Open** (new tab) and **Download** |
| Anything else non-text | | File card with **Download** |

### File kinds

Kind by name, not content: the media table first (`.svg` → media), then `.eml` (→ email, before the text check, so a
mail that isn't UTF-8 is still an email), then the backend's text check, then the name.

| Name | Kind |
|---|---|
| `a.md`, `A.MD`, `a.markdown` | note |
| `a.html`, `a.htm` | HTML page |
| `a.eml`, `A.EML` (UTF-8 or not) | email |
| `a.base`, `A.BASE` | base (Read: its table; Write: its YAML) |
| `a.mdx`, `a.txt`, `a.py`, `Dockerfile`, `a.unknown` | code file (`.txt`, `.unknown`: plain text) |
| `a.svg`, `a.png` | media file |
| `a.pdf`, `a.zip`, text that isn't UTF-8 | binary file |

```mermaid
classDiagram
    class VaultFile {
      path
      binary
    }
    class TextFile {
      editable
    }
    class Note {
      modes: Write | Read
      frontmatter
      outline
    }
    class CodeFile {
      language?
    }
    class HtmlPage {
      modes: Write | Read
    }
    class MediaFile
    class BinaryFile
    class Email {
      subject
      headerBlock
      body?
      inlineImages
      attachments
    }
    VaultFile <|-- TextFile : text, not in media table
    VaultFile <|-- Email : .eml (UTF-8 or not)
    VaultFile <|-- MediaFile : media table (incl. .svg)
    VaultFile <|-- BinaryFile : other bytes
    TextFile <|-- Note : .md / .markdown
    TextFile <|-- HtmlPage : .html / .htm
    TextFile <|-- CodeFile : any other name
    class Chat {
      lastEntry
      contextUsage?
    }
    class AIReply {
      model
      tokens
    }
    class Model {
      contextWindow?
    }
    Chat "1" --> "*" AIReply
    AIReply --> Model
    Chat ..> AIReply : contextUsage = last reply's tokens / its model's window
```

### Where an upload lands

```mermaid
flowchart TD
    S{Uploaded from?}
    S -->|chat composer| SF["Sources/upload-YYYY-MM-DD-HHMMSS/<br/>(new per message; Sources/ case kept)"]
    S -->|"editor: button or drop"| O{page in its own folder?<br/>dir/stem/stem.md or dir/x/index.md}
    O -->|yes| OF[the page's folder]
    O -->|"no: flat page dir/stem.md"| MV[move the page to dir/stem/stem.md,<br/>rewrite path-form links]
    MV --> OF
    OF & SF --> NAME[upload name, -2, -3 … if taken anywhere<br/>in the vault, case-insensitively]
```

Images a moved page already embeds stay where they are: bare embeds find them by name, relative ones get one `../`
more.

## Actors

| Actor | What it can do |
|---|---|
| **Operator** (the same person as the user, on the Mac) | Cuts releases, deploys them to the targets, holds the vault passwords (Keychain) and gets the alerts. |
| **User** (single person, holds the bearer token) | Switch between vaults; as admin (same person today) manage vaults and settings in admin mode, watch usage and server, connect Instagram, start an ingest with one tap, drop folders into `Input/` or delete them, read and edit notes, upload photos and PDFs (button or drop; the first upload to a flat page moves it into its own folder), attach them to prompts, search, chat with the AI, review diffs, discard, commit and push, resolve conflicts. Uses the app as a PWA on phone, iPad and desktop. |
| **AI** (opencode agent, on the user's behalf) | Inside one vault root only: read notes; write notes unless the vault is in conflict (then read-only); open one note in the user's editor when the user asks to see it (also in conflict). Receives attached images and PDFs as message content when its model reads them. With Web access on: web search, and web fetch of known URLs (also in conflict); outside a conflict also save a known URL's image, video, audio or PDF as a new vault file (media download). Follows a command's instructions; in a research plan turn it scouts only a little and stops for the user's reply. Offers a known URL to the user as an Open chip when asked to show a page (also with Web access off and in conflict). Outside a conflict, moves a ready input item from `Input/` to `Sources/` (`move_to_sources`). It can't run shell commands (a skill's shell snippets are never run), fetch or offer URLs it built itself, reach internal hosts, read `.env` files, edit `.git` or harness config, create other binary files, overwrite a media file, commit or push. |
| **Vault author** (whoever pushes to the repo) | Adds commands by adding skills to `.agents/skills/` (or to `.claude/`, which the agents move picks up on the next pull). A skill is instructions for the AI, not code. Owns the vault's `ingest` skill; the app ships none. |
| **Ingest service** (compose service `ingest`) | Fetches the mails of each ingest profile's Gmail label into the vault's `Input/` and resolves their links (web pages, PDFs with OCR, YouTube, GitHub, Instagram) into sibling items. Touches an item only while it has open links; never commits, never moves anything to `Sources/`. Sees only `Input/` and `Sources/` of the configured vaults on a target. In worker mode it hands Instagram jobs to workers, keeps their results and failure markers, and maps a result into `Input/` (ingest-email stays the only writer there). |
| **Gmail** | Holds the ingest profiles' labels; the ingest service reads the top label and moves each mail once, to `/processed`, `/rejected` (sender not allowed) or `/failed`. Never touched by the AI's ingest. |
| **Instagram** | Serves posts and Reels to the Instagram worker (worker mode) or to the ingest service with the session made in admin mode › Secrets & keys › Instagram (local mode); may ask for a 2FA or challenge code, reject a session, rate-limit, or block a data-centre IP. |
| **Instagram worker** (on the user's Mac or Linux machine) | Claims one Instagram job at a time from the server with the worker token, scrapes it with its own Instagram session (paced by instascraper: active hours, day ceilings), uploads the result or reports a failure, and reports its state. Never sees a vault; its session never leaves its machine. Installed, logged in and kept awake by the user. |
| **User's browser** | Loads a page the user opened from an Open chip, with the user's own cookies and network. |
| **Device (iOS)** | Converts HEIC photos to JPEG when the picker's accepted types are an explicit list without HEIC. |
| **Search backend (Exa)** | Receives the AI's web search queries; returns results. |
| **Public web** | Serves fetched pages; untrusted. |
| **Obsidian / other git clients** | Change the same GitHub repo from other devices; their changes arrive on the next pull and can cause a conflict. |
| **GitHub** | Hosts the vault repos; the backend clones, fetches and pushes with the GitHub token, and asks `GET /user` to test it. |
| **LLM provider** (the environment's gateway: OpenRouter everywhere, in production, dev, prodtest and tests) | Runs the model behind opencode. Sees the prompts, the note content the AI reads, and every image or PDF the user attaches or the AI reads. |

## Processes

### Attach a vault

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant B as Backend
  participant G as GitHub
  U->>W: Add vault (repo, branch, root)
  W->>B: POST /vaults
  B->>G: shallow, blobless fetch of the branch (token)
  alt repo or branch unreachable / root missing
    B-->>W: 422 repo-unreachable / root-missing
    W-->>U: inline error, nothing attached
  else Sources/ or Wiki/ missing
    B-->>W: 409 missing-folders [Sources, Wiki]
    W->>U: "Create folders?"
    alt Don't attach
      W-->>U: form stays filled, nothing attached
    else Create folders
      W->>B: POST /vaults createFolders=true
      B-->>W: 202 (vault stored, cloning)
      B->>B: clone, then write .gitkeep in each missing folder
    end
  else all present
    B-->>W: 202 (vault stored, cloning)
  end
```

The created folders are uncommitted changes until the user commits (ADR 0001). A failure after the preflight (network
drop, disk full) is a normal `clone-failed` vault with Retry and Edit.

### Edit a note

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant B as Backend
  U->>W: types in Write mode
  W->>W: mirror to local draft
  W->>B: PUT file {content, version} (1.5 s after last keystroke)
  alt version matches
    B-->>W: new version
    W->>W: drop draft, "Saved"
  else file changed meanwhile (stale save)
    B-->>W: 409 stale
    W->>U: "Note changed elsewhere": reload or overwrite
  else vault in conflict
    B-->>W: 423
  end
```

### Resolve an embed

The same rules Obsidian uses. The wikilink form resolves like a `[[link]]` (the target keeps its extension); the
Markdown form is a path relative to the note.

```mermaid
flowchart TD
    E{Embed form?}
    E -->|wikilink form| W[target = text before the bar<br/>width = number after the bar]
    W --> R1[resolveWikilink: exact path,<br/>path suffix, then basename:<br/>note's folder first, then<br/>shortest path, then A–Z]
    E -->|Markdown form| P{http:, https:,<br/>data: or //?}
    P -->|yes| L[Left as a link:<br/>remote images stay blocked]
    P -->|no| R2[URL-decode, resolve against<br/>the note's folder, normalize ..]
    R2 --> IN{inside the vault<br/>and in the file list?}
    R1 --> K
    IN -->|yes| K{media kind?}
    IN -->|no| MISS[File card: missing]
    R1 -->|no match| MISS
    K -->|image / video / audio| PLAY[Player]
    K -->|none: a note| NOTE["Shown as a [[link]]<br/>(no transclusion)"]
    K -->|none: pdf, other| CARD[File card]
```

In chat there is no note path: relative paths resolve from the vault root.

### Show a media file

```mermaid
sequenceDiagram
    participant U as User
    participant W as Web app
    participant C as Object-URL cache
    participant B as Backend
    U->>W: opens a note with ![[clip.mp4]]
    W->>W: render: embed → placeholder with data-path
    W->>C: objectUrl(vault, clip.mp4)
    alt cached
      C-->>W: blob: URL
    else not cached
      C->>B: HEAD /raw?path=clip.mp4 (Bearer)
      alt Content-Length > 50 MB
        C-->>W: too large → file card with Load anyway
      else
        C->>B: GET /raw?path=clip.mp4
        B-->>C: bytes (Content-Type video/mp4)
        C-->>W: blob: URL
      end
    end
    W->>U: <video src=blob:… controls playsinline>
```

### The mode preference

```mermaid
stateDiagram-v2
    [*] --> Write: new browser
    Write --> Read: user taps Read
    Read --> Write: user taps Write
    Write --> Write: open any note, reload
    Read --> Read: open any note, reload
    note right of Read
      Opening a code, media or binary
      file shows the file and leaves the
      preference unchanged.
    end note
```

No navigation changes the mode; only the Write/Read toggle does. HTML pages follow the same machine on their own
**page mode preference**, starting in Read; a toggle on one kind never changes the other's. A hit position in an HTML
page (search hit, AI open at a line) shows its source for that opening, and the page mode preference stays.

### Back to the previous file

```mermaid
sequenceDiagram
    actor U as User
    participant N as Note pane
    participant H as Browser history
    U->>N: open A.md (tree)
    N->>H: push #/v/A.md {prev: null}
    U->>N: tap [[B]]
    N->>H: push #/v/B.md {prev: "A.md"}
    Note over N: arrow shown (B's entry names a previous file)
    U->>N: tap ↩
    N->>H: history.back()
    H-->>N: popstate #/v/A.md
    N->>U: A.md at the place it was left
    Note over N: arrow hidden (A's entry has prev: null)
```

### Jump to a heading

```mermaid
sequenceDiagram
    participant U as User
    participant P as Outline sheet / panel
    participant N as NotePane
    U->>P: tap "Contradictions" (line 212)
    alt Write mode
      P->>N: jumpTo(212)
      N->>N: editor.gotoLine(212, focus: false, align: start)
    else Read mode
      P->>N: jumpTo(212)
      N->>N: scrollToLine(pane, 212, top)<br/>block of line 212 gets "hit" for 1.5 s
    end
    N-->>P: phone or tablet: close
    Note over N: no history entry, cursor unchanged
```

### Edit a property

```mermaid
flowchart TD
    A[User changes a field] --> B[Frontmatter text the form was built from<br/>= frontmatter in the editor now?]
    B -->|no: AI or pull changed it| R1[Nothing written, a toast;<br/>the form rebuilds from the new text]
    B -->|yes| C[Compute the edit on that text]
    C --> D{Invariant holds?<br/>parses without errors,<br/>other properties unchanged,<br/>only the touched lines differ,<br/>new value reads back as intended}
    D -->|no| R2[Refused edit:<br/>toast + YAML lines, nothing written]
    D -->|yes| E[One editor change]
    E --> F[Autosave, drafts, undo<br/>as for typing]
```

### Which schema applies

```mermaid
flowchart TD
    V[Vault activated, or files-changed<br/>names .karpathy/schema.json] --> G[GET /file .karpathy/schema.json]
    G -->|404| DS[Default schema]
    G -->|200| P{Valid JSON<br/>and valid shape?}
    P -->|no| T[Toast once per problem:<br/>schema file ignored] --> DS
    P -->|yes| VS[Vault schema]
    DS & VS --> A{Note path inside<br/>one of appliesTo?}
    A -->|yes| VAL[Kinds from the rules, validate]
    A -->|no| INF[Kinds from values, no flags]
```

### AI turn

1. The user sends a prompt; the backend queues the turn (one running turn per chat, chats side by side; the queue survives restarts). A
   prompt sent while its chat's turn runs waits behind it and starts when it ends (#155).
2. Before the turn starts the backend **pulls** under an exclusive lock, then downgrades to a shared lock without
   letting any other git operation in between. Next to another chat's running turn it joins that shared lock without a
   pull (#174).
3. opencode runs the turn with the `vault` agent (or `vault-readonly` while in conflict). The prompt carries a hidden
   first line with the user's **local time** ("User's local time: Thursday 2026-10-15 23:41, Europe/Berlin (UTC+02:00),
   locale de-DE", taken when the turn is sent, in the zone the browser sent, else the `timezone` setting), so "today"
   and dates in note names are the user's. Reads and writes stream to
   the UI as tool chips; written paths join the AI-touched set and get an AI stamp. An **open request** (`open_note`) that completes
   opens the note in the editor: on the wide layout right away, on a phone or in the tablet overlay when the turn
   ends (only the last one of the turn); while the user is editing, a notice and the "opened" chip show it instead.
4. With **Web access** on, the turn may also web search and web fetch known URLs through the egress proxy; each
   call streams as a web chip. A fetch of an unknown URL fails as a tool error and the turn goes on. Outside a
   conflict the AI may also **media download** a known URL into the vault (`save_url`, a new file, counted as a fetch)
   and then edits the note to embed it.
5. The lock is released when opencode reports the session idle. Changes stay uncommitted.

A prompt that starts with the name of one of the vault's commands is a **command turn** ([below](#command-turn)); the
`open_url` tool offers a page the same way `open_note` opens a note, but only on a tap ([Link offer](#link-offer)).

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant B as Backend
  participant O as opencode
  U->>W: "show me my reading list"
  W->>B: POST prompt
  B->>O: prompt (agent vault / vault-readonly)
  O->>O: read / glob to find the note
  O->>O: open_note("Lists/Reading.md") → file exists → "opened"
  O-->>B: tool part completed
  B-->>W: part {tool call, opens: true, path}
  W->>W: wide: openNote(path) now
  Note over W: phone / tablet overlay: waits until the turn ends, then opens
```

### Browser call

1. During a turn the AI calls a browser tool (`user_location`); the tool waits for an answer, up to 90 s.
2. The backend announces the call on the vault event stream (`browser-call`: chat, call id, tool, answering tab,
   deadline). The chip shows "open the app to share your location".
3. The answering tab (the one that sent the prompt) asks the browser (`navigator.geolocation`; the browser's own
   permission prompt appears the first time) and posts the result. Every other tab ignores the event.
4. The backend validates the result against the tool's schema, hands it to the waiting tool once and announces
   `browser-call-done`. The tool turns it into text for the model ("The user is at 48.137154, 11.576124 (accuracy ±12 m,
   fix 3 s old)." or a refusal) and names its own chip ("used your location (±12 m)", "location not shared").
5. No answer by the deadline (tab closed, phone locked, prompt ignored): the tool returns "the user's device did not
   answer", the AI asks the user, and the chip says "no answer from your device". The turn's end closes every call.

```mermaid
sequenceDiagram
  participant O as opencode (tool)
  participant B as Backend
  participant W as Answering tab
  O->>O: user_location waits
  B-->>W: vault event browser-call
  W->>W: navigator.geolocation (permission prompt the first time)
  W->>B: POST result
  B->>O: answer (once)
  O->>O: continues the reply with the position
```

### Chat title

A chat's title follows the chat (#148):

```mermaid
stateDiagram-v2
    [*] --> Preliminary: first prompt sent
    Preliminary --> Generated: turn 2 ends (title model)
    Generated --> Suggested: turn 10·k ends, drifted
    Suggested --> Generated: Rename (suggestion becomes the title)
    Suggested --> Generated: Keep (suggestion dropped)
    Suggested --> Suggested: next drift check replaces it
```

The job runs when a turn ends and never blocks or fails a turn. A rename by the user or a deleted chat while the title
model works wins: nothing is written. Chats older than the feature get their first drift check at their next multiple of
10 turns. There is no free rename: the only way to a new title is accepting a suggestion.

### Command turn

```mermaid
sequenceDiagram
  actor U as User
  participant App
  participant AI
  U->>App: types "/" → palette lists the vault's commands
  U->>App: picks "query", types "what is RAG?", sends
  App->>App: queue, pull (refresh the command list if a skill changed)
  App->>AI: "/query what is RAG?" + hidden: query skill instructions
  AI-->>App: reads Wiki pages (chips), answers
  App-->>U: bubble "/query what is RAG?", reply with citations
```

The text must start with `/name` and `name` must be in the vault's command list; `$1`…`$N` and `$ARGUMENTS` in the
skill take the words after the name. The skill's text is sent as written: shell snippets (`` !`…` ``) and `@file`
references in it stay plain text.

### Research run

```mermaid
stateDiagram-v2
  [*] --> Plan: /research topic
  Plan: Plan turn (≤ 3 searches, ≤ 2 fetches)
  Plan --> Waiting: AI writes plan note, 3–6 sub-questions
  Waiting --> Run: user edits the note (optional), replies "go"
  Waiting --> [*]: user does something else
  Run: Run turn (≤ 20 searches, ≤ 20 fetches, ≤ 8 sources)
  Run --> Done: all questions answered
  Run --> Paused: caps or source limit reached
  Paused --> Run: user replies "continue"
  Paused --> [*]: user stops
  Done --> [*]: Research/ + Sources/ + Wiki/ changes, uncommitted
```

`/research <plan note or its topic>` skips the plan and resumes in any chat. The run leaves a plan note
(`Research/…`, questions ticked, linking the answering pages), source files (`Sources/…`, with `url`) and wiki pages
citing them, all uncommitted for the user's review. The app never asks for approval inside a turn: the user's next
message is the confirmation.

### Agents move

```mermaid
flowchart LR
  T["clone, pull or open"] --> D{"CLAUDE.md, .claude/skills/*<br/>or .claude/commands/*.md?"}
  D -- yes --> M["CLAUDE.md → AGENTS.md (imports pasted in),<br/>CLAUDE.md = @AGENTS.md,<br/>skill folders moved, foo.md → foo/SKILL.md,<br/>.claude/skills = link to ../.agents/skills"]
  M --> NT["notice: Moved to the .agents standard · Review"]
  NT --> C["uncommitted changes → review → commit"]
  C --> MAC["Mac: Claude Code reads @AGENTS.md, follows the link"]
  M --> P["palette lists the skills"]
  D -- no --> N[nothing]
```

A name present in both places is not moved; the notice lists it. `.claude/commands/` is removed only when every file in
it was moved. Files pasted into `AGENTS.md` stay where they are; the notice offers deleting them. A gitignored file is
never pasted (`AGENTS.md` gets committed). Discarding the changes undoes the move until the next pull.

### Link offer

```mermaid
sequenceDiagram
  actor U as User
  participant App
  participant AI
  U->>App: "open the video linked in my reading list"
  App->>AI: turn
  AI->>AI: read Lists/Reading.md (URL becomes known)
  AI->>App: open_url("https://youtube.com/watch?v=…") → known → offered
  App-->>U: Open chip "open youtube.com/watch?v=…"
  U->>App: taps the chip
  App->>U: new browser tab with the page
  Note over AI,App: open_url("https://evil.example/?d=…") → "URL not in this chat", no chip
```

| | Fetched chip (`webfetch`) | Open chip (`open_url`) |
|---|---|---|
| What happens | The server downloads the page into the chat (up to 5 MB) | Nothing is downloaded; the user's browser opens the page on tap |
| Needs Web access | yes | no |
| Counts against the fetch cap | yes | no |
| Pages behind a login, videos, apps | fail or come back empty | open with the user's own browser session |
| URL rule | known URL | known URL |

### Ingest an input item

```mermaid
stateDiagram-v2
  [*] --> Arrived: mail fetched / user drops a folder
  Arrived --> Resolving: has unresolved_links
  Arrived --> Ready: no open links
  Resolving --> Resolving: retry (≤ 5 attempts)
  Resolving --> Ready: every link resolved or failed
  Ready --> Ingested: AI writes wiki pages,<br/>then move_to_sources
  Ingested --> [*]: in Sources/, cited by Wiki pages
  Ready --> Discarded: user deletes / discards
  Resolving --> Discarded
```

- **Arrived, Resolving and Ready all count** in the input count. The ingest skill skips items that still have
  `unresolved_links`, says so and leaves them for the next run.
- A resolved link becomes a **sibling item** (`insta-…/` next to `mail-…/`), ingested on its own; the mail's
  `resolved_links` names it by folder name, so the reference survives the move to `Sources/`.
- The skill cites the final path `Sources/<name>/<name>.md` in the pages it writes, then moves the item, and finishes
  one item (pages, then move) before the next, so **Stop** leaves finished items in `Sources/` and the rest untouched in
  `Input/`.

Who does what:

```mermaid
flowchart TB
  subgraph Server
    IS[Ingest service] -->|create items,<br/>update link state| IN[(Input/)]
    AI[AI turn /ingest] -->|read| IN
    AI -->|write| WK[(Wiki/)]
    AI -->|move_to_sources| SR[(Sources/)]
    BE[Backend] -->|watch, list| IN
  end
  GM[Gmail label] --> IS
  WEB[Websites, YouTube, GitHub,<br/>Instagram in local mode] --> IS
  IW[Instagram worker<br/>user's machine] -->|results, via backend| IS
  IG[Instagram] --> IW
  U[User] -->|tap Ingest| AI
  U -->|commit + push| GH[(GitHub)]
  GH -->|pull| MAC[Mac: Obsidian,<br/>Claude Code]
```

- **Ingest service:** fetches and resolves; owns an item while it has open links.
- **AI (the vault's `ingest` skill):** interprets; owns an item once it is ready; the only one that moves items to
  `Sources/` (in Claude Code on the Mac the skill uses `mv` instead of the tool).
- **User:** taps Ingest, reviews and commits; may drop items into `Input/` or delete them.
- **Mac:** fetches nothing into a vault; a git clone like any other. It may still feed the queue (a folder in
  `Input/`, pushed) and run the vault's `ingest` skill in Claude Code. It may run an **Instagram worker**, which
  scrapes for the server and uploads to it, never into a clone.

**An Instagram link in worker mode:**

```mermaid
stateDiagram-v2
    [*] --> Waiting: item arrives with an Instagram URL
    Waiting --> Leased: a worker claims the shortcode
    Leased --> Waiting: release, or the lease times out
    Leased --> ResultInDropbox: worker uploads the result
    Leased --> BackingOff: non-permanent failure (count + 1)
    BackingOff --> Waiting: min(count, 24) h passed
    Leased --> FailedPermanently: permanent failure, or the 5th failure
    ResultInDropbox --> Resolved: next resolve round maps it into Input/insta-…
    FailedPermanently --> Failed: next resolve round gives up (failed_links)
    Resolved --> [*]
    Failed --> [*]
```

`Waiting`, `Leased`, `BackingOff` and `ResultInDropbox` are all the same in the mail's frontmatter: an entry in
`unresolved_links` with unchanged `attempts`, its `reason` `worker` or the failure's reason while backing off. A
resolve round that only waits leaves `index.md` byte-identical. The server tells the states apart in its queue counts.
A worker checks its pacing (active hours, day ceilings, instascraper's activity ledger) **before** it claims, so a
sleeping or resting worker holds no lease.

**Gmail labels** (`MyLife` as the example; each profile has its own). Only the top label is read; each mail leaves it
in the same fetch run, once:

| Moved to | When |
|---|---|
| `MyLife/processed` | its folder (`index.md`, `original.eml`, attachments) is in `Input/`; its links are resolved later and don't change the label |
| `MyLife/rejected` | the sender is not in the profile's allowed senders (checked before the mail is read; a profile with an empty list is refused as a config error); nothing is written |
| `MyLife/failed` | fetching, parsing or writing it failed (logged) |

A mail whose folder was written but whose label move failed stays in the top label; the next run recognizes it by
`message_id` and writes nothing twice.

### Enter and leave admin mode

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  U->>W: gear / Manage vaults… / Edit vault
  W->>W: save the open note, remember the user-mode hash
  W->>W: hash → #admin/<section> (push)
  U->>W: picks sections (replace; on the phone list → section is a push)
  U->>W: Done (Esc on wide and tablet, or Back)
  W->>W: hash → remembered #/<vault>/<path>
```

Entering saves the open note first; a stale or deleted note (dialog or toast) keeps the user in user mode, an offline failure doesn't (the draft is kept locally). Panes stay mounted underneath, so streaming
replies and the event stream go on. After a reload straight into `#admin/…` nothing is remembered: Done goes to the
last vault. If the vault that was active was removed in admin mode, Done doesn't go back through its route: the app stays where
it is.

### Take a metrics sample

The backend primes its CPU reading at start and takes the first sample at once, then every 30 s: CPU % from the
difference of the CPU times since the previous sample, memory from the host kernel (what the container sees in
`/proc`), 1-minute load, the free space of the vaults and config volumes, and whether opencode answers. The sample is
appended to memory and, one line, to `metrics.jsonl` (mode 0600); samples older than 7 days are dropped and the file is
rewritten atomically at most once an hour. An unreadable history file starts the history empty; a torn last line is
skipped.

### Report token usage

On request (7 or 30 days) the backend lists every session of every vault's directory in opencode (children
included), reads the assistant messages of sessions that changed since the last read (cached by the session's
`time.updated`; a session whose last reply is unfinished isn't cached) and sums tokens and cost by day (the deployment's
timezone), model and vault. Only message metadata is read, never text. A vault that fails is left out, not the report.

### Commit

1. The user opens the commit dialog; the app flushes the open note and asks for a proposed message (a tool-less AI
   agent, 15 s timeout, fallback "Update N files").
2. The backend takes the exclusive lock, **pulls**, checks that the set of changed paths is still the one the user
   reviewed (else 409 `changes-moved`), commits everything in the vault root (with the AI trailer if needed) and pushes.
3. A failed push leaves an **unpushed commit**, retried on the next pull or by the user. If GitHub moved on
   meanwhile, that pull turns it back into uncommitted changes; files of unpushed commits with the AI trailer
   rejoin the AI-touched set, so the next commit carries the trailer again.

### Pull and conflict

```mermaid
flowchart TD
  F[fetch origin/branch] -->|fails| OFF[offline: keep working, show pullError]
  F --> M{upstream moved?}
  M -->|no| P[push unpushed commits] --> OK[ok]
  M -->|yes| U{unpushed commits?}
  U -->|yes| R[reset --mixed to merge-base:<br/>they become uncommitted changes]
  U -->|no| S
  R --> S{uncommitted changes?}
  S -->|yes| ST[stash incl. untracked,<br/>except Input/] --> FF
  S -->|no| FF[fast-forward to origin]
  FF --> POP{stash pop clean?}
  POP -->|yes| OK
  POP -->|no| C[CONFLICT: writes blocked,<br/>user's version shown, stash kept]
  C --> RES[user resolves each file:<br/>mine / theirs / both]
  RES -->|last file| OK
```

**Counts on both sides.** The pill's three numbers are independent: "N uncommitted" (files, working tree vs HEAD),
"N unpushed" (commits in HEAD, not on GitHub) and "N incoming" (files GitHub changed since the shared commit, as of
the last fetch). Files, not commits, so Obsidian Git's frequent auto-commits to five notes read "5 incoming".

| Situation | Pill | A tap on "incoming" |
|---|---|---|
| Clean, GitHub moved on | `● All committed · 2 incoming` | Fast-forward. |
| Uncommitted changes, GitHub moved on | `● 3 uncommitted · 2 incoming` | Stash, fast-forward, re-apply; a clash → conflict. |
| Unpushed commit, diverged | `● All committed · 1 unpushed · 2 incoming` | The unpushed commit becomes uncommitted changes, then as above. |
| GitHub changed only files outside a subfolder vault root | no segment | Nothing; the next pull brings them in silently. |
| Fetch failed | last count, `· offline` | The pull fails too and keeps `· offline`. |
| Conflict | `● Conflict` | Segment hidden; resolve first. |
| AI turn running | `● AI working… · 2 incoming` | Disabled; the turn's own pull takes them in. |

**Background fetch.**

```mermaid
stateDiagram-v2
    [*] --> Idle: a browser connects to the event stream
    Idle --> Fetching: on connect, then every 2 min
    Fetching --> Idle: done (count and pullError updated)
    Idle --> Skipped: a git operation holds or waits for the lock
    Skipped --> Idle: next tick
    Idle --> [*]: last browser disconnects
```

- Only while someone looks: per vault, while at least one browser is connected to its event stream. The app connects
  only to the active vault, and reconnects when it comes to the foreground or back online; each connect fetches once.
- Never in the way: it runs next to saves and AI turns, skips while a git operation holds or waits for the vault, and
  doesn't change `busy`. At most one per vault at a time; a connect during a fetch joins it.

**The user's pull.** A tap on the incoming count first saves the open note's pending text, then runs the same pull as
open, commit and turn (one pull for a double tap). It is refused during a conflict (423) and not offered during an AI
turn. A success toasts "Pulled N changes from GitHub"; changed files reload through the usual file events.

"Both" keeps the user's version at the path and writes GitHub's next to it as `<name>.conflict-YYYY-MM-DD.md`.

## Rules and constraints

- **Admin mode shows no secret value:** no value and no part of one leaves the server, except the GitHub token's last
  four characters. Admin mode shows nothing per vault outside the Vaults section; usage names vaults only as grouping.
  Everything a user needs, switching vaults included, stays in user mode, so restricting admin mode to an admin role
  takes nothing away from users.
- **Usage is what opencode stored:** a deleted chat no longer counts. Metrics describe the machine the backend container
  runs on (on a dev stack: Rancher Desktop's VM).
- **File kind by name, not content:** `notes.md` is a note even if it holds code, `notes.txt` a code file even if it
  holds Markdown (table in [File kinds](#file-kinds)).
- **A rendered HTML page is inert:** its Read mode never runs scripts, submits forms or contacts other hosts, and sees
  nothing of the app (no token, no storage). What can't load shows as a link or is left out.
- **Back = browser Back:** the back arrow keeps no stack of its own, so arrow, browser Back, swipe-back and the mouse's
  back button always agree; it shows only for a previous file of the same vault.
- **Context per reply's model:** a chat's context usage is its last AI reply's tokens against the window of the model
  that reply ran with; once a chat has such a reply, the composer always shows the meter.
- **The AI never commits or pushes** ([ADR 0001](../../docs/adr/0001-user-triggered-commits.md)); only the user's
  commit does, and it records **all** uncommitted changes of the vault root (no partial staging).
- **Everything is scoped to the vault root:** file access, search, git status/diff/add, and the AI's session
  directory. Changes outside the root are invisible.
- **Conflict blocks writes:** saves, deletes, discards, commits, uploads, moves and the user's pull are refused (423);
  AI turns run read-only; repo, branch or root changes and vault removal are refused.
- **A fetch never changes the vault's files,** its uncommitted changes, its unpushed commits or its conflict state;
  only a pull does. **No automatic pull,** not even on a clean tree: a background fetch only updates the incoming
  count, and a file never changes under the reader's eyes without a tap (or open, commit, turn).
- **The incoming count is GitHub's side only:** files inside the vault root that GitHub's branch changed since the last
  commit it shares with HEAD; unpushed commits and uncommitted changes don't change it. Offline keeps the last count.
- **The open note warns when it is incoming** ("Changed on GitHub · Pull" above the editor); editing stays allowed,
  the pull's conflict flow protects the text.
- **Optimistic concurrency everywhere:** saves, deletes and discards carry the file version they started from; a
  commit carries the paths the user reviewed.
- **No data loss on pull:** unpushed commits are folded back into uncommitted changes; during a conflict the stash is
  kept until every file is resolved.
- **A vault is attached only after a passing preflight.** Unreachable repo or branch and a missing vault root are
  refused and nothing is stored. Missing `Sources/` / `Wiki/` are created only with the user's consent, as uncommitted
  placeholders. Changing repo, branch or root of an existing vault (PATCH) has no preflight.
- **Removing a vault deletes only the local clone** (never the GitHub repo) and requires no uncommitted changes and no
  unpushed commits. Changing repo, branch or root has the same precondition.
- **New file names** may not contain `<>:"|?*\` or control characters, may not be Windows-reserved names, end in a dot
  or space, differ from an existing file only by case, or be harness config. Upload names also avoid `#^[]|` (they
  break wikilinks) and leading dots.
- **Chat is disabled** in vaults that contain harness config.
- **The AI opens a note only when the user asks to see it**, never on its own after writing. Any file the file tree
  lists can be opened (media files in the media view, other binaries as a file card); dot-paths and `.git` can't. Opening is not a change: it never
  joins the AI-touched set and works during a conflict.
- **One live open moves the UI once:** a replayed or reloaded call doesn't open again; a call that completed while the
  stream was down still opens when the chat reloads. While the user is editing (editor focused or unsaved text), the
  AI never switches the note; a blocked switch (stale save, deleted note) is not retried.
- **The main pane is a per-browser preference:** swapping only moves the two columns (CSS), so a running turn, typed
  text, focus, scroll and undo history survive; closing the chat or leaving the wide layout keeps the preference.
- **An embed never changes the note text.** Write mode shows the embed as a block below its line and keeps the raw
  `![[…]]` text editable. Note transclusion (`![[Other note]]`) renders as a link.
- **Media kind comes from the extension only.** The backend sends the media table's Content-Type with `nosniff`; any
  other file goes out as `application/octet-stream` (PDF as `application/pdf`) with `Content-Disposition: attachment`,
  so the browser never renders it.
- **SVG is only ever shown inside `<img>`** and is sanitized before it becomes a blob URL; its file card downloads it
  and never opens it as a page. **Open** exists only for `.pdf`, as a blob the app typed `application/pdf`.
- **Remote images stay blocked:** `![](https://…)` renders as a link (no tracking pixels from git-sourced notes).
- **Duplicate names:** a basename match prefers the note's own folder, then the shortest path, then A–Z. Embeds and
  `[[links]]` resolve the same way.
- **The width after the bar** (`|300`, `|300x200`, height ignored) applies to images, videos and audio alike; other
  text after the bar is the caption (`alt`).
- **Tapping an embedded image** (Read or Write mode) opens that media file in the note pane; video and audio keep
  their controls.
- **Place:** Back to a note seen in this session returns to where the user left it; switching Write ↔ Read keeps the
  same source line (per top-level block). A new open lands at the top or its hit position.
- **The user may upload images and PDFs** (uploadable files, at most 50 MB), with the button or by dropping them on
  the note. An upload creates a new file and never overwrites one; existing files that aren't notes can't be
  replaced or edited; the AI creates binary files only by a media download (new media files and PDFs from a known URL); pasting images is not built. Offline, nothing can be uploaded
  and media isn't available.
- **A page with attachments lives in its own folder.** The first editor upload to a flat page moves it there and
  rewrites, in the same step, the path-form links to it and the relative links inside it. The move is refused while
  an AI turn runs, or when the target exists or `dir/stem` is a file; a refused move uploads nothing. Every check runs
  before the first write. The app moves pages only in this case; there is no general rename.
- **Editor uploads go next to an existing page:** the target must be an existing `.md`, outside hidden folders, with a
  name every clone can hold. Chat uploads go into a new `Sources/upload-…/` folder per message (`Sources/` matched
  case-insensitively, its spelling kept).
- **Obsidian's settings are not read:** uploads always go to the own folder and are embedded as `![[name]]`.
- **Uploads, moves and rewritten links are the user's uncommitted changes**, never AI-touched; a moved page that was
  AI-touched keeps the mark under its new path. Uploads and rewritten notes get a human stamp; a moved page keeps
  its stamps under the new path.
- **Edit stamps:** the AI stamp is set when the AI writes a file in a turn; the human stamp on every save, new note,
  upload and link rewrite in the app. Commits keep both. A discard drops the stamps newer than the file's last
  commit (those describe the undone write) and keeps the older ones. Stamps of files that are gone are dropped the
  next time the file list is built, but not while a sync runs or the vault is in Conflict (files can be missing for
  a while then). Removing or replacing a vault drops all its stamps. A pull stamps nothing: pulled commits count
  through git history.
- **The outline and the note info never change the note.** One parser, one list, positions by source line, the same
  in both modes. While typing they refresh after a pause, never per keystroke.
- **A form edit is a text edit of the touched property's lines,** made through the editor; every other byte of the note
  stays ([ADR 0005](../../docs/adr/0005-frontmatter-edits-through-the-yaml-cst.md)). If it can't, it is refused and
  nothing is written. Keys that read the same on screen (`1` and `"1"`) make the frontmatter unreadable in the form.
- **The hidden frontmatter can't be typed into:** cursor moves and select-all stop at the body; a typed or deleted
  change that would reach the hidden lines is dropped and the lines are shown.
- **Never fix silently.** Schema violations are shown; values change only when the user changes them. Unknown
  properties are kept and shown in their place. `updated` is never bumped by the app ("Today" sets it on a tap).
- **Wikilinks the app writes into YAML lists are quoted** (`"[[x]]"`); bare names stay bare in a bare list.
- **A commit with the AI trailer counts for neither author** in git history: it mixes both, and the stamps say who
  wrote which file. History from before edit stamps existed has no AI dates.
- **A chat attachment is a path in the vault root,** checked with the raw-file rules (and uploadable, ≤ 20 MB) when
  its turn starts; a missing or refused one ends the turn with an error before anything reaches opencode.
- **Web access off means invisible:** the model sees neither web tool. The commit-message agent never has them.
- **Only known URLs are fetched;** web content never counts as instructions from the user (a rule for us, not a
  promise about the model; the commit review stays the safety net).
- **Vault skill beats app skill, visibly.** On a name clash the vault skill runs; the palette says it replaces
  karpathy.app's skill of that name. Vault and app skills are always marked as such in the UI.
- **One skill folder.** A vault's commands come from `.agents/skills/` only (`.claude/skills/` and Claude Code plugin
  skills are not read; a plugin skill must be copied into the vault). The app moves skills there automatically,
  never over an existing name, and always as uncommitted changes the user reviews.
- **A command is instructions, not code.** The app sends a skill's text to the AI as written; it never uses
  opencode's command endpoint ([ADR 0004](../../docs/adr/0004-commands-as-prompts-not-command-endpoint.md)).
- **Model instructions live in prompt files.** Code loads them and never spells one out as a string. Tool
  descriptions stay next to the tool's signature, and tool output and app skills stay where they are. Prompts change
  only through git and a deploy, never at runtime or from a vault
  ([ADR 0007](../../docs/adr/0007-prompts-as-markdown-files.md)).
- **A chip or the palette only fills the composer;** sending is the user's tap. A `/word` that is no command of the
  vault is plain text.
- **Research plans before the main run, by instruction.** The plan turn scouts at most 3 searches and 2 fetches,
  writes the plan note and stops; the backend gives a `/research` turn the same tools as any turn, so this rests on the
  model, and the hard bound is the web caps (20 searches, 20 fetches per turn). A run that needs more asks, and only
  the user's reply starts the next turn.
- **Sources keep their URL** and are summaries with short quotes, never full pages.
- **Link offers follow the known-URL rule and need the user's tap.** The AI offers a page only when the user asked
  to see one.
- **Nothing in the ingest pipeline commits** (ADR 0001): fetched items, moves and wiki pages are uncommitted changes
  until the user commits. The ingest service never touches git.
- **An item leaves `Input/` only through the ingest skill** (`move_to_sources` in the app, `mv` in Claude Code) or by
  the user deleting or discarding it. The input count at zero means "all ingested", not "all resolved".
- **Two writers in `Input/`, kept apart:** the ingest service writes an item only while it has open links (link state
  rewritten through a temp file and a rename); once ready, the item belongs to the AI and the user.
- **Instagram in worker mode** (ADR 0006): ingest-email is the only writer of `Input/`; the Instagram worker never sees
  a vault, and the ingest service's job API only reads `Input/` and writes under `/state/instagram/`. The server
  never scrapes Instagram itself in worker mode: with no worker, links wait (a session that alternates between a home
  and a data-centre IP is what Instagram flags). A worker's session lives on its machine; one Instagram account per
  worker (warned, not enforced). Waits never count an attempt; only the failure marker counts, once per post.
  Uploads are untrusted: checked for size, file count, names, types, the shortcode and the two required files before
  they reach the dropbox, never partly kept.
- **The pull never moves `Input/`:** its dirty check and stash leave `Input/` out, so waiting items stay where they are
  (the ingest service bind-mounts the folder) while the pull fast-forwards around them.
- **Only production reads real mail:** dev stacks, prodtest and tests have no ingest profiles (the service
  idles), so no other stack takes mails from a real label first.
- **Vault content stays in its language;** the ingest pipeline adds no translation.
- **A browser call is answered at most once:** the first valid answer wins, later ones get `409`; only the answering
  tab answers, other tabs of the same user ignore the event. A turn without a tab id (old PWA, ingest runner) has no
  answering tab.
- **No answer is not a failure the model sees:** at the deadline the tool returns "the user's device did not answer"
  as text, not as a tool error, so the AI asks the user instead of retrying. A refusal ("the user did not share their
  location") is a normal answer too.
- **The AI asks for the position only when the request depends on where the user is** ("near me", "here", local
  weather), by the tool's description (a rule for the model, not enforced). There is no app setting and no per-call
  confirmation: the browser's site permission is the switch.
- **Without a user time zone** (old PWA, ingest runner) the local time uses the deployment's `timezone` setting; an
  invalid zone or locale is dropped, and the line is still sent.
- **The position stays in the user's chat:** it is the tool's output, stored in the opencode session like every tool
  output, and deleted with the chat. It goes to the model provider as part of the context.
- **Single user:** one bearer token, one git identity, one server-wide model.
- **Settings name secrets, never hold them:** `deploy/settings/` is committed to a public repo, so a secret appears
  there only as a secret reference; its value stays in a secret store. Rendered files are generated, never edited.
