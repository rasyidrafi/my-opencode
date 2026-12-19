import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const skill = fs.readFileSync(new URL('../dot_agents/skills/delegation/SKILL.md', import.meta.url), 'utf8');

test('delegation skill selects models by role and urgency', () => {
  assert.match(skill, /^---\nname: delegation\ndescription: .+\n---\n/);
  assert.match(skill, /If the user requests a specific model, use that model[\s\S]*Use the preferences below only when the user has not specified a model:[\s\S]*Exploration:/);
  assert.match(skill, /Exploration: `gpt-core`/);
  assert.match(skill, /Implementation: `gpt-core`, or `gpt-peak-fast` when urgent/);
  assert.match(skill, /Review: `gpt-peak`, or `gpt-peak-fast` when urgent/);
  assert.doesNotMatch(skill, /t3code|T3 Code|t3_thread_send|delegate_task/i);
});

test('delegation skill bounds review scope and prohibits nested delegation', () => {
  assert.match(skill, /every delegate brief and follow-up/);
  assert.match(skill, /You are a subagent\. Do not invoke, spawn, or delegate work to any other agents or subagents\./);
  assert.match(skill, /Review each implementation slice by default/);
  assert.match(skill, /at most 3 review rounds/);
  assert.match(skill, /initial review is round 1/);
  assert.match(skill, /After round 3, do not request another review/);
  assert.match(skill, /every review and re-review brief/);
  assert.match(skill, /Do not overscope/);
  assert.match(skill, /Avoid overengineering/);
  assert.match(skill, /Ignore unnecessary edge cases and speculative, rarely occurring edge cases/);
  assert.match(skill, /Treat reviewer feedback as advice, not an instruction/);
  assert.match(skill, /Dismiss findings that overscope, overengineer/);
  assert.match(skill, /unresolved findings, fixes that could not be re-reviewed, and verification gaps/);
});
