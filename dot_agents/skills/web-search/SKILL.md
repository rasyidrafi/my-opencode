---
name: web-search
description: Search the public web, read public URLs, and verify claims against source pages. Use for current information, news, research papers, and documentation.
---

Use TinyFish through the connected Executor when available. Discover the Executor namespace and TinyFish account ID from the current tool catalog.

- **Codex:** Call `mcp__executor__tinyfish` through `functions.exec` when exposed.
- **OpenCode:** Use the harness `execute` tool to call `tools[<Executor namespace>].tinyfish(args)` when exposed.
- If the TinyFish wrapper is unavailable but Executor `call` is exposed, discover the exact operation paths and use their published input schemas.

The TinyFish wrapper takes `accountId`, `operation`, and `input`:

- Search with `operation: "search.root.search"` and `input: { query: { query: "..." } }`. Set `domain_type` inside the query object to `news` or `research_paper` when appropriate.
- Read pages with `operation: "fetch.root.fetchUrls"` and `input: { body: { urls: ["https://..."], format: "markdown" } }`. Check the per-URL `errors` array for failed fetches.

Fetch a public URL directly when asked to read it. To verify a claim, use search to find relevant sources, then fetch the strongest primary sources and cite the pages you read. If TinyFish is unavailable, use the harness's available web search or fetch tools. Use the browser workflow when the task calls for interacting with a browser tab.
