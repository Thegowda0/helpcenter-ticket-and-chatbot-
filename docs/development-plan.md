# Development sequence

1. Finalize source inventory, endpoint contracts, permissions and data lifecycle.
2. Freeze identity bridge and authentication protocol.
3. Freeze D1 candidate schema and MySQL-to-D1 transformations. (Initial additive support-domain schema is now in migration 0003; source mappings remain explicit.)
4. Implement API foundation, validation, error handling and structured logging.
5. Implement WordPress signed identity assertion verification.
6. Implement AI conversation persistence and sequence allocation.
7. Implement escalation, agent assignment, transfer and human messaging.
8. Implement HCK tickets, conversion, guest access and agent workspace.
9. Implement R2 attachment lifecycle.
10. Implement transactional outbox, Queue consumers, Ably and polling.
11. Implement Web Push and notification preferences.
12. Build migration tooling, parity checks, load/fault tests and cutover controls.
13. Add staging deployment; only then design gated production deployment.

Every stage must include tests and must not silently alter production data.
