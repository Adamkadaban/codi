import { BlobServiceClient, RestError, type ContainerClient } from "@azure/storage-blob";

import {
  WriteConflictError,
  type StorageBackend,
  type StoredBlob,
  type WriteCondition,
} from "./backend.ts";
import { ManagedIdentity } from "./managed-identity.ts";

const PRIVATE_CONTAINER = "sealed";
const PUBLIC_CONTAINER = "released";

/** Azure Blob storage. Everything in the private container is sealed before it gets here. */
export class AzureStorage implements StorageBackend {
  private readonly privateContainer: ContainerClient;
  private readonly publicContainer: ContainerClient;

  constructor(accountName: string, identity: ManagedIdentity) {
    const service = new BlobServiceClient(`https://${accountName}.blob.core.windows.net`, identity);
    this.privateContainer = service.getContainerClient(PRIVATE_CONTAINER);
    this.publicContainer = service.getContainerClient(PUBLIC_CONTAINER);
  }

  async read(path: string): Promise<StoredBlob | null> {
    const blob = this.privateContainer.getBlockBlobClient(path);
    try {
      const response = await blob.download();
      const chunks: Buffer[] = [];
      for await (const chunk of response.readableStreamBody!) chunks.push(Buffer.from(chunk));
      return { data: Buffer.concat(chunks), etag: response.etag! };
    } catch (error) {
      if (error instanceof RestError && error.statusCode === 404) return null;
      throw error;
    }
  }

  async write(path: string, data: Buffer, condition?: WriteCondition): Promise<void> {
    const conditions = !condition
      ? undefined
      : condition.ifMatch === null
        ? { ifNoneMatch: "*" }
        : { ifMatch: condition.ifMatch };
    try {
      await this.privateContainer
        .getBlockBlobClient(path)
        .upload(data, data.length, { conditions });
    } catch (error) {
      if (error instanceof RestError && (error.statusCode === 412 || error.statusCode === 409)) {
        throw new WriteConflictError(path);
      }
      throw error;
    }
  }

  async remove(path: string): Promise<void> {
    await this.privateContainer.getBlockBlobClient(path).deleteIfExists();
  }

  async publish(path: string, data: Buffer, contentType: string): Promise<void> {
    await this.publicContainer.getBlockBlobClient(path).upload(data, data.length, {
      blobHTTPHeaders: { blobContentType: contentType },
    });
  }
}
