<p align="center"><img src="public/icon.svg" width="84" alt="Dockage"></p>

<h1 align="center">Dockage</h1>

<p align="center">Gérez, surveillez et mettez à jour vos conteneurs Docker depuis une interface web moderne.<br>
Compatible Docker Compose, OpenMediaVault, Cosmos, <code>docker run</code> et multi-serveurs.</p>

<p align="center">
  <a href="https://github.com/zarevskaya/Dockage/releases"><img src="https://img.shields.io/badge/version-0.11.7-blue" alt="Version 0.11.7"></a>
  <img src="https://img.shields.io/badge/Docker-Compose-2496ED" alt="Docker Compose">
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933" alt="Node.js >= 22">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-lightgrey" alt="Licence MIT"></a>
</p>

---

## Aperçu

<p align="center">
  <img src="screenshots/overview.png" alt="Aperçu des conteneurs et mises à jour Dockage" width="100%">
</p>

**Dockage** est une application légère et auto-hébergée conçue pour un usage personnel ou homelab (**un seul compte administrateur**). Tout fonctionne dans un seul conteneur avec sa propre base de données intégrée : aucune base externe à installer ni à maintenir.

---

## Ce que Dockage permet de faire

- **Conteneurs & surveillance en direct** — Tous vos conteneurs regroupés par projet Compose : état, ports, réseaux, consommation CPU et mémoire en temps réel. Démarrez, arrêtez, redémarrez, mettez en pause, éditez (variables, limites CPU/RAM, redémarrage), recréez ou supprimez un conteneur, consultez ou téléchargez les journaux (`.log`), explorez l’**Inspect JSON** ou ouvrez une **console interactive (`xterm.js`)** sécurisée.
- **Stacks Compose, modèles, `docker run` & GitOps** — Découverte automatique de vos stacks (`STACKS_DIRS` + labels Docker) avec statuts `Running` / `Partial` / `Stopped` / `Orphaned`. Modifiez vos fichiers YAML et `.env` dans l’éditeur **CodeMirror** (audit guidé des secrets, validation et sauvegarde atomique), convertissez une commande `docker run` en Compose, importez ou synchronisez automatiquement depuis Git HTTPS, et déclenchez vos déploiements par **webhooks entrants** (`X-Dockage-Token`), **en local comme sur vos agents distants**.
- **Agents distants (multi-serveurs)** — Pilotez plusieurs machines depuis une seule interface (conteneurs, stacks, audit de secrets, réseaux, volumes, images et mises à jour nocturnes). L’agent établit une connexion sortante chiffrée (`wss://`) vers votre instance principale : **aucun port entrant à ouvrir** sur vos serveurs distants, avec enrôlement unique et authentification par clé Ed25519.
- **Mises à jour automatiques, délai de prudence & épinglage** — Détection régulière des nouvelles images (Docker Hub, `ghcr.io`, `lscr.io`…), mise à jour manuelle ou programmée la nuit (local & agents), politique d’épinglage par conteneur (`ignore`, `minor`, `patch` + note) et **délai de prudence** (`AUTO_UPDATE_DELAY`, 2 jours par défaut). Dockage se met aussi à jour **en 1 clic** depuis **Réglages › Dockage** sans perdre votre session.
- **Failles de sécurité (CVE · Trivy)** — Option activable dans **Réglages › Mises à jour** : analyse séquentielle de vos images (**serveur local et agents distants**) via un conteneur éphémère Trivy durci (socket en lecture seule). Affiche les badges Critique/Haute, propose un onglet **Sécurité** avec bouton **Patcher maintenant**, contourne le délai de prudence la nuit en cas de faille et envoie des alertes dédiées sans inondation.
- **Alertes multi-canaux & événements Docker** — Recevez vos notifications sur **Gotify (HTTPS)**, **ntfy**, **Discord**, **Telegram**, **Webhook** ou **e-mail (SMTP)** : connexion depuis un nouvel appareil, échecs répétés, résumé des mises à jour nocturnes, mise à jour interrompue, alertes CVE, seuil d’espace disque, conteneurs `unhealthy` / `OOMKilled` / crash-loop et agents hors ligne.
- **Compte durci, Passkeys (WebAuthn) & Jetons API (PAT)** — Double authentification TOTP + codes de secours, **Passkeys / WebAuthn** conformes (vérification d’origine, `rpIdHash`, compteur anti-clonage), et **jetons API (`Bearer dk_…`)** à portée limitée (`read` ou `operate`) pour vos scripts, Home Assistant ou CI/CD.
- **Réseaux, Volumes, Images & Sauvegardes chiffrées** — Inventaire et gestion complète des réseaux (connexion/déconnexion à chaud, inspect JSON), volumes, images et cache de build. Sauvegarde automatique locale (`data/sauvegardes/`, 7 versions) et **export/import portable chiffré (`.dockage-backup`)**, ainsi que l’export CSV/JSON du journal d’audit.

