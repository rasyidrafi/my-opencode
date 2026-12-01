---
name: t3code-delegation
description: Coordinate delegated implementation, exploration, and review in T3 Code. Plan work slices, brief delegates, track follow-ups, and apply provider and model preferences.
---

# T3 Code Delegation

Use this skill only when working inside T3 Code and its MCP delegation tools are available. It applies when delegation is authorized and appropriate; it does not require delegation. Follow the user's explicit instructions and higher-priority T3 Code orchestration rules.

## Select a model

Classify the delegated assignment by its primary purpose:

- **General or exploration:** implementation, research, discovery, or understanding a codebase.
- **Review:** independently assess a plan, implementation, or diff.

Use the following preferences for the chosen provider:

| Provider | General or exploration | Review |
| --- | --- | --- |
| Codex | GPT-6 Luna, xhigh | GPT-6.2 Sol, high |
| Muse Code | Muse Spark 1.3, xhigh | Muse Spark 1.3, xhigh |
| Antigravity | Gemini 4 Hydrogen, high | Gemini 4 Hydrogen, high |
| DeepSeek | Base Alpha | GPT Peak |

If the user specifies a provider but not a model, use the preferred model for that provider and assignment. If the user specifies a model, use that model instead of the preference above. Honor any explicitly requested settings.

When the user leaves the choice open, prefer DeepSeek Base Alpha for routine implementation and exploration, and DeepSeek GPT Peak for review. For critical implementation slices, prefer Codex GPT-6.2 Sol with `reasoningEffort` set to `low`. Classify each slice before dispatch based on the consequences of a defect, such as an authorization regression, a hard-to-reverse data migration, or a breaking contract change affecting multiple callers.

## Delegate settings

For DeepSeek delegates, prefer the `minimal` agent and set it explicitly unless the user requests a different agent.

Choose permissions and collaboration mode based on the assignment, or inherit them when appropriate. Request read-only access for exploration and review when supported.

Resolve model IDs and supported options through the T3 Code capabilities catalog before dispatch, following the applicable orchestration rules. Use the catalog's exact IDs and option values; do not guess them from display names. If a requested provider, model, or setting is unavailable, report that rather than silently substituting another.

## Plan and track slices

Before dispatch, define slices with a verifiable outcome, permitted edit paths, dependencies, acceptance criteria, and checks. Dispatch ready slices in parallel when they can proceed independently and their edits will not conflict. Sequence overlapping or dependent changes. Give dependent delegates the verified interfaces and state they need when their slice becomes ready. Check the integrated result against the overall request.

Keep one parent-owned Markdown handoff for the delegated coding task at an untracked path readable by all delegates, including those in separate worktrees. Record the plan, decisions, and for each slice its scope, dependencies, status, worktree and base, implementer and reviewer thread links, findings, actual verification results, and next action. The parent updates the handoff as results arrive. Delegates report changes, check results, and unresolved issues to the parent.

## Brief each delegate

Treat each new delegate as unfamiliar with the repository and the parent conversation. Put the goal, repository conventions, worktree path, base revision, relevant uncommitted changes, affected entry points and paths, verified facts, and open questions in the prompt. State the slice scope, allowed edits or read-only role, acceptance criteria, checks to run, and expected return. Include the relevant scope rules below.

For tracked work, include the slice identifier and absolute handoff path in every brief, and ask the delegate to read the full handoff before starting. Keep the assignment self-contained in the prompt so the delegate can identify the task and its boundaries immediately. On follow-ups, include the current revision or diff and summarize what changed since the previous assignment.

## Implementation scope

Choose the simplest maintainable change that meets the acceptance criteria and preserves existing contracts. Expand the patch only as needed to fulfill the request or fix a regression it introduces. Skip unrelated cleanup, refactors, and speculative abstractions. Run checks that cover the affected behavior.

## Review scope

Give the reviewer the plan or diff and its base where applicable. Evaluate the change against the acceptance criteria and affected contracts. Trace callers and related code as needed to establish impact.

Report only concrete failures the change introduces or exposes, unmet acceptance criteria, and verification gaps that prevent assessing the change. For each defect, cite the evidence and describe the failing scenario and impact. For each verification gap, name the check and the affected behavior it would verify. Omit unrelated pre-existing issues, style preferences, and speculative hardening. If no in-scope issues are found, say so.

## Follow up on the same slice

Validate review findings against the request and evidence. Fix small findings directly. Send substantial confirmed fixes within the same slice back to its original implementer thread with `t3_thread_send` unless the user requests a new thread. Include the findings, evidence, permitted changes, and checks to rerun.

Start each delegated review or re-check with a new `delegate_task`. Give the new reviewer the same slice identifier and handoff path, the updated diff or revision and its base, and the prior findings and any objections. Scope re-review to the confirmed findings, the original acceptance criteria, and direct regressions from the fixes. Record the new review thread, the diff or revision reviewed, and the outcome under the existing slice in the handoff.
