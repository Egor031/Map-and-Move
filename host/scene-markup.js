import { randomUUID } from 'node:crypto';
import { areSamePoint, barrierDefaults } from '../shared/scene-markup.js';

export function emptySceneMarkup() {
  return { nodes: [], barriers: [], areas: [], items: [] };
}

function isWithin(value, minimum, maximum) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

export function readSceneMarkup(value, bounds) {
  if (!Array.isArray(value?.nodes) || !Array.isArray(value.barriers)
    || !Array.isArray(value.areas) || !Array.isArray(value.items)) return null;

  const { minX, minY, maxX, maxY } = bounds;
  const ids = new Set();
  function readId(entry) {
    const id = entry?.id;
    if (typeof id !== 'string' || id.length === 0 || id.length > 128 || /[^a-z0-9_-]/i.test(id) || ids.has(id)) {
      return null;
    }
    ids.add(id);
    return id;
  }

  function readPoint(entry) {
    const { x, y } = entry ?? {};
    return isWithin(x, minX, maxX) && isWithin(y, minY, maxY) ? { x, y } : null;
  }

  const markup = emptySceneMarkup();
  const nodes = new Map();
  for (const entry of value.nodes) {
    const id = readId(entry);
    const point = readPoint(entry);
    if (!id || !point) return null;
    const node = { id, ...point };
    nodes.set(id, node);
    markup.nodes.push(node);
  }

  for (const entry of value.barriers) {
    const id = readId(entry);
    if (!id) return null;
    const { startId, endId, kind, blocksMovement, blocksVision, openable, hingeId } = entry;
    const start = nodes.get(startId);
    const end = nodes.get(endId);
    if (!start || !end || areSamePoint(start, end)
      || typeof kind !== 'string' || !Object.hasOwn(barrierDefaults, kind)
      || typeof blocksMovement !== 'boolean' || typeof blocksVision !== 'boolean' || typeof openable !== 'boolean'
      || (kind === 'door' ? hingeId !== startId && hingeId !== endId : hingeId !== undefined)) return null;

    markup.barriers.push({ id, startId, endId, kind, blocksMovement, blocksVision, openable, hingeId });
  }

  for (const entry of value.areas) {
    const id = readId(entry);
    if (!id) return null;
    const first = readPoint(entry.first);
    const second = readPoint(entry.second);
    if (!first || !second || first.x === second.x || first.y === second.y) return null;
    markup.areas.push({ id, first, second });
  }

  for (const entry of value.items) {
    const id = readId(entry);
    const point = readPoint(entry);
    if (!id || !point) return null;
    const { name } = entry;
    if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0 || name.length > 128)) return null;
    markup.items.push({ id, ...point, name });
  }

  return markup;
}

export function assignItemIdentities(markup, previousItems, tokens) {
  const previous = new Map(previousItems.map((item) => [item.id, item]));
  const names = new Set(tokens.map(({ name }) => name.toLowerCase()));
  for (const { id } of markup.items) {
    const saved = previous.get(id);
    if (saved) names.add(saved.name.toLowerCase());
  }
  const baseName = 'Предмет';
  let suffix = 0;
  const items = markup.items.map(({ id, x, y }) => {
    const saved = previous.get(id);
    if (saved) return { id, x, y, name: saved.name };
    let name;
    do {
      name = suffix === 0 ? baseName : baseName + suffix;
      suffix += 1;
    } while (names.has(name.toLowerCase()));
    names.add(name.toLowerCase());
    return { id: randomUUID(), x, y, name };
  });
  return { ...markup, items };
}

export function sceneMarkupArtwork(markup) {
  const points = new Map(markup.nodes.map(({ id, x, y }) => [id, { x, y }]));
  return {
    barrierArtwork: markup.barriers.map(({ startId, endId, kind }) => ({
      start: points.get(startId),
      end: points.get(endId),
      kind,
    })),
    itemArtwork: markup.items.map(({ x, y, name }) => ({ x, y, name })),
  };
}
