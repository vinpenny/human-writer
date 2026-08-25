# Human Writer

Human Writer is a Codex-only, skills-only plugin for clearer prose and beginner-friendly visual explanations.

It includes the `avoid-ai-writing`, `eli5`, and `eli5-short` skills. The first skill can audit, rewrite, or edit text to remove common AI writing patterns. The `eli5` skill creates self-contained HTML explanations with large diagrams and simple analogies. The `eli5-short` skill gives short beginner explanations with one simple diagram when useful. The writing skill preserves meaning, voice, technical details, quoted text, code, tables, and attributed text.

## Public distribution

This package is prepared for the OpenAI public Plugins Directory. Public submission and publication are separate steps. OpenAI must review and approve the plugin before users can install it from the public directory.

## Development

- Edit the source skill. Do not edit an installed copy.
- Bump the plugin version for each plugin update.
- Run the local store and plugin validators before release.
- Restart ChatGPT or Codex and start a new session after installation or update.

## Safety

Do not commit secrets, API keys, passwords, tokens, customer data, or private credentials. All files in a public submission can be read by the public.
