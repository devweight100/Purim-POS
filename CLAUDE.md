# CLAUDE.md

Before making any change in Purim POS:

1. Read [AGENTS.md](AGENTS.md) completely — it defines the shop owner's standing rules, safety invariants, UI/keyboard standards, verification commands, and release workflow.
2. Read [docs/architecture-map.md](docs/architecture-map.md) — a concise, up-to-date map of every folder, `shared/src/` rule, NestJS module, Prisma model, Next.js 16 route, POS scanner/keyboard flow, Electron print bridge, and recent rounds so you do not need to scan the whole repository or read all of `PROJECT_STATUS.md`.
3. Read the specific `docs/<feature>.md` file for the area you are modifying, and check the latest dated entries in `PROJECT_STATUS.md` (around lines 150–220, right above `## Production Readiness Work In Progress`).
