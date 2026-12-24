import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { SealError } from "./errors.ts";

const ALGORITHM = "aes-256-gcm";
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const FORMAT_VERSION = 1;

/** Derives an independent 256-bit key for one purpose from a master secret. */
export function deriveKey(master: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", master, "coordinated-disclosure", purpose, KEY_LENGTH));
}

/** Encrypts and authenticates `plaintext`, binding it to `context` so blobs cannot be swapped between paths. */
export function seal(key: Buffer, context: string, plaintext: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv).setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

/** Reverses {@link seal}; throws if the data, key or context does not match. */
export function open(key: Buffer, context: string, sealed: Buffer): Buffer {
  const headerLength = 1 + IV_LENGTH + TAG_LENGTH;
  if (sealed.length < headerLength || sealed[0] !== FORMAT_VERSION) {
    throw new SealError(`Not a sealed blob: ${context}`);
  }
  const iv = sealed.subarray(1, 1 + IV_LENGTH);
  const tag = sealed.subarray(1 + IV_LENGTH, headerLength);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH })
      .setAAD(Buffer.from(context, "utf8"))
      .setAuthTag(tag);
    return Buffer.concat([decipher.update(sealed.subarray(headerLength)), decipher.final()]);
  } catch {
    throw new SealError(`Sealed blob failed authentication: ${context}`);
  }
}
