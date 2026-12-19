import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { io, type Socket } from 'socket.io-client';
import { backgroundFileError, inspectBackground, type EditorTarget } from './scene-background';
import { SceneCatalog, type Catalog } from './scene-catalog';
import { SceneEditor, type EditableScene, type NewScene, type SceneSave } from './scene-editor';
import { pointerPosition, SceneMap, type Position, type Scene } from './scene-map';
import './style.css';

type Player = { id: string; name: string; connected: boolean; tokenId: string | null };
type Editing = { mode: 'edit'; scene: EditableScene } | { mode: 'create'; draftId: string; folderId: string | null };
type Snapshot = { connected: true; version: number } & (
  | { players: Player[]; scene: Scene; sceneEpoch: number; catalog: Catalog; editing: Editing | null }
  | { assignment: 'pending' }
  | { assignment: 'assigned'; tokenId: string; scene: Scene; sceneEpoch: number }
);
type View = { status: 'connecting' | 'offline' | 'ready'; snapshot?: Snapshot };
type ScenePosition = Position & { sceneId: string; sceneEpoch: number };
type Action =
  | { type: 'create-folder'; name: string }
  | { type: 'enter-create'; draftId: string; folderId: string | null }
  | { type: 'enter-edit' | 'select-scene'; sceneId: string }
  | ({ type: 'exit-edit' } & EditorTarget)
  | ({ type: 'place-player'; playerId: string } & ScenePosition)
  | ({ type: 'move'; tokenId: string } & ScenePosition);
type CommandResult = { ok: true; version: number } | { ok: false; error: string };
type TableSocket = Socket<{ snapshot: (snapshot: Snapshot) => void }, {
  command: (command: Action & { id: string }, respond: (result: CommandResult) => void) => void;
}>;

