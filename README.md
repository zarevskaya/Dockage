<p align="center"><img src="public/icon.svg" width="84" alt="Dockage"></p>

<h1 align="center">Dockage</h1>

<p align="center">Gérez et mettez à jour vos conteneurs Docker depuis une interface web moderne.<br>
Compatible docker compose, OpenMediaVault, Cosmos, <code>docker run</code> et multi-serveurs.</p>

<p align="center">
  <a href="https://github.com/zarevskaya/Dockage/releases"><img src="https://img.shields.io/badge/version-0.4.0-blue" alt="Version 0.4.0"></a>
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

Ouvrez `http://IP-du-serveur:3088`, saisissez le code d'installation et créez votre compte.

> **Important :** conservez une copie de `.env` (au moins `SECRET_KEY=`). Sans elle, les secrets d'alertes (Gotify, SMTP) sauvegardés sont illisibles.

---

## Fonctionnalités

- **Vue globale** — Tous vos conteneurs regroupés par projet compose : état, ports, réseaux, stack associée, CPU et mémoire en direct.
- **Stacks Compose & Éditeur web** — Découverte automatique de vos stacks (`STACKS_DIRS` + labels Docker), statuts `Running` / `Partial` / `Stopped` / `Orphaned`, éditeur **CodeMirror** (YAML + `.env` avec masquage des secrets et validation avant sauvegarde atomique préservant les droits), actions `Up`, `Stop`, `Restart`, `Pull`, `Update`, `Down` et journaux agrégés en temps réel (**local et agents distants**).
- **Actions, Inspect & Console (Exec)** — Démarrer, arrêter, redémarrer, pause/reprendre, recréer, kill, supprimer, logs en direct avec filtre, **Inspect JSON** recherchable et **console interactive (`xterm.js`)** relayée de façon sécurisée (ticket à usage unique).
- **Mises à jour & rollback** — Détection régulière (Docker Hub, `ghcr.io`, `lscr.io`…), mise à jour manuelle ou automatique la nuit, **auto-mise à jour de Dockage en 1 clic** (Réglages › Dockage) et **retour en arrière automatique** si le nouveau conteneur ne démarre pas ou échoue au healthcheck.
- **Failles de sécurité (CVE · Trivy)** — Option activable dans **Réglages › Mises à jour** : analyse séquentielle des images (**serveur local et agents distants**) via un conteneur éphémère Trivy durci (socket en lecture seule), badges Critique/Haute, onglet **Sécurité** avec bouton **Patcher maintenant**, contournement du délai de prudence la nuit et **alertes Gotify / e-mail dédiées** sans inondation.
- **Nettoyage & disques** — Suppression des anciennes images inutilisées et surveillance de l'espace disque (`DISKS_PATH`).
- **Alertes** — Notifications **Gotify (HTTPS)** et **e-mail (SMTP)** : nouvel appareil, échecs de connexion, résumé des mises à jour nocturnes, mise à jour interrompue.
- **Multi-serveurs (Agents)** — Pilotage de plusieurs serveurs via connexion sortante `wss://` (zéro port ouvert côté distant), enrôlement unique et authentification Ed25519.
- **Sécurité** — Protection DNS rebinding, blocage anti-bruteforce, 2FA (TOTP + codes de secours), variables d'environnement masquées, conteneur non-root en lecture seule.

---

## Mettre à jour

Depuis l'interface : **Réglages › Dockage › Mettre à jour Dockage** (protégé par mot de passe et 2FA). Dockage télécharge la nouvelle image puis lance un conteneur éphémère qui le remplace avec **retour en arrière automatique** en cas d'échec.

Ou à la main, depuis le dossier de Dockage :

```bash
docker compose pull
docker compose up -d
```

Vos réglages (`.env`) et sauvegardes (`data/`) sont conservés.

### Migration depuis une version précédente (Stacks Compose & Console)

Tout fonctionne **immédiatement** sans rien casser (conteneurs, alertes, mises à jour, *Inspect*, *Console*, liste des stacks par labels Docker).

Pour activer **l'édition, la création et le déploiement de stacks Compose** (sur le serveur central et/ou vos agents distants) :

1. Ajoutez dans votre `.env` (ou directement dans `environment:`) le ou les dossiers contenant vos stacks (séparés par des virgules, quel que soit leur chemin sur le serveur) :
   ```env
   STACKS_DIRS=/chemin/vers/vos/stacks
   ```
2. Montez chaque dossier **au même chemin absolu en lecture/écriture (1:1)** dans `docker-compose.yml` (central et/ou agent) — indispensable pour que les volumes relatifs `./data:/data` dans vos `compose.yaml` pointent au bon endroit sur l'hôte :
   ```yaml
   volumes:
     - /chemin/vers/vos/stacks:/chemin/vers/vos/stacks:rw
   ```
3. Relevez les plafonds pour `docker-compose` standalone si votre fichier compose est ancien :
   - **Dockage central** : `mem_limit: 384m`, `pids_limit: 192`
   - **Agent distant** : `mem_limit: 256m`, `pids_limit: 128` *(relevés automatiquement si vous utilisez la mise à jour d'agent en 1 clic)*
4. Appliquez avec `docker compose pull && docker compose up -d`.

> Si vous utilisez un `docker-socket-proxy` devant Docker, assurez-vous d'avoir `EXEC=1` (pour la console), `NETWORKS=1` et `VOLUMES=1` (pour `compose up/down`).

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
| `STACKS_DIRS` | *(vide)* | Dossiers racines de stacks Compose (séparés par `,`), à monter 1:1 en `:rw` |
| `CONTAINER_NAME` | `dockage` | Nom du conteneur (utile si plusieurs instances sur la même machine) |

- **Reverse proxy HTTPS** : pointez vers `http://127.0.0.1:3088` (ou `http://dockage:3000` sur un réseau Docker commun), puis définissez `DOMAIN`.
- **N'ouvrez jamais** le port `3088` directement vers Internet (utilisez un VPN ou un reverse proxy HTTPS).

---

<details>
<summary><strong>Multi-serveurs (Agent Dockage)</strong></summary>

L'image `ghcr.io/zarevskaya/dockage-agent:latest` est prête à l'emploi (aucun port à ouvrir sur le serveur distant).

1. Dans votre instance principale de **Dockage**, allez dans **Serveurs › Ajouter un serveur** : Dockage génère un `docker-compose.yml` complet et déjà pré-rempli (`DOCKAGE_URL`, `ENROLL_TOKEN`, options).
2. Sur le **serveur distant**, créez le dossier et enregistrez-y ce `docker-compose.yml` :
   ```bash
   mkdir -p dockage-agent && cd dockage-agent
   nano docker-compose.yml   # collez le contenu généré par Dockage
   ```
   *(Vous pouvez aussi récupérer le modèle vierge : `curl -fsSL https://raw.githubusercontent.com/zarevskaya/Dockage/main/agent/docker-compose.agent.yml -o docker-compose.yml`.)*
3. Démarrez l'agent :
   ```bash
   docker compose up -d
   ```

Après le 1er démarrage, l'identité Ed25519 est sauvée dans `./agent-data/` : vous pouvez retirer `ENROLL_TOKEN` du fichier. Modèle de référence : [`agent/docker-compose.agent.yml`](agent/docker-compose.agent.yml).

</details>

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

- **Conteneurs non mis à jour automatiquement** : images `build:`, images figées (`@sha256:…`), images privées et Dockage lui-même (mise à jour en 1 clic dans **Réglages › Dockage**).

</details>

---

## Licence

[MIT](LICENSE)
