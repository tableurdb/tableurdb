---
title: Un tableur qui lit la base de données
name: Grille, champs et formules
short: Modifier, filtrer, trier, grouper et calculer, sur des tables aux vrais types. 31 sortes de champ, 94 fonctions.
order: 1
description: Modifiez des tables SQL dans une grille, avec les touches que vous connaissez. 31 sortes de champ, des liens entre tables et 94 fonctions de calcul.
lede: Tapez dans une cellule, collez depuis un tableur, recopiez vers le bas, annulez. Ce que vous voyez est une requête, exécutée par la base qui contient les lignes.
next:
  - { text: "Suite : vues et tableaux de bord", to: /features/views/ }
  - { text: "Lire le guide (en anglais)", to: /docs/guide/ }
---

![Une grille d’échantillons d’eau groupés par verdict : chaque échantillon, le jour du prélèvement et les mesures. Une valeur au-dessus de la limite ressort en rouge.](shot:grid "Des échantillons groupés par verdict. Une règle colore les valeurs au-dessus de 50 mg/L.")

## Les touches que vous connaissez

Déplacez-vous avec les flèches, sélectionnez une plage et lisez sa somme,
copiez et collez avec un tableur, recopiez vers le bas, annulez et rétablissez.
Figez des colonnes, colorez des lignes, et mettez une cellule en valeur quand
une condition est remplie.

Si quelqu’un a changé une valeur pendant que vous écriviez, votre modification
est refusée et la cellule montre ce que contient la ligne. Personne n’écrase
une valeur sans l’avoir vue.

## Des champs qui ont un type

Une date est une date et un montant est un nombre, pas un texte qui y ressemble.
Il y a 31 sortes de champ : texte, nombre, date, durée, choix, personne,
fichier, adresse web, lieu, note, numéro automatique et d’autres. Un champ peut
être obligatoire, unique, ou borné par un minimum et un maximum.

Changer le type d’un champ montre d’abord les valeurs qui seraient perdues.

## Des tables reliées entre elles

Reliez une fois un échantillon à son site, puis affichez le nom du site, comptez
ses échantillons ou gardez la plus haute valeur mesurée. Le lien ouvre la ligne
qu’il nomme.

## Des formules calculées là où sont les lignes

94 fonctions, vérifiées pendant que vous écrivez. C’est la base qui calcule :
un filtre ou un tri sur une formule porte donc sur toute la table, pas sur les
lignes affichées.

[Les 94 fonctions, chacune avec un exemple (en anglais)](/docs/formulas/)

![Une table de stock où une formule coche les produits à commander, et une règle colore leur stock en jaune.](shot:formulas "La dernière colonne est une formule : le stock est sous le seuil de commande.")

## Apportez vos fichiers, reprenez-les

Importez du CSV, du TSV, du JSON ou de l’Excel, ou collez des lignes. TableurDB
devine les types, vous laisse associer chaque colonne, et liste les lignes
refusées avec la raison. Un classeur peut devenir une base, avec une table par
feuille.

Chaque vue ressort en CSV, JSON ou Excel. Une base entière ressort en un seul
fichier, avec ses lignes, ses liens et ses pièces jointes.

![La première étape d’un import : déposer un fichier, donner un lien ou coller des lignes.](shot:import)
