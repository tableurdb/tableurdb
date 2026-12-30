# 0297 — A dashboard holds a text

- Status: Accepted
- Date: 2026-12-30
- Extends: 0035, 0253

## Context

A dashboard of twelve widgets is a wall of figures. Nothing said which of them were of sales
and which of stock, that every amount was before tax, or whom to ask. Whoever made one wrote
it in the widgets' titles, or in a mail beside the link.

## Decision

- **A text is a widget among the others:** a title, and under it a text if one is wanted. The
  title alone is a heading over the widgets that follow. It is added, moved, resized, copied
  and undone as they are.
- **Its text is Markdown, drawn as a formatted long text's is:** bold, lists, links. No HTML
  is read, and no image is fetched.
- **It lies on the page, in no frame.** A frame would say that there is a figure in it. Its
  frame shows only while the widgets are arranged.
- **It may be one row high,** where a widget that draws rows takes two. On a narrow page it
  is as tall as what it says; on a wide one, what a text has no room for scrolls, its title
  with it, from the keyboard too.
- **It reads no table.** The dashboard's filters leave it alone and it is not said to be "not
  filtered by" them, and a public link shows it as it is. Whoever reads the tables of the
  widgets beside it reads it; on a dashboard of texts alone, whoever reads the base.
- **A text stays a text.** A widget there is not turned into one, nor the other way round:
  nothing chosen for the one serves the other.

## Rejected

- **A description under the dashboard's name alone.** It is above everything, and says nothing
  of the eighth widget.
- **Figures written in the sentence** ("we sold {{total}}"). A second way to read a figure,
  whose rights, filters and errors would have to be told in the middle of a sentence.
- **Two kinds, a heading and a text.** A heading is a text that says no more than its title.

## Consequences

- `dashboard_widget_kind` takes `text` (migration 0044), whose settings hold `text`, 5,000
  characters at most (`widget.text_chars`).
- A widget of a base's snapshot may name no table. A snapshot that holds a text is refused by
  a version before this one.
- A dashboard's public link left open asks again, every five minutes, for its widgets as for
  their figures: a text is in the widget itself.
- A figure set beside the one before (ADR 0296) is made three rows high, not two: in every
  language, what it was fits under it.
- `dashboards.upsertWidget` refuses to make a text of another widget, or another of a text.
- `dashboards.widgetData` answers `invalid_arguments` for a text: there is nothing to read.
