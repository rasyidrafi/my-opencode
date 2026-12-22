# my-opencode

Linux personal dotfiles managed with **Chezmoi** and **Mise** for AI coding tools, shell integration, desktop/remote access, and Docker/networking workflows.

## Quick Start

### Linux

```sh
chezmoi init --source /abs/path/to/my-opencode
chezmoi apply
mise install
mise run shell:setup
mise run secrets:setup
mise run github:setup
```

- Preview or validate setup tasks safely with `--check` or `--dry-run` where supported.
- Mise installs the Bitwarden Agent Access CLI (`aac`) on Linux x86-64; the pinned release has no Linux ARM binary.
- After `mise run dsh:setup`, run `chezmoi apply` again to configure the DeepSeek ACP profile.
- To work on the Docklike or Whisker Menu forks, initialize their pinned sources with `git submodule update --init --recursive`. Desktop setup installs verified release packages and does not require the submodules.

## Mise Tasks

Task definitions, arguments, and platform matrices live in [`.chezmoidata/mise.json`](.chezmoidata/mise.json).

### Core & Secrets

| Task | Platforms | Purpose |
| --- | --- | --- |
| `secrets:setup` | linux | Sync Bitwarden secrets (`--check` validates manifest without vault access) |
| `github:setup` | linux | Configure Git HTTPS credential helpers via Mise `gh` shim |
| `shell:setup` | linux | Install Bash/Fish hooks (`--check`, `--dry-run`) |
| `tools:cleanup` | linux | Preview/remove unused older Mise installs (`--apply` to uninstall) |
| `azcli:setup` | linux | Opt in to Azure CLI via Microsoft's Debian/Ubuntu installer |
| `gcloud:setup` | linux | Opt in to Google Cloud CLI and kubectl via APT |
| `skills:list` / `skills:install` | linux | List or symlink opt-in skills globally or into a project |

### AI Tools & Providers

| Task | Platforms | Purpose |
| --- | --- | --- |
| `provider:default` / `provider:local` | linux | Switch RawRoute endpoints for Codex, OpenCode, Pi and the DSH ACP profile when installed |
| `codex:setup` / `codex:uninstall` | linux | Install Codex and start its app-server daemon, or stop the daemon and remove Codex, its local credentials, configuration, sessions, threads and app data |
| `pi:setup` | linux | Install or update the Pi coding agent (`@earendil-works/pi-coding-agent`) globally with npm for the active Node version |
| `opencode:setup` | linux | Install OpenCode globally with npm |
| `openchamber:setup` / `openchamber:uninstall` | linux | Install OpenCode and the community OpenChamber release and manage startup (port `3563` with an Nginx proxy on `3000`) |
| `zcode:setup` | linux | Install the latest ZCode Desktop and ACP server versions on Debian-family amd64 or arm64, only when outdated; open ZCode and sign in to use its account |
| `t3code:setup` / `t3code:connect` / `t3code:uninstall` | linux | Install the official T3 Code CLI for the deployment's release train and restart its service when already installed, link or verify the machine on the self-hosted relay, or remove the service, launcher, data, caches, live releases, and Tailscale route |
| `agy:setup` / `agy:uninstall` | linux | Install or update Google's Antigravity CLI, or remove it and its local data, including shared Antigravity configuration and backend data under `~/.gemini` |
| `muse:uninstall` | linux | Remove Muse Code from `~/.local/bin` and delete its local settings, credentials, and sessions (no sudo) |
| `dsh:setup` / `dsh:uninstall` | linux | Install DeepSeek harness globally with npm and its ACP bridge into the `acp` profile; offer to add DeepSeek to a detected T3 Code installation on Linux (`--yes` accepts). Rerun after changing Node versions. Uninstall removes the npm package, all `~/.dsh` state, and the T3 Code registration. |
| `playwriter:setup` / `playwriter:uninstall` | linux | Start or restart the Playwriter relay daemon, or stop it |
| `cua:setup` | linux | Install or update Cua Driver and enable its graphical systemd user service |
| `chrome:setup` | linux | Verify an existing Chromium browser or install Chrome Stable (Debian/Ubuntu amd64) |
| `code-server:setup` / `code-server:uninstall` | linux | Install standalone `code-server` and restart its localhost service, or remove the managed service and standalone releases while preserving configuration and user data |

### Desktop, Media & Networking

