import fs from 'node:fs';
import path from 'node:path';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function writeAtomic(file, contents) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.setup-'));
  try {
    const next = path.join(temporary, path.basename(target));
    fs.writeFileSync(next, contents, { mode: 0o600 });
    fs.renameSync(next, target);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

// t3code:setup links only the default instance ID, using the installed CLI's absolute path.
export function unlinkManagedProvider(driver, { home, env, matchesBinary }) {
  const base = path.resolve(env.T3CODE_HOME || path.join(home, '.t3'));
  const file = path.join(base, 'userdata/settings.json');
  let original;
  try { original = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  let settings;
  try { settings = JSON.parse(original); }
  catch { throw new Error(`Could not read JSON from ${file}.`); }
  if (!record(settings) || (settings.providerInstances !== undefined && !record(settings.providerInstances))) {
    throw new Error(`Invalid T3 Code provider settings: ${file}`);
  }
  const instances = settings.providerInstances;
  const instance = instances?.[driver];
  if (instance?.driver !== driver || !matchesBinary(instance.config?.binaryPath)) return false;
  if (driver === 'codex' && (instance.config.setupMode !== 'existing' || instance.config.homePath !== path.join(home, '.codex'))) return false;

  if (driver === 'codex') {
    // T3 enables its built-in Codex if the key is missing. Remove the link and opt out explicitly.
    instances.codex = { driver, enabled: false, config: {} };
  } else {
    delete instances[driver];
  }
  for (const project of Object.values(settings.projectSettingsOverrides ?? {})) {
    if (record(project?.providerInstances)) delete project.providerInstances[driver];
  }
  if (fs.readFileSync(file, 'utf8') !== original) {
    throw new Error('T3 Code settings changed during uninstall; rerun uninstall to remove the linked provider.');
  }
  writeAtomic(file, JSON.stringify(settings, null, 2) + '\n');
  return true;
}
