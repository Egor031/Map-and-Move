import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import {
  cellCorners, type Bounds, type Calibration, type GridTransform, type Position, type ResizeHandle, type SelectedCell,
} from '../../shared/scene-geometry.js';
import { BarrierStroke, ItemMarker, sceneViewBox, type BarrierArtwork, type ItemArtwork } from './scene-markings';

export type { Calibration, Position } from '../../shared/scene-geometry.js';
export type Token = Position & { id: string; name: string };
export type Scene = {
  id: string;
  name: string;
  backgroundUrl: string;
  backgroundRevision: string;
  bounds: Bounds;
  gridSize: number;
  calibration: Calibration;
  selectedCell?: SelectedCell;
  gridReset?: GridTransform;
  backgroundReset?: Calibration;
  tokens: Token[];
  barrierArtwork: BarrierArtwork[];
  itemArtwork: ItemArtwork[];
};

type Drag = {
  pointerId: number;
  token: Token;
  clientX: number;
  clientY: number;
  offset: Position;
};

export type BackgroundInteraction = {
  selection?: {
    onPointerDown: (event: PointerEvent<HTMLImageElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLImageElement>) => void;
    onPointerLeave: () => void;
  };
  grid?: {
    onPointerDown: (event: PointerEvent<HTMLSpanElement>, handle: ResizeHandle, imageRect: DOMRect) => void;
    onPointerMove: (event: PointerEvent<HTMLSpanElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLSpanElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLSpanElement>) => void;
  };
  resize?: {
    onPointerDown: (event: PointerEvent<HTMLSpanElement>, handle: ResizeHandle, position: Position) => void;
    onPointerMove: (event: PointerEvent<HTMLSpanElement>, position: Position) => void;
    onPointerUp: (event: PointerEvent<HTMLSpanElement>, position: Position) => void;
    onPointerCancel: (event: PointerEvent<HTMLSpanElement>) => void;
  };
};

export type GridPreview = {
  first?: Position;
  cell?: SelectedCell;
  adjusting: boolean;
};

const resizeHandles = [
  { x: -1, y: -1, name: 'nw' }, { x: 0, y: -1, name: 'n' }, { x: 1, y: -1, name: 'ne' },
  { x: -1, y: 0, name: 'w' }, { x: 1, y: 0, name: 'e' },
  { x: -1, y: 1, name: 'sw' }, { x: 0, y: 1, name: 's' }, { x: 1, y: 1, name: 'se' },
] as const;
const gridHandles = [
  { x: -1, y: -1, name: 'nw' }, { x: 1, y: -1, name: 'ne' },
  { x: -1, y: 1, name: 'sw' }, { x: 1, y: 1, name: 'se' },
  { x: 0, y: 0, name: 'center' },
] as const;

export function pointerPosition(event: { clientX: number; clientY: number }, frame: Element, bounds: Bounds): Position | undefined {
  const { left, top, width, height } = frame.getBoundingClientRect();
  if (width === 0 || height === 0) return undefined;

  return {
    x: bounds.minX + (event.clientX - left) * (bounds.maxX - bounds.minX) / width,
    y: bounds.minY + (event.clientY - top) * (bounds.maxY - bounds.minY) / height,
  };
}

function dragPosition(event: PointerEvent<HTMLDivElement>, drag: Drag, bounds: Bounds): Position {
  if (event.clientX === drag.clientX && event.clientY === drag.clientY) return drag.token;
  const pointer = pointerPosition(event, event.currentTarget, bounds);
  if (!pointer) return drag.token;

  return {
    x: Math.max(bounds.minX, Math.min(bounds.maxX, pointer.x + drag.offset.x)),
    y: Math.max(bounds.minY, Math.min(bounds.maxY, pointer.y + drag.offset.y)),
  };
}

