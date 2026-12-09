@AGENTS.md

# Dwello

- The specification is `docs/specification.md`; architecture notes are in `docs/architecture.md`.
- On-screen text follows `docs/ui-copy.md`: no explanatory notes, short Title Case labels. `npm test` enforces it.
- Use the single shared `styles/styles.css`; add a component's styles once, never per screen.
- Authorization denies by default; every query, action and job checks the user's scope.
- Never commit secrets.
