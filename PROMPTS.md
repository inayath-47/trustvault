# AI Development Log (`PROMPTS.md`)

This log documents the six iterative build stages of **TrustVault**, including what was requested, what was generated, security/architectural issues caught during review, and the resulting fixes landed in the repository ([inayath-47/trustvault](https://github.com/inayath-47/trustvault)).

---

## Entry 1 — Relational Schema, Migrations & Prisma Singleton
- **Date:** `2026-12-09`
- **Commit:** [`a24eb47`](https://github.com/inayath-47/trustvault/commit/a24eb47)

**What I asked for**
Initialize a Next.js App Router + TypeScript + Tailwind CSS project named TrustVault, configure Prisma with PostgreSQL, create initial migrations for `User`, `Session`, `Document`, `DocumentShare`, and `AuditLog` (hash-chained with `prevHash` and `rowHash`), set up a `PrismaClient` singleton, and write a database seed script with one admin and two test users.

**What the AI produced**
- Generated `prisma/schema.prisma`, `prisma7.config.ts`, `prisma/migrations/20261209142345_init/migration.sql`, `src/lib/prisma.ts` (using `@prisma/adapter-pg` and `pg.Pool` cached on `globalThis`), and `prisma/seed.ts`.
- Modeled `AuditLog` with an autoincrement `id` sequence, `actorId`, `action`, nullable `documentId`, `metadata` (`JSONB`), `prevHash`, `rowHash`, and `createdAt`.

**What was wrong / risk identified**
- **The `AuditLog.documentId` foreign key trap:** A standard relational `@relation` from `AuditLog.documentId` to `Document.id` creates a hard architectural conflict once document deletion (`AuditAction.DELETE`) is supported:
  - `ON DELETE CASCADE` wipes historical `UPLOAD`, `SHARE`, and `VIEW` audit records whenever a document is deleted, destroying the audit trail and breaking `prevHash -> rowHash` chain continuity.
  - `ON DELETE SET NULL` mutates existing `AuditLog.documentId` values to `NULL` on document deletion, which invalidates `rowHash` verification for every historical row referencing that document.
  - `ON DELETE RESTRICT` blocks owners from deleting their own documents.

**What I did instead**
- Kept `AuditLog.documentId` in `prisma/schema.prisma` as an indexed, nullable scalar snapshot (`String?` with `@@index([documentId])`) without a cascading or `SET NULL` foreign key constraint, while keeping `actorId` constrained with `onDelete: Restrict`.
- Verified the initial migration and idempotent seed script (`admin@trustvault.local`, `alice@trustvault.local`, `bob@trustvault.local`) against a local `prisma dev` PostgreSQL server.

---

## Entry 2 — Server-Side Sessions & Centralized Authorization Engine
- **Date:** `2026-12-09`
- **Commit:** [`9ca81de`](https://github.com/inayath-47/trustvault/commit/9ca81de)

**What I asked for**
Implement server-side session authentication (`/api/auth/signup`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`) backed by the Postgres `Session` table (storing only SHA-256 `tokenHash`, HTTP-only `SameSite=Strict` cookies, `LOGIN` audit logging), build `authorizeDocumentAccess(userId, documentId, requiredAction)` in `src/lib/authz.ts`, and cover the full role/permission matrix with Vitest in `tests/authz.test.ts`.

**What the AI produced**
- Implemented `src/lib/auth.ts`, the four `/api/auth/*` route handlers, `src/lib/audit.ts` (initial `createAuditLog`), `src/lib/authz.ts`, `vitest.config.ts`, and 31 matrix unit tests in `tests/authz.test.ts`.
- Added dummy bcrypt comparison (`verifyDummyPassword`) on unknown-email login attempts to avoid user-enumeration timing leaks.

**What was wrong / risk identified**
1. **Existence-leakage oracle:** Returning `403 Forbidden` for an existing document that is not shared with a user versus `404 Not Found` for a non-existent document ID lets an authenticated attacker enumerate valid document CUIDs in the database.
2. **Vitest config ESM/TypeScript friction:** Using `vitest.config.ts` with ESM imports triggered Vite's native config-loader CJS/ESM warning during `vitest run` alongside Next.js's TypeScript configuration.

**What I did instead**
- Standardized `authorizeDocumentAccess` in `src/lib/authz.ts` so both non-existent documents and authenticated-but-unshared users return the exact same `{ allowed: false, status: 404, error: "Document not found" }` payload, while unauthenticated/unknown users fail early with `403` before querying `Document`, and `VIEW`-only shares requesting `DOWNLOAD`/`MANAGE` return `403`.
- Renamed `vitest.config.ts` to `vitest.config.mts` using `fileURLToPath` for clean ESM resolution and verified all 31 matrix tests, `tsc --noEmit`, `eslint`, and `next build`.

---

## Entry 3 — Tamper-Evident Hash-Chained Audit Trail & Read API
- **Date:** `2026-12-09`
- **Commit:** [`5aa9bdf`](https://github.com/inayath-47/trustvault/commit/5aa9bdf)

**What I asked for**
Extend `src/lib/audit.ts` with `verifyAuditChain()` to validate the entire `AuditLog` sequence from genesis (`id ASC`), enforce strict append-only discipline, expose `GET /api/audit` scoped by role (`ADMIN` vs `USER`), and write tampering tests in `tests/audit.test.ts`.

**What the AI produced**
- Added `verifyAuditChain()` returning `{ valid, brokenAtId, reason, totalRecords, headHash }`.
- Implemented `GET /api/audit` (`src/app/api/audit/route.ts`) with `Cache-Control: no-store`, role-based filtering (`ADMIN` sees all events; `USER` sees their own `LOGIN`s and events on documents they currently own), and `documentTitle` enrichment for still-existing documents.
- Added 12 tests in `tests/audit.test.ts`.

**What was wrong / risk identified**
- **Hash-chain fork under concurrency & JSONB key reordering:** If two concurrent requests (e.g., simultaneous logins or downloads) read the latest `rowHash` at the same time before either inserts, both compute hashes pointing to the same `prevHash`, forking the linear chain. Additionally, PostgreSQL `JSONB` does not preserve object key insertion order on read-back, which would cause `computeAuditRowHash` to produce a false mismatch during `verifyAuditChain()` if `metadata` isn't canonicalized.

**What I did instead**
- Preserved the PostgreSQL transaction-scoped advisory lock (`SELECT pg_advisory_xact_lock(74829104)`) inside `appendAuditLog` (`src/lib/audit.ts`) so all `AuditLog` writes serialize cleanly in strict `id` order.
- Used recursive key sorting (`canonicalizeValue`) and explicit UTC millisecond `createdAt.toISOString()` serialization inside `computeAuditRowHash` so `JSONB` round-trips from Postgres verify deterministically.
- Audited `src/` to confirm zero `auditLog.update`, `auditLog.delete`, or `auditLog.upsert` calls exist anywhere in application code.

---

## Entry 4 — Private Storage, Proxy Byte-Streaming & Instant Revocation
- **Date:** `2026-12-09`
- **Commit:** [`72c22ad`](https://github.com/inayath-47/trustvault/commit/72c22ad)

**What I asked for**
Build a private storage adapter (`src/lib/storage.ts`) supporting S3-compatible/Supabase Storage with local `.vault_storage/` fallback, upload and listing endpoints (`/api/documents`, `/api/documents/upload`), authorized proxy streaming (`/api/documents/[id]/content`), and sharing/revocation/deletion APIs (`/api/documents/[id]/shares`, `/share`, `/share/[userId]`, `/api/documents/[id]`).

**What the AI produced**
- Implemented `putObject`, `getObject`, and `deleteObject` in `src/lib/storage.ts` using `@aws-sdk/client-s3` (`forcePathStyle: true`) and local `.vault_storage/` fallback (gitignored).
- Implemented `GET /api/documents`, `POST /api/documents/upload` (10 MB max, MIME allowlist, orphan object cleanup if DB transaction fails), `GET /api/documents/[id]/content`, `GET /api/documents/[id]/shares`, `POST /api/documents/[id]/share`, `DELETE /api/documents/[id]/share/[userId]`, and `DELETE /api/documents/[id]`.
- Added 6 tests in `tests/documents.test.ts` (including fixing a test mock projection issue where `document.create` initially ignored Prisma `select` and leaked `storageKey` in the test assertion).

**What was wrong / risk identified**
- **The signed-URL and cache-persistence trap:** Issuing presigned S3/Supabase URLs directly to the browser breaks two core guarantees:
  1. **G2 (Instant Revocation):** Once a signed URL is handed to a browser, revoking `DocumentShare` in Postgres cannot stop the user from fetching the file until the URL's TTL expires.
  2. **G3 (`VIEW`-only enforcement):** A presigned URL cannot distinguish inline viewing from attachment downloads or enforce server-side `VIEW` vs `DOWNLOAD` audit logging per request.
  3. **Stale Cache Replay:** Without aggressive cache-control directives, browsers or intermediate proxies can replay previously viewed bytes after revocation.

**What I did instead**
- Kept `storageKey` strictly internal on the server (never returning URLs or `storageKey` in API payloads) and routed all reads through `GET /api/documents/[id]/content`.
- Enforced live `authorizeDocumentAccess` (`DOWNLOAD` for `?disposition=attachment`, `VIEW` for `inline`) on every request, logged `VIEW`/`DOWNLOAD` to `AuditLog`, and attached `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff`.

---

## Entry 5 — Security-Focused UI, Watermarked Viewer & Audit Inspector
- **Date:** `2026-12-09`
- **Commit:** [`5e532e0`](https://github.com/inayath-47/trustvault/commit/5e532e0)

**What I asked for**
Build the Next.js App Router + Tailwind CSS UI for `/`, `/login`, `/signup`, `/dashboard` (Owned / Shared tabs, upload panel, Share / Manage Access modal), `/documents/[id]` (inline PDF/image/text viewer with repeating diagonal watermark and conditional Download button), and `/audit` (integrity banner, re-verify button, action filters, hash copy).

**What the AI produced**
- Added `GET /api/documents/[id]` (returning metadata and `{ canView, canDownload, canManage }` via `authorizeDocumentAccess`), `src/components/Navbar.tsx`, `src/components/AuthForm.tsx`, `src/components/ShareModal.tsx`, `src/lib/useCurrentUser.ts`, and all App Router pages.

**What was wrong / risk identified**
1. **UI-only enforcement misconception:** Hiding the Download button for `VIEW ONLY` documents in `/dashboard` and `/documents/[id]` is purely UX—a user can still request `?disposition=attachment` or call `/share` directly.
2. **Next.js 16 + React 19 strict checks:** `eslint-plugin-react-hooks` flagged synchronous `setState` inside `useEffect` (`react-hooks/set-state-in-effect`), and Next.js 16 `cacheComponents: true` failed prerendering `/documents/[id]` because `useParams()` was called in a Client Component without a `<Suspense>` boundary.

**What I did instead**
- Kept all UI permission checks strictly advisory, relying on `authorizeDocumentAccess` in `GET /api/documents/[id]/content`, `POST /api/documents/[id]/share`, and `DELETE /api/documents/[id]` as the real security boundary, and rendered a repeating `pointer-events-none` diagonal watermark (`viewer email · timestamp`) over PDFs (`<iframe>`), images (`<img>`), and text (`<pre>`).
- Refactored effects to set state only inside async fetch callbacks (keying `ShareModal` by `document.id` and deriving `textLoading`), and wrapped `DocumentViewerContent` in `<Suspense>` so `tsc`, `eslint`, `vitest`, and `next build` all passed cleanly.

---

## Entry 6 — Adversarial G1–G5 Integration Suite & Threat Model
- **Date:** `2026-12-09`
- **Commit:** [`5b8d351`](https://github.com/inayath-47/trustvault/commit/5b8d351)

**What I asked for**
Write an end-to-end adversarial integration test suite in `tests/security.test.ts` exercising the real Next.js API route handlers against PostgreSQL to prove Guarantees G1–G5, and document all threat vectors, code mitigations, and verification tests in `THREATS.md`.

**What the AI produced**
- Created `tests/security.test.ts` testing real route handlers (`/api/auth/signup`, `/api/auth/login`, `/api/documents/upload`, `/api/documents/[id]`, `/api/documents/[id]/content`, `/api/documents/[id]/share`, `/api/documents/[id]/share/[userId]`, `/api/audit`) against live PostgreSQL, plus `THREATS.md` mapping 7 attack vectors to G1–G5.

**What was wrong / risk identified**
- **Mock-only tests miss SQL/DB invariants:** Unit tests mocking Prisma cannot prove that real PostgreSQL `JSONB` round-trips, `AuditLog` autoincrement ordering, `pg_advisory_xact_lock`, unique constraints, and raw SQL tampering (`UPDATE`/`DELETE` on `audit_logs`) behave identically in production. Also, destructive raw SQL tampering in integration tests would leave the local dev database in a broken state if not restored.

**What I did instead**
- Executed `tests/security.test.ts` directly against PostgreSQL, including post-revocation replay attacks with the exact prior cookie/URL and raw SQL `UPDATE` (`action`, `metadata`) and `DELETE` statements via `prisma.$executeRaw`, verifying `verifyAuditChain()` and `GET /api/audit` report `valid: false` with the exact `brokenAtId`.
- Added `beforeEach` / `afterAll` cleanup in `tests/security.test.ts` to remove temporary `.vault_storage/` objects and restore the 3 clean seeded accounts (`admin@trustvault.local`, `alice@trustvault.local`, `bob@trustvault.local`), verifying all 54 tests across 4 suites, `tsc --noEmit`, and `eslint` pass.

---

## Entry 7 — Production Deployment & Build Fixes on Vercel
- **Date:** `2026-12-09`
- **Commit:** [`44efb7f`](https://github.com/inayath-47/trustvault/commit/44efb7f)

**What I asked for**
Deploy TrustVault to Vercel connected to Supabase PostgreSQL and private Supabase S3 storage (`trustvault-docs`), and verify end-to-end authentication, document upload, view-only sharing, revocation, and audit chain integrity in production.

**What the AI produced**
- Initial Vercel build configuration running `next build` directly without generating the custom Prisma client output path (`@/generated/prisma/client`), plus generic S3 endpoint instructions.

**What was wrong / risk identified**
- **Missing `prisma generate` on Vercel:** Vercel's clean build environment failed to resolve `@/generated/prisma/client` until `prisma generate` ran before `next build`.
- **Supabase S3 endpoint & path-style configuration:** Generic AWS S3 defaults failed on upload until `STORAGE_ENDPOINT` was pointed to the Supabase S3 API (`https://<project>.storage.supabase.co/storage/v1/s3`) with `forcePathStyle: true`.
- **Session cookie sharing during multi-user testing:** Testing Alice and Bob in two tabs of the same browser profile shared the `trustvault_session` cookie; separating sessions into distinct Incognito/browser contexts confirmed instant revocation (`G2`) and unauthenticated blocking (`G4`).

**Fix landed**
- Updated `package.json` build script (`prisma generate && next build`) in commit `44efb7f`, configured production environment variables on Vercel, and verified `G1`–`G5` end-to-end on `https://trustvault-liart.vercel.app` (13-record SHA-256 chain verified on `/audit`).
