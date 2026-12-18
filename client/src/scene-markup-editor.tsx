import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Bounds, Position } from '../../shared/scene-geometry.js';
import {
  barrierAt, isOpening, moveNode, placeBarrier, resolveEndpoint, type Barrier, type BarrierKind, type Endpoint,
  type SceneMarkup,
} from '../../shared/scene-markup.js';
import { BarrierStroke, ItemMarker, sceneViewBox } from './scene-markings';
import { pointerPosition } from './scene-map';

const barrierLabels: Record<BarrierKind, string> = {
  wall: 'Стена',
  transparentWall: 'Прозрачная стена',
  curtain: 'Завеса',
  door: 'Дверь',
  window: 'Окно',
  drape: 'Шторка',
};
const barrierTools = Object.keys(barrierLabels) as BarrierKind[];
const barrierProperties = {
  blocksMovement: 'Блокировать проход',
  blocksVision: 'Перекрывать обзор',
  openable: 'Можно открыть в игре',
} as const;
const propertyKeys = Object.keys(barrierProperties) as (keyof typeof barrierProperties)[];
const snapDistance = 11;
const contextDistance = 7;

export type MarkupTool = 'background' | 'nodes' | 'area' | 'item' | BarrierKind;
type DoorDraft = { id: string; previous: SceneMarkup };
type NodeDrag = { pointerId: number; nodeId: string; offset: Position };
type Context = { barrierId: string; x: number; y: number };

function isBarrierTool(tool: MarkupTool): tool is BarrierKind {
  return Object.hasOwn(barrierLabels, tool);
}

function areaRect(first: Position, second: Position) {
  return {
    x: Math.min(first.x, second.x),
    y: Math.min(first.y, second.y),
    width: Math.abs(first.x - second.x),
    height: Math.abs(first.y - second.y),
  };
}

function BarrierMenu({ barrier, context, onClose, onFlag, onDoor }: {
  barrier: Barrier;
  context: Context;
  onClose: () => void;
  onFlag: (flag: keyof typeof barrierProperties) => void;
  onDoor: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function dismiss(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) onClose();
    }

    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [onClose]);

  return createPortal(
    <div
      className="barrier-menu"
      ref={menu}
      role="group"
      aria-label={barrierLabels[barrier.kind]}
      style={{ left: `min(${context.x}px, 100vw - 15.5rem)`, top: `min(${context.y}px, 100dvh - 11.5rem)` }}
    >
      <strong>{barrierLabels[barrier.kind]}</strong>
      {propertyKeys.map((flag, index) => (
        <label key={flag}>
          <input type="checkbox" autoFocus={index === 0} checked={barrier[flag]} onChange={() => onFlag(flag)} />
          {barrierProperties[flag]}
        </label>
      ))}
      {barrier.kind !== 'door' && <button className="secondary-button" type="button" onClick={onDoor}>Сделать дверью</button>}
    </div>,
    document.body,
  );
}

