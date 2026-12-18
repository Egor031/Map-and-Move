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

function nearestStart(corner, feetPerPixel, gridSize, previousStart) {
  const cornerFeet = corner * feetPerPixel;
  // The scene origin can coincide with any grid line at this spacing.
  const start = -(cornerFeet + Math.round((-previousStart - cornerFeet) / gridSize) * gridSize);
  return start === 0 ? 0 : start;
}

export function calibrationFromCell(first, second, pixels, gridSize, previous, screenSize) {
  if (!isOnImage(first, pixels) || !isOnImage(second, pixels)) return null;

  const stepX = Math.abs(first.x - second.x);
  const stepY = Math.abs(first.y - second.y);
  const screenStepX = stepX * screenSize.width / pixels.width;
  const screenStepY = stepY * screenSize.height / pixels.height;
  // One CSS pixel of pointing error at each end of each axis can add up to four pixels.
  const pointingTolerance = 4;
  if (screenStepX <= pointingTolerance || screenStepY <= pointingTolerance) return null;

  const feetPerPixelX = gridSize / stepX;
  const scale = feetPerPixelX / (previous.width / pixels.width);
  const width = pixels.width * feetPerPixelX;
  const height = previous.height * scale;
  const x = nearestStart(Math.min(first.x, second.x), feetPerPixelX, gridSize, previous.x);
  const y = nearestStart(Math.min(first.y, second.y), height / pixels.height, gridSize, previous.y);
  const calibration = { x, y, width, height };
  const rectangular = Math.abs(screenStepX - screenStepY) > pointingTolerance;
  return isValidCalibration(calibration) ? { calibration, rectangular } : null;
}
