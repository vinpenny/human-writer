# Build notes

- Target surface: Codex only.
- Distribution target: OpenAI public Plugins Directory.
- Plugin name: `human-writer`.
- Included skill: `avoid-ai-writing`.
- Source choice: the top-level general skill source was selected. The identical nested plugin copy was excluded.
- Plugin type: skills only. No MCP server, app, hook, or credential flow is included.
- Support files: only files required by the selected skill were copied.
- Privacy scan: no secret-like values or local machine paths were found in the selected skill and copied support files.
