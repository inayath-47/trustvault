import "dotenv/config";
import bcrypt from "bcryptjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Role } from "../src/generated/prisma/client";

const SEED_USERS = [
  {
    email: "admin@trustvault.local",
    password: process.env.SEED_ADMIN_PASSWORD ?? "AdminPass123!",
    role: Role.ADMIN,
  },
  {
    email: "alice@trustvault.local",
    password: process.env.SEED_USER_PASSWORD ?? "UserPass123!",
    role: Role.USER,
  },
  {
    email: "bob@trustvault.local",
    password: process.env.SEED_USER_PASSWORD ?? "UserPass123!",
    role: Role.USER,
  },
] as const;

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  const pool = new Pool({ connectionString });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    for (const user of SEED_USERS) {
      const passwordHash = await bcrypt.hash(user.password, 12);

      const record = await prisma.user.upsert({
        where: { email: user.email },
        update: {
          passwordHash,
          role: user.role,
        },
        create: {
          email: user.email,
          passwordHash,
          role: user.role,
        },
        select: {
          id: true,
          email: true,
          role: true,
          createdAt: true,
        },
      });

      console.log(`Seeded ${record.role}: ${record.email} (id: ${record.id})`);
    }
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Failed to seed database:", error);
  process.exit(1);
});
