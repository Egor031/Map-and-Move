import type { BarrierKind } from '../../shared/scene-markup.js';
import type { Bounds, Position } from '../../shared/scene-geometry.js';

export type BarrierArtwork = { start: Position; end: Position; kind: BarrierKind };
export type ItemArtwork = Position & { name: string };

export function sceneViewBox({ minX, minY, maxX, maxY }: Bounds) {
  return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
}

export function BarrierStroke({ start, end, kind }: BarrierArtwork) {
  const coordinates = { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  return (
    <g className="scene-barrier" data-kind={kind}>
      <line className="barrier-outline" {...coordinates} />
      <line className="barrier-core" {...coordinates} />
    </g>
  );
}

export function ItemMarker({ item, bounds }: { item: ItemArtwork; bounds: Bounds }) {
  const { minX, minY, maxX, maxY } = bounds;
  return (
    <span
      className="scene-item"
      style={{ left: `${(item.x - minX) / (maxX - minX) * 100}%`, top: `${(item.y - minY) / (maxY - minY) * 100}%` }}
    >
      {item.name}
    </span>
  );
}
