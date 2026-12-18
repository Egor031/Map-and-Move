import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calibrationFromCell, calibrationInInitialGrid, cellCorners, expandBounds, fitCalibration, gridAfterFit,
  gridDragTransform, initialCalibration, initialGrid, isValidCalibration, isValidCellAlignment, isValidEditorGeometry,
  placeBackground, resetBackgroundCalibration, resizeCalibration, selectedCellFromAlignment, transformCalibration,
} from './scene-geometry.js';
import { barrierAt, barrierDefaults, moveNode, placeBarrier, resolveEndpoint } from './scene-markup.js';

const pixels = { width: 344, height: 224 };
const gridSize = 5;
const originalBounds = { minX: 0, minY: 0, maxX: 90, maxY: 60 };
const originalCalibration = { x: 0, y: 0, width: 90, height: 60 };

test('cell fitting chooses the closest alignment to the old background on each axis', () => {
  const previous = { x: -12, y: -18, width: 86, height: 28 };
  const expected = { x: -12.5, y: -17, width: 43, height: 14 };

  assert.deepEqual(calibrationFromCell({ x: 100, y: 32 }, { x: 140, y: 112 }, pixels, gridSize, previous, false), expected);
  assert.deepEqual(calibrationFromCell({ x: 180, y: 192 }, { x: 140, y: 112 }, pixels, gridSize, previous, false), expected);
  assert.deepEqual(calibrationFromCell({ x: 140, y: 32 }, { x: 100, y: 112 }, pixels, gridSize, previous, false), expected);
});

test('cell fitting corrects a rectangular print and restores the original proportions', () => {
  const image = { width: 344, height: 240 };
  const original = { x: 0, y: 0, width: 86, height: 60 };
  const first = { x: 50, y: 60 };
  const second = { x: 100, y: 120 };

  const fit = (correctProportions) => calibrationFromCell(first, second, image, gridSize, original, correctProportions);
  const uncorrected = fit(false);
  const corrected = { x: 0, y: 0, width: 34.4, height: 20 };
  assert.equal(uncorrected.x, 0);
  assert.equal(uncorrected.width, 34.4);
  assert.ok(Math.abs(uncorrected.height - 24) <= 24 * Number.EPSILON);
  assert.ok(Math.abs(uncorrected.y + 1) <= 5 * Number.EPSILON);
  assert.deepEqual(fit(true), corrected);
  assert.deepEqual(fit(false), uncorrected);
  assert.deepEqual(fit(true), corrected);
  assert.deepEqual(calibrationFromCell(second, first, image, gridSize, original, true), corrected);
});

test('fitting a square cell on a new PNG keeps the proportions and uses fractional corners', () => {
  const image = { width: 400, height: 300 };
  const reference = initialCalibration({ x: -5, y: 0, width: 90, height: 60 }, image);
  assert.deepEqual(reference, { x: -5, y: 0, width: 80, height: 60 });
  const first = { x: 10.25, y: 30.75 };
  const second = { x: 60.25, y: 80.75 };
  const uncorrected = calibrationFromCell(first, second, image, gridSize, reference, false);
  assert.deepEqual(uncorrected, calibrationFromCell(second, first, image, gridSize, reference, true));
  assert.equal(uncorrected.width, 40);
  assert.equal(uncorrected.height, 30);
  assert.ok(Math.abs((uncorrected.x + first.x * 0.1) / gridSize + 1) < Number.EPSILON);
});

test('cell fitting rejects invalid corners and an unrepresentable scale', () => {
  const first = { x: 100, y: 72 };
  const fit = (second, correctProportions = false) => calibrationFromCell(
    first, second, pixels, gridSize, originalCalibration, correctProportions,
  );
  assert.equal(fit({ x: 100, y: 92 }), null);
  assert.equal(fit({ x: 120, y: 72 }), null);
  assert.equal(fit({ x: -1, y: 92 }), null);
  assert.equal(fit({ x: 120, y: pixels.height + 0.01 }), null);
  assert.equal(fit({ x: 120, y: NaN }), null);
  assert.equal(fit({ x: 100.01, y: 92 }), null);
  assert.equal(fit({ x: 120, y: 72.01 }), null);
  assert.equal(fit({ x: 120, y: 72.01 }, true), null);
});

test('scene bounds include all image edges and never discard earlier coordinates', () => {
  const expanded = { minX: -8.5, minY: -10.25, maxX: 91.5, maxY: 69.75 };

  assert.deepEqual(expandBounds(originalBounds, { x: -8.5, y: -10.25, width: 100, height: 80 }), expanded);
  assert.deepEqual(expandBounds(expanded, originalCalibration), expanded);
});