---

## Sécurité intégrée

Dockage est conçu pour limiter l’impact en cas d’erreur ou d’attaque :

- **Conteneur non-root en lecture seule** — Le conteneur lâche les privilèges `root` dès le démarrage, fonctionne avec un système de fichiers en lecture seule (`read_only: true`) et des capacités Linux réduites au strict minimum.
- **Rollback automatique** — Si un conteneur mis à jour (ou Dockage lui-même) ne démarre pas ou échoue à son healthcheck, Dockage restaure automatiquement la version précédente.
- **Compte protégé (2FA & anti-bruteforce)** — Double authentification par application (TOTP) avec codes de secours, limitation des tentatives de connexion et alerte en cas de nouvel appareil.
- **Protection CSRF, DNS rebinding & reverse proxy** — Dockage vérifie l’origine des requêtes et n’accepte que les noms d’hôtes autorisés (`DOMAIN`, `ALLOWED_HOSTS`, réseau local) ainsi que les proxys déclarés (`TRUST_PROXY`), empêchant un site tiers malveillant d’agir à votre place.
- **Secrets chiffrés et masqués** — Vos jetons d’alertes et mots de passe de registres privés sont chiffrés en AES-256-GCM grâce à `SECRET_KEY`, et les valeurs sensibles sont masquées dans l’interface.

---

## Installation

Prérequis : **Docker** et **Docker Compose** (images multi-arch `linux/amd64` & `linux/arm64` publiées sur GHCR).

```bash
mkdir -p dockage && cd dockage
curl -fsSLO https://raw.githubusercontent.com/zarevskaya/Dockage/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/zarevskaya/Dockage/main/.env.example
cp -n .env.example .env && chmod 600 .env
grep -q '^SECRET_KEY=' .env || echo "SECRET_KEY=$(openssl rand -hex 32)" >> .env
docker compose up -d
docker logs dockage    # affiche le code d'installation
```

> Vous préférez construire l'image localement ? `git clone https://github.com/zarevskaya/Dockage.git && cd Dockage`, décommentez `build: .` dans `docker-compose.yml`, puis `docker compose build --pull && docker compose up -d`. (Archives aussi disponibles sur [Releases](https://github.com/zarevskaya/Dockage/releases).)

Ouvrez `http://IP-du-serveur:3088`, saisissez le code d'installation et créez votre compte administrateur.

> **Important :** conservez une copie de `.env` (au moins `SECRET_KEY=`). Sans elle, les secrets d'alertes et de registres privés sauvegardés deviennent illisibles.

---

## Mettre à jour

Depuis l'interface : **Réglages › Dockage › Mettre à jour Dockage** (protégé par mot de passe et 2FA). Dockage télécharge la nouvelle image puis lance un conteneur éphémère qui le remplace avec **retour en arrière automatique** en cas d'échec.

Ou à la main, depuis le dossier de Dockage :

```bash
docker compose pull
docker compose up -d
```

Vos réglages (`.env`) et vos données (`data/`) sont conservés.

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
| `SECRET_KEY` | *(facultatif)* | Clé hexadécimale (`openssl rand -hex 32`) chiffrant les secrets d'alertes et registres privés |
| `CHECK_HOURS` | `6` | Fréquence de vérification des mises à jour (heures) |
| `AUTO_UPDATE_TIME` | `04:00` | Heure des mises à jour automatiques |
| `AUTO_UPDATE_DELAY` | `2` | Délai de prudence avant auto-update (jours, `0` = aucun) |
| `DISKS_PATH` | `/srv` | Dossier des disques monté en lecture seule |
| `DISK_ALERT` | `90` | Seuil d'alerte disque plein (%) |
| `STACKS_DIRS` | *(vide)* | Dossiers racines de stacks Compose (séparés par `,`), à monter 1:1 en `:rw` |
| `CONTAINER_NAME` | `dockage` | Nom du conteneur (utile si plusieurs instances sur la même machine) |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Chemin du socket Docker dans le conteneur |

