const USER_FACING = Symbol.for("coordinated-disclosure.user-facing-error");

/** A failure the caller can act on; `message` is safe to show to end users. */
export class UserFacingError extends Error {
  readonly [USER_FACING] = true;
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = new.target.name;
  }
}

/** Next.js bundles this module more than once, so `instanceof` misses errors from another bundle. */
export function isUserFacing(error: unknown): error is UserFacingError {
  return error instanceof Error && USER_FACING in error;
}

export class InvalidUploadError extends UserFacingError {
  constructor(message: string) {
    super(message, 400);
  }
}

export class PortalAuthError extends UserFacingError {
  constructor(message: string) {
    super(message, 401);
  }
}

export class AccessDeniedError extends UserFacingError {
  constructor(message: string) {
    super(message, 403);
  }
}

export class NotFoundError extends UserFacingError {
  constructor(message: string) {
    super(message, 404);
  }
}

export class ConflictError extends UserFacingError {
  constructor(message: string) {
    super(message, 409);
  }
}

export class RedactionError extends UserFacingError {
  constructor(message: string) {
    super(message, 422);
  }
}

export class BusyError extends UserFacingError {
  constructor(message: string) {
    super(message, 429);
  }
}

export class PortalScrapeError extends UserFacingError {
  constructor(message: string) {
    super(message, 502);
  }
}

/** The storage does not match the permanent record of submissions, so it is a copy or was rewound. */
export class StaleStorageError extends UserFacingError {
  constructor() {
    super(
      "This server's storage does not match the submission ledger. It may be a copy or a rolled-back version, so document access is halted. Tell the other teams.",
      503,
    );
  }
}

/** Shown on every page, also after a confirmation that could not be recorded yet, so it must fit all cases. */
export class LedgerUnavailableError extends UserFacingError {
  constructor() {
    super(
      "The submission ledger is unavailable. Try again later. If your team already confirmed, your submission is saved and will be recorded once the ledger is back.",
      503,
    );
  }
}

export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealError";
  }
}
