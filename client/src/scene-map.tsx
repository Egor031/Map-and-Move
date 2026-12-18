import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Bounds, Calibration, Position } from '../../shared/scene-geometry.js';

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
  tokens: Token[];
};

type Drag = {
  pointerId: number;
  token: Token;
  clientX: number;
  clientY: number;
  offset: Position;
};

export type BackgroundInteraction = {
  aligning: boolean;
  corner?: Position;
  onPointerDown: (event: PointerEvent<HTMLImageElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLImageElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLImageElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLImageElement>) => void;
};

function pointerPosition(event: PointerEvent, frame: HTMLDivElement, bounds: Bounds): Position | undefined {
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

function SceneArtwork({ scene, onImageLoad, interaction }: {
  scene: Scene;
  onImageLoad?: (width: number, height: number) => void;
  interaction?: BackgroundInteraction;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const { x, y, width, height } = scene.calibration;
  const { minX, minY, maxX, maxY } = scene.bounds;
  const sceneWidth = maxX - minX;
  const sceneHeight = maxY - minY;
  const gridWidth = scene.gridSize / sceneWidth * 100;
  const gridX = -(minX % scene.gridSize) / sceneWidth * 100;
  const gridY = -(minY % scene.gridSize) / sceneWidth * 100;
  const corner = interaction?.corner;

  return (
    <div className="scene-artwork">
      {!unavailable && (
        <img
          className="scene-image"
          src={scene.backgroundUrl}
          alt={`Карта сцены «${scene.name}»`}
          draggable={false}
          data-interaction={interaction ? (interaction.aligning ? 'align' : 'drag') : undefined}
          style={{
            left: `${(x - minX) / sceneWidth * 100}%`,
            top: `${(y - minY) / sceneHeight * 100}%`,
            width: `${width / sceneWidth * 100}%`,
            height: `${height / sceneHeight * 100}%`,
          }}
          onPointerDown={interaction?.onPointerDown}
          onPointerMove={interaction?.onPointerMove}
          onPointerUp={interaction?.onPointerUp}
          onPointerCancel={interaction?.onPointerCancel}
          onLostPointerCapture={interaction?.onPointerCancel}
          onLoad={({ currentTarget: image }) => onImageLoad?.(image.naturalWidth, image.naturalHeight)}
          onError={() => setUnavailable(true)}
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
      {corner && (
        <span
          className="calibration-corner"
          aria-hidden="true"
          style={{
            left: `${(x + corner.x * width - minX) / sceneWidth * 100}%`,
            top: `${(y + corner.y * height - minY) / sceneHeight * 100}%`,
          }}
        />
      )}
      {unavailable && <p className="map-message scene-image-error" role="alert">Не удалось загрузить фон сцены</p>}
    </div>
  );
}

export function SceneMap({ scene, tokenId, busy, onMove, onImageLoad, backgroundInteraction }: {
  scene: Scene;
  tokenId?: string;
  busy?: boolean;
  onMove?: (tokenId: string, position: Position) => void;
  onImageLoad?: (width: number, height: number) => void;
  backgroundInteraction?: BackgroundInteraction;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Position | null>(null);
  const { minX, minY, maxX, maxY } = scene.bounds;
  const width = maxX - minX;
  const height = maxY - minY;

  function startDrag(event: PointerEvent<HTMLSpanElement>, token: Token) {
    if (busy || token.id !== tokenId || drag.current || event.button !== 0 || !frame.current) {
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
    setPreview(token);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) {
      setPreview(dragPosition(event, drag.current, scene.bounds));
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
      style={{ '--map-ratio': width / height } as CSSProperties}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
    >
      <SceneArtwork
        key={scene.backgroundUrl}
        scene={scene}
        onImageLoad={onImageLoad}
        interaction={backgroundInteraction}
      />
      {scene.tokens.map((token) => {
        const owned = token.id === tokenId;
        const { x, y } = owned && preview ? preview : token;
        return (
          <span
            key={token.id}
            className={owned ? 'scene-token own-token' : 'scene-token'}
            data-draggable={owned && !busy}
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
