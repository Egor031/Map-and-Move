import type { Position } from './scene-geometry.js';

export type BarrierKind = 'wall' | 'transparentWall' | 'curtain' | 'door' | 'window' | 'drape';
export type BarrierProperties = { blocksMovement: boolean; blocksVision: boolean; openable: boolean };
export type Barrier = BarrierProperties & {
  id: string;
  kind: BarrierKind;
  startId: string;
  endId: string;
  hingeId?: string;
};
export type Node = Position & { id: string };
export type Area = { id: string; first: Position; second: Position };
export type SceneItem = Node & { name?: string };
export type SceneMarkup = { nodes: Node[]; barriers: Barrier[]; areas: Area[]; items: SceneItem[] };
export type Endpoint = Position & { nodeId?: string; barrierId?: string };

export const barrierDefaults: Record<BarrierKind, BarrierProperties>;

export function isOpening(kind: BarrierKind): boolean;
export function areSamePoint(first: Position, second: Position): boolean;
export function barrierAt(markup: SceneMarkup, position: Position, tolerance: number): Barrier | undefined;
export function resolveEndpoint(markup: SceneMarkup, position: Position, tolerance: number): Endpoint;
export function placeBarrier(
  markup: SceneMarkup, kind: BarrierKind, first: Endpoint, second: Endpoint, newId: () => string,
): { markup: SceneMarkup; barrierId: string } | null;
export function moveNode(markup: SceneMarkup, id: string, position: Position): SceneMarkup;
