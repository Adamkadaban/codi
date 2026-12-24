import { readFileSync } from "node:fs";
import path from "node:path";

import { PORTAL_URL } from "./attestation/policy.ts";
import { ConfigError } from "./errors.ts";
import type { CompetitionConfig } from "./types.ts";

const DOCUMENT_TYPES = ["report", "presentation", "scoring-feedback"];
const STAGES = ["regional", "globals"];
const SOURCES = ["upload", "portal"];
const PORTAL_PATHS = ["loginPath", "teamPath"] as const;
const PORTAL_SELECTORS = ["usernameInput", "passwordInput", "loginButton", "teamName"] as const;

const configRoot = path.join(process.cwd(), "config");

/** Loads everything that differs between seasons from `config/<profile>.json`. */
export function loadConfig(profile: string, root = configRoot): CompetitionConfig {
  const config = readJson(path.join(root, `${profile}.json`));
  requireText(config, "name");
  requireText(config, "season");

  const teams = config.teams;
  if (!Array.isArray(teams) || teams.length === 0 || !teams.every(isText)) {
    throw new ConfigError("'teams' must be a non-empty list of names");
  }
  if (new Set(teams.map(teamSlug)).size !== teams.length) {
    throw new ConfigError("'teams' contains names that differ only in punctuation or case");
  }

  const clientNames = config.clientNames ?? [];
  if (!Array.isArray(clientNames) || !clientNames.every(isText)) {
    throw new ConfigError("'clientNames' must be a list of names");
  }

  const documents = config.documents;
  if (!Array.isArray(documents) || documents.length === 0) {
    throw new ConfigError("'documents' must be a non-empty list");
  }
  for (const document of documents as Record<string, unknown>[]) {
    requireOneOf(document, "type", DOCUMENT_TYPES);
    requireOneOf(document, "stage", STAGES);
    requireOneOf(document, "source", SOURCES);
  }
  const needsFeedback = documents.some(({ source }) => source === "portal");
  requirePortal(config.portal, needsFeedback);
  return config as unknown as CompetitionConfig;
}

function requirePortal(portal: unknown, needsFeedback: boolean): void {
  if (!isRecord(portal)) throw new ConfigError("'portal' must be an object");
  requireText(portal, "url");
  if (!PORTAL_URL.test(portal.url as string)) {
    throw new ConfigError("'url' must look like https://portal.example, without a path");
  }
  for (const key of PORTAL_PATHS) requireText(portal, key);
  const { selectors } = portal;
  if (!isRecord(selectors)) throw new ConfigError("'selectors' must be an object");
  for (const key of PORTAL_SELECTORS) requireText(selectors, key);
  if (!needsFeedback) return;
  requireText(portal, "feedbackPath");
  requireText(selectors, "feedbackLink");
}

export function normalizeTeamName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Names a team's folder in the public release; the roster check guarantees that it is unique. */
export function teamSlug(name: string): string {
  return normalizeTeamName(name).replace(/[^\p{L}\p{N}]+/gu, "-");
}

function readJson(file: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (cause) {
    throw new ConfigError(`Could not read ${file}`, { cause });
  }
  if (!isRecord(parsed)) throw new ConfigError(`${file} must contain an object`);
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function requireText(record: Record<string, unknown>, key: string): void {
  if (!isText(record[key])) throw new ConfigError(`'${key}' must be a non-empty string`);
}

function requireOneOf(record: Record<string, unknown>, key: string, allowed: string[]): void {
  if (!allowed.includes(record[key] as string)) {
    throw new ConfigError(`'${key}' must be one of: ${allowed.join(", ")}`);
  }
}
