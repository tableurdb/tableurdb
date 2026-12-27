---
title: Un tableur sur la base que vous avez
name: Une base SQL existante
short: Donner une grille sur les tables que vous avez déjà, sans déplacer les données.
order: 3
description: Laissez vos collègues lire et corriger les tables d’une base SQL dans une grille, avec des droits par ligne, sans déplacer de données.
lede: "Les données sont dans une base SQL, et vos collègues demandent des exports. Donnez-leur une grille sur la table elle-même, avec les droits de votre choix."
next:
  - { text: "Voir les cinq bases", to: /features/databases/ }
  - { text: "En connecter une pas à pas (en anglais)", to: /docs/sources/ }
---

![Les commandes d’une base MySQL, en grille.](shot:orders)

## Finis les exports par email

Vos collègues filtrent, trient et groupent eux-mêmes la table à jour. Ils
enregistrent les vues qui leur servent, et n’exportent que ce que leurs droits
permettent.

## Corriger sans écran à développer

Ouvrez une colonne à la modification, comme un statut, et laissez le reste en
lecture seule. TableurDB n’écrit que si la ligne contient encore ce que la
personne a vu, et enregistre qui l’a fait.

## Des notes à côté des données

Ajoutez un commentaire, un responsable ou un état de relecture à côté de vos
colonnes. Vos tables ne sont pas modifiées : ces champs vivent dans un schéma à
part.

## Vos règles s’appliquent toujours

La connexion est chiffrée et utilise un compte que vous créez, avec les droits
que vous accordez. Les contraintes et les déclencheurs de la base font leur
travail, et leurs refus sont montrés à la personne.

![Le formulaire qui déclare une base MySQL.](shot:source)

## À savoir

Les changements faits par vos autres programmes ne sont pas dans l’historique de
TableurDB. La taille de vos tables et leurs index décident de la vitesse d’un tri
ou d’une recherche, comme pour toute requête.
