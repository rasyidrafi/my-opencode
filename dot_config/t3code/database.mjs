import fs from 'node:fs';
import path from 'node:path';

const protocol = 4;
const unsupported = /^This T3 Code build does not support database migration \d+_/;

// Ask the actual target build, not a guessed comparison of CLI version labels.
export function prepareDatabase({ base, version, sources, recover, backup, invoke }) {
  const directory = path.join(base, 'userdata');
  const database = path.join(directory, 'statev2.sqlite');
  const inspect = file => {
    const result = JSON.parse(invoke(['__service-preflight', '--database-path', file, '--launcher-protocol', String(protocol)]));
    if (result?.version === version && result.status === 'ready' && result.launcherProtocol === protocol) return;
    if (result?.version === version && result.status === 'blocked' && typeof result.reason === 'string') return result.reason;
    throw new Error(`Could not verify database compatibility with T3 Code ${version}.`);
  };
  const reason = inspect(database);
  if (!reason) return;
  // Only the known bad fork release gets the automatic recovery. Never reset a
  // database for an I/O error, unknown build, or arbitrary future downgrade.
  const knownRollback = sources.includes('0.1.17-c.1') && ['0.1.17', '0.1.17-c.2'].includes(version)
    && unsupported.test(reason);
  if (!recover || !knownRollback) {
    const next = knownRollback ? ' Run mise run t3code:setup to recover the c.1 database before pairing.' : '';
    throw new Error(`Cannot start T3 Code ${version} with ${database}: ${reason} No service was stopped.${next}`);
  }
  return () => {
    // Service owners must be stopped before moving the database and its WAL.
    const files = ['statev2.sqlite', 'state.sqlite'].flatMap(name =>
      ['', '-wal', '-shm', '-journal'].map(suffix => name + suffix));
    const existing = files.filter(name => {
      const stat = fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error(`Refusing to move non-regular database file: ${name}`);
      return Boolean(stat);
    });
    if (!existing.includes('statev2.sqlite') && !existing.includes('state.sqlite')) {
      throw new Error(`The incompatible T3 database is no longer present in ${directory}.`);
    }
    const archive = fs.mkdtempSync(path.join(directory, 'db-before-stable-'));
    const staged = path.join(archive, 'restore.sqlite');
    const moved = [];
    let replaced = false;
    const undo = () => {
      if (replaced) {
        for (const name of files) fs.rmSync(path.join(directory, name), { force: true });
      }
      for (const name of moved) fs.renameSync(path.join(archive, name), path.join(directory, name));
      fs.rmSync(archive, { recursive: true });
    };
    try {
      if (backup) {
        // Use a standalone SQLite backup, not a copy missing committed WAL pages.
        if (!fs.statSync(backup).isFile() || fs.statSync(backup + '-wal', { throwIfNoEntry: false })?.size) {
          throw new Error('T3CODE_DB_RESTORE must point to a standalone SQLite backup with no pending WAL.');
        }
        fs.copyFileSync(backup, staged, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(staged, 0o600);
        const blocked = inspect(staged);
        if (blocked) throw new Error(`The requested SQLite backup is incompatible: ${blocked}`);
      }
      for (const name of existing) {
        fs.renameSync(path.join(directory, name), path.join(archive, name));
        moved.push(name);
      }
      if (backup) fs.renameSync(staged, database);
      replaced = true;
    } catch (error) {
      undo();
      throw error;
    }
    console.warn(`T3 Code: archived the incompatible database and sidecars in ${archive}. ` +
      (backup ? `Restored ${backup}.` : 'Starting with an empty database; threads in the archive will not be visible.'));
    return undo;
  };
}
