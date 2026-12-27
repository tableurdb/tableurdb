# Formulas

A formula field computes a value from other fields of the same row.

A field is named in braces: `{Price}`, `{First name}`. Names ignore
upper and lower case. Text is quoted with `"` or `'`; a quote inside it
is written twice, or after a `\`. Arguments are separated by `,` or `;`.

Operators: `+` `-` `*` `/` `%` `&` (joins text) `=` `==` `<>` `!=` `<`
`>` `<=` `>=` `&&` `||`. A formula pasted from a document may carry `×`
`÷` `≠` `≤` `≥` and curly quotes: they are read as the signs they stand
for. A blank compared or used in arithmetic stays blank. Division by
zero is blank.

A date counts in days: `{Start} + 30` is thirty days later, and
`{End} - {Start}` the days between the two. For another unit, use
`DATE_ADD` and `DATETIME_DIFF`.

`{Stock} = BLANK()` asks what `IS_BLANK({Stock})` asks, and `<>` the
contrary: a zero is a number, not a blank. A box that is not ticked counts
as blank there.

Functions ignore upper and lower case. An argument in brackets is
optional.

## Numbers

| Function                        | What it gives                                       | Example                    |
| ------------------------------- | --------------------------------------------------- | -------------------------- |
| `SUM(number, …)`                | Adds up the numbers and lists of numbers.           | `SUM({Price}, {Fees})`     |
| `AVERAGE(number, …)`            | The mean of the numbers given.                      | `AVERAGE({Price}, {Fees})` |
| `MIN(value, …)`                 | The smallest value, number or date.                 | `MIN({Price}, 100)`        |
| `MAX(value, …)`                 | The largest value, number or date.                  | `MAX({Price}, 0)`          |
| `ROUND(number, [decimals])`     | Rounds to the nearest, with no decimals by default. | `ROUND({Price} * 1.2, 2)`  |
| `ROUNDUP(number, [decimals])`   | Rounds away from zero.                              | `ROUNDUP({Price}, 0)`      |
| `ROUNDDOWN(number, [decimals])` | Rounds toward zero, cutting the decimals.           | `ROUNDDOWN({Price}, 1)`    |
| `INT(number)`                   | The whole number just below: `INT(-1.5)` is `-2`.   | `INT({Price})`             |
| `FLOOR(number)`                 | The whole number just below, as `INT` gives.        | `FLOOR({Price})`           |
| `CEIL(number)`                  | The whole number just above.                        | `CEIL({Price})`            |
| `ABS(number)`                   | The number without its sign.                        | `ABS({Price} - {Fees})`    |
| `MOD(number, divisor)`          | The remainder of the division.                      | `MOD({Quantity}, 12)`      |
| `POWER(base, exponent)`         | The base raised to the given power.                 | `POWER({Quantity}, 2)`     |
| `SQRT(number)`                  | Square root; blank for a negative number.           | `SQRT({Quantity})`         |
| `EXP(number)`                   | Exponential: _e_ to the power of the number.        | `EXP({Quantity})`          |
| `LN(number)`                    | Natural logarithm; blank for 0 or less.             | `LN({Quantity})`           |
| `LOG(number, [base])`           | Logarithm, in base 10 by default.                   | `LOG({Quantity}, 2)`       |
| `SIGN(number)`                  | `-1`, `0`, or `1`, by its sign.                     | `SIGN({Price} - {Fees})`   |
| `EVEN(number)`                  | The next even number, away from zero.               | `EVEN({Quantity})`         |
| `ODD(number)`                   | The next odd number, away from zero.                | `ODD({Quantity})`          |
| `VALUE(text)`                   | Reads text as a number.                             | `VALUE({Code})`            |

## Text

| Function                                      | What it gives                                                               | Example                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `CONCAT(text, …)`                             | Joins texts end to end, as the `&` operator does.                           | `CONCAT({First name}, " ", {Name})`                        |
| `LEFT(text, count)`                           | The first characters.                                                       | `LEFT({Code}, 3)`                                          |
| `RIGHT(text, count)`                          | The last characters.                                                        | `RIGHT({Code}, 2)`                                         |
| `MID(text, start, [count])`                   | The characters from a position, 1 for the first.                            | `MID({Code}, 2, 3)`                                        |
| `LEN(text)`                                   | The number of characters.                                                   | `LEN({Name})`                                              |
| `LOWER(text)`                                 | The text in lower case.                                                     | `LOWER({Email})`                                           |
| `UPPER(text)`                                 | The text in upper case.                                                     | `UPPER({Name})`                                            |
| `TRIM(text)`                                  | The text without leading and trailing spaces.                               | `TRIM({Name})`                                             |
| `SUBSTITUTE(text, old, new)`                  | Replaces every occurrence of a text with another.                           | `SUBSTITUTE({Phone}, " ", "")`                             |
| `REPLACE(text, start, count, new)`            | Replaces characters from a position.                                        | `REPLACE({Code}, 1, 2, "FR")`                              |
| `FIND(sought, text, [start])`                 | Where the sought text starts, case included; 0 when it is not there.        | `FIND("@", {Email})`                                       |
| `SEARCH(sought, text, [start])`               | Like `FIND`, ignoring upper and lower case.                                 | `SEARCH("sas", {Name})`                                    |
| `REPT(text, times)`                           | Repeats a text, up to 10,000 characters.                                    | `REPT("★", {Quantity})`                                    |
| `T(value)`                                    | The value when it is text, otherwise empty text.                            | `T({Name})`                                                |
| `TEXT_BEFORE(text, delimiter)`                | What comes before the first delimiter; blank when it is not there.          | `TEXT_BEFORE({Email}, "@")`                                |
| `TEXT_AFTER(text, delimiter)`                 | What comes after the first delimiter; blank when it is not there.           | `TEXT_AFTER({Email}, "@")`                                 |
| `TEXT_SPLIT(text, separator)`                 | Splits the text into a list.                                                | `TEXT_SPLIT({Notes}, ",")`                                 |
| `ENCODE_URL_COMPONENT(text)`                  | Encodes the text to put it in a web address.                                | `"https://example.com/?q=" & ENCODE_URL_COMPONENT({Name})` |
| `JSON_EXTRACT(json, "path")`                  | A JSON document's value at a path, such as `$.client.name` or `$.lines[0]`. | `JSON_EXTRACT({Notes}, "$.client.name")`                   |
| `REGEX_MATCH(text, "pattern")`                | True when the text matches the regular expression.                          | `REGEX_MATCH({Code}, "^[A-Z]+-[0-9]+$")`                   |
| `REGEX_EXTRACT(text, "pattern")`              | The first part of the text that matches the regular expression.             | `REGEX_EXTRACT({Notes}, "[0-9]+")`                         |
| `REGEX_REPLACE(text, "pattern", replacement)` | Replaces every part that matches the regular expression.                    | `REGEX_REPLACE({Phone}, "[^0-9]", "")`                     |
| `MD5(text)`                                   | The text's MD5 digest, in hexadecimal.                                      | `MD5({Email})`                                             |
| `SHA256(text)`                                | The text's SHA-256 digest, in hexadecimal.                                  | `SHA256({Email})`                                          |
| `SHA512(text)`                                | The text's SHA-512 digest, in hexadecimal.                                  | `SHA512({Email})`                                          |

## Logic

| Function                                    | What it gives                                                        | Example                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `IF(condition, then, [else])`               | One value or the other, by the condition.                            | `IF({Paid}, "Settled", "Follow up")`                                       |
| `SWITCH(value, case, result, …, [default])` | The result of the first case equal to the value.                     | `SWITCH({Status}, "Open", 1, "Closed", 2, 0)`                              |
| `AND(condition, …)`                         | True when every condition is.                                        | `AND({Paid}, {Delivered})`                                                 |
| `OR(condition, …)`                          | True when at least one condition is.                                 | `OR({Paid}, {Delivered})`                                                  |
| `XOR(condition, …)`                         | True when an odd number of conditions are.                           | `XOR({Paid}, {Delivered})`                                                 |
| `NOT(condition)`                            | The opposite of the condition.                                       | `NOT({Paid})`                                                              |
| `TRUE()`                                    | The true value.                                                      | `TRUE()`                                                                   |
| `FALSE()`                                   | The false value.                                                     | `FALSE()`                                                                  |
| `BLANK()`                                   | A blank value.                                                       | `IF({Quantity} > 0, {Price}, BLANK())`                                     |
| `IS_BLANK(value)`                           | True when the value is blank: nothing, empty text, or an empty list. | `IS_BLANK({Email})`                                                        |
| `IS_NOT_BLANK(value)`                       | True when the value is filled.                                       | `IS_NOT_BLANK({Email})`                                                    |
| `ERROR([message])`                          | An error, shown in the cell with its message.                        | `IF({Quantity} < 0, ERROR("Negative quantity"), {Quantity})`               |
| `IS_ERROR(value)`                           | True when the value is an error.                                     | `IS_ERROR(IF({Quantity} = 0, ERROR("No quantity"), {Price} / {Quantity}))` |

## Dates

Formulas go by the reader's time zone: `TODAY()` is the reader's date, and
a field that keeps a time zone of its own is read by the reader's clock
too. Units for a duration are `years`, `months`, `weeks`, `days`, `hours`,
`minutes`, and `seconds`.

Years, months, weeks and days go by the reader's calendar and clock: from
the first of February to the first of March is one month wherever they are,
and a day after ten o'clock is ten o'clock, also on the night the clocks
change. Hours, minutes and seconds are the time that went by: from ten to
ten across that night, 23 or 25 hours. A time the clocks skip is read in
the hour that follows it.

| Function                                 | What it gives                                                                     | Example                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------ |
| `TODAY()`                                | Today's date, in the reader's time zone.                                          | `TODAY()`                                        |
| `NOW()`                                  | The date and time now.                                                            | `NOW()`                                          |
| `DATE_ADD(date, number, "unit")`         | Adds years, months, weeks, days, hours, minutes or seconds; blank past year 9999. | `DATE_ADD({Start}, 30, "days")`                  |
| `DATETIME_DIFF(date1, date2, ["unit"])`  | `date1` minus `date2`, in days by default; negative when `date1` comes first.     | `DATETIME_DIFF({End}, {Start}, "days")`          |
| `DATETIME_FORMAT(date, "format")`        | The date as text, with `YYYY`, `MM`, `DD`, `HH`, `mm`, `dddd`, `MMMM`…            | `DATETIME_FORMAT({Start}, "DD/MM/YYYY")`         |
| `DATETIME_PARSE(text, ["format"])`       | Reads text as a date, in the given format (`YYYY`, `MM`, `DD`, `HH`, `mm`, `ss`). | `DATETIME_PARSE({Code}, "DD/MM/YYYY")`           |
| `DATESTR(date)`                          | The date as text, such as 2026-11-08.                                             | `DATESTR({Start})`                               |
| `YEAR(date)`                             | The year.                                                                         | `YEAR({Start})`                                  |
| `MONTH(date)`                            | The month, from 1 to 12.                                                          | `MONTH({Start})`                                 |
| `DAY(date)`                              | The day of the month.                                                             | `DAY({Start})`                                   |
| `HOUR(date)`                             | The hour, from 0 to 23.                                                           | `HOUR({Start})`                                  |
| `MINUTE(date)`                           | The minutes.                                                                      | `MINUTE({Start})`                                |
| `SECOND(date)`                           | The seconds.                                                                      | `SECOND({Start})`                                |
| `WEEKDAY(date)`                          | The day of the week, from 0 (Sunday) to 6 (Saturday).                             | `WEEKDAY({Start})`                               |
| `WEEKNUM(date)`                          | The ISO week number.                                                              | `WEEKNUM({Start})`                               |
| `IS_BEFORE(date1, date2)`                | True when `date1` comes before `date2`.                                           | `IS_BEFORE({End}, TODAY())`                      |
| `IS_AFTER(date1, date2)`                 | True when `date1` comes after `date2`.                                            | `IS_AFTER({End}, {Start})`                       |
| `IS_SAME(date1, date2, ["unit"])`        | True when both dates fall on the same day, or in the same unit.                   | `IS_SAME({Start}, TODAY(), "month")`             |
| `WORKDAY(start, days, ["holidays"])`     | The date after this many working days, Monday to Friday, skipping holidays.       | `WORKDAY({Start}, 10, "2026-12-25, 2027-01-01")` |
| `WORKDAY_DIFF(start, end, ["holidays"])` | The working days between two dates, both counted.                                 | `WORKDAY_DIFF({Start}, {End})`                   |
| `FROMNOW(date, ["unit"])`                | The time between now and the date, in days by default.                            | `FROMNOW({Start}, "days")`                       |
| `TONOW(date, ["unit"])`                  | The time between the date and now, as `FROMNOW` gives.                            | `TONOW({End}, "hours")`                          |

## Lists

Lookups, rollups, and some fields give a list. `COUNT`, `COUNTA`, and
`COUNTALL` also take separate values.

| Function                              | What it gives                                                   | Example                          |
| ------------------------------------- | --------------------------------------------------------------- | -------------------------------- |
| `ARRAY_JOIN(list, [separator])`       | The list's values as one text, separated by a comma by default. | `ARRAY_JOIN({Tags}, " · ")`      |
| `ARRAY_UNIQUE(list)`                  | The list without its duplicates.                                | `ARRAY_UNIQUE({Tags})`           |
| `ARRAY_COMPACT(list)`                 | The list without its blank values.                              | `ARRAY_COMPACT({Tags})`          |
| `ARRAY_SORT(list, ["asc" or "desc"])` | The list sorted, blanks last.                                   | `ARRAY_SORT({Tags}, "desc")`     |
| `ARRAY_SLICE(list, from, [to])`       | Part of the list, counted from 1; `-1` is the last value.       | `ARRAY_SLICE({Tags}, 1, 3)`      |
| `ARRAY_FLATTEN(list, …)`              | The values of every list, one after the other.                  | `ARRAY_FLATTEN({Tags}, {Notes})` |
| `COUNT(value, …)`                     | How many values are numbers.                                    | `COUNT({Price}, {Fees})`         |
| `COUNTA(value, …)`                    | How many values are filled.                                     | `COUNTA({Tags})`                 |
| `COUNTALL(value, …)`                  | How many values in all, blanks included.                        | `COUNTALL({Tags})`               |

## Row

| Function               | What it gives                                | Example                |
| ---------------------- | -------------------------------------------- | ---------------------- |
| `RECORD_ID()`          | The row's id.                                | `RECORD_ID()`          |
| `AUTONUMBER()`         | The row's number, given when it was created. | `AUTONUMBER()`         |
| `CREATED_TIME()`       | When the row was created.                    | `CREATED_TIME()`       |
| `LAST_MODIFIED_TIME()` | When the row was last changed.               | `LAST_MODIFIED_TIME()` |
