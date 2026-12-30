# 0304 — A dashboard says when it was read

- Status: Accepted
- Date: 2026-12-30
- Extends: 0294

## Context

A dashboard's figures are read again every five minutes (ADR 0294), and at once when a table
changes in TableurDB. Nothing said so. Whoever changed a row in their own database, or was
about to read a figure out in a meeting, could not tell of when it was, nor ask for it again
but by loading the page. On a screen in a workshop, the browser and the navigation took the
place of the figures.

## Decision

- **Under its name, a dashboard says when its figures were read:** the moment of the oldest on
  the page, none being older. The time alone when it was today, with its day otherwise.
- **When they could not be read again, the same line says since when,** in the colour of a
  warning, in the app and on a public link: for want of a server, when all of them are so. When
  some alone are, a figure too long to read or too many asked this minute, the line says that
  some are late, and each of those says it under itself. What is kept on the page is what
  passes: no server, no database behind it, too many reads. A figure refused for a reason of its
  own is not kept, and its widget says why.
- **A button reads them again,** all at once, with what the dashboard holds. It does what the
  five minutes do, and asks nothing more of the server: pressed while they are on their way, it
  does nothing. A dashboard of texts alone has neither the line nor the button.
- **Another gives them the whole screen.** The page takes it, not the figures alone: a menu, a
  date's calendar and a message are drawn beside the page's content, and would not be seen. The
  navigation and what arranges the dashboard leave; its filters stay. The page opened next gives
  the screen back. It is not offered while the dashboard is being arranged.
- **What a browser does not allow is not offered:** a phone that keeps its screen for films, a
  frame whose site did not say it may.
- **A table read from a copy** (ADR 0034) is no newer for being read again: a public link says
  of when the oldest copy is, as the app did.

The rows a view and an extension show count among the figures. What an extension's own page
does with them is not told.

## Rejected

- **A choice of how often.** Five minutes suit a screen, a change made in TableurDB is heard
  at once, and the button does the rest. A shorter time, chosen for one screen, is paid by a
  client's database for every page left open.
- **An age, "3 minutes ago".** It moves without anything having happened, and a screen seen
  from afar has no clock beside it to check it by.
- **Keeping the screen awake.** The machine's own setting decides, and is where one looks.
