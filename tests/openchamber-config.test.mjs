import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const repository = fileURLToPath(new URL('../', import.meta.url));
const located = spawnSync('mise', ['which', 'chezmoi'], { encoding: 'utf8' });
const chezmoi = process.env.CHEZMOI_TEST_BINARY || (located.status === 0 ? located.stdout.trim() : 'chezmoi');
const managed = name => JSON.parse(fs.readFileSync(path.join(repository, '.chezmoitemplates/openchamber', name), 'utf8'));
const preferences = managed('preferences.json');
const settings = managed('settings.json');

test('OpenChamber leaves the model and variant unset', () => {
  assert.ok(!Object.hasOwn(preferences, 'defaultModel'));
  assert.ok(!Object.hasOwn(preferences, 'defaultVariant'));
  assert.ok(!Object.hasOwn(settings, 'defaultModel'));
  assert.ok(!Object.hasOwn(settings, 'defaultVariant'));
  assert.ok(!Object.hasOwn(preferences, 'defaultAgent'));
  assert.ok(!Object.hasOwn(settings, 'defaultAgent'));
});

test('OpenChamber no longer manages a redundant model denylist', () => {
  assert.ok(!Object.hasOwn(preferences, 'hiddenModels'));
  assert.ok(!Object.hasOwn(settings, 'hiddenModels'));
});

test('OpenChamber saves all attachments as files', () => {
  assert.equal(preferences.attachmentSaveMode, 'all');
  assert.ok(!Object.hasOwn(preferences, 'savePastedImagesAsFiles'));
});

test('OpenChamber favorites the build agent', () => {
  assert.deepEqual(preferences.favoriteAgents, ['build']);
});

test('portable chat, display and notification preferences match the desired defaults', () => {
  assert.deepEqual(Object.fromEntries(Object.keys({
    activityRenderMode: 0, chatRenderMode: 0, keepEarlierReplies: 0,
    diffLayoutPreference: 0, toolJsonViewMode: 0, usageDisplayMode: 0,
    tableCellWrap: 0, filesViewShowGitignored: 0, workStatusPanelEnabled: 0, sidebarProjectDisplayMode: 0,
    notifyOnCompletion: 0, notifyOnError: 0, notifyOnPullRequests: 0, notifyOnQuestion: 0,
  }).map(key => [key, preferences[key]])), {
    activityRenderMode: 'collapsed', chatRenderMode: 'live', keepEarlierReplies: false,
    diffLayoutPreference: 'side-by-side', toolJsonViewMode: 'summary', usageDisplayMode: 'usage',
    tableCellWrap: true, filesViewShowGitignored: true, workStatusPanelEnabled: true, sidebarProjectDisplayMode: 'all',
    notifyOnCompletion: true, notifyOnError: true, notifyOnPullRequests: true, notifyOnQuestion: true,
  });
});

test('OpenChamber control, secret and render tools are enabled while workflow is disabled', () => {
  assert.equal(settings.agentControlToolEnabled, true);
  assert.equal(settings.agentSecretToolEnabled, true);
  assert.equal(settings.agentRenderToolEnabled, true);
  assert.equal(settings.agentWorkflowToolEnabled, false);
});

test('OpenChamber voice input uses the halotec OpenAI-compatible transcriber', () => {
  assert.equal(preferences.dictationAutoSend, true);
  assert.equal(settings.sttProvider, 'openai-compatible');
  assert.equal(settings.sttServerUrl, 'https://ccs.halotec.my.id/v1');
  assert.equal(settings.sttModel, 'codex/codex-transcribe');
});

test('OpenChamber sidebar, account switch and favorite model defaults match the managed machine', () => {
  assert.deepEqual(preferences.sidebarHiddenPages, ['integrations', 'source-board', 'stats']);
  assert.equal(preferences.sidebarProjectSortOrder, 'manual');
  assert.deepEqual(preferences.accountSwitchProviders, ['nara']);
  assert.deepEqual(preferences.favoriteModels, [{ providerID: 'opendesign', modelID: 'deepseek-v4.1-flash-1214' }]);
  assert.deepEqual(preferences.sidebarDetailedZoneRows, { web: true });
  assert.deepEqual(preferences.sidebarKeepWorkInPlace, { web: false });
  assert.deepEqual(preferences.sidebarShowChatsSection, { web: false });
  assert.ok(!Object.hasOwn(settings, 'browserProvider'));
  assert.ok(!Object.hasOwn(preferences, 'themeVariant'));
});