| Task | Platforms | Purpose |
| --- | --- | --- |
| `desktop:setup` | linux | Provision Mint XFCE, fonts, shortcuts, timezone (`Asia/Jakarta`), and audio (`CRD_MINT_THEME=light` on first init) |
| `crd:setup` / `crd:uninstall` | linux | Install/update or purge Chrome Remote Desktop (Debian/Ubuntu amd64); updates restart active remote sessions |
| `selkies:setup` / `selkies:uninstall` | linux | Run browser-accessible XFCE desktop at `http://127.0.0.1:8443` |
| `mpv:setup` | linux | Install or update package-managed `mpv` and configure the latest ModernZ OSC |
| `docker:setup` | linux | Set up native Docker CE (`--role host`) or SSH-backed CLI (`--role guest ...`) |
| `docker:forward:setup` | linux | Poll remote Docker every 120s and forward published TCP ports to guest localhost |
| `azure-mnt-cache:setup` | linux | Move host `/var/lib/docker` & `/var/lib/containerd` to `/mnt/docker-storage` and enable `/mnt/cache` |
| `cloudflared:setup` / `cloudflared:restart` | linux | Point systemd `cloudflared.service` drop-in at global Mise pin and restart |
| `tailscale:setup` | linux | Connect/switch existing Tailscale client to `qilin-elver.ts.net` |

## AI Tools, Providers & Skills


- **Codex**: `mise run codex:setup` installs Codex into the active Node installation’s npm global prefix if missing or outdated and updates and starts its app-server daemon; when already current, it skips reinstalling. Run it again after changing Node versions, or to pick up a newer Codex version. `mise run codex:uninstall` removes the active npm installation and installations in Mise-managed Node versions, plus the default and current `CODEX_HOME` and Codex XDG data, including credentials and all local sessions and threads. This deletion is irreversible; a later `chezmoi apply` can recreate managed Codex configuration.

