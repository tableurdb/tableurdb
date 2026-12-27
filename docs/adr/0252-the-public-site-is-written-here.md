# 0252 — The public site is written in this repository

- Status: Accepted
- Date: 2026-12-27

## Context

The product's public pages, in English and French, lived in a repository of
their own, `tableurdb.github.io`, because GitHub Pages serves
`https://tableurdb.github.io/` only from a repository of that name. A fact
about an install, a screen or a version then had to be written twice: once
in the guide, once on the site. The guides themselves were already taken
from the latest release, never copied by hand.

## Decision

The site's sources live in this repository, in `apps/site`. A check of a
change builds the site from the guides of that change, so a broken link
fails the pull request that made it.

What is published comes from two places. The guides and the notes are those
of the latest release: they do not describe a version nobody can install
yet. The site's own pages (`apps/site/src`), and what builds them, come from
`main`: a page corrected is published without waiting for a release.

`tableurdb.github.io` remains, because the public address requires it. It
holds the workflow that reads this repository, builds the site and
publishes it. It holds no page.

The image an instance runs does not contain the site.

## Consequences

A change to a page of the site and a change to the product go through the
same review, and are not always one change. A page that tells of what no
release has yet would be published before it. One that links to a section a
guide has just gained passes the check of its change, which reads this
tree's guides, and then stops every publication until the release that
brings the section. Both are merged after that release, in a change of their
own. A section a page links to is renamed or removed just before a release:
the check asks its change to correct the link at once.

The addresses of other sites are asked each week, not in the check of a
change: one of them down would hold every change.

The published address stays `https://tableurdb.github.io/`.
Until a name of the project's own is used, GitHub's rule on that address
keeps the second repository as the place that publishes.

## Rejected

- **Publishing from this repository as a project site.** GitHub would serve
  `https://tableurdb.github.io/tableurdb/`, and the address already given
  as the home of the product would stop working.
- **Keeping the pages in the publishing repository.** Two writings of the
  same fact drift, as they did.
