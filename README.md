# my-opencode

Linux personal dotfiles managed with **Chezmoi** and **Mise** for AI coding tools, shell integration, desktop/remote access, and Docker/networking workflows.

## Quick Start

### Linux

```sh
chezmoi init --source /abs/path/to/my-opencode
chezmoi apply
mise install
mise reshim
chezmoi apply
mise run shell:setup
mise run secrets:setup
```

- Preview or validate setup tasks safely with `--check` or `--dry-run` where supported.
- The second `chezmoi apply` configures Git HTTPS credentials once the Mise `gh` shim exists. It preserves custom credential helpers.
- Opt-in setups install missing apps and apply any managed configuration. Rerun the app's `*:setup` to refresh it. A plain `chezmoi apply` writes the minimal OpenCode config but does not install optional apps. Setup tasks that own a daemon also start or restart it.
- To work on the Docklike or Whisker Menu forks, initialize their pinned sources with `git submodule update --init --recursive`. Desktop setup installs verified release packages and does not require the submodules.

## Mise Tasks

Task definitions, arguments, and platform matrices live in [`.chezmoidata/mise.json`](.chezmoidata/mise.json).

### Core & Secrets

| Task | Platforms | Purpose |
| --- | --- | --- |
| `secrets:setup` | linux | Sync Bitwarden secrets (`--check` validates manifest without vault access) |
| `github:setup` | linux | Manually retry Git HTTPS credential-helper configuration (normally applied by Chezmoi) |
| `shell:setup` | linux | Install Bash/Fish hooks (`--check`, `--dry-run`) |
| `tools:cleanup` | linux | Preview/remove unused older Mise installs (`--apply` to uninstall) |
| `azcli:setup` | linux | Opt in to Azure CLI via Microsoft's Debian/Ubuntu installer |
| `gcloud:setup` | linux | Opt in to Google Cloud CLI and kubectl via APT |
| `skills:list` / `skills:install` | linux | List or symlink opt-in skills globally or into a project |

### AI Tools & Providers

| Task | Platforms | Purpose |
| --- | --- | --- |
| `provider:default` / `provider:local` | linux | Switch the RawRoute mode and update already-configured clients without installing optional apps |
| `codex:setup` / `codex:uninstall` | linux | Install Codex and start its app-server daemon, or stop the daemon and remove Codex, its local credentials, configuration, sessions, threads and app data |
| `pi:setup` / `pi:uninstall` | linux | Install or update Pi with GPT editing, cached compaction and managed RawRoute settings, or remove its npm installations and default agent data (`~/.pi/agent`) |
| `opencode:setup` | linux | Install or update the OpenCode CLI globally with npm |
| `opencode:uninstall` | linux | Remove OpenCode, permanently delete its local data and unlink its managed T3 Code provider |
| `openchamber:uninstall` | linux | Remove an existing OpenChamber installation, its services and local data |
| `zcode:setup` | linux | Install the latest ZCode Desktop and ACP server versions on Debian-family amd64 or arm64, only when outdated; open ZCode and sign in to use its account |
| `t3code:setup` / `t3code:connect` / `t3code:uninstall` | linux | Install or update the T3 Code service, link through T3 Connect or pair over Tailscale, or uninstall and remove local data |
| `agy:setup` / `agy:uninstall` | linux | Install or update Google's Antigravity CLI, or remove it and its local data, including shared Antigravity configuration and backend data under `~/.gemini` |
| `muse:setup` | linux | Install or update native Muse Code in `~/.local/bin` without managing its settings |
| `muse:uninstall` | linux | Remove Muse Code from `~/.local/bin` and delete its local settings, credentials, and sessions (no sudo) |
| `dsh:setup` / `dsh:uninstall` | linux | Install DeepSeek harness and its ACP bridge, apply the managed `acp` profile, and offer to add DeepSeek to a detected T3 Code installation on Linux (`--yes` accepts). Rerun after changing Node versions. Uninstall removes the npm package, all `~/.dsh` state, and the T3 Code registration. |
| `playwriter:setup` / `playwriter:uninstall` | linux | Install or update Playwriter and start or restart its relay, or stop the relay |
| `cua:setup` | linux | Install or update Cua Driver and enable its graphical systemd user service |
| `chrome:setup` | linux | Verify an existing Chromium browser or install Chrome Stable (Debian/Ubuntu amd64) |
| `code-server:setup` / `code-server:uninstall` | linux | Install standalone `code-server` and restart its localhost service, or remove the managed service and standalone releases while preserving configuration and user data |

