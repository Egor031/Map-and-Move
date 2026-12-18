export type Position = { x: number; y: number };
export type Size = { width: number; height: number };
export type Calibration = Position & Size;
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

export const maximumOffset: number;
export const minimumSize: number;
export const maximumSize: number;

export function isValidCalibration(calibration: Calibration): boolean;
export function expandBounds(bounds: Bounds, calibration: Calibration): Bounds;
export function calibrationFromCell(
  first: Position,
  second: Position,
  pixels: Size,
  gridSize: number,
  previous: Calibration,
  screenSize: Size,
): { calibration: Calibration; rectangular: boolean } | null;
