export const maximumOffset = 10000;
export const minimumSize = 0.1;
export const maximumSize = 10000;
export const initialGrid = { x: 0, y: 0, scale: 1 };

export function isValidCalibration({ x, y, width, height }) {
  return Number.isFinite(x) && Math.abs(x) <= maximumOffset
    && Number.isFinite(y) && Math.abs(y) <= maximumOffset
    && Number.isFinite(width) && width >= minimumSize && width <= maximumSize
    && Number.isFinite(height) && height >= minimumSize && height <= maximumSize;
}

export function expandBounds(bounds, { x, y, width, height }) {
  return {
    minX: Math.min(bounds.minX, x),
    minY: Math.min(bounds.minY, y),
    maxX: Math.max(bounds.maxX, x + width),
    maxY: Math.max(bounds.maxY, y + height),
  };
}

export function initialCalibration(saved, image, min = minimumSize, max = maximumSize) {
  const scale = Math.min(saved.width / image.width, saved.height / image.height);
  const feetPerPixel = Math.max(scale, min / Math.min(image.width, image.height));
  return {
    x: saved.x,
    y: saved.y,
    width: Math.min(max, Math.max(min, image.width * feetPerPixel)),
    height: Math.min(max, Math.max(min, image.height * feetPerPixel)),
  };
}

export function transformCalibration(calibration, { x, y, scale }) {
  return roundCalibrationLimits({
    x: x + calibration.x * scale,
    y: y + calibration.y * scale,
    width: calibration.width * scale,
    height: calibration.height * scale,
  });
}

export function calibrationInInitialGrid(calibration, { x, y, scale }) {
  return roundCalibrationLimits({
    x: (calibration.x - x) / scale,
    y: (calibration.y - y) / scale,
    width: calibration.width / scale,
    height: calibration.height / scale,
  });
}

function roundLimit(value, min, max) {
  // Keep the result of a transform at the existing limit despite floating-point roundoff.
  if (value < min && min - value <= 4 * Number.EPSILON * Math.abs(min)) return min;
  if (value > max && value - max <= 4 * Number.EPSILON * Math.abs(max)) return max;
  return value;
}

function roundCalibrationLimits({ x, y, width, height }) {
  return {
    x: roundLimit(x, -maximumOffset, maximumOffset),
    y: roundLimit(y, -maximumOffset, maximumOffset),
    width: roundLimit(width, minimumSize, maximumSize),
    height: roundLimit(height, minimumSize, maximumSize),
  };
}

export function gridAfterFit(grid, current, fitted) {
  const scale = fitted.width / current.width;
  return {
    x: fitted.x + (grid.x - current.x) * scale,
    y: fitted.y + (grid.y - current.y) * scale,
    scale: grid.scale * scale,
  };
}

export function isValidEditorGeometry(calibration, grid, backgroundReset) {
  return grid.scale > 0 && isValidCalibration(calibration)
    && isValidCalibration(calibrationInInitialGrid(calibration, grid))
    && (backgroundReset === undefined || (
      isValidCalibration(backgroundReset) && isValidCalibration(transformCalibration(backgroundReset, grid))
    ));
}

function commonSizeRange({ scale }) {
  return {
    min: minimumSize * Math.max(1, scale),
    max: maximumSize * Math.min(1, scale),
  };
}

export function placeBackground(saved, image, grid) {
  const { min, max } = commonSizeRange(grid);
  return initialCalibration(saved, image, min, max);
}

export function resetBackgroundCalibration(calibration, image, grid, backgroundReset) {
  const { min, max } = commonSizeRange(grid);
  return backgroundReset ? transformCalibration(backgroundReset, grid) : {
    ...calibration,
    height: Math.max(min, Math.min(max, calibration.width * image.height / image.width)),
  };
}

export function gridDragTransform(cell, gridSize, handle, delta) {
  if (handle.x === 0 && handle.y === 0) return { x: -delta.x, y: -delta.y, scale: 1 };

  // Project the pointer movement onto the diagonal of the square.
  const size = gridSize + (handle.x * delta.x + handle.y * delta.y) / 2;
  if (size <= 0) return null;
  const scale = gridSize / size;
  const anchorX = cell.x + (handle.x < 0 ? gridSize : 0);
  const anchorY = cell.y + (handle.y < 0 ? gridSize : 0);
  return { x: anchorX * (1 - scale), y: anchorY * (1 - scale), scale };
}

function isOnImage({ x, y }, { width, height }) {
  return Number.isFinite(x) && x >= 0 && x <= width && Number.isFinite(y) && y >= 0 && y <= height;
}

export function isValidCellAlignment(alignment, pixels) {
  const { first, second } = alignment ?? {};
  return first != null && second != null && isOnImage(first, pixels) && isOnImage(second, pixels)
    && first.x !== second.x && first.y !== second.y;
}

