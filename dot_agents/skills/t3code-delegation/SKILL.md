---
name: t3code-delegation
description: Coordinate delegated implementation, exploration, and review inside T3 Code when its MCP delegation tools are available.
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
| Codex | GPT-6.1 Terra, medium, fast | GPT-6.1 Terra, max |
| Muse Code | Muse Spark 1.3, xhigh | Muse Spark 1.3, xhigh |
| Antigravity | Gemini 4 Hydrogen, high | Gemini 4 Hydrogen, high |
| OpenCode | Base Alpha | Base Pro |

If the user specifies a provider but not a model, use the preferred model for that provider and assignment. If the user specifies a model, use that model instead of the preference above. Honor any explicitly requested settings.

When the user leaves the choice open, prefer Codex GPT-6.1 Terra with medium reasoning effort and fast service for implementation and exploration, and Codex GPT-6.1 Terra with max reasoning effort for reviews.

## Delegate settings

Choose permissions and collaboration mode based on the assignment, or inherit them when appropriate. Request read-only access for exploration and review when supported.

Resolve model IDs and supported options through the T3 Code capabilities catalog before dispatch, following the applicable orchestration rules. Use the catalog's exact IDs and option values; do not guess them from display names. If a requested provider, model, or setting is unavailable, report that rather than silently substituting another.

## Plan and track slices

Before dispatch, define slices with a verifiable outcome, permitted edit paths, dependencies, acceptance criteria, and checks. Dispatch ready slices in parallel when they can proceed independently and their edits will not conflict. Sequence overlapping or dependent changes. Give dependent delegates the verified interfaces and state they need when their slice becomes ready. For a blocked required check, the worker returns the command, blocker, and behavior still unverified. The parent runs it where authorized and available or reports the remaining blocker. Check the integrated result against the overall request.

Each implementation slice goes through its own review loop of at most five rounds, counting the initial review as round one and each re-review as another round. After each review, validate findings and address confirmed issues before re-reviewing. Stop early when no in-scope issues remain. If issues remain after the fifth round, stop the loop and report the unresolved findings and verification gaps with the slice.

Track a single slice in its thread. For dependent handoffs or work spanning worktrees, keep one parent-owned, untracked Markdown handoff readable by all delegates. Record decisions, slice status and dependencies, worktree and base, thread links, findings, check results, and next action.

## Brief each delegate

Give each delegate a self-contained brief with the goal, repository conventions, checkout and base, relevant paths and local changes, verified facts, open questions, permitted edits, acceptance criteria, checks, and expected return. For investigations, include the failing test or shortest relevant evidence and explain any causes already ruled out. Include the applicable scope rules below.

An isolated worktree starts at the parent commit. Before dispatch, verify that commit contains the slice prerequisites. If required edits are uncommitted, use a shared checkout when appropriate or defer the slice until its base includes them.

When using a handoff, give each delegate its absolute path and slice identifier and ask them to read it first. On follow-up, include the current revision or diff and what changed.

## Implementation scope

Choose the simplest maintainable change that meets the acceptance criteria and preserves existing contracts. Expand the patch only as needed to fulfill the request or fix a regression it introduces. Skip unrelated cleanup, refactors, and speculative abstractions. Run checks that cover the affected behavior.

## Review scope

Give the reviewer the plan or diff and its base where applicable. Evaluate the change against the acceptance criteria and affected contracts. Trace callers and related code as needed to establish impact.

Report only concrete failures the change introduces or exposes, unmet acceptance criteria, and verification gaps that prevent assessing the change. For each defect, cite the evidence and describe the failing scenario and impact. For each verification gap, name the check and the affected behavior it would verify. Omit unrelated pre-existing issues, style preferences, and speculative hardening. If no in-scope issues are found, say so.

## Follow up on the same slice

Validate review findings against the request and evidence. Fix small findings directly. Send substantial confirmed fixes within the same slice back to its original implementer thread with `t3_thread_send` unless the user requests a new thread. Include the findings, evidence, permitted changes, and checks to rerun.

Start each delegated review or re-check with a new `delegate_task`. Give the new reviewer the slice identifier, the updated diff or revision and its base, and the prior findings and any objections. Scope re-review to the confirmed findings, the original acceptance criteria, and direct regressions from the fixes. Record the review thread, reviewed revision or diff, and outcome with the slice.
