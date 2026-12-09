# TrustVault Threat Model & Security Guarantees (G1–G5)

This document maps concrete adversarial attack vectors against TrustVault to the server-side mitigations implemented in code and the automated tests that verify each guarantee.

---

## Security Guarantees Summary

| Guarantee | Property | Primary Enforcement |
| :--- | :--- | :--- |
| **G1** | No unauthorised access & zero document-existence leakage | `src/lib/authz.ts`, `src/lib/storage.ts`, `src/app/api/documents/[id]/*` |
| **G2** | Immediate share revocation & zero stale cache persistence | `src/app/api/documents/[id]/share/[userId]/route.ts`, `src/app/api/documents/[id]/content/route.ts` |
| **G3** | Strict least-privilege permission enforcement (`VIEW` vs `DOWNLOAD` vs `MANAGE`) | `src/lib/authz.ts`, `src/app/api/documents/[id]/content/route.ts`, `src/app/api/documents/[id]/share/route.ts` |
| **G4** | Owner/Admin-only management, sharing, revocation, and deletion | `src/lib/authz.ts`, `src/app/api/documents/[id]/route.ts`, `src/app/api/documents/[id]/shares/route.ts` |
| **G5** | Complete, append-only, tamper-evident SHA-256 hash-chained audit trail | `src/lib/audit.ts`, `src/app/api/audit/route.ts`, `prisma/schema.prisma` |

---

## Threat Matrix

### 1. Horizontal Privilege Escalation / IDOR via Document ID Guessing (G1)
- **Attack Vector:** An authenticated user (`User B`) iterates or guesses CUIDs on `GET /api/documents/[id]` or `GET /api/documents/[id]/content` (`?disposition=inline` or `?disposition=attachment`) to read files belonging to `User A` or probe whether a specific document ID exists (`403` vs `404` oracle). Unauthenticated callers also probe endpoints directly.
- **Mitigation in Code:**
  - `src/lib/auth.ts` (`authenticateRequest`) enforces a valid server-side session on every document endpoint and returns `401 Unauthorized` before any document lookup occurs.
  - `src/lib/authz.ts` (`authorizeDocumentAccess`) acts as the single server-side authorization gate across `GET /api/documents/[id]` and `GET /api/documents/[id]/content`. Both non-existent documents and existing documents where the user has no ownership, admin role, or active `DocumentShare` return the exact same `{ allowed: false, status: 404, error: "Document not found" }` response.
- **Verification Test:**
  - `tests/security.test.ts`: `G1 (No Unauthorised Access): returns identical 404 for unshared user and non-existent CUID, and 401 when unauthenticated`
  - `tests/authz.test.ts`: `does not leak document existence between unshared user and missing document for VIEW` (and `DOWNLOAD`, `MANAGE`), `denies unauthenticated user (null/undefined/empty) for VIEW without querying documents`

---

### 2. Direct Storage URL / Bucket Enumeration Bypass (G1)
- **Attack Vector:** An attacker tries to bypass application authorization by accessing a public S3/Supabase URL, guessing predictable storage paths/filenames, exploiting path traversal (`../`) in storage keys, or reading internal `storageKey` values from API responses.
- **Mitigation in Code:**
  - `src/lib/storage.ts` (`putObject`, `getObject`, `deleteObject`) keeps object storage completely private and never generates or returns public URLs or pre-signed URLs. All bytes flow exclusively through `GET /api/documents/[id]/content`.
  - `src/app/api/documents/upload/route.ts` generates a random `crypto.randomUUID()` `storageKey` (decoupled from `originalFilename` and `Document.id`) and validates MIME types and size (10 MB max).
  - `src/app/api/documents/route.ts`, `src/app/api/documents/upload/route.ts`, and `src/app/api/documents/[id]/route.ts` use explicit Prisma `select` projections that never return `storageKey` to clients.
  - `src/lib/storage.ts` (`validateStorageKey`, `resolveLocalPath`) enforces `^[a-zA-Z0-9._-]+$` and verifies resolved paths stay strictly inside `.vault_storage/`.
- **Verification Test:**
  - `tests/documents.test.ts`: `writes, reads, and deletes objects cleanly without exposing URLs`, `rejects path traversal keys`, `uploads a valid document, records UPLOAD audit log, and lists owned/shared docs`

