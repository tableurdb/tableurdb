# Connectors

Packages that automation services load to work with a TableurDB
instance. They call its REST API (`/api/v1`) with a token given through
OAuth 2.1 (`/oauth/authorize`, `/oauth/token`), and start from its
webhooks. They are neither in the image nor in the release archive: you
install them in the service (ADR 0212).

Example instance: `https://grid.example.org`. Example n8n:
`https://n8n.example.org`.

## n8n

`integrations/n8n` is an n8n community node package, `n8n-nodes-tableurdb`,
with no dependency:

- **TableurDB OAuth2 API**, the credential: an authorization code with
  PKCE (S256), the client's secret in a Basic header.
- **TableurDB**, the node: create, get, get many, update and delete the
  records of a table, chosen from lists of the bases and tables the token
  reaches. **Create or Update** finds the record by a field that keeps
  each value once, and creates it when none holds the value. What the
  instance refuses is told in its words; when the node goes on after an
  error, the item holds the refusal's code (`error`) and its sentence
  (`message`), and goes to the error output when there is one.
- **TableurDB Trigger**: starts a workflow when a webhook of the table
  delivers a change (a row created, updated, deleted, a status changed,
  rows imported).
- **TableurDB Webhook Secret**, the trigger's credential.

### Install

Copy the folder `integrations/n8n` into n8n's custom extensions, as
`node_modules/n8n-nodes-tableurdb`, then restart n8n. With Docker, for
one:

```bash
docker run … \
  -e N8N_CUSTOM_EXTENSIONS=/extensions \
  -v ./integrations/n8n:/extensions/node_modules/n8n-nodes-tableurdb:ro \
  n8nio/n8n
```

The nodes then appear as **TableurDB** and **TableurDB Trigger**.

### Connect

1. In n8n, create a **TableurDB OAuth2 API** credential. Copy its
   **OAuth Redirect URL**
   (`https://n8n.example.org/rest/oauth2-credential/callback`).
2. In TableurDB, under Administration, Applications, register an
   application with that address. Copy its client ID and its secret, shown
   once.
3. In the credential, type the instance URL (`https://grid.example.org`),
   the client ID and the secret, then **Connect my account**. TableurDB asks
   which bases n8n may reach, whether it may write and, if so, whether it may
   delete rows: the node's **Delete** needs it.

The instance must be reachable from n8n, and n8n's address from the
browser that connects.

### Start a workflow when rows change

1. Add a **TableurDB Trigger** node, choose its events, and copy its
   production URL (`https://n8n.example.org/webhook/…/webhook`).
2. In TableurDB, on the table, under Webhooks, make a webhook to that URL
   for the same events. Copy the secret it shows once.
3. In n8n, create a **TableurDB Webhook Secret** credential with that
   secret, choose it on the trigger, and publish the workflow.

The trigger answers 401 to a delivery that TableurDB did not sign with
that secret, or whose time is more than five minutes from n8n's clock. It
answers a delivery of an event it was not given without starting the
workflow. An instance's webhook only reaches a public address.

### Test

`pnpm check` runs the package's tests (`node --test`), with no n8n.

## Other services

A connector lives here when it needs nothing but open code (ADR 0212).
Until another one does, any service that sends an HTTPS request with a
bearer token, or receives a webhook, reaches the same API: an API token
from Settings, or an application registered in Administration.

## An extension to start from

`integrations/extensions/row-cards` is not a connector: it is an example of
an extension, a page of your own that a dashboard draws in a closed frame
(ADR 0240). It shows a view's rows as cards, and opens the row of the card
pressed. Copy the folder into your instance's folder of extensions, or
start yours from it:
[`docs/integrations/extensions.md`](../docs/integrations/extensions.md).
