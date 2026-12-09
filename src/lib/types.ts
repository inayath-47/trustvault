export type UserRole = "USER" | "ADMIN";
export type SharePermissionType = "VIEW" | "DOWNLOAD";
export type AuditActionType =
  | "LOGIN"
  | "UPLOAD"
  | "SHARE"
  | "REVOKE"
  | "VIEW"
  | "DOWNLOAD"
  | "DELETE";

export interface CurrentUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface OwnedDocumentItem {
  id: string;
  ownerId: string;
  ownerEmail: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  shareCount: number;
}

export interface SharedDocumentItem {
  id: string;
  ownerId: string;
  ownerEmail: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  permission: SharePermissionType;
  sharedAt: string;
}

export interface DocumentShareItem {
  id: string;
  userId: string;
  email: string;
  permission: SharePermissionType;
  grantedBy: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: number;
  actorId: string;
  actorEmail: string;
  action: AuditActionType;
  documentId: string | null;
  documentTitle: string | null;
  metadata: Record<string, unknown>;
  prevHash: string | null;
  rowHash: string;
  createdAt: string;
}

export interface AuditVerification {
  valid: boolean;
  brokenAtId?: number;
  reason?: string;
  totalRecords: number;
  headHash: string | null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
