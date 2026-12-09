import { prisma } from "../src/lib/prisma";

async function main() {
  const rows = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
  console.log("connected, users:", rows[0].n);
}

main().finally(() => prisma.$disconnect());