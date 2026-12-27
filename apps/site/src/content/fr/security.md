---
title: La sécurité, et ses limites
name: Sécurité
description: Comment TableurDB protège une instance, où vont vos données, ce qui reste votre responsabilité, et comment signaler une faille.
lede: Vous hébergez TableurDB, donc vos données restent chez vous. Voici ce que fait le logiciel pour les protéger, et ce qu’il ne prétend pas.
next:
  - { text: "Lire le document complet (en anglais)", to: /docs/security/ }
  - {
      text: "Sauvegarder une instance (en anglais)",
      to: /docs/operations/backups/,
    }
---

## Où vont vos données

Nulle part, sauf si vous le décidez. Une instance tourne sur votre machine et
n’envoie aucune donnée d’usage. Elle ne demande s’il existe une version plus
récente que si un administrateur l’active. Les emails, les webhooks, l’annuaire
et le stockage de fichiers sont ceux que vous configurez.

## Les connexions

TableurDB ne répond qu’en HTTPS, lui-même ou derrière un proxy que vous déclarez.
Les connexions aux bases, au stockage et à l’annuaire sont chiffrées, et les
certificats toujours vérifiés. Un administrateur peut autoriser deux exceptions,
en confirmant le risque : une base cliente sans chiffrement, et des services de
notification sur un réseau privé.

## Les comptes

- Un second facteur, par application ou clé d’accès, toujours exigé des
  administrateurs.
- Des mots de passe hachés avec Argon2id, et les plus courants refusés.
- Un compte se bloque après 10 mots de passe faux de suite, et une session se
  termine après 15 minutes sans activité par défaut.
- La connexion par OpenID Connect ou SAML, et les comptes gérés par SCIM.

## La trace de ce qui se passe

Les changements des lignes, des droits et des réglages sont enregistrés, comme
les connexions. Le compte dont se sert l’application peut ajouter à ces journaux
et ne peut pas les réécrire. Vous pouvez les envoyer à votre collecteur, puis
comparer les deux pour déceler une altération par quelqu’un qui contrôle la base.

![Le journal des connexions : quand, quoi, qui, comment, et depuis quelle adresse.](shot:signins)

## Un administrateur ne lit pas en silence

Être administrateur ne donne accès à aucune base. En ouvrir une demande un motif,
et ses propriétaires sont prévenus aussitôt.

## Les sauvegardes

Une instance peut se sauvegarder chaque jour ou chaque semaine, et chiffrer les
fichiers. La clé de chiffrement de l’instance n’y est pas : gardez-en une copie
ailleurs, sinon certains secrets ne s’ouvriront plus.

## Ce que nous publions

Chaque version liste ses composants (SPDX) et porte une attestation vérifiable du
lieu et de la façon dont elle a été construite. Les images sont analysées avant
publication.

## Ce qu’il ne prétend pas

- Aucun tiers n’a audité TableurDB.
- Il n’est certifié pour aucune norme ni réglementation.
- Il est en version 0.x : une mise à jour peut vous demander une action, que les
  notes de version disent en premier.
- Qui fait tourner une instance répond de ses propres obligations, comme informer
  les personnes dont elle contient les données.

Évaluez-le vous-même avant de lui confier des données réglementées ou sensibles.

## Signaler une faille

N’ouvrez pas de ticket public. Utilisez le
[formulaire privé sur GitHub](https://github.com/tableurdb/tableurdb/security/advisories/new).
La suite est décrite dans le [document de sécurité](/docs/security/), en anglais.