function Players({ players, disabled, onPlace }: {
  players: Player[];
  disabled: boolean;
  onPlace: (playerId: string, point: { clientX: number; clientY: number }) => void;
}) {
  const drag = useRef<{ playerId: string; pointerId: number } | null>(null);
  const [dragging, setDragging] = useState<string>();

  function startDrag(event: PointerEvent<HTMLLIElement>, playerId: string) {
    if (disabled || drag.current || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { playerId, pointerId: event.pointerId };
    setDragging(playerId);
  }

  function cancelDrag(event: PointerEvent<HTMLLIElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(undefined);
  }

  return (
    <section className="players" aria-labelledby="players-title">
      <h2 id="players-title">Игроки</h2>
      <p>{players.length === 0 ? 'Ожидание игроков' : 'Перетащите игрока на карту'}</p>
      <ul className="player-list">
        {players.map((player) => (
          <li
            key={player.id}
            data-draggable={!disabled}
            data-dragging={dragging === player.id}
            onPointerDown={(event) => startDrag(event, player.id)}
            onPointerUp={(event) => {
              const active = drag.current;
              if (active?.pointerId !== event.pointerId) return;
              cancelDrag(event);
              onPlace(active.playerId, event);
            }}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
          >
            <div className="player-heading">
              <span>{player.name}</span>
              <small>{player.connected ? 'В сети' : 'Не в сети'}</small>
            </div>
            <small className="player-placement">{player.tokenId ? 'На сцене' : 'Ожидает размещения'}</small>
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

function runCommand(socket: TableSocket, action: Action) {
  return socket.timeout(5000).emitWithAck('command', { id: commandId(), ...action });
}

function App() {
  const connection = useRef<TableSocket | null>(null);
  const creationCheck = useRef<AbortController | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ status: 'connecting' });
  const [pending, setPending] = useState<number | 'ack' | null>(null);
  const [error, setError] = useState<string>();
  const [saveVersion, setSaveVersion] = useState<number>();
  const [editorVersion, setEditorVersion] = useState(0);
  const [creation, setCreation] = useState<NewScene>();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const socket: TableSocket = io({ autoConnect: false });
    connection.current = socket;

    socket.on('snapshot', (snapshot) => {
      setView((current) => (
        current.status === 'ready' && snapshot.version < (current.snapshot?.version ?? 0)
          ? current : { status: 'ready', snapshot }
      ));
    });

    function goOffline() {
      creationCheck.current?.abort();
      setView((current) => ({ status: 'offline', snapshot: current.snapshot }));
      setPending(null);
      setError(undefined);
    }

    socket.on('connect_error', goOffline);
    socket.on('disconnect', goOffline);
    socket.connect();
    return () => {
      creationCheck.current?.abort();
      socket.removeAllListeners();
      socket.disconnect();
      connection.current = null;
    };
  }, []);

  const { status, snapshot } = view;
  const scene = snapshot && 'scene' in snapshot ? snapshot.scene : undefined;
  const sceneEpoch = snapshot && 'sceneEpoch' in snapshot ? snapshot.sceneEpoch : undefined;
  const master = snapshot && 'players' in snapshot ? snapshot : undefined;
  const editing = status === 'ready' ? master?.editing : undefined;
  const tokenId = snapshot && 'tokenId' in snapshot ? snapshot.tokenId : undefined;
  const ownToken = scene?.tokens.find((token) => token.id === tokenId);
  const version = snapshot?.version ?? 0;
  const busy = pending === 'ack' || (pending !== null && pending > version);

  useEffect(() => {
    if (saveVersion !== undefined && version >= saveVersion) {
      setEditorVersion(saveVersion);
    }
  }, [saveVersion, version]);

  useEffect(() => {
    if (!busy && status === 'ready' && creation && (editing?.mode !== 'create' || editing.draftId !== creation.draftId)) {
      setCreation(undefined);
    }
  }, [busy, creation, editing, status]);

  function applyResult(result: CommandResult) {
    setPending(result.ok ? result.version : null);
    if (!result.ok) setError(result.error);
  }

  function readySocket() {
    const socket = connection.current;
    return status === 'ready' && socket?.connected && !busy ? socket : undefined;
  }

  async function send(action: Action) {
    const socket = readySocket();
    if (!socket) return false;
    setPending('ack');
    setError(undefined);
    try {
      const result = await runCommand(socket, action);
      applyResult(result);
      return result.ok;
    } catch {
      setPending(null);
      if (socket.connected) setError('Хост не подтвердил действие');
      return false;
    }
  }

  async function createScene(file: File, folderId: string | null) {
    const socket = readySocket();
    if (!socket || creationCheck.current) return;
    const problem = backgroundFileError(file);
    setError(problem);
    if (problem) return;

    const draftId = commandId();
    const controller = new AbortController();
    creationCheck.current = controller;
    setPending('ack');
    setChecking(true);
    try {
      const result = await runCommand(socket, { type: 'enter-create', draftId, folderId }).catch(() => {
        throw new Error('Хост не подтвердил создание сцены');
      });
      if (!result.ok) {
        applyResult(result);
        return;
      }

      const upload = await inspectBackground(file, { draftId }, controller.signal);
      const name = file.name.replace(/\.[^.]+$/, '').trim() || 'Новая сцена';
      setCreation({ draftId, name, upload });
      applyResult(result);
    } catch (reason) {
      const closed = socket.connected
        ? await runCommand(socket, { type: 'exit-edit', draftId }).catch(() => undefined)
        : undefined;
      setPending(closed?.ok ? closed.version : null);
      if (socket.connected && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : 'Хост не подтвердил создание сцены');
      }
    } finally {
      creationCheck.current = null;
      setChecking(false);
    }
  }

  async function saveScene(target: EditorTarget, save: SceneSave) {
    if (!editing || !readySocket()) return;

    setPending('ack');
    setError(undefined);
    try {
      const body = JSON.stringify({ id: commandId(), ...target, ...save });
      const request = () => fetch('/api/scene/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body,
      });
      const response = await request().catch(request);
      const result: CommandResult = await response.json();
      applyResult(result);
      if (result.ok && 'sceneId' in target) setSaveVersion(result.version);
    } catch {
      setPending(null);
      setError('Хост не подтвердил сохранение карты');
    }
  }

  function placePlayer(playerId: string, event: { clientX: number; clientY: number }) {
    if (!master || !frame.current?.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
    const { bounds } = master.scene;
    const position = pointerPosition(event, frame.current, bounds);
    if (!position || position.x < bounds.minX || position.x > bounds.maxX
      || position.y < bounds.minY || position.y > bounds.maxY) return;
    void send({ type: 'place-player', sceneId: master.scene.id, sceneEpoch: master.sceneEpoch, playerId, ...position });
  }

  let editor;
  if (editing?.mode === 'edit') {
    const target = { sceneId: editing.scene.id };
    editor = (
      <SceneEditor
        key={`${target.sceneId}:${editorVersion}`}
        scene={editing.scene}
        busy={busy}
        onSave={(save) => saveScene(target, save)}
        onClose={() => void send({ type: 'exit-edit', ...target })}
        createId={commandId}
      />
    );
  } else if (editing?.mode === 'create' && !checking) {
    const target = { draftId: editing.draftId };
    const close = () => void send({ type: 'exit-edit', ...target });
    editor = creation?.draftId === target.draftId ? (
      <SceneEditor
        key={target.draftId}
        creation={creation}
        busy={busy}
        onSave={(save) => saveScene(target, save)}
        onClose={close}
        createId={commandId}
      />
    ) : (
      <main className="map" aria-label="Редактор сцены">
        <div className="map-message">
          <p>Файл черновика недоступен</p>
          <button type="button" className="secondary-button" disabled={busy} onClick={close}>
            Закрыть редактор
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="tabletop">
      <header className="table-header">
        <h1>M&amp;M</h1>
        {snapshot && <p className="table-role">{master ? 'Мастер' : 'Игрок'}</p>}
        {ownToken && <p className="table-role">Ваш токен — {ownToken.name}</p>}
        {master && (
          <SceneCatalog
            catalog={master.catalog}
            activeId={master.scene.id}
            disabled={status !== 'ready' || busy}
            hidden={editing?.mode === 'edit' || (editing?.mode === 'create' && !checking)}
            onSelect={(sceneId) => void send({ type: 'select-scene', sceneId })}
            onEdit={(sceneId) => void send({ type: 'enter-edit', sceneId })}
            onCreate={(name) => send({ type: 'create-folder', name })}
            onAdd={createScene}
          />
        )}
        {error && <p className="command-error" role="alert">{error}</p>}
        {checking && <p className="table-role" role="status">Хост проверяет изображение…</p>}
        {scene && editing?.mode !== 'create' && (
          <p className="scene-name">{editing?.mode === 'edit' ? editing.scene.name : scene.name}</p>
        )}
      </header>
      {editor ?? (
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
            {status === 'ready' && scene && sceneEpoch !== undefined && (
              <SceneMap
                key={`${scene.id}:${sceneEpoch}`}
                scene={scene}
                frameRef={frame}
                tokenId={tokenId}
                moveAny={!!master}
                busy={busy}
                onMove={(tokenId, position) => void send({ type: 'move', sceneId: scene.id, sceneEpoch, tokenId, ...position })}
              />
            )}
          </main>
          {master && (
            <aside className="master-tools">
              <Players
                key={master.sceneEpoch}
                players={master.players}
                disabled={status !== 'ready' || busy}
                onPlace={placePlayer}
              />
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
