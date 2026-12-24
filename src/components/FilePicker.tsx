"use client";

import { useState } from "react";

import { fileSize } from "@/lib/labels";

interface FilePickerProps {
  name: string;
  label: string;
  onPick?: (file: File) => void;
}

/** A file input that shows its choice in the site's own style and stays usable with a keyboard. */
export function FilePicker({ name, label, onPick }: FilePickerProps) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <div className="pick">
      <span className="pick-name" id={`${name}-name`}>
        {label}
      </span>
      <input
        id={name}
        name={name}
        type="file"
        required
        accept=".pdf"
        className="visually-hidden"
        aria-labelledby={`${name}-name`}
        onChange={(event) => {
          const chosen = event.target.files?.[0] ?? null;
          setFile(chosen);
          if (chosen) onPick?.(chosen);
        }}
      />
      <label htmlFor={name} aria-hidden="true">
        <span className={file ? "link-button" : "button compact"}>
          {file ? "Change" : "Choose PDF"}
        </span>
      </label>
      {file && (
        <span className="pick-file small">
          {file.name}, {fileSize(file.size)}
        </span>
      )}
    </div>
  );
}