test('resizing either edge preserves the opposite edge and clamps without inversion', () => {
  const background = { x: -12, y: 7, width: 83, height: 55 };

  assert.deepEqual(resizeCalibration(background, { x: 0, y: 1 }, { x: 20, y: -10 }), {
    x: -12, y: 7, width: 83, height: 45,
  });
  assert.deepEqual(resizeCalibration(background, { x: -1, y: -1 }, { x: -4, y: -8 }), {
    x: -16, y: -1, width: 87, height: 63,
  });
  const crossed = resizeCalibration(background, { x: -1, y: 1 }, { x: 300, y: -300 });
  assert.deepEqual(crossed, { x: 70.9, y: 7, width: 0.1, height: 0.1 });
  assert.equal(crossed.x + crossed.width, background.x + background.width);
  const clamped = resizeCalibration(background, { x: 1, y: -1 }, { x: 30000, y: -30000 });
  assert.ok(isValidCalibration(clamped));
  assert.equal(clamped.y + clamped.height, background.y + background.height);
});

test('grid fitting preserves the resized aspect ratio while saved pairs need only valid image pixels', () => {
  const image = { width: 400, height: 360 };
  const alignment = { first: { x: 23, y: 0 }, second: { x: 73, y: 60 } };
  const resized = { x: -4, y: 0, width: 80, height: 55 };
  assert.ok(isValidCellAlignment(alignment, image));
  const fitted = fitCalibration(alignment, image, gridSize, resized);
  assert.ok(Math.abs(fitted.x + 2.3) < 1e-12);
  assert.equal(fitted.y, 0);
  assert.equal(fitted.width, 40);
  assert.equal(fitted.height / fitted.width, resized.height / resized.width);
  assert.ok(isValidCellAlignment({ first: { x: 0, y: 0 }, second: { x: 400, y: 360 } }, image));
  assert.ok(!isValidCellAlignment({ first: alignment.first }, image));
  assert.ok(!isValidCellAlignment({ first: alignment.first, second: { x: 23, y: 60 } }, image));
  assert.ok(!isValidCellAlignment({ first: alignment.first, second: { x: 401, y: 60 } }, image));
});

test('a saved pixel pair restores the old frame and keeps the selected diagonal', () => {
  const image = { width: 400, height: 360 };
  const background = { x: -4, y: -7, width: 80, height: 90 };
  const topRight = { x: 121, y: 53 };
  const bottomLeft = { x: 84, y: 99 };
  const selected = selectedCellFromAlignment({ first: topRight, second: bottomLeft }, background, image, gridSize);
  const reversed = selectedCellFromAlignment({ first: bottomLeft, second: topRight }, background, image, gridSize);
  assert.deepEqual(selected, { x: 15, y: 5, firstIsRight: true, firstIsBottom: false });
  assert.deepEqual(cellCorners(selected, gridSize), { first: { x: 20, y: 5 }, second: { x: 15, y: 10 } });
  assert.deepEqual(cellCorners(reversed, gridSize), { first: { x: 15, y: 10 }, second: { x: 20, y: 5 } });
});

test('stretching the background can expose a corner without changing the saved cell', () => {
  const image = { width: 400, height: 360 };
  const background = { x: -4, y: -7, width: 80, height: 90 };
  const points = { first: { x: 84, y: 53 }, second: { x: 121, y: 99 } };
  const selected = selectedCellFromAlignment(points, background, image, gridSize);
  const resized = resizeCalibration(background, { x: 1, y: 0 }, { x: -59, y: 0 });

  assert.notDeepEqual(selectedCellFromAlignment(points, resized, image, gridSize), selected);
  const restored = cellCorners(JSON.parse(JSON.stringify(selected)), gridSize);
  assert.ok(restored.first.x < resized.x + resized.width);
  assert.ok(restored.second.x > resized.x + resized.width);
  assert.deepEqual(restored, { first: { x: 15, y: 5 }, second: { x: 20, y: 10 } });
});

test('dragging a corner keeps the opposite corner aligned when proportions prevent following the pointer', () => {
  const image = { width: 400, height: 300 };
  const background = { x: 0, y: 0, width: 40, height: 30 };
  const fixed = { x: 100, y: 150 };
  const points = { first: { x: 50, y: 120 }, second: fixed };
  const fitted = fitCalibration(points, image, gridSize, background, fixed);
  const selection = selectedCellFromAlignment(points, fitted, image, gridSize, fixed);

  assert.deepEqual(fitted, background);
  assert.deepEqual(cellCorners(selection, gridSize), { first: { x: 5, y: 10 }, second: { x: 10, y: 15 } });
});

