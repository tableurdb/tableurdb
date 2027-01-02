---
title: Est-ce le bon outil ?
name: Comparé aux autres outils
description: "Ce qu’est TableurDB à côté d’un tableur, d’une base hébergée, d’une autre base auto-hébergée et d’un client SQL, et quand choisir autre chose."
lede: "TableurDB se tient entre le tableur et la base de données. Voici ce qu’il est à côté des outils que vous connaissez peut-être, et quand l’un d’eux convient mieux."
next:
  - { text: "L’essayer sur votre machine", to: /install/ }
  - { text: "Voir ce qu’il fait", to: /features/ }
---

## Un tableur

Un tableur reste le meilleur outil pour une feuille de calculs libres, où chaque
cellule a sa formule, et pour un fichier qu’une seule personne tient.

TableurDB est fait pour une table que plusieurs personnes partagent. Une
colonne a un type, et une formule vaut pour toute une colonne. Chacun voit les
lignes et les champs qui le concernent. Un changement dit qui l’a fait, quand et
pourquoi, et une ligne peut être relue, verrouillée et signée.

Un classeur devient une base, une table par feuille, et toute vue repart en
Excel.

[Grille, champs et formules](/fr/features/grid/)

## Une base hébergée

Un service hébergé fait tourner la base pour vous : rien à installer, un compte
suffit.

TableurDB n’a pas de tel service. Vous l’installez sur votre serveur, et les
lignes y restent : chaque table que vous créez est une vraie table SQL, que
n’importe quel outil PostgreSQL peut lire. Il est gratuit, sous licence MIT,
sans offre payante.

Vous venez d’Airtable ? Une base se reprend avec un jeton que vous donnez :
ses tables, ses champs, ses lignes et ses fichiers joints arrivent, jusqu’à
100 000 lignes en tout. Les filtres des vues et les calculs des cumuls ne
passent pas : un rapport le dit, et compte, champ par champ, tout fichier
resté là-bas.

[Essayer et installer](/fr/install/)

## Une autre base auto-hébergée

D’autres bases s’hébergent aussi. La plupart sont plus anciennes que TableurDB,
et plus utilisées. Chacune a fait ses choix. Voici ceux de TableurDB :

- Un historique dont on peut répondre : qui a changé quoi, quand et pourquoi,
  des relectures que vous définissez, des lignes verrouillées et des
  signatures.
- Des droits par ligne et par champ, les mêmes dans la grille, à l’export et
  par l’API.
- La base que vous avez déjà, ouverte là où elle est : PostgreSQL, MySQL,
  MariaDB, SQL Server ou Oracle, sans changer la définition d’une table qu’il y
  trouve.
- Une seule version, sous licence MIT : pas d’édition payante, et aucune
  fonction réservée.

[Historique, relecture et signature](/fr/features/history/)

## Un client de base de données

Un client est fait pour qui administre une base : toutes les tables que le
compte peut lire, et du SQL à écrire.

TableurDB est fait pour les collègues qui demandent des exports à cette
personne. Ils ont une grille sur les tables que vous choisissez, en lecture
seule tant que vous n’en décidez pas autrement, avec des droits par ligne et par
champ, et la trace de qui a changé quoi. Il ne remplace pas le client : dans
une base que vous connectez, il ne change jamais la définition d’une table qu’il
trouve.

[Vos bases existantes](/fr/features/databases/)

## Quand un autre outil convient mieux

- Pour des calculs libres sur une feuille : un tableur.
- Quand personne ne peut tenir un serveur : un service hébergé. TableurDB
  n’en a pas.
- Pour travailler sans connexion : TableurDB en a besoin.
- Pour un système certifié, ou audité par un tiers : TableurDB est en version
  0.x, et n’est ni l’un ni l’autre.

[La sécurité, et ses limites](/fr/security/)
