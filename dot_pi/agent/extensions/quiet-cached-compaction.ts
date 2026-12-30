import { existsSync } from 'node:fs';
import type { ExtensionAPI, ExtensionContext, ExtensionFactory } from '@earendil-works/pi-coding-agent';

export default async function (pi: ExtensionAPI) {
  // Pi still installs the pinned package; settings disable its unwrapped entry point.
  const entry = '../npm/node_modules/pi-cached-compaction/index.ts';
  if (!existsSync(new URL(entry, import.meta.url))) return;
  const { default: cachedCompaction }: { default: ExtensionFactory } = await import(entry);
  const on: ExtensionAPI['on'] = <E, C>(name: string, handler: (event: E, ctx: C) => unknown) =>
    Reflect.apply(pi.on, pi, [name, (event: E, ctx: C & ExtensionContext) => {
      if (name === 'project_trust') return handler(event, ctx);
      // Wrap only this extension's context; the shared Pi UI and other statuses are untouched.
      const ui = new Proxy(ctx.ui, {
        get(target, property) {
          if (property !== 'setStatus') return Reflect.get(target, property);
          return (key: string, text: string | undefined) => {
            if (key !== 'cached-compaction') target.setStatus(key, text);
          };
        },
      });
      return handler(event, new Proxy(ctx, {
        get(target, property) { return property === 'ui' ? ui : Reflect.get(target, property); },
      }));
    }]);
  return cachedCompaction({ ...pi, on });
}