test('moving the center translates the whole grid over a stationary background', () => {
  const cell = { x: 10, y: 20 };
  const delta = { x: 2.5, y: -3.25 };
  const transform = gridDragTransform(cell, gridSize, { x: 0, y: 0 }, delta);
  const stretched = { x: -12, y: 3, width: 90, height: 35 };
  const fitted = transformCalibration(stretched, transform);
  const reset = gridAfterFit(initialGrid, stretched, fitted);

  assert.deepEqual(fitted, { x: -14.5, y: 6.25, width: 90, height: 35 });
  assert.deepEqual(calibrationInInitialGrid(fitted, reset), stretched);
  assert.deepEqual(calibrationInInitialGrid({ ...cell, width: gridSize, height: gridSize }, reset), {
    x: 12.5, y: 16.75, width: gridSize, height: gridSize,
  });
});

test('each corner projects movement to its diagonal and holds the opposite corner', () => {
  const cell = { x: 20, y: -15, width: gridSize, height: gridSize };
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const distance of [-3, 5]) {
        const transform = gridDragTransform(cell, gridSize, { x, y }, { x: x * (distance + 2), y: y * (distance - 2) });
        const preview = calibrationInInitialGrid(cell, transform);
        assert.equal(preview.width, gridSize + distance);
        assert.equal(preview.height, gridSize + distance);
        assert.ok(Math.abs(preview.x + (x < 0 ? preview.width : 0) - (cell.x + (x < 0 ? gridSize : 0))) < 1e-12);
        assert.ok(Math.abs(preview.y + (y < 0 ? preview.height : 0) - (cell.y + (y < 0 ? gridSize : 0))) < 1e-12);
      }
    }
  }
  assert.equal(gridDragTransform(cell, gridSize, { x: 1, y: 1 }, { x: -7, y: -5 }), null);
});

test('both reset orders restore the same original placement and grid', () => {
  const source = { width: 421, height: 318 };
  const initial = placeBackground(originalCalibration, source, initialGrid);
  const stretched = resizeCalibration(initial, { x: -1, y: 1 }, { x: -13, y: 4 });
  const fitted = transformCalibration(stretched, { x: 7, y: -0.5, scale: 0.5 });
  const grid = gridAfterFit(initialGrid, stretched, fitted);
  const restoredBackground = resetBackgroundCalibration(fitted, source, grid, initial);

  assert.deepEqual(calibrationInInitialGrid(restoredBackground, grid), initial);
  const gridFirst = calibrationInInitialGrid(fitted, grid);
  assert.deepEqual(gridFirst, stretched);
  assert.deepEqual(resetBackgroundCalibration(gridFirst, source, initialGrid, initial), initial);
  assert.deepEqual(resetBackgroundCalibration(stretched, source, initialGrid), {
    ...stretched, height: stretched.width * source.height / source.width,
  });
});

test('calibration limits apply to both reset states, including small roundoff at an exact limit', () => {
  const frame = { x: -10000, y: 10000, width: 10000, height: 0.1 };
  const transform = { x: 10000, y: -5000, scale: 0.5 };
  const small = { x: 5000, y: 0, width: 5000, height: 0.1 };
  assert.ok(isValidEditorGeometry(small, transform));
  assert.ok(!isValidEditorGeometry(small, transform, frame));
  assert.ok(!isValidEditorGeometry(small, { ...transform, x: 10000.00001 }));
  assert.ok(!isValidEditorGeometry(small, { ...transform, scale: -1 }));
  assert.ok(!isValidEditorGeometry(small, transform, { x: -9000, y: 0, width: 10000.01, height: 20 }));
  assert.ok(isValidEditorGeometry(small, initialGrid, frame));

  const enlarged = resizeCalibration(small, { x: 1, y: 0 }, { x: 500, y: 0 }, transform);
  assert.deepEqual(enlarged, small);
  const original = { x: 0, y: 0, width: 1, height: 0.1 };
  assert.equal(transformCalibration(original, { x: 0, y: 0, scale: 1 - Number.EPSILON }).height, 0.1);
  assert.deepEqual(resetBackgroundCalibration(small, { width: 50, height: 100 }, transform), { ...small, height: 5000 });
});

const wallStart = { id: 'a', x: -3.75, y: 2.25 };
const wallEnd = { id: 'b', x: 8.25, y: 14.25 };
const wall = { id: 'wall', startId: wallStart.id, endId: wallEnd.id, kind: 'wall', ...barrierDefaults.wall, blocksVision: false };
const diagonalMarkup = { nodes: [wallStart, wallEnd], barriers: [wall], areas: [], items: [] };

function markupIds() {
  let count = 0;
  return () => 'new-' + (++count);
}

