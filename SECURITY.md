# Security policy

## Reporting a vulnerability

Please report (suspected) security vulnerabilities privately through GitHub: [report a vulnerability](https://github.com/tableurdb/tableurdb/security/advisories/new). Do not open a public issue.

- You will receive an answer within 7 working days.
- If the issue is confirmed, a fix is released as soon as its complexity allows, and the advisory is published with it.

If you believe an issue is already being exploited in the wild, say so in
the first private message so triage can jump the queue.

## Supported versions

Security fixes go into the next release, and the latest release is the
only one supported: until 1.0 no earlier version receives a fix. Each
release's notes say first what an operator must do before installing it.

## Scope

In scope: flaws that let an untrusted person break confidentiality,
integrity, or availability of a TableurDB instance or of data it holds —
for example authentication bypass, privilege escalation across bases or
roles, injection into bound queries or templates, secret exposure, or
unsafe defaults that an operator cannot reasonably be expected to catch.

Out of scope (report only if you believe the product makes them worse than
the platform already allows):

- Weaknesses that need physical access, a compromised workstation, or a
  malicious browser extension already running as the signed-in person.
- Issues that need the operator to disable TLS verification, share
  `AUTH_ENCRYPTION_KEY`, or publish administrator credentials.
- Denial of service that only exhausts CPU, memory, or disk on a machine
  the attacker can already reach with the same cost as any HTTP client.
- Social engineering of instance administrators.
- Findings that exist only in development mode on loopback.

Client databases connected as sources stay under the operator's control:
TableurDB must not change the definition of a table it finds there (it
makes tables of its own only in a schema granted for that,
[`docs/sources.md`](docs/sources.md)); a report about rights on a source
should say what account and grants the operator configured.

## Incident response

When a report or an alert looks real:

1. **Triage** — the maintainer listed in [`.github/CODEOWNERS`](.github/CODEOWNERS)
   opens a private advisory (or replies on the existing one), confirms
   severity, and decides whether a fix, a workaround, or a documentation
   change is enough.
2. **Fix** — the correction and its tests stay private until the version that
   holds them is ready. Its pull request is opened then, and the version
   published as soon as it is merged. Public issues and pull requests must
   not describe the exploit.
3. **Disclose** — publish the advisory once that version is out, and say in
   its release notes what it means for an operator.
4. **Notify** — there is no separate mailing list yet; GitHub Security
   Advisories and the release notes are the channels.

## What protects an instance

What follows describes what the software does: it is not a certification,
and no third party has audited it. Whoever runs an instance remains
responsible for their own regulatory obligations (notices to the people
whose data it holds, retention, and the like); this repository ships no
legal templates.

### Connections

TableurDB serves HTTPS only (ADR 0029): the operator's certificate, or one signed by the instance's own authority, which is name-constrained to the instance's addresses and whose private keys are stored encrypted with `AUTH_ENCRYPTION_KEY`. Plain HTTP on the same port gets a redirect and nothing else, with one exception the operator turns on (`TABLEURDB_PROXY_ALLOW_PLAINTEXT`, ADR 0199): a reverse proxy they declared, on the same machine or a private network, may forward in clear what people asked it over HTTPS. `PUBLIC_URL` must be HTTPS; plain HTTP is accepted only for the development server on the machine's loopback. HSTS is sent with the operator's certificate. Passkeys (WebAuthn) also need a DNS hostname or `localhost` in `PUBLIC_URL`, matching the address people open; an IP-only origin keeps HTTPS and TOTP.

The app's page runs only the scripts the instance serves, none inline, and no other site frames it but the ones a shared link names (ADR 0067). It also tells the browser that it uses no camera, microphone, location, motion sensor, payment or device port: a script that came in by a hole would be refused them too.

Every connection TableurDB opens beyond the machine's loopback is TLS with the certificate verified, and it refuses to start on a setting that breaks this (ADR 0030): its PostgreSQL (`sslmode=verify-full`), S3, SAML, and OIDC. Clients' databases and webhooks are held to it when they are declared and called, and SMTP (implicit TLS or required STARTTLS) when mail is sent: a relay that offers no encryption receives nothing. In the compose stack, PostgreSQL takes TLS connections only, and RustFS serves HTTPS, both with certificates from the instance's internal authority, which only TableurDB trusts, name-constrained to the services.

Besides that one, two requirements may be relaxed, each by an administrator of the instance who confirms the risk, and only there: one client database connecting without TLS, and Administration's notification channels, heartbeats and collectors reaching a private network. All three are listed on one page, Administration › Security › Relaxed requirements. The two an administrator relaxes say who did and when; each change goes to the sign-in trail, and either is taken back from the same page (ADR 0140). No setting turns certificate verification off.

The identity provider an administrator names may be on a private network, which is no relaxed requirement: naming it is their choice (ADR 0135). The machine itself and a cloud's metadata stay refused.

### Sessions and factors

Sign-in sets a `__Host-` session cookie, `HttpOnly`, `Secure`, and `SameSite=Strict`, only after the password check succeeds. A change or a live connection made with that cookie is taken only from the app's own pages: the browser says which page sent it, and one of another origin is refused. When TOTP or a passkey is enrolled, that factor must succeed before the cookie is set.

Passwords are hashed with Argon2id (64 MiB). TOTP secrets are encrypted at rest with AES-256-GCM under `AUTH_ENCRYPTION_KEY`. Backup codes are stored as hashes. The server keeps a WebAuthn public key and signature counter only; biometrics stay on the device.

### The security policy

The security policy is the administrator's, from defaults most organizations keep (ADR 0043, Administration > Security > Policy):

- Whoever holds a role of Administration always needs an authenticator app or a passkey, whatever the policy or their identity provider says (ADR 0163). By default, base owners need a second factor too.
- An account locks for 15 minutes after 10 failed passwords or codes in a row, counted per account whatever the address, and guesses sent together take turns so that none is compared past the count (each API process keeps its own turns).
- A password or a code asked again of a signed-in person (to sign a row or a step, for a change in Administration, to change a second factor or the password, to delete the account) counts toward the same lock. A locked account's is not compared, and each one refused is on the sign-in trail (ADR 0162). An account with nothing to type (no password, and no authenticator a step asks) signs with a sign-in less than ten minutes old; nobody acting as someone signs (ADR 0171).
- An address with no account locks the same way, so that a lock tells nothing of whether it has one: its failures are counted in the database, shared by every process and kept across a restart, under a keyed digest of the address (ADR 0158).
- Requests are limited per client address a minute (sign-ins to 20 by default), counted across every process. An IPv6 client is counted by its `/64` network, so that using another address of it changes nothing (ADR 0159). While the database cannot count, each process counts for itself, under the same limits (ADR 0161).
- Sessions end after 15 minutes idle and 12 hours in any case.
- Passwords have 12 characters at least, with no character classes or expiry. A new one is none of the 10,000 passwords people choose most among those of that length, nor the account's address, the part before its @, or the instance's name, whatever its case. The list ships with the application, and nothing is asked of a service outside the instance.

A reset link works once, an hour when the person asks by email, a day when an administrator sends it, and keeps the second factors. A person moves their own account to another address with their password and a code mailed to the new one; an address that has an account is told so by mail, never to who asks; what was mailed to the one left behind opens nothing any more, and it is told; one that `ADMIN_EMAILS` lists is not left while it is listed (ADR 0270). After single sign-on, an account's own second factor is asked too, unless the instance trusts the identity provider's. No setting turns the lock off, lets someone with a role of Administration work without a second factor of their own, or keeps the sign-in trail less than six months.

Administrators can also keep invitations to the organization's domains, keep base and API token creation to themselves, and have accounts nobody used for 30 to 730 days disabled, after an email warning a week before; administrators and identity-provider accounts are never disabled this way. A program can have an account of its own (ADR 0269): nobody signs in to it, it acts with the tokens an administrator makes for it, holds only the roles it is given, and can neither administer nor own a base. Administrators are told of each lock in the app and by email, at most ten times an hour (ADR 0044).

### The sign-in trail

Sign-ins, refused sign-ins, sign-outs, a second factor added or removed (ADR 0157), and what an administrator does to an account (ended sessions, removed second factors, revoked tokens, unlocks, reset links, a corrected name or address) go to the `auth_events` trail, with the acting administrator and the client address but never an email, a password, or a token: a corrected address is recorded as a change, without the old or the new one (an identity provider keeps the name and address of the accounts it provisions). Each setting an administrator changes goes there too, by name.

It is append-only, kept six months to a year as the instance says, and cleared of an erased account's ids and addresses (ADRs 0042, 0043). Its purge is the database owner's, never less than the retention set, and writes on the trail how many events went, under the administrator who chose the retention (ADR 0154). Administration > Trails > Sign-ins shows it. Row and catalog changes stay in the separate `audit_events` trail.

### What the application's database account can do

Under Compose the application signs in to PostgreSQL as a role that owns no table. A one-shot service alone holds the owner's credentials, for the migrations. Stolen, the application's account cannot rewrite the change trail, the signatures, or the sign-in trail, or change or remove a value a locked or signed row holds. That takes in the row's links, unless its circuit seals it from its first state, and the seal of a client's row, which goes only with a step on the trail (ADR 0180). It could still add an event or a signature in someone's name, since the application says who acts. Unlocking a row, dropping a table or a link's field, erasing an account, or purging events past a year each leave an event it cannot remove (ADR 0119), and it deletes nothing from the sign-in trail (ADR 0154).

### A copy of the trails out of the database's reach

The role that owns the tables can still rewrite the trails: the change trail, the signatures, and a client's table's writes and its rows' steps and seals. Once an administrator turns it on (Administration > Security > Policy, Change trail), each event leaves for the instance's collectors as a fingerprint: its id, time, action and authors, and a keyed digest of what it holds, never a value. Batches are numbered and chained. `tableurdb trail verify` compares what a collector kept with the database and names any event changed, deleted outside a purge, given another author, or never sent (ADR 0120). The whole trail goes, oldest first, and the database gives each event its place in it, so that the application's own account cannot write one the collectors never see (ADR 0121). The signatures and the clients' trails go in the same batches, a signer's name as a fingerprint too (ADR 0174). It detects and does not prevent.

### An administrator's way into data

Being an administrator gives no role on a base. Four gestures give an administrator a way into one, and none is silent:

- **Opening a base** they are not a member of, for an hour, with a reason: they read every table and change nothing, it is written to the change trail, and the base's owners are told at once, in the app and by email (ADR 0074).
- **Giving themselves a role** on a base, which asks a reason too: its owners are told the same way.
- **Taking the bases of someone whose work they hand over or whose account they delete**, which asks a reason too: those who run the bases are told the same way (ADR 0177).
- **Acting with another person's rights**, for thirty minutes, after the proof and with a reason (ADR 0091, 0189). The session stays the administrator's: every change is signed by the administrator and names the person, the sign-in trail records the start and the end, the person is told, in the app and by email, and so are the owners of every base that person can reach (one notice per owner listing those bases). Administration is closed while it lasts. Another administrator, a support account, an auditor, an account or source manager (ADR 0126), and a disabled account cannot be acted as, and an API token never acts as anyone.

Every change made in Administration asks for the password or the second factor again, unless one was given in the last five minutes (ADR 0073).

### Account erasure and SCIM

When someone leaves, an administrator can disable the account: sessions end and tokens stop; email and history stay. Deleting it erases the identity (ADR 0051).

- **By the person.** The person erases their own account in Settings > Delete account, with the proof a sensitive action asks: their password, a code from their authenticator when they have one, a sign-in less than ten minutes old where neither can be asked (an account its identity provider signs in, or whose second factor is a passkey), and never with an API token; a wrong password or code counts toward the account's lock.
- **By an administrator.** An administrator erases an account in one step, after typing the account's email, unless SCIM actively manages it: an enabled account is disabled first, in the same transaction (ADR 0059).
- **A base keeps an owner.** A live base keeps an owner: a person who alone owns one grants another owner first, and an administrator names the active account that takes those bases, which the bases' audit records. The only active administrator cannot erase their own account.
- **What goes.** Erasure removes sign-in, second factors, sessions and tokens, invitations to that address, their name in the notices other people were sent about their account, personal views, public links the person created, and the background tasks that failed for good and name the account. Other such tasks go 30 days after their last attempt.
- **What stays.** Audit rows, signatures, comments, and the write trails of client tables keep their facts under one placeholder account; addresses in the sign-in trail are cleared. What the person typed into tables, and the files they added, are the tables' content and stay: a manager trashes or edits those rows (or deletes a comment) when the content itself must leave the instance.
- **SCIM.** An identity provider's SCIM DELETE or deactivation is not erasure: the account is disabled (and taken out of its groups on DELETE), but its email, display name, and history stay, so the provider can bring it back; after that, an administrator may erase.
- **Webhooks.** Webhook deliveries keep row values for up to 30 days when a webhook was created to include them (off by default); the addresses webhooks call and the mail relay then process personal data.
- **Automations that wait.** A run that waits (ADR 0278) keeps what the call that started it said, what a script gave and the address of a link it made, sealed with `AUTH_ENCRYPTION_KEY`, until it goes on, a year at most; stopping it by hand, or deleting the automation, erases them. A run that failed keeps the same, sealed likewise, so that it can go on from the action that failed (ADR 0286): for 14 days from its last failure, for the last 1,000 of an automation; it stops keeping them once it has gone on to its end, and deleting the automation erases them. Stopped by hand while it waits for its turn to go on, it is again a run that failed, kept no longer than it was to be. What a script gave and a link are not handed to someone else who saves the automation meanwhile: the run fails and says why.