---

### 3. Post-Revocation Replay & Browser/CDN Cache Persistence (G2)
- **Attack Vector:** After `User A` revokes `User B`'s share, `User B` replays the previously captured `GET /api/documents/[id]/content` URL with the same session cookie, or relies on a browser/proxy cache to serve previously fetched document bytes.
- **Mitigation in Code:**
  - `src/app/api/documents/[id]/share/[userId]/route.ts` (`DELETE`) deletes the `DocumentShare` record immediately inside a Postgres transaction and appends a `REVOKE` entry to `AuditLog`.
  - Every subsequent `GET /api/documents/[id]/content` request re-queries Postgres via `authorizeDocumentAccess(userId, id, requiredAction)`—no permission claims are cached in cookies or tokens—so revoked users immediately receive `404`.
  - `src/app/api/documents/[id]/content/route.ts` sets `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff` on all responses, preventing browsers and intermediate caches from storing or replaying responses.
  - `src/app/documents/[id]/page.tsx` overlays a repeating diagonal watermark displaying the active viewer's email and timestamp across the viewport.
- **Verification Test:**
  - `tests/security.test.ts`: `G2 (Immediate Revocation): replaying exact request after share revocation returns 404 with strict no-cache headers`
  - `tests/documents.test.ts`: `enforces share permissions on proxy streaming, logs VIEW/DOWNLOAD, and revokes instantaneously`

---

### 4. Client-Side UI Bypass (`?disposition=attachment` Query Tampering & Self-Escalation via `/share`) (G3)
- **Attack Vector:** A recipient with `VIEW`-only permission hides or ignores the UI restrictions and manually requests `GET /api/documents/[id]/content?disposition=attachment` to download the file, or sends `POST /api/documents/[id]/share` with `{ email: ownEmail, permission: "DOWNLOAD" }` to escalate their own permission.
- **Mitigation in Code:**
  - `src/app/api/documents/[id]/content/route.ts` maps `disposition=attachment` strictly to `authorizeDocumentAccess(userId, id, "DOWNLOAD")` and `disposition=inline` to `"VIEW"`. `VIEW`-only shares fail `"DOWNLOAD"` with `403 Forbidden`.
  - `src/app/api/documents/[id]/share/route.ts` enforces `authorizeDocumentAccess(userId, id, "MANAGE")` before validating or upserting shares, rejecting any shared recipient (`VIEW` or `DOWNLOAD`) with `403 Forbidden`. It also explicitly blocks self-sharing (`recipient.id === auth.session.user.id`) and sharing with the document owner.
- **Verification Test:**
  - `tests/security.test.ts`: `G3 (Strict Permission Enforcement): blocks ?disposition=attachment and self-escalation via /share for VIEW-only recipients`
  - `tests/authz.test.ts`: `VIEW-shared user fails DOWNLOAD`, `VIEW-shared user fails MANAGE`, `DOWNLOAD-shared user fails MANAGE`

---

### 5. Unauthorized Deletion / Share Manipulation by Collaborators (G4)
- **Attack Vector:** A collaborator who holds legitimate `DOWNLOAD` permission tries to delete the document (`DELETE /api/documents/[id]`), inspect recipients (`GET /api/documents/[id]/shares`), or revoke another collaborator's share (`DELETE /api/documents/[id]/share/[userId]`).
- **Mitigation in Code:**
  - `src/lib/authz.ts` (`authorizeDocumentAccess(..., "MANAGE")`) restricts `MANAGE` exclusively to the document owner (`document.ownerId === user.id`) and `Role.ADMIN`. All shared users (`VIEW` and `DOWNLOAD`) fail `MANAGE` with `403 Forbidden`.
  - `src/app/api/documents/[id]/route.ts` (`DELETE`), `src/app/api/documents/[id]/shares/route.ts` (`GET`), `src/app/api/documents/[id]/share/route.ts` (`POST`), and `src/app/api/documents/[id]/share/[userId]/route.ts` (`DELETE`) all enforce `MANAGE` before performing any mutation or read.
