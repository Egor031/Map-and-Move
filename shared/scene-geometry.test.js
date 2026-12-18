import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrationFromCell, expandBounds } from './scene-geometry.js';

const pixels = { width: 344, height: 224 };
const gridSize = 5;
const originalBounds = { minX: 0, minY: 0, maxX: 90, maxY: 60 };
const originalCalibration = { x: 0, y: 0, width: 90, height: 60 };

test('cell fitting chooses the closest alignment to the old background on each axis', () => {
  const previous = { x: -12, y: -18, width: 86, height: 28 };
  const screenSize = { width: 688, height: 224 };
  const expected = { calibration: { x: -12.5, y: -17, width: 43, height: 14 }, rectangular: false };

  assert.deepEqual(calibrationFromCell({ x: 100, y: 32 }, { x: 140, y: 112 }, pixels, gridSize, previous, screenSize), expected);
  assert.deepEqual(calibrationFromCell({ x: 180, y: 192 }, { x: 140, y: 112 }, pixels, gridSize, previous, screenSize), expected);
  assert.deepEqual(calibrationFromCell({ x: 140, y: 32 }, { x: 100, y: 112 }, pixels, gridSize, previous, screenSize), expected);
});

test('cell fitting preserves proportions and recognizes when a rectangular print was corrected', () => {
  const image = { width: 344, height: 240 };
  const original = { x: 0, y: 0, width: 86, height: 60 };
  const first = { x: 50, y: 60 };
  const second = { x: 100, y: 120 };

  const uncorrected = calibrationFromCell(first, second, image, gridSize, original, { width: 688, height: 480 });
  assert.deepEqual(uncorrected, { calibration: { x: 0, y: -1, width: 34.4, height: 24 }, rectangular: true });

  const corrected = { ...original, height: 50 };
  const correctedScreen = { width: 688, height: 400 };
  const expected = { calibration: { x: 0, y: 0, width: 34.4, height: 20 }, rectangular: false };
  assert.deepEqual(calibrationFromCell(first, second, image, gridSize, corrected, correctedScreen), expected);
  assert.deepEqual(calibrationFromCell({ x: 150, y: 180 }, second, image, gridSize, corrected, correctedScreen), expected);
});

test('cell fitting detects rectangularity within screen pointing precision', () => {
  const previous = { x: 0, y: 0, ...pixels };
  const first = { x: 100, y: 72 };
  const second = { x: 140, y: 114 };

  assert.equal(calibrationFromCell(first, second, pixels, gridSize, previous, pixels).rectangular, false);
  assert.equal(calibrationFromCell(first, second, pixels, gridSize, previous, { width: 1032, height: 672 }).rectangular, true);
});

test('cell fitting rejects invalid corners and an unrepresentable scale', () => {
  const first = { x: 100, y: 72 };
  const screenSize = { width: 450, height: 300 };

  assert.equal(calibrationFromCell(first, { x: 100, y: 92 }, pixels, gridSize, originalCalibration, screenSize), null);
  assert.equal(calibrationFromCell(first, { x: 102, y: 92 }, pixels, gridSize, originalCalibration, screenSize), null);
  assert.equal(calibrationFromCell(first, { x: 140, y: 74 }, pixels, gridSize, originalCalibration, screenSize), null);
  assert.equal(calibrationFromCell(first, { x: -1, y: 92 }, pixels, gridSize, originalCalibration, screenSize), null);
  const magnifiedScreen = { width: 450000, height: 300000 };
  assert.equal(calibrationFromCell(first, { x: 100.01, y: 92 }, pixels, gridSize, originalCalibration, magnifiedScreen), null);
});

test('scene bounds include all image edges and never discard earlier coordinates', () => {
  const expanded = { minX: -8.5, minY: -10.25, maxX: 91.5, maxY: 69.75 };

  assert.deepEqual(expandBounds(originalBounds, { x: -8.5, y: -10.25, width: 100, height: 80 }), expanded);
  assert.deepEqual(expandBounds(expanded, originalCalibration), expanded);
});
