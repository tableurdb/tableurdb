# 0233 — A formula is a rule of its rows

- Status: Accepted; amended by 0273
- Date: 2026-12-24
- Amends: [0141](0141-a-fields-rules-on-its-values.md), whose "not now" left
  a rule across several fields
- Relates to: 0103 (what a writer saw), 0144 (a field shown on some rows),
  0210 (a date keeps to a span), 0221 (records written by their key)

## Context

A field holds its own values to a shape: a number between two bounds, a date
in a span, a text to a length or a mask, a value in every row (0141, 0210).
Nothing holds two fields of a row to each other. A stay that ends before it
starts, a discount larger than the price, a delivery with neither an address
nor a pick-up point: each field is right by itself and the row is wrong.

Those who meet it write a formula that shows the fault, and a view that lists
the rows where it reads false. The table is then put right after the fact, by
whoever looks at that view.

## Decision

A formula field may be **a rule of its rows**: the setting `check` of its
field, "Refuse a row where this reads false" in the field's dialog.

- **A write that leaves a row where the rule reads false is refused**
  (`row_check_failed`), whole: a row added, a row changed, from the grid, a
  form, an import, an automation, the API or an agent's tool. The refusal
  names the rule by its label, which is the sentence its maker chose ("Ends
  after it starts"); a writer from whom the rule's field is hidden is refused
  without it. Whoever answers a public form reads it, the field on the form
  or not: it is what tells them what to correct. An import names the lines
  refused and writes the others, as it does for a field's own rules.
- **False only.** A formula reads nothing where a field it needs is empty, and
  an error where it cannot be computed: neither refuses. `{Ends} >= {Starts}`
  lets a stay with no end through; a maker who wants both dates asks for a
  value in each field, or says so in the formula.
- **Read after the write, in its transaction, by the engine that reads the
  grid.** There is one meaning of a formula: the rule a writer is refused by is
  the value the grid shows. It is read whole, whatever the writer may read: a
  field hidden from them counts as it is stored.
- **Asked of a change only when the change sets a field the rule reads,**
  directly or through the formulas it names; asked of every new row. A row the
  rule would refuse, written before the rule was, stays, and can be changed
  elsewhere; the first change of a field the rule reads must put it right. A
  view filtered on the formula finds such rows.
- **Only what a row stores.** A formula is refused as a rule
  (`row_check_invalid`) when it does not read true or false, or when it reads
  what moves without a write to its row: a link, what is read through one (a
  lookup, a rollup), the dates the instance sets, the day's date or the
  moment. Such a rule would refuse a row nobody touched, or accept today what
  it refuses tomorrow. "Not before today" is a date's own span (0210).
- **A rule is not undone by the way.** A change of a field that would leave a
  rule unable to be one (a formula it reads through made to read a link, a yes
  or no it gives made a number) is refused and names the rule
  (`row_check_in_use`). Deleting a field a formula reads was already refused.
- **Tables of the instance only.** A client's table is held by the client's
  database, whose constraints are its own and are already told when they
  refuse a write.
- **A copy brings its rows as they were.** A table's copy, a snapshot's import
  and a restore point write the rows the source held, those a rule would refuse
  today among them, and the rule with its field: it holds what is written next.
  A row brought back from the trash is the same: a rule made while it lay
  there does not keep it out, and holds its next write.

## Rejected

- **A constraint of the database** (`CHECK`). A formula is compiled for a read,
  over fields whose SQL is each type's own, with a time zone; a second compiler
  for a constraint is a second meaning of a formula. Adding one validates every
  row at once, so a rule could not be set while one old row breaks it, and its
  refusal names a constraint, not what the maker wrote.
- **A list of conditions beside the fields** (a filter that must hold). A third
  place to say something of a row, after formulas and filters, with less than a
  formula says. A formula is already written, named, shown in the grid, and
  filtered on.
- **Refusing a row where the rule reads nothing.** Every row half filled would
  be refused by every rule that reads its empty fields, and "required" already
  says that a field must hold a value.
- **Asking every rule at every write.** A row wrong before the rule was set
  could no longer be changed at all, not even to note why.
- **A message of its own for each rule.** The label is one, translated by
  nobody because its maker wrote it, and already shown above the column.

## Consequences

- A text is held to a free regular expression, which 0141 left for later
  beside the mask: `REGEX_MATCH({Code}, "…")` as a rule. An empty text does not
  match, so such a rule says itself whether nothing passes (`IS_BLANK`).
- One more read in a write's transaction, only in a table that holds a rule the
  write concerns: the rows written, the rules' fields alone.
- A rule that reads the day or the hour of an instant reads it in UTC, as
  everything the server reads without a reader does.
- Three refusals more for API clients: `row_check_failed`, `row_check_invalid`,
  `row_check_in_use`. A table's description says which formula is a rule.
- An undo that would put a row back where a rule refuses it is refused like any
  other change.
