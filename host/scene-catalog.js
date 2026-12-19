import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expandBounds, initialGrid, placeBackground } from '../shared/scene-geometry.js';
import { backgroundPath, loadLegacySceneMap, loadSceneMap, obsoleteBackgroundPath } from './scene-map.js';
import { emptySceneMarkup } from './scene-markup.js';

const defaultScene = { id: 'forest-watchtower', name: 'Лесная сторожевая башня', folderId: null };
const defaultBounds = { minX: 0, minY: 0, maxX: 90, maxY: 60 };
const emptyBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
export const sceneGridSize = 5;

export function isIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-z0-9_-]/i.test(value);
}

export function readName(value) {
  if (typeof value !== 'string' || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim() || null;
}

function initialTokens(id) {
  if (id !== defaultScene.id) return [];
  return [
    { id: 'scout', name: 'Разведчик', x: 32, y: 37 },
    { id: 'guard', name: 'Страж', x: 57, y: 38 },
  ];
}

export function createScene({ id, name, folderId }, map) {
  return { id, name, folderId, map, tokens: initialTokens(id), assignments: new Map() };
}

export function newSceneMapBase(background) {
  const { minX, minY, maxX, maxY } = defaultBounds;
  const reference = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  const calibration = placeBackground(reference, background.pixels, initialGrid);
  return { calibration, bounds: expandBounds(emptyBounds, calibration), markup: emptySceneMarkup() };
}

export async function loadSceneCatalog(directory, defaultFile) {
  let contents;
  try {
    contents = await readFile(join(directory, 'scene-catalog.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const map = await loadLegacySceneMap(directory, defaultFile, defaultBounds, sceneGridSize);
    return {
      activeId: defaultScene.id,
      folders: new Map(),
      scenes: new Map([[defaultScene.id, createScene(defaultScene, map)]]),
    };
  }

  const { activeId, folders: storedFolders, scenes: storedScenes } = JSON.parse(contents);
  if (!Array.isArray(storedFolders) || !Array.isArray(storedScenes)) throw new Error('Invalid scene catalog');
  const folders = new Map();
  for (const { id, name } of storedFolders) {
    if (!isIdentifier(id) || !readName(name) || folders.has(id)) throw new Error('Invalid scene folder');
    folders.set(id, { id, name });
  }
  const scenes = new Map();
  for (const { id, name, folderId, map: storedMap } of storedScenes) {
    if (!isIdentifier(id) || !readName(name) || scenes.has(id) || (folderId !== null && !folders.has(folderId))) {
      throw new Error('Invalid scene catalog entry');
    }
    const isDefault = id === defaultScene.id;
    const map = await loadSceneMap(
      directory, isDefault ? defaultFile : undefined, isDefault ? defaultBounds : emptyBounds, sceneGridSize, storedMap,
    );
    scenes.set(id, createScene({ id, name, folderId }, map));
  }
  if (!scenes.has(activeId) || !scenes.has(defaultScene.id)) throw new Error('Invalid active scene');
  return { activeId, folders, scenes };
}

export async function saveSceneCatalog(directory, { activeId, folders, scenes }, background, previous) {
  const metadata = {
    activeId,
    folders: Array.from(folders.values()),
    scenes: Array.from(scenes.values(), ({ id, name, folderId, map }) => {
      const { image, pixels, artwork, ...storedMap } = map;
      return { id, name, folderId, map: storedMap };
    }),
  };
  const created = [];
  async function writeNew(path, data) {
    const file = await open(path, 'wx');
    created.push(path);
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `${randomUUID()}.tmp`);
  try {
    if (background) await writeNew(backgroundPath(directory, background), background.image);
    await writeNew(temporary, JSON.stringify(metadata));
    // The catalog rename publishes the complete metadata and its image reference together.
    await rename(temporary, join(directory, 'scene-catalog.json'));
  } catch (error) {
    await Promise.allSettled(created.map((path) => rm(path, { force: true })));
    throw error;
  }

  if (background) {
    const obsolete = obsoleteBackgroundPath(directory, previous);
    if (obsolete) {
      rm(obsolete, { force: true }).catch((error) => console.error('Could not remove the previous scene background:', error));
    }
  }
}
