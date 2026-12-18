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

function isOnImage({ x, y }, { width, height }) {
  return x >= 0 && x <= width && y >= 0 && y <= height;
}

function fitAxis(first, second, pixels, gridSize, previousStart) {
  const step = Math.abs(first - second);
  const corner = Math.min(first, second);
  const feetPerPixel = gridSize / step;
  const previousOrigin = -previousStart / feetPerPixel;
  // The scene origin can coincide with any grid line at this spacing.
  const origin = corner + Math.round((previousOrigin - corner) / step) * step;
  return { start: origin === 0 ? 0 : -origin * feetPerPixel, size: pixels * feetPerPixel };
}

export function calibrationFromCell(first, second, pixels, gridSize, previous) {
  if (!isOnImage(first, pixels) || !isOnImage(second, pixels) || first.x === second.x || first.y === second.y) {
    return null;
  }

  const horizontal = fitAxis(first.x, second.x, pixels.width, gridSize, previous.x);
  const vertical = fitAxis(first.y, second.y, pixels.height, gridSize, previous.y);
  const calibration = { x: horizontal.start, y: vertical.start, width: horizontal.size, height: vertical.size };
  return isValidCalibration(calibration) ? calibration : null;
}
