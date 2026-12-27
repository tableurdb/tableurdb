# 0223 — A call of an automation may carry a secret of its own

- Status: Accepted; amended by 0244
- Date: 2026-12-22
- Amends: 0101

## Context

ADR 0101 gave a script's `fetch` the secrets of its automation, each kept
for one host and never given back. A call written as an action,
`call_webhook`, still had only an address and a body. To authenticate it,
a person had to put the key in the address or in the body, where the
editor shows it and the change trail keeps it. The secrets of the
automation were already there, unused by that action.

## Decision

- **A call may set headers**, ten at most, of the names and values a
  webhook's call may set. An automation already saved keeps its address
  and its body, and no header.
- **A header's value may name a secret of this automation**,
  `{{secret.NAME}}`. The instance puts the value in, only when the host
  of the address is the host the secret is kept for. A row's value is
  put in after that, so a row cannot name a secret of its own.
- **The same rules as a script's secret** (ADR 0101): never shown again,
  never given to a script, never on the change trail. Changing the
  address to another host, or the secret to another host, is refused
  until the secret is given again for that host. The trail names the
  headers of a call and holds none of their values.
- **The secrets stay those of the automation.** They are not shared with
  another automation of the base: a manager would otherwise spend a key
  another manager typed.
- **A header with a secret is not a script.** The switch
  `automationScripts` still holds scripts; a call with a secret header
  does not wait for it.

## Consequences

- Migration 0001 rewrites what the trail records of an automation, so
  that a header's value is not kept. The actions themselves stay in the
  automation's row: whoever may edit it already reads its address and
  its body.
- Undoing a change of the actions takes a header's value from the
  automation as it stands, for the same address and the same header.
  When it holds none, the change cannot be put back: it would send the
  call without its key.
- A key written as a header's own text, rather than as a secret's name,
  is still in the editor, as the address and the body are. The editor
  offers the secrets of the automation as soon as a call is there,
  whether or not scripts are allowed.

## Rejected

- **Secrets of the base, shared by its automations.** The same reason
  as ADR 0101: any manager could then spend a key they did not type.
- **Sealing the headers as a webhook's are sealed.** A webhook never
  reads its headers back. An automation's editor shows what it will
  send, as it shows the address and the body; a secret's name is what
  is shown of a key.
- **Putting a secret in the address or the body of the call.** Both are
  shown and both are kept on the trail. A header is the place a key
  belongs, and the trail can name it without its value.
