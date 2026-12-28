import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { ensureMongoIndexes, verifyMongoIndexes } from '../src/config/mongoIndexes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await ensureMongoIndexes(prisma);
    const verified = await verifyMongoIndexes(prisma);
    console.info(`Verified ${verified.length} critical MongoDB indexes:`);
    for (const idx of verified) {
      console.info(`  - ${idx}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Failed to ensure/verify MongoDB indexes:', err);
  process.exit(1);
});
