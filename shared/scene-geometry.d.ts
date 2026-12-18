export type Position = { x: number; y: number };
export type Size = { width: number; height: number };
export type Calibration = Position & Size;
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export type CellAlignment = { first: Position; second: Position };
export type SelectedCell = Position & { firstIsRight: boolean; firstIsBottom: boolean };
export type ResizeHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

export const maximumOffset: number;
export const minimumSize: number;
export const maximumSize: number;

export function isValidCalibration(calibration: Calibration): boolean;
export function expandBounds(bounds: Bounds, calibration: Calibration): Bounds;
export function initialCalibration(saved: Calibration, image: Size): Calibration;
export function isValidCellAlignment(alignment: CellAlignment, pixels: Size): boolean;
export function selectedCellFromAlignment(
  alignment: CellAlignment, calibration: Calibration, pixels: Size, gridSize: number, fixedCorner?: Position,
): SelectedCell;
export function cellCorners(cell: SelectedCell, gridSize: number): CellAlignment;
export function calibrationFromCell(
  first: Position,
  second: Position,
  pixels: Size,
  gridSize: number,
  reference: Calibration,
  correctProportions: boolean,
): Calibration | null;
export function fitCalibration(
  alignment: CellAlignment,
  pixels: Size,
  gridSize: number,
  reference: Calibration,
  fixedCorner?: Position,
): Calibration | null;
export function resizeCalibration(calibration: Calibration, handle: ResizeHandle, delta: Position): Calibration;