### Desktop, Media & Networking

| Task | Platforms | Purpose |
| --- | --- | --- |
| `desktop:setup` | linux | Provision Mint XFCE, fonts, shortcuts, timezone (`Asia/Jakarta`), and audio (`CRD_MINT_THEME=light` on first init) |
| `crd:setup` / `crd:uninstall` | linux | Install/update or purge Chrome Remote Desktop (Debian/Ubuntu amd64); setup restarts active remote sessions |
| `selkies:setup` / `selkies:uninstall` | linux | Run browser-accessible XFCE desktop at `http://127.0.0.1:8443` |
| `mpv:setup` | linux | Install or update package-managed `mpv` and configure the latest ModernZ OSC |
| `docker:setup` | linux | Set up native Docker CE and restart an existing host daemon (`--role host`), or configure SSH-backed clients (`--role guest ...`) |
| `memory:status` / `memory:setup` / `memory:rollback` | linux | Inspect cgroup v2 memory, review or apply workload caps or SSH protection, or remove an owned drop-in |
| `docker:forward:setup` | linux | Poll remote Docker every 120s and forward published TCP ports to guest localhost |
| `azure-mnt-cache:setup` | linux | Move host `/var/lib/docker` & `/var/lib/containerd` to `/mnt/docker-storage` and enable `/mnt/cache` |
| `cloudflared:setup` / `cloudflared:restart` | linux | Adopt an existing running tunnel service, point it at the global Mise pin, and restart it |
| `tailscale:setup` / `tailscale:router:setup` | linux | Connect/switch existing Tailscale client to `qilin-elver.ts.net`; install/repair the nginx SNI router (DuckDNS names terminate locally, Tailscale Serve passes through on 8443) |

Run service setups during a maintenance window if active connections or Docker workloads may be affected. Desktop provisioning leaves existing graphical login sessions alone. Tailscale setup and Cloudflared integration require a separately provisioned client/account or tunnel.

## AI Tools, Providers & Skills


- **Codex**: After `chezmoi apply`, run `mise run codex:setup` even if Codex is already installed. It installs or updates the official `@openai/codex` in the active Node installation, extracts `gpt-6.3-astra` and `gpt-6-luna` from `codex debug models --bundled` into `~/.codex/rawroute-models.json`, defaults to Astra with `persistent` reasoning, then updates and starts the app-server daemon. The catalog limits the picker, not explicit model requests. Rerun setup after changing Node versions or to update Codex. `mise run codex:uninstall` irreversibly removes the active and Mise-managed npm installations, default and current `CODEX_HOME`, and Codex XDG data, including credentials, sessions and threads.

