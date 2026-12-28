import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runMongosh(dbName, js) {
  return execSync(
    `docker exec clinicq-mongo mongosh --quiet "mongodb://localhost:27017/${dbName}?replicaSet=rs0" --eval "${js.replaceAll('"', '\\"')}"`,
    { encoding: 'utf8' },
  ).trim();
}

async function main() {
  const dumpDir = path.join(os.tmpdir(), `clinicq-mongo-backup-${Date.now()}`);
  const verifyDb = 'clinicq_restore_verify';

  try {
    console.info('1. Creating mongodump archive from clinicq-mongo container...');
    fs.mkdirSync(dumpDir, { recursive: true });
    execSync(
      'docker exec clinicq-mongo mongodump --uri="mongodb://localhost:27017/clinicq?replicaSet=rs0" --archive=/tmp/clinicq.archive --gzip',
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    execSync(`docker cp clinicq-mongo:/tmp/clinicq.archive "${path.join(dumpDir, 'clinicq.archive')}"`);

    console.info(`2. Dropping isolated verification database (${verifyDb})...`);
    runMongosh(verifyDb, 'db.dropDatabase();');

    console.info('3. Restoring archive into verification database...');
    execSync(
      `docker exec clinicq-mongo mongorestore --uri="mongodb://localhost:27017/?replicaSet=rs0" --archive=/tmp/clinicq.archive --gzip --nsFrom="clinicq.*" --nsTo="${verifyDb}.*" --drop`,
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );

    console.info('4. Verifying collection counts and unique/partial indexes...');
    const collections = ['clinics', 'users', 'doctors', 'appointments', 'doctor_days'];
    for (const col of collections) {
      const srcCount = runMongosh('clinicq', `db.getCollection('${col}').countDocuments();`);
      const dstCount = runMongosh(verifyDb, `db.getCollection('${col}').countDocuments();`);
      if (srcCount !== dstCount) {
        throw new Error(`Document count mismatch on ${col}: source=${srcCount} restored=${dstCount}`);
      }
      console.info(`   - ${col}: ${dstCount} docs verified`);
    }

    const idxNames = runMongosh(
      verifyDb,
      "JSON.stringify(db.appointments.getIndexes().map((i) => i.name))",
    );
    const parsedIdx = JSON.parse(idxNames);
    for (const required of [
      'one_booking_per_slot',
      'one_booking_per_request',
      'one_token_per_doctor_day',
    ]) {
      if (!parsedIdx.includes(required)) {
        throw new Error(`Missing critical concurrency index on restored DB: ${required}`);
      }
    }
    console.info(
      '   - Critical unique/partial indexes verified (one_booking_per_slot, one_booking_per_request, one_token_per_doctor_day)',
    );

    console.info('5. Logging verification event into system_health_events...');
    runMongosh(
      'clinicq',
      "db.system_health_events.insertOne({ _id: crypto.randomUUID(), component: 'mongodb-backup', status: 'ok', summary: 'Verified mongodump restore & unique/partial index integrity', created_at: new Date() });",
    );

    console.info('BACKUP & RESTORE VERIFICATION PASSED');
  } finally {
    try {
      runMongosh(verifyDb, 'db.dropDatabase();');
      execSync('docker exec clinicq-mongo rm -f /tmp/clinicq.archive', { stdio: 'ignore' });
    } catch {
      // ignore cleanup errors
    }
    if (fs.existsSync(dumpDir)) {
      fs.rmSync(dumpDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
