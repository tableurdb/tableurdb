# 0303 — An embedded page takes its height

- Status: Accepted
- Date: 2026-12-30
- Extends: 0067

## Context

A site shows a form or a dashboard in a frame (ADR 0067), 600 pixels high whatever it holds. A
long one scrolled inside a page that scrolls; a short one left a hole. The frame also showed
the names its base gives the form's table and view, which are for whoever works there.

A frame that takes its content's height brings a fault of its own: when a form goes from a long
page to its thanks, the site's page is suddenly shorter, and its visitor is looking at what
comes after it.

## Decision

- **The page says its height, and the site gives it.** Only the site's own page may change its
  frame, so the code to paste holds a script: some ten lines, written out for the site to read.
  It hears the instance's address alone, and only for the frame the message came from.
- **The page says what is to be seen, and the site goes there** when it is not in the window. A
  step turned, a refusal that names a field, the thanks: each takes the keyboard already. Two of
  the three browsers tried go there by themselves across a frame, the third does not always. The
  page of the site moves, or the part of it that scrolls, and what is shown is left clear of a
  bar the site keeps at the top.
- **What a visitor did not ask to move does not.** Nothing is said of what a pointer or a finger
  was put on, which is in sight, nor when a window comes back in front with the keyboard where it
  was left. While a button is held, the page would move under it and the press be of nothing.
- **What opens over the page is shown from its top:** a calendar with its month's name, not the
  day it stands on.
- **It tells the site that frames it, as the browser names it.** No other may: the link names
  its sites, and the browser holds to it. What is told is three numbers.
- **It is never lower than 560 pixels:** a month opens whole inside the frame. In a window lower
  than that, frame or not, a calendar scrolls.
- **What takes the place of the page is in sight too.** A link revoked, a session over: the frame
  goes back to its 600 pixels, and the site to it. It was drawn in the middle of a frame as long
  as the page before.
- **Without the script, all is still there.** A site that refuses it in its policy, or a code
  pasted before, keeps its 600 pixels, and the page scrolls in them. So does a frame told to hide
  the site's address, in the one browser that then hides it from the frame altogether.
- **A form's page tells its title and whose instance it is,** in a frame or not. The name of its
  table is no longer sent, nor that of its view once the form has a title: `share.open` answers
  `table: null` for a form, and its title as `view.name`.

A view of rows is not concerned: a grid or a calendar scrolls its own rows, and has no height
of its own.

## Rejected

- **A script the site loads from the instance.** Shorter to paste, but whoever holds the
  instance would then run what they like in every site that shows one of its forms.
- **A height set by hand.** It is wrong at the next question added, and on every phone.
