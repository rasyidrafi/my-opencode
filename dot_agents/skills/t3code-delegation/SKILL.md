---
name: t3code-delegation
description: Use this skill when running inside T3 Code or when T3 Code MCP tools are available.
---

T3 Code automatically delivers a `delegate_task` child's final response to its parent.

- **When delegating:** Tell the child to return its result in its final response only. Don't poll for completion.
- **When running as a delegated child:** Use `t3_thread_send` only if you need input or intervention from the parent. Don't send routine updates or a separate completion message.
