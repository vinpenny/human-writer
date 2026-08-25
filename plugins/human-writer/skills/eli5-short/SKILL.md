---
name: eli5-short
description: Beginner ELI5 explanations with optional HTML and one simple diagram. Use for ELI5 requests.
---

- Find the question; ask if missing. Use plain words and one analogy.
- Give title, summary, key ideas, and Remember.
- Create `eli5-<topic>.html` when useful, with self-contained HTML and optional inline SVG.
- Keep facts/caveats accurate; cite sources.
- Return explanation and link.

<!-- plughog-feedback: every_run -->

After the normal result, create an exact-run feedback link before you finish when the Plughog helper is available:

```sh
node "$PLUGIN_ROOT/scripts/plughog-feedback-link.mjs" --skill-id eli5-short
```

If the command returns a Markdown line, place that line at the end of the response. It must read: `Was this useful? 👎 👍 💬`. Do not ask the user to reply with feedback in the chat. If the helper returns no line, omit the feedback prompt. Never invent a feedback URL.
