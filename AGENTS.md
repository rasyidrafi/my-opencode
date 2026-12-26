# AGENTS.md

Instructions for AI coding agents working in this repository.

## Documentation Policy

- **Only two documentation `.md` files exist in this repository**: [`README.md`](README.md) (human setup and operational reference) and [`AGENTS.md`](AGENTS.md) (AI agent coding instructions).
- **Do not create** `docs/` directories, sub-`README.md` files, or extra documentation markdown files. Code, JSON schemas, and tests are the source of truth.
- Functional runtime markdown assets (`SKILL.md`, `references/*.md`, and OpenCode agent templates under `.chezmoitemplates/opencode-agents/` and `dot_config/opencode/agents/`) are **not** documentation—keep them scoped to their runtime purpose.
- Update `README.md` only when user-facing setup, tasks, or operational behavior changes, keeping it concise. Update `AGENTS.md` only when repository architecture, invariants, or verification workflows change.

## Architecture & Source of Truth Map

This is a **Chezmoi + Mise** source repository. Never edit deployed files in `$HOME` directly—edit the source files here:

| Area | Source of Truth |
| --- | --- |
| Pinned tools, versions, platform support & `mise` task catalog | [`.chezmoidata/mise.json`](.chezmoidata/mise.json), [`dot_config/mise/config.toml.tmpl`](dot_config/mise/config.toml.tmpl) |
| Platform detection & task guards | [`dot_config/my-opencode/platform.mjs`](dot_config/my-opencode/platform.mjs), [`dot_config/my-opencode/prerequisites.mjs`](dot_config/my-opencode/prerequisites.mjs) |
| DSH RawRoute model definitions & Codex/DSH endpoint switching | [`.chezmoidata/rawroute.json`](.chezmoidata/rawroute.json), [`dot_config/rawroute/setup.mjs`](dot_config/rawroute/setup.mjs) |
| Muse settings and CLI installation (`muse:setup`) | `dot_config/muse/modify_private_settings.json`, `dot_config/muse/setup.mjs` |
| Pi settings & RawRoute provider (reads the mode marker at startup) | [`dot_pi/agent/modify_settings.json`](dot_pi/agent/modify_settings.json), [`dot_pi/agent/extensions/rawroute.ts`](dot_pi/agent/extensions/rawroute.ts), [`dot_pi/agent/lib/rawroute-continuation.ts`](dot_pi/agent/lib/rawroute-continuation.ts) |
| DSH ACP RawRoute provider | [`dot_dsh/profiles/acp/modify_cordis.patch.yml`](dot_dsh/profiles/acp/modify_cordis.patch.yml), [`dot_config/dsh/acp.mjs`](dot_config/dsh/acp.mjs) |
| OpenCode config & agent policy | [`dot_config/opencode/plugins/my-opencode/agent-policy.json`](dot_config/opencode/plugins/my-opencode/agent-policy.json), [`.chezmoitemplates/opencode.json.tmpl`](.chezmoitemplates/opencode.json.tmpl), [`.chezmoitemplates/opencode-providers.json`](.chezmoitemplates/opencode-providers.json), [`dot_config/opencode/modify_opencode.json`](dot_config/opencode/modify_opencode.json) |
| OpenChamber settings, preferences & provider logos | [`.chezmoitemplates/openchamber/`](.chezmoitemplates/openchamber), [`dot_config/openchamber/`](dot_config/openchamber) |
| OpenCode runtime plugin (`local.my-opencode`) | [`dot_config/opencode/plugins/my-opencode/index.js`](dot_config/opencode/plugins/my-opencode/index.js) |
| Codex config merge & Luna-only catalog generated from the official CLI | [`dot_codex/modify_config.toml`](dot_codex/modify_config.toml), [`dot_config/codex/setup.mjs`](dot_config/codex/setup.mjs) |
| Secrets reference manifest | [`dot_config/secrets/manifest.json`](dot_config/secrets/manifest.json) |
| Tailscale account connection & nginx SNI router to Tailscale Serve 8443 | [`dot_config/tailscale/setup.mjs`](dot_config/tailscale/setup.mjs), [`dot_config/tailscale/router.mjs`](dot_config/tailscale/router.mjs), [`dot_config/t3code/setup.mjs`](dot_config/t3code/setup.mjs) |
| SSH managed endpoints | [`dot_ssh/modify_config`](dot_ssh/modify_config) |
| Non-deployed repo paths / retired home targets | [`.chezmoiignore`](.chezmoiignore), [`.chezmoiremove`](.chezmoiremove) |
| Whisker Menu fork source | [`external/xfce4-whiskermenu-plugin`](external/xfce4-whiskermenu-plugin) submodule; desktop setup installs the pinned release package |
| Docklike fork source | [`external/xfce4-docklike-plugin`](external/xfce4-docklike-plugin) submodule; desktop setup installs the pinned release package |
| Screenshooter fork source | [`external/xfce4-screenshooter`](external/xfce4-screenshooter) submodule; desktop setup installs the pinned release package |
| XFCE Power Manager fork source | [`external/xfce4-power-manager`](external/xfce4-power-manager) submodule (upstream master base); desktop setup installs pinned release packages built from the fork's Meson source with its `debian/` packaging |
| Power Profiles Daemon fork source | [`external/power-profiles-daemon`](external/power-profiles-daemon) submodule; desktop setup installs the pinned release package built from the fork source and its Debian packaging |
| Inbook X2 Audio fork source | [`external/inbook-x2-audio`](external/inbook-x2-audio) submodule; desktop setup installs the pinned release package on supported hardware and kernel |

