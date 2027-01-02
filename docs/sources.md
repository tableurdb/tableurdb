# Connecting a client database

TableurDB shows the tables of a PostgreSQL, MySQL, MariaDB, SQL Server or
Oracle database as a grid, and reads and writes their rows where they live
(ADRs 0006, 0026). This guide is for two people: whoever runs the TableurDB
instance, and whoever administers the database, called the DBA here.

- [Connect a database, step by step](#connect-a-database-step-by-step)
- The account and TLS on each engine: [PostgreSQL](#postgresql-13-or-later),
  [MySQL and MariaDB](#mysql-8016-or-later-and-mariadb-106-or-later),
  [SQL Server](#sql-server-2017-or-later), [Oracle](#oracle-19c-or-later)
- [When the connection is refused](#when-the-connection-is-refused)
- [Let people change rows](#let-people-change-rows)
- [Fields TableurDB adds](#fields-tableurdb-adds)
- [Changes made elsewhere](#changes-made-elsewhere)
- [Read a copy instead](#read-a-copy-instead)
- [When the DBA changes a table](#when-the-dba-changes-a-table)
- [A base held in a source](#a-base-held-in-a-source)
- [Statuses and signatures](#statuses-and-signatures)
- [How TableurDB uses the database](#how-tableurdb-uses-the-database)

## Connect a database, step by step

1. **The DBA makes an account for TableurDB**, and nothing else, with the
   right to read the tables to show. The statements are below, engine by
   engine. An administrator's account is refused: a PostgreSQL superuser; a
   MySQL or MariaDB account with any grant on `*.*` but `USAGE`; a SQL Server
   `sysadmin`, `db_owner`, or holder of `CONTROL`; an Oracle account with
   `DBA` or `SYSDBA`.
2. **The DBA turns TLS on**, with a certificate that names the host as
   TableurDB reaches it. The engine's section says how.
3. **The operator allows the host** in `docker/.env`, then applies it with
   `docker compose up -d` from that folder:

   ```sh
   TABLEURDB_SOURCES_ALLOWED_HOSTS=erp-db.example.org,*.db.example.org,10.0.0.0/24
   ```

   Names, `*.` domains, addresses and ranges, separated by commas. Empty, no
   source can be reached at all.

4. **An administrator declares the source**: Administration › Sources ›
   **Add a source**. A source manager may do it too (ADR 0126). The form
   takes the engine, the database, the host, the account and its password,
   and the certificate of the authority that signed the server's: your
   internal authority's, or the server's own when it signed itself. Left
   empty, the public authorities are trusted. **Test the connection** says
   what is wrong before anything is saved.
5. **The administrator, or the source manager, chooses the tables**: **Tables** on the source's line,
   tick the ones to show, choose the base, **Expose**. Their rows stay in the
   database. The list holds what the account may read, up to 2,000 tables; a
   search reaches the others. Tick a table before or after those its foreign
   keys name: each key becomes a link once both are in the base, unless
   something reads its field already: a filter, a rule, a formula, or a public
   link or a webhook that gives the table's values out.

## PostgreSQL (13 or later)

```sql
create role tableurdb login password '…';
grant connect on database erp to tableurdb;
grant usage on schema public to tableurdb;
grant select on public.customers, public.invoices to tableurdb;
```

For every table of the schema, those made later included:

```sql
grant select on all tables in schema public to tableurdb;
alter default privileges in schema public grant select on tables to tableurdb;
```

The default privileges hold for tables made by the role that runs the
statement.

To keep a column from TableurDB, grant the others by name, the primary key
among them: `grant select (id, name) on public.staff to tableurdb;`.

TLS: `ssl = on` in `postgresql.conf`, with `ssl_cert_file` and
`ssl_key_file`. Then a line in `pg_hba.conf` for where TableurDB calls from,
before any wider line that would refuse it, and `select pg_reload_conf();`:

```
hostssl  erp  tableurdb  10.0.0.0/8  scram-sha-256
```

Each transaction sets its own session, whatever the role or the database
sets (`ALTER ROLE … SET`): UTC, ISO dates and intervals, hex bytes,
`standard_conforming_strings = on`, read committed, `jit = off`.

A pooler such as PgBouncer may stand before the server, in session or in
transaction mode: nothing is kept from one transaction to the next. TLS is then
the pooler's (`client_tls_sslmode`), with a certificate that names its host.
Give the source no more connections than the pooler lends this account.

## MySQL (8.0.16 or later) and MariaDB (10.6 or later)

Choose the engine the server really is: it is checked, and the two differ.

```sql
create user 'tableurdb'@'%' identified by '…' require ssl;
grant select on erp.customers to 'tableurdb'@'%';
grant select on erp.invoices to 'tableurdb'@'%';
```

`%` lets the account in from any host; `'tableurdb'@'10.0.0.%'` narrows it,
in every statement that names the account.

TLS: `ssl_cert` and `ssl_key` in the server's configuration, and
`require_secure_transport = ON` to take nothing else. The certificate MySQL
makes by itself names no host: replace it.

The time zone tables are needed:

```sh
mysql_tzinfo_to_sql /usr/share/zoneinfo | mysql -u root mysql
```

Each session sets its own character set (`utf8mb4`), SQL modes and UTC, in
place of the server's and of `init_connect`: a mode such as
`EMPTY_STRING_IS_NULL` or `PAD_CHAR_TO_FULL_LENGTH` does not change what
TableurDB reads or writes.

- `tinyint(1)` shows as a checkbox, `enum` as a single select.
- `TIME` shows as text, longer than a day or negative included; binary and
  blob columns as `0x` and their first 1,000 bytes in hexadecimal.
- A text is filtered and sorted by its column's collation: the usual ones
  take `e` for `É`. Use a `_bin` or `_as_cs` collation to tell them apart.
  Formulas always compare by code point.
- A search compares letter by letter: `strasse` does not find `Straße`, nor
  `coeur` `cœur`, nor `cafe` a `café` whose accent is written apart from its
  `e`. The other databases find them.
- Groups, charts and **Unique** tell apart two texts that differ by their case
  or an accent, whatever the collation.
- On MySQL a link between tables needs `FOREIGN KEY … REFERENCES`: it
  ignores an inline `REFERENCES`, which MariaDB applies.
- A view the server cannot open for the account is not listed: one whose
  table was dropped or renamed and, on MariaDB, one that calls a function the
  account may not `EXECUTE`.
- MariaDB's `JSON` shows as a long text to a read-only account. It is a
  `LONGTEXT` in `utf8mb4_bin`, filtered and sorted by bytes. MySQL's `JSON`
  is filtered and sorted by `utf8mb4_unicode_ci`; joined to a text field by a
  formula, by that field's collation, as a list's text and `RECORD_ID()` are.
- MySQL's `JSON` holds a number with decimals, or past 64 bits, to some 17
  digits. A document with a number it would round is refused
  (`source_value_invalid`); the other databases keep every digit.
- `SQRT`, `EXP`, `LN`, `LOG` and `POWER` give 15 significant digits
  (ADR 0027).

## SQL Server (2017 or later)

A SQL login: Windows authentication is not supported.

```sql
create login tableurdb with password = '…';
use erp;
create user tableurdb for login tableurdb;
grant select on schema::dbo to tableurdb;
```

TLS: give the server a certificate that lasts and force encryption, in
`mssql.conf` on Linux:

```ini
[network]
tlscert = /etc/ssl/certs/mssql.pem
tlskey = /etc/ssl/private/mssql.key
forceencryption = 1
```

TableurDB connects in TDS 7.4, TLS required and the certificate verified,
never in strict encryption (TDS 8.0): a server set to accept strict
connections only cannot be a source (ADR 0026). SQL Server has no read-only
transaction: the account's grants are what keeps a read a read.

- `money` and `smallmoney` keep four decimals; `datetime2(7)` and
  `datetimeoffset(7)` their seven fractional digits.
- A `varchar` holds its code page only: use `nvarchar` or a `_UTF8`
  collation for other letters.
- Time zones go by their Windows names, whose rules for years long past are not
  always those of then: kept without a zone in Paris, noon on a July day of 1975
  reads an hour early. Keep such a date in a `datetimeoffset`.
- Numbers hold 38 digits at most; `SQRT`, `EXP` and their like give 15
  significant digits where the field says so.
- The choices of a check constraint are read only with the right to see the
  definition:

  ```sql
  grant view definition on dbo.orders to tableurdb;
  ```

## Oracle (19c or later)

Nothing to install: TableurDB speaks to the listener itself. The form takes
the **service name**.

```sql
create user tableurdb identified by "…";
grant create session to tableurdb;
grant select on erp.orders to tableurdb;
```

TLS: a listener on TCPS, port 2484 by custom, not the one in clear on 1521.
Paste its authority's certificate. No certificate is asked of TableurDB: set
`SSL_CLIENT_AUTHENTICATION = FALSE`.

Each session sets its own, whatever the database or a logon trigger sets:
UTC, the Gregorian calendar, a dot before decimals, texts compared by code
point, literals as written (`CURSOR_SHARING = EXACT`).

| On Oracle                                                   | In TableurDB                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| An empty text                                               | `''` is NULL                                                                                                    |
| A text's length                                             | 4,000, or 32,767 where the server is set to extended; longer shows blank, noted                                 |
| `NCHAR` or `NVARCHAR2` beside a text in `IF` or `SWITCH`    | the results become national texts; another text past 2,000 characters (16,000 extended) shows blank with a note |
| `NUMBER`                                                    | keeps no scale: `7.50` shows `7.5`; `NUMBER(p)` refuses decimals                                                |
| `NUMBER(1)`, `BOOLEAN`                                      | a checkbox when constrained to 0 and 1                                                                          |
| `DATE`                                                      | a day; writing the day keeps the time it held. Use `TIMESTAMP` to show a time                                   |
| A date of before the year 1                                 | shown by its year without its sign; formulas and sorts take it for what it is                                   |
| A table of close to 1,000 columns                           | a page reads some 990 at the most; a date counts twice, a float three times. Show a view of it that holds fewer |
| Links, and the values a lookup brings through them          | sorted, filtered and counted; they make no group and no distinct count                                          |
| Formulas with a regular expression                          | refused: no lookahead, and `$` matches before a last line break                                                 |
| A search in a `CLOB` or an `NCLOB`                          | puts case aside, not accents                                                                                    |
| `RAW`, `BLOB`, intervals, `ROWID`, `XMLTYPE`, spatial types | a read-only text; `JSON`, a read-only long text                                                                 |

## When the connection is refused

| The form says                               | What to look at                                                                                                                                                                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| This host is not allowed                    | `TABLEURDB_SOURCES_ALLOWED_HOSTS` names neither this host nor its domain or range (step 3)                                                                                                                                                               |
| Source unreachable                          | `ENOTFOUND`: the name does not resolve from TableurDB's container. `ECONNREFUSED`: nothing listens on that port. `ETIMEDOUT`: nobody answers, most often a firewall                                                                                      |
| The source does not offer TLS               | TLS is off on the server, or the port is its listener in clear (Oracle's 1521)                                                                                                                                                                           |
| The server's TLS is too old                 | It offers nothing later than TLS 1.1                                                                                                                                                                                                                     |
| The server takes encrypted connections only | The source is allowed to connect in clear, and the server wants TLS of everyone: take that permission back                                                                                                                                               |
| The source's certificate is not trusted, …  | `ERR_TLS_CERT_ALTNAME_INVALID`: the certificate does not name this host. `CERT_HAS_EXPIRED`: renew it. `CERT_TOO_WEAK`: make one with a key of 2,048 bits or more, signed with SHA-256. Any other: paste the certificate of the authority that signed it |
| This text is not a whole certificate        | What was pasted lost a line, or is not a PEM certificate                                                                                                                                                                                                 |
| The server does not let TableurDB in        | No line of `pg_hba.conf` takes this account, on this database, from the address shown; on MySQL and MariaDB, no account is open to that address. The address is TableurDB's, as the server sees it                                                       |
| Sign-in refused                             | The account or the password. MySQL and MariaDB say the same of an account that exists for another host only, and, in clear, of one that TLS alone lets in                                                                                                |
| Database not found on the source            | The database's name; on Oracle, the service's                                                                                                                                                                                                            |
| This account is an administrator            | Make an account for TableurDB alone (step 1)                                                                                                                                                                                                             |
| The server has no time zone tables          | Load them: [MySQL and MariaDB](#mysql-8016-or-later-and-mariadb-106-or-later)                                                                                                                                                                            |

**A server that cannot speak TLS** may be reached in clear once an
administrator of the instance allows it for that source and confirms the risk
(ADRs 0139, 0140): the password and every row then travel readable. The
sources' page keeps a warning while such a source exists, and
Administration › Security › Relaxed requirements lists it, says who allowed
it, and takes it back. `TABLEURDB_SOURCES_ALLOW_PLAINTEXT=true` connects
every source without TLS: for development only.

## Let people change rows

Off until two people say yes (ADR 0028): the DBA grants the right, then an
administrator ticks **Edit rows**, **Add rows** or **Delete rows** under the
table, in the source's **Tables**. The table needs a primary key. A right
granted on some columns opens those and leaves the others read-only.

```sql
-- PostgreSQL
grant update (status, issued) on public.invoices to tableurdb;
grant insert on public.customers to tableurdb;
grant usage on sequence public.customers_id_seq to tableurdb;
```

```sql
-- MySQL, MariaDB
grant update (status, issued) on erp.invoices to 'tableurdb'@'%';
grant insert on erp.customers to 'tableurdb'@'%';
```

```sql
-- SQL Server
grant update on dbo.invoices (status, issued) to tableurdb;
grant insert on dbo.customers to tableurdb;
```

```sql
-- Oracle
grant select, update (status, issued) on erp.invoices to tableurdb;
grant select, insert on erp.customers to tableurdb;
```

- A change is written only if the row still holds what the person saw, under
  a lock on the row. It leaves three lines in the history: asked, applied,
  confirmed.
- Changes made by other applications are not in that history.
- A row deleted here leaves the client's database at once. Where the table takes
  new rows too, it goes to the table's **Row trash**, and **Undo** brings it back:
  it is added again with what it held, its identifiers, its times and its
  documents among them, under the same key unless the database numbers its rows
  itself. What its fields do not show comes back too: an offset, a fraction of a
  second past the microsecond, a number or a date past what a field holds. What
  TableurDB reads in part only (a long binary, a shape, a variant), what a rule
  hid from the person who deleted the row, and a column the account may not fill
  come back empty, and the page says how many values did. Undone, a row added
  stays where anything in it has changed since, whoever changed it. Where the
  table takes no new row, nothing brings a deleted row back; where a rule keeps
  the person from a part of the table, only someone it does not hold can, from
  the Row trash. In both cases TableurDB asks first.
- A row added under the key of one that another program deleted starts with
  nothing of it, in every base that shows the table: no status, no signature,
  no value of a field TableurDB adds, no comment; a form's link that completed
  that row is revoked, and a run that waited on it ends. The row's history says
  so, and still gives the comments. One put back from the trash finds its own
  again, and nothing of a row that had its key since. A row that another
  program adds under that key is taken for the one before: nothing tells them
  apart.
- The primary key is given when a row is added, and is not changed after: what
  TableurDB keeps for a row (its status, its signatures, its comments, its
  history) is kept under that key, and the client's database may use it in
  other tables. An import, or a call to the API, that gives a row the key it
  has changes its other fields. Where a trigger or a computed key would give
  the row another one, the change is undone (`source_key_changed`).
- A number with more decimals or digits than its column takes
  (`numeric(10,2)`, `number(12)`, `money`) is refused
  (`source_value_invalid`), never rounded by the engine.
- A statement that changes no row, as under a trigger that returns NULL or a
  rule that does nothing instead, refuses the change
  (`source_write_ignored`).
- An import writes the same way, and says line by line what the database
  refused.

## Fields TableurDB adds

People can add fields of their own beside a client's columns, even on a table
they cannot change. The client's tables are never altered: the fields are
kept in a schema the DBA gives TableurDB (ADR 0032), one table there for each
exposed one. Name it in the source's form, **Schema kept for TableurDB**.

```sql
-- PostgreSQL
create schema tableurdb_side;
grant usage, create on schema tableurdb_side to tableurdb;
```

```sql
-- MySQL, MariaDB: a database of its own
create database tableurdb_side;
grant create, alter, select, insert, update, delete
  on tableurdb_side.* to 'tableurdb'@'%';
```

```sql
-- SQL Server: CREATE SCHEMA is alone in its batch
use erp;
GO
create schema tableurdb_side;
GO
grant create table to tableurdb;
grant alter, select, insert, update, delete
  on schema::tableurdb_side to tableurdb;
```

```sql
-- Oracle: the account's own schema, named in capitals (TABLEURDB)
grant create table to tableurdb;
alter user tableurdb quota 100m on users;
```

**Without such a schema**, the fields are kept in TableurDB, by the row's key
(ADR 0046). They filter a view (conditions joined by AND, up to 1,000 rows
found), and cannot sort or group it; formulas and rules do not read them, nor
an automation's conditions; its texts do. A field stays where it was made. A row deleted in TableurDB takes
its values with it, and finds them again if it is put back from the trash; a
new row of the same key starts with none of them.

## Changes made elsewhere

TableurDB can watch a table for the changes other applications make, show
them in open grids and tell webhooks and automations of them
(`source: external`, ADR 0031). Under the table, in the source's **Tables**:
**Changes made elsewhere**. The table needs a primary key.

**By a column that changes with the row**, a date or SQL Server's
`rowversion`. Index it. Rows added or changed are seen, rows deleted are not.

```sql
-- PostgreSQL: clock_timestamp(), not now(), which is when the
-- transaction began
alter table public.orders
  add column updated_at timestamptz not null default clock_timestamp();
create function touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger touch_updated_at before insert or update on public.orders
  for each row execute function touch_updated_at();
```

```sql
-- MySQL, MariaDB
alter table erp.orders add column updated_at datetime(3) not null
  default current_timestamp(3) on update current_timestamp(3);
```

```sql
-- SQL Server
alter table dbo.orders add rv rowversion;
```

**By SQL Server's Change Tracking**, which sees deletions too:

```sql
alter database erp set change_tracking = on
  (change_retention = 2 days, auto_cleanup = on);
alter table dbo.orders enable change_tracking;
grant view change tracking on dbo.orders to tableurdb;
```

Keep the retention longer than TableurDB may be stopped.

TableurDB's own writes are not told twice: each reads the column back before
it commits, and under Change Tracking its statements carry the context
`0x7461626c6575726462` (`tableurdb`). A change made after one of them is
told, and one made beside an edit the database refused; one found while
TableurDB writes the same row is told once that write has ended. A row dated ahead of the engine's clock is told once, and the page
warns when it is more than a day ahead.

## Read a copy instead

For a DBA who wants no live queries: under the table, in the source's
**Tables**, set **Reading** to **Copy in TableurDB**, and how often it is
refreshed (ADR 0034). The table is then read-only, and stays live until its
first copy is made.

- A refresh reads 1,000 rows at a time, in short read-only transactions, up
  to 1,000,000 rows. It tells open grids, webhooks and automations what was
  added, changed and deleted; no other watch is needed.
- **Incremental** reads only the rows whose change column moved
  (`updated_at`, `rowversion`), and everything once every 24 refreshes, or as
  many as you set, to see deletions. On a date, a pass stops at the engine's
  clock, copies rows dated ahead without moving its mark, and reads the last
  two minutes again for late commits; on a `rowversion`, it stops short of
  open transactions.
- A link from a copied table to one still read live shows empty: copy both.

## When the DBA changes a table

**Refresh fields**, under the table in the source's **Tables**, or in the
grid that says the table changed. A new column becomes a field, and a link
when the table its foreign key names is exposed; a field nothing reads yet
becomes one too when its column gains such a key. A column whose type changed
changes its field; the lists of an enumeration or a check constraint follow.
A dropped column's field goes to the trash, in the table and in those it
reads through its links, however far.

**Another primary key**, or one of several columns, is followed with what
TableurDB keeps for the rows: statuses, signatures, comments, history and the
fields it added (ADR 0314). Each row is read by its former key and by its new
one at once, so keep the former columns, with their values and their type,
until the fields are refreshed; then drop them if you wish.

- Where that cannot be done, the table stays readable and becomes read-only,
  and says why, above its rows and in the source's **Tables**: a column of the
  former key is gone, several rows share it, its type changed, or the account
  cannot create the table of the added fields again. Put that right, or give
  the former key back, then refresh the fields again. Where an earlier version
  took the key away and nothing says any more which it was, delete the table in
  TableurDB, which leaves its rows where they are, and expose it again: it
  starts with nothing.
- Without a primary key the table is read-only. What was kept for its rows
  comes back with the key.
- What was kept for a row that is gone is not given to another. The history of
  a row says when its key changed.
- A webhook, an automation and the rest of a run that failed go on with the row
  under its new key; the address of a row kept elsewhere, a bookmark or a
  program's, names it by the former one: take it again.
- A key names the row, so whoever reads the row reads it: the refresh names the
  fields of the new key that a rule hides from someone.
- The fields added in the side schema move to a new table there, whose name
  ends in `_2`, `_3`. TableurDB no longer reads the one before: drop it when
  you want.
- **A link that ends at the table** follows a foreign key to the whole of its
  new primary key. One whose foreign key names other columns becomes a plain
  field of the values it holds, its list on the other side goes, and the
  refresh names it. When its foreign key names the new primary key, refresh the
  fields of the table it is in: it is a link again. Where the key was changed
  under an earlier version, refresh the fields of the tables that lead to it.

A table dropped or renamed there, or that the source's account may no longer
read, says so instead, and no refresh brings it back: give it its name or its
right again. Otherwise expose the table under its new name, then delete the old
one, with the fields TableurDB kept beside it.

## A base held in a source

A base may keep the tables people make in it in a client's PostgreSQL, MySQL,
MariaDB or SQL Server database rather than in TableurDB's (ADR 0090): an
administrator chooses it when the base is made, **Where the tables live**.
Not on Oracle, nor in a store read from a copy. TableurDB makes a schema (a
database on MySQL and MariaDB) named `tableurdb_` and 26 characters, and needs
the right to:

```sql
-- PostgreSQL
grant create on database erp to tableurdb;
```

```sql
-- MySQL, MariaDB: tableurdb and 27 underscores
grant all on `tableurdb___________________________`.* to 'tableurdb'@'%';
```

```sql
-- SQL Server
grant create schema to tableurdb;
grant create table to tableurdb;
```

On MySQL and MariaDB each `_` stands for one character: the grant reaches the
names TableurDB gives, and no longer or shorter one.

- A failure makes neither the base nor the schema.
- A stored field is a column; a formula or a button stays in TableurDB.
  Multiple select, duration, collaborator, attachment, links, lookups,
  rollups, and who made or changed a row and when, are not offered there.
- Members, views, dashboards, files, comments and history stay in TableurDB.
- Renaming the base does not rename the schema. A base made there starts
  empty: no starting point is applied.
- Deleting a field or a table for good drops its column or table. Deleting
  the base for good keeps the schema, unless an administrator types its name.
- Tables the client already had are never altered.

## Statuses and signatures

A row of a client's table can have a status and be signed (ADRs 0033, 0137).
All of it is kept in TableurDB; the table needs a primary key, and nothing is
added to it. Each table has its own circuit, the compliance one until it is
changed.

- What a state forbids (a change, some fields, a deletion) is refused through
  TableurDB. Other applications can still change the row.
- A sealing state keeps a SHA-256 of the row's stored fields, `updated_at`
  and `rowversion` included. Every 5 minutes, or at the watch's pace when the
  table is watched, the row is compared with it. A row that no longer matches
  is marked in the grid, and those who moved or signed it are told, as are
  the owners; it has to leave the sealed state before it takes a new one.
- TableurDB installs no trigger. A DBA who wants other applications stopped
  writes their own.

## How TableurDB uses the database

- **Reads** hold to the source's limits, set in its form: the time of a query
  and the number of connections. They run in a read-only transaction where
  the engine has one.
- **A read nobody waits for any more is stopped on the server**: its page was
  left, or its filter changed. On PostgreSQL, MySQL and MariaDB the server is
  told on one more connection of the same account, for that moment
  (`pg_cancel_backend`, `KILL QUERY`). If that connection is refused, or leads
  to another server than the read's (replicas behind one address, some
  proxies), nothing is stopped there: the read goes on to the source's limit.
- **Every wait is bounded**: for a lock on a row or on a table's definition
  (an `ALTER TABLE`, a `LOCK TABLES`), the query's limit and 10 seconds at
  most; for a free connection, 10 seconds; for a server that stops
  answering, the limit and 5 seconds more, then the connection is closed.
- **Rows are found by their primary key, and links by their foreign key**, in
  the columns' own types, so that the database's indexes serve them. MySQL and
  MariaDB index a foreign key by themselves; PostgreSQL, SQL Server and Oracle
  do not. Without an index on it, finding the rows that point to a row reads
  the whole table.
- **A row's identifier is its key written as text**, in an address, the API
  and a webhook. It may be empty, or hold a tab or a line break. Bytes
  (`BINARY(16)`, `RAW`, `bytea`) are written in hexadecimal, as the field shows
  them; on MySQL, MariaDB and SQL Server, those that spell a text are that
  text. A row whose identifier is longer than 1,000 characters is read, and
  neither changed nor commented on (`invalid_row_id`).
- **A sort by a number, a date, or a date and time is served by the column's
  own index, both ways, when the column is `NOT NULL`** (ADR 0258), on
  PostgreSQL, MySQL, MariaDB and SQL Server: there are no empty cells to put
  last. Rows that hold the same value then follow their key in the direction of
  the sort. Oracle sorts the whole table, but by its key. So do the others for
  a column that may be empty, its empty cells put last; PostgreSQL's index
  still serves the least first. A text is sorted by a form of it that no plain
  index holds. A column made `NOT NULL` later counts after **Refresh fields**.
- **Administration › Sources › Tables names the indexes a table lacks**, with
  the statement the DBA would run: for its links, from 1,000 rows, and for what
  its views sort by, from 10,000, the most used first. A view that groups its
  rows, or sorts by a column no index would serve, asks for none. TableurDB
  never makes one: each is also one more to keep at every write. PostgreSQL,
  MySQL and MariaDB make an index while the table is written to; SQL Server and
  Oracle hold the writes until it is made, so choose a quiet hour, or add their
  `online` option where the edition has it.

- **A date and time without a zone** is read in the source's, UTC unless the
  form says otherwise, whatever the year. On MySQL and MariaDB, outside 1970
  to 2037, its offsets come from the instance's own data (ADR 0187).
  One the zone would take out of the years 1 to 9999, as `0001-01-01` in
  Paris, is read as their first or last instant.
- **A read replica** may be named in the form, with its password typed even
  when it is the primary's; its host must be allowed too. Grids and the API
  read it. When it does not answer, they read the primary, and the replica is
  tried again every 30 seconds without holding anyone up. Writes go to the
  primary, and so do the reads that decide them, seals and their checks, and
  the reading that confirms a write: a replica may be behind.
- **A host taken off the allowed list** is cut off at once: live tables and
  bases held there are refused until it is allowed again, their fields and
  views kept; copied tables go on showing their last copy, and their
  refreshes fail. The sources' page says how many tables that touches.

## Sample databases

Chinook, Northwind, Sakila, Pagila and AdventureWorks on five engines over
TLS, to try TableurDB on: [`docker/lab/README.md`](../docker/lab/README.md).

```bash
./scripts/lab/up.sh --mssql
./scripts/lab/seed.sh --all
TABLEURDB_LAB_HOST=127.0.0.1 \
TABLEURDB_LAB_TLS_CA="$PWD/docker/lab/certs/ca.crt" \
  pnpm test:samples
```
