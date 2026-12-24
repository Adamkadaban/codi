"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";

import { documentLabel } from "@/lib/labels";
import type { Box } from "@/lib/redaction/pdf-engine";
import type { Word } from "@/lib/redaction/words";
import type { DocumentMetadata } from "@/lib/types";

import { callApi, messageOf } from "./api";
import { EditorPage } from "./EditorPage";
import {
  bareWord,
  findTerm,
  type AreaMark,
  type Mark,
  type NewMark,
  type PageView,
  type PlacedBox,
} from "./marks";
import { useSeenPages } from "./useSeenPages";

interface FileEditorProps {
  file: DocumentMetadata;
  /** Where to go once this file is done. */
  nextHref: string;
}

const ZOOMS = [1, 1.5, 2, 3];
const CHECK_POLL_MS = 5000;
const MIN_TERM_LENGTH = 2;
const NOT_FOUND =
  "Term not found in extracted text. Applying redactions also fuzzy-matches OCR text inside images; drag a box over anything still visible.";

/** Shows every page of a redacted file and lets the team black out more of it. */
export function FileEditor({ file, nextHref }: FileEditorProps) {
  const router = useRouter();
  const [current, setCurrent] = useState(file);
  const [pages, setPages] = useState<PageView[] | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const nextId = useRef(0);
  const [zoom, setZoom] = useState(0);
  const [isDrawing, setIsDrawing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const pagesElement = useRef<HTMLDivElement>(null);
  const seen = useSeenPages(pagesElement, pages?.length ?? 0);
  const keepPlace = useSteadyZoom(zoom);

  const { id, sha256: hash } = current;
  /** The page gets newer check results from the server, but only an edit changes the file itself. */
  const check = file.sha256 === hash ? file.check : current.check;
  const names = useMemo(() => check?.names ?? [], [check]);

  useEffect(() => {
    let isCurrent = true;
    callApi<{ pages: PageView[] }>(`/api/documents/${id}/pages`, {})
      .then((answer) => isCurrent && setPages(answer.pages))
      .catch((failure) => isCurrent && setMessage({ text: messageOf(failure), isError: true }));
    return () => {
      isCurrent = false;
    };
  }, [id, hash]);

  const hasMarks = marks.length > 0;
  useEffect(() => {
    if (!hasMarks) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasMarks]);

  const isChecking = !check;
  useEffect(() => {
    if (!isChecking) return;
    const timer = setInterval(() => router.refresh(), CHECK_POLL_MS);
    return () => clearInterval(timer);
  }, [isChecking, router]);

  const marked = useMemo(
    () => marks.flatMap((mark) => placesOf(mark, pages ?? [])),
    [marks, pages],
  );
  const found = useMemo(
    () => names.map((name) => ({ name, places: findTerm(pages ?? [], name) })),
    [names, pages],
  );
  const on = (places: PlacedBox[], page: number) =>
    places.filter((place) => place.page === page).map(({ box }) => box);

  function add(mark: NewMark) {
    setMarks([...marks, { ...mark, id: nextId.current++ }]);
    setMessage(null);
  }

  /** Marks a name on all pages, or takes that mark away again. */
  function toggleTerm(term: string) {
    const same = marks.find((mark) => mark.kind === "term" && mark.term === term);
    if (same) {
      setMarks(marks.filter((mark) => mark !== same));
      return;
    }
    add({ kind: "term", term });
    if (findTerm(pages!, term).length === 0) setMessage({ text: NOT_FOUND, isError: false });
  }

  /** A click on part of a flagged name means the whole name, or half of it would stay readable. */
  function pickWord(page: number, word: Word) {
    const name = found.find(({ places }) =>
      places.some((place) => place.page === page && contains(place.box, word)),
    );
    if (name) {
      toggleTerm(name.name);
      return;
    }
    const same = marks.find(
      (mark) => mark.kind === "word" && mark.page === page && contains(mark.box, word),
    );
    if (same) setMarks(marks.filter((mark) => mark !== same));
    else add({ kind: "word", page, box: toBox(word), text: word.text });
  }

  function addEverywhere(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const term = String(new FormData(form).get("term")).trim();
    if (term.length < MIN_TERM_LENGTH) return;
    toggleTerm(term);
    form.reset();
  }

  function spread(mark: Extract<Mark, { kind: "word" }>) {
    const term = bareWord(mark.text);
    setMarks(marks.map((other) => (other === mark ? { id: mark.id, kind: "term", term } : other)));
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    const areas = marks.flatMap((mark) =>
      mark.kind === "term" ? [] : [{ page: mark.page, ...mark.box }],
    );
    const terms = marks.flatMap((mark) => (mark.kind === "term" ? [mark.term] : []));
    try {
      const { document, missedTerms } = await callApi<{
        document: DocumentMetadata;
        missedTerms: string[];
      }>(`/api/documents/${id}/edits`, {
        method: "POST",
        body: JSON.stringify({ hash, areas, terms }),
      });
      const added = document.redactionCount - current.redactionCount;
      const missed =
        missedTerms.length > 0
          ? ` Not matched in text: ${missedTerms.join(", ")}. Drag a box over any remaining instances.`
          : "";
      setMessage({
        text: added > 0 ? `Redacted ${countPlaces(added)}.${missed}` : missed.trim(),
        isError: false,
      });
      setMarks([]);
      setCurrent(document);
      router.refresh();
    } catch (failure) {
      setMessage({ text: messageOf(failure), isError: true });
    }
    setBusy(false);
  }

  async function finish() {
    setBusy(true);
    try {
      await callApi(`/api/documents/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ hash, isReviewed: true }),
      });
      router.push(nextHref);
      router.refresh();
    } catch (failure) {
      setMessage({ text: messageOf(failure), isError: true });
      setBusy(false);
    }
  }

  function changeZoom(next: number) {
    keepPlace();
    setZoom(next);
  }

  return (
    <div className="editor has-editor">
      <div>
        {!pages && !message && <p className="muted">Loading pages...</p>}
        <div
          ref={pagesElement}
          className={isDrawing ? "pages drawing" : "pages"}
          style={{ "--zoom": ZOOMS[zoom] } as CSSProperties}
        >
          {pages?.map((view, index) => (
            <EditorPage
              key={index}
              number={index + 1}
              view={view}
              imageUrl={`/api/documents/${id}/pages/${index + 1}?version=${hash.slice(0, 12)}`}
              found={found.flatMap(({ places }) => on(places, index + 1))}
              marks={on(marked, index + 1)}
              areas={marks.filter(
                (mark): mark is AreaMark => mark.kind === "area" && mark.page === index + 1,
              )}
              isDrawing={isDrawing}
              onArea={(box) => add({ kind: "area", page: index + 1, box })}
              onAreaChange={(id, box) =>
                setMarks(
                  box
                    ? marks.map((mark) =>
                        mark.id === id && mark.kind === "area" ? { ...mark, box } : mark,
                      )
                    : marks.filter((mark) => mark.id !== id),
                )
              }
              onWord={(word) => pickWord(index + 1, word)}
            />
          ))}
        </div>
      </div>

      <aside className="editor-side" aria-label="Redaction controls">
        <div>
          <Link
            href="/review"
            className="small"
            onClick={(event) => {
              const isStaying =
                hasMarks && !window.confirm("Leave without applying pending redactions?");
              if (isStaying) event.preventDefault();
            }}
          >
            Back to draft
          </Link>
          <h1>{documentLabel(file)}</h1>
          <p>Click a word to redact it, or drag to redact a region.</p>
        </div>

        {names.length > 0 && (
          <section>
            <h2>Unredacted names detected</h2>
            <ul>
              {found.map(({ name, places }) => (
                <li key={name}>
                  <span>
                    <button
                      type="button"
                      className="marked-button"
                      title="Jump to next occurrence"
                      onClick={() => showNext(places)}
                    >
                      {name}
                    </button>
                  </span>
                  <button type="button" className="link-button" onClick={() => toggleTerm(name)}>
                    {marks.some((mark) => mark.kind === "term" && mark.term === name)
                      ? "Undo"
                      : "Redact"}
                    <span className="visually-hidden"> {name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <form className="everywhere" onSubmit={addEverywhere}>
          <label>
            Redact term across document
            <input
              name="term"
              type="text"
              autoComplete="off"
              spellCheck={false}
              minLength={MIN_TERM_LENGTH}
              maxLength={100}
            />
          </label>
          <button type="submit" className="button" disabled={!pages}>
            Add
          </button>
        </form>

        {file.unclearPages.length > 0 && (
          <section>
            <h2>Low-confidence OCR pages</h2>
            <p>
              {file.unclearPages.map((page) => (
                <span key={page}>
                  <a href={`#page-${page}`}>Page {page}</a>{" "}
                </span>
              ))}
            </p>
          </section>
        )}

        {hasMarks && (
          <section>
            <h2>Pending redactions</h2>
            <ul>
              {marks.map((mark) => (
                <li key={mark.id}>
                  <span>
                    {mark.kind === "term" &&
                      `${mark.term}, ${countPlaces(placesOf(mark, pages ?? []).length)}`}
                    {mark.kind === "word" && `${mark.text}, page ${mark.page}`}
                    {mark.kind === "area" && `Area, page ${mark.page}`}
                  </span>
                  <span className="inline-actions small">
                    {mark.kind === "word" && bareWord(mark.text).length >= MIN_TERM_LENGTH && (
                      <button type="button" className="link-button" onClick={() => spread(mark)}>
                        Everywhere
                      </button>
                    )}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setMarks(marks.filter((other) => other !== mark))}
                    >
                      Undo
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="finish">
          {message && (
            <p
              role={message.isError ? "alert" : "status"}
              className={message.isError ? "error" : undefined}
            >
              {message.text}
            </p>
          )}
          <p className="small inline-actions">
            <button
              type="button"
              className="link-button"
              disabled={zoom === 0}
              onClick={() => changeZoom(zoom - 1)}
            >
              Zoom out
            </button>
            <button
              type="button"
              className="link-button"
              disabled={zoom === ZOOMS.length - 1}
              onClick={() => changeZoom(zoom + 1)}
            >
              Zoom in
            </button>
            <button
              type="button"
              className="link-button only-touch"
              aria-pressed={isDrawing}
              onClick={() => setIsDrawing(!isDrawing)}
            >
              {isDrawing ? "Scroll" : "Draw"}
            </button>
            {hasMarks && (
              <button
                type="button"
                className="link-button"
                onClick={() => setMarks(marks.slice(0, -1))}
              >
                Undo last
              </button>
            )}
          </p>
          {hasMarks ? (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => void save()}>
                {busy
                  ? "Applying redactions..."
                  : marked.length > 0
                    ? `Redact ${countPlaces(marked.length)}`
                    : "Search and redact"}
              </button>
              <p className="muted small not-on-phones">
                Original files are not retained; saved redactions cannot be undone.
              </p>
            </>
          ) : (
            pages && (
              <>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void finish()}
                >
                  {pages.length === 1
                    ? "Mark page reviewed"
                    : `Mark all ${pages.length} pages reviewed`}
                </button>
                {seen.firstMissing && !file.isReviewed && (
                  <p className="muted small">
                    {seen.count} of {pages.length} pages viewed.{" "}
                    <a href={`#page-${seen.firstMissing}`}>Jump to page {seen.firstMissing}</a>
                  </p>
                )}
              </>
            )
          )}
        </div>
      </aside>
    </div>
  );
}

