'use strict';
/* Conteneur éphémère d'auto-mise à jour de dockage-agent (lancé avec AutoRemove: true) :
   1. Vérifie que le conteneur cible porte bien l'étiquette dockage.agent et que la nouvelle image est dockage-agent.
   2. Arrête et renomme l'ancien agent en <nom>-dockage-ancien.
   3. Crée et démarre le nouvel agent avec la même configuration, les mêmes volumes (agent-data) et réseaux.
   4. Vérifie sa santé (healthcheck / stabilité) ; en cas d'échec, remet l'ancien agent en place automatiquement.
   5. Supprime l'ancien conteneur (jamais ses volumes), puis quitte (AutoRemove supprime ce helper). */
const docker = require('../src/docker');
const { createConfig, health } = require('../src/recreate');
const { BACKUP_SUFFIX, IMG_ID_RE, ID_RE } = require('../src/core');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function runSelfUpdate({
  targetContainerId = process.env.TARGET_CONTAINER_ID,
  targetImageId = process.env.TARGET_IMAGE_ID,
  timing = process.env.DOCKAGE_TEST_TIMING === '1' ? { poll: 20, grace: 100, healthMax: 500, delay: 20 } : {},
  log = msg => console.log(`[self-update] ${msg}`),
} = {}) {
  if (!ID_RE.test(String(targetContainerId || ''))) {
    throw new Error('TARGET_CONTAINER_ID invalide');
  }
  if (!IMG_ID_RE.test(String(targetImageId || ''))) {
    throw new Error('TARGET_IMAGE_ID invalide');
  }

  await sleep(timing.delay ?? 600);

  const info = await docker.inspect(targetContainerId);
  if (!info.Config?.Labels?.['dockage.agent']) {
    throw new Error('Le conteneur cible n’est pas un agent Dockage (étiquette dockage.agent absente)');
  }

  const newImg = await docker.inspectImage(targetImageId);
  if (String(newImg.Config?.Labels?.['org.opencontainers.image.title'] || '').toLowerCase() !== 'dockage-agent') {
    throw new Error('Image cible refusée : étiquette org.opencontainers.image.title="dockage-agent" requise');
  }

  const name = info.Name.replace(/^\//, '');
  const backup = name + BACKUP_SUFFIX;
  const wasRunning = !!info.State?.Running;
  let oldImage = null;
  try { oldImage = await docker.inspectImage(info.Image); } catch {}
  const { body, networks } = createConfig(info, oldImage);
  // Force l'utilisation de l'image cible (ou son étiquette dockage-agent:latest déjà mise à jour par docker load).
  body.Image = newImg.RepoTags?.includes(info.Config.Image) ? info.Config.Image : targetImageId;
  // Relève les plafonds RAM/PIDs pour accueillir docker-compose standalone et les sessions Exec sans OOM-kill.
  body.HostConfig = body.HostConfig || {};
  const minMem = 256 * 1024 * 1024;
  if (Number.isInteger(body.HostConfig.Memory) && body.HostConfig.Memory > 0 && body.HostConfig.Memory < minMem) {
    body.HostConfig.Memory = minMem;
  }
  if (Number.isInteger(body.HostConfig.PidsLimit) && body.HostConfig.PidsLimit > 0 && body.HostConfig.PidsLimit < 128) {
    body.HostConfig.PidsLimit = 128;
  }

  // Vérifie l'absence d'un reliquat <nom>-dockage-ancien avant de toucher l'agent en marche.
  try {
    await docker.inspect(backup);
    throw new Error(`Un conteneur « ${backup} » existe déjà : suppression manuelle requise avant mise à jour.`);
  } catch (e) {
    if (!(e instanceof docker.DockerError && e.status === 404)) throw e;
  }

  log(`Remplacement de ${name} vers ${targetImageId.slice(7, 19)}…`);
  if (wasRunning) {
    await docker.stop(info.Id, info.Config?.StopTimeout ?? 10);
  }
  await docker.rename(info.Id, backup);

  let newId = null;
  try {
    newId = (await docker.create(name, body)).Id;
    for (const n of networks) await docker.connect(n.name, newId, n.endpoint);
    if (wasRunning) {
      await docker.start(newId);
      const since = Date.now();
      const poll = timing.poll || 1000;
      for (;;) {
        await sleep(poll);
        const verdict = health(await docker.inspect(newId), since, Date.now(), timing);
        if (verdict === 'ok') break;
        if (verdict !== 'wait') throw new Error(`le nouvel agent ${verdict}`);
      }
    }
  } catch (e) {
    log(`Échec (${e.message}) — retour à l’ancien agent…`);
    if (newId) await docker.remove(newId, true).catch(() => {});
    else await docker.remove(name, true).catch(() => {});
    await docker.rename(info.Id, name);
    if (wasRunning) await docker.start(info.Id);
    e.rolledBack = true;
    throw e;
  }

  await docker.remove(info.Id, true).catch(e => log(`Ancien conteneur non supprimé : ${e.message}`));
  log(`Agent ${name} mis à jour avec succès (${newId.slice(0, 12)})`);
  return { newId, oldId: info.Id, imageId: targetImageId };
}

if (require.main === module) {
  runSelfUpdate()
    .then(() => process.exit(0))
    .catch(e => { console.error(`[self-update] ERREUR : ${e.message}`); process.exit(1); });
}

module.exports = { runSelfUpdate };