- **T3 Code**: Apply the dotfiles, run `mise run t3code:setup` (community) or `mise run t3code:setup --upstream` (official), then run `mise run t3code:connect` to link or verify it at [app.t3.codes](https://app.t3.codes). Both connection modes use the installed service without installing, updating, or switching builds. Community setup downloads the latest [community release](https://github.com/rasyidrafi/t3code-deployment/releases/latest) (`vX.Y.Z-c.N`, currently Linux x64 glibc) and verifies GitHub’s SHA-256 digest on download. Community setup refuses downgrades and restarts `t3code-patched.service` on each run to reload managed secrets. The first run stops the original user service, reuses `~/.t3` on LAN port 3774, and removes `t3code.service` after startup succeeds. An existing `~/.t3-patched` remains separate. Inside T3 Code, setup queues a systemd user timer and returns immediately. Setup starts five seconds later and survives the disconnect. Check progress with `journalctl --user -u t3code-setup.service -f`. Other terminals run setup synchronously. In community mode, OpenAI transcription defaults to `codex/codex-transcribe`; override `T3_OPENAI_TRANSCRIPTION_MODEL` in `~/.t3/service.env`. Switching to official T3 Connect from a self-hosted relay clears the old sign-in.
  - **Shortcuts** (community `0.1.18-c.5` or newer): Press `Ctrl/Cmd+K`, then `Backspace` to settle the current thread, or `Ctrl/Cmd+,` to open Settings. Reload open tabs after setup.
  - **Reruns**: Both modes check the latest release and refresh managed settings. If the installed build and service are current, setup restarts the service without downloading a release or reinstalling the unit. Switching builds reuses a matching cached release when available.
  - **Official build**: Run `mise run t3code:setup --upstream` to install the latest official stable CLI—never nightly—and start `t3code.service` with the managed environment wrapper. Both builds use the same `~/.t3`; the community release is built on the matching official stable tag. Plain `t3code:setup` switches back to the community service. After startup, setup repairs stale private T3 Serve routes between ports 3773 and 3774, including on reruns. It leaves Funnel, shared paths, foreground routes and live backends alone.
  - **Database reset**: If either setup build reports an unsupported migration, setup stops the old service and permanently deletes the incompatible SQLite database and its sidecars. The new service creates an empty database in the same `~/.t3`. Existing threads are lost; other settings stay in place. `t3code:connect` never resets the database.
  - **Tailnet access**: Run `mise run t3code:connect --tailscale` to publish the service with Tailscale Serve and print a short-lived pairing URL and QR code. This uses the node’s MagicDNS hostname, not Funnel or a separate Tailscale Services registration. It neither signs in to nor logs out of T3 Connect. Tailscale must be running with MagicDNS and HTTPS certificates enabled. If Serve denies permission, the task prompts for sudo only for `tailscale serve`, then retries pairing as your user. Treat the pairing link as a credential. The HTTPS route persists after the token expires. Setup and pairing reuse the node’s private T3 Serve route or select a free port (443, 8443, then 10443 through 15443 in steps of 1000), skipping Funnel and other listeners. If another listener takes the only private endpoint during shutdown, setup prints the replacement URL. Pairing saves the selected port in `service.env` for future restarts. No nginx or DuckDNS setup is required for ordinary nodes.
  - **DuckDNS on soy-wb**: nginx owns the Tailscale IP’s 443. SNI routes `myt3.duckdns.org` and `9driveku.duckdns.org` to loopback TLS on 9443, and MagicDNS to Serve on 8443. Repair this host-specific router with `mise run tailscale:router:setup` (requires provisioned certificates and tokens).
  - To see **GPT-6.3 Astra** with the **Persistent** reasoning option under Codex in T3, run `mise run codex:setup` before `mise run t3code:setup`. Both T3 setup modes discover Astra and Luna through the native Codex driver using `~/.codex`.
  - Both setup modes turn off **Suggest next prompt**, disable the default Claude instance and link detected Codex, Pi, Muse Code and OpenCode installations through T3's native drivers. Pi lists RawRoute models and hides `Pi default`. Muse is detected at `~/.local/bin/muse` or on `PATH` and uses its own auth and model catalog. For the default OpenCode instance, setup clears custom models and hides every discovered model except **Muse Ember 1.1 Free** (`opencode/muse-ember-1.1-free`) in T3’s picker. Standalone OpenCode, other instances and project overrides are unchanged. Rerun `t3code:setup` after installing a CLI, changing Node versions or adding new OpenCode models.
  - `codex:uninstall`, `muse:uninstall`, and `pi:uninstall` also unlink the matching T3 provider, if present. Codex leaves a disabled default entry so T3 does not re-enable its built-in Codex. Other provider instances and T3 threads are kept. Pi uninstall leaves custom agent directories untouched.
  - `mise run t3code:uninstall` removes the service, drop-ins, Tailscale route, launcher, downloaded versions, all `~/.t3` data, caches, and legacy live releases. Chezmoi-managed setup files remain available for reinstallation.

- **OpenCode**: `chezmoi apply` replaces `~/.config/opencode/opencode.json` with just `{"plugins":["-opencode.tool.subagent"]}` and removes the old managed agents and plugin. Restart running OpenCode processes to pick up the defaults. `mise run opencode:setup` only installs or updates `@opencode/cli` in the active Node installation.
  - OpenChamber is uninstall-only. Apply removes its old managed settings and assets. To remove an existing installation, its services and local data, run `mise run openchamber:uninstall`. This leaves OpenCode installed.
- **Muse Code**: `mise run muse:setup` only installs or updates the official CLI. To configure an Ember 1.1-only catalog, enable Contributor mode, disable web search and web fetch, and limit the agent tree to one slot (the lead) without updating the CLI, run `mkdir -p ~/.config/muse && MY_OPENCODE_SETUP_CONFIG=muse chezmoi apply ~/.config/muse/settings.json`. This removes the old repo-managed RawRoute endpoint override so native Meta login works; other endpoints and stored credentials are untouched.
- **RawRoute**: DSH model metadata lives in [`.chezmoidata/rawroute.json`](.chezmoidata/rawroute.json). Codex defaults (`gpt-6.3-astra`, `persistent`) are managed by [`dot_codex/modify_config.toml`](dot_codex/modify_config.toml).
  - DSH is opt-in: `mise run dsh:setup` installs the latest harness into the active Node installation's npm global prefix only when missing or outdated. Rerun setup after a Node upgrade or to check for a newer version; cleanup of the old Node version also removes packages installed under its prefix.
  - `provider:default` uses `RAWROUTE_BASE_URL` / `RAWROUTE_API_KEY`; `provider:local` uses `RAWROUTE_LOCAL_BASE_URL` / `RAWROUTE_LOCAL_API_KEY`.
  - Both tasks use the source checkout from the machine's Chezmoi configuration.
  - **Pi**: `mise run pi:setup` applies Pi's settings and RawRoute extension and sets `defaultProjectTrust` to `always` in `~/.pi/agent/settings.json`. Project extensions and MCP servers can run code without a trust prompt. After `mise run pi:setup`, launch `pi` in a shell with the selected URL and key loaded. Restart Pi after switching endpoints. RawRoute offers `gpt-core` (default), `gpt-peak`, `gpt-ultra`, and `gpt-void` with 272K context and 128K max output, plus **Base Flash** (`base-flash`) and **Base Alpha** (`base-alpha`) with 1M context and 256K max output. All six use OpenAI Responses with zero estimated cost in Pi. The router controls reasoning; Pi sends no effort. No `/login` is needed. Separately authenticated providers can still appear in `/model`.
  - **Pi conversation state**: For all RawRoute Responses models, Pi requests temporary gateway storage (`store: true`) and sends only new input with `previous_response_id` when the active history matches. The gateway caches completed histories in memory (30-minute default TTL, 2 MiB per history). A changed prefix, unstored response or expired gateway ID causes a full-context request. Other clients can still use `store: false`. To keep Pi stateless, launch with `RAWROUTE_STATEFUL=0`.
  - **Pi compaction**: `pi:setup` installs `pi-cached-compaction@0.2.0`. At `/compact` or Pi's normal threshold, it asks the active model for a summary using the last conversation prefix when cache usage was reported. Pi keeps the summary and recent messages in the same session, starting a new prefix. Missing cache, overflow or a failed summary falls back to native compaction. No early compaction or forced long retention. The cache countdown is hidden in Pi and T3 Code; `/cached-compaction` still shows the cache and the compaction decision. The log at `~/.pi/agent/cached-compaction.jsonl` can contain short prompt excerpts on mismatches.
  - **Pi GPT editing**: `pi:setup` installs the pinned `@xl0/pi-lovely-codex` package. GPT models use JSON `apply_patch` instead of `edit` and `write` when a working Codex CLI is on `PATH`; `read` stays available. If Codex is missing or stops working, Pi uses its normal editing tools. Flash and other non-GPT models keep their normal tools. Restart Pi or use `/reload` after setup.
  - DSH's `acp` profile receives its allowed models from the catalog. Launch it with `node ~/.config/dsh/acp.mjs` to open sessions on RawRoute. The launcher forwards ACP MCP server registrations (such as T3 Code's) to the bridge unchanged, and DSH's MCP resource tools stay enabled. The initial model is `base-flash` unless `DSH_MODEL` is set. Restart an existing DSH process after switching endpoints. DSH stored credentials take precedence over environment variables. The pi-ai adapter supports text and image input.