- **Reverse proxy HTTPS** : pointez vers `http://127.0.0.1:3088` (ou `http://dockage:3000` sur un réseau Docker commun), puis définissez `DOMAIN`.
- **N'ouvrez jamais** le port `3088` directement vers Internet (utilisez un VPN ou un reverse proxy HTTPS).

---

## Multi-serveurs (Agent Dockage)

Vous pouvez piloter plusieurs serveurs Docker depuis une seule interface Dockage. L'agent établit une connexion sortante chiffrée vers votre instance principale : **vous n'avez aucun port entrant à ouvrir** sur vos serveurs distants.

1. Dans votre instance principale de **Dockage**, ouvrez **Serveurs › Ajouter un serveur** : Dockage génère un `docker-compose.yml` complet et déjà pré-rempli avec l'adresse de votre serveur principal et un jeton d'enrôlement unique.
2. Sur le **serveur distant**, créez un dossier et collez-y ce `docker-compose.yml` :
   ```bash
   mkdir -p dockage-agent && cd dockage-agent
   nano docker-compose.yml   # collez le contenu généré par Dockage
   ```
   *(Modèle vierge disponible : `curl -fsSL https://raw.githubusercontent.com/zarevskaya/Dockage/main/agent/docker-compose.agent.yml -o docker-compose.yml`.)*
3. Démarrez l'agent :
   ```bash
   docker compose pull && docker compose up -d
   ```

Le serveur apparaît automatiquement **En ligne** dans Dockage. Après le 1er démarrage, son identité est enregistrée dans `./agent-data/` (vous pouvez retirer `ENROLL_TOKEN` du fichier), et vous pourrez ensuite mettre à jour l'agent **en 1 clic** directement depuis Dockage. Modèle de référence : [`agent/docker-compose.agent.yml`](agent/docker-compose.agent.yml).

---

<details>
<summary><strong>Dépannage</strong></summary>

### Analyse CVE (Trivy) en timeout DNS (`lookup … i/o timeout`)

Si le serveur héberge son propre DNS local (AdGuard Home, Pi-hole, Technitium…) ou si un pare-feu bloque le réseau `docker0` (`172.17.0.0/16`), le conteneur éphémère Trivy peut ne pas atteindre le DNS de l'hôte.

- **Côté AdGuard Home** — Dans *Paramètres DNS › Contrôle d'accès*, ajoutez `172.16.0.0/12` aux clients autorisés, et vérifiez qu'AdGuard écoute sur `0.0.0.0` (ou en `network_mode: host` s'il tourne dans Docker).

- **Côté Pi-hole** — Dans *Settings › DNS › Interface settings*, sélectionnez **Permit all origins** (les bridges Docker étant dans un sous-réseau différent du LAN, le mode *Allow only local requests* rejette leurs requêtes), et vérifiez que le port 53 reste bloqué côté Internet.

- **Côté Technitium DNS** — Dans *Settings › General*, vérifiez que *DNS Server Local End Points* inclut `0.0.0.0:53`, et dans *Settings › Recursion*, vérifiez que l'option est sur **Allow Recursion Only For Private Networks** (ou ajoutez `172.16.0.0/12` dans *Recursion Network ACL* si vous utilisez une ACL personnalisée).

- **Côté pare-feu (UFW)** — Autorisez les réseaux Docker à interroger le port 53 de l'hôte (`sudo ufw allow from 172.16.0.0/12 to any port 53`).

- **Nettoyage Docker (`prune`)** — Vous pouvez lancer `docker system prune` sans souci : si l'image `aquasec/trivy` ou le volume `dockage-trivy-cache` sont nettoyés, Dockage les re-télécharge automatiquement à l'analyse suivante (elle sera simplement un peu plus longue le temps de récupérer la base CVE).

### Compte, sauvegardes & mises à jour

- **Téléphone perdu sans code de secours** : exécutez `docker exec dockage touch data/sans-2fa`, puis reconnectez-vous avec votre mot de passe pour désactiver la 2FA.

- **Sauvegardes automatiques** : Dockage sauvegarde `data/db.json` et son journal dans `data/sauvegardes/` (7 dernières versions conservées).

- **Conteneurs non mis à jour automatiquement** : images `build:`, images figées (`@sha256:…`), images privées sans identifiants configurés et Dockage lui-même (mise à jour en 1 clic dans **Réglages › Dockage**).

</details>

---

## Licence

[MIT](LICENSE)
