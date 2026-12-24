'use strict';
/* Conteneur éphémère d'auto-mise à jour de Dockage (lancé avec AutoRemove: true) :
   1. Vérifie que le conteneur cible porte bien l'étiquette dockage.self et que la nouvelle image est dockage.
   2. Arrête et renomme l'ancien conteneur en <nom>-dockage-ancien.
   3. Crée et démarre le nouveau Dockage avec la même configuration, les mêmes volumes et réseaux.
   4. Vérifie sa santé (healthcheck / stabilité) ; en cas d'échec, remet l'ancien conteneur en place automatiquement.
   5. Supprime l'ancien conteneur (jamais ses volumes), puis quitte (AutoRemove supprime ce helper). */
const docker = require('./docker');
const { createConfig, health } = require('./recreate');

// Ne pas importer core.js ici : il charge registry.js -> registries.js -> store.js,
// qui exige data/ en écriture alors que le helper tourne en ReadonlyRootfs sans volume data.
const SELF_LABEL = 'dockage.self';
const BACKUP_SUFFIX = '-dockage-ancien';
const ID_RE = /^[a-f0-9]{12,64}$/;
const IMG_ID_RE = /^sha256:[a-f0-9]{64}$/;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function runSelfUpdate({
  targetContainerId = process.env.TARGET_CONTAINER_ID,
  targetImageId = process.env.TARGET_IMAGE_ID,
  targetImageRef = process.env.TARGET_IMAGE_REF,
  timing = process.env.DOCKAGE_TEST_TIMING === '1' ? { poll: 20, grace: 100, healthMax: 500, delay: 20 } : {},
  log = msg => console.log(`[self-update] ${msg}`),
} = {}) {
  if (!ID_RE.test(String(targetContainerId || ''))) {
    throw new Error('TARGET_CONTAINER_ID invalide');
  }
  if (!IMG_ID_RE.test(String(targetImageId || ''))) {
    throw new Error('TARGET_IMAGE_ID invalide');
  }

  await sleep(timing.delay ?? 1200);

  const info = await docker.inspect(targetContainerId);
  if (!info.Config?.Labels?.[SELF_LABEL]) {
    throw new Error('Le conteneur cible n’est pas Dockage (étiquette dockage.self absente)');
  }

  const newImg = await docker.inspectImage(targetImageId);
  if (String(newImg.Config?.Labels?.['org.opencontainers.image.title'] || '').toLowerCase() !== 'dockage') {
    throw new Error('Image cible refusée : étiquette org.opencontainers.image.title="dockage" requise');
  }

  const name = info.Name.replace(/^\//, '');
  const backup = name + BACKUP_SUFFIX;
  const wasRunning = !!info.State?.Running;
  let oldImage = null;
  try { oldImage = await docker.inspectImage(info.Image); } catch {}
  const { body, networks } = createConfig(info, oldImage);
  // Utilise la référence d'origine (ex. ghcr.io/zarevskaya/dockage:latest) si elle pointe déjà sur la nouvelle image.
  body.Image = (targetImageRef && newImg.RepoTags?.includes(targetImageRef))
    ? targetImageRef
    : (newImg.RepoTags?.includes(info.Config.Image) ? info.Config.Image : targetImageId);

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
        if (verdict !== 'wait') throw new Error(`le nouveau Dockage ${verdict}`);
      }
    }
  } catch (e) {
    log(`Échec (${e.message}) — retour à l’ancien conteneur…`);
    if (newId) await docker.remove(newId, true).catch(() => {});
    else await docker.remove(name, true).catch(() => {});
    try {
      await docker.rename(info.Id, name);
      if (wasRunning) await docker.start(info.Id);
      e.rolledBack = true;
    } catch (e2) {
      e.message += ` — retour en arrière incomplet (${e2.message}) : l’ancien conteneur s’appelle « ${backup} »`;
    }
    throw e;
  }

  await docker.remove(info.Id, true).catch(e => log(`Ancien conteneur non supprimé : ${e.message}`));
  log(`Dockage ${name} mis à jour avec succès (${newId.slice(0, 12)})`);
  return { newId, oldId: info.Id, imageId: targetImageId };
}

if (require.main === module) {
  runSelfUpdate()
    .then(() => process.exit(0))
    .catch(e => { console.error(`[self-update] ERREUR : ${e.message}`); process.exit(1); });
}

module.exports = { runSelfUpdate };
