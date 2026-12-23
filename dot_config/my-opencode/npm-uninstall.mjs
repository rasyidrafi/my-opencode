import fs from 'node:fs';
import path from 'node:path';

export function findNpmInstalls({ home, env, execute, name, bin }) {
  const mise = path.resolve(env.MISE_DATA_DIR || path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'mise'));
  const nodeInstalls = path.join(mise, 'installs/node');
  const prefixes = new Set();
  const result = execute('mise', ['exec', '--', 'npm', 'prefix', '-g'], { env, encoding: 'utf8' });
  if (!result.error && result.status === 0 && path.isAbsolute(result.stdout?.trim() || '')) {
    prefixes.add(path.resolve(result.stdout.trim()));
  }
  if (fs.existsSync(nodeInstalls)) {
    for (const entry of fs.readdirSync(nodeInstalls, { withFileTypes: true })) {
      if (entry.isDirectory()) prefixes.add(path.join(nodeInstalls, entry.name));
    }
  }
  const binaries = new Set();
  const installed = new Set();
  for (const prefix of prefixes) {
    binaries.add(path.join(prefix, 'bin', bin));
    if (!fs.existsSync(prefix)) continue;
    const real = fs.realpathSync(prefix);
    binaries.add(path.join(real, 'bin', bin));
    if (fs.existsSync(path.join(real, 'lib/node_modules', name))) installed.add(real);
  }
  return {
    prefixes: [...installed],
    matchesBinary(file) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
      if (binaries.has(path.normalize(file))) return true;
      // Also recognize a launcher left in T3 settings after an old Mise Node was pruned.
      const [version, directory, command, extra] = path.relative(nodeInstalls, file).split(path.sep);
      return /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version) && directory === 'bin' && command === bin && extra === undefined;
    },
  };
}

export function uninstallNpmInstalls({ prefixes, name, env, execute }) {
  for (const prefix of prefixes) {
    const node = path.join(prefix, 'bin/node');
    const npm = path.join(prefix, 'lib/node_modules/npm/bin/npm-cli.js');
    if (!fs.existsSync(node) || !fs.existsSync(npm)) throw new Error(`Cannot uninstall ${name} from ${prefix}: Node or npm is missing.`);
    const result = execute(node, [npm, 'uninstall', '-g', '--prefix', prefix, name], { env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`npm uninstall failed for ${name} in ${prefix}.`);
    if (fs.existsSync(path.join(prefix, 'lib/node_modules', name))) throw new Error(`${name} remains installed in ${prefix}.`);
  }
}
