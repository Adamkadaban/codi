export type DocumentType = "report" | "presentation" | "scoring-feedback";
export type CompetitionStage = "regional" | "globals";
export type DocumentSource = "upload" | "portal";
export type SlotId = `${CompetitionStage}-${DocumentType}`;

export interface DocumentRequirement {
  type: DocumentType;
  stage: CompetitionStage;
  source: DocumentSource;
}

export interface CompetitionConfig {
  name: string;
  season: string;
  teams: string[];
  /** What the season's fictional client is called, in any spelling teams use. */
  clientNames?: string[];
  documents: DocumentRequirement[];
  portal: PortalConfig;
}

export interface PortalConfig {
  url: string;
  /** A sign-in is over once the browser is back on the portal and no longer on this page. */
  loginPath: string;
  /** The page that names the teams an account belongs to. */
  teamPath: string;
  /** Only needed if feedback comes from the portal. */
  feedbackPath?: string;
  selectors: {
    usernameInput: string;
    passwordInput: string;
    loginButton: string;
    teamName: string;
    /** Links to PDFs. Those that mention "regional" are for that round, all others for Globals. */
    feedbackLink?: string;
  };
}

export interface PortalCredentials {
  username: string;
  password: string;
}

export interface PortalFeedback {
  stage: CompetitionStage;
  data: Buffer;
}

export interface PortalResult {
  /** Every team the account belongs to, which can include some that are not in Globals. */
  teamNames: string[];
  feedback: PortalFeedback[];
}

/** What happens to an upload before its draft is ready. */
export type DraftProgress =
  | { teamsAhead: number }
  | { stage: CompetitionStage; type: DocumentType; page: number; pageCount: number };

/**
 * What the local model made of a document. "wrong" blocks submission, "unsure" is only shown, because the
 * operator cannot see documents and so nobody could overrule a mistake.
 */
export interface DocumentCheck {
  verdict: "ok" | "unsure" | "wrong";
  reason: string;
  /** People and schools still named after redaction. Shown only to the team itself. */
  names: string[];
}

export interface DocumentMetadata {
  id: string;
  /** Names the stored file. It changes with every edit, while `id` stays. */
  blobId: string;
  teamId: string;
  type: DocumentType;
  stage: CompetitionStage;
  filename: string;
  sizeBytes: number;
  sha256: string;
  redactionCount: number;
  /** How many characters could be read before anything was blacked out, and how many still can. */
  textLength: { original: number; left: number };
  /** Numbers of the pages with text too small or blurry to search. */
  unclearPages: number[];
  /** Null while the check is still running. */
  check: DocumentCheck | null;
  /** Whether the team has looked through this version. */
  isReviewed: boolean;
}

export type ReleaseStatus = "private" | "releasing" | "released";

export interface TeamSubmission {
  documents: DocumentMetadata[];
  submittedAt: string;
  /** Set once the submission is in the permanent ledger. Until then it counts for nothing. */
  isRecorded: boolean;
}

export interface TeamRecord {
  teamId: string;
  teamName: string;
  accessKeyHash: string;
  draft: DocumentMetadata[] | null;
  /** Whether an older version of the draft turned up in the storage, so that nothing counts as reviewed. */
  wasRestored?: boolean;
  /** The names to black out in the draft, for files that are replaced later. Empty once submitted. */
  terms: string[];
  submission: TeamSubmission | null;
}

export interface CompetitionState {
  version: 1;
  teams: Record<string, TeamRecord>;
  release: { status: ReleaseStatus; releasedAt: string | null };
}
