import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event, ctx) => {
    const options = event.systemPromptOptions;
    const tools = options.selectedTools;
    if (!tools.includes('apply_patch')) return;
    const patch = pi.getAllTools().find(tool => tool.name === 'apply_patch');
    if (!patch?.sourceInfo?.path.includes('/node_modules/@xl0/pi-lovely-codex/')) return;

    // Don't broaden a read-only or custom tool selection. Probe on each turn so a
    // stale Mise shim after codex:uninstall doesn't strand Pi without editing tools.
    let ready = false;
    if (tools.includes('edit') && tools.includes('write')) {
      try {
        const result = await pi.exec('codex', ['--version'], { cwd: ctx.cwd, timeout: 2500, signal: ctx.signal });
        ready = result.code === 0 && /^codex-cli\s/m.test(result.stdout);
      } catch { /* Missing or broken launcher: keep edit/write. */ }
    }
    options.selectedTools = tools.filter(name => ready ? name !== 'edit' && name !== 'write' : name !== 'apply_patch');
  });
}
