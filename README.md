<p align="center"><img src="public/icon.svg" width="84" alt="Dockage"></p>

<h1 align="center">Dockage</h1>

<p align="center">Gérez et mettez à jour vos conteneurs Docker depuis une interface web moderne.<br>
Compatible docker compose, OpenMediaVault, Cosmos, <code>docker run</code> et multi-serveurs.</p>

<p align="center">
  <a href="https://github.com/zarevskaya/Dockage/releases"><img src="https://img.shields.io/badge/version-0.1.0-blue" alt="Version 0.1.0"></a>
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED" alt="Docker Compose">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933" alt="Node.js >= 22">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-lightgrey" alt="Licence MIT"></a>
</p>

---

## Aperçu

<p align="center">
  <img src="screenshots/overview.png" alt="Aperçu des conteneurs et mises à jour Dockage" width="100%">
</p>

---

## Installation

Prérequis : **Git**, **Docker** et **Docker Compose**.

```bash
git clone https://github.com/zarevskaya/Dockage.git && cd Dockage
cp -n .env.example .env && chmod 600 .env
grep -q '^SECRET_KEY=' .env || echo "SECRET_KEY=$(openssl rand -hex 32)" >> .env
docker compose build --pull
docker compose up -d
docker logs dockage    # affiche le code d'installation
```

> Vous préférez une archive ? Téléchargez-la sur [Releases](https://github.com/zarevskaya/Dockage/releases), extrayez-la (`tar -xzf dockage-0.1.0.tar.gz && cd dockage`), puis lancez les mêmes commandes.

Ouvrez `http://IP-du-serveur:3088`, saisissez le code d'installation et créez votre compte.

> **Important :** conservez une copie de `.env` (au moins `SECRET_KEY=`). Sans elle, les secrets d'alertes (Gotify, SMTP) sauvegardés sont illisibles.

---

## Fonctionnalités

- **Vue globale** — Tous vos conteneurs regroupés par projet compose : état, ports, CPU et mémoire en direct.
- **Actions & journaux** — Démarrer, arrêter, redémarrer en un clic et suivre les logs en direct avec filtre.
- **Mises à jour & rollback** — Détection régulière (Docker Hub, `ghcr.io`, `lscr.io`…), mise à jour manuelle ou automatique la nuit, **retour en arrière automatique** si le nouveau conteneur ne démarre pas ou échoue au healthcheck.
- **Nettoyage & disques** — Suppression des anciennes images inutilisées et surveillance de l'espace disque (`DISKS_PATH`).
- **Alertes** — Notifications **Gotify (HTTPS)** et **e-mail (SMTP)** : nouvel appareil, échecs de connexion, résumé des mises à jour nocturnes, mise à jour interrompue.
- **Multi-serveurs (Agents)** — Pilotage de plusieurs serveurs via connexion sortante `wss://` (zéro port ouvert côté distant), enrôlement unique et authentification Ed25519.
- **Sécurité** — Protection DNS rebinding, blocage anti-bruteforce, 2FA (TOTP + codes de secours), variables d'environnement masquées, conteneur non-root en lecture seule.

---

## Mettre à jour

Dockage ne peut pas se remplacer lui-même pendant qu'il tourne. Depuis son dossier :

```bash
git pull
docker compose build --pull
docker compose up -d
```

Ni `.env` ni `data/` ne sont suivis par Git : vos réglages et sauvegardes sont conservés. Pensez à reconstruire au moins une fois par mois pour les correctifs Node.js.

*(Installé via archive ? Remplacez `git pull` par `tar -xzf ../dockage-X.Y.Z.tar.gz --strip-components=1` depuis [Releases](https://github.com/zarevskaya/Dockage/releases).)*

---

## Variables d'environnement

Tout se règle dans `.env` (modèle commenté : [`.env.example`](.env.example)), puis `docker compose up -d` :

| Variable | Défaut | Rôle |
|---|---|---|
| `PUID` / `PGID` | `1000` / `1000` | Propriétaire du dossier `data/` sur l'hôte |
| `TZ` | `Europe/Paris` | Fuseau horaire (mises à jour automatiques) |
| `PORT` | `3088` | Port d'écoute sur le serveur |
| `BIND` | `0.0.0.0` | Adresse d'écoute (`127.0.0.1` derrière un reverse proxy local) |
| `DOMAIN` | *(vide)* | Domaine servi en HTTPS par un reverse proxy (ex. `docker.mondomaine.fr`) |
| `ALLOWED_HOSTS` | *(vide)* | Sans `DOMAIN` : noms supplémentaires autorisés |
| `TRUST_PROXY` | *(vide)* | IP du reverse proxy s'il est sur une autre machine |
| `SECRET_KEY` | *(facultatif)* | Clé hexadécimale (`openssl rand -hex 32`) chiffrant les secrets d'alertes (Gotify, SMTP) |
| `CHECK_HOURS` | `6` | Fréquence de vérification des mises à jour (heures) |
| `AUTO_UPDATE_TIME` | `04:00` | Heure des mises à jour automatiques |
| `AUTO_UPDATE_DELAY` | `2` | Délai de prudence avant auto-update (jours, `0` = aucun) |
| `DISKS_PATH` | `/srv` | Dossier des disques monté en lecture seule |
| `DISK_ALERT` | `90` | Seuil d'alerte disque plein (%) |
| `CONTAINER_NAME` | `dockage` | Nom du conteneur (utile si plusieurs instances sur la même machine) |

- **Reverse proxy HTTPS** : pointez vers `http://127.0.0.1:3088` (ou `http://dockage:3000` sur un réseau Docker commun), puis définissez `DOMAIN`.
- **N'ouvrez jamais** le port `3088` directement vers Internet (utilisez un VPN ou un reverse proxy HTTPS).

---

<details>
<summary><strong>Multi-serveurs (Agent Dockage) & dépannage</strong></summary>

### Agent distant
Dans **Serveurs › Ajouter un serveur**, Dockage génère un jeton temporaire et un `docker-compose.yml` prêt à copier. Modèle complet : [`agent/docker-compose.agent.yml`](agent/docker-compose.agent.yml).

```bash
docker build -f Dockerfile.agent -t dockage-agent:latest .
```

### Dépannage rapide
- **Téléphone perdu sans code de secours** : `docker exec dockage touch data/sans-2fa`, puis reconnectez-vous avec votre mot de passe pour désactiver la 2FA.
- **Sauvegardes automatiques** : Dockage sauvegarde `data/db.json` et son journal dans `data/sauvegardes/` (7 dernières versions conservées).
- **Non mis à jour automatiquement** : images `build:`, images figées (`@sha256:…`), images privées et Dockage lui-même.

</details>

---

## Licence

[MIT](LICENSE)