test('a diagonal split and a subsequent node move keep all incident barriers joined', () => {
  const newId = markupIds();
  const middle = resolveEndpoint(diagonalMarkup, { x: 2.375, y: 8.125 }, 0.25);
  assert.deepEqual(middle, { x: 2.25, y: 8.25, barrierId: wall.id });
  assert.equal(placeBarrier(diagonalMarkup, 'curtain', middle, middle, () => assert.fail('allocated an ID')), null);

  const free = { x: 4.875, y: 2.125 };
  assert.deepEqual(resolveEndpoint(diagonalMarkup, free, 0.25), free);
  const { markup, barrierId } = placeBarrier(diagonalMarkup, 'curtain', middle, free, newId);
  const joint = markup.nodes[2];
  assert.deepEqual(joint, { id: 'new-1', x: 2.25, y: 8.25 });
  assert.deepEqual(markup.barriers, [
    { ...wall, endId: joint.id },
    { ...wall, id: 'new-3', startId: joint.id },
    { id: barrierId, kind: 'curtain', startId: joint.id, endId: 'new-2', ...barrierDefaults.curtain },
  ]);
  assert.deepEqual(diagonalMarkup.barriers, [wall]);

  const snapped = resolveEndpoint(markup, { x: wallStart.x + 0.125, y: wallStart.y + 0.125 }, 0.25);
  assert.deepEqual(snapped, { x: wallStart.x, y: wallStart.y, nodeId: wallStart.id });
  const attached = placeBarrier(markup, 'wall', snapped, { x: -6.5, y: 6.125 }, newId).markup;
  assert.equal(attached.nodes.length, markup.nodes.length + 1);
  assert.equal(attached.barriers.at(-1).startId, wallStart.id);

  const moved = moveNode(attached, joint.id, { x: 2.875, y: 9.125 });
  assert.deepEqual(moved.nodes[2], { id: joint.id, x: 2.875, y: 9.125 });
  assert.equal(moved.barriers, attached.barriers);
  assert.equal(moved.barriers.filter(({ startId, endId }) => startId === joint.id || endId === joint.id).length, 3);
  assert.equal(moveNode(moved, joint.id, wallStart), moved);
  assert.equal(moveNode(moved, joint.id, moved.nodes[2]), moved);
});

test('an opening replaces only the selected interval, regardless of the order of its endpoints', () => {
  for (const kind of ['door', 'window', 'drape']) {
    const newId = markupIds();
    const first = resolveEndpoint(diagonalMarkup, { x: 5.25, y: 11.25 }, 0.25);
    const second = resolveEndpoint(diagonalMarkup, { x: -0.75, y: 5.25 }, 0.25);
    const { markup, barrierId } = placeBarrier(diagonalMarkup, kind, first, second, newId);
    assert.deepEqual(markup.barriers, [
      { ...wall, endId: 'new-2' },
      { ...wall, id: 'new-3', startId: 'new-1' },
      { id: barrierId, kind, startId: 'new-1', endId: 'new-2', ...barrierDefaults[kind] },
    ]);

    const edge = resolveEndpoint(markup, { x: first.x + 0.125, y: first.y }, 0.25);
    assert.deepEqual(edge, { x: first.x, y: first.y, nodeId: 'new-1' });
    const branch = placeBarrier(markup, 'transparentWall', edge, { x: 9.75, y: 2.75 }, newId).markup;
    assert.equal(branch.barriers.at(-1).startId, edge.nodeId);
    assert.deepEqual(branch.barriers.slice(0, -1), markup.barriers);

    const middle = { x: 2.25, y: 8.25 };
    assert.deepEqual(resolveEndpoint(markup, middle, 0.25), middle);
    assert.equal(barrierAt(markup, middle, 0.25).id, barrierId);
  }
});

test('an opening can use existing node IDs for one or both boundaries', () => {
  const newId = markupIds();
  const middle = resolveEndpoint(diagonalMarkup, { x: 2.25, y: 8.25 }, 0.25);
  const start = resolveEndpoint(diagonalMarkup, wallStart, 0.25);
  const end = resolveEndpoint(diagonalMarkup, wallEnd, 0.25);

  const partial = placeBarrier(diagonalMarkup, 'window', start, middle, newId).markup;
  assert.deepEqual(partial.barriers, [
    { ...wall, startId: 'new-1' },
    { id: 'new-2', kind: 'window', startId: wallStart.id, endId: 'new-1', ...barrierDefaults.window },
  ]);

  const full = placeBarrier(diagonalMarkup, 'door', end, start, () => assert.fail('allocated an ID'));
  assert.equal(full.barrierId, wall.id);
  assert.deepEqual(full.markup.nodes, diagonalMarkup.nodes);
  assert.deepEqual(full.markup.barriers, [
    { id: wall.id, kind: 'door', startId: wallEnd.id, endId: wallStart.id, ...barrierDefaults.door },
  ]);
});
