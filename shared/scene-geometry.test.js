import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrationFromCell, expandBounds } from './scene-geometry.js';

const pixels = { width: 344, height: 224 };
const gridSize = 5;
const originalBounds = { minX: 0, minY: 0, maxX: 90, maxY: 60 };
const originalCalibration = { x: 0, y: 0, width: 90, height: 60 };

test('cell fitting chooses the closest alignment to the old background on each axis', () => {
  const previous = { ...originalCalibration, x: -12, y: -17 };
  const expected = { x: -12.5, y: -18, width: 43, height: 56 };

  assert.deepEqual(calibrationFromCell({ x: 100, y: 72 }, { x: 140, y: 92 }, pixels, gridSize, previous), expected);
  assert.deepEqual(calibrationFromCell({ x: 220, y: 132 }, { x: 180, y: 112 }, pixels, gridSize, previous), expected);
  assert.deepEqual(calibrationFromCell({ x: 140, y: 72 }, { x: 100, y: 92 }, pixels, gridSize, previous), expected);
});

test('cell fitting rejects invalid corners and an unrepresentable scale', () => {
  const first = { x: 100, y: 72 };

  assert.equal(calibrationFromCell(first, { x: 100, y: 92 }, pixels, gridSize, originalCalibration), null);
  assert.equal(calibrationFromCell(first, { x: -1, y: 92 }, pixels, gridSize, originalCalibration), null);
  assert.equal(calibrationFromCell(first, { x: 100.01, y: 92 }, pixels, gridSize, originalCalibration), null);
});

test('scene bounds include all image edges and never discard earlier coordinates', () => {
  const expanded = { minX: -8.5, minY: -10.25, maxX: 91.5, maxY: 69.75 };

  assert.deepEqual(expandBounds(originalBounds, { x: -8.5, y: -10.25, width: 100, height: 80 }), expanded);
  assert.deepEqual(expandBounds(expanded, originalCalibration), expanded);
});