- **T3 Code**: On each Linux machine, apply the dotfiles and run `mise run t3code:setup` for the service or `mise run t3code:connect` to also link or verify the machine. If prompted, sign in with the account you use at [t3.r45.qzz.io](https://t3.r45.qzz.io). The CLI is always the **official upstream** release (via `t3.codes/install.sh`); only the web app and relay endpoints point at the self-hosted deployment. The target version follows the deployment's release train from [version.json](https://t3.r45.qzz.io/version.json) (suffixes like `-source.g<sha>` are stripped; if that train has no official release yet, the latest official stable is used). Both tasks stop if the release is unavailable or invalid, and refuse to downgrade below the official target. Updates keep the machine identity, data, provider settings and working self-hosted link. Rerunning either task restarts the service when it is already installed on the target version, so it picks up refreshed secrets and settings; a fresh install or upgrade is started by the service installer itself. The service loads RawRoute credentials from managed secrets. `mise run t3code:uninstall` stops and removes the service (including its drop-ins), Tailscale route, CLI launcher, downloaded versions, all `~/.t3` data, caches, and local live-release files; the Chezmoi-managed files under `~/.config/t3code` stay so `t3code:setup` can reinstall.

- **OpenCode & OpenChamber**: Run `mise run opencode:setup` for the CLI only, or `mise run openchamber:setup` for both. `opencode:setup` installs the latest `@opencode/cli` npm package; `openchamber:setup` installs the latest community (`v*-c.*`) `@openchamber/web` release tarball from [rasyidrafi/openchamber](https://github.com/rasyidrafi/openchamber) GitHub Releases, checksum-verified. Both install into the active Node installation's global prefix only when missing or outdated; rerun setup after a Node upgrade or to check for a newer version. On Linux, OpenChamber requires Nginx and exposes a proxy on port `3000` (upstream `3563`) to local and Tailscale networks. The Nginx proxy only makes browser access look like localhost (the UI otherwise refuses non-localhost origins); the online pairing link goes through OpenChamber's own relay instead and does not use Nginx. Setup prints direct connection addresses, including when an update is scheduled to restart, and after the restart it generates a fresh single-use online pairing link for another OpenChamber (`openchamber://connect?...`, via `openchamber connect-url --relay --kind hub`) and prints it in the terminal — links expire after about 10 minutes, so rerun `openchamber:setup` for a new one. Configure an OpenChamber UI password to protect access from other devices. The printed addresses are direct connections, not pairing links.
  - Agent profiles (`build` default, `general`, `explore`, `reviewer`; `plan` disabled) are generated from [`dot_config/opencode/plugins/my-opencode/agent-policy.json`](dot_config/opencode/plugins/my-opencode/agent-policy.json).
  - The built-in subagent plugin is disabled globally, including when OpenCode runs through T3 Code. The main agent works alone unless you explicitly ask it to delegate through an available tool such as MCP.
  - The local plugin `local.my-opencode` ([`dot_config/opencode/plugins/my-opencode/`](dot_config/opencode/plugins/my-opencode)) removes `opencode_worktree_remove`. Restart the OpenCode server after editing imported plugin modules.
  - [OpenCode providers](.chezmoitemplates/opencode-providers.json): `kenari` and `tokenharbor` use the models.dev provider IDs and icons with model-specific overrides. `halotec` and `nara` use custom definitions and OpenChamber logos. `opendesign` stays the built-in models.dev provider (OAuth account in the encrypted credentials bundle); any local model overrides for it are preserved, not redefined here.
  - `agents.title` is primary, experimental MCP skills stay off, and background compaction is disabled (`compaction.background: false`) so automatic compaction only summarizes when it actually triggers. Provider credentials are stored in the repository only as AES-256-GCM ciphertext in [`dot_config/opencode/credentials.enc.json`](dot_config/opencode/credentials.enc.json), encrypted with the Bitwarden-managed `OPENCODE_CREDENTIALS_KEY` secret. `openchamber:setup` fails when that key is unset, skips import when `~/.local/share/opencode/opencode.db` already has stored credentials, and otherwise decrypts and imports them via `opencode auth import` while keeping the key out of `~/.config/openchamber/startup.env`. After adding or changing provider credentials, refresh the bundle with `opencode --standalone auth export | node dot_config/opencode/credentials.mjs encrypt > dot_config/opencode/credentials.enc.json` (with the secret environment loaded), then reapply with `chezmoi apply`.
  - OpenChamber voice keys use the same ciphertext pattern in [`dot_config/openchamber/voice-keys.enc.json`](dot_config/openchamber/voice-keys.enc.json), encrypted with the same `OPENCODE_CREDENTIALS_KEY` secret. `openchamber:setup` decrypts it into `~/.config/openchamber/voice-keys.json` (mode `0600`) when that file does not exist yet and leaves an existing file untouched, keeping the key out of the child env and `startup.env`. After changing the transcribe key in the UI, refresh it with `node dot_config/openchamber/voice-keys.mjs encrypt < ~/.config/openchamber/voice-keys.json > dot_config/openchamber/voice-keys.enc.json` (with the secret environment loaded), then reapply with `chezmoi apply`. The managed server and model that use it live in [`.chezmoitemplates/openchamber/settings.json`](.chezmoitemplates/openchamber/settings.json) (`sttProvider`, `sttServerUrl`, `sttModel`) with `dictationAutoSend` in [`preferences.json`](.chezmoitemplates/openchamber/preferences.json).
  - Provider icons and logos are managed in [`.chezmoitemplates/openchamber/preferences.json`](.chezmoitemplates/openchamber/preferences.json) and [`dot_config/openchamber/provider-logos/`](dot_config/openchamber/provider-logos).
- **RawRoute**: DSH model metadata lives in [`.chezmoidata/rawroute.json`](.chezmoidata/rawroute.json). Codex defaults (`gpt-6-luna`, `xhigh`) are managed by [`dot_codex/modify_config.toml`](dot_codex/modify_config.toml).
  - DSH is opt-in: `mise run dsh:setup` installs the latest harness into the active Node installation's npm global prefix only when missing or outdated. Rerun setup after a Node upgrade or to check for a newer version; cleanup of the old Node version also removes packages installed under its prefix.
  - `provider:default` uses `RAWROUTE_BASE_URL` / `RAWROUTE_API_KEY`; `provider:local` uses `RAWROUTE_LOCAL_BASE_URL` / `RAWROUTE_LOCAL_API_KEY`.
  - Both tasks use the source checkout from the machine's Chezmoi configuration.
  - **Pi**: `chezmoi apply` manages Pi's settings and RawRoute extension. After `mise run pi:setup`, launch `pi` in a shell with the selected URL and key loaded. Restart Pi after switching endpoints. RawRoute exposes only `gpt-6-luna` via OpenAI Responses with `max` reasoning by default. No `/login` is needed. Separately authenticated providers can still appear in `/model`.
  - DSH's `acp` profile receives its allowed models from the catalog. Launch it with `node ~/.config/dsh/acp.mjs` to open sessions on RawRoute. The launcher forwards ACP MCP server registrations (such as T3 Code's) to the bridge unchanged, and DSH's MCP resource tools stay enabled. The initial model is `base-flash` unless `DSH_MODEL` is set. Restart an existing DSH process after switching endpoints. DSH stored credentials take precedence over environment variables. The pi-ai adapter supports text and image input.
- **Skills & Userscripts**:
  - Shared skills are deployed under `~/.agents/skills/` (`whatsapp`, `filen-s3`, `you-search`, `computer-use`, `browser-use`, `delegation`, `opensrc`, `classification`). When `~/workspace` exists, `chezmoi apply` also symlinks them into `~/workspace/custom-skills/`.
  - `classification` and `filen-s3` are available when explicitly called. OpenCode disables the `cua-driver`, `opencode`, and `report` skills.
  - The WhatsApp skill reads ingested history from Turso using `WHATSAPP_DB_URL` and a read-only `WHATSAPP_DB_AUTH_TOKEN`; Bun downloads its pinned client on first use. It uses GOWA for messaging and account operations.
  - Opt-in skills (`ask-bun`, `ask-docker`) live in [`dot_local/share/my-opencode/optional-skills/`](dot_local/share/my-opencode/optional-skills): install via `mise run skills:install -- ask-bun --global` or `--project /abs/path`.
  - [`userscripts/popup-guard.user.js`](userscripts/popup-guard.user.js) is an opt-in Violentmonkey script with per-host `Off` / `Balanced` / `Strict` / `Allow` popup controls.

## Operational Notes

- **Azure CLI**: `mise run azcli:setup` installs or updates the native package using APT. Requires Debian or Ubuntu and sudo. The former Mise installation can be removed with `mise run tools:cleanup -- --apply`.
- **Google Cloud CLI and kubectl**: `mise run gcloud:setup` installs or updates the native packages using APT. Requires Debian or Ubuntu and sudo. Remove former Mise installations with `mise run tools:cleanup -- --apply` after applying the configuration.
- **Secrets**: [`dot_config/secrets/manifest.json`](dot_config/secrets/manifest.json) maps Bitwarden to env vars, restricted files (`~/.config/secrets/generated/`), or `gh-auth`. Set `DEFAULT_RECEIVER_PHONE` to your WhatsApp number in international format (country-code digits without `+`) and `DEFAULT_SENDER_DEVICE_ID` to the GOWA device slot. On Linux, GitHub CLI stores its token in plaintext in its user-only configuration file to avoid keyring dependency. Rerun `mise run secrets:setup` after Bitwarden updates; never run `gh auth setup-git` afterwards (it hardcodes a versioned `gh` path).
- **Provider synchronization**: `openchamber:setup` checks the deployed managed provider definitions against OpenCode's config, updating changed managed fields while preserving additional local providers, models, and settings. It leaves the config untouched when those fields already match. Run `chezmoi apply` after changing the source provider definitions, before running setup.
- **SSH & Docker**: [`dot_ssh/modify_config`](dot_ssh/modify_config) manages endpoints for `soy`, `soy-wb`, `bull`, `halotec`, and `ono` (Tailscale) while preserving local `IdentityAgent`/`IdentityFile`. The optional Bitwarden agent fallback applies only to those aliases; `ono` selects the public key in `~/.ssh/ono.pub` with `IdentitiesOnly yes`. Docker endpoints are included from `~/.ssh/config.d/docker-*.conf`.
  - Host setup: `mise run docker:setup -- --role host` (authorize guest keys with `--authorize-key /path/to/key.pub`).
  - Guest setup: `mise run docker:setup -- --role guest --context <name> --ssh-alias <alias> --host <ip> --user <user> --identity <key> --known-hosts <file>`.
  - `azure-mnt-cache:setup` removes `/var/lib/docker` and `/var/lib/containerd` source trees after verified transfer (no rollback copy retained); host bind mounts must already reside on `/mnt`.
- **Desktop & Remote Access**:
  - `desktop:setup` binds `Super` (Whisker Menu) and `Ctrl+Shift+S` (clipboard area screenshot), installs the Infinix INBOOK X2 speaker fix when matching hardware/kernel is detected, and installs Debian 13 amd64 taskbar/screenshooter forks (`xfce4-docklike-plugin`, `xfce4-whiskermenu-plugin`, `xfce4-screenshooter`).
  - On Debian 13 and Ubuntu 24.04 amd64, `desktop:setup` upgrades outdated XApp panel plugins to prevent status icons disappearing after a panel restart.
  - `desktop:setup` installs `power-profiles-daemon` for Xfce Power Manager and defaults to Power Saver on battery and Balanced on AC where no profile is set.
  - On Debian 13 amd64, `desktop:setup` installs verified GitHub release packages for the Xfce power settings. The aligned profile dropdown shows readable labels and offers **Power Saver (Turbo Off)** on supported Intel systems. Setup downloads prebuilt packages and does not need Docker or a compiler.
  - On machines with a detected Bluetooth adapter, `desktop:setup` installs BlueZ, Linux Mint's Blueman tray applet and manager, and Bluetooth audio support for PipeWire or PulseAudio.
  - `selkies:setup` listens on IPv4 loopback `http://127.0.0.1:8443` with authentication disabled; tunnel via `ssh -N -L 8443:127.0.0.1:8443 user@host`.

## Testing

```sh
node --test tests/*.test.mjs dot_config/*/*.test.mjs
python3 -m unittest discover -s dot_config/cloudflared -p '*_test.py'
python3 -m unittest discover -s dot_config/docker-forward -p '*_test.py'
python3 -B -m unittest discover -s dot_local/share/my-opencode/optional-skills/tests
```