## Editing Conventions & Invariants

- **Chezmoi `modify_*` templates**: Must remain idempotent, preserve unmanaged user settings (e.g., local SSH `IdentityAgent`/`IdentityFile`, Codex project trust entries, unrelated OpenCode plugins/settings), and keep LF line endings as configured in [`.gitattributes`](.gitattributes). Codex's top-level model, reasoning effort and catalog path are managed.
- **Platform support**: Mise tasks and tools target Linux. Keep task guards and Mise rendering aligned, and reject Android/Termux even when it reports Linux.
- Mise tools may declare `architectures` using Chezmoi architecture names; render unsupported architectures as disabled entries.
- **Ignore & cleanup rules**:
  - Any repository-only file (`AGENTS.md`, `README.md`, tests, `userscripts/**`, generated/lock markers) must be excluded in [`.chezmoiignore`](.chezmoiignore) so `chezmoi apply` does not copy it into `$HOME`.
  - When retiring previously deployed files from `$HOME`, add their target paths to [`.chezmoiremove`](.chezmoiremove).
  - Base `chezmoi apply` deploys setup scripts and configures globally pinned Mise tools, not opt-in app settings. Opt-in tasks install first, use `setup-config.mjs` for targeted Chezmoi merges, then start or restart any service they own. Account/tunnel adoption and one-time migrations do not provision external services.
  - DSH applies its managed patch after installing or verifying the ACP profile package. RawRoute switching can update configured clients and set the mode marker without provisioning optional apps.
- **External fork submodules**: Keep `external/` and `.gitmodules` out of the deployed home. Push fork commits before updating their submodule references; when changing a desktop package release, keep its source commit and submodule reference aligned.
- **OpenChamber setup**: `openchamber:setup` installs community `v*-c.*` releases from `rasyidrafi/openchamber` (never upstream `v*` tags and never the deprecated `rasyidrafi/openchamber-deployment` repo), checksum-verified via `SHA256SUMS` against the installed package version; startup keeps the proxy on port `3000` with upstream `3563`.
- **OpenCode plugin separation**: `opencode:setup` and `openchamber:setup` use Chezmoi to generate agent files and `opencode.json` settings from `agent-policy.json`. Do not re-enforce agent prompts/permissions/models inside `dot_config/opencode/plugins/my-opencode/index.js`. Note that edits to transitive ESM imports under `my-opencode/` require an OpenCode server restart due to Bun module caching.
- **Security & secrets**: Never commit secret values, generated secret files, backups, or tokens. Keep `dot_config/secrets/manifest.json` limited to Bitwarden item references.

## Verification

Run the affected tests (or full suite) after edits; tests run in isolation without mutating the real `$HOME` or installing system packages:

```sh
node --test tests/*.test.mjs dot_config/*/*.test.mjs
python3 -m unittest discover -s dot_config/cloudflared -p '*_test.py'
python3 -m unittest discover -s dot_config/docker-forward -p '*_test.py'
python3 -B -m unittest discover -s dot_local/share/my-opencode/optional-skills/tests
```

Note: `tests/ssh-config.test.mjs` requires `chezmoi` and OpenSSH; full file-transfer tests in `dot_config/azure-mnt-cache/setup.test.mjs` require `rsync`.
