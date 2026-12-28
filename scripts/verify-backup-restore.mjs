import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runDockerPsql(dbName, sql) {
  return execSync(
    `docker exec -i clinicq-postgres psql -U clinicq -d ${dbName} -t -A -c "${sql.replaceAll('"', '\\"')}"`,
    { encoding: 'utf8' },
  ).trim();
}

async function main() {
  const dumpPath = path.join(os.tmpdir(), `clinicq-backup-${Date.now()}.sql`);
  const verifyDb = 'clinicq_restore_verify';

  try {
    console.info('1. Creating pg_dump snapshot from clinicq-postgres container...');
    const dumpSql = execSync('docker exec clinicq-postgres pg_dump -U clinicq clinicq', {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
    fs.writeFileSync(dumpPath, dumpSql, 'utf8');

    console.info(`2. Recreating isolated verification database (${verifyDb})...`);
    runDockerPsql('postgres', `DROP DATABASE IF EXISTS ${verifyDb};`);
    runDockerPsql('postgres', `CREATE DATABASE ${verifyDb};`);

    console.info('3. Restoring dump into verification database...');
    execSync(`docker exec -i clinicq-postgres psql -U clinicq -d ${verifyDb}`, {
      input: dumpSql,
      stdio: ['pipe', 'ignore', 'pipe'],
      maxBuffer: 50 * 1024 * 1024,
    });

    console.info('4. Verifying row counts and unique indexes on restored database...');
    const tables = ['clinics', 'users', 'doctors', 'appointments', 'doctor_days'];
    for (const tbl of tables) {
      const srcCount = runDockerPsql('clinicq', `SELECT COUNT(*) FROM ${tbl};`);
      const dstCount = runDockerPsql(verifyDb, `SELECT COUNT(*) FROM ${tbl};`);
      if (srcCount !== dstCount) {
        throw new Error(`Row count mismatch on ${tbl}: source=${srcCount} restored=${dstCount}`);
      }
      console.info(`   - ${tbl}: ${dstCount} rows verified`);
    }

    const idxCount = runDockerPsql(
      verifyDb,
      "SELECT COUNT(*) FROM pg_indexes WHERE indexname IN ('one_booking_per_slot', 'one_token_per_doctor_day');",
    );
    if (Number(idxCount) !== 2) {
      throw new Error(`Missing critical concurrency indexes on restored DB (found ${idxCount}/2)`);
    }
    console.info(
      '   - Critical unique indexes verified (one_booking_per_slot, one_token_per_doctor_day)',
    );

    console.info('5. Logging verification event into system_health_events...');
    runDockerPsql(
      'clinicq',
      `INSERT INTO system_health_events (id, component, status, summary, created_at) VALUES (gen_random_uuid(), 'postgres-backup', 'ok', 'Verified pg_dump restore & unique index integrity', NOW());`,
    );

    console.info('BACKUP & RESTORE VERIFICATION PASSED');
  } finally {
    try {
      runDockerPsql('postgres', `DROP DATABASE IF EXISTS ${verifyDb};`);
    } catch {
      // ignore cleanup errors
    }
    if (fs.existsSync(dumpPath)) {
      fs.unlinkSync(dumpPath);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
