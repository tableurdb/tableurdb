---
title: Each person sees what is theirs to see
name: Access and sharing
short: Roles, rules by field and by row, groups from your identity provider, links for people outside.
order: 4
description: Give roles on a base or a table, hide fields, limit rows, sign people in with your identity provider, and share a view or a form by a link.
lede: A rule set once holds everywhere that person reads, on the grid, on an export and through the API.
next:
  - { text: "Next, your databases", to: /features/databases/ }
  - { text: "What protects an instance", to: /security/ }
---

## Roles

Owner, editor, commenter, viewer, reader, contributor, validator, or a role
your administrator makes. Give one on a whole base or on a single table, to a
person or a group, for good or until a date.

![The members of a base, each with a role.](shot:members)

## Rules by field and by row

Hide a field, keep it read-only, or limit someone to some rows, such as those
of their own ward or department. **View as** shows you the table as that person
sees it.

![The rules of one person: each field read-only, and the name of who took the sample hidden.](shot:rules "This reader sees every field but one.")

## Your directory, if you have one

Sign people in with OpenID Connect or SAML, and create, group and disable
their accounts through SCIM. Without a directory, accounts, invitations and
second factors are managed in the application.

## Links for people outside

Share a view, a form or a whole base by a link. Give it a password and an end
date, and revoke it when you want. A shared view or base is read-only; a shared
form adds rows, and lets each person correct their own answer if you choose so.

## Who still has access?

A review lists each role and asks the people concerned to keep it or remove
it. The answers stay as the record. A role that is about to end is announced a
week before.
