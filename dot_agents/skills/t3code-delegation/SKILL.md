---
name: t3code-delegation
description: Coordinate implementation and review through T3 Code subagents. Use when the user asks for an orchestrator, implementers, workers, parallel slices, model-specific delegates, a bounded review loop, or parent-led review of delegated work.
---

# T3 Code Delegation

The parent coordinates and owns acceptance; implementers deliver bounded slices; requested reviewers inspect without editing. Delegation adds no authority to commit, push, open or merge PRs, or deploy. Don't start children just because this skill loaded.

## 1. Resolve the run contract

- **Scope:** Define outcome, exclusions and endpoint (verified locally, committed, pushed, released, deployed and verified, etc.). Read user-required plans or deployment guides before dispatching dependent work.
- **Seats:** Resolve worker/implementer and reviewer separately. Preserve requested provider, model and options (reasoning, fast mode, etc.). Never silently substitute unavailable models or drop options. Report missing targets; continue only independent work.
- **Budgets:** Separate concurrency, per-model caps, total delegates and review rounds. “Max five concurrent” isn't a lifetime limit; “Max three rounds” isn't a concurrency limit. Saying “continue” preserves this run's contract; newer explicit instructions change only addressed settings.
- **Roles:** “You only orchestrate” means delegate substantive implementation; retain scope decisions, integration and acceptance. Make small, tightly scoped fixes yourself only if the user's role split and host policy allow. “Do it yourself” cancels delegation for that work; stop unwanted children.

### Who reviews?

Explicit instructions override defaults in either harness:

- “Review by your own”, “don't use a reviewer subagent”, or equivalent: self-review, no reviewer child.
- Named reviewer model, separate reviewer request or explicit delegated review loop: delegate to the requested reviewer. Without a named model, use host routing and a fresh reviewer child.
- No explicit choice: self-review. As Codex GPT-6.3 Astra with confirmed **Persistent** reasoning, delegate implementation only. In other setups, neither harness nor “max three rounds” alone implies a separate reviewer.

If the active reasoning option isn't visible, don't infer Persistent from the model name; inspect current configuration only if needed. “Do two more rounds, then review yourself” adds two delegated passes to the existing count, then switches modes without restarting.

## 2. Dispatch implementers

1. When delegation is needed, discover T3 Code tools and call `orchestrator_capabilities` once before the first `delegate_task`. Re-query only after errors or user-named provider changes. Pass resolved model settings via `target` and `target.options`, not prose alone.
2. **Default to the current shared checkout** (`isolation: "shared"` or omit `isolation`). Use `isolation: "worktree"` only if the user explicitly requests a worktree or separate checkout, or authorizes one after you ask. Overlap, risk and parallelism requests aren't permission. If shared work is unsafe, explain the conflict and ask first. Use T3 isolation; never create worktrees in the shell or ask children to create them. Don't substitute top-level threads or Workflow for delegation.
3. Split by independently verifiable outcomes and file ownership. Parallelize read-only and non-conflicting slices; serialize dependent or overlapping writes. Coordinate shared index and branch operations.
4. Track **slice · role/target · owned paths · dependencies · child/task ID · status · artifact**. Count all active delegates (including waiting children) against the global concurrency cap unless the user scoped it to a role; also enforce per-model caps. Without a number, invent no user cap: choose parallelism by independence, available slots and machine capacity. “As many as needed” isn't a quota. Budget heavy tests/builds separately so workers don't all launch full suites at once.
5. Prefer async; follow T3's `next`. Completion reaches the parent automatically; never poll, sleep-loop or probe status for completion. Cancel superseded or unwanted work with `task_cancel`, not `t3_thread_interrupt`. Don't replace canceled delegates when the user requested fewer or none.

### Implementer brief (copy and fill)

