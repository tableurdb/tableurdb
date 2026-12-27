---
title: Ouvrez la base que vous avez déjà
name: Vos bases existantes
short: Lire et modifier des tables PostgreSQL, MySQL, MariaDB, SQL Server et Oracle, là où elles sont.
order: 5
description: Ouvrez des tables PostgreSQL, MySQL, MariaDB, SQL Server ou Oracle comme un tableur. Les lignes restent en place, vos tables ne sont pas modifiées.
lede: Vos collègues ont un tableur, votre base garde ses lignes. TableurDB ne change pas la définition des tables qu’il y trouve.
next:
  - { text: "Connecter une base pas à pas (en anglais)", to: /docs/sources/ }
  - { text: "Suite : automatisations et API", to: /features/automation/ }
---

![Des commandes lues dans une base MySQL, en grille, avec le nom de chaque client.](shot:orders "Une table MySQL. Sa clé étrangère montre le nom du client.")

## Cinq moteurs

| Base       | À partir de la version |
| ---------- | ---------------------- |
| PostgreSQL | 13                     |
| MySQL      | 8.0.16                 |
| MariaDB    | 10.6                   |
| SQL Server | 2017                   |
| Oracle     | 19c                    |

Filtres, tris, groupes, formules et graphiques s’exécutent dans cette base.
Quand deux moteurs diffèrent, [le guide](/docs/sources/) le dit. Pour Oracle,
les tests portent sur la version 23ai seulement.

## Deux personnes décident

L’administrateur de la base crée un compte avec les droits convenus et active le
chiffrement. Un administrateur de TableurDB déclare la connexion et choisit les
tables. Un compte administrateur de la base est refusé.

![La connexion à une base MySQL : son moteur, son hôte, sa base et son compte.](shot:source)

## Lire d’abord, écrire si vous l’autorisez

Les tables sont en lecture seule tant que la base n’accorde pas le droit
d’écrire et qu’un administrateur ne l’a pas activé, séparément pour les
modifications, les ajouts et les suppressions. Un changement n’est écrit que si
la ligne contient encore ce que la personne a vu.

## Ajoutez ce qui manque

On peut ajouter des champs à côté de vos colonnes : une note, un statut, un
responsable. Ils sont gardés à part, jamais dans vos tables. Les lignes peuvent
aussi être relues et signées, même dans une table en lecture seule.

## Quand d’autres programmes écrivent aussi

TableurDB peut surveiller une table et montrer les changements faits ailleurs,
puis prévenir les automatisations et les webhooks. Ces changements ne sont pas
dans son historique : il n’enregistre que ce qui passe par lui.

Si les requêtes en direct ne sont pas souhaitées, il lit une copie rafraîchie au
rythme de votre choix, ou un réplica en lecture.
