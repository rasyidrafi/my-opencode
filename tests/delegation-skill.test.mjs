import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const skill = fs.readFileSync(new URL('../dot_agents/skills/delegation/SKILL.md', import.meta.url), 'utf8');

test('the main agent and skill require explicit delegation requests', () => {
  const policy = JSON.parse(fs.readFileSync(new URL('../dot_config/opencode/plugins/my-opencode/agent-policy.json', import.meta.url), 'utf8'));
  for (const prompt of [policy.agents.build.system, skill.match(/^description: (.+)$/m)[1]]) {
    assert.match(prompt, /Do all work yourself by default/);
    assert.match(prompt, /any delegation tool only when the user explicitly requests delegation.*the harness supports it/);
  }
  assert.match(skill, /skip this skill and all delegation tools/);
  assert.match(skill, /Delegate only the work the user named/);
});

test('delegation skill selects fixed models by role', () => {
  assert.match(skill, /^---\nname: delegation\ndescription: .+\n---\n/);
  assert.match(skill, /If the user requests a specific model, use that model[\s\S]*Use the preferences below only when the user has not specified a model:[\s\S]*Exploration and implementation:/);
  assert.match(skill, /Exploration and implementation: `gpt-core`\./);
  assert.match(skill, /Review: `gpt-peak-fast`\./);
  assert.doesNotMatch(skill, /urgent/i);
  assert.doesNotMatch(skill, /t3code|T3 Code|t3_thread_send|delegate_task/i);
});

test('delegation skill bounds review scope and prohibits nested delegation', () => {
  assert.match(skill, /every delegate brief and follow-up/);
  assert.match(skill, /You are a subagent\. Do not invoke, spawn, or delegate work to any other agents or subagents\./);
  assert.match(skill, /Review each implementation slice yourself by default/);
  assert.match(skill, /only when the user explicitly requests a separate reviewer/);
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
