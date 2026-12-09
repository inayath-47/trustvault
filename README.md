# TrustVault

**TrustVault** is a confidential document exchange and auditability platform built with **Next.js (App Router)**, **TypeScript**, **Tailwind CSS**, **Prisma**, and **PostgreSQL**. It enforces server-side authorization on every request, streams private files exclusively through authenticated API handlers, supports instant share revocation, and records every security event in an append-only, SHA-256 hash-chained audit trail.

---

## Security Guarantees (G1–G5) & Architecture

TrustVault is designed around five verifiable security guarantees (see [THREATS.md](./THREATS.md) for the full threat matrix):

| Guarantee | Implementation |
| :--- | :--- |
| **G1 — No Unauthorised Access & Zero Existence Leakage** | All object storage is private (`src/lib/storage.ts`) with zero public or signed URLs. Every byte flows through `GET /api/documents/[id]/content`. Unshared users and non-existent document IDs both receive an identical `404 Document not found` response from `authorizeDocumentAccess` (`src/lib/authz.ts`), while unauthenticated requests receive `401`. |
| **G2 — Immediate Revocation & Zero Stale Cache** | `DELETE /api/documents/[id]/share/[userId]` removes the `DocumentShare` record immediately inside a Postgres transaction. Every subsequent request re-evaluates permissions against PostgreSQL (no cached permission claims), and content streaming sets `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff`. |
| **G3 — Strict Permission Enforcement (`VIEW` vs `DOWNLOAD` vs `MANAGE`)** | `authorizeDocumentAccess(userId, documentId, requiredAction)` in `src/lib/authz.ts` is the single server-side source of truth. `VIEW`-only recipients can stream `?disposition=inline` (`200`) but receive `403` on `?disposition=attachment` or `POST /api/documents/[id]/share` self-escalation attempts. |
| **G4 — Owner & Admin Only Management** | Only document owners and `ADMIN` accounts pass `MANAGE` checks for listing shares, granting/revoking access, and deleting documents (`DELETE /api/documents/[id]`). Collaborators (even with `DOWNLOAD` permission) fail `MANAGE` with `403`. |
| **G5 — Complete, Append-Only, Tamper-Evident Audit Trail** | Every `LOGIN`, `UPLOAD`, `SHARE`, `REVOKE`, `VIEW`, `DOWNLOAD`, and `DELETE` event is written by `createAuditLog` (`src/lib/audit.ts`) under a PostgreSQL transaction advisory lock (`pg_advisory_xact_lock`). Each row chains `prevHash` → `rowHash` via SHA-256 over canonicalized payload fields, and `verifyAuditChain()` / `GET /api/audit` verifies the entire log from genesis (`id ASC`). |

### Authentication & Session Model
- **Password Hashing:** `bcryptjs` with cost factor `12` (`src/lib/auth.ts`), plus dummy hash comparison on unknown emails to keep failure timing uniform.
- **Server-Side Sessions:** 256-bit random tokens (`crypto.randomBytes(32)`). Only the SHA-256 `tokenHash` is persisted in the PostgreSQL `sessions` table; cookies use `HttpOnly`, `SameSite=Strict`, `Path=/`, and `Secure` in production. `POST /api/auth/logout` deletes the `Session` row immediately.

---

## Project Structure

```text
├── prisma/
│   ├── schema.prisma          # User, Session, Document, DocumentShare, AuditLog models
│   ├── migrations/            # PostgreSQL migrations
│   └── seed.ts                # Seeds 1 ADMIN and 2 USER accounts
├── prisma7.config.ts          # Prisma 7 CLI & datasource configuration
├── src/
│   ├── app/
│   │   ├── page.tsx           # Landing page & session redirect
│   │   ├── login/             # Login page
│   │   ├── signup/            # Signup page
│   │   ├── dashboard/         # My Documents (Owned / Shared, Upload, Share modal)
│   │   ├── documents/[id]/    # Watermarked inline viewer (PDF, Image, TXT)
│   │   ├── audit/             # Tamper-evident Audit Trail inspector
│   │   └── api/               # Auth, Documents, Proxy Content, Sharing & Audit APIs
│   ├── components/            # Navbar, AuthForm, ShareModal
│   └── lib/
│       ├── prisma.ts          # PrismaClient + pg.Pool singleton
│       ├── auth.ts            # Session & password helpers
│       ├── authz.ts           # Centralized authorizeDocumentAccess engine
│       ├── audit.ts           # Hash-chained createAuditLog & verifyAuditChain
│       └── storage.ts         # Private S3/Supabase adapter + .vault_storage fallback
├── tests/
│   ├── authz.test.ts          # 31 role/permission matrix unit tests
│   ├── audit.test.ts          # 12 hash-chain & GET /api/audit unit tests
│   ├── documents.test.ts      # 6 storage, upload, streaming & revocation tests
│   └── security.test.ts       # 5 end-to-end G1–G5 adversarial integration tests
├── THREATS.md                 # Threat vectors mapped to code mitigations & tests
└── PROMPTS.md                 # Dated AI engineering & security review log
```

---

## Setup & Local Development

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and configure your PostgreSQL connection string (or use Prisma's built-in local Postgres server via `npx prisma dev`):

```bash
cp .env.example .env
```

`.env.example` variables:
- `DATABASE_URL` *(required)* — PostgreSQL connection string (e.g. `postgresql://postgres:postgres@localhost:5432/trustvault?schema=public` or `npx prisma dev` URL).
- `STORAGE_BUCKET`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` *(optional)* — S3-compatible / Supabase Storage credentials. When omitted, TrustVault stores private files in local `.vault_storage/`.

If you don't have a local PostgreSQL service running, start Prisma's local dev database:
```bash
npx prisma dev start trustvault
```

### 3. Apply Migrations, Generate Client & Seed Demo Users
```bash
npx prisma migrate deploy
npx prisma generate
npx prisma db seed
```

### 4. Start the Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000).

---

## Seeded Demo Credentials

Running `npx prisma db seed` creates three idempotent accounts so you can test owner, collaborator, and admin workflows immediately:

| Role | Email | Password |
| :--- | :--- | :--- |
| `ADMIN` | `admin@trustvault.local` | `AdminPass123!` |
| `USER` | `alice@trustvault.local` | `UserPass123!` |
| `USER` | `bob@trustvault.local` | `UserPass123!` |

*(You can override the seeded passwords via `SEED_ADMIN_PASSWORD` and `SEED_USER_PASSWORD` in `.env`.)*

---

## Running Tests & Verification

> **Note:** `tests/security.test.ts` runs end-to-end against PostgreSQL using `DATABASE_URL` in `.env` (and resets/re-seeds the database around the suite). Ensure PostgreSQL (or `npx prisma dev start trustvault`) is running before executing `npm test`.

```bash
npm test            # Run all 54 Vitest tests (unit + adversarial G1-G5 integration)
npx tsc --noEmit    # TypeScript typecheck
npm run lint        # ESLint
npm run build       # Production Next.js build
```
