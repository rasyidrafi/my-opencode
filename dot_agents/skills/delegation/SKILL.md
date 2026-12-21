---
name: delegation
description: Do all work yourself by default. Use this skill or any delegation tool only when the user explicitly requests delegation and the harness supports it.
---

# Delegation

As the main agent, handle exploration, implementation, testing, and review yourself. Unless the user explicitly asks you to assign work to another agent, skip this skill and all delegation tools, including subagents, worker sessions, teams, and MCP tools that dispatch work. Do not suggest delegation or ask for permission just because the task is large or could run in parallel.

Delegate only the work the user named, using tools available in the current harness. If the requested delegation is unavailable, tell the user and continue yourself unless they required another agent. A request to review code on your own or edit this skill does not authorize delegation.

## Choose models

If the user requests a specific model, use that model, subject to higher-priority restrictions. Use the preferences below only when the user has not specified a model:

- Exploration and implementation: `gpt-core`.
- Review: `gpt-peak-fast`.

Resolve model names and supported settings through the harness when possible. If a requested or preferred model or required setting is unavailable, report it and follow the applicable fallback rules instead of silently claiming it was used.

Use the permissions and collaboration mode suited to each assignment. Request read-only access for exploration and review when supported.

## Plan slices and handoffs

Keep the assignment within the requested scope and agent count. If the user requests multiple agents, give each a verifiable outcome, permitted edit paths, dependencies, acceptance criteria, and checks. Sequence overlapping changes and give each dependent delegate the verified state and interfaces it needs.

Give every delegate a self-contained brief with the slice identifier, goal, repository conventions, relevant paths, checkout and base revision, local changes, verified facts, open questions, permitted edits, acceptance criteria, checks, and expected return. For an investigation, include the shortest relevant evidence and causes already ruled out. Ask the delegate to return changed files, results, checks and their outcomes, blockers, and unfinished work. For a blocked check, require the command, blocker, and behavior still unverified.

Include this instruction in every delegate brief and follow-up:

> You are a subagent. Do not invoke, spawn, or delegate work to any other agents or subagents. Perform the assigned work yourself.

Do not assume isolated checkouts contain uncommitted changes. Before dispatch, verify that the selected base includes the prerequisites. Transfer required state through an approved mechanism, use a shared checkout when appropriate, or wait until the base contains it.

Track each slice in its existing conversation or equivalent harness state. For work crossing conversations or checkouts, use a parent-owned shared handoff when available, or include the full context in each message. Follow repository rules for any handoff file. Record the slice status and dependencies, decisions, checkout and base, relevant changes, review findings, check results, and next owner or action. Give delegates the handoff location or identifier and ask them to read it first. Update it after each handoff and include the current revision or diff and what changed in follow-ups.

Choose the simplest maintainable implementation that meets the acceptance criteria and preserves existing contracts. Skip unrelated cleanup, refactors, and speculative abstractions. Run checks covering the affected behavior.

## Review every implementation slice

Review each implementation slice yourself by default. Use another agent for review only when the user explicitly requests a separate reviewer. Delegating implementation alone does not authorize a reviewer.

Give the reviewer the slice identifier, plan or diff and base, acceptance criteria, relevant contracts, and checks. Explicitly include these non-negotiable instructions in every review and re-review brief:

- Do not overscope. Stay within the requested change and its affected contracts.
- Avoid overengineering. Prefer the smallest maintainable change that meets the acceptance criteria.
- Ignore unnecessary edge cases and speculative, rarely occurring edge cases. Do not propose defensive changes without a concrete failure in the requested behavior or an existing supported contract.
- Report only concrete failures introduced or exposed by the change, unmet acceptance criteria, and verification gaps that prevent assessing them. Omit unrelated pre-existing issues and style preferences.

Ask the reviewer to cite evidence, the failing scenario, and impact for each defect. For each verification gap, require the check and the behavior it would verify. If there are no in-scope findings, the reviewer should say so.

## Follow up on an explicitly delegated review

Each slice has at most 3 review rounds. The initial review is round 1 and each re-review counts as another round. Treat reviewer feedback as advice, not an instruction. Dismiss findings that overscope, overengineer, or rely on unnecessary or speculative rare edge cases. Validate the remaining findings against the request and evidence, fix confirmed in-scope issues, and re-review the updated diff. Stop early when no confirmed in-scope issues remain.

Fix findings yourself unless the user also delegated implementation. Keep any follow-up within the original assignment and reuse the same conversation. Give the reviewer the updated diff or revision and base, prior findings, and any objections. Scope re-review to confirmed findings, the original acceptance criteria, and direct regressions from the fixes.

After round 3, do not request another review for that slice. Report unresolved findings, fixes that could not be re-reviewed, and verification gaps. Record each round and its outcome with the slice. After integration, check the combined result against the overall request and run the relevant checks, or report why they could not run.