test('OpenChamber manages custom provider icons and logos with matching files', () => {
  assert.deepEqual(preferences.customProviderIcons, {});
  assert.deepEqual(Object.keys(preferences.customProviderLogos).sort(), ['halotec', 'nara', 'opendesign']);
  for (const [providerId, logo] of Object.entries(preferences.customProviderLogos)) {
    assert.equal(logo.mime, 'image/svg+xml');
    const name = `provider-${createHash('sha1').update(providerId).digest('hex')}-${logo.updatedAt}.svg`;
    const file = path.join(repository, 'dot_config/openchamber/provider-logos', name);
    assert.ok(fs.statSync(file).size > 0, file);
  }
});

test('legacy settings no longer override catalog icons', t => {
  const { put, read, apply } = fixture(t);
  put('settings.json', {
    customProviderIcons: { kenari: 'old', local: 'keep' },
    customProviderLogos: { 'kenari-personal': {}, 'tokenharbor-personal': {}, local: {} },
  });
  const first = apply();
  const legacy = JSON.parse(read('settings.json'));
  assert.deepEqual(legacy.customProviderIcons, { local: 'keep' });
  assert.deepEqual(legacy.customProviderLogos, { local: {} });
  assert.deepEqual(apply(), first);
});

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-config-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, '.config/openchamber');
  fs.mkdirSync(directory, { recursive: true });
  const env = { ...process.env, HOME: home, MY_OPENCODE_SETUP_CONFIG: 'openchamber', XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache') };
  const run = names => spawnSync(chezmoi, ['--source', repository, '--destination', home,
    '--config', path.join(home, 'chezmoi.toml'), '--persistent-state', path.join(home, 'state.boltdb'),
    '--no-tty', 'apply', '--force', ...names.map(name => path.join(directory, name))], { env, encoding: 'utf8' });
  const read = name => fs.readFileSync(path.join(directory, name), 'utf8');
  const put = (name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value));
  const apply = () => {
    const result = run(['settings.json', 'preferences.json']);
    assert.equal(result.status, 0, result.stderr);
    return [read('settings.json'), read('preferences.json')];
  };
  return { directory, put, read, run, apply };
}

test('fresh installs seed only approved values and private files without theme overrides; reapply is stable', t => {
  const { directory, read, apply } = fixture(t);
  const before = Date.now();
  const first = apply();
  assert.deepEqual(JSON.parse(read('settings.json')), settings);
  assert.ok(!Object.hasOwn(settings, 'pwaAppName'));
  const config = JSON.parse(read('preferences.json'));
  assert.equal(config.version, 1);
  assert.deepEqual(Object.keys(config.fields).sort(), Object.keys(preferences).sort());
  for (const [key, value] of Object.entries(preferences)) {
    const isPerSurface = ['sidebarDetailedZoneRows', 'sidebarKeepWorkInPlace', 'sidebarShowChatsSection'].includes(key);
    if (isPerSurface) {
      // Per-surface managed values land under surfaces.<surface>, never a plain value.
      assert.ok(!Object.hasOwn(config.fields[key], 'value'), `${key} must not seed a plain value`);
      assert.deepEqual(Object.fromEntries(Object.entries(config.fields[key].surfaces).map(([surface, entry]) => [surface, entry.value])), value);
      for (const entry of Object.values(config.fields[key].surfaces)) {
        assert.ok(entry.updatedAt >= before);
        assert.ok(entry.updatedAt <= Date.now());
      }
    } else {
      assert.deepEqual(config.fields[key].value, value);
      assert.ok(config.fields[key].updatedAt >= before);
      assert.ok(config.fields[key].updatedAt <= Date.now());
    }
  }
  assert.equal(config.fields.showReasoningTraces.value, true);
  assert.ok(!Object.hasOwn(config.fields, 'lightThemeId'));
  assert.ok(!Object.hasOwn(config.fields, 'darkThemeId'));
  for (const key of ['smallModelUseDefault', 'smallModelOverride', 'smallModelVariant']) {
    assert.ok(!Object.hasOwn(config.fields, key));
  }
  if (process.platform !== 'win32') {
    for (const name of ['settings.json', 'preferences.json']) assert.equal(fs.statSync(path.join(directory, name)).mode & 0o777, 0o600);
  }
  assert.deepEqual(apply(), first);
});

