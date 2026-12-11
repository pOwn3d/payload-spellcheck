# @consilioweb/payload-spellcheck

> Spelling, grammar and readability checking inside the Payload CMS 3 admin panel, powered by LanguageTool with an optional Claude semantic pass.

[![npm](https://img.shields.io/npm/v/@consilioweb/payload-spellcheck.svg)](https://www.npmjs.com/package/@consilioweb/payload-spellcheck)
[![license](https://img.shields.io/npm/l/@consilioweb/payload-spellcheck.svg)](LICENSE)
[![Payload CMS](https://img.shields.io/badge/Payload%20CMS-3.x-blue.svg)](https://payloadcms.com)

> [!IMPORTANT]
> **Next.js 16 + Turbopack — known issue.** With **Next.js 16** and Turbopack (the default bundler),
> `next build` may fail with `createContext is not a function`. This is a
> [known Payload CMS issue](https://github.com/payloadcms/payload/issues/15429)
> ([discussion](https://github.com/payloadcms/payload/discussions/14330)) — not specific to this plugin.
>
> **Workaround** — in your admin page (`src/app/(payload)/admin/[[...segments]]/page.tsx`):
> ```ts
> export const dynamic = 'force-dynamic'
> ```
>
> And list every `@consilioweb/*` package in `transpilePackages` in `next.config.ts`:
> ```ts
> transpilePackages: ['@consilioweb/payload-spellcheck', /* ...other @consilioweb packages */],
> ```
>
> Next.js 15 works without any workaround.

## About

`@consilioweb/payload-spellcheck` checks the editorial content of your Payload documents where it is
written, instead of after publication: a score and an issue list in the editor sidebar, a dashboard
that scans every document of the configured collections, and a one-click fix that rewrites the
Lexical JSON in place at the exact offset LanguageTool reported.

Spelling and grammar come from [LanguageTool](https://languagetool.org/) — the free public API needs
no key but [forbids automated requests](#limits-of-the-public-api), and a self-hosted instance is a
one-line option. Claude can be enabled on top for what a
grammar checker cannot see (tone, coherence, missing words); it never replaces LanguageTool. False
positives are absorbed by a dictionary that lives half in the config and half in the database, so an
editor can whitelist a brand name without a deploy.

Full release history: [CHANGELOG.md](CHANGELOG.md).

## Table of Contents

- [Features](#features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Engine](#engine)
- [API Endpoints](#api-endpoints)
- [Collections](#collections)
- [Database and upgrades](#database-and-upgrades)
- [Upgrading](#upgrading)
- [Package Exports](#package-exports)
- [Requirements](#requirements)
- [Uninstall](#uninstall)
- [Migration from `@consilioweb/spellcheck`](#migration-from-consiliowebspellcheck)
- [Support](#support)
- [License](#license)

## Features

- **Dashboard** at `/admin/spellcheck` — sortable results table (score, issues, word count,
  readability, last check), expandable rows, per-issue fix / ignore / add-to-dictionary, bulk scan
  with live progress, and a dictionary tab.
- **Sidebar field** in the editor of every target collection — score badge, readability badge, issue
  cards with one-click fix, manual correction, ignore, add to dictionary.
- **Score column** in collection list views (labelled `Ortho`), removable with `addListColumn: false`.
- **Auto-check on save** — non-blocking `afterChange` hook. It skips autosave ticks and the plugin's
  own writes, so typing does not flood the LanguageTool API.
- **LanguageTool engine** — spelling, grammar and punctuation through the free public API (no key
  required), or any self-hosted instance via `languageToolUrl`.
- **Claude semantic pass (opt-in)** — coherence, tone, phrasing and missing words, *in addition to*
  LanguageTool. A Claude failure degrades the result; it never fails the request.
- **Readability analysis** — Flesch-Kincaid (English) / Kandel-Moles (French), computed by every
  check (save, `/validate`, `/fix-all`, bulk scan), stored with the result and displayed in the
  dashboard and the sidebar.
- **Consistency check** — mixed variants of the same term in a document (`TypeScript` vs
  `typescript`, `e-commerce` vs `ecommerce`). Computed, stored on the result and returned by
  `/validate`; no dedicated UI yet.
- **Two-source dictionary** — static `customDictionary` from the config, merged with a
  `spellcheck-dictionary` collection editors manage from the dashboard (add, import, export, search,
  bulk delete), cached in memory for 5 minutes.
- **Offset-based fixes** — a correction is applied at the reported offset, or where the same words
  now sit in the same surroundings, never inside another word; otherwise it is refused and a new check
  is needed. The result is re-read from the mutated document before saving. A pending draft is
  corrected as a draft, leaving the published version untouched. In the editor, save your changes
  first: the sidebar then reloads the form with the corrected document.
- **i18n, sidebar only** — the editor sidebar field and the issue cards it renders follow Payload's
  active locale (French / English). The `/admin/spellcheck` dashboard is **not** translated: its
  labels are French, and the issue cards inside it fall back to their French strings.

## Installation

```bash
# npm
npm install @consilioweb/payload-spellcheck

# pnpm
pnpm add @consilioweb/payload-spellcheck

# yarn
yarn add @consilioweb/payload-spellcheck
```

| Peer dependency | Version | Required |
|-----------------|---------|----------|
| `payload` | `^3.90.0` | yes |
| `@payloadcms/next` | `^3.90.0` | optional — needed for the dashboard view |
| `@payloadcms/ui` | `^3.90.0` | optional — needed for the admin components |
| `next` | 15 (as Payload accepts it) or `>=16.4.1 <17` | optional — needed for the dashboard view |
| `react` | `^19.0.1 \|\| ^19.1.2 \|\| ^19.2.1` | optional — needed for the admin components |

> **Why `3.90.0`?** Payload releases below it carry published critical and high advisories, and a
> vulnerable core is a vulnerable plugin.
>
> **Next.js 15** is still accepted, but on 2026-12-11 every 15.x release that Payload accepts had
> open critical advisories. Prefer Next.js 16.4.1 or later.

An installer binary is shipped with the package. It adds the plugin call to your plugins file
(`src/plugins/index.ts`, `src/plugins.ts`, or a file under `src/` exporting `plugins` as a
`Plugin[]`) and regenerates the import map:

```bash
npx spellcheck-install --collections pages,posts --language fr
```

It edits an `export const plugins = [...]` array, using the TypeScript installed in your project.
When it does not recognise the file, it writes nothing, prints the lines to add and exits with code 1.

## Quick Start

```ts
// src/payload.config.ts
import { buildConfig } from 'payload'
import { spellcheckPlugin } from '@consilioweb/payload-spellcheck'

export default buildConfig({
  // ...
  plugins: [
    spellcheckPlugin({
      collections: ['pages', 'posts'],
      language: 'fr',
    }),
  ],
})
```

Then regenerate the import map:

```bash
npx payload generate:importmap
```

> [!WARNING]
> **Prerequisite — the admin role.** By default every endpoint, the dashboard view **and the two
> plugin collections** are reserved for users carrying `role: 'admin'`, or a `roles` array containing
> `'admin'`. On a Payload install whose `Users` collection has no such field, **nothing is readable**:
> the endpoints answer `403`, the dashboard redirects to `/admin`, and the sidebar score stays empty.
> Either add the field, or pass your own check:
>
> ```ts
> spellcheckPlugin({
>   // `req` is passed directly — NOT destructured as `{ req }`
>   access: (req) => req.user?.collection === 'users',
> })
> ```
>
> `access` says who may **use spellcheck**; it grants nothing on your content. `/validate`, `/fix`,
> `/fix-all` and `/bulk` read and write your collections with the caller's own Payload permissions
> (collection and field access). The function must return exactly `true`: an `async` function
> returns a promise and is refused.
>
> Do **not** write `access: (req) => Boolean(req.user)`. It lets every account of your admin
> collection use the plugin, including the stored results, which quote the checked documents (see
> [Collections](#collections)). The plugin always refuses accounts from another auth collection
> (customers, members, partners), before your `access` function runs.

The plugin then:

- registers nine REST endpoints under `/api/spellcheck` (see [API Endpoints](#api-endpoints));
- creates the `spellcheck-results` and `spellcheck-dictionary` collections (hidden from the admin nav);
- adds a sidebar field and a score column to every collection listed in `collections`;
- registers the dashboard view at `/admin/spellcheck` (Results + Dictionary tabs);
- adds an `afterChange` hook that re-checks a document on save;
- adds an `afterDelete` hook that removes the stored result of a deleted document;
- on init, checks that `spellcheck-dictionary` is queryable and, if the
  `payload_locked_documents_rels.spellcheck_dictionary_id` column is missing, logs the `ALTER TABLE`
  that adds it (see [Database and upgrades](#database-and-upgrades) — it only runs the statement
  itself on a database client that exposes a synchronous `exec()`, which `@payloadcms/db-sqlite`
  does not).

## Configuration

```ts
spellcheckPlugin({
  // Target collections (default: ['pages', 'posts'])
  collections: ['pages', 'posts'],

  // Rich text field name (default: 'content')
  contentField: 'content',

  // LanguageTool language code (default: 'fr'). 'en', 'de' and 'pt' are sent as
  // 'en-US', 'de-DE' and 'pt-PT': without a variant LanguageTool checks no
  // spelling. Write 'en-GB', 'pt-BR'… to choose another one.
  language: 'fr',

  // ── Filtering ──────────────────────────────────────

  // Rule IDs to skip — ADDED to the built-in defaults, never replacing them.
  // An ID already present in DEFAULT_SKIP_RULES (or whose whole category is
  // skipped) changes nothing: check the exported lists first, and take IDs
  // from the `ruleId` field of a /validate response.
  // Never list a spelling rule here (MORFOLOGIK_*): those carry the
  // misspellings the plugin exists to report. Use customDictionary for
  // legitimate proper nouns instead.
  // Below: LanguageTool's language-independent word-repetition rule. Its
  // French variant, FRENCH_WORD_REPEAT_RULE, is already a default.
  skipRules: ['WORD_REPEAT_RULE'],

  // Categories to skip — ADDED to the built-in defaults, which already
  // contain 'TYPOGRAPHY' and 'STYLE'.
  // 'TYPOS' is the category of every misspelling — do not add it here.
  // Below: LanguageTool's English redundancy category, as an example.
  skipCategories: ['REDUNDANCY'],

  // Words never flagged as errors, merged with the DB dictionary
  customDictionary: ['Next.js', 'Payload', 'TypeScript', 'ConsilioWEB'],

  // ── Claude semantic pass (optional) ────────────────

  enableAiFallback: false,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  // claudeModel: 'claude-haiku-4-5-20251001', // default

  // ── Access control ─────────────────────────────────

  // The whole request is the argument — do NOT destructure it as `{ req }`.
  // Gates the endpoints, the dashboard view AND the two plugin collections.
  access: (req) => req.user?.role === 'admin',
})
```

### Options reference

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `collections` | `string[]` | `['pages', 'posts']` | Collections to check. Also the allowlist every endpoint validates its `collection` against |
| `contentField` | `string` | `'content'` | Rich text field to extract |
| `language` | `string` | `'fr'` | LanguageTool language code. A bare `en`, `de` or `pt` is sent as `en-US`, `de-DE`, `pt-PT` |
| `checkOnSave` | `boolean` | `true` | Add the `afterChange` auto-check hook |
| `addSidebarField` | `boolean` | `true` | Add the sidebar field to the editor |
| `addDashboardView` | `boolean` | `true` | Register the `/admin/spellcheck` view |
| `addListColumn` | `boolean` | `true` | Add the `Ortho` score column to list views |
| `endpointBasePath` | `string` | `'/spellcheck'` | Base path of the REST endpoints. See the caveat below |
| `enableAiFallback` | `boolean` | `false` | Enable the Claude semantic pass |
| `anthropicApiKey` | `string` | — | Anthropic API key, required when `enableAiFallback` is on |
| `claudeModel` | `string` | `'claude-haiku-4-5-20251001'` | Model ID used by the semantic pass |
| `skipRules` | `string[]` | `[]` | Rule IDs to skip — **added** to the default list |
| `skipCategories` | `string[]` | `[]` | Categories to skip — **added** to the default list |
| `overrideDefaultSkipRules` | `string[]` | — | Replaces the default rule list instead of stacking on it. `[]` disables default rule filtering |
| `overrideDefaultSkipCategories` | `string[]` | — | Replaces the default category list. `[]` disables default category filtering |
| `customDictionary` | `string[]` | `[]` | Words never flagged, merged with the DB dictionary |
| `languageToolUrl` | `string` | `'https://api.languagetool.org/v2/check'` | LanguageTool endpoint — set it for a self-hosted instance |
| `warningThreshold` | `number` | `80` | **Accepted but currently unread.** The score colours in the UI are hard-coded (green ≥ 95, amber ≥ 80, red below) |
| `autoFixSchema` | `boolean` | `true` | On init, probe `spellcheck-dictionary` and report the missing `payload_locked_documents_rels` column. See [Database and upgrades](#database-and-upgrades) before leaving it on |
| `maxDocs` | `number` | — | Cap the number of documents a single bulk scan processes. Unset = no cap |
| `acknowledgePublicApi` | `boolean` | `false` | Silence the start-up warning about sending content to the public LanguageTool API (see [Data sent to third parties](#data-sent-to-third-parties)) |
| `access` | `(req) => boolean` | admin only | Gates the endpoints, the dashboard view and both plugin collections. The whole request is the argument |
| `packageName` | `string` | `'@consilioweb/payload-spellcheck'` | Package name used to build admin component paths — for monorepos and aliased installs |
| `trustProxy` | `boolean` | `true` | Trust `x-forwarded-for` / `x-real-ip` in the rate limiter. Only used for the fallback bucket — the limiter keys on the authenticated account |
| `rateLimits` | `object` | see below | Per-endpoint rate limits |
| `timeouts` | `object` | see below | Timeouts and length limits |

> [!NOTE]
> `endpointBasePath` moves the REST endpoints only. The bundled dashboard and sidebar call
> `/api/spellcheck/...` literally, so changing the base path breaks the admin UI while leaving the
> API usable.

> [!NOTE]
> The access check runs **before** the rate limiter, and the limiter keys on
> `user.collection:user.id` rather than on the client IP. An anonymous caller is answered `403`
> without ever creating an entry in the limiter, so it can no longer grow the limiter's memory with
> forged `X-Forwarded-For` values nor exhaust a legitimate admin's budget by forging their IP.
> `trustProxy` now only affects the fallback bucket used when a request somehow reaches the limiter
> without an account id.

#### `rateLimits`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `rateLimits.validate` | `number` | `30` | Max requests per window for `/validate` |
| `rateLimits.fix` | `number` | `20` | Max requests per window for `/fix` |
| `rateLimits.fixAll` | `number` | `5` | Max requests per window for `/fix-all` |
| `rateLimits.bulk` | `number` | `3` | Max requests per window for `/bulk` |
| `rateLimits.status` | `number` | `60` | Max requests per window for `/status` (the dashboard polls it every 2 s) |
| `rateLimits.dictionary` | `number` | `60` | Max requests per window for `/dictionary` |
| `rateLimits.windowMs` | `number` | `60000` | Rate limit window, in milliseconds |

#### `timeouts`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `timeouts.languageTool` | `number` | `30000` | LanguageTool request timeout (ms) |
| `timeouts.claude` | `number` | `60000` | Claude request timeout (ms) |
| `timeouts.maxTextLengthLanguageTool` | `number` | `18000` | Max characters per LanguageTool request (a longer text is split) |
| `timeouts.maxTextLengthClaude` | `number` | `8000` | Max characters sent to Claude (text is truncated) |
| `timeouts.bulkRateLimitDelay` | `number` | `3000` | Delay between LanguageTool calls during a bulk scan (ms) |
| `timeouts.bulkStaleTimeout` | `number` | `600000` | A bulk job with no progress for this long is declared dead (ms) |

### Default skip lists

`DEFAULT_SKIP_RULES` and `DEFAULT_SKIP_CATEGORIES` are exported from the package root, so a custom
list can be derived from them rather than retyped:

```ts
import { spellcheckPlugin, DEFAULT_SKIP_RULES } from '@consilioweb/payload-spellcheck'

spellcheckPlugin({
  overrideDefaultSkipRules: DEFAULT_SKIP_RULES.filter((r) => r !== 'DASH_RULE'),
})
```

The defaults cover whitespace, typography, dash and repetition noise typical of CMS extraction.
Since 0.15.0 they deliberately **do not** contain the `TYPOS` category nor `MORFOLOGIK_RULE_FR_FR`:
those carry the misspellings the plugin exists to report. To restore the pre-0.15 silence:
`skipCategories: ['TYPOS'], skipRules: ['MORFOLOGIK_RULE_FR_FR']`.

## Engine

### Text extraction

Text is extracted by walking the document in this order, each part contributing one segment:

1. `title` — plain string
2. `hero.richText` — Lexical JSON
3. the configured `contentField` — Lexical JSON
4. `layout[]` — each block's rich text, plain text fields and nested columns

Inside rich text, the fields of blocks and inline blocks are checked and corrected like those of
layout blocks, and line breaks, tabs, quotes and nested lists keep words apart.

Code blocks are skipped, as are values that look like IDs, URLs or dates. Each segment records how
much leading whitespace the trim removed, so a correction lands on the character the offset really
points at.

### LanguageTool

- Default endpoint: `POST https://api.languagetool.org/v2/check` — free, no authentication
- A text longer than 18 000 characters (`timeouts.maxTextLengthLanguageTool`) is checked in several
  requests, cut after a line, a sentence or a word. If one of them fails, the whole check fails
- A bare `en`, `de` or `pt` is sent with a variant (`en-US`, `de-DE`, `pt-PT`)
- 30 s request timeout (`timeouts.languageTool`)
- A `429` is retried up to 3 times, after the delay `Retry-After` announces (5, 10 then 20 s without
  it). Every other request to that endpoint waits too
- 3 s between documents during a bulk scan (`timeouts.bulkRateLimitDelay`)

### Limits of the public API

The [terms of the free public API](https://dev.languagetool.org/public-http-api) allow, per IP
address, 20 requests and 75 KB of text per minute, and 20 KB per request. They also say **"Do not
send automated requests"**: the auto-check on save and the bulk scan are automated. Use them with a
self-hosted instance (`languageToolUrl`) or an account that permits it; with the public API, set
`checkOnSave: false` and keep to manual checks. The terms also ask for a visible link to
[languagetool.org](https://languagetool.org), which the dashboard and the sidebar field display.

When the endpoint is `api.languagetool.org`, the plugin keeps all its requests within those three
limits, with one budget per server process (several processes behind one IP each have their own). A
request waits for its turn: up to 60 s for `/validate` and `/fix-all`, 5 minutes for the auto-check,
as long as needed for a bulk scan. Past that the check is reported as failed and the stored result is
left alone. A self-hosted instance is not throttled.

A failed call is never reported as a clean document: `/validate` answers `502` with
`{ "checkFailed": true }`, the auto-check hook logs a warning and leaves the stored result alone, and
a bulk scan counts the document in its `failed` counter.

### Data sent to third parties

The plugin makes outbound calls with your document content. Know what leaves before you install it.

| Destination | When | What is sent | How to stop it |
|-------------|------|--------------|----------------|
| `https://api.languagetool.org/v2/check` (default) | Every save of a document in `collections` (`checkOnSave`), every `/validate`, every document of a bulk scan | The extracted text — title, hero, rich text, every layout block, in full — **including drafts that were never published**, in clear, form-urlencoded, with no API key | Set `languageToolUrl` to a self-hosted LanguageTool, or `checkOnSave: false` to limit it to explicit checks |
| `https://api.anthropic.com/v1/messages` | Only when `enableAiFallback: true` **and** `anthropicApiKey` is set | Up to 8 000 characters of the same extracted text | Leave `enableAiFallback` off (the default) |

Nothing else leaves the host. Results are stored in your own database, in `spellcheck-results`: they
hold the title and slug of the document and, for each issue, the flagged words with a short excerpt of
the text around them — drafts included. They are deleted with the document.

Because the public LanguageTool endpoint is the default, the plugin logs a warning at boot when no
`languageToolUrl` is configured. If the transfer is acceptable for your project — and, under GDPR,
documented in your processing register — set `acknowledgePublicApi: true` to silence it.

Self-hosting takes one line:

```ts
spellcheckPlugin({
  languageToolUrl: 'http://languagetool.internal:8010/v2/check',
})
```

### Filtering

Every LanguageTool match goes through these layers, in order:

1. premium-only rules
2. `skipRules` (defaults + your additions, or your `overrideDefaultSkipRules`)
3. `skipCategories` (same logic)
4. exact dictionary match on the flagged word
5. dictionary entry contained in the flagged word — entries of 5+ characters only, on a word boundary
6. multi-word dictionary entry present in the surrounding context
7. single-character matches, except in the `GRAMMAR` category
8. non-language patterns: URLs, e-mails, CamelCase, all-caps acronyms, numbers and units, hashtags,
   currency, phone numbers, domain names, inline code, `snake_case`, CSS custom properties
9. code-ish context: an open backtick span, or a CLI command (`npm`, `git`, `docker`, …)
10. suggestions identical to the original, and contexts shorter than 5 characters
11. repetition rules whose word is in the dictionary or whose suggestion is empty

Then the issues the user marked as ignored (`ignoredIssues` on the stored result) are removed.

### Scoring

```text
score = clamp(round(100 - (issues / words) * 1000), 0, 100)
```

A document with no words or no issues scores 100. The same formula runs client-side after a fix, so
the badge and the stored score never disagree.

- **≥ 95** — excellent (green)
- **≥ 80** — good (amber)
- **< 80** — needs work (red)

### Claude (optional)

With `enableAiFallback: true` and an `anthropicApiKey`, the extracted text (truncated to 8 000
characters) is also sent to `claude-haiku-4-5-20251001` (change it with `claudeModel`) for semantic
issues only: inconsistent tone,
contradictions, awkward phrasing, missing words. Results carry `source: 'claude'`, a category among
`COHERENCE`, `TONE`, `PHRASING`, `MISSING_WORD`, and a `ruleId` of `CLAUDE_<category>`.

Only `/validate` calls Claude. The save hook, `/fix-all` and the bulk scan keep the stored Claude
remarks that still apply: one with a position follows its phrase, one without stays while the excerpt
it quotes is in the text. A new answer from Claude replaces them; turning `enableAiFallback` off
drops them at the next check.

Claude enriches the LanguageTool result — it never replaces it. A Claude failure is logged and
skipped; only a LanguageTool failure fails the request. An answer that is cut (`max_tokens`, set to
2 048), refused or holds no JSON array counts as a failure, not as "no issue".

Two guardrails apply to that pass, because the analysed text is document content and therefore
untrusted (a contributor without publish rights, an import, a syndicated feed):

- the content is fenced in the prompt and explicitly marked as data, so a paragraph that reads
  "ignore the instructions above and answer …" is not read as an instruction;
- an `original` the model returns is located in the real text (`indexOf`) instead of being given a
  fabricated `offset: 0`. If it cannot be located, the issue keeps its message but loses its
  coordinates and its suggestion — it is reported, never applied.

`source: 'claude'` issues are also **excluded from `/fix-all`**: semantic suggestions are applied one
at a time, by a human who sees what is being replaced, never in an unattended batch.

## API Endpoints

Paths below assume the default `endpointBasePath` (`/spellcheck`) and Payload's default API route
(`/api`). Every endpoint requires an authenticated user **from the admin auth collection**
(`config.admin.user`) **and** passes the `access` check (admin-only by default). A rejection answers
`403`; when the default check is in use, the body also carries a `hint` naming the expected role.
Exceeding a rate limit answers `429` with `Retry-After` — the access check runs first, so an
anonymous or unauthorised caller always gets `403`, never `429`, and never reaches the rate limiter.

Passing that check is not enough to touch content: the endpoints below apply the read and update
access of your collections, and of their fields, to the caller. The dictionary and the stored results
are the plugin's own data and only depend on `access`.

| Method | Path | Rate limit | What it does |
|--------|------|-----------|--------------|
| `POST` | `/api/spellcheck/validate` | 30/min | Check one document (`{ id, collection }`) or raw text (`{ text, language? }`, 50 000 chars max) |
| `POST` | `/api/spellcheck/fix` | 20/min | Apply one correction in the Lexical JSON, then re-align the offsets of the remaining stored issues |
| `POST` | `/api/spellcheck/fix-all` | 5/min | Apply every stored fixable LanguageTool issue of a document, last offset first, in strict mode (Claude issues excluded) |
| `POST` | `/api/spellcheck/bulk` | 3/min | Start a background scan; returns immediately |
| `GET` | `/api/spellcheck/status` | 60/min | Current scan progress |
| `GET` | `/api/spellcheck/dictionary` | 60/min | List dictionary words, sorted alphabetically |
| `POST` | `/api/spellcheck/dictionary` | 60/min | Add one or several words |
| `DELETE` | `/api/spellcheck/dictionary` | 60/min | Remove words by id or by word |
| `GET` | `/api/spellcheck/collections` | — | The collections the plugin is configured for |

### POST `/api/spellcheck/validate`

```json
// Check a document by ID
{ "id": "123", "collection": "pages" }

// Check raw text
{ "text": "Ceci est une test.", "language": "fr" }
```

**Response** — also stored in `spellcheck-results` when the check reads the document, that is with
`id` and `collection` and no `text`. Raw `text` is never stored, even when an `id` comes with it:

```json
{
  "docId": "123",
  "collection": "pages",
  "score": 85,
  "issueCount": 1,
  "wordCount": 450,
  "issues": [
    {
      "ruleId": "GRAMMAR",
      "category": "GRAMMAR",
      "message": "Le déterminant « une » ne correspond pas…",
      "context": "Ceci est une test.",
      "contextOffset": 9,
      "offset": 9,
      "length": 3,
      "original": "une",
      "replacements": ["un"],
      "source": "languagetool"
    }
  ],
  "readability": { "score": 62, "grade": "Facile", "avgSentenceLength": 14.2, "avgSyllablesPerWord": 1.7, "sentenceCount": 32, "wordCount": 450 },
  "consistency": [{ "term": "ecommerce", "variants": [{ "text": "e-commerce", "count": 3 }, { "text": "ecommerce", "count": 1 }] }],
  "lastChecked": "2026-09-07T20:30:00.000Z"
}
```

`403` when the collection is not in the plugin's `collections`, `404` when the document does not
exist or the caller may not read it, `400` when the text exceeds 50 000 characters, `502` with `{ "checkFailed": true }` when
LanguageTool is unreachable.

### POST `/api/spellcheck/fix`

```json
{
  "id": "123",
  "collection": "pages",
  "original": "une test",
  "replacement": "un test",
  "offset": 42,
  "length": 8,
  "context": "Ceci est une test.",
  "contextOffset": 9,
  "field": "content"
}
```

`offset` and `length` target the correction. `context` and `contextOffset` are those of the issue
being fixed; send them. When `original` is no longer at `offset` (or no position is given), it is
looked for elsewhere, but only where it is not part of a longer word and, with `context`, where its
surroundings still read the same. Without `context` the closest whole-word occurrence is taken. When
nothing qualifies the answer is `success: false` with `Could not locate the text to fix`, and the
document is left as it is: check it again. `field` is optional and may
only name the configured `contentField`; anything else answers `400`.

`403` when the caller may not update the document. A document the caller may not read, or a field the
caller may not update, answers `success: false` and nothing changes.

**Response** (`FixResult`):

```json
{
  "success": true,
  "fixesApplied": 1,
  "original": "une test",
  "replacement": "un test",
  "method": "offset",
  "target": "draft",
  "appliedOffset": 42,
  "appliedLength": 8
}
```

`target` says where the correction went: `draft` when the document had a pending draft — the
published version is left untouched — `published` otherwise. `method` says how the text was located:
`offset` (exact hit) or `search` (found elsewhere).

The mutated document is re-read before saving: when the replacement did not land at the applied
offset, nothing is persisted and the response comes back with `success: false` and an `error`.

On success the endpoint also rewrites the stored `spellcheck-results` row: the corrected issue is
dropped and the offsets of the remaining ones are shifted by the length difference, with no
LanguageTool call.

### POST `/api/spellcheck/fix-all`

```json
{ "id": "123", "collection": "pages" }
```

Applies every stored **LanguageTool** issue that has at least one suggestion, walking the document
from the **last** offset to the first so a length-changing replacement never invalidates the offsets
still to come. Issues carrying `source: 'claude'` are skipped: their `original`/`suggestion` pair
comes from a model that has just read the document, so replaying them unattended would let content
choose the string written into a published page. Apply those one by one from the dashboard.
Strict mode: the words are never looked for elsewhere — an issue whose offset no longer matches its
`original` is counted as `failed` rather than applied somewhere else. One re-check runs after the
batch, but only when at least one fix was applied: a batch where everything failed answers
`rechecked: false` and leaves the stored result as it was.

**Response** (`FixAllResult`): `{ "applied": 4, "failed": 1, "details": [...], "rechecked": true }`.
`403` when the caller may not update the document, `404` when the document has no stored result yet.
When the caller may not read the document, `details` does not quote it.

### POST `/api/spellcheck/bulk`

```json
// Scan every configured collection
{}

// Scan one collection
{ "collection": "posts" }

// Scan specific documents
{ "ids": [{ "id": "123", "collection": "pages" }] }

// Reset a stuck scan and start over
{ "force": true }
```

Answers `{ "message": "Scan started", "status": "running" }` and runs in the background. Only one
scan runs at a time: `force` stops the previous one before starting. `409` when a
scan is already running and `force` is not set — the body is the running job itself, in the `/status`
shape, plus `"error": "Scan already in progress"`, so the caller can display the progress of the scan
that blocks it. `403` when `collection`, or any `ids[]` entry, names a collection outside the
plugin's `collections` — a malformed entry (missing `collection`, falsy entry) rejects the whole
request. Collections without `versions.drafts` are scanned in full; the
others are limited to published documents, each read in its latest version — a pending draft
included. A scan without `ids` also removes the results of documents that no longer exist.

### GET `/api/spellcheck/status`

`{ "status": "idle" }` when no scan ever ran, otherwise the live job:

```json
{
  "status": "running",
  "current": 12,
  "total": 40,
  "currentDoc": "Accueil",
  "totalIssues": 87,
  "totalDocuments": 12,
  "failed": 1,
  "lastFailure": "LanguageTool API error: 429 Too Many Requests",
  "failedCollections": [],
  "averageScore": 0,
  "startedAt": "2026-09-07T20:30:00.000Z",
  "completedAt": null,
  "error": null,
  "lastActivity": 1757277000000
}
```

`failed` counts documents whose check could not run or be stored, `lastFailure` gives the latest
reason and `failedCollections` names the collections that could not be read; the dashboard displays
all three. `averageScore` is `null` when every attempted check failed. `lastActivity` is the epoch timestamp (ms) of
the last progress update: a job with no progress for `bulkStaleTimeout` flips to `status: 'error'`
with `error: 'Scan timed out (no progress)'`, and the flip happens on the next `/status` or `/bulk`
call, not on a timer.

### Dictionary

```json
// GET  → { "words": [{ "id": "1", "word": "typescript", "addedBy": { "id": "7", "name": "Ada", "email": "ada@example.com" }, "createdAt": "…" }], "count": 1 }
//        `addedBy` is null for a word without an author; no other account field is returned.

// POST → { "added": ["typescript"], "skipped": [], "count": 1 }
{ "word": "TypeScript" }
{ "words": ["TypeScript", "Next.js", "Payload"] }

// DELETE → { "deleted": 2 }
{ "id": "abc123" }
{ "ids": ["abc123", "def456"] }
{ "word": "typescript" }
```

`DELETE` also reads `id` from the query string — `DELETE /api/spellcheck/dictionary?id=abc123`, for
clients that send no body. The forms accumulate: body `id`, query `id`, `ids[]` and the id resolved
from `word` are all deleted, and `deleted` counts the ones that existed. Supplying none of them
answers `400`.

Words are trimmed, lower-cased and capped at 100 characters. Adding an existing word is a skip, not
an error. Every write invalidates the 5-minute in-memory cache.

### GET `/api/spellcheck/collections`

`{ "collections": ["pages", "posts"] }` — used by the dashboard to build its collection filter.

## Collections

Both collections are created by the plugin and hidden from the admin nav. Since 0.15.0 they share
the endpoints' `access` check for read, create, update and delete: admin-only by default. The plugin
writes to them internally with `overrideAccess: true`, so tightening the gate does not affect scans
or fixes.

A stored result holds the title and short excerpts of its document, and every account passing
`access` can read all of them, whatever its permissions on the document. Only give `access` to people
who may see that.

| Slug | Role | Read / write |
|------|------|--------------|
| `spellcheck-results` | One row per checked document: score, issues, ignored issues, readability, consistency | the plugin's `access` check |
| `spellcheck-dictionary` | One document per whitelisted word | the plugin's `access` check |

**`spellcheck-results` fields** — `docId`, `collection`, `title`, `slug`, `score`, `issueCount`,
`wordCount`, `issues` (JSON), `ignoredIssues` (JSON), `readability` (JSON), `consistency` (JSON),
`lastChecked`. Payload timestamps are disabled on this collection.

A row is removed when its document is deleted; moving it to the trash keeps the row. The removal is
part of the deletion's transaction: if it fails there (a schema that was not migrated, say), the
deletion fails with that error. Without a transaction the document is deleted, the error is logged and
the next full scan removes the row.

When the text of a document becomes empty, the save hook and the bulk scan leave its previous row as
it is, whereas `/validate` overwrites it with an empty result (0 words, score 100).

**`spellcheck-dictionary` fields** — `word` (text, unique, indexed, max 100, lower-cased on save),
`addedBy` (relationship to your admin collection, `admin.user`, chosen by
`POST /api/spellcheck/dictionary` only: the collection's REST and GraphQL API cannot set it).

**Localized sites** — the plugin handles the **default locale only**: a document has one stored
result, checked in the one `language` you configure.

- A save made in another locale (or with `locale: 'all'`) is not checked, including its changes to
  fields shared by all locales.
- `/validate` (with an `id`), `/fix` and `/fix-all` called from another locale (`?locale=`) answer
  `400` and change nothing. The sidebar shows that message.
- A bulk scan reads the default locale, whatever locale it is started from.

**Scope** — `word` is `unique: true` at the level of the whole Payload instance. The dictionary is
therefore shared by every collection and every site served by that instance: adding `Dupont` once
silences it everywhere. That follows the model these plugins assume — one Payload instance = one
site — but it means the plugin is not usable per-tenant alongside
`@payloadcms/plugin-multi-tenant`: two tenants cannot hold the same word with different intents,
and the second insert fails on the unique index.

## Database and upgrades

- This plugin **adds collections to your Payload config**; it does not own your schema. The tables
  belong to your app, and so does the responsibility for migrating them.
- **Payload gives a plugin no way to ship migrations.** `payload migrate` reads a single directory,
  the host app's (`payload.db.migrationDir`, resolved in the app's own cwd). A migration file
  published inside an npm package is never discovered.
- **In development**, `push` synchronises the schema automatically when the plugin's collections
  appear for the first time.
- **In production**, run `payload migrate:create` then `payload migrate`. Never `push`: Payload
  skips it as soon as `NODE_ENV=production`, and mixing it with migrations triggers a data-loss
  warning.
- **No option of this plugin toggles the schema.** The two tables it creates —
  `spellcheck-results`, `spellcheck-dictionary` — appear as soon as the plugin is in `plugins`,
  whatever the options. Everything it injects into *your* collections (`_spellcheck`,
  `_spellcheckScore`, gated by `addSidebarField` and `addListColumn`) is `type: 'ui'` and creates no
  column, so growing the `collections` list never produces a migration either.
- **Every release of this plugin states in its [Upgrading](#upgrading) section whether it changes
  the schema.** Since 0.15.0, only the [unreleased version](#admin-accounts-outside-users) does,
  and only for some projects.

### `autoFixSchema`, and why it is not a migration

`autoFixSchema` (default `true`) queries `spellcheck-dictionary` once at boot. If that query fails
with a missing-column error, the plugin reports:

```
ALTER TABLE payload_locked_documents_rels ADD COLUMN spellcheck_dictionary_id integer
```

Two things to know before leaving it enabled:

1. **It is a raw DDL statement on a Payload CORE table, outside the `payload-migrations` ledger.**
   If it ever does run, your database gains a column no migration created. A later `payload migrate`
   that tries to add the same column will fail on it, and the next `migrate:create` will be
   generated against a schema snapshot that does not match the database.
2. **On the adapters in the supported peer range it does not run — it only logs.** Executing the
   statement requires a database client exposing a synchronous `exec()`.
   `@payloadcms/db-sqlite` builds its client with `createClient` from `@libsql/client`, whose API is
   `execute()` / `executeMultiple()`; PostgreSQL and MongoDB expose neither. In practice the plugin
   prints the statement and leaves the decision to you — which is the intended behaviour.

Set `autoFixSchema: false` to skip the probe entirely. When it is the only reason the plugin
installs an `onInit` hook, opting out removes the hook altogether.

## Upgrading

### Admin accounts outside `users`

`spellcheck-dictionary.addedBy` now points at your admin collection (`admin.user`) instead of
`users`. **Nothing to do if your admin collection is `users`.** Otherwise:

- Without a `users` collection, Payload did not start with this plugin: there is nothing to keep.
- With a separate `users` collection, this is a schema change. Run `npx payload migrate:create`,
  and empty the old authors **before** `npx payload migrate`: they are ids of `users`, which the
  migration would otherwise read as ids of your admin collection. On SQL databases:
  `UPDATE spellcheck_dictionary SET added_by_id = NULL;` (the words are kept).

### 0.15.x → 0.16.0 → 0.17.0

**No schema change. No migration to generate**, in either release.

Verified by diffing `src/collections` between `v0.15.0` and `HEAD`: the only change to either
collection is the *type of the parameter* the access guard takes. No field was added, removed,
renamed or retyped; no index or `unique` flag moved. An access change is not a schema change.

**0.15.x → 0.16.0 — behaviour change, no data change.** The guard now also compares
`req.user.collection` with the collection backing the admin panel (`config.admin.user`), and it
does so *before* your own `access` function runs. An account that authenticated against a second
auth collection — customers, members, partners — is refused even when your `access` returns `true`
for it. If a non-admin auth collection was reaching the spellcheck endpoints or the two plugin
collections, it stops. That is the point of the release. See [Quick Start](#quick-start) for the
`access` shape to ship.

**0.16.x → 0.17.0 — packaging only.** The three Payload peers move from `^3.0.0` to `^3.79.1`.
No runtime code changed. Check the version you actually resolve, not the one you declare:
`npm ls payload` / `pnpm why payload`. Anything below `3.79.1` needs a Payload upgrade — bumping
this plugin alone changes nothing about the core already on disk.

Worth knowing while you are there:

- **The fields the plugin injects into your own collections are `type: 'ui'`.** `_spellcheck` (the
  sidebar panel) and `_spellcheckScore` (the list column) are presentation-only: they create **no
  column, in any adapter**. Adding a collection to the `collections` option therefore never requires
  a migration. If `payload migrate:create` produces a file right after you added one, the change
  came from somewhere else in your config.
- The two collections the plugin *does* create — `spellcheck-results` and `spellcheck-dictionary` —
  are real tables. They appear the first time the plugin is installed, and that first install is the
  only moment this plugin has ever needed a migration.

## Package Exports

| Subpath | Exposes | Environment |
|---------|---------|-------------|
| `@consilioweb/payload-spellcheck` | Plugin, engine functions, types | server |
| `@consilioweb/payload-spellcheck/client` | Admin components | client (`'use client'`) |
| `@consilioweb/payload-spellcheck/views` | Dashboard view | server (RSC) |

### Root entry

```ts
import {
  // Plugin
  spellcheckPlugin,
  // Extraction
  extractTextFromLexical, extractAllTextFromDoc, extractAllTextFromDocWithSources, countWords,
  // Engines — prefer the run* forms, whose outcome distinguishes failure from a clean text
  runLanguageToolCheck, runClaudeCheck,
  checkWithLanguageTool, checkWithClaude, // @deprecated — return [] on failure
  // Filtering and scoring
  filterFalsePositives, calculateScore, DEFAULT_SKIP_RULES, DEFAULT_SKIP_CATEGORIES,
  // Analysis
  analyzeReadability, checkConsistency,
  // Dictionary cache
  loadDictionaryWords, invalidateDictionaryCache,
  // Fix-all handler, for a custom endpoint registration
  createFixAllHandler,
  // i18n
  getTranslations, getScoreLabel,
} from '@consilioweb/payload-spellcheck'

import type {
  SpellCheckPluginConfig, SpellCheckIssue, SpellCheckResult,
  TextSegment, ExtractedDoc,
  LanguageToolOutcome, ClaudeOutcome,
  ReadabilityResult, ConsistencyIssue,
  FixAllResult,
  SpellcheckLocale, SpellcheckTranslations,
} from '@consilioweb/payload-spellcheck'
```

### Client entry

```ts
import {
  SpellCheckField,
  SpellCheckDashboard,
  IssueCard,
  SpellCheckScoreCell,
} from '@consilioweb/payload-spellcheck/client'
```

### Views entry

```ts
import { SpellCheckView } from '@consilioweb/payload-spellcheck/views'
```

## Requirements

- **Node.js** — `>= 20.9.0` (recent Payload releases ask for more: check their `engines`)
- **Payload CMS** — `^3.90.0` (required peer dependency)
- **`@payloadcms/next`**, **`@payloadcms/ui`** — `^3.90.0`, optional peers, needed by the admin UI
  (they ship in lockstep with `payload`)
- **React** — `^19.0.1 || ^19.1.2 || ^19.2.1`, optional peer, needed by the admin UI
- **Next.js** — 15, or `>=16.4.1` (with the Turbopack workaround at the top of this file if needed),
  optional peer
- **ES modules** — `./client` and `./views` have no CommonJS build; the root entry has both
- **Database** — any Payload adapter. `autoFixSchema` writes nothing on `@payloadcms/db-sqlite`,
  PostgreSQL or MongoDB: it logs the `ALTER TABLE` for you to run. See
  [Database and upgrades](#database-and-upgrades).

## Uninstall

### Automatic

```bash
npx spellcheck-uninstall
```

It removes the plugin's imports and calls from your source files, removes the dependency and
regenerates the import map. When one of your files uses the plugin in a way it does not recognise
(assigned to a variable, behind a condition, re-exported), it changes nothing, names the file and
line, and exits with code 1.

**It never touches a database.** It prints the SQLite statements that empty the plugin tables, for
you to run after a backup.

- `--keep-data` — do not print the database statements.

### Manual

1. Remove the plugin from your config.
2. Run `npx payload generate:importmap`.
3. Optionally clean the database, after a backup: deleting cannot be undone. **Pick the block for
   your adapter.**

```sql
-- SQLite: empties the plugin tables
DELETE FROM `payload_locked_documents_rels` WHERE `spellcheck_results_id` IS NOT NULL;
DELETE FROM `payload_locked_documents_rels` WHERE `spellcheck_dictionary_id` IS NOT NULL;
DELETE FROM `spellcheck_results`;
DELETE FROM `spellcheck_dictionary`;
```

> **SQLite: do not `DROP` these two tables by hand.** `payload_locked_documents_rels` refers to
> them, and edit locks and document deletions then fail with `no such table`. To drop them, run
> `npx payload migrate:create` once the plugin is out of your config and, in the generated file, move
> `PRAGMA foreign_keys=OFF;` above the first `DROP TABLE` before running `npx payload migrate`.

```sql
-- PostgreSQL
-- Indexes go with the tables, so a single CASCADE is enough.
DELETE FROM payload_locked_documents_rels WHERE spellcheck_results_id IS NOT NULL;
DELETE FROM payload_locked_documents_rels WHERE spellcheck_dictionary_id IS NOT NULL;
DROP TABLE IF EXISTS spellcheck_results CASCADE;
DROP TABLE IF EXISTS spellcheck_dictionary CASCADE;

-- Optional, and only if you are NOT going to reinstall the plugin: the two
-- foreign-key columns Payload added to its lock table.
ALTER TABLE payload_locked_documents_rels DROP COLUMN IF EXISTS spellcheck_results_id;
ALTER TABLE payload_locked_documents_rels DROP COLUMN IF EXISTS spellcheck_dictionary_id;
```

```js
// MongoDB (mongosh) — collections, not tables, and no lock-table columns to clean.
db.getCollection('spellcheck-results').drop()
db.getCollection('spellcheck-dictionary').drop()
db.getCollection('payload-locked-documents').deleteMany({
  'document.relationTo': { $in: ['spellcheck-results', 'spellcheck-dictionary'] },
})
```

The slugs `spellcheck-results` and `spellcheck-dictionary` are fixed — the plugin exposes no option
to rename them — so the names above are always the right ones. What the plugin adds to **your** own
collections (`_spellcheck`, `_spellcheckScore`) is `type: 'ui'` and has no column to drop.

## Migration from `@consilioweb/spellcheck`

This package has been renamed from `@consilioweb/spellcheck` to `@consilioweb/payload-spellcheck`.

**Automatic migration (recommended):**

```bash
npx @consilioweb/migrate
```

This will update your `package.json` and all imports automatically.

**Manual migration:**

```bash
npm uninstall @consilioweb/spellcheck
npm install @consilioweb/payload-spellcheck
```

Then update your imports:

```diff
- import { spellcheckPlugin } from '@consilioweb/spellcheck'
+ import { spellcheckPlugin } from '@consilioweb/payload-spellcheck'
```

## Support

- Issues and feature requests: [GitHub issues](https://github.com/pOwn3d/payload-spellcheck/issues)
- If this plugin saves you time: [buy me a coffee](https://buymeacoffee.com/pown3d)

## License

MIT — see [LICENSE](LICENSE).

---

Made by [ConsilioWEB](https://consilioweb.fr/services/developpement-web/payload-cms) · [GitHub](https://github.com/pOwn3d)