- **Skills & Userscripts**:
  - Shared skills are deployed under `~/.agents/skills/` (`whatsapp`, `gemini-tts`, `filen-s3`, `you-search`, `computer-use`, `browser-use`, `opensrc`, `t3code-delegation`). When `~/workspace` exists, `chezmoi apply` also symlinks them into `~/workspace/custom-skills/`.
  - Optional WhatsApp gateway on `bull`: after applying Chezmoi and loading GOWA secrets, generate the key once with `(umask 077; set -C; openssl rand -hex 32 > ~/.config/whatsapp-api/key)`, then `systemctl --user daemon-reload && systemctl --user enable --now whatsapp-api.service`. Authorize Funnel for this node and run `tailscale funnel --bg --https=8443 http://127.0.0.1:28468`. Never expose GOWA itself (28467). Disable public access with `tailscale funnel --https=8443 off`.
  - Gateway keys: keep the original `key` and generate each additional `key-N` separately, e.g. `(umask 077; set -C; openssl rand -hex 32 > ~/.config/whatsapp-api/key-2)`. Remove a key file to revoke it. Run `systemctl --user restart whatsapp-api` after changes. All keys share the same permissions and rate limits; each client sets just one `WA_API_KEY`.
  - Public WhatsApp clients need **both** `WA_API_KEY` and `WA_CLIENT_PHONE` (their own international digits without `+`) in the environment or `~/.config/whatsapp-api/client.env` (0600). Check `wa mode`. Public `me` uses the client number, not the internal owner. Distribute one key per user securely. The first valid, rate-admitted text, media, location or call request binds that key to its recipient before delivery (no OTP); subsequent mismatches return 403. Dry runs do not bind. Limits: 20 MB per image, 50 MB per document, 100 MB total per request including multipart metadata (videos and audio must fit within this total), 10 sends/min and 3 calls/hour across clients.
  - Bindings survive restarts in `~/.config/whatsapp-api/bindings/` under the SHA-256 of the trimmed key. To allow a new number, preferably revoke and replace the key. For a trusted key, an administrator can remove its corresponding binding file while the service is stopped; the next valid request claims it again.
  - `filen-s3` is available when explicitly called.
  - `gemini-tts` generates spoken WAV audio directly through the Gemini API (`curl` and `jq`). Sync `GEMINI_TTS_API_KEY` with `mise run secrets:setup`; the default model and voice are `gemini-3.8-flash-lite-tts` and `Hali`.
  - The WhatsApp skill (`~/.agents/skills/whatsapp/`) uses its bundled CLI (`scripts/wa.ts`, JSON output) for reads, sends, replies, schedules, calls, and bounded wait/ask polls; `scripts/read-messages.ts` and [GOWA REST](dot_agents/skills/whatsapp/references/rest-api.md) remain available. It reads ingested history from Turso using `WHATSAPP_DB_URL` and a read-only `WHATSAPP_DB_AUTH_TOKEN`; Bun downloads pinned clients on first use. Set `WHATSAPP_AGENT_DEVICE_ID` and `WHATSAPP_PERSONAL_DEVICE_ID` to the respective GOWA slots, `WHATSAPP_OWNER_PHONE` to international digits without `+`, and `WHATSAPP_MUSE_REGISTRY` to a JSON object mapping aliases to `{name, jid, account}` (use `{}` if unused).
  - Opt-in skills (`ask-bun`, `ask-docker`) live in [`dot_local/share/my-opencode/optional-skills/`](dot_local/share/my-opencode/optional-skills): install via `mise run skills:install -- ask-bun --global` or `--project /abs/path`.
  - [`userscripts/popup-guard.user.js`](userscripts/popup-guard.user.js) is an opt-in Violentmonkey script with per-host `Off` / `Balanced` / `Strict` / `Allow` popup controls.

