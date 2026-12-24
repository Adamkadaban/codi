"use client";

import { useState, useSyncExternalStore } from "react";

import { readNewAccessKey } from "./api";

const subscribe = () => () => undefined;

/** Explains how teammates get in, with the key itself in the browser that received it. */
export function TeamKey() {
  const accessKey = useSyncExternalStore(subscribe, readNewAccessKey, () => null);
  const [copyResult, setCopyResult] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(accessKey!);
      setCopyResult("Copied.");
    } catch {
      setCopyResult("Clipboard unavailable. Select and copy the key manually.");
    }
  }

  return (
    <details open={accessKey ? true : undefined}>
      <summary>{accessKey ? "Save your team key" : "Share access with teammates"}</summary>
      {accessKey ? (
        <>
          <p>
            Use this key under <em>Sign in</em> to open your team&apos;s draft or library from
            another browser, or share it with teammates. It is only shown in this tab.
          </p>
          <code className="access-key">{accessKey}</code>
          <button type="button" className="link-button" onClick={() => void copy()}>
            Copy key
          </button>{" "}
          <span role="status">{copyResult}</span>
        </>
      ) : (
        <p>
          Teammates can open <em>Sign in</em> and enter the team key generated at upload. If the key
          is lost, any team member can issue a replacement key using their CPTC portal login.
        </p>
      )}
    </details>
  );
}
