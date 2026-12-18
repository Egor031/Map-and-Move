export const maximumOffset = 10000;
export const minimumSize = 0.1;
export const maximumSize = 10000;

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

export function initialCalibration(saved, image) {
  const scale = Math.min(saved.width / image.width, saved.height / image.height);
  const feetPerPixel = Math.max(scale, minimumSize / Math.min(image.width, image.height));
  return {
    x: saved.x,
    y: saved.y,
    width: Math.min(maximumSize, Math.max(minimumSize, image.width * feetPerPixel)),
    height: Math.min(maximumSize, Math.max(minimumSize, image.height * feetPerPixel)),
  };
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

function resizeAxis(start, size, direction, delta) {
  if (direction === 0 || delta === 0) return { start, size };

  if (direction === 1) {
    return { start, size: Math.max(minimumSize, Math.min(maximumSize, size + delta)) };
  }

  const end = start + size;
  const min = Math.max(minimumSize, end - maximumOffset);
  const max = Math.min(maximumSize, end + maximumOffset);
  const resized = Math.max(min, Math.min(max, size - delta));
  if (resized === size) return { start, size };
  return { start: Math.max(-maximumOffset, Math.min(maximumOffset, end - resized)), size: resized };
}

export function resizeCalibration(calibration, handle, delta) {
  const horizontal = resizeAxis(calibration.x, calibration.width, handle.x, delta.x);
  const vertical = resizeAxis(calibration.y, calibration.height, handle.y, delta.y);
  return { x: horizontal.start, y: vertical.start, width: horizontal.size, height: vertical.size };
}
