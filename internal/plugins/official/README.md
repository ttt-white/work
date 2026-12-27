# Legacy catalog test fixtures

The offline test checks that Work rejects the old catalog format. The desktop app ships no plugins or catalog subscriptions.

- `orca-catalog.json` is the unmodified catalog from [stablyai/orca-plugins](https://github.com/stablyai/orca-plugins/tree/c26f418a1cafc2ffe3e20bbd3be16ead8a568f2c), published 2026-12-26 04:51:36 UTC. Its SHA-256 is `b5bf81f6f96e95c83461a4a3ff7a8e36191004ef8dcade0303a7726bea06f085`.
- `stats.json` contains only matching cumulative install counts from [Orca public aggregate counts](https://orca.dev/plugins/stats.json), retrieved 2026-12-26. Counts are estimates from participants who share usage with Orca. Work does not submit usage statistics.

Run `go test ./internal/plugins -run TestMarketplaceOfflineCatalogFixture` to check the fixture offline.
