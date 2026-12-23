import fs from 'node:fs';
import path from 'node:path';

const protocol = 4;
const unsupported = /^This T3 Code build does not support database migration \d+_/;

// Ask the actual target build, not a guessed comparison of CLI version labels.
export function prepareDatabase({ base, version, recover, invoke }) {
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
  // Reset only for an explicit unsupported migration, not an unreadable or damaged database.
  const incompatible = unsupported.test(reason);
  if (!recover || !incompatible) {
    const next = incompatible ? ' Run mise run t3code:setup before pairing to reset the incompatible database.' : '';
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
    console.warn(`T3 Code: permanently deleting the incompatible SQLite database in ${directory}.`);
    for (const name of existing) fs.unlinkSync(path.join(directory, name));
  };
}
