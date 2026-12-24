import { currentWarning } from "@/lib/http/runtime";

/** On top of every page, so that nobody enters real data on a server that isn't meant for it. */
export function ServerWarning() {
  const warning = currentWarning();
  if (!warning) return null;
  return (
    <div className="notice">
      <p>
        {warning === "unprotected"
          ? "Local development mode (no hardware TEE protection). Do not enter real credentials or documents."
          : "Demo instance connected to a mock CPTC portal. Do not enter real credentials or documents."}
      </p>
    </div>
  );
}
