---
title: Chaque changement, avec son auteur et sa date
name: Historique, relecture et signature
short: Qui a changé quoi, quand et pourquoi. Des relectures que vous définissez, des lignes verrouillées, des signatures qui restent.
order: 3
description: L’historique d’une ligne dit qui a changé quoi, quand et comment. Définissez une relecture, verrouillez, signez, et remettez une ancienne valeur.
lede: "Six mois plus tard, quelqu’un demande pourquoi cette valeur est 18,6 et non 16,8. Ouvrez la ligne : la réponse y est."
next:
  - { text: "Suite : droits et partage", to: /features/access/ }
  - { text: "Ce qui protège une instance", to: /security/ }
---

## Un historique que personne ne modifie

Chaque entrée dit qui a changé quoi, quand, et par quel moyen : une personne,
l’API, un import ou une automatisation. Un champ peut exiger un motif à chaque
changement, gardé avec lui.

Remettre une ancienne valeur écrit un nouveau changement. L’historique ne fait
que s’allonger. Le compte dont se sert l’application dans la base ne peut pas le
réécrire.

![L’historique d’un échantillon signé : créé, corrigé de 16,8 à 18,6 avec le motif, soumis, verrouillé, puis signé.](shot:history "Un échantillon, de sa création à sa signature.")

## Une relecture que vous définissez

Une table a un circuit : les états par lesquels passe une ligne, et les étapes
qui les relient. Pour chaque étape, choisissez qui peut la franchir et ce
qu’elle demande : des champs remplis, un motif, une autre personne, une
signature.

Partez d’un des trois circuits proposés (conformité, relecture simple, double
approbation) et adaptez-le.

![Le circuit d’une table : quatre états, ce que chacun permet, et la première des étapes qui les relient.](shot:circuit)

## Des lignes verrouillées, des signatures qui restent

Une ligne scellée refuse les changements, qu’ils viennent de la grille, d’un
fichier ou de l’API. Signer redemande le mot de passe. La signature reste sur la
ligne, avec qui a signé, quand, et ce que cette signature veut dire.

## Revenir sur une suppression

Lignes, champs, tables, vues, tableaux de bord et bases vont à la corbeille,
pendant 30 jours ou la durée choisie par votre administrateur. Ils en reviennent
avec leurs liens et leurs données.

## Ce qu’il ne prétend pas

C’est un outil pour garder une trace. Ce n’est pas une certification, et il ne
rend pas une organisation conforme à lui seul. Aucun tiers ne l’a audité.