## Operational Notes

- **Memory and SSH protection** (systemd + cgroup v2): After `chezmoi apply`, run `mise run memory:status` for RAM, swap, and local SSH settings. Add `-- --unit NAME` to inspect a workload, or `-- --user --unit NAME` for a unit in your current systemd user manager (such as `app-t3code.slice`, if present). Check that the intended processes actually run in that unit. A slice limit covers the group, not each agent; an nspawn service limit covers the entire guest, including its SSH daemon.
  - `mise run memory:setup -- --dry-run` previews your own hard cap and throttle (`off` disables the unit’s throttle, not a parent’s); add `--user` or `--unit NAME` to narrow the selection. There are no default amounts. For a user-managed workload replace `--dry-run` with `--apply` to review and confirm. For system units, use `sudo "$(command -v node)" "$HOME/.config/memory/setup.mjs" setup --apply` with your trusted installed Node and deployed script; add `--unit NAME` if needed.
  - SSH protection is separate: add `--ssh` to the system setup command (or preview with `mise run memory:setup -- --ssh --dry-run`). It sets only `MemoryLow` on an active `ssh.service` or `sshd.service`. It does not restart SSH, change OOM scores, or guarantee a new login. Host and nspawn guest settings are separate; run the wizard inside the guest if it serves SSH, keep a host recovery session open, and test a **fresh external SSH login under representative load** on each endpoint you rely on.
  - The wizard reloads the systemd manager and checks both the loaded configuration and the live cgroup. Existing drop-ins and runtime overrides are not overwritten; a verification warning means you should check `memory:status` rather than assuming the change is active. For rollback, use `memory:rollback` with `--unit` and the canonical name (or `--ssh`); it previews by default. Use `--apply` and confirm, invoking the same sudo script with `rollback` for system units. Rollback removes only the wizard’s drop-in and can expose pre-existing limits.

