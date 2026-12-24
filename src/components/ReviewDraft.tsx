"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { documentLabel, fileSize, slotOf } from "@/lib/labels";
import type { DocumentMetadata, DocumentRequirement, DraftProgress } from "@/lib/types";

import { callApi, messageOf, replaceFile } from "./api";
import { pageList } from "./marks";

const CHECK_POLL_MS = 4000;

interface ReviewDraftProps {
  documents: DocumentMetadata[];
  requirements: DocumentRequirement[];
  isLastTeam: boolean;
}

/** Lists the files of a draft with what is left to do for each, and submits them. */
export function ReviewDraft({ documents, requirements, isLastTeam }: ReviewDraftProps) {
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingSubmit, setConfirmingSubmit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isChecking = documents.some(({ check }) => !check);
  useEffect(() => {
    if (!isChecking) return;
    const timer = setInterval(() => router.refresh(), CHECK_POLL_MS);
    return () => clearInterval(timer);
  }, [isChecking, router]);

  async function act(path: string, init: RequestInit, next: string) {
    setBusy(true);
    setError(null);
    try {
      await callApi(path, init);
      router.push(next);
      router.refresh();
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
      router.refresh();
    }
  }

  function submit() {
    const hashes = documents.map(({ sha256 }) => sha256);
    const body = JSON.stringify({ hashes, expectsRelease: isLastTeam });
    void act("/api/submission/confirm", { method: "POST", body }, "/library?submitted");
  }

  const blocker = findBlocker(documents);
  const next = documents.find(({ isReviewed, check }) => !isReviewed && check?.verdict !== "wrong");
  return (
    <>
      <table className="files stacked section">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Notes</th>
            <th scope="col">
              <span className="visually-hidden">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {documents.map((document) => (
            <FileRow
              key={document.id}
              document={document}
              isNext={document === next}
              canReplace={requirements.some(
                (item) => slotOf(item) === slotOf(document) && item.source === "upload",
              )}
            />
          ))}
        </tbody>
      </table>

      <section className="section" aria-labelledby="submit-title">
        <h2 id="submit-title">Submit</h2>
        <p>
          {isLastTeam ? (
            <>
              You are the last remaining team on the roster.{" "}
              <strong>Submitting will immediately publish all teams&apos; documents</strong>,
              including yours, under each team&apos;s name.
            </>
          ) : (
            <>
              Once submitted, your documents are shared under your team&apos;s name with other teams
              that have submitted, and made public once all rostered teams submit.
            </>
          )}{" "}
          Submissions are final and cannot be withdrawn.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {confirmingSubmit && !blocker ? (
          <div className="actions">
            <strong>Confirm final submission of all {documents.length} documents?</strong>
            <button type="button" className="button" disabled={busy} onClick={submit}>
              {busy ? "Submitting..." : "Confirm submission"}
            </button>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={() => setConfirmingSubmit(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={blocker !== null}
              onClick={() => setConfirmingSubmit(true)}
            >
              Submit documents
            </button>
            <span role="status" className="muted">
              {blocker}
            </span>
          </div>
        )}
      </section>

      <div className="section">
        {confirmingDelete ? (
          <>
            <p>
              Discard this draft and delete all {documents.length} uploaded files? You will need to
              re-upload to start over.
            </p>
            <div className="actions">
              <button
                type="button"
                className="button compact"
                disabled={busy}
                onClick={() => void act("/api/submission", { method: "DELETE" }, "/submit")}
              >
                Confirm discard
              </button>
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => setConfirmingDelete(false)}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="link-button danger"
            onClick={() => setConfirmingDelete(true)}
          >
            Discard draft
          </button>
        )}
      </div>
    </>
  );
}

interface FileRowProps {
  document: DocumentMetadata;
  canReplace: boolean;
  /** Whether this is the file to look through next. */
  isNext: boolean;
}

function FileRow({ document, canReplace, isNext }: FileRowProps) {
  const router = useRouter();
  const [progress, setProgress] = useState<DraftProgress | "started" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = documentLabel(document);
  const isWrong = document.check?.verdict === "wrong";

  async function replace(file: File) {
    setError(null);
    setProgress("started");
    try {
      await replaceFile(document.id, file, setProgress);
      router.refresh();
    } catch (failure) {
      setError(messageOf(failure));
    }
    setProgress(null);
  }

  return (
    <tr>
      <th scope="row">
        {label}
        <span className="note">{fileSize(document.sizeBytes)}</span>
        {canReplace && !progress && (
          <label className="link-button note">
            Replace PDF
            <span className="visually-hidden"> for {label.toLowerCase()}</span>
            <input
              type="file"
              accept=".pdf"
              className="visually-hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void replace(file);
              }}
            />
          </label>
        )}
      </th>
      <td>
        {progress ? (
          <p role="status">{describeReplacing(progress)}</p>
        ) : (
          <FileNotes document={document} />
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </td>
      <td>
        {!progress && !isWrong && (
          <Link
            href={`/review/${slotOf(document)}`}
            className={isNext ? "button compact" : undefined}
          >
            {document.isReviewed ? "Re-open" : "Review"}
            <span className="visually-hidden"> {label}</span>
          </Link>
        )}
      </td>
    </tr>
  );
}

/** Names only what needs a decision. A file without problems says just that it was checked. */
function FileNotes({ document }: { document: DocumentMetadata }) {
  const { check, unclearPages, isReviewed, type } = document;
  if (check?.verdict === "wrong") return <p className="error">{check.reason}</p>;
  const isQuiet =
    !isReviewed && check?.verdict === "ok" && check.names.length === 0 && unclearPages.length === 0;
  return (
    <>
      {isReviewed && <p>Reviewed.</p>}
      {check && check.names.length > 0 && (
        <p>
          Unredacted names detected: <span className="marked">{check.names.join(", ")}</span>
        </p>
      )}
      {unclearPages.length > 0 && (
        <p>
          Low-confidence OCR: {unclearPages.length === 1 ? "page" : "pages"}{" "}
          {pageList(unclearPages)}
        </p>
      )}
      {check?.verdict === "unsure" && (
        <p>
          {check.reason} You can still submit this file; it will carry a validation warning in the
          library.
        </p>
      )}
      {isQuiet && <p className="muted">No issues detected. Review pages to confirm.</p>}
      {!check && (
        <p className="muted">
          Validating {type} format and scanning for unredacted names (about a minute).
        </p>
      )}
    </>
  );
}

function describeReplacing(progress: DraftProgress | "started"): string {
  if (progress === "started") return "Uploading...";
  if ("page" in progress) return `Redacting page ${progress.page} of ${progress.pageCount}`;
  return `Queued (${progress.teamsAhead} ${progress.teamsAhead === 1 ? "team" : "teams"} ahead)`;
}

/** Says what still has to happen before the draft can be submitted. */
function findBlocker(documents: DocumentMetadata[]): string | null {
  const wrong = documents.find(({ check }) => check?.verdict === "wrong");
  if (wrong) return `Replace ${documentLabel(wrong).toLowerCase()} before submitting`;
  const open = documents.filter(({ isReviewed }) => !isReviewed).length;
  if (open > 0) return `${open} ${open === 1 ? "document" : "documents"} left to review`;
  if (documents.some(({ check }) => !check)) return "Waiting for document validation to finish";
  return null;
}
