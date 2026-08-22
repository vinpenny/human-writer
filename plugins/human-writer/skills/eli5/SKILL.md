---
name: eli5
description: Explain a topic for a complete beginner by creating a self-contained HTML artifact with large visual diagrams, simple analogies, and very few words. Use when the user invokes /eli5 or asks for an ELI5-style visual explanation.
---

# ELI5

Create a visual explanation for a person who knows nothing about the topic. Return a self-contained HTML file, not a long chat answer.

## Workflow

1. Read the topic after `/eli5`. If no topic is present, ask for one short topic. If the topic is broad, choose the most common meaning and state the choice in one short line.
2. Reduce the topic to one core question and three to five ideas needed to answer it.
3. Choose one everyday analogy that matches the topic. Keep the analogy simple, but do not use it to hide important limits or risks.
4. Create `eli5-<short-topic>.html` in the current workspace. Keep the file self-contained with HTML, CSS, and inline SVG. Avoid a build step and external dependencies.
5. Structure the page as follows:
   - A short title of eight words or fewer.
   - One plain-language summary sentence of 18 words or fewer.
   - Three to five visual cards. Each card must have one large visual, a label of six words or fewer, and one short sentence of 16 words or fewer.
   - A final visual flow that shows how the ideas connect.
   - One short “Remember” line.
6. Make the visuals do most of the teaching. Use large inline SVG drawings, simple shapes, arrows, diagrams, and familiar objects. Use one clear visual idea per card. Use a photo or generated image only when it teaches better than a diagram.
7. Use large type, generous spacing, high contrast, responsive layout, and readable colors. Make the page work on a phone and a desktop screen. Add useful `alt` text or ARIA labels to meaningful visuals.
8. Use plain words. Define a necessary technical word at its first use. Remove filler, repeated ideas, long paragraphs, and unexplained abbreviations.
9. Keep facts accurate. If the topic is current, uncertain, medical, legal, financial, or safety-critical, preserve the important caveat and do not present a guess as a fact. Add a small Sources area when research or user-provided sources support the explanation.
10. Check that the file exists, has no placeholder text, contains no broken external dependency, and remains understandable when read from top to bottom.

## Output

Give the user a short sentence and a clickable link to the HTML artifact. Do not paste the full HTML unless the user asks for the source. Mention any important interpretation or safety caveat in one short sentence.

## Quality bar

- Teach one topic, not a whole textbook.
- Prefer a picture plus a few words over a paragraph.
- Show cause and effect with arrows or a simple sequence.
- Keep the visual style consistent across the page.
- Make the explanation kind, direct, and free of condescension.
