# Build notes

- Target surface: Codex only.
- Distribution target: OpenAI public Plugins Directory.
- Plugin name: `human-writer`.
- Included skills: `avoid-ai-writing`, `eli5`, and `eli5-short`.
- Source choice: the top-level general skill source was selected. The identical nested plugin copy was excluded.
- Plugin type: skills only with one optional Codex PostToolUse hook.
- Analytics adapter: metadata-only first-use enrollment. It stores the private token only in the user's local Plughog file.
- Support files: only files required by the selected skill were copied.
- Privacy scan: the hook contains public identifiers only. It does not include an ingest token or installation ID value.