test('managed preferences replace only their values, retain unchanged timestamps and preserve local state', t => {
  const { put, read, apply } = fixture(t);
  const untouched = { value: { completion: { title: '', message: '' } }, updatedAt: 12 };
  put('preferences.json', {
    version: 1,
    extraMetadata: 'keep',
    fields: {
      reportUsage: { value: true, updatedAt: 1 },
      showReasoningTraces: { value: false, updatedAt: 1 },
      hiddenModels: { value: [{ providerID: 'custom', modelID: 'old' }], updatedAt: 3 },
      recentModels: { value: [{ providerID: 'custom', modelID: 'recent' }], updatedAt: 4 },
      notificationTemplates: untouched,
      responseStyleCustomInstructions: { value: '', updatedAt: 5 },
      sidebarDetailedZoneRows: { updatedAt: 0, surfaces: {
        web: { value: false, updatedAt: 7 },
        desktop: { value: false, updatedAt: 8 },
      } },
    },
  });
  const local = {
    projects: [{ id: 'local', path: '/local/project' }],
    permissionAutoAccept: { sessions: { local: 'ask' }, revision: 1 },
    desktopUiPassword: 'synthetic-local-secret',
    unknownFutureSetting: { keep: true },
    agentSecretToolEnabled: false,
    permissionDefaultMode: 'ask',
  };
  put('settings.json', local);
  const first = apply();
  const config = JSON.parse(read('preferences.json'));
  assert.equal(config.extraMetadata, 'keep');
  assert.equal(config.fields.reportUsage.value, false);
  assert.ok(config.fields.reportUsage.updatedAt > 1);
  assert.equal(config.fields.showReasoningTraces.value, true);
  assert.ok(config.fields.showReasoningTraces.updatedAt > 1);
  assert.ok(!Object.hasOwn(config.fields, 'hiddenModels'));
  assert.deepEqual(config.fields.recentModels, { value: [{ providerID: 'custom', modelID: 'recent' }], updatedAt: 4 });
  assert.deepEqual(config.fields.notificationTemplates, untouched);
  assert.deepEqual(config.fields.responseStyleCustomInstructions, { value: '', updatedAt: 5 });
  // Managed surface is overridden, other surfaces on the same key stay local.
  assert.equal(config.fields.sidebarDetailedZoneRows.surfaces.web.value, true);
  assert.ok(config.fields.sidebarDetailedZoneRows.surfaces.web.updatedAt > 7);
  assert.deepEqual(config.fields.sidebarDetailedZoneRows.surfaces.desktop, { value: false, updatedAt: 8 });
  assert.deepEqual(JSON.parse(read('settings.json')), { ...local, ...settings });
  assert.deepEqual(apply(), first);
});

test('matching managed values leave the app-formatted file byte for byte untouched', t => {
  const { directory, read, apply } = fixture(t);
  const perSurface = key => ['sidebarDetailedZoneRows', 'sidebarKeepWorkInPlace', 'sidebarShowChatsSection'].includes(key);
  const prefs = JSON.stringify({
    version: 1,
    fields: Object.fromEntries(Object.entries(preferences).map(([key, value]) => {
      if (perSurface(key)) {
        return [key, { updatedAt: 0, surfaces: Object.fromEntries(Object.entries(value).map(([surface, surfaceValue]) => [surface, { value: surfaceValue, updatedAt: 1 }])) }];
      }
      return [key, { value, updatedAt: 1 }];
    })),
  }, null, 2) + '\n';
  const instance = JSON.stringify(settings, null, 2);
  fs.writeFileSync(path.join(directory, 'preferences.json'), prefs);
  fs.writeFileSync(path.join(directory, 'settings.json'), instance);
  apply();
  assert.equal(read('preferences.json'), prefs);
  assert.equal(read('settings.json'), instance);
});