/** Keeps the spot in the middle of the window where it is while the pages change size. */
function useSteadyZoom(zoom: number): () => void {
  const anchor = useRef<{ page: Element; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { page, x, y } = anchor.current;
    anchor.current = null;
    const { top, height, width } = page.getBoundingClientRect();
    window.scrollBy(0, top + y * height - window.innerHeight / 2);
    const scroller = page.parentElement!;
    scroller.scrollLeft = x * width - scroller.clientWidth / 2;
  }, [zoom]);
  return () => {
    const middle = window.innerHeight / 2;
    const page = [...document.querySelectorAll(".page")].find((candidate) => {
      const { top, bottom } = candidate.getBoundingClientRect();
      return top <= middle && bottom >= middle;
    });
    if (!page) return;
    const { top, height, width } = page.getBoundingClientRect();
    const scroller = page.parentElement!;
    const x = (scroller.scrollLeft + scroller.clientWidth / 2) / width;
    anchor.current = { page, x, y: (middle - top) / height };
  };
}

/** Goes to the first place below the middle of the window, or back to the first one. */
function showNext(places: PlacedBox[]): void {
  const pages = [...new Set(places.map(({ page }) => page))];
  const elements = pages.map((page) => document.getElementById(`page-${page}`)!);
  const next = elements.find((page) => page.getBoundingClientRect().top > window.innerHeight / 2);
  (next ?? elements[0])?.scrollIntoView({ block: "start" });
}

function placesOf(mark: Mark, pages: PageView[]): PlacedBox[] {
  return mark.kind === "term" ? findTerm(pages, mark.term) : [{ page: mark.page, box: mark.box }];
}

function countPlaces(count: number): string {
  return `${count} ${count === 1 ? "place" : "places"}`;
}

function contains(outer: Box, { left, right, top, bottom }: Box): boolean {
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  return x >= outer.left && x <= outer.right && y >= outer.top && y <= outer.bottom;
}

function toBox({ left, top, right, bottom }: Box): Box {
  return { left, top, right, bottom };
}
