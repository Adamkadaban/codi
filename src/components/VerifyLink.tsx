/** Opens separately so that checking the server never costs someone a half-filled form. */
export function VerifyLink({ children }: { children: string }) {
  return (
    <a href="/verify" target="_blank" rel="noreferrer">
      {children}
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
