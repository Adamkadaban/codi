"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { documentLabel } from "@/lib/labels";
import type { DocumentRequirement, DraftProgress } from "@/lib/types";

import { messageOf, uploadDraft } from "./api";
import { FilePicker } from "./FilePicker";
import { UploadProgress } from "./UploadProgress";
import { VerifyLink } from "./VerifyLink";

export function SubmitForm({ requirements }: { requirements: DocumentRequirement[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DraftProgress | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const uploads = requirements.filter(({ source }) => source === "upload");
  const isFetching = requirements.some(({ source }) => source === "portal");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    setError(null);
    setBusy(true);
    setProgress(null);
    try {
      await uploadDraft(body, setProgress);
      router.push("/review");
      router.refresh();
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
      requestAnimationFrame(() => errorRef.current?.focus());
    }
  }

  return (
    <>
      {busy && <UploadProgress progress={progress} requirements={requirements} />}
      <div className="split" hidden={busy}>
        <div>
          <h1>Upload documents</h1>
          <p>
            Uploads are saved as a private draft first so your team can inspect every page and
            adjust redactions before submitting.
          </p>
        </div>
        <form onSubmit={submit}>
          <fieldset>
            <legend>Files</legend>
            <p className="muted small">
              PDF only, up to 40 MB per file. Export slide decks to PDF before uploading.
            </p>
            {uploads.map((requirement) => (
              <FilePicker
                key={documentLabel(requirement)}
                name={`${requirement.stage}-${requirement.type}`}
                label={documentLabel(requirement)}
              />
            ))}
          </fieldset>

          <fieldset>
            <legend>Names to redact</legend>
            <p className="muted small" id="terms-hint">
              Teammate names, handles, and university names (one per line). Emails, phone numbers,
              and SSNs are detected automatically.
            </p>
            <div className="field wide">
              <label htmlFor="terms" className="visually-hidden">
                Names to redact
              </label>
              <textarea
                id="terms"
                name="terms"
                aria-describedby="terms-hint"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend>CPTC portal login</legend>
            <p className="muted small">
              Used once in memory to verify your team
              {isFetching && " and download your scoring feedback"}, then discarded.{" "}
              <VerifyLink>Verify the server first</VerifyLink>.
            </p>
            <div className="field">
              <label htmlFor="username">Username or email</label>
              <input
                id="username"
                name="username"
                required
                autoComplete="off"
                autoCapitalize="none"
              />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input id="password" name="password" type="password" required autoComplete="off" />
            </div>
          </fieldset>

          {error && (
            <p ref={errorRef} tabIndex={-1} role="alert" className="error">
              {error}
            </p>
          )}
          <button type="submit" className="button">
            Upload and redact
          </button>
        </form>
      </div>
    </>
  );
}
