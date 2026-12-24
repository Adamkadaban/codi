"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { callApi, messageOf, rememberNewAccessKey } from "./api";
import { VerifyLink } from "./VerifyLink";

export function SignInForm() {
  const router = useRouter();
  const [usePortal, setUsePortal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError(null);
    try {
      const { accessKey } = await callApi<{ accessKey?: string }>("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      if (accessKey) rememberNewAccessKey(accessKey);
      router.refresh();
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={signIn}>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {usePortal ? (
        <>
          <p>
            Authenticate with your CPTC portal login to issue a new team key and revoke the previous
            one. Teammates using the old key will need the new one.{" "}
            <VerifyLink>Verify the server first</VerifyLink>.
          </p>
          <div className="field">
            <label htmlFor="username">Portal username</label>
            <input
              id="username"
              name="username"
              required
              autoComplete="off"
              autoCapitalize="none"
            />
          </div>
          <div className="field">
            <label htmlFor="password">Portal password</label>
            <input id="password" name="password" type="password" required autoComplete="off" />
          </div>
        </>
      ) : (
        <>
          <p>Enter the team key generated when your team uploaded its documents.</p>
          <div className="field">
            <label htmlFor="accessKey">Team key</label>
            <input id="accessKey" name="accessKey" type="password" required autoComplete="off" />
          </div>
        </>
      )}
      <div className="actions">
        <button type="submit" className="button" disabled={busy}>
          {busy ? "Signing in..." : usePortal ? "Issue new key and sign in" : "Sign in"}
        </button>
        <button type="button" className="link-button" onClick={() => setUsePortal(!usePortal)}>
          {usePortal ? "Sign in with a team key" : "Lost your team key?"}
        </button>
      </div>
    </form>
  );
}