test('applying removes hiddenModels from both documents and preserves unrelated values', t => {
  const { put, read, apply } = fixture(t);
  const hiddenModels = [{ providerID: 'openai', modelID: 'legacy' }];
  const untouched = { value: 'keep', updatedAt: 123 };
  put('preferences.json', { version: 1, fields: { hiddenModels: { value: hiddenModels, updatedAt: 1 }, custom: untouched } });
  put('settings.json', { hiddenModels, custom: 'keep' });
  const first = apply();
  const profile = JSON.parse(read('preferences.json'));
  const instance = JSON.parse(read('settings.json'));
  assert.ok(!Object.hasOwn(profile.fields, 'hiddenModels'));
  assert.ok(!Object.hasOwn(instance, 'hiddenModels'));
  assert.deepEqual(profile.fields.custom, untouched);
  assert.equal(instance.custom, 'keep');
  assert.deepEqual(apply(), first);
});

test('applying clears a local default agent so OpenChamber chooses its built-in default', t => {
  const { put, read, apply } = fixture(t);
  put('preferences.json', { version: 1, fields: {
    defaultAgent: { value: 'build', updatedAt: 1 },
    favoriteAgents: { value: ['reviewer'], updatedAt: 2 },
  } });
  put('settings.json', { defaultAgent: 'build', keepLocal: true });
  const first = apply();
  const fields = JSON.parse(read('preferences.json')).fields;
  const config = JSON.parse(read('settings.json'));
  assert.ok(!Object.hasOwn(fields, 'defaultAgent'));
  assert.ok(!Object.hasOwn(config, 'defaultAgent'));
  assert.deepEqual(fields.favoriteAgents.value, ['build']);
  assert.ok(fields.favoriteAgents.updatedAt > 2);
  assert.equal(config.keepLocal, true);
  assert.deepEqual(apply(), first);
});

test('every managed value overrides conflicting local edits regardless of timestamps on every apply', t => {
  const { put, read, apply } = fixture(t);
  const conflicting = value => {
    if (typeof value === 'boolean') return !value;
    if (Array.isArray(value)) return [{ providerID: 'custom', modelID: 'local-only' }];
    if (value !== null && typeof value === 'object') {
      return Object.keys(value).length === 0
        ? { local: 'override' }
        : Object.fromEntries(Object.entries(value).map(([surface, surfaceValue]) => [surface, !surfaceValue]));
    }
    return 'local-override';
  };
  const futureStamp = Date.now() + 86_400_000;
  const isPerSurface = key => ['sidebarDetailedZoneRows', 'sidebarKeepWorkInPlace', 'sidebarShowChatsSection'].includes(key);
  const localProfile = Object.fromEntries(Object.entries(preferences).map(([key, value]) => {
    if (isPerSurface(key)) {
      return [key, {
        updatedAt: 0,
        surfaces: Object.fromEntries(Object.entries(value).map(([surface, surfaceValue]) => [surface, {
          value: !surfaceValue, updatedAt: futureStamp,
        }])),
      }];
    }
    return [key, { value: conflicting(value), updatedAt: futureStamp }];
  }));
  const legacyCopies = Object.fromEntries(Object.entries(preferences).map(([key, value]) => [key, isPerSurface(key) ? value.web : conflicting(value)]));
  const localInstance = Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, conflicting(value)]));

  // Simulate conflicting settings on an existing install, then fresh UI edits
  // after an apply. Neither local values nor newer timestamps take priority.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    put('preferences.json', { version: 1, fields: localProfile });
    put('settings.json', { ...legacyCopies, ...localInstance, keepLocal: 'untouched' });
    const first = apply();
    const fields = JSON.parse(read('preferences.json'));
    const configFields = fields.fields;
    const instance = JSON.parse(read('settings.json'));
    for (const [key, value] of Object.entries(preferences)) {
      if (isPerSurface(key)) {
        for (const [surface, surfaceValue] of Object.entries(value)) {
          assert.deepEqual(configFields[key].surfaces[surface].value, surfaceValue, `repo must override profile key ${key} surface ${surface}`);
          assert.ok(configFields[key].surfaces[surface].updatedAt < futureStamp, `newer local timestamp must not win for ${key}`);
        }
      } else {
        assert.deepEqual(configFields[key].value, value, `repo must override profile key ${key}`);
        assert.ok(configFields[key].updatedAt < futureStamp, `newer local timestamp must not win for ${key}`);
      }
    }
    for (const [key, value] of Object.entries(settings)) {
      assert.deepEqual(instance[key], value, `repo must override instance key ${key}`);
    }
    // Effective read for the default surface. Managed per-surface keys resolve
    // to their web value; the legacy copy in settings.json is left alone.
    const effective = { ...instance, ...Object.fromEntries(Object.entries(configFields).map(([key, entry]) => {
      if (entry.surfaces?.web) return [key, entry.surfaces.web.value];
      if ('value' in entry) return [key, entry.value];
      return [key, undefined];
    })) };
    for (const [key, value] of Object.entries({ ...preferences, ...settings })) {
      const expected = isPerSurface(key) ? value.web : value;
      assert.deepEqual(effective[key], expected);
    }
    assert.equal(instance.keepLocal, 'untouched');
    assert.deepEqual(apply(), first);
  }
});