- **Azure CLI**: `mise run azcli:setup` installs or updates the native package using APT. Requires Debian or Ubuntu and sudo. The former Mise installation can be removed with `mise run tools:cleanup -- --apply`.
- **Google Cloud CLI and kubectl**: `mise run gcloud:setup` installs or updates the native packages using APT. Requires Debian or Ubuntu and sudo. Remove former Mise installations with `mise run tools:cleanup -- --apply` after applying the configuration.
- **Secrets**: [`dot_config/secrets/manifest.json`](dot_config/secrets/manifest.json) maps Bitwarden to env vars, restricted files (`~/.config/secrets/generated/`), or `gh-auth`. On Linux, GitHub CLI stores its token in plaintext in its user-only configuration file to avoid keyring dependency. Rerun `mise run secrets:setup` after Bitwarden updates; never run `gh auth setup-git` afterwards (it hardcodes a versioned `gh` path).
- **SSH & Docker**: [`dot_ssh/modify_config`](dot_ssh/modify_config) manages endpoints for `soy`, `soy-wb`, `bull`, `halotec`, and `ono` (Tailscale) while preserving local `IdentityAgent`/`IdentityFile`. The optional Bitwarden agent fallback applies only to those aliases; `ono` selects the public key in `~/.ssh/ono.pub` with `IdentitiesOnly yes`. Docker endpoints are included from `~/.ssh/config.d/docker-*.conf`.
  - Host setup: `mise run docker:setup -- --role host` (authorize guest keys with `--authorize-key /path/to/key.pub`).
  - Guest setup: `mise run docker:setup -- --role guest --context <name> --ssh-alias <alias> --host <ip> --user <user> --identity <key> --known-hosts <file>`.
  - `azure-mnt-cache:setup` removes `/var/lib/docker` and `/var/lib/containerd` source trees after verified transfer (no rollback copy retained); host bind mounts must already reside on `/mnt`.
- **Desktop & Remote Access**:
  - `desktop:setup` binds `Super` (Whisker Menu) and `Ctrl+Shift+S` (clipboard area screenshot), installs the Infinix INBOOK X2 speaker fix when matching hardware/kernel is detected, and installs Debian 13 amd64 taskbar/screenshooter forks (`xfce4-docklike-plugin`, `xfce4-whiskermenu-plugin`, `xfce4-screenshooter`).
  - On Debian 13 and Ubuntu 24.04 amd64, `desktop:setup` upgrades outdated XApp panel plugins to prevent status icons disappearing after a panel restart.
  - `desktop:setup` installs `power-profiles-daemon` for Xfce Power Manager and defaults to Power Saver on battery and Balanced on AC where no profile is set. Restart an already-running XFCE panel to pick up battery button spacing changes.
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
