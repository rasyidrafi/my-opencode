import fs from 'node:fs';
import path from 'node:path';
import { assertSafe } from '../shell/integration.mjs';

export const settingsPath = home => path.join(home, '.config/muse/settings.json');

export function readSettings(home) {
  const file = settingsPath(home);
  assertSafe(home, file);
  if (!fs.existsSync(file)) return {};
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('Cannot read Muse settings.json as JSON.'); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.schema_version !== undefined && settings.schema_version !== 1)) {
    throw new Error('Unsupported Muse settings.json; expected schema version 1.');
  }
  return settings;
}

export function transport({ urlEnv, envKey }, env) {
  let url;
  try { url = new URL(env[urlEnv]); } catch { /* report only the variable name */ }
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`Set ${urlEnv} to a RawRoute base URL without credentials, query or fragment.`);
  }
  return { base_url: url.href.replace(/\/+$/, ''), auth: 'command', bearer_command: ['printenv', envKey] };
}