function SceneArtwork({ scene, onImageLoad, onImageError, interaction, gridPreview }: {
  scene: Scene;
  onImageLoad?: (width: number, height: number) => void;
  onImageError?: () => void;
  interaction?: BackgroundInteraction;
  gridPreview?: GridPreview;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const { x, y, width, height } = scene.calibration;
  const { minX, minY, maxX, maxY } = scene.bounds;
  const sceneWidth = maxX - minX;
  const sceneHeight = maxY - minY;
  const step = scene.gridSize;
  const gridWidth = step / sceneWidth * 100;
  const gridX = ((-minX % step) / sceneWidth) * 100;
  const gridY = ((-minY % step) / sceneWidth) * 100;
  const { cell } = gridPreview ?? {};
  const corners = cell && cellCorners(cell, step);
  const imagePosition = {
    left: `${(x - minX) / sceneWidth * 100}%`,
    top: `${(y - minY) / sceneHeight * 100}%`,
    width: `${width / sceneWidth * 100}%`,
    height: `${height / sceneHeight * 100}%`,
  };

  return (
    <div className="scene-artwork">
      {!unavailable && (
        <img
          ref={image}
          className="scene-image"
          src={scene.backgroundUrl}
          alt={`Карта сцены «${scene.name}»`}
          draggable={false}
          data-selecting={interaction?.selection ? true : undefined}
          style={imagePosition}
          onPointerDown={interaction?.selection?.onPointerDown}
          onPointerMove={interaction?.selection?.onPointerMove}
          onPointerLeave={interaction?.selection?.onPointerLeave}
          onLoad={({ currentTarget: image }) => onImageLoad?.(image.naturalWidth, image.naturalHeight)}
          onError={() => {
            setUnavailable(true);
            onImageError?.();
          }}
        />
      )}
      <div
        className="scene-grid"
        aria-hidden="true"
        style={{
          backgroundSize: `${gridWidth}cqw ${gridWidth}cqw`,
          backgroundPosition: `${gridX}cqw ${gridY}cqw`,
        }}
      />
      {cell && (
        <div
          className="calibration-cell"
          data-label-bottom={cell.y > minY + sceneHeight / 2}
          data-label-end={cell.x > minX + sceneWidth / 2}
          style={{
            left: `${(cell.x - minX) / sceneWidth * 100}%`,
            top: `${(cell.y - minY) / sceneHeight * 100}%`,
            width: `${gridWidth}cqw`,
            height: `${gridWidth}cqw`,
          }}
        >
          <span>1 клетка · {scene.gridSize} × {scene.gridSize} футов</span>
        </div>
      )}
      {!gridPreview?.adjusting && (['first', 'second'] as const).map((corner) => {
        const point = corners?.[corner] ?? (corner === 'first' ? gridPreview?.first : undefined);
        if (!point) return null;

        return (
          <span
            key={corner}
            className="calibration-corner"
            data-corner={corner}
            aria-hidden="true"
            style={{
              left: `${(point.x - minX) / sceneWidth * 100}%`,
              top: `${(point.y - minY) / sceneHeight * 100}%`,
            }}
          />
        );
      })}
      {!unavailable && interaction?.resize && (
        <div className="background-frame" style={imagePosition} aria-hidden="true">
          {resizeHandles.map((handle) => (
            <span
              key={handle.name}
              className="background-handle"
              data-resize-handle={handle.name}
              style={{
                left: `${(handle.x + 1) * 50}%`,
                top: `${(handle.y + 1) * 50}%`,
                transform: `translate(${-50 + handle.x * 58}%, ${-50 + handle.y * 58}%)`,
              }}
              onPointerDown={(event) => {
                const frame = event.currentTarget.closest<HTMLDivElement>('.scene-frame');
                const position = frame && pointerPosition(event, frame, scene.bounds);
                if (position) interaction.resize?.onPointerDown(event, handle, position);
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const frame = event.currentTarget.closest<HTMLDivElement>('.scene-frame');
                const position = frame && pointerPosition(event, frame, scene.bounds);
                if (position) interaction.resize?.onPointerMove(event, position);
              }}
              onPointerUp={(event) => {
                const frame = event.currentTarget.closest<HTMLDivElement>('.scene-frame');
                const position = frame && pointerPosition(event, frame, scene.bounds);
                if (position) interaction.resize?.onPointerUp(event, position);
              }}
              onPointerCancel={interaction.resize?.onPointerCancel}
              onLostPointerCapture={interaction.resize?.onPointerCancel}
            />
          ))}
        </div>
      )}
      {cell && gridPreview?.adjusting && gridHandles.map((handle) => (
        <span
          key={handle.name}
          className="calibration-handle"
          data-grid-handle={handle.name}
          data-draggable={interaction?.grid ? true : undefined}
          aria-hidden="true"
          style={{
            left: `${(cell.x + (handle.x + 1) * step / 2 - minX) / sceneWidth * 100}%`,
            top: `${(cell.y + (handle.y + 1) * step / 2 - minY) / sceneHeight * 100}%`,
          }}
          onPointerDown={(event) => {
            const rect = image.current?.getBoundingClientRect();
            if (rect?.width && rect.height) interaction?.grid?.onPointerDown(event, handle, rect);
          }}
          onPointerMove={interaction?.grid?.onPointerMove}
          onPointerUp={interaction?.grid?.onPointerUp}
          onPointerCancel={interaction?.grid?.onPointerCancel}
          onLostPointerCapture={interaction?.grid?.onPointerCancel}
        />
      ))}
      {unavailable && <p className="map-message scene-image-error" role="alert">Не удалось загрузить фон сцены</p>}
    </div>
  );
}

export function SceneMap({
  scene, tokenId, moveAny, busy, onMove, onImageLoad, onImageError,
  backgroundInteraction, gridPreview, frameStyle, frameRef, markupLayer,
}: {
  scene: Scene;
  tokenId?: string;
  moveAny?: boolean;
  busy?: boolean;
  onMove?: (tokenId: string, position: Position) => void;
  onImageLoad?: (width: number, height: number) => void;
  onImageError?: () => void;
  backgroundInteraction?: BackgroundInteraction;
  gridPreview?: GridPreview;
  frameStyle?: CSSProperties;
  frameRef?: RefObject<HTMLDivElement | null>;
  markupLayer?: ReactNode;
}) {
  const localFrame = useRef<HTMLDivElement>(null);
  const frame = frameRef ?? localFrame;
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<(Position & { tokenId: string }) | null>(null);
  const { minX, minY, maxX, maxY } = scene.bounds;
  const width = maxX - minX;
  const height = maxY - minY;

  function startDrag(event: PointerEvent<HTMLSpanElement>, token: Token) {
    if (busy || (!moveAny && token.id !== tokenId) || drag.current || event.button !== 0 || !frame.current) {
      return;
    }

    const pointer = pointerPosition(event, frame.current, scene.bounds);
    if (!pointer) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      token,
      clientX: event.clientX,
      clientY: event.clientY,
      offset: { x: token.x - pointer.x, y: token.y - pointer.y },
    };
    setPreview({ ...token, tokenId: token.id });
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (active?.pointerId === event.pointerId) {
      setPreview({ ...dragPosition(event, active, scene.bounds), tokenId: active.token.id });
    }
  }

  function cancelDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) {
      drag.current = null;
      setPreview(null);
    }
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (active?.pointerId !== event.pointerId) {
      return;
    }

    cancelDrag(event);
    const position = dragPosition(event, active, scene.bounds);
    if (position.x !== active.token.x || position.y !== active.token.y) {
      onMove?.(active.token.id, position);
    }
  }

  return (
    <div
      ref={frame}
      className="scene-frame"
      data-editing={backgroundInteraction ? true : undefined}
      style={{ '--map-ratio': width / height, ...frameStyle } as CSSProperties}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
    >
      <SceneArtwork
        key={scene.backgroundUrl}
        scene={scene}
        onImageLoad={onImageLoad}
        onImageError={onImageError}
        interaction={backgroundInteraction}
        gridPreview={gridPreview}
      />
      {markupLayer ?? (
        <>
          {scene.barrierArtwork.length > 0 && (
            <svg
              className="scene-markings"
              data-ignore-context={tokenId ? true : undefined}
              viewBox={sceneViewBox(scene.bounds)}
              aria-hidden="true"
              onContextMenu={tokenId ? (event) => event.preventDefault() : undefined}
            >
              {scene.barrierArtwork.map((barrier, index) => <BarrierStroke key={index} {...barrier} />)}
            </svg>
          )}
          {scene.itemArtwork.map((item, index) => <ItemMarker key={index} item={item} bounds={scene.bounds} />)}
        </>
      )}
      {scene.tokens.map((token) => {
        const owned = token.id === tokenId;
        const { x, y } = preview?.tokenId === token.id ? preview : token;
        return (
          <span
            key={token.id}
            className={owned ? 'scene-token own-token' : 'scene-token'}
            data-draggable={(owned || moveAny) && !busy}
            style={{ left: `${(x - minX) / width * 100}%`, top: `${(y - minY) / height * 100}%` }}
            onPointerDown={(event) => startDrag(event, token)}
          >
            {token.name}
          </span>
        );
      })}
    </div>
  );
}
