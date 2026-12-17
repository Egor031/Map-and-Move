import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';

// Scene positions and dimensions are in feet.
export type Position = { x: number; y: number };
export type Calibration = Position & { width: number; height: number };
export type Token = Position & { id: string; name: string };
export type Scene = {
  id: string;
  name: string;
  backgroundUrl: string;
  backgroundRevision: string;
  width: number;
  height: number;
  gridSize: number;
  calibration: Calibration;
  tokens: Token[];
};

type Drag = {
  pointerId: number;
  token: Token;
  clientX: number;
  clientY: number;
};

function dragPosition(event: PointerEvent<HTMLDivElement>, drag: Drag, scene: Scene): Position {
  const { width, height } = event.currentTarget.getBoundingClientRect();
  const { x, y } = drag.token;
  if (width === 0 || height === 0) {
    return { x, y };
  }

  return {
    x: Math.max(0, Math.min(scene.width, x + (event.clientX - drag.clientX) * scene.width / width)),
    y: Math.max(0, Math.min(scene.height, y + (event.clientY - drag.clientY) * scene.height / height)),
  };
}

function SceneArtwork({ scene, onImageLoad }: {
  scene: Scene;
  onImageLoad?: (width: number, height: number) => void;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const { x, y, width, height } = scene.calibration;

  return (
    <div className="scene-artwork">
      {!unavailable && (
        <img
          className="scene-image"
          src={scene.backgroundUrl}
          alt={`Карта сцены «${scene.name}»`}
          draggable={false}
          style={{
            left: `${x / scene.width * 100}%`,
            top: `${y / scene.height * 100}%`,
            width: `${width / scene.width * 100}%`,
            height: `${height / scene.height * 100}%`,
          }}
          onLoad={({ currentTarget: image }) => onImageLoad?.(image.naturalWidth, image.naturalHeight)}
          onError={() => setUnavailable(true)}
        />
      )}
      <div
        className="scene-grid"
        aria-hidden="true"
        style={{ backgroundSize: `${scene.gridSize / scene.width * 100}% ${scene.gridSize / scene.height * 100}%` }}
      />
      {unavailable && <p className="map-message scene-image-error" role="alert">Не удалось загрузить фон сцены</p>}
    </div>
  );
}

export function SceneMap({ scene, tokenId, busy, onMove, onImageLoad }: {
  scene: Scene;
  tokenId?: string;
  busy?: boolean;
  onMove?: (tokenId: string, position: Position) => void;
  onImageLoad?: (width: number, height: number) => void;
}) {
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Position | null>(null);

  function startDrag(event: PointerEvent<HTMLSpanElement>, token: Token) {
    if (busy || token.id !== tokenId || drag.current || event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      token,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    setPreview(token);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) {
      setPreview(dragPosition(event, drag.current, scene));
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
    const position = dragPosition(event, active, scene);
    if (position.x !== active.token.x || position.y !== active.token.y) {
      onMove?.(active.token.id, position);
    }
  }

  return (
    <div
      className="scene-frame"
      style={{ '--map-ratio': scene.width / scene.height } as CSSProperties}
      onPointerMove={moveDrag}
      onPointerUp={finishDrag}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
    >
      <SceneArtwork key={scene.backgroundUrl} scene={scene} onImageLoad={onImageLoad} />
      {scene.tokens.map((token) => {
        const owned = token.id === tokenId;
        const { x, y } = owned && preview ? preview : token;
        return (
          <span
            key={token.id}
            className={owned ? 'scene-token own-token' : 'scene-token'}
            data-draggable={owned && !busy}
            style={{ left: `${x / scene.width * 100}%`, top: `${y / scene.height * 100}%` }}
            onPointerDown={(event) => startDrag(event, token)}
          >
            {token.name}
          </span>
        );
      })}
    </div>
  );
}
