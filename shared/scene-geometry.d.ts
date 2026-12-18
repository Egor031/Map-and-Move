export type Position = { x: number; y: number };
export type Size = { width: number; height: number };
export type Calibration = Position & Size;
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export type CellAlignmentInput = { first: Position; second: Position; correctProportions: boolean };
export type CellAlignment = CellAlignmentInput & { reference: Calibration };

export const maximumOffset: number;
export const minimumSize: number;
export const maximumSize: number;

export function isValidCalibration(calibration: Calibration): boolean;
export function expandBounds(bounds: Bounds, calibration: Calibration): Bounds;
export function initialCalibration(saved: Calibration, image: Size): Calibration;
export function calibrationFromCell(
  first: Position,
  second: Position,
  pixels: Size,
  gridSize: number,
  reference: Calibration,
  correctProportions: boolean,
): Calibration | null;