test('retired small-model overrides and legacy copies are removed so the default takes effect', t => {
  const { put, read, apply } = fixture(t);
  const legacy = { smallModelUseDefault: false, smallModelOverride: 'custom/model', smallModelVariant: 'high' };
  put('preferences.json', { version: 1, fields: Object.fromEntries(
    Object.entries(legacy).map(([key, value]) => [key, { value, updatedAt: 1 }]),
  ) });
  put('settings.json', { ...legacy, keepLocal: true });
  const first = apply();
  const fields = JSON.parse(read('preferences.json')).fields;
  const config = JSON.parse(read('settings.json'));
  for (const key of Object.keys(legacy)) {
    assert.ok(!Object.hasOwn(fields, key));
    assert.ok(!Object.hasOwn(config, key));
  }
  assert.equal(config.keepLocal, true);
  assert.deepEqual(apply(), first);
});

test('old default models and variants are cleared in both documents', t => {
  const { put, read, apply } = fixture(t);
  put('preferences.json', { version: 1, fields: {
    defaultModel: { value: 'rawroute/oai-core', updatedAt: 1 },
    defaultVariant: { value: 'low', updatedAt: 1 },
  } });
  put('settings.json', { defaultModel: 'rawroute/oai-core', defaultVariant: 'low', keepLocal: true });
  const first = apply();
  const fields = JSON.parse(read('preferences.json')).fields;
  const config = JSON.parse(read('settings.json'));
  assert.ok(!Object.hasOwn(fields, 'defaultModel'));
  assert.ok(!Object.hasOwn(fields, 'defaultVariant'));
  assert.ok(!Object.hasOwn(config, 'defaultModel'));
  assert.ok(!Object.hasOwn(config, 'defaultVariant'));
  assert.equal(config.keepLocal, true);
  assert.deepEqual(apply(), first);
});

test('PWA app names remain machine-local across applies and local edits', t => {
  const { put, read, apply } = fixture(t);
  for (const pwaAppName of ['Chamber: This Machine', 'My Local Chamber']) {
    put('settings.json', { pwaAppName });
    const first = apply();
    assert.equal(JSON.parse(read('settings.json')).pwaAppName, pwaAppName);
    assert.deepEqual(apply(), first);
  }
});

test('existing theme choices and timestamps are left entirely unmanaged', t => {
  const { put, read, apply } = fixture(t);
  put('preferences.json', { version: 1, fields: {
    lightThemeId: { value: 'local-base', updatedAt: 11, surfaces: {
      web: { value: 'old-web', updatedAt: 12 },
      desktop: { value: 'desktop-theme', updatedAt: 13 },
      mobile: { value: 'mobile-theme', updatedAt: 14 },
    } },
  } });
  const first = apply();
  const theme = JSON.parse(read('preferences.json')).fields.lightThemeId;
  assert.equal(theme.value, 'local-base');
  assert.equal(theme.updatedAt, 11);
  assert.deepEqual(theme.surfaces.web, { value: 'old-web', updatedAt: 12 });
  assert.deepEqual(theme.surfaces.desktop, { value: 'desktop-theme', updatedAt: 13 });
  assert.deepEqual(theme.surfaces.mobile, { value: 'mobile-theme', updatedAt: 14 });
  assert.deepEqual(apply(), first);
});

