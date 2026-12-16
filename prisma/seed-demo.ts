// Loads the DEMO data in prisma/demo/*.sql (fictional students, parents and subscriptions) into the database.
// Development and demos only — never run it against production. Run `npm run db:seed` first (content).
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Demo data must never be loaded in production");
  const dir = path.resolve(process.cwd(), "prisma", "demo");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (const file of files) {
      await client.query(fs.readFileSync(path.join(dir, file), "utf8"));
      console.log("demo data:", file);
    }
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
