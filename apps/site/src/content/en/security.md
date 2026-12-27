---
title: Security, and its limits
name: Security
description: How TableurDB protects an instance, where your data goes, what stays your responsibility, and how to report a vulnerability.
lede: You host TableurDB, so your data stays with you. Here is what the software does to protect it, and what it does not claim.
next:
  - { text: "Read the full document", to: /docs/security/ }
  - { text: "Back up an instance", to: /docs/operations/backups/ }
---

## Where your data goes

Nowhere, unless you decide so. An instance runs on your machine and sends no
usage data. It asks whether a newer version exists only if an administrator
turns that on. Emails, webhooks, sign-in providers and file storage are the
ones you set up.

## Connections

TableurDB answers over HTTPS only, itself or through a proxy you declare. Connections to databases, storage and
sign-in providers are encrypted, and certificates are always verified. Two
exceptions can be allowed by an administrator, who confirms the risk: an
unencrypted client database, and notification services on a private network.

## Accounts

- Two-factor sign-in with an application or a passkey, always required of
  administrators.
- Passwords hashed with Argon2id, and common ones refused.
- An account locks after 10 wrong passwords in a row, and sessions end after 15
  minutes idle by default.
- Sign-in with OpenID Connect or SAML, and accounts managed through SCIM.

## A record of what happens

Changes to rows, rights and settings are recorded, and so are sign-ins. The
application's database account can add to these records and cannot rewrite
them. You can send them to a collector of your own, and compare the two later
to detect an alteration by someone who controls the database.

![The sign-in trail: when, what, who, how, and from which address.](shot:signins)

## Administrators do not read in silence

Being an administrator gives no access to a base. Opening one takes a reason,
and its owners are told at once.

## Backups

An instance can back itself up every day or every week, and encrypt the
files. The encryption key of the instance is not in them: keep a copy of it
somewhere else, or some secrets will not open again.

## What we publish

Each release lists its components (SPDX), and carries an attestation that you
can check of where and how it was built. Images are scanned before
publication.

## What it does not claim

- No third party has audited TableurDB.
- It is not certified for any standard or regulation.
- It is at version 0.x: an update may ask you to do something, which the
  release notes say first.
- Whoever runs an instance is responsible for their own obligations, such as
  informing the people whose data it holds.

Evaluate it yourself before trusting it with regulated or sensitive data.

## Report a vulnerability

Please do not open a public issue. Use the
[private form on GitHub](https://github.com/tableurdb/tableurdb/security/advisories/new).
What to expect next is in the [security document](/docs/security/).
