import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io, type Socket } from 'socket.io-client';
import type { CellAlignmentInput } from '../../shared/scene-geometry.js';
import { SceneEditor } from './scene-editor';
import { SceneMap, type Calibration, type Position, type Scene, type Token } from './scene-map';
import './style.css';

type Player = { id: string; name: string; connected: boolean; tokenId: string | null };
type Snapshot = { connected: true; version: number } & (
  | { scene: Scene; players: Player[]; editingSceneId: string | null }
  | { assignment: 'pending' }
  | { assignment: 'assigned'; tokenId: string; scene: Scene }
);
type View = { status: 'connecting' | 'offline' | 'ready'; snapshot?: Snapshot };
type Action =
  | { type: 'assign'; playerId: string; tokenId: string }
  | { type: 'enter-edit' | 'exit-edit'; sceneId: string }
  | ({ type: 'move'; tokenId: string } & Position);
type CommandResult = { ok: true; version: number } | { ok: false; error: string };
type TableSocket = Socket<{ snapshot: (snapshot: Snapshot) => void }, {
  command: (command: Action & { id: string }, respond: (result: CommandResult) => void) => void;
}>;

function SceneCatalog({ scene, disabled, onEdit }: {
  scene: Scene;
  disabled: boolean;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const entry = useRef<HTMLButtonElement>(null);

  return (
    <section className="scene-catalog" aria-labelledby="catalog-title" onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        setOpen(false);
        entry.current?.focus();
      }
    }}>
      <h2 id="catalog-title">Сцены</h2>
      <button
        ref={entry}
        type="button"
        className="scene-entry"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!disabled) setOpen(true);
        }}
      >
        {scene.name}
      </button>
      {open && (
        <button type="button" className="scene-context" autoFocus disabled={disabled} onClick={() => {
          setOpen(false);
          onEdit();
        }}>
          Редактировать сцену
        </button>
      )}
    </section>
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
    <section className="players" aria-labelledby="players-title">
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
    </section>
  );
}

function commandId() {
  // getRandomValues is available over the player's HTTP connection.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function readImage(file: File) {
  return new Promise<{ base64: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      resolve({ base64: data.slice(data.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function App() {
  const connection = useRef<TableSocket | null>(null);
  const [view, setView] = useState<View>({ status: 'connecting' });
  const [pending, setPending] = useState<number | 'ack' | null>(null);
  const [error, setError] = useState<string>();
  const [saveVersion, setSaveVersion] = useState<number>();
  const [editorVersion, setEditorVersion] = useState(0);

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
  const editing = status === 'ready' && master && master.editingSceneId === master.scene.id ? master : undefined;
  const tokenId = snapshot && 'tokenId' in snapshot ? snapshot.tokenId : undefined;
  const ownToken = scene?.tokens.find((token) => token.id === tokenId);
  const version = snapshot?.version ?? 0;
  const busy = pending === 'ack' || (pending !== null && pending > version);

  useEffect(() => {
    if (saveVersion !== undefined && version >= saveVersion) {
      setEditorVersion(saveVersion);
    }
  }, [saveVersion, version]);

  function applyResult(result: CommandResult) {
    setPending(result.ok ? result.version : null);
    if (!result.ok) setError(result.error);
  }

  function send(action: Action) {
    const socket = connection.current;
    if (status !== 'ready' || !socket?.connected || busy) {
      return;
    }

    setPending('ack');
    setError(undefined);
    socket.timeout(5000).emit('command', { id: commandId(), ...action }, (timeout, result) => {
      if (timeout) {
        setPending(null);
        if (socket.connected) {
          setError('Хост не подтвердил действие');
        }
      } else {
        applyResult(result);
      }
    });
  }

  async function saveScene(
    sceneId: string, calibration: Calibration, baseRevision: string, alignment?: CellAlignmentInput, file?: File,
  ) {
    if (!editing || !connection.current?.connected || busy) return;

    setPending('ack');
    setError(undefined);
    try {
      const image = file && await readImage(file);
      const body = JSON.stringify({ id: commandId(), sceneId, calibration, baseRevision, alignment, image });
      const request = () => fetch('/api/scene/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body,
      });
      const response = await request().catch(request);
      const result: CommandResult = await response.json();
      applyResult(result);
      if (result.ok) setSaveVersion(result.version);
    } catch {
      setPending(null);
      setError('Хост не подтвердил сохранение карты');
    }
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
      {editing ? (
        <SceneEditor
          key={`${editing.scene.id}:${editorVersion}`}
          scene={editing.scene}
          busy={busy}
          onSave={(calibration, baseRevision, alignment, image) => (
            saveScene(editing.scene.id, calibration, baseRevision, alignment, image)
          )}
          onClose={() => send({ type: 'exit-edit', sceneId: editing.scene.id })}
        />
      ) : (
        <div className={master ? 'table-body with-master-tools' : 'table-body'}>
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
                key={tokenId ?? scene.id}
                scene={scene}
                tokenId={tokenId}
                busy={busy}
                onMove={(tokenId, position) => send({ type: 'move', tokenId, ...position })}
              />
            )}
          </main>
          {master && (
            <aside className="master-tools">
              <SceneCatalog
                scene={master.scene}
                disabled={status !== 'ready' || busy}
                onEdit={() => send({ type: 'enter-edit', sceneId: master.scene.id })}
              />
              <Players
                players={master.players}
                tokens={master.scene.tokens}
                disabled={status !== 'ready' || busy}
                onAssign={(playerId, tokenId) => send({ type: 'assign', playerId, tokenId })}
              />
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
