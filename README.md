# my-opencode

Cross-platform personal dotfiles (**Linux**, **Windows**, **Android/Termux**) managed with **Chezmoi** and **Mise** for AI coding tools, shell integration, desktop/remote access, and Docker/networking workflows.

## Quick Start

### Linux & Windows

```sh
chezmoi init --source /abs/path/to/my-opencode
chezmoi apply
mise install
mise run shell:setup
mise run secrets:setup
mise run github:setup
```

- **Windows**: install [Git for Windows](https://git-scm.com/download/win) before `github:setup`. PowerShell and Git Bash hooks are installed by default; CMD `AutoRun` is opt-in via `mise run shell:setup -- --cmd`.
- Preview or validate setup tasks safely with `--check` or `--dry-run` where supported.

### Android / Termux

Install native prerequisites first, then bootstrap Mise Node and remaining tools:

```sh
pkg install curl dpkg coreutils libc++ openssl c-ares libicu libsqlite zlib libffi git
mise install http:node
mise install
```

- If migrating an existing `pkg` Node/npm install, run `mise run termux:node:setup -- --check` then `--remove-native`.

## Mise Tasks

Task definitions, arguments, and platform matrices live in [`.chezmoidata/mise.json`](.chezmoidata/mise.json).

### Core & Secrets

| Task | Platforms | Purpose |
| --- | --- | --- |
| `secrets:setup` | linux, windows, android | Sync Bitwarden secrets (`--check` validates manifest without vault access) |
| `github:setup` | linux, windows, android | Configure Git HTTPS credential helpers via Mise `gh` shim |
| `shell:setup` | linux, windows, android | Install Bash/Fish or PowerShell/Git Bash hooks (`--cmd`, `--check`, `--dry-run`) |
| `tools:cleanup` | linux, windows | Preview/remove unused older Mise installs (`--apply` to uninstall) |
| `azcli:setup` | linux, windows | Opt in to Azure CLI via Microsoft's Debian/Ubuntu installer or Windows Package Manager |
| `gcloud:setup` | linux, windows | Opt in to Google Cloud CLI and kubectl via APT or Windows Package Manager |
| `skills:list` / `skills:install` | linux, windows, android | List or symlink opt-in skills globally or into a project |

### AI Tools & Providers

| Task | Platforms | Purpose |
| --- | --- | --- |
| `hermes:setup` | linux | Configure and restart the installed Hermes user gateway with managed secrets |
| `provider:default` / `provider:local` | linux, windows, android | Switch Codex, OpenCode, and the DSH ACP profile between RawRoute endpoints |
| `codex:setup` | linux, windows | Start or restart the Codex app-server daemon |
| `opencode:setup` | linux, windows | Install OpenCode globally with npm |
| `openchamber:setup` / `openchamber:uninstall` | linux, windows | Install OpenCode and OpenChamber and manage startup (Linux: port `3563` with an Nginx proxy on `3000`; Windows: port `3000`) |
| `zcode:setup` | linux | Install the latest ZCode Desktop and its ACP server on Debian-family amd64 or arm64; open ZCode and sign in to use its account |
| `t3code:setup` / `t3code:connect` / `t3code:uninstall` | linux | Configure the T3 Code service for self-hosted Connect, link the machine, or remove the service |
| `muse:setup` | linux, windows | Install or update Meta's Muse Code CLI natively into `~/.local/bin` |
| `agy:setup` | linux, windows, android | Install or update Google's Antigravity CLI natively into `~/.local/bin` |
| `dsh:setup` | linux, windows | Install DeepSeek harness globally with npm and its ACP bridge into the `acp` profile; offer to add DeepSeek to a detected T3 Code installation on Linux (`--yes` accepts). Rerun after changing Node versions. |
| `playwriter:setup` / `playwriter:uninstall` | linux, windows | Start or restart the Playwriter relay daemon, or stop it |
| `cua:setup` | linux | Install or update Cua Driver and enable its graphical systemd user service |
| `chrome:setup` | linux, windows | Verify an existing Chromium browser or install Chrome Stable (Debian/Ubuntu amd64) |
| `code-server:setup` | linux | Install standalone `code-server` and restart its localhost service |

### Desktop, Media & Networking

| Task | Platforms | Purpose |
| --- | --- | --- |
| `desktop:setup` | linux | Provision Mint XFCE, fonts, shortcuts, timezone (`Asia/Jakarta`), and audio (`CRD_MINT_THEME=light` on first init) |
| `crd:setup` / `crd:uninstall` | linux | Install/start or purge Chrome Remote Desktop (Debian/Ubuntu amd64) |
| `selkies:setup` / `selkies:uninstall` | linux, android (setup) | Run browser-accessible XFCE desktop at `http://127.0.0.1:8443` |
| `termux:xfce:setup` | android | Provision Debian 13 PRoot (`my-opencode-xfce`) with Mint XFCE for Selkies |
| `termux:node:setup` | android | Verify or migrate Termux native `pkg` Node/npm to Mise |
| `mpv:setup` | linux | Install `mpv` and configure ModernZ OSC |
| `docker:setup` | linux | Set up native Docker CE (`--role host`) or SSH-backed CLI (`--role guest ...`) |
| `docker:forward:setup` | linux | Poll remote Docker every 120s and forward published TCP ports to guest localhost |
| `azure-mnt-cache:setup` | linux | Move host `/var/lib/docker` & `/var/lib/containerd` to `/mnt/docker-storage` and enable `/mnt/cache` |
| `cloudflared:setup` / `cloudflared:restart` | linux | Point systemd `cloudflared.service` drop-in at global Mise pin and restart |
| `tailscale:setup` | linux, windows | Connect/switch existing Tailscale client to `qilin-elver.ts.net` |

## AI Tools, Providers & Skills

- **T3 Code**: On each Linux machine, apply the dotfiles and run `mise run t3code:setup`. The first migration signs out the old T3 Connect account and keeps the existing T3 Code data and provider settings. Then run `mise run t3code:connect` and complete the device sign-in with the same account you use at [t3.r45.qzz.io](https://t3.r45.qzz.io). The service loads RawRoute credentials from that machine's managed secrets.

- **OpenCode & OpenChamber**: Run `mise run opencode:setup` for the CLI only, or `mise run openchamber:setup` for both. Both install the latest npm packages into the active Node installation's global prefix; rerun setup to update or after a Node upgrade. On Linux, OpenChamber requires Nginx and exposes a loopback proxy on port `3000` (upstream `3563`); passwordless access through Tailscale relies on tailnet access controls. Windows uses port `3000` directly.
  - Agent profiles (`build` default, `general`, `explore`, `reviewer`; `plan` disabled) are generated from [`dot_config/opencode/plugins/my-opencode/agent-policy.json`](dot_config/opencode/plugins/my-opencode/agent-policy.json).
  - The built-in subagent plugin is disabled globally, including when OpenCode runs through T3 Code; MCP delegation remains available.
  - The local plugin `local.my-opencode` ([`dot_config/opencode/plugins/my-opencode/`](dot_config/opencode/plugins/my-opencode)) removes `opencode_worktree_remove`. Restart the OpenCode server after editing imported plugin modules.
- **RawRoute**: Model metadata lives in [`.chezmoidata/rawroute.json`](.chezmoidata/rawroute.json). Models are shared by DSH and OpenCode unless their `harnesses` list limits them; `base-flash` and `base-pro` are available only in DSH; `base-alpha`, `base-beta`, and `base-charlie` are available only in OpenCode. Codex defaults (`gpt-6-luna`, `xhigh`) are managed by [`dot_codex/modify_config.toml`](dot_codex/modify_config.toml).
  - DSH is opt-in: `mise run dsh:setup` installs the latest harness into the active Node installation's npm global prefix. Rerun setup to update or after a Node upgrade; cleanup of the old Node version also removes packages installed under its prefix.
  - `provider:default` uses `RAWROUTE_BASE_URL` / `RAWROUTE_API_KEY`; `provider:local` uses `RAWROUTE_LOCAL_BASE_URL` / `RAWROUTE_LOCAL_API_KEY`.
  - Both tasks use the source checkout from the machine's Chezmoi configuration.
  - Chezmoi merges the Hermes RawRoute provider into `~/.hermes/config.yaml`. The Hermes-only catalog contains GPT Core, GPT Base, and GPT Peak, with GPT Core as the default and discovery disabled. GPT Base has a 512,000-token context window. The config uses Hermes' environment references for the URL and API key name. Reapply after a RawRoute endpoint switch to update the referenced variable names.
  - Install Hermes Agent, run `chezmoi apply`, then run `mise run hermes:setup` on Linux. The task installs the official user gateway unit if it is missing and restarts it through a wrapper that loads the managed shell and secrets environment on every launch. Run the task again after changing endpoints or refreshing secrets. Hermes can also read the active RawRoute pair from `~/.hermes/.env`. Chezmoi adds `~/.agents/skills` to Hermes' external skill directories, so it can discover shared skills such as `you-search`. The managed Hermes config sets `approvals.mode: "off"` for this profile, so terminal commands run without approval prompts.
  - DSH's `acp` profile receives its allowed models from the catalog. Launch it with `node ~/.config/dsh/acp.mjs` to open sessions on RawRoute. The launcher strips all ACP MCP server registrations and disables DSH's MCP resource tools. The initial model is `base-flash` unless `DSH_MODEL` is set. Restart an existing DSH process after switching endpoints. DSH stored credentials take precedence over environment variables. The pi-ai adapter supports text and image input.
- **Muse Code**: Chezmoi sets `agents.execution_capacity` to `1` in `~/.config/muse/settings.json`, seeding the required `schema_version` when missing and preserving other settings.
- **Skills & Userscripts**:
  - Shared skills are deployed under `~/.agents/skills/` (`whatsapp`, `filen-s3`, `you-search`, `computer-use`, `browser-use`, `t3code-delegation`, `opensrc`, `classification`). OpenCode skills are deployed under `~/.config/opencode/skills/` (`coding-workflow`, `openchamber-delegation`).
  - Opt-in skills (`ask-bun`, `ask-docker`) live in [`dot_local/share/my-opencode/optional-skills/`](dot_local/share/my-opencode/optional-skills): install via `mise run skills:install -- ask-bun --global` or `--project /abs/path`.
  - [`userscripts/popup-guard.user.js`](userscripts/popup-guard.user.js) is an opt-in Violentmonkey script with per-host `Off` / `Balanced` / `Strict` / `Allow` popup controls.

## Operational Notes

- **Azure CLI**: `mise run azcli:setup` installs the native package when missing. Linux requires Debian or Ubuntu and sudo; Windows requires Windows Package Manager (`winget`). Existing native installations are left unchanged. The former Mise installation can be removed with `mise run tools:cleanup -- --apply`.
- **Google Cloud CLI and kubectl**: `mise run gcloud:setup` installs missing native packages. Linux requires Debian or Ubuntu and sudo; Windows requires `winget`. Package managers control updates and versions. Remove former Mise installations with `mise run tools:cleanup -- --apply` after applying the configuration.
- **Secrets**: [`dot_config/secrets/manifest.json`](dot_config/secrets/manifest.json) maps Bitwarden to env vars, restricted files (`~/.config/secrets/generated/`), or `gh-auth`. Set the `USER_PHONE_NUMBER` Bitwarden item's password to your WhatsApp number in international format (country-code digits without `+`) for messages to yourself. On Linux, GitHub CLI stores its token in plaintext in its user-only configuration file to avoid keyring dependency. Rerun `mise run secrets:setup` after Bitwarden updates; never run `gh auth setup-git` afterwards (it hardcodes a versioned `gh` path).
- **SSH & Docker**: [`dot_ssh/modify_config`](dot_ssh/modify_config) manages endpoints for `soy`, `soy-wb`, `bull`, `halotec`, and `ono` (Tailscale) while preserving local `IdentityAgent`/`IdentityFile`. The optional Bitwarden agent fallback applies only to those aliases; `ono` selects the public key in `~/.ssh/ono.pub` with `IdentitiesOnly yes`. Docker endpoints are included from `~/.ssh/config.d/docker-*.conf`.
  - Host setup: `mise run docker:setup -- --role host` (authorize guest keys with `--authorize-key /path/to/key.pub`).
  - Guest setup: `mise run docker:setup -- --role guest --context <name> --ssh-alias <alias> --host <ip> --user <user> --identity <key> --known-hosts <file>`.
  - `azure-mnt-cache:setup` removes `/var/lib/docker` and `/var/lib/containerd` source trees after verified transfer (no rollback copy retained); host bind mounts must already reside on `/mnt`.
- **Desktop & Remote Access**:
  - `desktop:setup` binds `Super` (Whisker Menu) and `Ctrl+Shift+S` (clipboard area screenshot), installs the Infinix INBOOK X2 speaker fix when matching hardware/kernel is detected, and installs Debian 13 amd64 taskbar/screenshooter forks (`xfce4-docklike-plugin`, `xfce4-whiskermenu-plugin`, `xfce4-screenshooter`).
  - `desktop:setup` installs `power-profiles-daemon` for Xfce Power Manager and defaults to Power Saver on battery and Balanced on AC where no profile is set.
  - On Debian 13 amd64, `desktop:setup` installs verified GitHub release packages for the Xfce power settings. The aligned profile dropdown shows readable labels and offers **Power Saver (Turbo Off)** on supported Intel systems. Setup downloads prebuilt packages and does not need Docker or a compiler.
  - On machines with a detected Bluetooth adapter, `desktop:setup` installs BlueZ, Linux Mint's Blueman tray applet and manager, and Bluetooth audio support for PipeWire or PulseAudio.
  - `selkies:setup` listens on IPv4 loopback `http://127.0.0.1:8443` with authentication disabled; tunnel via `ssh -N -L 8443:127.0.0.1:8443 user@host`. On Termux, use `proot-distro ps` / `kill` to manage the background session.

## Testing

```sh
node --test tests/*.test.mjs dot_config/*/*.test.mjs
python3 -m unittest discover -s dot_config/cloudflared -p '*_test.py'
python3 -m unittest discover -s dot_config/docker-forward -p '*_test.py'
python3 -B -m unittest discover -s dot_local/share/my-opencode/optional-skills/tests
```