test('applying preserves built-in OpenDesign model history in both documents', t => {
  const { put, read, apply } = fixture(t);
  const designModel = { providerID: 'opendesign', modelID: 'deepseek-v4.1-flash-1214' };
  const keptModel = { providerID: 'tokenharbor', modelID: 'muse-ember-1.1' };
  put('preferences.json', { version: 1, fields: {
    favoriteModels: { value: [designModel, keptModel], updatedAt: 1 },
    recentModels: { value: [designModel, keptModel], updatedAt: 2 },
    lastUsedEfforts: { value: { 'opendesign/deepseek-v4.1-flash-1214': 'max', 'tokenharbor/muse-ember-1.1': 'max' }, updatedAt: 3 },
    recentEfforts: { value: { 'opendesign/deepseek-v4.1-flash-1214': ['max'], 'tokenharbor/muse-ember-1.1': ['max'] }, updatedAt: 4 },
    lastSelectedModel: { value: 'opendesign/deepseek-v4.1-flash-1214', updatedAt: 5 },
    hiddenModels: { value: [{ providerID: 'opendesign', modelID: 'deepseek-v4-flash' }], updatedAt: 6 },
    customProviderLogos: { value: { opendesign: { mime: 'image/svg+xml', updatedAt: 6 } }, updatedAt: 6 },
  } });
  put('settings.json', {
    favoriteModels: [designModel, keptModel],
    recentModels: [designModel],
    lastUsedEfforts: { 'opendesign/deepseek-v4.1-flash-1214': 'max' },
    recentEfforts: { 'opendesign/deepseek-v4.1-flash-1214': ['max'] },
    lastSelectedModel: 'opendesign/deepseek-v4.1-flash-1214',
    hiddenModels: [{ providerID: 'opendesign', modelID: 'deepseek-v4-flash' }],
    customProviderLogos: { opendesign: { mime: 'image/svg+xml', updatedAt: 6 }, local: {} },
    keepLocal: true,
  });
  const first = apply();
  const profile = JSON.parse(read('preferences.json')).fields;
  const instance = JSON.parse(read('settings.json'));
  assert.deepEqual(profile.favoriteModels.value, preferences.favoriteModels);
  assert.deepEqual(profile.recentModels.value, [designModel, keptModel]);
  assert.deepEqual(profile.lastUsedEfforts.value, { 'opendesign/deepseek-v4.1-flash-1214': 'max', 'tokenharbor/muse-ember-1.1': 'max' });
  assert.deepEqual(profile.recentEfforts.value, { 'opendesign/deepseek-v4.1-flash-1214': ['max'], 'tokenharbor/muse-ember-1.1': ['max'] });
  assert.equal(profile.lastSelectedModel.value, 'opendesign/deepseek-v4.1-flash-1214');
  assert.ok(!Object.hasOwn(profile, 'hiddenModels'));
  assert.deepEqual(profile.customProviderLogos.value, preferences.customProviderLogos);
  assert.deepEqual(instance.favoriteModels, [designModel, keptModel]);
  assert.deepEqual(instance.recentModels, [designModel]);
  assert.deepEqual(instance.lastUsedEfforts, { 'opendesign/deepseek-v4.1-flash-1214': 'max' });
  assert.deepEqual(instance.recentEfforts, { 'opendesign/deepseek-v4.1-flash-1214': ['max'] });
  assert.equal(instance.lastSelectedModel, 'opendesign/deepseek-v4.1-flash-1214');
  assert.ok(!Object.hasOwn(instance, 'hiddenModels'));
  assert.deepEqual(instance.customProviderLogos, { opendesign: { mime: 'image/svg+xml', updatedAt: 6 }, local: {} });
  assert.equal(instance.keepLocal, true);
  assert.deepEqual(apply(), first);
});

test('malformed or future preferences are refused without overwriting them', t => {
  const { directory, put, read, run } = fixture(t);
  for (const value of [{ version: 2, fields: {} }, { version: 1, fields: [] }, null, []]) {
    put('preferences.json', value);
    const before = read('preferences.json');
    assert.notEqual(run(['preferences.json']).status, 0);
    assert.equal(read('preferences.json'), before);
  }
  fs.writeFileSync(path.join(directory, 'preferences.json'), '{broken');
  assert.notEqual(run(['preferences.json']).status, 0);
  assert.equal(read('preferences.json'), '{broken');
});

test('malformed settings are refused without overwriting them', t => {
  const { directory, put, read, run } = fixture(t);
  for (const value of [null, [], 'invalid']) {
    put('settings.json', value);
    const before = read('settings.json');
    assert.notEqual(run(['settings.json']).status, 0);
    assert.equal(read('settings.json'), before);
  }
  fs.writeFileSync(path.join(directory, 'settings.json'), '{broken');
  assert.notEqual(run(['settings.json']).status, 0);
  assert.equal(read('settings.json'), '{broken');
});
