"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import type { Box } from "@/lib/redaction/pdf-engine";
import type { Word } from "@/lib/redaction/words";

import { wordAt, type AreaMark, type PageView } from "./marks";

interface EditorPageProps {
  number: number;
  view: PageView;
  imageUrl: string;
  /** Names the check found that can still be read. */
  found: Box[];
  marks: Box[];
  /** Those of the marks that can be moved and resized with the keyboard. */
  areas: AreaMark[];
  /** Lets a finger draw instead of scroll. */
  isDrawing: boolean;
  onArea: (box: Box) => void;
  /** Null removes the area. */
  onAreaChange: (id: number, box: Box | null) => void;
  onWord: (word: Word) => void;
}

const MIN_DRAG_POINTS = 3;
const KEY_STEP_POINTS = 4;
const NEW_AREA = { width: 120, height: 24 };
const DIRECTIONS: Record<string, [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** One page to click words on or drag boxes over. */
export function EditorPage(props: EditorPageProps) {
  const { number, view, imageUrl, found, marks, areas, isDrawing, onArea, onAreaChange, onWord } =
    props;
  const sheet = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<Box | null>(null);
  const [hovered, setHovered] = useState<Box | null>(null);

  function positionOf(event: PointerEvent): { x: number; y: number } {
    const { left, top, width, height } = sheet.current!.getBoundingClientRect();
    const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
    return {
      x: clamp(((event.clientX - left) / width) * view.width, view.width),
      y: clamp(((event.clientY - top) / height) * view.height, view.height),
    };
  }

  function begin(event: PointerEvent) {
    if (event.button !== 0) return;
    start.current = positionOf(event);
    const canDrag = event.pointerType !== "touch" || isDrawing;
    if (canDrag) sheet.current!.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    const here = positionOf(event);
    if (!start.current) {
      setHovered(wordAt(view, here.x, here.y));
      return;
    }
    if (event.pointerType === "touch" && !isDrawing) return;
    const box = boxBetween(start.current, here);
    const isDrag = Math.max(box.right - box.left, box.bottom - box.top) >= MIN_DRAG_POINTS;
    setDrag(isDrag || drag ? box : null);
    setHovered(null);
  }

  function end(event: PointerEvent) {
    if (!start.current) return;
    const { x, y } = positionOf(event);
    if (drag) onArea(drag);
    else {
      const word = wordAt(view, x, y);
      if (word) onWord(word);
    }
    cancel();
  }

  function cancel() {
    start.current = null;
    setDrag(null);
  }

  /** Puts an area where the reader is looking, for moving it from there without a mouse. */
  function addArea() {
    const { top, height } = sheet.current!.getBoundingClientRect();
    const middle = ((window.innerHeight / 2 - top) / height) * view.height;
    const y = Math.min(Math.max(middle, 0), view.height - NEW_AREA.height);
    const x = (view.width - NEW_AREA.width) / 2;
    onArea({ left: x, top: y, right: x + NEW_AREA.width, bottom: y + NEW_AREA.height });
  }

  function adjustArea(event: KeyboardEvent, { id, box }: AreaMark) {
    const direction = DIRECTIONS[event.key];
    if (!direction && event.key !== "Delete" && event.key !== "Backspace") return;
    event.preventDefault();
    onAreaChange(id, direction ? moved(box, direction, event.shiftKey, view) : null);
  }

  const place = ({ left, top, right, bottom }: Box) => ({
    left: `${(left / view.width) * 100}%`,
    top: `${(top / view.height) * 100}%`,
    width: `${((right - left) / view.width) * 100}%`,
    height: `${((bottom - top) / view.height) * 100}%`,
  });

  return (
    <figure className="page" id={`page-${number}`}>
      <figcaption>
        Page {number}{" "}
        <button type="button" className="link-button only-focused" onClick={addArea}>
          Mark an area
        </button>
      </figcaption>
      <div
        ref={sheet}
        className="sheet"
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        onPointerLeave={() => setHovered(null)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- private, and already the right size */}
        <img
          src={imageUrl}
          alt={`Page ${number}`}
          loading="lazy"
          draggable={false}
          width={Math.round(view.width)}
          height={Math.round(view.height)}
        />
        {found.map((box, index) => (
          <span key={index} className="found" style={place(box)} />
        ))}
        {[...marks, ...(drag ? [drag] : [])].map((box, index) => (
          <span key={index} className="mark" style={place(box)} />
        ))}
        {areas.map((area) => (
          <button
            key={area.id}
            type="button"
            className="area-handle"
            style={place(area.box)}
            onKeyDown={(event) => adjustArea(event, area)}
          >
            <span className="visually-hidden">
              Area on page {number}. Arrow keys move it, Shift and arrow keys resize it, Delete
              removes it.
            </span>
          </button>
        ))}
        {hovered && <span className="hover" style={place(hovered)} />}
      </div>
    </figure>
  );
}

function moved(box: Box, [x, y]: [x: number, y: number], isResizing: boolean, page: PageView): Box {
  const { left, top, right, bottom } = box;
  const within = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  if (isResizing) {
    return {
      left,
      top,
      right: within(right + x * KEY_STEP_POINTS, left + KEY_STEP_POINTS, page.width),
      bottom: within(bottom + y * KEY_STEP_POINTS, top + KEY_STEP_POINTS, page.height),
    };
  }
  const dx = within(x * KEY_STEP_POINTS, -left, page.width - right);
  const dy = within(y * KEY_STEP_POINTS, -top, page.height - bottom);
  return { left: left + dx, top: top + dy, right: right + dx, bottom: bottom + dy };
}

function boxBetween(a: { x: number; y: number }, b: { x: number; y: number }): Box {
  return {
    left: Math.min(a.x, b.x),
    right: Math.max(a.x, b.x),
    top: Math.min(a.y, b.y),
    bottom: Math.max(a.y, b.y),
  };
}
