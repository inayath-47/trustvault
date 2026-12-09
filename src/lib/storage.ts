import fs from "node:fs/promises";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const SAFE_STORAGE_KEY_REGEX = /^[a-zA-Z0-9._-]+$/;
const LOCAL_VAULT_ROOT = path.resolve(process.cwd(), ".vault_storage");

export class StorageObjectNotFoundError extends Error {
  constructor(storageKey: string) {
    super(`Storage object not found: ${storageKey}`);
    this.name = "StorageObjectNotFoundError";
  }
}

interface S3Config {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function getS3Config(): S3Config | null {
  const bucket = process.env.STORAGE_BUCKET?.trim();
  const endpoint = process.env.STORAGE_ENDPOINT?.trim();
  const accessKeyId = process.env.STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.STORAGE_SECRET_ACCESS_KEY?.trim();

  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    if (
      process.env.NODE_ENV === "production" ||
      process.env.VERCEL === "1"
    ) {
      throw new Error(
        "S3-compatible storage configuration (STORAGE_BUCKET, STORAGE_ENDPOINT, STORAGE_ACCESS_KEY_ID, STORAGE_SECRET_ACCESS_KEY) is required in production"
      );
    }
    return null;
  }

  return {
    bucket,
    endpoint,
    region: process.env.STORAGE_REGION?.trim() || "us-east-1",
    accessKeyId,
    secretAccessKey,
  };
}

let cachedS3Client: { key: string; client: S3Client } | null = null;

function getS3Client(config: S3Config): S3Client {
  const cacheKey = `${config.endpoint}|${config.region}|${config.accessKeyId}`;
  if (cachedS3Client && cachedS3Client.key === cacheKey) {
    return cachedS3Client.client;
  }

  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  cachedS3Client = { key: cacheKey, client };
  return client;
}

function validateStorageKey(storageKey: string): string {
  if (
    !storageKey ||
    storageKey === "." ||
    storageKey === ".." ||
    !SAFE_STORAGE_KEY_REGEX.test(storageKey)
  ) {
    throw new Error("Invalid storageKey");
  }
  return storageKey;
}

function resolveLocalPath(storageKey: string): string {
  const safeKey = validateStorageKey(storageKey);
  const resolved = path.resolve(LOCAL_VAULT_ROOT, safeKey);
  if (!resolved.startsWith(LOCAL_VAULT_ROOT + path.sep)) {
    throw new Error("Invalid storageKey path");
  }
  return resolved;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  return (
    err.code === "ENOENT" ||
    err.name === "NoSuchKey" ||
    err.name === "NotFound" ||
    err.$metadata?.httpStatusCode === 404
  );
}

/**
 * Stores private document bytes in S3-compatible / Supabase storage when
 * configured, or falls back to the local `.vault_storage/` directory.
 */
export async function putObject(
  storageKey: string,
  buffer: Buffer,
  mimeType: string
): Promise<void> {
  const safeKey = validateStorageKey(storageKey);
  const s3Config = getS3Config();

  if (s3Config) {
    const client = getS3Client(s3Config);
    await client.send(
      new PutObjectCommand({
        Bucket: s3Config.bucket,
        Key: safeKey,
        Body: buffer,
        ContentType: mimeType,
      })
    );
    return;
  }

  await fs.mkdir(LOCAL_VAULT_ROOT, { recursive: true });
  const filePath = resolveLocalPath(safeKey);
  await fs.writeFile(filePath, buffer);
}

/**
 * Reads private document bytes from storage for server-side proxy streaming.
 */
export async function getObject(storageKey: string): Promise<Buffer> {
  const safeKey = validateStorageKey(storageKey);
  const s3Config = getS3Config();

  if (s3Config) {
    const client = getS3Client(s3Config);
    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: s3Config.bucket,
          Key: safeKey,
        })
      );

      if (!response.Body) {
        throw new StorageObjectNotFoundError(safeKey);
      }

      const bytes = await response.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (error) {
      if (isNotFoundError(error)) {
        throw new StorageObjectNotFoundError(safeKey);
      }
      throw error;
    }
  }

  const filePath = resolveLocalPath(safeKey);
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new StorageObjectNotFoundError(safeKey);
    }
    throw error;
  }
}

/**
 * Deletes private document bytes from storage. Idempotent if already absent.
 */
export async function deleteObject(storageKey: string): Promise<void> {
  const safeKey = validateStorageKey(storageKey);
  const s3Config = getS3Config();

  if (s3Config) {
    const client = getS3Client(s3Config);
    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: s3Config.bucket,
          Key: safeKey,
        })
      );
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
    return;
  }

  const filePath = resolveLocalPath(safeKey);
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
}
