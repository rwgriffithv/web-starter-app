# Root-Level `setup.sh` Convenience Script

- **Date:** 2026-06-28
- **Context:** Toolkit submodules (`agent-dev-env`, `web-deploy-env`) each have their own `setup-host.sh` and `bootstrap.sh` scripts, but users had to run them individually in the correct order, remember the submodule update command, and know which submodules exist. This was friction for onboarding and maintenance.
- **Design Pattern:** Sequential Pipeline (Orchestrator). The script defines an ordered list of submodules and delegates to each submodule's own scripts without duplicating logic.
- **Blueprint:** `setup.sh` at project root.
- **Compliance:**
  - `agent-dev-env/rules/scripting-standards.md` — Uses `set -euo pipefail`, idempotent (delegates to idempotent sub-scripts), non-destructive, clear logging with `✓`/`⚠`/`✗` markers, explicit `--help`, and executable-stage validation.
  - `agent-dev-env/rules/container-standards.md` — Not applicable (host-level).
  - `web-deploy-env` rules — Not applicable.

## Design Decisions

| Decision                        | Choice                                                        | Rationale                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Script location                 | Root (`setup.sh`)                                             | Matches existing `deploy.sh`, `backup.sh` convention                                                                                                                                            |
| Submodule order                 | web-deploy-env → agent-dev-env                                | web-deploy base image must exist before agent-dev-env devcontainer builds on it                                                                                                                 |
| Submodule registry              | Flat array with `path\|label` format                          | One line per submodule; easy to add more. The registry is the contract: every selected toolkit must provide executable `scripts/setup-host.sh` and `scripts/bootstrap.sh` at those exact paths. |
| Force flag                      | `--force` → passes through as `--force` (array, not a string) | Leverages existing flag in submodule scripts; an array keeps ShellCheck clean and avoids word splitting                                                                                         |
| Missing stage                   | Fails the run                                                 | A selected toolkit that cannot provide a stage is a broken checkout, not a skip                                                                                                                 |
| Contract check                  | `--check` over the same registry                              | Read-only verification in CI and locally; no Docker, no state changes, no registry metadata                                                                                                     |
| No idempotency reimplementation | Delegates entirely                                            | Submodule scripts already guarantee idempotency                                                                                                                                                 |
| Root guard                      | Checks `.gitmodules`                                          | Ensures correct CWD without guessing                                                                                                                                                            |

## Usage

```bash
./setup.sh           # Normal: safe, idempotent
./setup.sh --force   # Force: overwrite existing configs (never env files)
./setup.sh --check   # Verify every selected stage script exists and is executable
./setup.sh --help    # Usage info
```

`--check` respects `--deploy-only` (skips the agent toolkit) and reports every
failure before exiting non-zero. Lifecycle ownership and the shared library
contract are recorded in
[`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md).
