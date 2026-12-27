# 0190 — Administration's pages in one rail

- Status: Accepted
- Date: 2026-12-05
- Relates to: [0048](0048-versions-and-releases.md) (the notice of a newer release), [0092](0092-notifications-from-administration.md) (channels paused after failing), [0126](0126-delegated-administration.md) (parts of Administration given apart)

## Context

Administration held its eight sections in a row of tabs, and a section's
pages in a second row under it. A page of another section was two clicks
away, the first of which changed what the second row offered. At 1024 px
the first row overflowed in French and scrolled sideways, hiding sections.
Two notices, a newer release and the channels paused after failing, stood
above every page, so the same line was read again on each one. The page of
webhooks and automations answered at `/admin/sharing/access`, and the page
called "Access" at `/admin/sharing`: a label and its address disagreed. And
a setting was found only by knowing in which section it lay.

## Decision

- **One rail beside the page, from 1280 px:** each section's name over its
  pages, a section of one page as a link of its own. Every page is one
  click from any other, and the rail keeps its place while the page
  scrolls. Under 1280 px the rail is one list to choose from, grouped by
  section, above the page: at 1024 px, beside the app's navigation, a
  rail left the page's tables under 500 px, and the list of accounts lost
  its columns.
- **"Find a setting"** at the top of the rail keeps the pages whose name,
  section, or keywords hold every word typed, case and accents ignored;
  Enter opens the first. Each page carries its keywords, in the reader's
  language, in the same list that names it (`useAdminSections`); the
  command palette matches the same words.
- **A setting by its own name** (2026-12-27). Keywords missed most of what
  the pages show: of 210 names, 169 found nothing. Each page also lists its
  settings by the names it shows (`ADMIN_SETTINGS`); the rail names those
  found under their page, and the link lands on the setting itself
  (`/admin/security#policy-base-creation`). A test reads the pages and
  names any setting left out.
- **Notices are lines of the Overview**, among what needs action: a newer
  release (dismissed there, as before) and the channels paused after
  failing. No line stands above every page.
- **Labels say what the page holds:** Security's first page is "Policy",
  Connections' first is "Mail and sign-on", Sharing's are "Access without
  sign-in" (`/admin/sharing`) and "Webhooks and automations"
  (`/admin/sharing/webhooks`). The address the latter had until 0.22
  answers by opening the new one.
- Who sees which section does not change (0126): the rail draws the
  sections `useAdminSections` gives the reader, nothing more.

## Consequences

- A link to `/admin/sharing/access` still works; a bookmark to it lands on
  the new address.
- Adding a page means naming it and its keywords once; the rail, the list
  under 1280 px, "Find a setting" and the palette follow.
- An operator who left the release notice undismissed sees it on the
  Overview only.

## Rejected

- **Keeping the two rows and letting the first wrap:** a section's pages
  still change under the reader, and the second row moves with the first.
- **A search that opens a results page:** the rail itself narrows, so the
  reader sees where each page lives as it is found.
- **Notices in the shell's zone over every screen:** they concern only
  those who run the instance, and wait without harm until the Overview is
  opened.
