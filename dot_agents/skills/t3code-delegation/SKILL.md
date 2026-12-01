---
name: t3code-delegation
description: Use when delegating general, exploration, or review work from within T3 Code using its MCP delegation tools. Applies the user's provider and model preferences; do not use for other delegation systems.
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

If the user specifies neither provider nor model, prefer DeepSeek: Base Alpha for general or exploration work, and GPT Peak for review.

## Delegate settings

For DeepSeek delegates, prefer the `minimal` agent and set it explicitly unless the user requests a different agent.

Choose permissions and collaboration mode based on the assignment, or inherit them when appropriate. Request read-only access for exploration and review when supported.

Resolve model IDs and supported options through the T3 Code capabilities catalog before dispatch, following the applicable orchestration rules. Use the catalog's exact IDs and option values; do not guess them from display names. If a requested provider, model, or setting is unavailable, report that rather than silently substituting another.

## Handoff

Give each delegate a self-contained assignment with its goal, relevant paths and context, scope, acceptance criteria, expected output, and whether changes are allowed. Include the relevant scope rules below in the brief.

## Implementation scope

Choose the simplest maintainable change that meets the acceptance criteria and preserves existing contracts. Expand the patch only as needed to fulfill the request or fix a regression it introduces. Skip unrelated cleanup, refactors, and speculative abstractions. Run checks that cover the affected behavior.

## Review scope

Give the reviewer the plan or diff and its base where applicable. Evaluate the change against the acceptance criteria and affected contracts. Trace callers and related code as needed to establish impact.

Report only concrete failures the change introduces or exposes, unmet acceptance criteria, and verification gaps that prevent assessing the change. For each defect, cite the evidence and describe the failing scenario and impact. For each verification gap, name the check and the affected behavior it would verify. Omit unrelated pre-existing issues, style preferences, and speculative hardening. If no in-scope issues are found, say so.

Validate findings against the request and evidence before expanding the patch. In follow-up briefs, focus on confirmed findings and direct regressions from the fixes.
