---
title: Les questions que l’on pose
name: Questions fréquentes
description: "TableurDB est-il gratuit, est-il hébergé, où sont les données, remplace-t-il un tableur, est-il prêt pour la production ? Des réponses courtes."
lede: Des réponses courtes. La documentation, en anglais, donne les longues.
next:
  - { text: "Lire la documentation", to: /docs/ }
  - {
      text: "Poser une autre question",
      to: "https://github.com/tableurdb/tableurdb/issues",
    }
---

## Est-ce gratuit ?

Oui. TableurDB est un logiciel libre sous licence MIT, pour une entreprise comme
pour toute autre personne. Il n’y a pas de version payante, ni de fonction mise
de côté.

## L’hébergez-vous ?

Non. Vous l’installez sur votre machine ou votre serveur. Il n’y a pas de service
en ligne, ni de compte à créer chez nous.

## Puis-je l’installer sans Docker ?

Oui. [Podman](/docs/operations/with-podman/) lance les mêmes fichiers Compose.
Sur une machine Linux avec systemd et sans moteur de conteneurs, TableurDB
tourne comme un [service construit à partir de la version](/docs/operations/without-a-container/).
On l’utilise dans un navigateur, sur n’importe quel système.

## Où sont mes données ?

Dans une base PostgreSQL fournie avec TableurDB, ou dans votre propre base si vous
en connectez une. Chaque table que vous créez est une vraie table SQL.

## Remplace-t-il un tableur ?

Pour une table partagée, avec des lignes et des colonnes, oui. Pour une feuille de
calculs libres, où chaque cellule a sa formule, un tableur reste le meilleur
outil : ici, une formule vaut pour toute une colonne.
[À côté des autres outils que vous connaissez](/fr/compare/).

## Quelles bases puis-je connecter ?

PostgreSQL, MySQL, MariaDB, SQL Server et Oracle.
[À partir de quelles versions](/fr/features/databases/).

## Va-t-il modifier mes tables ?

Il ne change jamais la définition d’une table qu’il trouve. Il ne modifie des
lignes que si la base et un administrateur l’autorisent tous les deux.

## Est-il prêt pour la production ?

Il est jeune, en version 0.x. Il est testé à chaque changement, mises à jour et
restaurations comprises, mais aucun tiers ne l’a audité, et une mise à jour peut
vous demander une action. Essayez-le avec vos données et faites des sauvegardes.

## Combien de lignes supporte-t-il ?

La grille lit une table page par page : elle n’a donc pas à tenir dans le
navigateur. La vitesse dépend de votre machine et de vos index. Un import ou un
export prend jusqu’à un million de lignes par défaut.

## Quelles langues parle-t-il ?

Anglais, français, allemand, espagnol et portugais. La documentation est en
anglais.

## Fonctionne-t-il sur un téléphone ?

Oui, dans le navigateur : la navigation se replie, et une table peut se lire en
cartes. Il faut une connexion. Il n’y a pas d’application à installer.

## Est-il accessible ?

La grille, les formulaires et les panneaux s’utilisent au clavier, et des
contrôles automatiques WCAG 2.2 AA portent sur les principaux écrans.
[Ce que nous savons des limites](/docs/accessibility/) est en anglais.

## Puis-je partir ?

Oui. Exportez une vue en CSV, JSON ou Excel, ou une base entière en un fichier. Vos
tables se lisent aussi avec n’importe quel outil PostgreSQL.

## Qui le fait ?

Issa Sanogo, avec le code source, les décisions et les limites connues au grand
jour, [sur GitHub](https://github.com/tableurdb/tableurdb).