```text
Implement [one outcome]. You own [paths/interfaces]; do not change [exclusions].
Base/context: [checkout or base ref, relevant files, required interfaces].
Done means: [observable acceptance criteria]. Verify with [focused checks and resource limits].
Do not fix unrelated issues, delegate further, or ship this slice unless explicitly authorized.
Return in your final response only: status; changed paths; commit or patch location;
checks actually run and results; remaining issues or blockers. Separate proven from unverified.
```

Children don't inherit parent conversations; include relevant requirements, not full history. Never put credentials in briefs or trace secret-loading commands. As a child, do assigned work yourself; return results only in your final response. Use `t3_thread_send` only for questions/blockers needing parent intervention, never routine progress or separate completion.

## 3. Review

The parent verifies the artifact is reachable and matches the requested slice. Review the exact diff against the original brief, not just the implementer's summary. For separate checkouts, give reviewers a reachable commit or patch. If remote reviewers can't reach unpushed work, include the complete binary diff against the review base plus new files and uncommitted changes. Wrong-head review isn't approval.

**Every round:** Findings can block if introduced or worsened by the change or if they prevent meeting stated acceptance criteria. Inspect adjacent code only to prove that connection. Unrelated pre-existing issues, optional refactors and feature ideas may be noted separately; they trigger neither fixes nor rounds. Serious out-of-scope issues may be flagged for separate decisions, never silently added.

### Delegated review

1. **Round 1:** A fresh read-only reviewer checks the scoped diff against original acceptance criteria. Request concrete defects or missing requirements with file/line evidence and user impact. Verify findings before assigning fixes; reject speculative or unrelated work. Return confirmed fixes to the implementer or handle small ones yourself when allowed.
2. **Round 2+:** Use fresh reviewers unless the user requests the same one; then follow up in that child's thread even after task completion. Supply original brief, prior findings and objections, previous reviewed head, fix head and fix diff. Request a verdict on each prior finding and any regressions introduced by that fix, never another full review.
3. **Budget:** Agree the review unit upfront; don't multiply one requested review's cap into worker-sized loops. Each launched pass consumes one round, starting at 1; findings and implementer fixes don't. Absent a stated cap, default to at most three delegated rounds; exceed that only with explicit authorization and continued progress. No extra “final reviewer” outside the cap.
4. **Stop** when no in-scope blockers remain or at the cap. At the cap, report unresolved in-scope blockers and what wasn't re-verified. Continue by self-review if authorized; otherwise end delegated review and hand back. A limit isn't approval. Never claim clean results or ship with unresolved blockers.

### Reviewer brief (copy and fill)

```text
Read-only review of [base..head], round [n / max], against [original goal and acceptance criteria].
In scope: [specific behavior and diff]. Do not edit, spawn agents, or audit unrelated code.
Initial pass: identify defects introduced by the change and gaps against the brief.
Re-review: verdict each prior finding and inspect only regressions introduced by the fix diff.
Prior findings / objections: [IDs, evidence, decisions]. Fix diff: [previous head..current head].
Return in your final response only: blocking findings with file:line and impact; prior finding
verdicts (addressed/open, if applicable); checks run; out-of-scope observations (non-blocking).
Say explicitly if no in-scope blockers remain. Do not invent findings to fill the report.
```

### Self-review

No reviewer child. The parent reads implementer diffs and evidence, verifies scoped behavior and cross-slice contracts, and runs necessary acceptance checks. Send concrete corrections to implementers as needed; inspect fix diffs yourself. Respect user round caps on self-review or the whole run. Stop at acceptance or report a concrete blocker or lack of progress; don't loop on unrelated improvements.

## 4. Integrate and hand back

Integrate accepted slices in dependency order; verify the combined result against requested scope. Parent integration checks don't authorize another reviewer. For requested PR work, follow host PR linking and check/watch rules. “End-to-end” means reach and verify the named endpoint, not permission for unspecified pushes, releases or deploys.

Report briefly: delivered outcome; checks and exact artifact/commit; who reviewed and delegated round count; unresolved blockers or noteworthy out-of-scope items; actual push/deploy status if requested. Use T3 links for mentioned threads.
