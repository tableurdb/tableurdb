---
title: Chacun voit ce qu’il doit voir
name: Droits et partage
short: Des rôles, des règles par champ et par ligne, les groupes de votre annuaire, et des liens pour l’extérieur.
order: 4
description: Donnez des rôles, masquez des champs, limitez les lignes, connectez votre annuaire, et partagez une vue ou un formulaire par un lien.
lede: Une règle posée une fois vaut partout où la personne lit, dans la grille, dans un export et par l’API.
next:
  - { text: "Suite : vos bases de données", to: /features/databases/ }
  - { text: "Ce qui protège une instance", to: /security/ }
---

## Des rôles

Propriétaire, éditeur, commentateur, lecteur, consultant, contributeur, valideur, ou un rôle
créé par votre administrateur. Donnez-le sur toute une base ou sur une seule
table, à une personne ou à un groupe, sans limite ou jusqu’à une date.

![Les membres d’une base, chacun avec un rôle.](shot:members)

## Des règles par champ et par ligne

Masquez un champ, laissez-le en lecture seule, ou limitez quelqu’un à certaines
lignes, par exemple celles de son service. **Voir en tant que** vous montre la
table comme cette personne la voit.

![Les règles d’une personne : chaque champ en lecture seule, et le nom du préleveur masqué.](shot:rules "Cette lectrice voit tous les champs sauf un.")

## Votre annuaire, si vous en avez un

Connectez les personnes par OpenID Connect ou SAML, et créez, groupez ou
désactivez leurs comptes par SCIM. Sans annuaire, les comptes, les invitations
et les seconds facteurs se gèrent dans l’application.

## Des liens pour l’extérieur

Partagez une vue, un formulaire ou une base entière par un lien. Ajoutez un mot
de passe et une date de fin, et révoquez-le quand vous voulez. Une vue ou une
base partagée est en lecture seule ; un formulaire partagé ajoute des lignes, et
laisse chacun corriger sa propre réponse si vous le choisissez.

## Qui a encore accès ?

Une revue liste chaque rôle et demande aux personnes concernées de le garder ou
de le retirer. Leurs réponses sont conservées. Un rôle qui arrive à son terme est
annoncé une semaine avant.
