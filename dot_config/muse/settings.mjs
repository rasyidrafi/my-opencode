import fs from 'node:fs';
import path from 'node:path';
import { assertSafe, privateWrite } from '../shell/integration.mjs';

const model = 'muse-ember-1-1';
export const settingsPath = home => path.join(home, '.config/muse/settings.json');

export function readSettings(home) {
  const file = settingsPath(home);
  assertSafe(home, file);
  if (!fs.existsSync(file)) return {};
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('Cannot read Muse settings.json as JSON.'); }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(settings) || (settings.schema_version !== undefined && settings.schema_version !== 1) ||
      ['agents', 'model_reasoning_efforts', 'run'].some(key => key in settings && !object(settings[key])) ||
      (settings.run && 'reminder_observers' in settings.run && !object(settings.run.reminder_observers))) {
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

export function configureMuse(home, settings, endpoint) {
  // Muse Code's cloud-provider catalog uses a smaller usable context than the raw 1M window.
  // https://dev.meta.ai/docs/muse-code/cloud-providers/azure and https://dev.meta.ai/docs/muse-ember
  // Reminder agents run outside the native child pool, even at capacity 1.
  const observers = { ...settings.run?.reminder_observers };
  for (const name of ['goal', 'todo', 'scope', 'skill', 'memory', 'verify']) {
    const id = `${name}-reminder`;
    observers[id] = { ...observers[id], enabled: false };
  }
  const config = {
    ...settings, schema_version: 1, provider: 'meta', model,
    endpoint_transport: endpoint,
    contributor_mode_enabled: false,
    run: { ...settings.run, reminder_observers: observers },
    // The root occupies one slot, leaving none for native children.
    agents: { ...settings.agents, execution_capacity: 1 },
    model_reasoning_efforts: { ...settings.model_reasoning_efforts, [model]: 'xhigh' },
    model_catalog: [{
      provider_id: 'meta', profile_id: 'muse', model_id: model, is_default: true,
      display_label: 'Muse Ember 1.1', context_limit: 1007997, output_limit: 524288,
      reasoning_effort_variants: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(tier => ({ tier })),
    }],
  };
  privateWrite(home, settingsPath(home), JSON.stringify(config, null, 2) + '\n');
}
