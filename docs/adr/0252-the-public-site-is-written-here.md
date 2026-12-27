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
fails the pull request that made it. The published site still takes the
guides and the notes of the latest release: it does not describe a version
nobody can install yet.

`tableurdb.github.io` remains, because the public address requires it. It
holds the workflow that reads this repository, builds the site and
publishes it. It holds no page.

The image an instance runs does not contain the site.

## Consequences

A change to a page of the site and a change to the product go through the
same review. The published address stays `https://tableurdb.github.io/`.
Until a name of the project's own is used, GitHub's rule on that address
keeps the second repository as the place that publishes.

## Rejected

- **Publishing from this repository as a project site.** GitHub would serve
  `https://tableurdb.github.io/tableurdb/`, and the address already given
  as the home of the product would stop working.
- **Keeping the pages in the publishing repository.** Two writings of the
  same fact drift, as they did.
