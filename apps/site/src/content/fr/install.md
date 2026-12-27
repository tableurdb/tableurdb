---
title: L’essayer, puis l’installer
name: Essayer et installer
description: Lancez une démo avec Compose, puis installez sur Linux avec Compose, Podman ou un service systemd. Gratuit, licence MIT, sans compte à créer.
lede: "Une commande ouvre une démo sur votre ordinateur. L’installation sur un serveur Linux en demande quelques-unes de plus. On utilise TableurDB dans un navigateur, sur n’importe quel système. Il n’y a ni compte à créer ni rien à payer."
next:
  - {
      text: "Lire le guide complet (en anglais)",
      to: /docs/operations/install/,
    }
  - {
      text: "Poser une question",
      to: "https://github.com/tableurdb/tableurdb/issues",
    }
---

## L’essayer sur votre ordinateur

Il faut Compose 2.26 ou plus récent. Docker Engine est le moteur habituel ;
[Podman](/docs/operations/with-podman/) lance la même commande. Dans un
terminal :

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb-demo.yml |
  docker compose -f - run --rm -T demo
```

Elle démarre TableurDB avec neuf bases de données inventées, et affiche les
comptes pour se connecter. Ouvrez `https://localhost:3000`. Votre navigateur
avertit du certificat, car la démo l’a fabriqué elle-même.

Pour tout retirer :

```sh
docker compose -p tableurdb-demo down --volumes
```

La démo n’est pas une installation. N’y gardez pas de vraies données.

Sur un Mac ou sous Windows, cette démo est la façon d’essayer TableurDB
sur la machine. Pour utiliser une instance que quelqu’un d’autre fait
tourner, un navigateur suffit.

## L’installer sur un serveur Linux

Téléchargez la version et préparez ses réglages :

```sh
curl -fsSL https://github.com/tableurdb/tableurdb/releases/latest/download/tableurdb.tar.gz | tar -xz
cd tableurdb/docker
install -m 600 .env.example .env
```

Remplissez cinq lignes de `.env` :

| Ligne                 | Quoi écrire                                                             |
| --------------------- | ----------------------------------------------------------------------- |
| `POSTGRES_USER`       | Un nom, comme `tableurdb`. Pas `postgres`                               |
| `POSTGRES_DB`         | Un nom, comme `tableurdb`                                               |
| `POSTGRES_PASSWORD`   | `openssl rand -hex 24` en fabrique un                                   |
| `AUTH_ENCRYPTION_KEY` | `openssl rand -base64 32` en fabrique une. Gardez-en une copie ailleurs |
| `PUBLIC_URL`          | L’adresse que les gens ouvriront, comme `https://grid.example.org:3000` |

Démarrez, puis demandez le code qui crée le premier compte :

```sh
docker compose up -d
docker compose exec app tableurdb install-token
```

Ouvrez votre adresse et donnez le code. Vous êtes l’administrateur.

Sans Docker, [Podman](/docs/operations/with-podman/) lance les mêmes
fichiers.

## Sans moteur de conteneurs

Sur une machine Linux avec systemd et sans moteur de conteneurs,
TableurDB tourne comme un service, construit à partir de la même version.
[Le guide](/docs/operations/without-a-container/) donne l’installation, la
mise à jour, la sauvegarde et la restauration.

## Quelle machine

Au quotidien, 2 processeurs et 1,5 Go de mémoire ont tenu dix personnes et deux
programmes sur une table de 100 000 lignes. Les images existent pour Intel et AMD
(amd64) et pour ARM (arm64) : une petite carte peut donc suffire.
[Les mesures](/docs/operations/what-machine/) sont dans le guide.

## Et ensuite

Ces pages sont en anglais :

- [Votre propre certificat](/docs/operations/your-own-certificate/), ou
  [un proxy inverse](/docs/operations/behind-a-reverse-proxy/)
- [Les sauvegardes](/docs/operations/backups/)
- [L’email et l’authentification unique](/docs/operations/email-and-single-sign-on-administration-or-the-environment/)
- [Sans Docker, avec Podman](/docs/operations/with-podman/)
- [Sans conteneur](/docs/operations/without-a-container/)
- [Passer à une nouvelle version](/docs/operations/update-tableurdb/)
