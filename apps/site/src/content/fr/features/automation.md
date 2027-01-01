---
title: Laissez la table faire le reste
name: Automatisations, API et assistants
short: Réagir à un changement, appeler d’autres outils, et ouvrir les mêmes lignes à un programme ou à un assistant.
order: 6
description: Automatisations, webhooks signés, API REST documentée, module n8n et serveur MCP pour l’assistant de votre choix, avec les mêmes droits.
lede: Un programme suit les mêmes règles qu’une personne. Il lit ce que son jeton lui permet, et ce qu’il change est dans l’historique.
next:
  - {
      text: "Lire la page des webhooks (en anglais)",
      to: /docs/integrations/webhooks/,
    }
  - { text: "L’essayer sur votre machine", to: /install/ }
---

## Automatisations

Elles démarrent quand une ligne est ajoutée, modifiée, supprimée ou remplit une
condition, quand un formulaire est envoyé, un bouton pressé, un webhook reçu,
quand un chiffre passe une valeur, ou à heure fixe. Elles écrivent des lignes,
envoient un email ou les chiffres d’un tableau de bord, préviennent quelqu’un,
publient dans Slack ou Teams, ou appellent une adresse HTTPS, avec une clé gardée
scellée, et se servent de sa réponse. Elles attendent qu’un client ait répondu,
trois jours au plus, puis le relancent. Ajoutez des conditions et des boucles, ou
un script si votre administrateur les autorise.

Essayez une automatisation avant de l’activer : elle dit, étape par étape, ce
qui réussirait et ce qui échouerait. Elle n’écrit rien, n’envoie rien, et ne fait
que les appels qui lisent. Chaque exécution est gardée 30 jours, avec le résultat
de chaque étape. Une exécution qui a échoué reprend à l’étape qui l’a arrêtée.

Un fichier importé n’en démarre aucune : ses lignes arrivent d’un seul coup.

[Comment lancer une automatisation (en anglais)](/docs/guide/#run-an-automation)

![Une automatisation : quand le verdict d’un échantillon change, deux personnes sont prévenues.](shot:automation)

## API REST

Chaque base a son API et son document OpenAPI 3.1. La page de l’application liste
les champs et permet d’essayer une requête. Un jeton n’atteint que les bases que
vous nommez, en lecture ou en écriture.

![La page d’API d’une base : chaque champ avec sa clé, son type et un exemple.](shot:api)

## Webhooks

Prévenez un autre programme quand changent les lignes et les champs que vous
choisissez. Chaque appel est signé, selon la convention Standard
Webhooks. Un appel qui échoue est retenté pendant un jour, et peut être renvoyé à
la main, avec tous les autres après une panne.

## n8n

Un module pour n8n se connecte par OAuth, lit et écrit des enregistrements, et
lance un flux quand des lignes changent. Il se trouve dans le dépôt du code
source et s’installe dans votre n8n.

## L’assistant de votre choix

TableurDB a un serveur MCP : un assistant que vous choisissez peut lire et écrire
des lignes, avec un jeton que vous lui donnez et jamais plus de droits que vous.
Le jeton peut être en lecture seule, ou refuser les suppressions. TableurDB ne
contient aucun modèle d’IA et n’en appelle aucun.

[Comment en connecter un (en anglais)](/docs/assistants/)

## Pour qui le fait tourner

Des pages d’état, des mesures Prometheus, des traces OpenTelemetry, des journaux
vers votre collecteur, et une API d’administration pour vos scripts. La
[documentation](/docs/operations/) décrit chacun.
