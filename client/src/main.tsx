import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { io, type Socket } from 'socket.io-client';
import './style.css';

// Scene positions and dimensions are in feet.
type Position = { x: number; y: number };
type Token = Position & { id: string; name: string };
type Player = { id: string; name: string; connected: boolean; tokenId: string | null };
type Scene = {
  name: string;
  backgroundUrl: string;
  width: number;
  height: number;
  tokens: Token[];
};
type Snapshot = { connected: true; version: number } & (
  | { scene: Scene; players: Player[] }
  | { assignment: 'pending' }
  | { assignment: 'assigned'; tokenId: string; scene: Scene }
);
type View = { status: 'connecting' | 'offline' | 'ready'; snapshot?: Snapshot };
type Action =
  | { type: 'assign'; playerId: string; tokenId: string }
  | ({ type: 'move'; tokenId: string } & Position);
type CommandResult = { ok: true; version: number } | { ok: false; error: string };
type TableSocket = Socket<{ snapshot: (snapshot: Snapshot) => void }, {
  command: (command: Action & { id: string }, respond: (result: CommandResult) => void) => void;
}>;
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

function SceneMap({ scene, tokenId, busy, onMove }: {
  scene: Scene;
  tokenId?: string;
  busy: boolean;
  onMove: (tokenId: string, position: Position) => void;
}) {
  const [unavailable, setUnavailable] = useState(false);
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
      onMove(active.token.id, position);
    }
  }

  if (unavailable) {
    return <p className="map-message" role="alert">Не удалось загрузить фон сцены</p>;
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
      <img
        className="scene-image"
        src={scene.backgroundUrl}
        alt={`Карта сцены «${scene.name}»`}
        draggable={false}
        onError={() => setUnavailable(true)}
      />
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

function Players({ players, tokens, disabled, onAssign }: {
  players: Player[];
  tokens: Token[];
  disabled: boolean;
  onAssign: (playerId: string, tokenId: string) => void;
}) {
  const assignedIds = new Set(players.map((player) => player.tokenId));
  const hasFreeToken = tokens.some((token) => !assignedIds.has(token.id));

  return (
    <aside className="players" aria-labelledby="players-title">
      <h2 id="players-title">Игроки</h2>
      {players.length === 0 && <p>Ожидание игроков</p>}
      <ul className="player-list">
        {players.map((player) => (
          <li key={player.id}>
            <div className="player-heading">
              <span>{player.name}</span>
              <small>{player.connected ? 'В сети' : 'Не в сети'}</small>
            </div>
            {player.tokenId || hasFreeToken ? (
              <select
                aria-label={`Назначить токен игроку «${player.name}»`}
                disabled={disabled || !hasFreeToken}
                value={player.tokenId ?? ''}
                onChange={(event) => onAssign(player.id, event.currentTarget.value)}
              >
                <option value="" disabled>Назначить токен</option>
                {tokens
                  .filter((token) => token.id === player.tokenId || !assignedIds.has(token.id))
                  .map((token) => <option key={token.id} value={token.id}>{token.name}</option>)}
              </select>
            ) : (
              <p>Нет свободных токенов</p>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function App() {
  const connection = useRef<TableSocket | null>(null);
  const [view, setView] = useState<View>({ status: 'connecting' });
  const [pending, setPending] = useState<number | 'ack' | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const socket: TableSocket = io({ autoConnect: false });
    connection.current = socket;

    socket.on('snapshot', (snapshot) => {
      setView((current) => (
        snapshot.version < (current.snapshot?.version ?? 0) ? current : { status: 'ready', snapshot }
      ));
    });

    function goOffline() {
      setView((current) => ({ status: 'offline', snapshot: current.snapshot }));
      setPending(null);
      setError(undefined);
    }

    socket.on('connect_error', goOffline);
    socket.on('disconnect', goOffline);
    socket.connect();
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      connection.current = null;
    };
  }, []);

  const { status, snapshot } = view;
  const scene = snapshot && 'scene' in snapshot ? snapshot.scene : undefined;
  const master = snapshot && 'players' in snapshot ? snapshot : undefined;
  const tokenId = snapshot && 'tokenId' in snapshot ? snapshot.tokenId : undefined;
  const ownToken = scene?.tokens.find((token) => token.id === tokenId);
  const busy = pending === 'ack' || (pending !== null && pending > (snapshot?.version ?? 0));

  function send(action: Action) {
    const socket = connection.current;
    if (status !== 'ready' || !socket?.connected || busy) {
      return;
    }

    // getRandomValues is available over the player's HTTP connection.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    setPending('ack');
    setError(undefined);
    socket.timeout(5000).emit('command', { id, ...action }, (timeout, result) => {
      if (timeout) {
        setPending(null);
        if (socket.connected) {
          setError('Хост не подтвердил действие');
        }
      } else if (result.ok) {
        setPending(result.version);
      } else {
        setPending(null);
        setError(result.error);
      }
    });
  }

  return (
    <div className="tabletop">
      <header className="table-header">
        <h1>M&amp;M</h1>
        {snapshot && <p className="table-role">{master ? 'Мастер' : 'Игрок'}</p>}
        {ownToken && <p className="table-role">Ваш токен — {ownToken.name}</p>}
        {error && <p className="command-error" role="alert">{error}</p>}
        {scene && <p className="scene-name">{scene.name}</p>}
      </header>
      <div className={master ? 'table-body with-players' : 'table-body'}>
        <main className="map" aria-label="Игровая карта">
          {status === 'connecting' && (
            <p className="map-message" role="status">Подключение к хосту…</p>
          )}
          {status === 'offline' && (
            <p className="map-message" role="alert">Связь с хостом потеряна</p>
          )}
          {status === 'ready' && !scene && (
            <p className="map-message" role="status">Мастер назначает персонажа</p>
          )}
          {status === 'ready' && scene && (
            <SceneMap
              key={tokenId ?? scene.backgroundUrl}
              scene={scene}
              tokenId={tokenId}
              busy={busy}
              onMove={(tokenId, position) => send({ type: 'move', tokenId, ...position })}
            />
          )}
        </main>
        {master && (
          <Players
            players={master.players}
            tokens={master.scene.tokens}
            disabled={status !== 'ready' || busy}
            onAssign={(playerId, tokenId) => send({ type: 'assign', playerId, tokenId })}
          />
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