export function selectedCellFromAlignment({ first, second }, calibration, pixels, gridSize, fixedCorner) {
  const left = Math.min(first.x, second.x);
  const top = Math.min(first.y, second.y);
  const { x, y } = fixedCorner ?? { x: left, y: top };
  const gridX = Math.round((calibration.x + x * calibration.width / pixels.width) / gridSize);
  const gridY = Math.round((calibration.y + y * calibration.height / pixels.height) / gridSize);
  return {
    x: (gridX - (x > left ? 1 : 0)) * gridSize || 0,
    y: (gridY - (y > top ? 1 : 0)) * gridSize || 0,
    firstIsRight: first.x > second.x,
    firstIsBottom: first.y > second.y,
  };
}

export function cellCorners({ x, y, firstIsRight, firstIsBottom }, gridSize) {
  return {
    first: { x: firstIsRight ? x + gridSize : x, y: firstIsBottom ? y + gridSize : y },
    second: { x: firstIsRight ? x : x + gridSize, y: firstIsBottom ? y : y + gridSize },
  };
}

function nearestStart(corner, feetPerPixel, gridSize, previousStart) {
  const cornerFeet = corner * feetPerPixel;
  // The scene origin can coincide with any grid line at this spacing.
  const start = -(cornerFeet + Math.round((-previousStart - cornerFeet) / gridSize) * gridSize);
  return start === 0 ? 0 : start;
}

export function calibrationFromCell(first, second, pixels, gridSize, reference, correctProportions) {
  if (!isOnImage(first, pixels) || !isOnImage(second, pixels)) return null;

  const stepX = Math.abs(first.x - second.x);
  const stepY = Math.abs(first.y - second.y);
  if (stepX === 0 || stepY === 0) return null;

  const feetPerPixelX = gridSize / stepX;
  const horizontal = {
    x: nearestStart(Math.min(first.x, second.x), feetPerPixelX, gridSize, reference.x),
    width: pixels.width * feetPerPixelX,
  };
  const top = Math.min(first.y, second.y);
  const uncorrectedHeight = reference.height * (horizontal.width / reference.width);
  const correctedScale = gridSize / stepY;
  const uncorrected = {
    ...horizontal,
    y: nearestStart(top, uncorrectedHeight / pixels.height, gridSize, reference.y),
    height: uncorrectedHeight,
  };
  const corrected = {
    ...horizontal,
    y: nearestStart(top, correctedScale, gridSize, reference.y),
    height: pixels.height * correctedScale,
  };
  // Every saved pair must support switching the correction off and back on.
  if (!isValidCalibration(uncorrected) || !isValidCalibration(corrected)) return null;
  return correctProportions ? corrected : uncorrected;
}

export function fitCalibration(alignment, pixels, gridSize, reference, fixedCorner) {
  if (!isValidCellAlignment(alignment, pixels)) return null;

  const { first, second } = alignment;
  const feetPerPixelX = gridSize / Math.abs(first.x - second.x);
  const width = pixels.width * feetPerPixelX;
  const height = reference.height * (width / reference.width);
  const calibration = {
    x: nearestStart(fixedCorner?.x ?? Math.min(first.x, second.x), feetPerPixelX, gridSize, reference.x),
    y: nearestStart(fixedCorner?.y ?? Math.min(first.y, second.y), height / pixels.height, gridSize, reference.y),
    width,
    height,
  };
  return isValidCalibration(calibration) ? calibration : null;
}

function resizeAxis(start, size, direction, delta, minimum, maximum, minStart, maxStart) {
  if (direction === 0 || delta === 0) return { start, size };

  if (direction === 1) {
    return { start, size: Math.max(minimum, Math.min(maximum, size + delta)) };
  }

  const end = start + size;
  const min = Math.max(minimum, end - maxStart);
  const max = Math.min(maximum, end - minStart);
  const resized = Math.max(min, Math.min(max, size - delta));
  if (resized === size) return { start, size };
  return { start: Math.max(minStart, Math.min(maxStart, end - resized)), size: resized };
}

export function resizeCalibration(calibration, handle, delta, grid = initialGrid) {
  const { min, max } = commonSizeRange(grid);
  const offset = grid.scale * maximumOffset;
  const horizontal = resizeAxis(
    calibration.x, calibration.width, handle.x, delta.x, min, max,
    Math.max(-maximumOffset, grid.x - offset), Math.min(maximumOffset, grid.x + offset),
  );
  const vertical = resizeAxis(
    calibration.y, calibration.height, handle.y, delta.y, min, max,
    Math.max(-maximumOffset, grid.y - offset), Math.min(maximumOffset, grid.y + offset),
  );
  return { x: horizontal.start, y: vertical.start, width: horizontal.size, height: vertical.size };
}
