export interface StoredBlob {
  data: Buffer;
  etag: string;
}

export interface WriteCondition {
  /** Only write if the blob still has this etag; `null` means it must not exist yet. */
  ifMatch: string | null;
}

export interface StorageBackend {
  read(path: string): Promise<StoredBlob | null>;
  write(path: string, data: Buffer, condition?: WriteCondition): Promise<void>;
  remove(path: string): Promise<void>;
  /** Writes to the world-readable area. */
  publish(path: string, data: Buffer, contentType: string): Promise<void>;
}

export class WriteConflictError extends Error {
  constructor(path: string) {
    super(`Blob changed concurrently: ${path}`);
    this.name = "WriteConflictError";
  }
}
