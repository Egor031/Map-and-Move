export const barrierDefaults = {
  wall: { blocksMovement: true, blocksVision: true, openable: false },
  transparentWall: { blocksMovement: true, blocksVision: false, openable: false },
  curtain: { blocksMovement: false, blocksVision: true, openable: false },
  door: { blocksMovement: true, blocksVision: true, openable: true },
  window: { blocksMovement: true, blocksVision: false, openable: true },
  drape: { blocksMovement: false, blocksVision: true, openable: true },
};

export function isOpening(kind) {
  return kind === 'door' || kind === 'window' || kind === 'drape';
}

function sameCoordinate(first, second) {
  return Math.abs(first - second) <= 4 * Number.EPSILON * Math.max(Math.abs(first), Math.abs(second));
}

export function areSamePoint(first, second) {
  return sameCoordinate(first.x, second.x) && sameCoordinate(first.y, second.y);
}

function distance(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function projection(position, start, end) {
  const x = end.x - start.x;
  const y = end.y - start.y;
  const t = ((position.x - start.x) * x + (position.y - start.y) * y) / (x * x + y * y);
  if (t <= 0 || !Number.isFinite(t)) return { x: start.x, y: start.y };
  if (t >= 1) return { x: end.x, y: end.y };

  return { x: start.x + t * x, y: start.y + t * y };
}

function closestBarrier(markup, position, tolerance, forSnap) {
  const nodes = new Map(markup.nodes.map((node) => [node.id, node]));
  let nearest;
  let nearestDistance = tolerance;
  for (const barrier of markup.barriers) {
    if (forSnap && isOpening(barrier.kind)) continue;
    const start = nodes.get(barrier.startId);
    const end = nodes.get(barrier.endId);
    const point = projection(position, start, end);
    if (forSnap && (areSamePoint(point, start) || areSamePoint(point, end))) continue;

    const candidateDistance = distance(position, point);
    if (candidateDistance <= nearestDistance) {
      nearest = { barrier, point };
      nearestDistance = candidateDistance;
    }
  }
  return nearest;
}

export function barrierAt(markup, position, tolerance) {
  return closestBarrier(markup, position, tolerance, false)?.barrier;
}

export function resolveEndpoint(markup, position, tolerance) {
  let nearest;
  let nearestDistance = tolerance;
  for (const { id, x, y } of markup.nodes) {
    const candidateDistance = distance(position, { x, y });
    if (candidateDistance <= nearestDistance) {
      nearest = { x, y, nodeId: id };
      nearestDistance = candidateDistance;
    }
  }
  if (nearest) return nearest;

  const segment = closestBarrier(markup, position, tolerance, true);
  return segment ? { ...segment.point, barrierId: segment.barrier.id } : position;
}

function usableEndpoint(endpoint, nodes, barriers) {
  if (endpoint.nodeId !== undefined) {
    const node = nodes.get(endpoint.nodeId);
    return node && { x: node.x, y: node.y, nodeId: node.id };
  }
  if (!Number.isFinite(endpoint.x) || !Number.isFinite(endpoint.y)) return undefined;
  if (endpoint.barrierId === undefined) return endpoint;

  const barrier = barriers.find(({ id }) => id === endpoint.barrierId);
  if (!barrier || isOpening(barrier.kind)) return undefined;
  const start = nodes.get(barrier.startId);
  const end = nodes.get(barrier.endId);
  const point = projection(endpoint, start, end);
  if (areSamePoint(point, start) || areSamePoint(point, end)) return undefined;
  return { ...point, barrierId: barrier.id };
}

function isOnBarrier(endpoint, barrier) {
  return endpoint.barrierId === barrier.id || endpoint.nodeId === barrier.startId || endpoint.nodeId === barrier.endId;
}

export function placeBarrier(markup, kind, first, second, newId) {
  const nodes = new Map(markup.nodes.map((node) => [node.id, node]));
  const start = usableEndpoint(first, nodes, markup.barriers);
  const end = usableEndpoint(second, nodes, markup.barriers);
  if (!start || !end || areSamePoint(start, end)) return null;

  const addedNodes = [];
  function nodeFor({ x, y, nodeId }) {
    if (nodeId !== undefined) return nodes.get(nodeId);
    const node = { id: newId(), x, y };
    addedNodes.push(node);
    return node;
  }
  const firstNode = nodeFor(start);
  const secondNode = nodeFor(end);
  const replaced = isOpening(kind) && markup.barriers.find((barrier) =>
    !isOpening(barrier.kind) && isOnBarrier(start, barrier) && isOnBarrier(end, barrier),
  );
  const barriers = markup.barriers.flatMap((barrier) => {
    const interior = [];
    if (start.barrierId === barrier.id) interior.push(firstNode);
    if (end.barrierId === barrier.id) interior.push(secondNode);
    if (interior.length === 0 && barrier !== replaced) return [barrier];

    const originalStart = nodes.get(barrier.startId);
    interior.sort((a, b) => distance(a, originalStart) - distance(b, originalStart));
    const points = [originalStart, ...interior, nodes.get(barrier.endId)];
    const pieces = [];
    for (let i = 1; i < points.length; i++) {
      const startId = points[i - 1].id;
      const endId = points[i].id;
      if (barrier === replaced && (
        (startId === firstNode.id && endId === secondNode.id) || (startId === secondNode.id && endId === firstNode.id)
      )) continue;

      pieces.push({ ...barrier, id: pieces.length ? newId() : barrier.id, startId, endId });
    }
    return pieces;
  });
  const barrierId = replaced && start.nodeId !== undefined && end.nodeId !== undefined ? replaced.id : newId();
  barriers.push({ id: barrierId, kind, startId: firstNode.id, endId: secondNode.id, ...barrierDefaults[kind] });
  return { markup: { ...markup, nodes: [...markup.nodes, ...addedNodes], barriers }, barrierId };
}

export function moveNode(markup, id, position) {
  const node = markup.nodes.find((entry) => entry.id === id);
  if (!node || !Number.isFinite(position.x) || !Number.isFinite(position.y) || areSamePoint(node, position)) return markup;

  const adjacent = new Set();
  for (const { startId, endId } of markup.barriers) {
    if (startId === id) adjacent.add(endId);
    if (endId === id) adjacent.add(startId);
  }
  if (markup.nodes.some((entry) => adjacent.has(entry.id) && areSamePoint(entry, position))) return markup;

  return {
    ...markup,
    nodes: markup.nodes.map((entry) => entry.id === id ? { id, x: position.x, y: position.y } : entry),
  };
}