- **Verification Test:**
  - `tests/security.test.ts`: `G4 (Owners Only): collaborator with DOWNLOAD permission cannot revoke other shares or delete the document`
  - `tests/authz.test.ts`: `DOWNLOAD-shared user fails MANAGE`, `OWNER passes MANAGE`, `ADMIN passes MANAGE`

---

### 6. Audit Log Database Tampering, Row Deletion, or Concurrent Hash Chain Forking (G5)
- **Attack Vector:** A malicious insider or attacker with direct database access executes raw SQL `UPDATE` or `DELETE` statements on `audit_logs` to cover up unauthorized access (`VIEW` → `DOWNLOAD`, modifying `metadata`, deleting a `SHARE` record), or concurrent requests race to read the same head hash and fork the chain. Additionally, deleting a `Document` row could cascade-delete or null out `AuditLog.documentId` and corrupt history.
- **Mitigation in Code:**
  - `src/lib/audit.ts` (`createAuditLog`) acquires a PostgreSQL transaction-scoped advisory lock (`SELECT pg_advisory_xact_lock(74829104)`) so appends are strictly serialized and `prevHash -> rowHash` never forks under concurrency.
  - `computeAuditRowHash` computes a deterministic SHA-256 digest over `{ prevHash, actorId, action, documentId, metadata (recursively key-sorted), createdAt (ISO-8601) }`.
  - `verifyAuditChain()` reads every `AuditLog` row ordered by `id ASC`, verifies `prevHash` continuity (`null` for genesis, prior `rowHash` thereafter), recomputes `rowHash`, and reports `{ valid: false, brokenAtId, reason }` on the first discrepancy.
  - `prisma/schema.prisma` stores `AuditLog.documentId` without a cascading or `ON DELETE SET NULL` foreign key, and no `update`/`delete`/`upsert` helpers for `AuditLog` exist anywhere in `src/`.
  - `src/app/api/audit/route.ts` (`GET /api/audit`) returns scoped audit events (`ADMIN`: all events; `USER`: own `LOGIN`s + events on currently owned documents) alongside the global `verifyAuditChain()` result.
- **Verification Test:**
  - `tests/security.test.ts`: `G5 (Complete, Append-Only, Tamper-Evident Audit Trail): logs full lifecycle and detects raw SQL tampering with exact brokenAtId`
  - `tests/audit.test.ts`: `maintains strict prevHash -> rowHash linkage and verifies across multiple events`, `detects tampering when \`action\` is modified`, `detects tampering when \`metadata\` is modified`, `detects tampering when \`prevHash\` is modified`, `detects a deleted middle row via prevHash linkage break`

---

### 7. Session Hijacking / Token Database Leak / User Enumeration Timing Attacks (Supporting Auth Controls)
- **Attack Vector:** An attacker reads the `sessions` table via SQL injection/backup leak to hijack active sessions, exploits XSS to read session cookies via `document.cookie`, executes CSRF against state-changing endpoints, or uses login response timing differences to enumerate valid user emails.
- **Mitigation in Code:**
  - `src/lib/auth.ts` (`createSession`, `hashSessionToken`, `getSessionFromToken`) generates 256-bit random tokens (`crypto.randomBytes(32)`) and persists only the SHA-256 `tokenHash` in PostgreSQL (`Session.tokenHash` unique); raw tokens are never stored in the database.
  - `setSessionCookie` sets `httpOnly: true`, `secure: process.env.NODE_ENV === "production"`, and `sameSite: "strict"`, preventing client-side JS access and cross-site cookie submission.
  - `POST /api/auth/logout` immediately deletes the `Session` row from PostgreSQL (`invalidateSessionByToken`) and expires the cookie.
  - `POST /api/auth/login` runs `verifyDummyPassword` (`bcryptjs.compare` against a valid 60-char bcrypt hash) when an email does not exist and always returns a generic `401` (`"Invalid email or password"`), preventing timing-based email enumeration.
  - `POST /api/auth/signup` always assigns `Role.USER`, ignoring any client-supplied role.
- **Verification Test:**
  - `src/app/api/auth/login/route.ts`, `src/app/api/auth/signup/route.ts`, `src/app/api/auth/logout/route.ts`, `src/app/api/auth/me/route.ts` (and verified via `tests/security.test.ts` signup/login session cookies + live DB smoke tests).