export function useMarkupEditor(
  initial: SceneMarkup, bounds: Bounds, frameWidth: number, enabled: boolean, createId: () => string,
  tool: MarkupTool, setTool: (tool: MarkupTool) => void,
) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<NodeDrag | null>(null);
  const rightPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [lastBarrierTool, setLastBarrierTool] = useState<BarrierKind>();
  const [markup, setMarkup] = useState(initial);
  const [first, setFirst] = useState<Endpoint>();
  const [hover, setHover] = useState<Endpoint>();
  const [context, setContext] = useState<Context>();
  const [doorDraft, setDoorDraft] = useState<DoorDraft>();
  const [dragPreview, setDragPreview] = useState<SceneMarkup>();
  const [error, setError] = useState<string>();
  const calibrating = tool === 'background';
  const interactive = enabled && !calibrating;
  const drawn = dragPreview ?? markup;
  const nodes = new Map(drawn.nodes.map((node) => [node.id, node]));
  const door = doorDraft && drawn.barriers.find((barrier) => barrier.id === doorDraft.id);
  const selectedBarrier = context && drawn.barriers.find((barrier) => barrier.id === context.barrierId);
  const feetPerPixel = frameWidth > 0 ? (bounds.maxX - bounds.minX) / frameWidth : 1;

  function cancel() {
    if (doorDraft) setMarkup(doorDraft.previous);
    drag.current = null;
    setFirst(undefined);
    setHover(undefined);
    setContext(undefined);
    setDoorDraft(undefined);
    setDragPreview(undefined);
    setError(undefined);
  }

  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') cancel();
    }
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [doorDraft]);

  function selectTool(next: MarkupTool) {
    if (next === tool) return;
    cancel();
    setTool(next);
    if (isBarrierTool(next)) setLastBarrierTool(next);
  }

  function clampPosition(position: Position) {
    return {
      x: Math.min(bounds.maxX, Math.max(bounds.minX, position.x)),
      y: Math.min(bounds.maxY, Math.max(bounds.minY, position.y)),
    };
  }

  function endpoint(position: Position) {
    return resolveEndpoint(markup, position, snapDistance * feetPerPixel);
  }

  function editBarrier(barrier: Barrier) {
    setMarkup({ ...markup, barriers: markup.barriers.map((entry) => entry.id === barrier.id ? barrier : entry) });
  }

  function startPointer(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary || !interactive || drag.current || context) return;
    const position = pointerPosition(event, event.currentTarget, bounds);
    if (!position) return;
    event.preventDefault();
    setError(undefined);

    if (door) {
      const nearest = [nodes.get(door.startId)!, nodes.get(door.endId)!].sort((a, b) => (
        Math.hypot(a.x - position.x, a.y - position.y) - Math.hypot(b.x - position.x, b.y - position.y)
      ))[0];
      if (Math.hypot(nearest.x - position.x, nearest.y - position.y) <= snapDistance * feetPerPixel) {
        editBarrier({ ...door, hingeId: nearest.id });
        setDoorDraft(undefined);
        setHover(undefined);
      }
      return;
    }

    const point = clampPosition(position);
    if (tool === 'item') {
      setMarkup({ ...markup, items: [...markup.items, { id: createId(), ...point }] });
      return;
    }
    if (tool === 'area') {
      if (!first) setFirst(point);
      else if (first.x === point.x || first.y === point.y) setError('Укажите противоположную вершину области');
      else {
        setMarkup({ ...markup, areas: [...markup.areas, { id: createId(), first, second: point }] });
        setFirst(undefined);
        setHover(undefined);
      }
      return;
    }

    const target = endpoint(point);
    if (tool === 'nodes') {
      if (target.nodeId) {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          nodeId: target.nodeId,
          offset: { x: target.x - point.x, y: target.y - point.y },
        };
        setHover(undefined);
      }
      return;
    }
    if (!isBarrierTool(tool)) return;
    if (!first) {
      setFirst(target);
      return;
    }

    const result = placeBarrier(markup, tool, first, target, createId);
    if (!result) {
      setError('Укажите второй конец преграды в другой точке');
      return;
    }
    if (tool === 'door') setDoorDraft({ id: result.barrierId, previous: markup });
    setMarkup(result.markup);
    setFirst(undefined);
    setHover(undefined);
  }

  function movedMarkup(event: PointerEvent<SVGSVGElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = pointerPosition(event, event.currentTarget, bounds);
    if (point) return moveNode(markup, active.nodeId, clampPosition({
      x: point.x + active.offset.x,
      y: point.y + active.offset.y,
    }));
  }

  function movePointer(event: PointerEvent<SVGSVGElement>) {
    if (!interactive || context || door || tool === 'item') return;
    if (drag.current) {
      setDragPreview(movedMarkup(event));
      return;
    }
    const point = pointerPosition(event, event.currentTarget, bounds);
    if (point) setHover(tool === 'area' ? point : endpoint(point));
  }

  function cancelDrag(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragPreview(undefined);
  }

  function barrierUnder(event: PointerEvent | MouseEvent) {
    if (!enabled || door || !svg.current) return;
    const position = pointerPosition(event, svg.current, bounds);
    if (position && position.x >= bounds.minX && position.x <= bounds.maxX
      && position.y >= bounds.minY && position.y <= bounds.maxY) {
      return barrierAt(markup, position, contextDistance * feetPerPixel);
    }
  }

  const mapEvents = {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (event.button === 2) {
        rightPress.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      }
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 2) return;
      const press = rightPress.current;
      rightPress.current = null;
      if (press?.pointerId !== event.pointerId || Math.hypot(press.x - event.clientX, press.y - event.clientY) > 5) return;
      const barrier = barrierUnder(event);
      if (!barrier) return;
      setHover(undefined);
      setFirst(undefined);
      setError(undefined);
      setContext({ barrierId: barrier.id, x: event.clientX, y: event.clientY });
    },
    onContextMenu(event: MouseEvent<HTMLDivElement>) {
      if (barrierUnder(event)) event.preventDefault();
    },
  };

  const isSnapped = hover && (hover.nodeId || hover.barrierId);
  const groupLabel = lastBarrierTool ? `Стены и двери · ${barrierLabels[lastBarrierTool]}` : 'Стены и двери';
  const hint = door ? 'Щёлкните по краю проёма со стороны петель'
    : isBarrierTool(tool) ? (isOpening(tool) ? 'Укажите два края проёма' : 'Укажите два конца преграды')
    : tool === 'nodes' ? 'Перетяните узел преграды'
    : tool === 'area' ? 'Укажите две противоположные вершины области' : 'Щёлкните там, где должен лежать предмет';
  const tools = (
    <fieldset className="markup-tools" disabled={!enabled}>
      <legend>Инструменты сцены</legend>
      <div className="markup-toolbar">
        <button type="button" className="secondary-button" aria-pressed={calibrating} onClick={() => selectTool('background')}>Фон и сетка</button>
        <button type="button" className="secondary-button" aria-pressed={tool === 'nodes'} onClick={() => selectTool('nodes')}>Узлы</button>
        <button type="button" className="secondary-button" aria-pressed={tool === 'area'} onClick={() => selectTool('area')}>Область</button>
        <button type="button" className="secondary-button" aria-pressed={tool === 'item'} onClick={() => selectTool('item')}>Предмет</button>
        <button type="button" className="secondary-button barrier-tools-toggle" aria-expanded={groupOpen} onClick={() => setGroupOpen(!groupOpen)}>
          {groupLabel}
        </button>
      </div>
      {groupOpen && (
        <div className="barrier-tools" role="group" aria-label="Стены и двери">
          {barrierTools.map((kind) => (
            <button type="button" className="secondary-button" key={kind} aria-pressed={tool === kind} onClick={() => selectTool(kind)}>
              {barrierLabels[kind]}
            </button>
          ))}
        </div>
      )}
      {!calibrating && <p className="calibration-note" role="status">{hint}</p>}
      {error && <p className="command-error" role="alert">{error}</p>}
      {(first || door) && <button type="button" className="secondary-button" onClick={cancel}>Отменить размещение</button>}
    </fieldset>
  );

  const layer = (
    <>
      <svg
        ref={svg}
        className="scene-markings markup-layer"
        data-active={interactive || undefined}
        data-tool={tool}
        viewBox={sceneViewBox(bounds)}
        aria-hidden="true"
        onPointerDown={startPointer}
        onPointerMove={movePointer}
        onPointerLeave={() => setHover(undefined)}
        onPointerUp={(event) => {
          const next = movedMarkup(event);
          if (next) setMarkup(next);
          cancelDrag(event);
        }}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
      >
        {drawn.areas.map((area) => <rect key={area.id} className="markup-area" {...areaRect(area.first, area.second)} />)}
        {drawn.barriers.map((barrier) => (
          <BarrierStroke key={barrier.id} start={nodes.get(barrier.startId)!} end={nodes.get(barrier.endId)!} kind={barrier.kind} />
        ))}
        {!calibrating && drawn.nodes.map((node) => (
          <circle key={node.id} className="markup-node" cx={node.x} cy={node.y} r={3 * feetPerPixel} />
        ))}
        {drawn.barriers.map((barrier) => {
          const hinge = barrier.hingeId && nodes.get(barrier.hingeId);
          return hinge && <circle key={barrier.id} className="markup-hinge" cx={hinge.x} cy={hinge.y} r={4 * feetPerPixel} />;
        })}
        {door && [door.startId, door.endId].map((id) => {
          const node = nodes.get(id)!;
          return <circle key={id} className="markup-snap" cx={node.x} cy={node.y} r={6 * feetPerPixel} />;
        })}
        {first && hover && isBarrierTool(tool) && (
          <line className="markup-preview" x1={first.x} y1={first.y} x2={hover.x} y2={hover.y} />
        )}
        {first && hover && tool === 'area' && <rect className="markup-area" {...areaRect(first, hover)} />}
        {first && <circle className="markup-start" cx={first.x} cy={first.y} r={4 * feetPerPixel} />}
        {hover && isSnapped && (tool !== 'nodes' || hover.nodeId) && (
          <circle className="markup-snap" cx={hover.x} cy={hover.y} r={6 * feetPerPixel} />
        )}
      </svg>
      {drawn.items.map((item) => <ItemMarker key={item.id} item={{ ...item, name: item.name ?? 'Предмет' }} bounds={bounds} />)}
      {context && selectedBarrier && enabled && (
        <BarrierMenu
          barrier={selectedBarrier}
          context={context}
          onClose={() => setContext(undefined)}
          onFlag={(flag) => editBarrier({ ...selectedBarrier, [flag]: !selectedBarrier[flag] })}
          onDoor={() => {
            setContext(undefined);
            setTool('door');
            setLastBarrierTool('door');
            setDoorDraft({ id: selectedBarrier.id, previous: markup });
            editBarrier({ ...selectedBarrier, kind: 'door', openable: true });
          }}
        />
      )}
    </>
  );
  return {
    markup, tools, layer, mapEvents, changed: markup !== initial, pending: Boolean(first || door || dragPreview),
  };
}
