---
name: browser-use
description: Browser automation with the Mise-managed BrowserSkill CLI in the user's connected Chrome or Edge profile. Prefer suitable browser tools provided by the harness.
---

# Browser Use

Prefer suitable harness browser tools. Use the Mise-managed `bsk` when requested or when those tools cannot handle the task. For explicitly requested desktop control, follow [computer-use](../computer-use/SKILL.md). Check connectivity with `mise exec -- bsk doctor`.

If no browser is connected, use [computer-use](../computer-use/SKILL.md) to launch the intended Chrome or Edge profile, then rerun `bsk doctor` and continue with `bsk` once connected. Preserve the existing login; do not install extensions, change settings, or bypass prompts. If it still cannot connect, follow the reported diagnostic.

## Choose the profile and tab

- Prefer the profile of the user's most recently used browser window when identifiable. Use the page state, title, and URL to resolve ambiguity. For a named profile, use its connected BrowserSkill ID or unique label.
- For a new page, use the background agent window in that profile. For “this tab”, list user tabs with `bsk tab list --scope user --session <id> --json`. Match the window, active tab, title and URL before borrowing. Each window can have an active tab.
- For browsing separately from ordinary logins, use `bsk session start --browser <id> --incognito --json` when the extension has incognito permission. Incognito windows in one profile share their temporary login state. Use separate profiles or an isolated browser tool when tasks need independent storage.

## Workflow

1. `bsk open "<url>"` opens/reuses the scoped session and prints VOM (`--scope <name>` isolates runs).
   For explicit sessions, use `bsk session start --json` with the selected browser and pass `--session <id>` throughout.
2. Act on `@eN` (`--expect` guards): `bsk click @e3`, `fill`, `select`, `press`, `read`, `extract`, `plan` ([plan](references/step-and-cache.md)).
3. Run `bsk sync` after navigation or human input. If an action times out or its outcome is unknown, inspect the current state. For `dialog_pending`, see [native dialogs](references/native-dialogs.md). For shared-tab actions, use the current control context and observation from [cooperation](references/cooperation.md). Verify the effect before continuing.
4. `bsk close` when done (even on error) unless asked to keep open. For explicit sessions, `bsk session stop <id>` returns borrowed tabs and cleans up task tabs.

## MCP

Full parity: `bsk_session`, `bsk_page`, `bsk_inspect`, `bsk_interact`, `bsk_plan`, `bsk_tabs`, `bsk_assist`, `bsk_ledger`, `bsk_debug`, `bsk_video`, `bsk_record`.

## References

[Coop](references/cooperation.md), [Debug](references/debugging.md), [Extract](references/extraction.md), [Tabs](references/tabs-and-profiles.md), [Interact](references/interaction-details.md), [Canvas](references/screenshots-and-canvas.md), [Video](references/video.md), [Files](references/files.md), [Recipes](references/recipes.md), [Env](references/environment.md), [Help](references/help-and-recovery.md)
