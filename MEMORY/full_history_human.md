# Session History (human-readable)

Chronological log of work sessions. Most recent first below the divider.

---

## 2026-05-15 — Issue #1: postgres-readonly MCP server
**Duration:** ~90 min · **Branch:** `session/2026-05-15-1015-issue-01`

- Shipped `servers/postgres-readonly/` end-to-end: TypeScript MCP server on stdio transport with three tools (`describe_schema`, `run_select`, `sample_rows`), built on `@modelcontextprotocol/sdk` + `pg`. Default-deny on writes via three independent layers (D-004): read-only DB role + session `default_transaction_read_only=on` + statement-level guard (`src/sqlGuard.ts`) that strips comments + string literals, splits on `;` while honoring quoted strings, and allow-/deny-lists keywords.
- Hermetic vitest suite: 38 tests passing, covering allowed shapes (SELECT/WITH/EXPLAIN/VALUES, string-literal contents that look like keywords), explicit bypasses (`SELECT;DROP`, comment-hidden writes, `WITH x AS (INSERT ... RETURNING ...)`, `pg_terminate_backend`, `pg_sleep`, `FOR UPDATE`, `EXPLAIN ANALYZE`, `SET ROLE`, etc.), and quoted-identifier vs. quoted-string distinction.
- Sample DB via Docker compose (Postgres 16 + seed schema with FK + view + enum + `mcp_reader` role granted SELECT only). One-command bring-up so the threat model is exercised end-to-end on a fresh clone.
- Per-server `README.md` leads with the threat model (D-003): five threats enumerated with defenses + explicit out-of-scope list.
- Locked the per-server-subdirectory cookbook layout (D-002): no shared runtime, no workspaces root.
- Backfilled root README + `docs/architecture.md` with the cross-server layout, the per-server invariants, and the data-flow diagram for `postgres-readonly`.
- CI: `npm ci` → `lint` → `typecheck` → `test` → `build` per server in its own job.

**Why this work, this session:** First server in the cookbook locks the layout pattern (D-002) and the threat-model format (D-003) that issue #2 (`filesystem-sandbox`) and the unfiled servers must follow. Skipping the per-server invariants now would force a refactor when the second server lands.

**Open questions / blockers:** None. `npm audit` reports 5 moderate severity advisories from transitive dev-deps; not blocking for an MCP server example, will revisit if a real exploit lands.

**Next session:** Issue #2 (filesystem-sandbox MCP server) — same shape, allow-listed paths, explicit path-traversal rejection.

## 2026-05-16 — Issue #2: Filesystem sandbox MCP server
**Duration:** ~50 min · **Branch:** `session/2026-05-16-0455-issue-2`

- Shipped the second cookbook entry under `servers/filesystem-sandbox/` following the per-server-subdir pattern locked in D-002. Three tools: `list_directory`, `read_file`, `write_file`, with every input path routed through `Sandbox.resolve()` before any filesystem syscall.
- `src/sandbox.ts` is the core: `Sandbox.create(roots)` resolves allow-list paths via `fs.realpath` once (D-005); per-call resolution uses `fs.realpath` again so a symlink under the allow-list pointing outside cannot succeed (D-006). Containment is a trailing-slash prefix match so `/tmp/foo` doesn't accidentally accept `/tmp/foobar/x`.
- Validation surface rejects: relative paths, null bytes, ASCII control characters, empty input, non-existent paths (unless `mustExist: false` for write-targets-that-don't-exist-yet, in which case the parent's containment is checked).
- `src/config.ts` parses `MCP_FS_SANDBOX_ALLOWLIST` (colon-separated absolute paths); empty/unset refuses to start — silent permissive default would be the worst failure mode. `MCP_FS_SANDBOX_READ_ONLY` flips writes off entirely; `MCP_FS_SANDBOX_MAX_BYTES` caps per-call byte size at 1 MB default.
- 38 hermetic tests across `test/sandbox.test.ts` (20: path traversal, symlinks outside, null bytes, control chars, non-existent paths, sibling roots, root-as-directory), `test/config.test.ts` (8: env parsing, refusal on empty allow-list, read-only flag semantics, max-bytes validation), `test/tools.test.ts` (10: list_directory + read_file + write_file behavior, error mapping). Eslint + typecheck clean.
- README leads with an explicit "Threat model" section per D-003: what the sandbox protects against, what it does *not* (resource exhaustion, DoS, legitimately-misconfigured allow-list), trust assumptions.
- Root README updated with the second server's quickstart and test command. The cookbook now has two of the four planned servers (postgres-readonly + filesystem-sandbox); api-wrapper-with-auth and internal-tools-bridge are pending priority:med issues.

**Why this work, this session:** #2 was the last priority:high in the cookbook. With it shipped, the repo has two complete servers + threat models + tests, which is enough to demonstrate the cookbook pattern even before the remaining two servers land.

**Open questions / blockers:** None. The remaining cookbook servers (api-wrapper, internal-tools-bridge) are priority:med and follow the same shape.

**Next session:** All v0.1-critical work shipped in mcp-server-cookbook; move to a different repo.

## 2026-05-16 — Issue #3: github-gists API-wrapper MCP server
**Duration:** ~60 min · **Branch:** `session/2026-05-16-1920-issue-3`

- Shipped the third cookbook entry under `servers/github-gists/` — the API-wrapper-with-auth pattern, demonstrated against the GitHub Gists REST API. Two tools: `get_gist(gist_id)` (auth optional, used for public reads + private reads + rate-limit headroom) and `update_gist_file(gist_id, filename, content, description?)` (auth required, surfaces `TokenRequiredError` before any network call when `GITHUB_TOKEN` is unset).
- Recorded D-007: token-bearing servers redact auth at error boundaries and drop the request body from error context. The `Authorization` header is built inside `GistsClient` and never leaks into a tool response, an error message, or a log line; error messages carry HTTP status + endpoint + the upstream `message` field (capped at 200 chars when the body isn't JSON), nothing else. Tests assert directly that a 401 against a configured token does not surface the token value.
- Per-file response cap (100 KB): files larger than the cap come back with `truncated: true` and `content: null` so a multi-megabyte committed file can't blow the MCP response budget; the API's own `truncated` flag is also honored.
- Injectable `fetch` seam — `GistsClient` takes a `FetchLike` so all 28 hermetic tests (9 config + 12 client + 7 tools) drive request shaping, header content, error mapping, timeout-as-`RequestTimeoutError`, and the redaction posture without any live GitHub call. Real-API smoke is operator-triggered locally; CI stays token-free.
- Per-server README leads with a threat model per D-003: protects against token leak via tool results / logs, confused-deputy writes (no token = refuse, not 401), config drift (bad base URL refuses to start), tool-result size blowup, hung calls; explicitly does NOT protect against the token being valid for too many things, rate-limit DoS, accidentally-public gists, audit logging, SSRF via an attacker-controlled base URL.
- CI: added a `github-gists` job mirroring the postgres-readonly job shape (npm ci → lint → typecheck → test → build) — the cookbook now has 3 servers + 2 CI jobs. Filesystem-sandbox CI gap will be filed as a separate priority:low followup so this PR stays focused on issue #3.
- Root README updated with the third server's quickstart, test command, and a new D-007 bullet under "Why these decisions".

**Why this work, this session:** Issue #3 is the lowest-numbered open priority:med in this repo and exactly the next planned cookbook entry. The threat-model + per-server-subdir patterns from D-002/D-003 carried over cleanly; the only new decision needed was D-007 (token redaction posture), which generalizes to any future credential-holding server in the cookbook (Notion, Linear, Slack, etc.).

**Open questions / blockers:** None. PR will go up for review per D-004; the next scheduled session can squash-merge.

**Next session:** Issue #4 (internal-tools bridge) or #6 (pin MCP spec version) — both small. The cookbook is now within one server of its v0.1 quality bar.

## 2026-05-17 — Issue #6: Pin MCP spec version + CI drift check
**Duration:** ~35 min · **Branch:** `session/2026-05-17-2318-issue-6`

- Wrote `docs/spec-version.md` — single source of truth for the `@modelcontextprotocol/sdk` version every server pins to. Carries a fenced YAML block with `sdk_package`, `sdk_version` (the canonical pin), `mcp_spec_revision` (informational, sourced from SDK release notes), `mcp_spec_url`, and an explicit bump procedure (release notes → doc → servers → lockfiles → local script run → PR). The block is machine-parseable; the script's tests cover the parser edge cases (comments, single-quote values, missing fences).
- Built `tools/check-spec-version.mjs` — Node stdlib only, dep-free, runs in CI without an install step. Enforces two invariants: (1) every `servers/*/package.json` declares the SDK at the exact version pinned in the doc, and (2) every server pins the same value (intra-repo consistency, which falls out for free because every server is compared against the same expected string). Failure messages name the file that drifted and point at the bump procedure. Exit codes 0/1/2 (clean / drift / bad input).
- 14 hermetic tests in `tools/check-spec-version.test.mjs` using `node:test` (no test-runner dep). Parser (extract fields, no block, comments+blanks, single-quoted values), `findServerPackageFiles` (lists servers, skips `node_modules`, returns `[]` cleanly when `servers/` is absent), `readSdkPin` (deps + devDeps + missing), and the pure-function `check` (clean pass, drift fails with location, missing dep fails, no-servers fails, intra-repo invariant). All pass under Node 25 locally; CI runs Node 20.
- Wired a `spec-version` CI job that runs both the check script and its own tests. Mirrors the existing `postgres-readonly` and `github-gists` jobs in shape.
- README gets a `Spec alignment` section pointing at the doc and the CI gate; brief mention of the bump procedure lives in the doc itself.
- Recorded D-008: canonical SDK version lives in `docs/spec-version.md` as a markdown source-of-truth, the CI script enforces conformance. Alternative rejected: read from one designated server's `package.json` and broadcast (silently silos the decision in code, hostile to reviewers).
- Note: Node 25's strict parser balked at a JSDoc comment containing the word `package` inside backticks. Switched the script header to plain `//` comments. Node 20 (CI) would have been fine either way, but the local-dev environment matters.

**Why this work, this session:** Issue #6 is one of two remaining `priority:med` open issues in this repo and tightly scoped (45-min estimate, came in at 35 min). The other (#4, internal-tools bridge) needs more design surface; #6 is purely a discipline gate that protects the cookbook's "aligned to current MCP spec" claim from drifting silently.

**Open questions / blockers:** None. The doc's `mcp_spec_revision` is sourced from the SDK 1.5.x release notes; an upstream-modelcontextprotocol.io verification is intentionally left as a manual operator step in the bump procedure to avoid CI DNS flakes.

**Next session:** Issue #4 (internal-tools bridge MCP server) is the last `priority:med` open in this repo. With it shipped, the cookbook hits its v0.1 quality bar (four servers).

## 2026-05-18 — Issue #4: Internal-tools bridge MCP server
**Duration:** ~50 min · **Branch:** `session/2026-05-18-issue-04` · **PR:** #12

- Added the fourth cookbook entry: `servers/internal-tools-bridge/`. Bundles a dep-free Node CLI (`bin/repo-stats.mjs`) that walks a directory and returns file counts by extension + total bytes; wraps it as the MCP tool `repo_stats(path, max_depth?)`. The interesting code is `src/bridge.ts`, a `child_process.spawn` helper that pins every security-relevant layer: `shell: false`, absolute-path binary allowlist, env scrubbed to a documented passlist, per-call 10s timeout, 1 MiB per-stream output cap. Each layer has a regression test that would fail loudly if removed.
- 20 hermetic tests (10 bridge, 10 tools) covering allowlist enforcement, shell-metacharacter pass-through, env scrub against a planted sentinel, timeout, output cap, cwd lock, non-zero exit, input validation, real-CLI execution against tmp fixtures. Lint + typecheck + build clean.
- Root README: servers list now lists 4 patterns (postgres-readonly, filesystem-sandbox, github-gists, internal-tools-bridge); decisions list gains D-009. CI workflow gains an `internal-tools-bridge` job mirroring the existing per-server shape (Node 20, npm ci → lint → typecheck → test → build). The drift-check workflow confirms 4 servers now agree on `@modelcontextprotocol/sdk@^1.5.0`.

**Why this work, this session:** Issue #4 was the next med-priority item in the cookbook with a contained, security-narrative-rich scope that completes the four-pattern lineup the repo's READMEs have been promising since #1.

**Open questions / blockers:** None.

**Next session:** nextjs-streaming-ai-patterns #4 or #5 (frontend pattern session).

## 2026-05-18 — Issue #10: filesystem-sandbox CI job
**Duration:** ~10 min · **Branch:** `session/2026-05-18-issue-10` (stacked on PR #12) · **PR:** #13

- Added the missing `filesystem-sandbox` job in `.github/workflows/ci.yml`. Byte-identical shape to the other three per-server jobs (Node 20, npm cache keyed on the lockfile, npm ci → lint → typecheck → test → build).
- Local pre-flight on `servers/filesystem-sandbox/`: 38 tests pass, lint + typecheck + build clean.
- No new D-NNN entry — this was a pure CI-gap fill flagged during #3, no architectural decision in play.

**Why this work, this session:** Low-priority issue, but small and complementary to PR #12's CI restructuring. Closing it now while the workflow is fresh.

**Open questions / blockers:** None.

**Next session:** Likely rag-production-kit #8 (the only remaining med-priority issue across the portfolio).

## 2026-05-18 — Issue #5: Python parity port (filesystem-sandbox)
**Duration:** ~55 min · **Branch:** `session/2026-05-18-issue-py` · **PR:** #14

- Shipped `servers/filesystem-sandbox-py/`: line-for-line port of the TypeScript filesystem-sandbox server to Python with full parity on the security primitive (D-005, D-006). Three tools (`list_directory`, `read_file`, `write_file`) wired to the official `mcp` Python SDK v1.27 — same upstream the TS cookbook pins.
- The MCP SDK is lazy-imported in `server.py`, so the security primitive (`sandbox.py` + `tools.py` + `config.py`) is *entirely* dep-free. Its 54 tests run on a stdlib-only Python install — stricter dep posture than the TS port can achieve.
- The Python test suite (`tests/test_sandbox.py` 22, `tests/test_tools.py` 13, `tests/test_config.py` 19) pins every security invariant the TS suite pins: empty input, null bytes, control chars, relative paths, traversal, symlinks-out, prefix-sibling overlap (`/tmp/foo` vs `/tmp/foobar`), `must_exist=False` semantics. Plus Python-idiomatic shape tests for the env parser.
- Server README is the parity doc: matrix of identical properties + idiomatic differences (sync vs async, test runner, dep posture). Root README's Quickstart gets a Python paragraph + a test row.
- No new D-NNN: this is a parity translation of existing decisions, not a new architectural commitment. The choice of `mcp` over `fastmcp` is documented in the PR description; reversibility is cheap (one file imports the SDK).

**Why this work, this session:** Last remaining open issue in the cookbook; gives the repo a *cross-language* story which is genuinely useful as a teaching artifact ("here's how the same security posture translates between SDK ecosystems").

**Open questions / blockers:** PR explicitly flags that a *running* side-by-side comparison in Claude Desktop wasn't performed inside the PR — the parity matrix + the test suite cover the wiring; the end-to-end is a manual one-shot.

**Next session:** Wrap. All open issues with actionable work across the night-target portfolio are now closed. Remaining backlog is the data-blocked embedding-shootout #4 (commented honestly, waiting on operator-triggered real-provider runs).

## 2026-05-18 — Issue #15: README truth pass + CI lock

**Duration:** ~30 min · **Branch:** `session/2026-05-18-2324-issue-15`

- Removed two stale fragments from the README. The pattern catalog read `1. Read-only data access (this PR — Postgres)` — leftover wording from when the README was authored inside `postgres-readonly`'s landing PR — and was rewritten to name each pattern's server directory. The Demo section claimed a 60s capture was "pending until at least two servers are wired up", a blocking condition that's been met for weeks (five servers ship); reframed to describe today's per-server `npm start` reality and tracked the captured asset as follow-up #16.
- Added `tools/check-readme.mjs`, a dep-free Node stdlib script in the same shape as the existing `tools/check-spec-version.mjs`. Two invariants: every `servers/<name>/` reference in the README points to a real directory, and every per-server test-count claim (`# 38 SQL-guard tests`, etc.) matches the static count from the server's test files. Handles vitest `it(`/`test(` for the TS servers and Python `def test_*` with `@pytest.mark.parametrize(...)` expansion for the Python parity port (top-level comma counter that's quoted-string-aware; stacked decorators multiply).
- 19 `node --test` unit tests cover the parser surfaces. New `readme-check` CI job runs both the script and the unit tests on every PR. Verified the failure path by tampering one count to `999`: the script exits 1 with the offending line and an actionable hint. Reverted, script clean again.
- All TS per-server counts (38 / 38 / 28 / 20) and the Python parity count (54) match what the script finds statically — same numbers `pytest` and `vitest` report at runtime.

**Why this work, this session:** A README claiming work is pending when the work has shipped is the same drift mode this repo's spec-version-check guards against for SDK pins; extending the same pattern to README claims keeps the docs honest and detectable from CI rather than from periodic manual passes.

**Open questions / blockers:** Captured 60s asset still doesn't exist — owned by #16. Live capture across three servers + an MCP client is best done with screen-capture tooling rather than in an autonomous session.

**Next session:** Substantive feature work for this repo is done. Open issues are now #16 (low) only.

## 2026-05-20 — Issue #18: lock filesystem_sandbox public surface
**Duration:** ~20 min · **Branch:** `session/2026-05-20-0330-issue-18`

- Added `servers/filesystem-sandbox-py/tests/test_public_surface.py` (4 standalone + 2 parametrized = 6 test items) and `__version__ = "0.1.0"` on the `filesystem_sandbox` package (mirrors pyproject; this package is at 0.1.0, not 0.0.1 like the prior five pattern repos). Six axes: semver, all-bound, all-matches, package-docstring-imports (novel — only Python repo in the portfolio where the "Library use" promise lives in `__init__.py`'s own docstring rather than the README), README+pyproject dotted-path `filesystem_sandbox.server.main`, one anchor for `sandbox`.
- Tamper-verified four axes: bad version, drop `"SandboxedPath"` from `__all__`, in-process delete of `server.main` (which the CLI entry-point and README's `python -m` invocation both depend on), alias-rename `Sandbox as SandboxV2` (fires three axes simultaneously).
- Full suite 60/60 in the Python sub-package (was 54; +6 new).

**Why this work, this session:** Eighth and final portable strike of the portfolio-wide public-surface hygiene pattern. This repo's TypeScript servers (`filesystem-sandbox`, `postgres-readonly`, `github-gists`) would need their own pattern translation (e.g., `tsd` or `tsc --noEmit` snapshot) and are out of scope here.

**Open questions / blockers:** None — PR ready for review.

**Next session:** The Python public-surface pattern is now complete across the portfolio (8 strikes: `llm-eval-harness#25`, `llm-cost-optimizer#23`, `prompt-regression-suite#20`, `rag-production-kit#24`, `embedding-model-shootout#14`, `chunking-strategies-lab#16`, `python-async-llm-pipelines#19`, this one). Loop forward into TypeScript hygiene, demo capture, or whichever issue surface JT highlights next.

## 2026-05-20 — Issue #20: lock public surface across all 4 TS servers
**Duration:** ~25 min · **Branch:** `session/2026-05-20-0356-issue-20`

- Added `test/public-surface.test.ts` to each of the four TS servers (`filesystem-sandbox`, `postgres-readonly`, `github-gists`, `internal-tools-bridge`). Identical 3-axis shape per server (~95 lines each): `package.json#version` semver, `package.json#main` maps to `src/server.ts` via tsconfig `rootDir=src`/`outDir=dist`, every `package.json#bin.<name>` entry maps to a real pre-build source. `src/server.ts` intentionally NOT smoke-imported because top-level `main().catch(...)` starts the MCP stdio transport on import.
- First multi-package strike in the pattern series — one PR adds the test to all four servers because they share the same shape; their CI jobs run separately.
- README test-count claims bumped to match the new totals (filesystem-sandbox 38→41, postgres-readonly 38→41, github-gists 28→31, internal-tools-bridge 20→23). Same drill that PR #19 had to do for filesystem-sandbox-py.
- Tamper-verified three axes on `filesystem-sandbox` as the representative server. All four servers: vitest passes, eslint clean, tsc --noEmit clean.

**Why this work, this session:** Thirteenth strike of the portfolio-wide public-surface hygiene pattern. With this PR, the pattern covers every Python and TypeScript package in the portfolio — twelve strikes prior + this multi-package one.

**Open questions / blockers:** None — PR ready for review.

**Next session:** Public-surface pattern is complete across the portfolio. Pivot to a different hygiene gap or wait for JT to direct.

## 2026-05-22 — docs/architecture.md was frozen at postgres-readonly's first PR, mislabeled four shipped servers as pending (#22)

**Duration:** ~30 min. **Issue:** [#22](https://github.com/jt-mchorse/mcp-server-cookbook/issues/22). **PR:** [#23](https://github.com/jt-mchorse/mcp-server-cookbook/pull/23).

`docs/architecture.md` was first committed alongside `postgres-readonly`'s first PR and never reframed when the other four servers (`filesystem-sandbox` #2, `github-gists` #3, `internal-tools-bridge` #4, `filesystem-sandbox-py` #5) landed. The directory diagram still said three of the four shipped servers were `pending`, named a never-shipped `api-with-auth` directory instead of the real `github-gists` (the API-wrapper-with-auth concrete became GitHub Gists at the D-007 decision point), didn't include `filesystem-sandbox-py` at all, and carried a `"this PR"` framing left over from when the doc was first added in `postgres-readonly`'s PR. The "Pending entries" section three quarters of the way down repeated the same staleness. The root `README.md` was already correct — only `docs/architecture.md` lagged. A reader landing on the architecture doc first (linked from the README's Architecture section) got the wrong picture.

Rewrote the directory diagram to list the five actually-shipped server directories with concise `D-NNN` annotations, and replaced the "Pending entries" section with a "Shipped entries" section naming each server's pattern, tools, and load-bearing security decision. Dropped the `"this PR"` framing; the doc is now a steady-state reference, not a PR description.

Lock-against-drift: `tools/check-architecture-doc.{mjs,test.mjs}` — a parallel to the existing `tools/check-readme.{mjs,test.mjs}` checker. Three invariants: every `servers/<name>/` path token in the doc resolves to a real directory; every existing `servers/<name>/` directory is referenced at least once (catches a future sixth server shipping without the doc updating); none of `api-with-auth`, `pending issue`, `pending (not yet filed)`, `this PR` appear (the exact four shapes the pre-#22 doc carried). CI gains a new `architecture-doc-check` job running both the script and its 8 unit tests on every PR — same shape as the existing `readme-check` and `spec-version` jobs.

Tamper-verified two ways: reinjecting all four banned phrases on a scratch copy fires the stale-phrase assertion with each one quoted in the error; stashing the doc fix fires the unreferenced-servers assertion with the four missing names listed.

Issue #22 was filed in-session — third drift fix of this session and the eleventh in the portfolio pattern. Open questions / blockers: none. Next session: continue the multi-issue loop or stop cleanly within the cap.


## 2026-05-23 — Architecture-doc lock gains active-decision-range + shipped-issue axes (#25)

**Duration:** ~30 min. **Issue:** [#25](https://github.com/jt-mchorse/mcp-server-cookbook/issues/25). **PR:** TBD (this session).

Extended `tools/check-architecture-doc.mjs` from three invariants to five, applying the portfolio-wide upper-bound axis pattern shipped over the past two sessions in `llm-eval-harness` (#32), `prompt-regression-suite` (#27), `embedding-model-shootout` (#22), `vector-search-at-scale` (#24), `nextjs-streaming-ai-patterns` (#21), and earlier in `rag-production-kit`, `llm-cost-optimizer`, `python-async-llm-pipelines`, and `chunking-strategies-lab`. With this PR, ten of twelve repos carry the active-decision-range axis on their architecture-doc lock; only `ai-app-integration-tests` remains.

The two new axes:

1. **Active-decision coverage.** `MEMORY/core_decisions_ai.md` is parsed for non-superseded `D-NNN >= 2` entries; the architecture doc must cite every one. Parsing is regex-only (split on `^- id:` block boundaries, grep `superseded_by` per block); no YAML-parser dep is added, matching the dep-free CI posture and D-008's spirit. A doc citation of `D-7`, `D-07`, or `D-007` all normalize to id `7`, so the lock doesn't trip on stylistic choice.

2. **Closed-feature-issue coverage.** `KNOWN_SHIPPED_ISSUES = [1, 2, 3, 4, 5]` (the five shipped cookbook entries: `postgres-readonly`, `filesystem-sandbox`, `github-gists`, `internal-tools-bridge`, `filesystem-sandbox-py`); the doc must reference every one. A future sixth server shipping under `#N` must bump the array AND add a doc reference — the hard-pin test makes the former unmissable.

Both `MIN_ACTIVE_DECISION_ID = 2` and `KNOWN_SHIPPED_ISSUES = [1..5]` are hard-pinned in `tools/check-architecture-doc.test.mjs` with comments naming why each value is load-bearing. Eight new node:test cases cover the parser shapes (sorted output, superseded skipped, missing-superseded-by treated as active, leading-zero `D-NNN` citations tolerated, declared-order preservation for the missing list).

Tamper-verified two ways: appending a synthetic `D-099` with `superseded_by: null` to the decisions file → axis 4 fires naming `D-099`; `sed -i.bak 's/#1[^0-9]/__/g'` stripping `#1` from the doc → axis 5 fires naming `#1`. Doc itself didn't need changes — D-002 through D-009 are all already cited in the current `docs/architecture.md`, and the five `#N` annotations are already there in the directory diagram and Shipped-entries section. Real-drift-caught count is zero on first run; the axes exist to catch *future* drift.

A small JS scoping gotcha: my first pass named the new local `const unreferenced` inside `main()` to mirror invariant 2's variable, which collided in the same function scope; Node's ES-module strict mode caught it at load time with `SyntaxError: Identifier 'unreferenced' has already been declared`. Renamed to `unreferencedDecisions` and the script loads.

**Why this work, this session:** Second of (target) 2–4 issues in this DAY session, after Phase A merged five clean architecture-doc-axis PRs from the prior session. The active-decision-range upper-bound axis was missing in three repos (mcp-server-cookbook, ai-app-integration-tests, plus the agent-orchestration-platform recheck which turned out to already have it from #23). mcp-server-cookbook is build-sequence position #10 — earlier than `ai-app-integration-tests` at #12 — so it goes first, leaving the latter for the next loop iteration of this session.

**Open questions / blockers:** None — PR ready for review when CI is green.

**Next session:** Apply the same axis to `ai-app-integration-tests` (`test/architecture-doc.test.ts`, vitest). That closes the active-decision-range upper-bound axis across all twelve repos.

## 2026-05-24 — 60-second demo capture orchestrator (#16, AC3 of 3)

**Duration:** ~30 min. **Issue:** [#16](https://github.com/jt-mchorse/mcp-server-cookbook/issues/16). **PR:** [#27](https://github.com/jt-mchorse/mcp-server-cookbook/pull/27).

Fifth and final issue in the day-session multi-issue loop, after `llm-eval-harness#33`, `llm-cost-optimizer#29`, `prompt-regression-suite#28`, `rag-production-kit#31`. First TypeScript/Node repo in the loop — the orchestrator is ported to Node stdlib so it lives alongside the existing `tools/check-*.mjs` suite with no new deps.

The cookbook's recording is uniquely operator-driven: only an MCP client (Claude Desktop or Claude Code CLI) can actually invoke a server's tool, so the script can't itself drive the demo. What it *can* do — and what AC3 actually asks for — is lock the **inputs** to those tool calls so the recording's arguments and results are byte-stable across re-captures.

Three stages, one per server:

- **STAGE 1 (postgres-readonly).** Prints the sha256 of `servers/postgres-readonly/sample-db/init.sql` so the operator can verify the seed hasn't drifted between recordings. `--launch-postgres` optionally `docker compose up -d`. Cheat-sheet covers `describe_schema` + a `DELETE FROM orders` that fails *both* server-side parsing AND the read-only role (D-004 defense in depth) — the recording shows both error paths.

- **STAGE 2 (filesystem-sandbox).** Creates `/tmp/mcp-demo-fs-sandbox/` with a known small layout (`hello.txt` + `nested/note.md`) on every run. Cheat-sheet shows the `MCP_FS_SANDBOX_ALLOWLIST` env var the operator pastes into the server's startup command + the two `read_file` invocations (success inside the allow-list, blocked traversal against `/etc/passwd`).

- **STAGE 3 (github-gists).** Reads the fixture gist ID from a new `docs/demo_fixture.md` (the script falls back to a placeholder when the file or field is missing). Cheat-sheet covers `get_gist` success + a 404 against a non-existent gist that exercises D-007 token redaction (the recording shows the bearer value isn't in the error message).

`tools/capture-demo.test.mjs` adds **14** `node:test` unit tests under the same posture as `tools/check-*.test.mjs`. New CI job `capture-demo-test` runs them alongside the existing `readme-check` and `architecture-doc-check` jobs. README "Demo" section gains a one-line forward reference to the new script + `docs/demo_fixture.md`; the existing `check-readme.mjs` and `check-architecture-doc.mjs` invariants still pass.

**Why this work, this session:** Last loop iteration. With this PR, every one of the seven `[demo]` GIF/MP4 issues in the portfolio has its AC3 row landed (the five new capture scripts in this loop's PRs plus the two pre-existing scripts in `nextjs-streaming-ai-patterns` and `ai-app-integration-tests`). The day-session's primary goal — multi-issue, multi-repo close pattern — completes here.

**Open questions / blockers:** AC1 + AC2 are operator-only across all seven `[demo]` issues. The next operator-action work-shape is the screen recording sweep: seven GIFs / MP4s, one per repo, README embed in each. Nothing Claude can pre-stage further.

**Next session:** Portfolio is now genuinely quiescent on `priority:low` (and above). When trending intake or operator filing produces new issues, work resumes; otherwise the script-coverage layer is at 7 of 7 and waiting on operator recordings.

## 2026-05-24 — Issue #28: `GithubApiError` surfaces request-id + rate-limit headers

**Duration:** ~25 min. **Issue:** [#28](https://github.com/jt-mchorse/mcp-server-cookbook/issues/28). **Branch:** `session/2026-05-24-0411-issue-28`.

The github-gists server's `GithubApiError` carried `status`, `endpoint`, and a redacted `reason` — but threw away two routine GitHub diagnostic surfaces: `X-GitHub-Request-Id` (load-bearing for opening GitHub support tickets) and the `X-RateLimit-*` / `Retry-After` triad (needed for any rate-limit-aware retry decision). A caller hitting a 403 "rate limit exceeded" or 429 secondary rate limit had no programmatic way to know when to retry without re-parsing the response themselves.

Extended `FetchLike` with a minimal `HeadersLike` interface (`get(name)` only — matches WHATWG `Headers` so native fetch satisfies it). `GithubApiError` gained four readonly nullable fields (`requestId`, `rateLimitRemaining`, `rateLimitResetEpoch`, `retryAfterSeconds`) via an optional fourth constructor arg with sane null defaults, so existing callers stay byte-compatible. A new exported `extractGithubDiagnostics(headers)` helper does the read; both throw sites in the client (GET, PATCH) wire it through. Missing or unparseable headers leave fields `null` — observability helpers must never break the error path.

The error `message` is unchanged in shape and explicitly never contains the header values themselves; one of the five new tests verifies the redaction posture (D-007) is preserved even with the new fields populated. The other four tests cover the three header families (request-id, rate-limit triad, retry-after) plus a regression guard that a 500 with no diagnostic headers leaves all four fields `null` and the existing message format unchanged.

The repo-level README lock test caught a side effect: the github-gists test-count claim went from 31 to 36 (5 new tests), so bumped the README's per-server line accordingly. Now the README and the test count are co-locked again.

**Why this work, this session:** Tenth issue in the night-session multi-issue loop. Third observability/safety gap fix tonight (after `python-async-llm-pipelines` #26's per-tool timeout and `agent-orchestration-platform` #25's retry-cap/jitter). The pattern: every repo had at least one production-realism surface that read cleanly from the source.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Continue to build-sequence #11 (`nextjs-streaming-ai-patterns`) if loop continues; otherwise wrap.

## 2026-05-24 — Issue #30: `errorMessage()` surfaces GithubApiError diagnostics through the MCP boundary

**Duration:** ~20 min. **Issue:** [#30](https://github.com/jt-mchorse/mcp-server-cookbook/issues/30). **Branch:** `session/2026-05-24-1523-issue-30`.

#28 added `requestId`, `rateLimitRemaining`, `rateLimitResetEpoch`, and `retryAfterSeconds` to `GithubApiError` and pinned them at the client layer. But `servers/github-gists/src/server.ts`'s `errorMessage()` only forwarded `err.message` — so the rich fields were populated on the error object and never reached an MCP consumer. A 429 with `Retry-After=60` looked like `too many requests` to the caller with no backoff window visible. This PR finishes the half-implemented #28.

New `formatGithubApiError(err)` helper in `client.ts` (not `server.ts` — because `server.ts` has a top-level `main().catch(...)` that starts the stdio transport on import, so importing it from a test would actually try to start a server) builds the single-line shape `<base> | request-id=X rate-limit-remaining=Y rate-limit-reset=Z retry-after-seconds=W`. Null fields are omitted (no `field=null` noise); when every diagnostic field is null the base message is returned verbatim — the back-compat path for non-GitHub callers and proxies that strip the headers. `server.ts`'s `errorMessage()` routes `GithubApiError` through the helper; the other error classes are unchanged.

Five new tests in `servers/github-gists/test/format-github-api-error.test.ts`. The notable ones: `rate-limit-remaining=0` is the load-bearing case (you're at the cap) — the implementation must use `!== null` not truthiness, and there's a dedicated test that pins this. A second invariant-pinning test asserts the diagnostic suffix never leaks `GITHUB_TOKEN`-shaped material — D-007 (token redaction at error boundaries) is preserved even with the new fields populated.

README bumped from 36 to 41 tests for github-gists and the error-message contract is now documented under the server's quickstart section so clients can grep `request-id` / `rate-limit-remaining` / `rate-limit-reset` / `retry-after-seconds` verbatim.

**Why this work, this session:** Third Phase B+C target of a 180-min day session, after `llm-eval-harness` #37 and `prompt-regression-suite` #32. The pattern across all three is the same: a previous PR added the capability one layer down and the polish PR surfaces it at the public boundary.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Continue the day-session loop. Strong next candidates by build sequence: `embedding-model-shootout` (#5), `chunking-strategies-lab` (#6), `vector-search-at-scale` (#7). Survey each CLI / test surface for analogous polish gaps — half-implemented features whose top layer never reached the user.

## 2026-05-25 — Issue #32: internal-tools-bridge validateConfig blocks degenerate BridgeConfig at runBridged entry
**Duration:** ~30 min · **Branch:** `session/2026-05-24-issue-32`

- `BridgeConfig` fields were typed as plain `number`/`string` and not runtime-validated. Four concrete sites silently undermined D-009 ("output cap plus timeout means runaway CLI can't OOM or hang the server"): `timeoutMs = 0` (instant timeout because `setTimeout` fires next tick), `maxOutputBytes = 0` (every chunk satisfies `> 0` and trips the cap), `allowlist` entries that aren't absolute paths (PATH lookup inside `spawn` widens attack surface — D-009's "no shell" guard does nothing about `$PATH`), `cwd` not absolute (resolves against `process.cwd()`, violates "locked root" guarantee). The field docstrings already said "Must be absolute"; the check was missing.
- Added `validateConfig(cfg)` at the entry of `runBridged`, before the allowlist check and before spawn. Each invalid field throws `BridgeError` naming the field and value. `path.isAbsolute` guards catch the two security-relevant cases (`allowlist` entries + `cwd`); `Number.isInteger(x) && x >= 1` guards catch the two operational cases (`timeoutMs` + `maxOutputBytes`). Defaults (`DEFAULT_TIMEOUT_MS`, `MAX_OUTPUT_BYTES`) and back-compat paths (undefined fields preserve defaults) are unchanged.
- 13 new tests in `servers/internal-tools-bridge/test/bridge.test.ts` under an issue-`#32` `describe` block: per-field rejection (zero, negative, fractional, NaN, +Infinity, relative-path, empty-string); boundary acceptance at `1` / `1` / absolute path; one "validation before spawn" pin that proves a relative allowlist entry raises `BridgeError` (validation) not `AllowlistError` (post-validation) — critical so the entry-site placement can't drift. Plus a `maxOutputBytes=1` acceptance test exercising the existing `OutputCapError` path with the smallest valid cap. Bridge tests 29/29 (was 16). Package overall 42/42 (was 29).

**Why this work, this session:** Third Phase B+C target in the 360-min night session. Second TypeScript repo to ship the contract-tightening sweep pattern. The first (`agent-orchestration-platform` #29) used entry-function validation as the TS analogue of Python's `__post_init__`; this one extends the pattern to a server module whose existing protective intent (D-009) was already documented but operator-overridable. The validateConfig pattern now lives in two TS repos and seven Python repos.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Continue the loop. `nextjs-streaming-ai-patterns` (build seq #11) and `ai-app-integration-tests` (build seq #12) are the next unvisited-tonight repos.

## 2026-05-25 — Issue #32 (docs sync): READMEs lagged validateConfig sweep
**Duration:** ~10 min · **Branch:** `session/2026-05-24-issue-32` (existing PR #33)

- The validateConfig commit (de521e0) shipped 13 new tests (2 `it.each` tables × 5 cases + 3 singletons) but didn't refresh either of the two test-count claims. Top-level `README.md` line 111 quoted "23 tests" (the static counter `tools/check-readme.mjs` now sees 32 because each `it.each` counts as 1 statically). Per-server `servers/internal-tools-bridge/README.md` line 145 quoted "20 tests (10 bridge, 10 tools)" — staler still; runtime is 42 because each `it.each` expands to 5.
- Bumped both: top-level to 32 (CI-enforced static count), per-server to 42 (what `npm test` actually outputs). The deliberate discrepancy is a feature, not a bug — the top-level count is a contract against source-text drift; the per-server count is what a human sees on their terminal.
- Confirmed `node tools/check-readme.mjs` exits 0 locally before pushing. CI should be clean.

**Why this work, this session:** Phase A's PR review pass found `mcp-server-cookbook#33` failing readme-check while the other 11 ready PRs across the portfolio were green. Fixing it unblocks the merge and closes #32 — the only `priority:high` issue across all 12 repos.

**Open questions / blockers:** none — PR ready for re-evaluation.

**Next session:** Continue Phase B+C loop on the next repo with actionable work.

## 2026-05-26 — Issue #34: GistsClient constructor validation completes the #32 sweep
**Duration:** ~25 min · **Branch:** `session/2026-05-26-0000-issue-34`

- `GistsClient.constructor` previously consumed `deps.cfg.timeoutMs` directly without validation, while the sibling `internal-tools-bridge` had `validateConfig` at `runBridged` entry (#32). The env-reading layer at `servers/github-gists/src/config.ts:57-67` guards the standard path, but programmatic construction (tests, embedding apps, alternate config sources) was unguarded. Added a `validateConfig` helper above the `GistsClient` class with the same shape as the internal-tools-bridge version (Number.isInteger + < 1 + RangeError naming field and value); called as the first statement in the constructor.
- Closed five silent failure modes — per ES2024 spec, `setTimeout` coerces NaN / negative / Infinity silently: `timeoutMs=NaN` made every request error with `RequestTimeoutError` immediately (silently disables the client), `timeoutMs=Infinity` clamped to setTimeout's max delay (~50 days, effectively no timeout — operator deadline silently removed), `timeoutMs=1.5` implementation-dependent truncation, `timeoutMs=-1` clamped to 0 same as NaN, `timeoutMs=0` immediate fire.
- 18 new collected test cases (11 it.each reject + 6 it.each accept + 1 message-shape pin) in `servers/github-gists/test/client.test.ts`. Full per-server test count 59 (was 43). Top-level README test-count claim updated from 41 → 43 (the static counter sees `it.each` blocks as single entries per the prior memory note on static-vs-runtime semantics). Per-server README left unchanged per the documented intentional split.

**Why this work, this session:** Seventh Phase B+C target in the 360-min night session and second TypeScript Phase B+C PR (after `agent-orchestration-platform#32`). Picked via build-sequence #10. The `GistsClient` constructor was the only Client class in the repo without entry-time numeric validation after #32 tightened `internal-tools-bridge`.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Continue the loop. `nextjs-streaming-ai-patterns` (build #11) and `ai-app-integration-tests` (build #12) are the remaining TS repos. After those, the validation-sweep arc has comprehensively touched every portfolio repo.

## 2026-05-26 — Issue #36: `atomicWriteFile` closes the cross-language atomicity arc
**Duration:** ~25 min · **Branch:** `session/2026-05-26-1533-issue-36`

- `servers/filesystem-sandbox/src/tools.ts:97` used `fs.promises.writeFile` directly. Non-atomic: opens with `O_WRONLY | O_CREAT | O_TRUNC` (truncates immediately), commits bytes on completion. Worst shape for an MCP tool: clients re-read what they wrote, so a SIGINT/SIGTERM/OOM mid-write produces a half-written file that corrupts the conversational context. Subsequent `readFile` calls observe truncated text; the LLM keeps editing forward on broken state. File-watching editors reload partial contents. Build steps cascade-fail with unrelated-looking errors.
- Added `servers/filesystem-sandbox/src/atomic_write.ts` exporting `atomicWriteFile(target, data)`. Sibling temp filename via `path.dirname(target)` + `crypto.randomBytes(6).toString("hex")` + `process.pid`. Open with `O_WRONLY | O_CREAT | O_EXCL` (collision with a concurrent process attempt fails loud), write, `handle.sync()` (fsync), close, `fs.rename` (atomic on POSIX same-filesystem; same-directory placement is load-bearing). Try/finally unlink cleanup on failure.
- TypeScript cross-language sibling of the four Python helpers landed earlier today (`llm-eval-harness#48`, `llm-cost-optimizer#42`, `prompt-regression-suite#39`, `rag-production-kit#44`). Same shape, same load-bearing constraints, same set of invariants.
- `tools.ts::writeFile` (line 97) routed through it. Upstream sandbox / read-only / size checks unchanged.
- 8 new tests in `test/atomic_write.test.ts`: six helper unit invariants (the standard set, with `Buffer.equals` for the bitwise-preservation invariant) plus two integration tests through `tools.ts::writeFile`. The load-bearing integration test is `two awaited writers targeting the same path produce one winner, no corrupt blend`: `Promise.all` of two writers (one writing `"x".repeat(2000)`, the other `"y".repeat(2000)`) to the same path, then assert the on-disk content is exactly one writer's payload in full (2000 bytes, all of "x" or all of "y") — proving the rename atomicity serializes the writes wholesale. Full vitest suite 41 → 49 passing. Typecheck and lint clean.

**Why this work, this session:** Fifth Phase B+C target in today's 180-min DAY session and the first TypeScript implementation in the atomicity arc. The Python arc closed in four repos earlier today established the helper shape; this lands the same shape in a TypeScript MCP tool where the client-facing contract is **more** sensitive to non-atomic writes than a typical CLI artifact — MCP clients re-read what they wrote.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Atomicity arc now spans five repos (four Python, one TypeScript). The helper shape is proven portable across languages. Three TypeScript repos remain that *might* host similar writes — `agent-orchestration-platform` (trace artifacts), `nextjs-streaming-ai-patterns` (no obvious file writes; SSR-only), `ai-app-integration-tests` (cassette file writes during recording). The next natural session could pick the highest-blast-radius of those if continuing the arc, or pivot to a fresh harm class entirely.

## 2026-05-26 — Issue #38: README decision-range upper-bound lock
**Duration:** ~10 min · **Branch:** `session/2026-05-26-2337-issue-38`

- Extended `tools/check-readme.mjs` with `maxActiveDecisionId()` and `readmeDecisionRangeBound()`.
- Wired a third invariant into the existing `readme-check` CI job.
- Added 7 tests + `D-002…D-009` citation under `## Architecture`.

**Why this work, this session:** Propagation 9 of 10 of the cross-portfolio drift class. Extending the existing tool rather than adding a new one keeps the CI surface unchanged and matches D-008's dep-free spirit.

**Open questions / blockers:** none.
**Next session:** Continue to nextjs-streaming-ai-patterns.

## 2026-05-27 — Issue #40: internal-tools-bridge claude_desktop_config snippet + portfolio lock
**Duration:** ~20 min · **Branch:** `session/2026-05-27-0316-issue-40`

- `internal-tools-bridge` was the only server with Claude Desktop wiring described in prose ("Or wire it into Claude Desktop / a custom MCP client by registering `node dist/server.js`") rather than as a copy-pastable JSON snippet. The other four servers shipped a fenced `claude_desktop_config.json` block. The asymmetry broke handoff §2's "each server installable and usable from Claude Desktop or Cowork itself in <5 minutes" criterion.
- Added a "Wire into Claude Desktop" section to the bridge README with `command`, `args`, and the optional `MCP_BRIDGE_CWD` env field, matching the shape and tone of the four other server snippets.
- New lock: `tools/check-claude-desktop-config.mjs` (dep-free Node, 5 exported helpers + a `main()`). Scans every `servers/*/README.md` for a fenced ```json / ```jsonc block containing both `"mcpServers"` and `"command"` substrings — the minimum-viable Claude Desktop config shape. Intentionally narrow: doesn't prescribe a header phrasing because the existing four blocks already use four different phrasings ("Wire into Claude Desktop", "Wiring into Claude Desktop", "Run (Claude Desktop)", "To attach it to Claude Desktop, add to its claude_desktop_config.json").
- 9 `node:test` cases in `tools/check-claude-desktop-config.test.mjs` covering fence parsing (with `jsonc` variant), the validity predicate's pass/fail axes, scanner pass/fail/missing-README paths, and the directory lister.
- Wired into the existing `readme-check` CI job (two new run steps; no new jobs). Verified the lock loud-fails when the section is removed (exit 1) and passes when restored (exit 0).

**Why this work, this session:** Iteration 2 of an autonomous NIGHT session loop. The portfolio's validation arc was saturated; pivoting to per-repo doc-hygiene gaps surfaced this asymmetry. Same drift-class fix shape as the earlier README decision-range lock and architecture-doc lock.

**Open questions / blockers:** none — PR ready for review.

**Next session:** Loop continues across the 12 portfolio repos this NIGHT session.

## 2026-05-27 — Issue #42: CONTRIBUTING.md cadence-wording propagation
**Duration:** ~3 min · **PR:** #43

- Replaced pre-D-008 `~60-minute session cap` line with D-008 (180/360 min, multi-issue loop) and D-004 (Phase A PR auto-merge) wording, matching the bootstrap template post-portfolio-ops#3.

**Why this work, this session:** Iteration in the autonomous NIGHT session propagation arc for portfolio-ops#3.

**Open questions / blockers:** none.

**Next session:** continue portfolio propagation.

## 2026-06-02 — Issue #44: validateDbConfig + broaden validateGistsConfig
**Duration:** ~30 min · **Branch:** `session/2026-06-02-0326-issue-44`

- `postgres-readonly`: new `validateDbConfig(cfg)` invoked at the top of `withClient` before any pg client construction. Rejects empty `connectionString`, non-positive `maxRows`, non-positive `statementTimeoutMs`. The last is security-relevant — Postgres treats `statement_timeout = 0` as **no timeout**, so a programmatic `0` would silently disable the per-query timeout the threat model relies on. Error message names that semantics directly so operators reading the throw understand the *why*. 23 new tests in `test/db.test.ts`; integration tests prove the gate fires before any DB I/O attempt.
- `github-gists`: broadens the constructor-entry validation from #34's timeoutMs-only check to the full four-field `GistsConfig` contract — `baseUrl` (non-empty + `http(s)://`), `userAgent` (non-empty; GitHub rejects no-UA requests outright), `timeoutMs` (positive int, kept as `RangeError` to preserve #34's assertion shape), `token` (`null` or non-empty string). The `token = ""` case was the most insidious silent-degeneracy: `hasToken()` returned `true` on empty string so callers thought auth was configured, but the request went out with an empty bearer header → GitHub returned the unauthenticated rate limit. `client.ts` deletes its local `validateConfig` in favor of importing `validateGistsConfig` from `config.ts` — one source of truth for the contract. 15 new tests in `test/config.test.ts`.
- Both READMEs gained a "Programmatic-entry config validation (#44)" subsection under the threat model, citing D-009 propagation. No new `D-NNN`: this is the same pattern landed in `internal-tools-bridge` (D-009) and the 10 cited sister PRs across the Python portfolio. `filesystem-sandbox` already ships `Sandbox.create` empty-roots gate (D-005/D-006) so no missing surface there; `filesystem-sandbox-py` is the Python parity and out of this PR's scope.
- Test counts: postgres-readonly 41 → 50, github-gists 43 → 58. `tools/check-readme.mjs` lock caught the stale numbers pre-merge and required the README update. All four TS servers' lint clean; full repo test sweep green (5 tools/*.test.mjs also green).

**Why this work, this session:** Iteration 2 of the night session loop. `mcp-server-cookbook` was untouched since 2026-05-27 (build sequence position 10 among the untouched-stale repos). The D-009 contract-tightening sweep landed across 10 Python sister repos and `internal-tools-bridge` here; two other servers in this same cookbook had structurally identical `Config` types lacking programmatic-entry validation. Closing the gap completes the D-009 propagation arc inside this repo.

**Open questions / blockers:** none — ready for review.

**Next session:** Continue the night-session loop. Remaining untouched-since-2026-05-27 candidates: `nextjs-streaming-ai-patterns`, `ai-app-integration-tests` (both TS).

## 2026-06-17 — Issue #46: Workflow YAML-parseability check
**Duration:** ~17 min · **Branch:** `session/2026-06-17-1929-issue-46`

Added `tools/check-workflow-yaml.mjs` (parses every workflow file with
`yaml` from npm, asserts non-empty `jobs:`), `tools/check-workflow-yaml.test.mjs`
(12 `node --test` cases), a minimal root `package.json` holding just
`yaml@^2.5.0`, and a new `workflow-yaml-check` job in `ci.yml`.

**Why this work, this session:** Tenth hop of the `portfolio-ops#30`
propagation arc — second TypeScript hop after
`agent-orchestration-platform#42`. The lock catches the historical
`portfolio-ops#27` parse-failure shape (covered by a dedicated test
fixture) plus three other failure shapes.

The decision to add a root `package.json` was already anticipated by
`tools/check-spec-version.mjs`: *"If the doc grows a more complex
structure, swap in `yaml` from npm and update the tests."* The
workflow lock is exactly that case.

**Open questions / blockers:** none — 12/12 tests pass locally, real
workflow validates clean, no regression in the other three check
tools; PR #47 open.

**Next session:** continue propagation to the remaining 2 frontend
repos (`nextjs-streaming-ai-patterns`, `ai-app-integration-tests`).

## 2026-06-18 — Issue #48: timeout-minutes guard + check tool
**Duration:** ~25 min · **Branch:** `session/2026-06-18-0333-issue-48`

- Added `timeout-minutes: 15` to all 10 jobs in `ci.yml` (uniform — each
  per-server job runs in <3 min today, smaller jobs in <1 min).
- Created `tools/check-workflow-timeout.mjs` (runtime checker) +
  `tools/check-workflow-timeout.test.mjs` (13 stdlib `node:test` unit
  tests via `mkdtemp` fixtures). Same exit-code contract (0/1/2) and
  file-naming convention as the existing `tools/check-workflow-yaml.mjs`
  pattern from issue #46.
- Extended the existing `workflow-yaml-check` job in-place to also run
  the new check + tests. **Kept the job name** instead of renaming to
  something more generic like `workflow-checks` — the 21-day silent CI
  outage that motivated the YAML lock (`portfolio-ops#27`) was caused by
  orphaned workflow registrations after a rename; preserving the job
  name avoids re-creating that risk for an aesthetic refactor.
- `package.json` adds `check:workflow-timeout` + `test:workflow-timeout`.

**Why this work, this session:** ninth hop in the portfolio-wide
timeout-minutes propagation arc. This repo's pattern of separate
`tools/check-*.mjs` + `*.test.mjs` for workflow invariants is more
elaborate than the simple Vitest/pytest parametrized files used in the
other repos, so the lock-test diff is a sister tool, not a single test
file. Dogfooded post-edit against this repo's own workflows: clean.

**Open questions / blockers:** none.

**Next session:** two repos remain — `ai-app-integration-tests` (TS),
`portfolio-ops` itself.

## 2026-06-18 — Issue #50: concurrency guard + check tool
**Duration:** ~14 min · **Branch:** `session/2026-06-18-1535-issue-50`

- Added top-level `concurrency:` to `ci.yml`.
- Created `tools/check-workflow-concurrency.mjs` (modeled on
  `check-workflow-timeout.mjs`) and `tools/check-workflow-concurrency.test.mjs`
  (12 node:test cases covering each failure mode).
- Added `check:workflow-concurrency` and `test:workflow-concurrency`
  scripts to `package.json`.

**Why this work, this session:** eleventh per-repo hop in the
concurrency-lock arc. This repo uses its own check-tool pattern
(node:test stdlib, not vitest), and the new tool slots into the
existing trio of workflow checks.

**Open questions / blockers:** none. All three check tools green against
current ci.yml; all node:test files pass.

**Next session:** final hop in portfolio-ops itself (the audit source
of truth).

## 2026-06-22 — Issue #52: filesystem-sandbox — read-only flag fails open on whitespace
**Duration:** ~20 min · **Branch:** `session/2026-06-22-1213-issue-52`

- Found during Phase A (Explore subagent flagged the inconsistency; I judged it a genuine fail-open and reproduced it): `readSandboxConfigFromEnv` lowercased but didn't `.trim()` the `MCP_FS_SANDBOX_READ_ONLY` value, so a whitespace-padded affirmative like `"1 "` (common from a `.env` file or compose env block) didn't match `1`/`true`/`yes` and the server silently ran in WRITE mode despite the operator enabling the read-only safety toggle. The same function already trims the allow-list, so the read-only flag was the lone strict-equality victim.
- Fix: one-line `.trim()` before the comparison.
- 1 new test covering whitespace-padded affirmatives; verified it fails on the pre-fix code. Server suite 49 → 50, tsc + eslint clean. PR #53 ready.

**Why this work, this session:** the repo had no open priority issues; this was a real fail-open on a defense-in-depth control in a security-relevant server, found by reading the config parser. The atomic-rename and SQL-guard layers reviewed clean, so this was the genuine defect.

**Open questions / blockers:** none.

**Next session:** filesystem-sandbox is fully reviewed. If a future session needs work here, the postgres-readonly SQL guard edge cases and github-gists pagination are the remaining surfaces.

---
## 2026-06-26 — Issue #56: trim filename at the payload-key site in updateGistFile
**Duration:** ~15 min · **Branch:** `session/2026-06-26-0003-issue-56`

- `GistsClient.updateGistFile` validated `filename` after trimming (rejecting whitespace-only names) but used the untrimmed value as the PATCH payload's file key — while the sibling `gistId` (and `getGist`) trim consistently in both places. So `filename: "  notes.md  "` passed validation but sent GitHub the key `"  notes.md  "`, targeting a whitespace-named file instead of `notes.md` and silently failing to update the intended file.
- One-line fix: use `args.filename.trim()` as the key, restoring trim-consistency (same class as the #52/#53 read-only-flag trim fix). Added a test asserting a padded filename is captured in the body as the trimmed key; red-green verified. github-gists suite green (36 passed). (Harness note: full vitest shows 8 pre-existing `tools/*.test.mjs` `node --test` files it can't collect — unrelated; 236 vitest tests pass.)

**Why this work, this session:** sixth issue of a multi-issue DAY session. The postgres-readonly sqlGuard issues (#54/#55) remain decision-blocked on JT, so a strict sweep of the *other* cookbook servers surfaced this validate-trimmed/use-untrimmed asymmetry in github-gists.

**Open questions / blockers:** none. (sqlGuard #54/#55 still need JT's severity/scope call.)

**Next session:** github-gists pagination/cursor handling is the remaining un-swept surface in this server if a future session needs work here.

## 2026-06-27 — Issue #58: github-gists loses error text on a real Response (double body read)
**Duration:** ~20 min · **Branch:** `session/2026-06-27-0034-issue-58`

- `reasonFromResponse` read the response body twice — `await res.json()` then, on failure, `await res.text()`. A real WHATWG `Response` body is single-use, so `.json()` consumed the stream and the subsequent `.text()` threw "Body is unusable", which was caught and returned a bare `status N` — discarding the server's error message. Reproduced against a real `Response` (a 502 with a non-JSON body surfaced only as "status 502"). The existing test passed only because the `recordingFetch` fake exposed independently-readable `text()`/`json()`, which real fetch does not.
- Fixed by reading the body once as text, then `JSON.parse`-ing it for GitHub's `message` field and falling back to the same truncated text. Added two regression tests that use a real single-read `Response` (non-JSON body + JSON message paths). Server suite 80 → 82; typecheck + eslint clean.

**Why this work, this session:** ninth issue of a multi-issue DAY run. I dogfooded the non-blocked mcp-server-cookbook servers — filesystem-sandbox path containment and internal-tools-bridge allow-listing verified clean/robust — and found this in github-gists. postgres-readonly #54/#55 remain JT-decision-blocked (D-007) and were left untouched.

**Open questions / blockers:** postgres-readonly #54/#55 still need a JT severity call. Runner-up unfiled: a whitespace-only programmatic token passes `validateGistsConfig` (the env path trims, the programmatic path does not).

**Next session:** the portfolio is saturated — this run closed 9 issues across every repo with actionable code; only the blocked sqlGuard items remain. Future runs likely lower-yield until new trending issues land.

## 2026-06-27 — Issue #60: filesystem-sandbox write path didn't reject a leaf symlink escaping the allow-list
**Duration:** ~25 min · **Branch:** `session/2026-06-27-0358-issue-60`

- `Sandbox.resolve(..., { mustExist: false })` (the `write_file` path) resolved the parent directory's realpath but then naively rejoined the basename (`path.join(parentReal, basename)`), never canonicalizing the leaf. So an *existing* leaf symlink whose target is outside the allow-list slipped through, and `write_file` silently clobbered it (`atomicWriteFile`'s `fs.rename` replaces the link rather than following it — a contract + data-loss bug, not a path-escape). The defined `symlink_outside_allowlist` reason was dead code. This violated the README ("symlinks at any path component pointing outside the allow-list are rejected").
- Fixed by `lstat`-ing the candidate in the write path: an existing leaf symlink is `realpath`-followed so an escaping target fails the containment check, a dangling leaf symlink is rejected, and a non-existent leaf keeps the parent-resolved path (create-new-file unchanged). Rejection uses `outside_allowlist` for consistency with the existing read-path and parent-symlink cases. Added 4 tests (3 resolve-level + 1 `write_file` rejects-not-clobbers). npm test 50 → 54; build, typecheck, eslint clean.
- **Explicitly distinct from the JT-deferred #54/#55** postgres SQL-guard revisits: those were deferred for *unverified* exploitability + an availability tradeoff; this is documented-contract enforcement with a deterministic repro that only tightens and regresses no legitimate write.

**Why this work, this session:** ninth issue of a multi-issue NIGHT run; a security-sensitive but clearly-actionable contract-enforcement fix surfaced by a parallel dogfood agent.

**Open questions / blockers:** none.

**Next session:** the write path now canonicalizes the leaf like the read path; wiring the precise `symlink_outside_allowlist` reason (vs the shared `outside_allowlist`) remains a future precision pass.

## 2026-06-28 — Issue #54: postgres-readonly stripComments ignored string-literal boundaries
**Duration:** ~25 min · **Branch:** `session/2026-06-28-0311-issue-54`

- `stripComments` removed `--` and `/* */` markers without tracking whether they were *inside* a string literal. A marker inside a single-quoted string, double-quoted identifier, or dollar-quoted string was stripped to end-of-line/EOF, deleting whatever followed the orphaned closing quote before the forbidden-keyword scan. Demonstrated a concrete, **syntactically valid** bypass — `SELECT 'a -- b', pg_sleep(1)` returned `ok:true` while Postgres would run `pg_sleep`. This removes the "exploitability unverified" basis on which prior sessions deferred #54.
- Fixed by copying string/identifier literals through verbatim and only recognising comment markers outside them; unterminated literals pass through unchanged (their handling is #55's job). Added 9 regression tests; suite 64 → 73, typecheck/lint/test all clean.
- **Decision-revisit posture:** the fix upholds D-004 (server-side SQL parsing is a deliberate defense-in-depth layer), changes no recorded decision, and is cheap/reversible. PR opened ready for JT review rather than relying on Phase-A auto-merge.

**Why this work, this session:** highest-priority actionable issue in the repo with the most open `priority:high` issues; the demonstrated valid-SQL bypass turned a deferred revisit into a clear, fixable security bug.

**Open questions / blockers:** none for #54. Sibling #55 (unterminated-literal swallow) handled separately this run.

## 2026-06-28 — Issue #55: postgres-readonly stripStringLiterals swallowed unterminated literals
**Duration:** ~20 min · **Branch:** `session/2026-06-28-0314-issue-55`

- `stripStringLiterals` closed an unterminated dollar- or single-quoted literal by blanking the rest of the input to EOF, hiding any forbidden keyword after the opener — `SELECT 1, $x$INSERT INTO users VALUES (1)` and `SELECT 1, $x$DROP TABLE users` both returned `ok:true`.
- Fixed by returning `{ text, unterminated }` and failing closed in `guardQuery` (`reason: "unterminated string literal"`) for dollar/single/double-quoted openers with no closer. Strictly more restrictive — only rejects malformed SQL Postgres rejects anyway. Added 8 tests; suite 64 → 72, typecheck/lint/test clean.
- **Decision-revisit posture:** upholds D-004 and the guard's documented "ambiguous → reject" stance; changes no recorded decision; PR opened ready for JT review.

**Why this work, this session:** sibling to #54 — together PRs #62/#63 close the SQL-guard string-literal hardening pair surfaced by the #73-session dogfood.

## 2026-06-28 — Issue #66: internal-tools-bridge timeout didn't bound wall-clock on a leaked grandchild pipe
**Duration:** ~30 min · **Branch:** `session/2026-06-28-0402-issue-66`

- `runBridged` settled only on `child.on("close")`, which waits for all stdio streams to end. The timeout/cap handlers SIGKILLed the child but never settled the Promise, so a `detached` grandchild inheriting fd 1/2 and surviving the kill held the pipe open and hung the call for its whole lifetime — defeating D-009's timeout+cap wall-clock guarantee (a DoS).
- Fixed with a `settled`-guarded `settle()` helper: timeout and both output-cap handlers reject directly after SIGKILL; `'close'`/`'error'` route through it so the first event wins. Removes the data listeners so a leaked grandchild can't keep accumulating. Strictly safer — only settles sooner. +1 regression test (grandchild outlives timeout → rejects in ~300ms, was ~3s+). Full suite 43 green; lint + typecheck clean.
- Found via the third Phase A dogfood wave (HIGH severity).

**Why this work, this session:** a HIGH-severity DoS that defeated the bridge's core resource-exhaustion guarantee.

## 2026-06-28 — Issue #64: github-gists error reason didn't cap the JSON message branch
**Duration:** ~15 min · **Branch:** `session/2026-06-28-0359-issue-64`

- `reasonFromResponse` returned a JSON error body's `message` verbatim while only the raw-text fallback was length-capped — contradicting its docstring and letting a multi-MB upstream `message` flow into the error, tool result, and logs (the unredacted response chunk D-007 forbids).
- Fixed by consolidating into a single capped path (derive `reason`, then cap once). Strictly safer — only shortens output; short messages and the #58 single-read behavior unchanged. +2 tests; typecheck/lint/84 tests green.
- Found via the third Phase A dogfood wave.

**Why this work, this session:** a real response-size/D-007 gap in a token-bearing API-wrapper server.

**Open questions / blockers:** none.

**Next session:** —

## 2026-06-28 — Issue #68: filesystem-sandbox-py read-only flag failed open on whitespace-padded values
**Duration:** ~20 min · **Branch:** `session/2026-06-28-2335-issue-68`

- `read_sandbox_config_from_env` lowercased `MCP_FS_SANDBOX_READ_ONLY` without stripping, so a whitespace-padded affirmative (`"1 "` from a .env file, `"yes\n"`, `" true"`) matched no token and `read_only` silently fell back to `False` — **failing open to write mode** and disabling the operator's read-only safety toggle (`write_file` gates on the flag). The allowlist parse one line up already stripped each part, and the mirrored TS sibling was explicitly fixed for this in #52 with `.trim().toLowerCase()` — the Python port omitted the strip.
- Fixed with `.strip().lower()` (matching the TS sibling and the adjacent allowlist parse). Added a 5-case parametrized whitespace regression test mirroring the TS #52 test, and bumped the root README per-server test count for `filesystem-sandbox-py` 60 → 65 (the `readme-check` CI counts parametrize cases). Server suite 60 → 65, ruff clean, readme-check exit 0.

**Why this work, this session:** third issue of a multi-issue DAY run. Priority-tier autonomous work was exhausted (llm-eval-harness and chunking clean after heavy fuzzing; rag-production-kit and llm-cost-optimizer already done this run; nextjs has no Python work), so I rotated to non-tier repos. A second dogfood round found agent-orchestration-platform and vector-search-at-scale clean; mcp-server-cookbook surfaced this fail-open parity gap.

**Open questions / blockers:** none.

**Next session:** continue the loop if time remains. Deferred lower-severity note: `max_bytes` `int()` tolerates whitespace/`+-` where the TS `Number(...)` path is stricter — not fail-open, file separately if worth it.

## 2026-06-29 — Issue #70: filesystem-sandbox-py leaf symlink escaped the allow-list on writes
**Duration:** ~26 min · **Branch:** `session/2026-06-29-0337-fs-sandbox-escape`

- Security bug: `Sandbox.resolve(must_exist=False)` (the write path) canonicalized only the parent directory and rejoined the basename without canonicalizing the leaf. A leaf symlink inside an allow-list root pointing outside passed the containment check, so `write_file` followed it and clobbered the outside target — confirmed with a concrete repro (a victim file outside the allow-list was overwritten). The read path (`must_exist=True`) was safe via `realpath`; only writes were exposed.
- Ported the TypeScript sibling's #60 fix: `lstat`/`islink` the leaf, follow it via `realpath` when it's a symlink (so an outside target fails containment), and reject dangling leaf symlinks rather than clobber. Added 3 parity tests and bumped the root README count 65 → 68 (readme-check gate).

**Why this work, this session:** fourth and highest-severity issue of the night run. A parallel audit subagent swept mcp-server-cookbook and surfaced the escape; I independently reproduced it before fixing. The first three night-run issues were doc-contract fixes — this was the first real logic/security bug.

**Open questions / blockers:** none. The TS server was already fixed in #60; this brings the Python port to parity.

**Next session:** Python and TS sandbox ports are now behaviorally parity-tested on the write-path leaf-symlink case.

## 2026-06-29 — Issue #72: filesystem-sandbox-py `..`-basename sandbox escape (TS-parity gap)
**Duration:** ~25 min · **Branch:** `session/2026-06-29-2347-issue-72`

- `Sandbox.resolve(must_exist=False)` (`sandbox.py:146`) joined the leaf basename onto the realpath'd parent with `os.path.join`, which — unlike Node's `path.join` in the TS sibling — does **not** collapse `..`. A basename of `..` left a literal `<parent_real>/..` that the lexical `_under_root` `startswith` check accepted, even though its real target is the parent of the root, outside the allow-list. `resolve()` then returned a `SandboxedPath` for an out-of-allow-list path and `write_file` attempted IO, leaking a raw `[Errno 21] Is a directory` instead of the structured `sandbox_escape (outside_allowlist)` — violating the documented "traversal surfaces as `SandboxEscape` before any IO" invariant. (Blast radius bounded: a `..` basename targets a directory, so `open(...,'wb')` fails rather than clobbering a file — but the containment + structured-error contracts are both broken.)
- Reproduced firsthand, then fixed with `os.path.normpath` around the join (mirrors Node `path.join`). This *complements* the realpath dereferencing required by D-006 — the parent is still realpath'd and symlink leaves still followed via realpath; normpath only collapses the lexical `..`-in-the-leaf. Verified the escape is now rejected and every legit/inside case still resolves. Regression test confirmed failing pre-fix; suite 68 → 69; bumped the README test-count (readme-check CI) 68 → 69; ruff + readme-check green.

**Why this work, this session:** fourth substantive issue of a multi-issue DAY run (after #122/#102/#77). Priority tier exhausted, so rotated to non-tier `mcp-server-cookbook`; a dogfood hunter surfaced this security-relevant containment gap, verified firsthand before acting.

**Open questions / blockers:** none.

**Next session:** continue the loop; this run's dogfood sweep also surfaced an `ai-app-integration-tests` null-body-status (204/205/304) recorder/replayer crash, a candidate for the next iteration/session.

## 2026-07-01 — Issue #74: two write-smuggling bypasses of the postgres-readonly SQL guard
**Duration:** ~30 min · **Branch:** `session/2026-07-01-1515-issue-74`

- The `postgres-readonly` SQL guard is the layer-(b) defense that must refuse to *attempt* a write even when the DB role is already read-only. Two independent blind spots in its keyword scan let a write through, both reproduced firsthand against the built code before fixing: (1) `SELECT ... INTO newtbl` — equivalent to `CREATE TABLE AS`, a DDL write — passed because the leading keyword is `SELECT` and `INTO` wasn't forbidden; (2) `stripComments` deleted a comment entirely instead of replacing it with whitespace, so `INSERT/**/INTO` (valid SQL == `INSERT INTO`) merged into `INSERTINTO` and the whole-word forbidden-keyword scan missed it — smuggling a data-modifying CTE or `FOR/**/UPDATE` row lock past the guard.
- Fixed by adding `INTO` to the forbidden list and making `stripComments` emit a single space (matching Postgres tokenization — a comment separates tokens but never splits one). Both are strictly-more-strict; legitimate reads (line/block comments as separators, string literals containing write keywords) still pass. +6 lock tests; postgres suite 81 → 87, README count 67 → 73, lint/typecheck/build clean.

**Why this work, this session:** `mcp-server-cookbook` was the stalest repo (36h) and earliest in the build sequence among the two at that floor, with zero open issues — so a dogfood hunter sweep drove the work. Bypass 1 came from a hunter subagent; bypass 2 from my own review of `stripComments`. The other two servers hunted (github-gists, internal-tools-bridge) both came back NO_BUG after thorough probing, confirming deep saturation.

**Open questions / blockers:** none — ready for review.

**Next session:** continue the loop. A lead noted in prior memory: an `ai-app-integration-tests` null-body-status (204/205/304) recorder/replayer crash candidate.

## 2026-07-02 — Issue #76: splitStatements used backslash quote-escaping, bypassing the multi-statement guard
**Duration:** ~30 min · **Branch:** `session/2026-07-02-0331-issue-76`

- `postgres-readonly`'s `splitStatements` decided whether a quote closed a string literal with a backslash check (`sql[i-1] !== "\\"`). PostgreSQL under `standard_conforming_strings` (the default) treats backslash as literal and escapes quotes by doubling (`''`), so a string ending in a backslash (`'a\'`) kept the scanner "inside" the string, swallowed the following `;`, and a genuine two-statement input parsed as one — silently bypassing the `statements.length > 1` guard. The sibling scanners `stripComments` and `stripStringLiterals` already used the correct quote-doubling logic; `splitStatements` was the lone inconsistent one.
- Rewrote both quote branches to consume a `''`/`""` pair as an escaped quote and toggle on a lone quote. Reproduced firsthand (char-code-built inputs to avoid escaping confusion). Impact is bounded by defense-in-depth (D-004): a **write** in the smuggled statement is still caught by the keyword scan (verified) — the residual is smuggling a second read-only statement past a stated control. +4 tests; inverse safety net confirmed the two bypass tests fail pre-fix. sqlGuard 61→65, full server suite 91 green, typecheck/lint/readme-check clean, README count 73→77.

**Why this work, this session:** second shipped issue of the NIGHT run. Surfaced by a Phase-A parallel dogfood hunt over the least-recently-worked repos; verified firsthand before filing #76. Extends the #74 guard-hardening arc.

**Open questions / blockers:** none — PR ready for review.

**Next session:** continue the loop.

## 2026-07-02 — Issue #78: check-readme.mjs test-counter double-counts `it(`/`test(` inside a description string
**Duration:** ~25 min · **Branch:** `session/2026-07-02-2332-mcp-readme-counter`

- `countTestsInFile` (the JS/TS path in `tools/check-readme.mjs`) applied the `it(`/`test(` count regex to raw line text. The boundary class `[\s;\{(]` includes a space and `(`, so an `it(`/`test(` inside a test's *description string* (e.g. `it("wraps it() call", ...)`) satisfied the boundary and matched a second time — one `it(...)` block counted as **2**. This is the counter the `readme-check` CI job enforces against the root README's per-server counts, so a test named this way would fail `readme-check` with spurious drift. Latent today: the live counts (77/54/63/33/69) are correct because no current test is phrased this way. Reproduced firsthand (pre-fix: `it("wraps it() call", ...)` → 2; two real tests with embedded parens → 4).
- **Fix:** added an exported `stripStringLiterals(line)` helper (single/double/backtick, `\`-escape aware; unterminated → strip to EOL), mirroring `topLevelCommasInList`'s quote-skipping and the sibling `sqlGuard.ts::stripStringLiterals` (#76). Apply it before the count regex, then drop trailing `//` comments — real `//` inside a string (URL) is stripped first, so this also subsumes the old whole-line-comment skip. The real checker still exits 0 with counts unchanged (5/5/5), so no legitimate count moved; `tools/` is not a server dir so no README count bump is needed. Tool self-test 26 → 29, all green.

**Why this work, this session:** second issue of a DAY run. After shipping llm-cost-optimizer #120, the priority tier was exhausted of actionable unblocked work, so per D-009 I rotated to non-tier repos and ran three parallel dogfood hunts (ai-app-integration-tests, embedding-model-shootout — both clean; mcp-server-cookbook surfaced this). Verified firsthand before filing per the saturation guidance.

**Note:** filed a separate priority:low issue for a sibling latent false-positive — `check-claude-desktop-config.mjs`'s fenced-block regex misses CRLF-line-ending READMEs — rather than bundling it here.

**Open questions / blockers:** none — ready for review.

**Next session:** continue the loop.

## 2026-07-03 — Issue #79: check-claude-desktop-config.mjs fenced-block regex was CRLF-intolerant
**Duration:** ~20 min · **Branch:** `session/2026-07-03-0310-issue-79`

- `fencedJsonBlocks` (tools/check-claude-desktop-config.mjs) required a bare `\n` after the opening fence and before the closing fence. A README with CRLF line endings (Windows author, or a `core.autocrlf=true` checkout) has `\r\n`, so **zero** JSON blocks matched and the checker falsely reported the server was missing its `claude_desktop_config.json` snippet (exit 1, CI fail) even when present. Reproduced firsthand: LF → 1 block, CRLF → 0.
- **Fix:** the regex is now `/```jsonc?[ \t]*\r?\n([\s\S]*?)\r?\n```/g` — CRLF-tolerant on both fences, plus optional trailing horizontal whitespace after the `json`/`jsonc` tag, bounded to `[ \t]*` so it can't spill into another language tag (` ```jsonx ` is still rejected). +4 regression tests (CRLF parses like its LF twin; trailing-whitespace tolerated; no over-broaden; `scanServerReadme` passes on a CRLF README). Node test suite 8 → 12, all green; real checker still exits 0 on the 5 LF server READMEs; readme-check still 5/5/5 (tools/ is not a server dir, so no count bump).

**Why this work, this session:** first issue of a NIGHT run. #79 was the only concrete, autonomous, unblocked issue left in the portfolio — every other open issue is either a JT-blocked `decision-revisit` (llm-cost #97, vector-search #71) or an operator-visual-verification demo (nextjs #16, ai-app-integration-tests #16). It was filed by the prior DAY run as a verified sibling of #78; I reproduced it firsthand before fixing.

**Open questions / blockers:** none — ready for review.

**Next session:** continue the loop. Portfolio is deeply saturated; the remaining defects live in peripheral tooling and the two decision-revisits need JT's call.

## 2026-07-04 — Issue #82: architecture-doc tool-name resolution lock (TS side of portfolio-ops #55)
**Duration:** ~40 min · **Branch:** `session/2026-07-04-0319-issue-82` · **PR:** #83

- `tools/check-architecture-doc.mjs` locked server-dir refs/coverage, stale phrases, active decisions, and shipped-issue coverage — but never checked that the MCP tool names the doc claims each server exposes actually exist. Added a 6th invariant. This doc's "symbols" are snake_case tool names (not the camelCase identifiers the Python/nextjs resolvers target), so the adaptation reads tool names from the doc's own `N tools (…)` declaration syntax and resolves each against the tools registered as `name: "…"` (TS) / `"name": "…"` (Python) in the servers' `server.<ext>` entry points. Scoping ground truth to entry points was load-bearing: a full source scan returned 98 incidental `name:` strings (shell-binary allow-lists, crypto constants, pytest markers), while the entry-point scope gives exactly the 9 real tools. Inverse-drift + live-resolution tests guard against a vacuously-green resolver; also negative-controlled by renaming a doc tool and watching the checker exit 1.
- All eight doc-claimed tools resolve — no live drift, so this is a preventive lock like the Python siblings. Checker exits 0; full `node --test tools/*.test.mjs` 130 passed.

**Why this work, this session:** second issue of the NIGHT loop. Portfolio has zero `priority:high` issues; the only actionable, non-blocked backlog is portfolio-ops #55's TS-side propagation (three repos). Worked in build-sequence order after nextjs #76 — mcp-server-cookbook is #10, before ai-app-integration-tests (#12).

**Open questions / blockers:** none — ready for review. Genuinely a per-repo adaptation (tool-name, not CamelCase), as #55 anticipated.

**Next session:** last #55 TS gap repo — `ai-app-integration-tests` (TS vitest). Inspect its architecture-doc citation style first; likely another per-repo adaptation.

## 2026-07-05 — Issue #84: atomic write_file in filesystem-sandbox-py (TS parity) (~20 min)

**What got done.** The Python parity server's `write_file` wrote non-atomically — `open(sp.resolved, "wb")` truncates the destination immediately, so a mid-write crash (SIGINT from a Claude Desktop quit, SIGTERM, OOM, disk-full) left it zero-length/partial, and on a rewrite the prior content was already gone. Added `filesystem_sandbox/atomic_write.py::atomic_write_bytes` — the bytes-variant mirror of the TS `atomic_write.ts` and the portfolio's Python `atomic_write_text` helpers (#39/#42/#44/#48): sibling temp file in the destination's parent dir, `flush` + `os.fsync`, then `os.replace`, unlinking the temp on any failure. `write_file` routes through it; successful-write behavior unchanged (byte cap still enforced first). Two tests: a successful write leaves no `.tmp` debris, and a simulated crash at `os.replace` leaves the original file's complete content intact with no debris. Bumped the root README test-count 69→71 (`+ atomic-write`). Full pytest green (71), ruff clean, check-readme / architecture-doc / config-snippet checks all green.

**Why prioritized.** Fourth issue of the night run, from a parallel dogfood bug-hunt across the not-yet-saturated repos. Verified it's a genuine parity gap, not gold-plating: the TS twin has a dedicated atomic-write module referencing five sibling Python repos, and the Python sandbox README claims it "pins every invariant the TS suite pins" and is "byte-identical modulo a tool-id rename". The new module isn't exported from `__init__`, so the public-surface snapshot test is unaffected.

**Open questions / blockers.** None — ready for review.

## 2026-07-06 — Issue #86: describe_schema type-name resolution (~40 min)

**What got done.** `describe_schema` (postgres-readonly) reported `USER-DEFINED` for the sample-db's `orders.status` enum column instead of `order_status`. Root cause: Postgres's `information_schema.columns.data_type` is the literal string `USER-DEFINED` for every user-defined type (enum/domain/composite) and `ARRAY` for arrays — the real type name lives only in `udt_name`, which the columns query never selected. Since `sample-db/init.sql` deliberately uses an `order_status` enum, the very first `describe_schema` call against the sample DB showed the wrong type. Fix: added `udt_name` to the query and a pure `formatColumnType(dataType, udtName)` helper — prefer `udt_name` for `USER-DEFINED`, render `ARRAY` as `<element>[]` (stripping pg's leading `_`), pass built-in scalar `data_type` through unchanged. Reproduced both the bug and the fix end-to-end against an ephemeral Postgres 16 loaded with the real `sample-db/init.sql` (`status: USER-DEFINED` → `status: order_status`, built-ins and the view unchanged). Six hermetic unit tests, full suite green (97), `tsc`/eslint clean, README test count bumped 77→83.

**Why prioritized.** First (and only real) issue of the NIGHT loop. The portfolio is deeply saturated — 11 fresh-lens dogfood hunts across all 12 code repos this run, every other one empty or a false positive. This was the one genuine, reproducible, reachable-in-the-shipped-example bug, surfaced by the mcp postgres schema-introspection lens.

**Open questions / blockers.** None — ready for review.

**Next session:** portfolio remains saturated; the nextjs partial-json "number-truncation" finding is a verified FALSE POSITIVE (surfacing a valid trailing number in an open array is intended, tested at partial-json.test.ts line 63) — do not re-file. All open issues are JT-gated decision-revisits (lco #97/#124, vsas #71) or headless-unfriendly demo captures.

## 2026-07-06 — Issue #88: filesystem-sandbox-py MCP adapter dropped isError (~30 min)

**What got done.** The Python parity server's MCP adapter reported `isError: false` for every tool outcome: `_dispatch_tool` returned `(text, is_error)`, but `_call_tool` discarded `is_error` and returned a bare content list, so a client keying off the standard MCP flag saw *success* for sandbox escapes, read-only refusals, oversize/binary reads, and unknown tools — breaking the documented byte-identical parity with the TS sibling (which flags every refusal). Added `_wrap_dispatch_result` to carry the decision into a `CallToolResult` (returned verbatim by the low-level SDK); `_call_tool` uses it. Verified end-to-end over a real MCP stdio round-trip: escapes/refusals/unknown-tool now return `isError:true`, a valid in-sandbox read/list returns `isError:false`. Added `tests/test_server_iserror.py` (dep-free dispatch test + two wrapper tests that skip without the `[server]` extra); pytest 74, ruff clean, README count 71→74.

**Why prioritized.** Fourth real bug of the NIGHT loop, from the wave-5 live-run lens (drove both servers over stdio — the same lens as mcp #86). Also surfaced a CI gap: `filesystem-sandbox-py` has no job in `ci.yml`, so its pytest never runs in CI (filed as a separate low-priority follow-up).

**Open questions / blockers.** None — ready for review.

**Next session:** the internal-tools-bridge README fresh-clone numbers finding (also wave 5) is next, worked serially after #89 merges (both touch the root README).

## 2026-07-06 — Issue #91: internal-tools-bridge README fabricated repo_stats numbers (~30 min)

**What got done.** The `repo_stats` "End-to-end example" published `total_files: 14`, `.ts: 5`, and a `"<none>": 3` bucket for a fresh clone of the server — but there are zero extensionless tracked files, so `<none>: 3` was fabricated (a §10 violation) and the other counts were stale (`total_bytes` off ~7×). Reproduced firsthand via `git archive HEAD` → `repo-stats` and via `git ls-files`: the real fresh clone is 14 files (with the new lock test), `.ts: 8`, no `<none>`. Corrected the documented numbers and added `test/repo-stats-readme.test.ts`, which asserts the documented `total_files` + `by_ext` match the tracked file set (content-insensitive fields, so the lock is stable; `total_bytes` is a snapshot, not asserted). Bumped the root README count 33→35 and corrected the server README's own tally 42→45. `npm test` 45 passed, lint/typecheck clean.

**Why prioritized.** Fifth real find of the NIGHT loop, from the wave-5 live-run lens (ran the shipped example against a real fresh clone). Static hunts had all gone empty; running the documented examples/artifacts is what kept yielding.

**Open questions / blockers.** None — ready for review.

**Next session:** the "run the shipped example / regenerate the committed artifact and diff" lens is exhausted across the portfolio for now (this run swept all 12 code repos; healthy repos have regenerate-from-source locks, the weak ones — chunking, this one — got fixed + locked). Remaining open items are JT-gated (vsas #71/#78, lco #97) or the low-pri CI-gap #90.

## 2026-07-06 — Issue #90: CI gap for the Python parity server
**Duration:** ~20 min · **Branch:** `session/2026-07-06-1507-issue-90`

- The Python parity server (`servers/filesystem-sandbox-py`) had no job in `ci.yml` — only the four TS servers ran pytest/lint gates. `readme-check` counted its `def test_` for the test-count claim, but nothing actually exercised the Python server's behavior in CI, so a regression like the `isError` parity break in #88 could land green.
- Added a `filesystem-sandbox-py` job mirroring the TS jobs: `setup-python` on a 3.11/3.12 matrix (matches `requires-python >=3.11`), `pip install -e '.[server,dev]'`, `ruff check`, `ruff format --check`, `pytest`. The `[server]` extra pulls the MCP SDK so the `isError`/round-trip tests run fully rather than skipping.
- Verified locally (ruff clean, 74 tests pass) and confirmed all 12 CI jobs green on GitHub including both new matrix legs before merging.

**Why this work, this session:** #90 was the only directly-actionable, non-gated, non-demo issue open across the 12-repo portfolio; it closes a real CI-enforcement gap flagged during the #88 parity fix.

**Open questions / blockers:** none.

**Next session:** Remaining open issues are all JT-gated decision-revisits (lco #97/D-013 draft #124, vsas #71/#78) or headless-unfriendly demo GIF captures. Portfolio remains saturated.

## 2026-07-08 — Issue #94: postgres-readonly guard bypass (write-smuggling)
**Duration:** ~30 min · **Branch:** `session/2026-07-08-0317-issue-94`

- The `postgres-readonly` SQL guard is a whole-word denylist, and it omitted a whole class of side-effecting functions that PostgreSQL does **not** gate under `default_transaction_read_only` — so they slipped past **both** the guard and the `db.ts` session backstop. The sharpest case needs no extension and no elevated role: Postgres exempts sequence functions from read-only transactions, so `SELECT setval('seq', 1, false)` persistently rewrites a live sequence on any read-only role with sequence USAGE. Also reproduced: server-file I/O (`pg_read_file`/`pg_ls_dir`/`pg_stat_file`/`lo_export`), `dblink_connect`/`dblink_send_query` (which the whole-word `DBLINK` entry missed), and `pg_advisory*` session locks.
- Fixed by extending the denylist: exact keywords (`NEXTVAL`/`SETVAL`/`CURRVAL`/`PG_READ_FILE`/`PG_READ_BINARY_FILE`/`PG_STAT_FILE`) plus a new `FORBIDDEN_FUNCTION_PREFIXES` mechanism (`DBLINK`, `LO_`, `PG_ADVISORY`, `PG_TRY_ADVISORY`, `PG_LS_`) that matches a function-name prefix at a word boundary so every family variant is caught. This completes the existing denylist design (D-004) rather than redesigning it; converting to a read-only-function allowlist would be a larger decision and was deferred.
- 23 new guard tests pin every reproduced bypass as blocked, plus controls that legit reads with lookalike identifiers (`low_stock`, `setup_id`, `pg_typeof`) still pass. All green (120 runtime tests, eslint/tsc clean, readme-check + its own 29 unit tests green). Root README test-count bumped 83 → 106.

**Why this work, this session:** static issue queue is globally exhausted; this NIGHT run's fresh-lens dogfood hunts (6 parallel) surfaced this as one of two real hits. Every bypass was reproduced firsthand against the compiled guard before and after the fix.

**Open questions / blockers:** none — ready for review.

**Next session:** the "read-only-guard completeness — denylist vs. what the txn read-only backstop actually gates" lens is now swept on `postgres-readonly`; the other three TS servers have no SQL-guard surface, so don't re-sweep there. Gotcha for this repo: `check-readme.mjs` only counts `it(`/`test(` call sites and can't expand multi-line `it.each` arrays that contain `)` — use plain `it()` here.

## 2026-07-08 — Issue #96: filesystem-sandbox atomic-write temp name overflows NAME_MAX
**Duration:** ~25 min · **Branch:** `session/2026-07-08-0404-issue-96`

- `atomicWriteFile` built its temp name as `.<base>.<pid>.<12hex>.tmp`, prepending the full target basename. For a target whose basename is near the 255-byte NAME_MAX limit — a name the filesystem itself accepts — the temp name overflowed and the write failed `ENAMETOOLONG`, even though a plain `fs.writeFile` of the same target succeeds. The `write_file` MCP tool takes a **client-supplied** path, so the spurious failure is reachable, and it contradicts the helper's drop-in-atomic-write contract. Reproduced firsthand (255-char basename: plain write OK, atomic write ENAMETOOLONG).
- Fixed by capping the basename's contribution to the temp name at a 200-byte budget (trimmed on a char boundary); the random token + pid + `O_EXCL` already guarantee uniqueness, so truncating the cosmetic basename prefix is safe. Added a 255-char-basename test (fails pre-fix) + a short-basename regression guard. Root README filesystem-sandbox count 54 → 56.

**Why this work, this session:** the NIGHT run's wave-5 orthogonal sweep (atomicity / display-precision / config-precedence / backend-SSE-framing — lenses not touched earlier this run) surfaced it; the other three came back empty. Low severity, but a real client-reachable robustness bug in a security-adjacent server with a clean fix.

**Open questions / blockers:** none — ready for review. Note: this PR and the #94 PR (postgres-readonly guard) both touch the root README test-count block + MEMORY, so they're sibling PRs — next Phase A should merge one then rebase the other.

**Next session:** the Python sibling (`rag io_utils.py`, operator-controlled path, far less reachable) is filed as rag#128 priority:low and deferred; leh/lco/prs helpers share the shape but are all operator-controlled. Parent-dir fsync (crash durability) is a separate decision-revisit candidate, not filed.

## 2026-07-08 (day) — Issue #98: filesystem-sandbox TS↔Python MAX_BYTES parse-parity
**Duration:** ~40 min · **Branch:** `session/2026-07-08-1919-issue-98`

- The filesystem-sandbox server ships two "parity" ports — TS (`Number()`) and Python (`int()`, whose docstring says it "Mirrors" the TS config). They parsed `MCP_FS_SANDBOX_MAX_BYTES` with **different string grammars**, so the same `.env`/docker-compose value was accepted by one port and rejected by the other, in **both** directions: TS accepted `1e6`/`0x10`/`0o17`/`0b10` (which `int()` rejects) while Python accepted `1_000_000` (underscore digit groups, which `Number()` rejects). Reproduced firsthand on clean `main`. An operator migrating between the ports hit a hard startup failure; the silent-accept cases (`0x10` → 16 bytes on TS only) are worse — the "same" config yields two different byte caps. Neither test suite covered any divergent input, so CI was blind.
- Fixed by gating both loaders on the same explicit `/^[+-]?\d+$/` grammar (plain base-10 integer, optional surrounding whitespace, optional leading sign) before parsing, keeping the existing `<= 0` and error-message contract. Verified firsthand that both ports now accept/reject an identical set. Added 2 TS + 2 Python parity-fixture tests; bumped root README counts (fs-sandbox 56→58, fs-sandbox-py 74→83); `readme-check` and full CI-equiv green. Not a D-NNN — this restores the documented parity contract, a bug fix in the spirit of the #52 whitespace-trim parity fix.

**Why this work, this session:** the static `priority:high` queue is globally exhausted, so work came from fresh-lens dogfood hunts. This DAY run's wave-2 config/env-precedence hunt found it — the same lens family that came back empty on *atomicity* in the night wave-5 sweep still had untouched depth on the **TS-vs-Python parity** axis.

**Open questions / blockers:** none — ready for review.

**Next session:** the "TS-vs-Python parity-port env-var parse-grammar divergence" lens is now swept on fs-sandbox's `MAX_BYTES` (its `READ_ONLY` and `ALLOWLIST` knobs are already parity). fs-sandbox is the only dual-port server — github-gists and internal-tools-bridge have no Python port — so this specific lens is exhausted repo-wide. Checker gotcha for next time: `check-readme.mjs`'s parametrize counter counts top-level commas but does **not** skip nested `()` — parametrize on a single value, not `(value, want)` tuples, or the count overshoots.

---

## 2026-07-09 — Issue #100: filesystem-sandbox-py NAME_MAX temp-name overflow (Python twin of #96)
**Duration:** ~30 min · **Branch:** `session/2026-07-09-0350-issue-100` · **PR:** #101

- `atomic_write_bytes` built the temp file with `prefix=f".{target.name}."` and no cap, so `NamedTemporaryFile`'s appended random token + `.tmp` overflowed NAME_MAX (255) whenever the target basename was near NAME_MAX — a name a plain `open(...,"wb")` accepts then failed ENAMETOOLONG (errno 63) through the atomic helper, reachable via the `write_file` MCP tool. The Python twin of #96, which fixed the TS side via `capBaseForTemp` / `MAX_TEMP_BASE_BYTES=200`; the Python port never got the cap.
- Fix: added `MAX_TEMP_BASE_BYTES=200` + `_cap_base_for_temp` (multibyte-safe UTF-8 byte-budget trim) mirroring the TS helper, applied to the temp prefix. Added `tests/test_atomic_write.py` (NAME_MAX round-trip + no `.tmp` leftover + cap unit tests) and bumped the root README `filesystem-sandbox-py` count 83→87 (readme-check enforces it).
- Reproduced firsthand on clean main; after the fix the 255-char-basename write round-trips with no leftovers. `check-readme.mjs` green, pytest 87 passed, ruff clean.

**Why this work, this session:** Static queue globally exhausted. Found by a parallel dogfood agent (run-the-`write_file` lens), verified firsthand before shipping. The atomic-write basename-cap parity is tracked as a class — the two client-reachable ones (TS #96 and this Python twin #100) are now both fixed; the sibling helpers in leh/lco/prs/rag take operator-controlled paths and are far less reachable — don't churn-PR them.

**Open questions / blockers:** none.

**Next session:** fs-sandbox is the only dual-port server; the TS↔Python parity lens is now swept for both env-var grammar (#98) and atomic-write basename (#100). Heuristic transfers to any future dual-port surface.

## 2026-07-10 — Issue #102: postgres-readonly isError-contract parity (~30 min, night)

**What got done.** `postgres-readonly` was the only one of the four TS servers whose `tools/call` handler had no `try/catch` (the three siblings each wrap their switch in `catch (err) → isError: true`). `withClient` runs `validateDbConfig`/`connect`/the two `SET` statements outside its own `try/finally`, so a connection failure (DB down, wrong `DATABASE_URL`, network/TLS error) — or a mid-query error in `describe_schema` — threw out of the handler and the SDK converted the rejected promise into a JSON-RPC `error { code: InternalError }` instead of the documented `isError: true` result. Verified firsthand: all three tools throw `ECONNREFUSED` on an unreachable DB. This is the same isError-contract-completeness class fixed for the Python filesystem-sandbox adapter in #88/#89, never ported here; it also contradicts `docs/architecture.md`.

Extracted the dispatch switch into a side-effect-free `src/handler.ts` (`dispatchCallTool` + `errorMessage` helper) wrapped in one `try/catch`, mirroring the siblings, and wired `server.ts` to it. `server.ts` runs `main()` on import (per its public-surface test comment, deliberately not smoke-imported), so the extracted module is what makes the fix hermetically testable — unlike the siblings, whose handler catch is untested. Added 6 handler tests exercising the isError path through an unreachable loopback DB. Bumped the README postgres-readonly count 106 → 110; `npm test` (126), eslint, tsc, and readme-check all green.

**Why prioritized.** Static priority:high queue globally exhausted; found via the sibling-incomplete-fix meta-lens. The four TS servers now all carry the handler isError catch — this parity axis is exhausted.

**Open questions / blockers.** None — PR ready for review.

## 2026-07-10 — Issue #104: postgres-readonly guard blocks side-effecting admin functions (~28 min, night)

**What got done.** The `postgres-readonly` SELECT-only guard allowed a set of side-effecting / admin functions that are exempt from `default_transaction_read_only`, so the `db.ts` session backstop doesn't catch them either — the guard is their sole defense and it under-blocked. 12 functions were reachable via `run_select` with a single plain statement (verified firsthand against `guardQuery`): `set_config` (flips the read-only GUC itself — the function-form twin of the blocked `SET`/`RESET` keywords, which whole-word `SET` can't match because `_` is a word char), `pg_switch_wal`, `pg_logical_emit_message`, `pg_drop_replication_slot`, `pg_create_{restore_point,logical/physical_replication_slot}`, `pg_stat_reset*`, `pg_stat_statements_reset`, and `pg_replication_origin_{create,drop}`. This is the same class #94 partially closed.

Extended the denylist: whole-word keywords `SET_CONFIG`, `PG_SWITCH_WAL`, `PG_LOGICAL_EMIT_MESSAGE`, `PG_STAT_STATEMENTS_RESET`; function-family prefixes `PG_DROP_`, `PG_CREATE_`, `PG_STAT_RESET`, `PG_REPLICATION_ORIGIN`. Prefix breadth is aligned with the guard's documented over-block stance; the read-only `pg_stat_get_*` / `pg_current_wal_*` / `pg_show_replication_origin_status` / `current_setting` readers are unaffected (regression-locked). 16 guard tests (12 new rejections + 4 still-allow), README count 110 → 126 (readme-check). Build/typecheck/eslint + full suite (142) green.

**Why prioritized.** Static priority:high queue globally exhausted; found via the sibling-incomplete-fix / read-only-guard-completeness lens. Security-relevant (a read-only-contract bypass, including one that can flip the read-only setting).

**Open questions / blockers.** None — PR ready for review.

## 2026-07-10 — Issue #106: block adminpack pg_file_* mutation family in the read-only guard (~25 min, night)

**What got done.** The postgres-readonly SQL guard blocked the server-file READ family (`pg_read_file`, `pg_read_binary_file`, `pg_stat_file`) and the large-object file-WRITE `lo_export` (#94), but never added the parallel **adminpack server-file MUTATION family** — `pg_file_write` / `pg_file_unlink` / `pg_file_rename` / `pg_file_sync`, which write/delete/rename/fsync files on the database host. Like `lo_export`/`pg_read_file` these are C functions doing filesystem I/O, exempt from `default_transaction_read_only`, so the `db.ts` session backstop can't gate them and the guard is the sole defense. All four (and the schema-qualified `adminpack.pg_file_unlink`) confirmed `ALLOW` against the real `guardQuery` before the fix.

Also blocked `pg_signal_backend` (the generic PARENT of the already-blocked `pg_terminate_backend`/`pg_cancel_backend` children — blocking the children but not the parent was itself a sibling gap) and the cluster/replication state functions `pg_promote`, `pg_wal_replay_pause`, `pg_wal_replay_resume`.

Fix: added `PG_FILE_` to `FORBIDDEN_FUNCTION_PREFIXES` and the four admin names to `FORBIDDEN_KEYWORDS_ANYWHERE`. 9 tests (each blocked; `pg_filenode_relation` read still allowed, proving the `PG_FILE_` underscore prefix doesn't over-block). README test-count 126 → 135. Full suite (151) + eslint green. Verified firsthand via `tsx` against `guardQuery` before/after.

**Why prioritized.** Static priority:high queue globally exhausted; found via a sibling-incomplete-fix hunt on the just-merged #105 guard surface, then reproduced firsthand.

**Open questions / blockers.** None — PR ready for review. Deferred lower-confidence admin fns (`pg_rotate_logfile`, `pg_backup_start/stop`, replication-slot advance) — not filed, kept the PR to the clear-cut set.

## 2026-07-10 — Issue #108: block replication-slot advance/consume verbs in the read-only guard (~20 min, night)

**What got done.** The `postgres-readonly` SQL guard blocked the *create* (`PG_CREATE_`), *drop* (`PG_DROP_`), and *origin* (`PG_REPLICATION_ORIGIN`) operations of the replication-slot lifecycle but left the **advance/consume** verbs open, so a read-only client could permanently mutate replication state via `run_select`: `pg_replication_slot_advance` (discards WAL a consumer still needs) and `pg_logical_slot_get_changes` / `_get_binary_changes` (the consuming decode variants that advance the slot's confirmed position, unlike the read-only `_peek_changes` twins). These are exempt from `default_transaction_read_only`, so — as the guard header states for the already-blocked siblings — the guard is their sole defense. This is the exposed sibling of #106's create/drop/origin pass.

Added `PG_REPLICATION_SLOT_ADVANCE` and `PG_LOGICAL_SLOT_GET_` to `FORBIDDEN_FUNCTION_PREFIXES`. The `_ADVANCE` prefix is specific enough to leave the read-only `pg_replication_slots` *view* allowed (trailing `s`, no `_ADVANCE`); the `GET_` prefix covers both `get_changes`/`get_binary_changes` and deliberately does NOT catch `_PEEK_`. Five guard tests (3 block, 2 allow); README test-count bumped 135→140. Verified firsthand via `tsx`: before the fix all three ALLOW, after all three BLOCK, with peek + view staying ALLOW.

**Gotcha.** `prettier --write` reformats the whole file, touching unrelated pre-existing lines — the repo is not prettier-clean under the local version, and CI gates only on eslint (`npm run lint`), not prettier. Reverted the prettier pass and kept only the logical edits in the existing manual style.

**Why prioritized.** Static priority:high queue globally exhausted; found via the sibling-incomplete-fix meta-lens (read-only guard denylist completeness). The replication-slot lifecycle guard is now complete: create/drop/origin/advance/consume all blocked, read-only peek/view allowed.

**Open questions / blockers.** None — PR ready for review.

## 2026-07-10 — Issue #110: block state-mutating admin/index-maintenance functions (~20 min, night)

**What got done.** Beyond the replication-slot family (#108), the `postgres-readonly` read-only SQL guard still allowed a cluster of state-mutating admin / index-maintenance functions via `run_select`: `pg_import_system_collations` (writes rows into the `pg_collation` catalog), `brin_summarize_new_values`/`brin_summarize_range`/`brin_desummarize_range` (mutate BRIN index storage), `gin_clean_pending_list` (flushes the GIN pending list into the index), and `pg_prewarm` (forces pages into the buffer cache — an I/O side effect in the same class as the already-blocked `pg_sleep`).

Added `PG_IMPORT_`, `BRIN_SUMMARIZE`, `BRIN_DESUMMARIZE`, `GIN_CLEAN_PENDING_LIST`, `PG_PREWARM` to `FORBIDDEN_FUNCTION_PREFIXES`. The prefixes are deliberately specific so they don't over-block the read-only `pageinspect` siblings (`brin_page_items`, `brin_metapage_info`, `gin_metapage_info`, `gin_leafpage_items`) or stat views — a bare `BRIN_`/`GIN_` prefix would have. 8 guard tests (6 block, 2 allow-regression); README count 135→143. Verified firsthand via `tsx`: all 7 mutators ALLOW before / BLOCK after, all 6 read-only siblings stay ALLOW.

**Why prioritized.** Found via the *second-order* sibling hunt on this run's own shipped #108 (the mcp secondary finding), then verified firsthand. Fourth denylist-completeness hit in the #94/#104/#106/#108 family. Sibling PR of #108 — both touch `sqlGuard.ts`/README/tests, so a next-Phase-A serial merge (merge #108 → 140, then rebase #110 → reconcile count, re-add the 5 prefixes after the slot prefixes) is needed.

**Open questions / blockers.** None — PR ready for review.

## 2026-07-12 — Issue #112: block XID-assigning txid_current/pg_current_xact_id (~18 min, night)

**What got done.** The `postgres-readonly` SQL guard's `FORBIDDEN_KEYWORDS_ANYWHERE` denylist missed the XID-assigning transaction functions `txid_current()` and its Postgres-13+ alias `pg_current_xact_id()` — both were **allowed** by `guardQuery`. Calling either forces the current (read-only) transaction to be assigned a real, permanent XID: it advances the cluster-global counter and writes a `pg_xact`/WAL record, contributing to XID-wraparound pressure. Like `nextval`/`setval`, this side effect is **exempt from `default_transaction_read_only`**, so the `db.ts` session backstop can't gate it — the guard is the sole defense, and it had zero `txid` coverage.

Added whole-word `TXID_CURRENT` + `PG_CURRENT_XACT_ID` entries. The guard's whole-word matcher (`(^|\W)${kw}(\W|$)`, where `_` is a word char) blocks `txid_current()`/`pg_current_xact_id()` but leaves the read-only siblings that assign no XID allowed — `txid_current_if_assigned`, `pg_current_xact_id_if_assigned`, `txid_status`, `txid_current_snapshot` — the same consuming-vs-peeking split the guard uses for `pg_logical_slot_get_*` vs `_peek_`. 8 tests (4 blocked + 4 read-only-still-allowed). Full suite 172, typecheck + eslint clean, readme-check ok; bumped the postgres-readonly count 148→156.

**Why prioritized.** Sixth sibling in the denylist-completeness lineage (#94 → #105/#104 → #107/#106 → #109/#108 → #111/#110). Found via a targeted hunt on the guard's richest vein, verified firsthand with `npx tsx` against `guardQuery` (before: ALLOWED; after: blocked). The XID-side-effect/wraparound claim rests on documented Postgres semantics (no live DB available), but the guard-level behavior is verified firsthand and matches the README threat model that already treats `nextval`/`setval` as modification even on a USAGE-only role.

**Open questions / blockers.** None — PR ready. The Postgres extension universe is large; future hunts could surface more (pageinspect writes, other `pg_stat_statements` functions), but the core side-effecting transaction/state families are now deeply covered.

## 2026-07-12 — Issue #114: large-object lowrite/loread bypass the read-only guard
**Duration:** ~20 min · **Branch:** `session/2026-07-12-0914-issue-114`

- The postgres-readonly SQL guard blocks the large-object API through the `LO_` function-family prefix (catching `lo_put`/`lo_import`/`lo_export`/`lo_get`/`lo_open`/`lo_from_bytea`), but the two historical fast-path names `lowrite(fd, data)` and `loread(fd, len)` have no underscore after `lo`, so the prefix never matched them and they passed the guard. `lowrite` writes bytes into a large object (a real write on a read-only server); `loread` exfiltrates large-object bytes. Both are exempt from `default_transaction_read_only`, so the guard is their sole defense.
- Added whole-word `LOWRITE`/`LOREAD` to `FORBIDDEN_KEYWORDS_ANYWHERE` — they are the only two large-object functions without the underscore, so whole-word entries close the gap without over-blocking any read-only variant. One regression test (6 asserts) covers the two functions, case-insensitivity, a CTE-hidden form, and a no-over-block probe (`loreadings`/`lowriter` identifiers stay allowed). Verified firsthand via `npx tsx guardQuery`: ALLOW→DENY for the writes, unchanged for the LO_ siblings and benign SELECTs.

**Why this work, this session:** Seventh sibling in the guard's denylist-completeness lineage (#94 → … → #112); surfaced by the mcp sibling-hunt on the just-merged #113 XID guard and verified firsthand.

**Open questions / blockers:** none. Deferred `pg_log_backend_memory_contexts` (MED) and backup/WAL admin functions (LOW, superuser-gated) as a separate priority:low follow-up.

**Next session:** Phase A merge PR for #114; consider the deferred follow-up.

## 2026-07-12 — Issue #117: updateGistFile non-string gist_id/filename raises raw TypeError
**Duration:** ~16 min · **Branch:** `session/2026-07-12-0924-issue-117`

- `GistsClient.updateGistFile` type-guarded its `content` arg but checked `gistId`/`filename` only for truthiness + `.trim()`. A present-but-non-string value (e.g. a JSON number a client can send, since the MCP handler casts `a.gist_id as string` with no runtime validation and the SDK doesn't enforce inputSchema types) is truthy, skips the guard, and hits `.trim()` → raw `TypeError: args.gistId.trim is not a function`, surfaced to the client. The sibling `getGist` and the in-method `content` check both established the typeof contract; only these two args were missed.
- Added `typeof args.gistId !== "string"` / `typeof args.filename !== "string"` to match. One regression test asserts non-string values (number/bool/object/array) reject with the clean `must be a non-empty string` message and never a `is not a function` TypeError. Verified firsthand via `npx tsx`. Full github-gists suite 85 pass; tsc + eslint + check-readme green (count 63→64).

**Why this work, this session:** Second hit of the run, surfaced by the wave-3 sweep of the mcp servers *other* than postgres-readonly; same guard/validation-completeness class as #114.

**Open questions / blockers:** none — ready for review.

**Next session:** Phase A merge PR for #117.

## 2026-07-12 — Issue #119: write_file content arg not typeof-guarded (TS + Python parity)
**Duration:** ~22 min · **Branch:** `session/2026-07-12-0933-issue-119`

- `filesystem-sandbox`'s `write_file` validated its `path` arg cleanly (sandbox `_validateInput`/`_validate_input` typeof/isinstance → `SandboxEscape("input_empty")`) but did not type-guard `content`. The handler passes `arguments["content"]` with no runtime check and the SDK doesn't enforce inputSchema types, so a client can send a non-string. In TS, `Buffer.from(content,"utf-8")` threw a raw `TypeError` on a number/object/bool and — worse — **silently wrote raw bytes** for an array like `[1,2,3]`, reporting success. In the Python twin, `content.encode("utf-8")` raised a raw `AttributeError` surfaced as `unexpected error: ...`.
- Added a `content` type guard at the top of `write_file` in both ports (TS `throw new Error("content must be a string")`; Python `raise ValueError(...)`, which the dispatch's clean-error tuple renders cleanly), mirroring the `path` contract and the github-gists #117 fix. Regression tests in both ports assert non-string number/object/bool/array reject cleanly and write nothing. Verified firsthand. TS suite 59 pass, Python 88 pass; tsc/eslint/ruff/check-readme green.

**Why this work, this session:** Third hit of the run — a second-order sibling of this same run's own #117, surfaced by the wave-4 second-order sweep of tool-arg validation across all four mcp servers.

**Open questions / blockers:** none — ready for review. With this, all four servers' input-arg validation is swept (postgres-readonly tools + internal-tools-bridge were already fully guarded).

**Next session:** Phase A merge PR for #119 (sibling of #115/#118 — will conflict on README/MEMORY; merge one then rebase).

## 2026-07-12 — Issue #116: pg_log_backend_memory_contexts + backup/WAL/log admin functions bypass the read-only guard
**Duration:** ~20 min · **Branch:** `session/2026-07-12-1114-issue-116`

- The postgres-readonly SQL guard blocked the cross-backend signal family (`pg_signal_backend`/`pg_terminate_backend`/`pg_cancel_backend`) and WAL side effects (`pg_switch_wal`), but three sibling groups spotted during the #114 large-object sweep still passed: `pg_log_backend_memory_contexts(pid)` (a fourth signal-family member that makes another backend dump memory contexts to the server log), the backup functions `pg_backup_start`/`pg_backup_stop` + legacy `pg_start_backup`/`pg_stop_backup` (checkpoint + WAL activity), and the log/snapshot admin `pg_rotate_logfile`/`pg_logfile_rotate` + `pg_export_snapshot`. All are exempt from `default_transaction_read_only`, so the db.ts backstop can't gate them — the guard is the sole defense.
- Verified firsthand via `npx tsx guardQuery`: all eight ALLOW before, all BLOCK after, while benign identifiers sharing a stem (`pg_backup_start_history`, `backup_log`, `export_snapshot_id`) stay ALLOWED (whole-word matching). Added `PG_LOG_BACKEND_MEMORY_CONTEXTS` to the signal group plus a new whole-word backup/WAL/log admin block. Three regression tests. Full suite 176 pass; static count 157→160; tsc/eslint/check-readme green.

**Why this work, this session:** This was the one real, actionable filed issue portfolio-wide (the deferred priority:low follow-up from #114); every other open issue is a JT-gated decision-revisit or a demo capture.

**Open questions / blockers:** none — ready for review.

**Next session:** Phase A merge PR #121.

## Session 2026-07-13 (night) — issue #122: reject non-string schema/table in postgres-readonly

`describe_schema` and `sample_rows` validated the `schema`/`table` identifiers with `IDENT_RE.test(x)`. `RegExp.test` coerces its argument with `String(x)`, so a non-string value slipped past the guard whenever its string form was a bare identifier: `["users"]` → `"users"`, `true` → `"true"`, `null` → `"null"`. A 1-element array like `["users"]` then actually queried the real table; `true`/`null` reached the DB as a confusing raw error. This is the un-swept sibling of #117 (github-gists) and #119 (filesystem-sandbox), which both added a `typeof x !== "string"` guard before the string operation.

The fix adds that `typeof` check ahead of each `IDENT_RE.test` in both tools. Ten hermetic guard tests exercise array/boolean/null/number/object inputs; they short-circuit before `withClient` ever connects, so no live Postgres is needed. Bumped the postgres-readonly README test count from 160 to 163 for `readme-check`. Full server suite green, lint + typecheck clean.

A tooling note: `tools/check-readme.mjs` counts literal `it(`/`test(` occurrences, not expanded parametrized cases — the three new `it(` statements inside `for` loops bumped the count by 3 (to 163), even though they run ten cases. Ran `node tools/check-readme.mjs` to confirm before pushing.

**Why this work, this session:** Fifth hit of the night run, surfaced by the sibling-incomplete-fix dogfood hunt on mcp-server-cookbook and verified firsthand.

**Open questions / blockers:** none — PR #123 ready for review.

**Next session:** Phase A merge PR for #122.

## 2026-07-14 (night) — Issue #124: read-only guard missed the COPY verb of the replication-slot lifecycle
**Duration:** ~25 min · **Branch:** `session/2026-07-14-0718-issue-124` · **PR:** #125

The `postgres-readonly` SQL guard blocked the create (`PG_CREATE_`), drop (`PG_DROP_`), advance (`PG_REPLICATION_SLOT_ADVANCE`), and consume (`PG_LOGICAL_SLOT_GET_`) verbs of the replication-slot lifecycle — the #94→#116 hardening chain — but missed the **copy** verb. `pg_copy_logical_replication_slot` and `pg_copy_physical_replication_slot` (real PG12+ functions that create a *new* persistent slot by copying an existing one) passed the guard and reached `client.query()`. Like their siblings they are a cluster-level side effect exempt from `default_transaction_read_only`, so the guard is the sole defense. Verified firsthand via `tsx`: pre-fix both copy functions plus PG17's `pg_sync_replication_slots` were ALLOWED while create/drop/advance were BLOCKED; post-fix all are blocked and the read-only `pg_replication_slots` view + `pg_logical_slot_peek_changes` still pass.

Fixed by adding `PG_COPY_` to `FORBIDDEN_FUNCTION_PREFIXES` (the only two `pg_copy_*` functions both create slots, so nothing read-only is over-blocked) and `PG_SYNC_REPLICATION_SLOTS` (whole-word, the PG17 standby-side sibling) to `FORBIDDEN_KEYWORDS_ANYWHERE`. 3 lock tests next to the existing create/drop/advance slot tests; README test-count 163→166 (`check-readme.mjs` counts literal `it(`). Full server suite (189) green, lint + typecheck clean.

**Why this work, this session:** Second hit of the night run, surfaced by the mcp sibling-incomplete-fix dogfood hunt and verified firsthand. The replication-slot family is now fully covered: create/drop/advance/consume/copy/sync.

**Open questions / blockers:** none — PR #125 ready for review.

**Next session:** Phase A merge PR for #124.

## 2026-07-15 — Issue #126: pg_truncate_visibility_map guard gap (sibling of #110)

The #110 pass blocked the pg_visibility/brin/gin storage-maintenance MUTATORS that
are exempt from default_transaction_read_only, but missed one member of exactly that
family: pg_truncate_visibility_map(regclass), which truncates a relation's
visibility-map fork. Verified firsthand it was allowed in bare/schema-qualified/CTE
shapes while the extension's read inspectors stay allowed. Added a whole-word block +
2 lock tests + README count bump.

Process note: the hunt agent that surfaced this also went ahead and implemented it,
but with a 280-line prettier reformatting of pre-existing arrays. CI here runs
eslint/tsc/vitest/build with NO prettier check, so the committed single-line array
style is correct — I reverted the churn and reapplied a minimal 36-line diff.

Why prioritized: sibling-incomplete-fix meta-lens; a real, firsthand-verified pg
function (not one of the hallucinated names this repo has been a trap for).

## 2026-07-16 (night) — postgres-readonly guard: autoprewarm + pg_logdir_ls (#128)

The SQL guard blocked `pg_prewarm` (via the `PG_PREWARM` prefix) and the adminpack `pg_file_*`/`pg_ls_*` families, but three real side-effecting Postgres functions in those same extension families slipped through:

- `autoprewarm_dump_now()` — writes the `autoprewarm.blocks` state file to `$PGDATA`.
- `autoprewarm_start_worker()` — launches the autoprewarm background worker.
- `pg_logdir_ls()` — adminpack function listing the server log directory (exfiltration).

The autoprewarm pair starts with `autoprewarm`, not `pg`, so `PG_PREWARM` missed them; `pg_logdir_ls` is spelled `pg_logdir_ls`, not `pg_ls_*`, so `PG_LS_` missed it. Fixed by adding an `AUTOPREWARM_` prefix and a `PG_LOGDIR_LS` whole-word entry, with 3 lock tests. Verified firsthand that all three were allowed pre-fix and blocked post-fix, that they are genuine Postgres functions, and that read-only inspectors stay allowed. README count bumped 168 → 171. PR #129.

## 2026-07-17 — Issue #130: guard non-string description in updateGistFile

#117 added typeof guards to `gist_id`, `filename`, and `content` in
`updateGistFile`, but left the optional `description` argument passed straight
into the GitHub PATCH payload. Because the MCP handler casts it as
`string | undefined` and the SDK doesn't enforce inputSchema types, a non-string
`description` was forwarded to GitHub unvalidated — a wasted authenticated call
and a remote 422 rather than the clean local reject the sibling args produce.
Added the parity guard (allowing the optional-undefined case), a test covering
123/true/object/array, and bumped the github-gists README test count 64→65 (the
readme-check static count). Honest severity is medium — this forwards bad input
rather than crashing. Shipped as PR #131.

## 2026-08-03 — Issue #132: the seventh repo of the ruff break

The 2026-07-31 cross-repo sweep fixed six repos whose CI went red when ruff
0.16.1 extended `ruff format` to Python code blocks inside Markdown. It missed
this one. The sweep enumerated repos with a top-level `pyproject.toml`, and
`mcp-server-cookbook` is a TS-first repo whose only Python package sits two
directories down at `servers/filesystem-sandbox-py`.

The break here also wears a different face. Instead of the format-scope change,
0.16.1 widened ruff's **default rule selection** — and this package was the only
Python package in the portfolio with no `[tool.ruff.lint]` block at all. Its
`pyproject.toml` declared `line-length` and `target-version` and nothing else,
so what CI enforced was whatever ruff shipped that week. Same root cause,
unpinned dev tooling; different symptom.

Verified on the same tree with the same commands CI runs: ruff 0.15.13 says
"All checks passed", ruff 0.16.1 finds 8 errors. The repo's `main` is currently
green only because nothing has been pushed since 2026-07-20 — this is a latent
red, not a live one, which is worth noting because it means the "check main CI
in Phase A" idea from the last session would *not* have caught it. The audit
fingerprint that would is "lint config drift", not "main is red".

The fix declares the `select = ["E","F","I","B","UP","SIM","PT"]` /
`ignore = ["E501"]` block that all eight other Python packages already carry.
Pinned against that list the tree is version-stable, with exactly one violation
on both ruff versions: a `UP037` on `Sandbox.create`'s quoted `-> "Sandbox"`
return annotation. That is a genuine pre-existing breach of the contract this
repo meant to enforce, silently un-enforced the whole time. A missing config
doesn't just invite drift; it hides violations.

One near-miss worth recording. My first read was that those quotes were
load-bearing — a classmethod returning its own not-yet-bound class. A quick
probe said otherwise, but the probe venv was Python 3.14, which masks the whole
question via PEP 649 deferred annotations. Re-run against a real 3.11 and 3.12,
the unquoted form raises `NameError: name 'Sandbox' is not defined`. The actual
file is safe only because `sandbox.py` already carries
`from __future__ import annotations` at line 36. Interpreter version skew is the
exact twin of the tool version skew that caused this whole class of bug: probe
on the versions CI actually runs, which the workflow matrix names.

Separately, running the suite surfaced a second latent break in the same CI job:
`mcp>=1.27` now resolves to mcp 2.0.0, whose `CallToolResult` no longer exposes
`isError`, failing both tests in `test_server_iserror.py`. It reproduces on
unmodified `main`, so it is pre-existing and unrelated — filed and fixed
separately, and that PR should merge first. Shipped as PR #133.

## 2026-08-03 — Issue #134: the isError tests broke on a rename no client saw

Running the suite while verifying #132 turned up two failures in
`test_server_iserror.py`: `AttributeError: 'CallToolResult' object has no
attribute 'isError'`. They reproduce on unmodified `main`. The `server` extra
pins `mcp>=1.27` with no upper bound, so CI now resolves mcp **2.0.0**, which
renamed that attribute to `is_error`.

The important part is what did *not* break. mcp 2.0.0 kept `isError` as the
**wire alias** and sets `populate_by_name`, so `_wrap_dispatch_result` still
constructs correctly and the payload a client receives is byte-for-byte what it
was. The #88 parity guarantee — the TS sibling flags every refusal, and MCP
clients key off that flag — held perfectly. Only the tests broke.

Which points at the actual defect. That test guards a claim about the *wire
payload*, but it asserted on a pydantic attribute name, an implementation
detail of the SDK. So it broke on a rename that never reached a client, while
being unable to tell you whether the thing it guards still worked. Swapping to
`result.is_error` would only move the brittleness — mcp 1.x is still inside the
declared range, so that spelling breaks the other direction. The fix asserts on
`model_dump(by_alias=True)["isError"]`, which is stable across both majors and
is literally what a client sees.

Deliberately left `_wrap_dispatch_result`'s `isError=` constructor keyword
alone. It is the *alias*, and that is the form that works on both majors —
`is_error=` would work on 2.x and break 1.x. Added a test pinning that hinge, so
if a future SDK drops alias population it fails loudly next to the explanation
rather than silently shipping `isError: false` on every refusal, which is
exactly the regression #88 existed to fix.

A stacking wrinkle: #132 and #134 break the same CI job, so neither PR could be
green alone — #133 was red on pytest because of this bug, and this branch was
red on lint because of that one. Resolved by basing PR #135 on #133's branch
rather than `main`; GitHub retargets it automatically once #133 merges.

Verified 93 tests green against mcp 1.29.0 and 2.0.0, on Python 3.11 and 3.12,
with ruff clean on both 0.15.13 and 0.16.1. Shipped as PR #135.

## 2026-08-12 — the parity fix that only fixed the syntax (#137)

#98 gave both filesystem-sandbox ports the same regex for
`MCP_FS_SANDBOX_MAX_BYTES`, and both files say so: they "accept/reject an
identical grammar". That's accurate, and it isn't the same as parity.

`Number("9007199254740993")` is `9007199254740992`. Both `Number.isInteger` and
`Number.isFinite` are true, so nothing objected — the TypeScript server quietly
enforced a cap one byte below what the operator wrote, while Python applied the
exact value. `9007199254740995` rounded the other way. Further up, a 310-digit
value became `Infinity` in TypeScript and the server refused to start, while
Python accepted it and ran effectively unbounded. That last one is word for
word the harm #98's own comment describes as fixed.

The lens worth keeping: **a parity fix scoped to syntax leaves the value domain
open.** For any float-backed / arbitrary-precision pair, making the grammar
identical does nothing about what each language does at the top of its range.
Memory recorded this lens as exhausted here after #98 — and it was exhausted
across literal forms. Re-running the same probe at large magnitudes rather than
across `1e6` / `0x10` / `1_000_000` found three defects immediately.

One bound closes all three: reject above `Number.MAX_SAFE_INTEGER` in both
ports. It's the largest value TypeScript represents exactly, so beneath it the
two agree by construction rather than by coincidence, and it keeps Python's
`int()` clear of CPython 3.11+'s 4300-digit limit, whose error message tells
operators about `sys.set_int_max_str_digits()` instead of the variable they
set.

The part meant to outlast the fix is the shared table. Both suites read
`servers/_shared/max_bytes_parity.json`, so the ports are tested against
literally the same inputs — because a fix explicitly aimed at parity left a
parity gap precisely because each side maintained its own test list. And every
accepting row asserts the resulting cap, not just accept/reject: on the broken
tree both ports *accepted* the rounding case and merely disagreed on the
number, which an accept/reject-only check waves through.

## 2026-08-19 — the third parity axis: what `trim()` actually removes (#139)

`#98` aligned the two `filesystem-sandbox` config ports on the byte cap's
grammar. `#138` (merged four days ago) aligned them on its value domain. So the
question was simply: what is the third axis? It turned out to be the character
set `trim()` / `strip()` actually removes — which neither fix touched, and which
applies to all three env vars rather than just the numeric one.

JS `String.prototype.trim()` removes `U+FEFF` (the BOM) and Python's
`str.strip()` does not. Python removes `U+0085` (NEL) and `U+001C`–`U+001F` and
JS does not. Six divergent codepoints, cutting both ways. All twelve non-space
rows diverged across the three variables:

```
U+FEFF on READ_ONLY  -> TS true,  PY FALSE            fails OPEN in Python
U+0085 on READ_ONLY  -> TS FALSE, PY true             fails OPEN in TS
U+FEFF on MAX_BYTES  -> TS 4096,  PY refuses to start
U+FEFF on ALLOWLIST  -> TS "/tmp/sbx", PY "<BOM>/tmp/sbx"
```

The read-only row is `#52` verbatim — "silently failed open to *write* mode even
though the operator set the read-only safety toggle" — reached through a
character class instead of ordinary whitespace. And unlike most of this run's
findings, reachability here is strong: a leading `U+FEFF` is what a `.env` saved
as UTF-8-with-BOM produces, which is the default in several Windows editors and
what PowerShell's `Out-File` emits without `-Encoding utf8NoBOM`. Both ports
document `ALLOWLIST` first, so it's the likeliest variable to carry it.

The fix is the **union** of the two sets, not one side conceding to the other. A
union strips strictly more than either did, so a config that worked on one port
now works on both and nothing that works breaks. `U+200B` is deliberately
excluded — it is not whitespace in either language, so including it would be a
widening decision rather than a parity fix, and a test in each port pins that it
stays untrimmed.

**The process lesson is the biggest one from this run.** My first two probes
embedded `U+0085` and `U+001C` as literal characters in a probe file, and they
did not survive the round trip. The cases degenerated to the baseline, a real
divergence looked like agreement, and I nearly concluded the bug wasn't there.
What saved it was noticing that two probes of the same property disagreed — the
combined probe said TS refused, the per-variable one said TS accepted — and
treating the probe as wrong before the code. Rebuilding every character from a
codepoint (`String.fromCodePoint` / `chr`) settled it. Two practical notes: the
Bash tool refuses a command containing literal control characters outright, so
probe files have to be written with the Write tool rather than a heredoc; and
every test file here now opens with a guard asserting the padding characters are
non-empty single characters, because a test whose padding degrades to `""`
passes vacuously.

Also confirmed the operator-memory note about this repo: `tools/check-readme.mjs`
caught the new test files immediately and demanded the quoted counts move
(63→75, 98→110). Those counts are static (`it(` / `test(` / `def test_`), so the
96 runtime tests are only 24 static declarations. All four `tools/check-*.mjs`
locks need running, not just the README one.

## 2026-08-20 — the two sandbox ports disagreed on 3 of 15 resolve() cases (#141)

Three parity fixes preceded this one — #98 (grammar), #137 (value domain),
#139 (trim charset) — and all three landed in `config`. `sandbox`, where the
security property actually lives, had never been probed side by side. The test
suite showed the same shape: a `config-trim-parity` pair, a `max-bytes-parity`
pair, and no sandbox pair. When a repo has a parity convention, it is worth
listing which modules it actually covers.

The method was the differential probe: build one real directory tree, run an
identical case table through both ports, print the verdicts side by side. Three
of fifteen diverged immediately, and none of them would have been found by
reading either implementation alone.

Worth stating plainly, and I did in both the issue and the PR: **none of the
three was an allow-list escape.** Containment held everywhere — traversal,
live-symlink-outside and dangling-symlink-outside all rejected correctly in
both ports. These were contract disagreements in an exported API. Saying what a
security-adjacent finding *is not* matters; otherwise the reader assumes the
worst and trusts the next report less.

The first divergence was the sibling of #60. Python gated `must_exist=True` on
`os.path.lexists`, which does not follow symlinks, so a dangling link passed and
`realpath` returned its non-existent target — `resolve(..., must_exist=True)`
handed back a path for which `os.path.exists` is `False`. #60 had fixed the
dangling-leaf branch under `must_exist=False`, and *both ports carry a test for
it*; neither covered the other branch. Swapping `lexists` for `exists` also
makes the gate agree with the symlink-following `realpath` on the very next
line, so it argues from D-006 rather than against it.

The second was the reverse direction — TS accepted a path whose parent is a
regular file, because `fs.realpath` succeeds on a file, and a write then failed
with a raw `ENOTDIR`. The lax port was not the same one in all three cases,
which is a good reason not to treat either as the reference.

The third was platform-dependent and I said so rather than smoothing it over. A
trailing separator on a file was rejected by both, but for different reasons and
by accident: TS depended on whether the host's `realpath` was lenient (darwin's
was), Python fell out of `lexists`. I measured on darwin only and CI runs
ubuntu, so the ports may agree in CI and disagree on a Mac. That is the argument
*for* deciding it explicitly.

One thing I nearly shipped half-fixed: after the first pass all fifteen
*verdicts* matched, but TS said `not_a_directory` and Python said
`outside_allowlist` for the trailing-slash row, because Python's existence gate
fired first. Parity means the reason too. Moving the check to the same early
point in both made the logic literally identical.

And a fixture trap worth remembering: `pathlib` strips a trailing separator when
it builds a `Path`, so `base / "root/real.txt/"` silently lost the very
character the row exists to test, and the case passed vacuously. The row caught
it by reporting `DID NOT RAISE`. Table-driven path tests want string
concatenation, on both sides — Node's `path.join` normalizes too.

The README test-count lock caught me again, exactly as the operator notes
predicted: 75→79 and 110→115, counted statically, so my one looping `it(` call
generating nineteen cases counted once. I also added a `resolve()` row to the
Python README's parity matrix — that matrix is the document making the parity
claim, and it had no row for the thing that diverged.

**Why this work, this session:** the static `priority:high` queue was globally
empty; this came from asking which files the three prior parity fixes had
actually enumerated.

**Open questions / blockers:** none. The Linux behaviour of divergence 3 is
unverified by choice, and the fix makes it moot.

**Next session:** `postgres-readonly`'s `sqlGuard` was swept clean on 2026-08-13
(23 attack shapes); the remaining unprobed surface here is `github-gists` and
`internal-tools-bridge`.

---

## 2026-08-21 — a timeout so long it fires immediately (#143)

Both servers accept a `timeoutMs` and check that it's "an integer >= 1". Node's
`setTimeout` clamps any delay above 2147483647 to one millisecond. So a
deliberately generous timeout — the kind you set when an endpoint is slow, or
that you get from a units slip — becomes an immediate one. Every gists request
aborts before it leaves, and every bridged subprocess is SIGKILLed about a
millisecond after it spawns.

The striking part is that both guards already describe this harm. They just
describe it as the reason for rejecting the *bottom* of the range. The gists
docstring says a `timeoutMs` of zero "aborts every request on the next tick —
silent degeneracy that makes every tool call fail with a timeout before the
network round-trip even starts." The bridge's says a zero "SIGKILLs every child
on the next tick." Both sentences are exactly what `1e10` does. A lower bound
and an upper bound are different classes, and only one of them had been closed.

Getting there wasn't clever, it was mechanical: right after fixing the same clamp
in the streaming repo, I grepped every TypeScript repo in the portfolio for
`setTimeout` calls with a non-literal delay. These two were the hits. One grep,
a second whole issue.

Reachability doesn't need a contrived value. `Number("1e10")` is ten billion, and
`Number.isInteger` of it is `true`, so scientific notation passed every existing
check. That's not a quirk of this field either — an earlier pair of fixes
deliberately unified *which literal forms* parse across this repo's ports, so
`1e6` and friends are meant to work. Widening which forms parse without bounding
which magnitudes are usable is the gap, and it's the same shape those fixes were
noted for at the time.

The error messages compound it. Both report the configured value rather than the
deadline that actually fired, so an operator who set a 115-day timeout reads
"exceeded 10000000000ms timeout" about a process that lived two milliseconds.
The message sends you looking at the network or the subprocess when the problem
is in the config. I left those messages alone on purpose: once the config is
bounded the two numbers can't disagree, and improving the wording would have
papered over the actual repair.

`maxOutputBytes` sits right next to `timeoutMs` in both validators and is *not*
affected — it's a byte count compared with `>`, never handed to a timer. There's
a test that says so, so the next person sweeping this class doesn't have to work
it out again.

The repo's README test-count lock did its job: it went red when the counts moved,
and I checked `main` first to confirm the move was mine rather than something I'd
inherited. Worth remembering that those counts are static occurrences of `it(`
and `test(`, so seventeen new runtime tests only moved the claim by twelve —
`it.each` counts once.

---

## 2026-08-24 — Issue #145: a broken bridge server advertised a tool it could not run

**What got done.** The two servers in this cookbook validated their environment
configuration at different times, and the difference was observable over the
wire. Spawning each as a real stdio MCP process and driving `initialize` →
`tools/list` → `tools/call`:

```
gists,  MCP_GITHUB_GISTS_TIMEOUT_MS=abc   EXITED at boot, code=1, no tools/list response
bridge, MCP_BRIDGE_CWD=''                 STILL RUNNING, tools/list ADVERTISED repo_stats
bridge, MCP_BRIDGE_CWD='./relative'       STILL RUNNING, tools/list ADVERTISED repo_stats
```

The sharpest statement of the harm is not "it fails late" — it is
**`tools/list` advertised `repo_stats`**. A broken server looked healthy to a
client, an agent would have already chosen the tool, and the eventual
`BridgeConfig.cwd must be an absolute path` reads as a *runtime* failure rather
than a *configuration* one.

**Root cause: the guard was not at the entry site its own docstring names.** The
only `validateConfig` call lived inside `runBridged`, i.e. at the first tool
call — while the docstring says the principle is "operator-supplied
numeric/path inputs validated **at the entry site** with a loud error rather
than silent degeneracy". For an environment variable the entry site is the boot
path.

**Kept both call sites, deliberately.** `runBridged` still validates, because it
guards a programmatic caller constructing a `BridgeConfig` directly — a
different entry site with the same rule. Moving the guard would have traded one
gap for another; the fix is to *add*, not to relocate.

**Two smaller things that were part of why it survived.** `??` fires on
`null`/`undefined` only, so `MCP_BRIDGE_CWD=` was taken verbatim as `""` rather
than falling back to `process.cwd()` — the third repo this run with that shape,
after nextjs#104 and ai-app-integration-tests#101. And the startup log printed
`cwd=` with nothing after it, rendering the broken value indistinguishably from
a good one. A log line that interpolates a value without quoting hides the empty
string.

**Why the tests spawn a real server.** The observable is whether the *process is
willing to serve*, and no in-process unit test can see that — which is exactly
why the bridge's existing 55-test suite passed with the bug in place. `tsx` is
used rather than `dist/` because CI runs `npm test` before `npm run build`, so a
test against the compiled output would either fail on a clean checkout or
silently test a stale build.

Worth noting on cost: a first version with fixed sleeps took 26.7s for 12 cases.
Resolving as soon as `repo_stats` appears on stdout, and writing stdin
immediately (it is buffered), brought that to 4.0s — and a fixed pre-write delay
is itself a host-timing assumption, which is the flaky-test class.

**README gotcha.** `tools/check-readme.mjs` counts *static* `it(` occurrences, so
the root README quotes **49** while the per-server README quotes **67** runtime
tests. Two different numbers for the same suite, both correct. Run
`node tools/check-readme.mjs` after adding a test file.

**Filed separately:** #146 — `github-gists` fails at the right *time* but as a
raw stack trace, where the bridge now prints one actionable line. Both servers
should read the same way, since the diagnostic is part of the pattern this
cookbook demonstrates.

**Tests.** 12 new; 7 fail against a narrowed revert. Bridge suite 55 → 67 green,
gists 103 unchanged, lint and `tsc` clean, `check-readme` and
`check-architecture-doc` both pass.

## 2026-08-25 — the two sandbox ports told clients different things (#148, D-010)

**What got done.** `filesystem-sandbox-py`'s README opens with "A line-for-line
port … same threat model, same tools." The two ports already shared four parity
tables — MAX_BYTES grammar, value domain, config trim charset, and `resolve()` —
and every one of them covers an *internal*. The string a client reads when a call
is refused had never been compared, and all four arms diverged. Both ports now
emit `sandbox_escape (<reason>): <json-quoted input>`, pinned by a fifth shared
table read by both suites.

**Two of the four divergences were defects, not preferences,** and separating
those out made the rest easy to argue. Python repeated the reason —
`sandbox_escape (outside_allowlist): outside_allowlist: '/etc/passwd'` — because
`SandboxEscape.__init__` already puts it in the message. And its `value_error:`
prefix had no counterpart at all, though both ports raise the same message text
at the two corresponding sites.

**The quoting was chosen by measurement.** Before committing to
`JSON.stringify` / `json.dumps(ensure_ascii=False)` as "the same function in two
languages", I diffed them over nine awkward codepoints. They agree on eight. The
ninth is a lone surrogate, which Python cannot encode to UTF-8 at all — so it is
documented as out of scope in the table rather than pinned to a value one port
cannot produce. When two languages must produce one byte-identical string, diff
their standard-library encoders first.

**Pinned the arms that were already correct.** `WriteForbiddenError` and
`FileTooLargeError` were byte-identical before this change and are rows in the
table anyway. A parity table that lists only what was broken cannot notice one of
the others breaking later.

**A plumbing asymmetry worth remembering.** `errorMessage` had to move from
`server.ts` to `tools.ts` so a test could import it: `server.ts` has a top-level
`main().catch(...)` that starts the stdio transport on import, which the repo's
own public-surface test documents. The Python side needed no move, because it
guards `main()` under `if __name__`.

**Open questions.** None. `_dispatch_tool`'s `unexpected error:` arm is the
boundary catch for a *bug* rather than a typed refusal, and its text is a
debugging aid rather than a contract; deliberately left out of the table.

**Tests.** 15 new on the TypeScript side, 17 on the Python side, both reading the
same fixture. Reverting only the one formatting line in each port turns 8 red in
TS and 9 in Python. TS 157 → 172 green, Python 192 → 209 green; eslint, tsc and
build clean; README and architecture-doc checks green.

## 2026-08-26 — right time, wrong diagnostic (#146)

**What got done.** `github-gists` already refused to start on a bad
`MCP_GITHUB_GISTS_*` value — `server.ts` reads the config at module scope,
before any transport is attached. What it printed was a Node unhandled-throw
block: a `dist/config.js:43` path, a code frame, a caret and a stack, wrapped
around a message that was already good. It now prints one line, in the shape
`internal-tools-bridge` uses.

**A filed-but-unworked followup again** — `priority:low`, and the only actionable
open issue. Second time tonight after `nextjs#107`. The followup list is a better
first stop than a fresh hunt: a previous run already paid the measurement cost.

**The split is why both halves got done properly.** `#145` was about *when* a
server refuses; this is about *what the operator reads when it does*. Gists
already had the timing right, so bundling them would have hidden this.

**And in a cookbook, the diagnostic is part of the pattern being demonstrated.**
Two servers failing two different ways is itself the defect. There is now a test
asserting the stderr *shape* matches the bridge's — `<server>: refusing to
start. <detail>. <what to do>`. A repo that teaches a pattern should lock the
pattern, not only the behaviour.

**Copy a sibling's shape, not its literals.** The bridge hardcodes
`MCP_BRIDGE_CWD` in its message because it validates one variable. Gists
validates three, so the wrapper hardcodes nothing and leans on the thrown
message, which `#143` already made name the offender.

**The test spawns the process,** for the reason `#145` recorded: all 103 existing
gists tests call the config functions in process, so not one of them can observe
what a module-scope throw prints. An in-process test structurally cannot see a
process's own stderr.

**And it asserts the absence of the stack, not just the presence of the line** —
no `    at ` prefix, no `file:///`, no lone caret line, and stderr is *exactly one
line*. A one-line claim needs a line-count assertion, or the stack can come back
underneath it.

**A memory note that paid off immediately.** I knew this repo has a static README
test-count check that counts `it(` / `test(` occurrences rather than parametrized
rows, so adding a file breaks it. Updated 77 → 84 (with `npm test` reporting 122)
and ran the checker before pushing, instead of letting CI find it.

**Tests.** 19 new. Reverting `server.ts` to the bare
`const cfg = readGistsConfigFromEnv()` turns 7 of 19 red, with the good-config
control and the `tools/list` assertions green. Suite 103 → 122, tsc clean, README
check ok.


## 2026-08-27 - #151: two of four, announced in the fix's own comment

`#145` fixed when `internal-tools-bridge` validates its environment; `#146` fixed
how `github-gists` reports the failure. What made the third and fourth sites easy
to find was `#146`'s own comment: "Only the framing changes, to the shape
`internal-tools-bridge` now uses." A comment announcing that it is adopting a
sibling's pattern is an announcement that a pattern exists, and a question about
who else has it. Four TypeScript servers, two adopters.

The other two printed eleven stderr lines - a compiled `dist/` path, a code
frame, a caret and seven stack frames - and the road to that is easier here than
it was for `github-gists`. There the trigger was a typo in an optional variable;
here it is the *missing required* one, because `MCP_FS_SANDBOX_ALLOWLIST` and
`DATABASE_URL` have no defaults by design. That is the ordinary first-run
experience of someone following the README, arriving through an MCP client that
may show only the first line or two of stderr. When propagating a fix, it is
worth asking whether the new site has an easier road to the same failure than the
original did.

The most transferable part is that my structural check was wrong first. It used a
"no unindented config read" heuristic and flagged `internal-tools-bridge`, which
is correct - it builds its config at module scope and validates it in a separate
`try` a few lines down. A source check that fails on code that is right is worse
than no check at all, so the rule is stated positively - what must be present -
rather than negatively, and the false positive is pinned as a test. The check
also refuses an empty servers directory instead of passing vacuously, and hard-
pins the four-server list, because a check over a discovered population has to
assert the population.

Two smaller things. Setting an environment variable to the empty string is not
unsetting it: `parseIntEnv` falls back to its default only for `undefined`, so
blanking a numeric variable made `parseInt("")` NaN and threw, and my "a good
config boots" case failed for a reason unrelated to the change. And when
reverting one server's wrapper turned only a single spawned assertion red, I
nearly read that as weak coverage - but an uncaught throw also exits 1 and also
never advertises a tool, so the framing assertion is the only one that *should*
move. A low red count can be evidence that the tests are well targeted.

Widening the parametrization also turned up a separate defect:
`STATEMENT_TIMEOUT_MS=5s` is accepted as five milliseconds, because
`Number.parseInt` stops at the first character it cannot consume. A duration is
exactly the field people write with a unit. That is the TypeScript form of the
`int(k)` class two other repos fixed this month, and it went to its own issue
with the current behaviour pinned here and a pointer - the second time today I
recorded a gap rather than deleting the evidence for it.

## 2026-08-28 - issue #152: three parsers, three grammars

The issue was filed against one server's numeric environment parsing, and it asked
for its table to be run against every server that parses a numeric variable. Doing
that is what found the second bug. The gists server used a bare numeric coercion,
which takes hexadecimal as sixteen and scientific notation as a thousand, and
reports both as integers.

The uncomfortable part is that the correct answer was already written down here.
The filesystem sandbox's config names those exact two forms as ones the bare
coercion wrongly accepts, and gates on an explicit digit regex. That work unified
the grammar across its two language ports and never reached the other servers - a
fix scoped to ports is not a fix scoped to servers.

The architecture changed the shape of the fix in a way the issue could not have
known. Every server here is a standalone, copy-pasteable package with its own
lockfile and no cross-server imports, which is the entire point of a cookbook. So
the three parsers cannot share a module. They share a checked contract instead, in
the tools directory, which is exactly what an issue I closed yesterday built for the
boot-failure contract. The population is discovered from the servers directory
rather than listed, because a written list is how the gists server drifted from a
rule this repo had already settled.

Two things I got wrong and caught. My check's first draft demanded a literal trim
call and flagged the reference implementation, which trims with a deliberately
widened character class for cross-language parity. A check that fails on code that
is right is worse than no check - and rather than forcing that widened class
everywhere, which would be inventing a requirement for servers with no second port,
I made the check accept either and recorded why they differ.

Then, while hardening the gists parser, I quietly changed a whitespace-only value
from a boot failure into a silent use of the default. That is the inverse of the bug
I was fixing, and it looked like part of the fix. My own new test caught it.

I also deviated from the issue's proposed one-line fix on a single row - it would
refuse a value with surrounding whitespace, which dotenv files and YAML blocks
produce routinely - and said so explicitly rather than silently satisfying or
ignoring that acceptance criterion.

Finally, the pin I shipped yesterday earned itself within a day. That test recorded
the defect as current behaviour precisely so that closing this issue would be a
deliberate edit, and it went red the moment I fixed the parser.

## 2026-08-31 — Issue #154: one integer grammar for the diagnostic response headers
**Duration:** ~1 session block · **Branch:** `session/2026-08-31-0811-issue-154`

- `_parseIntHeader` used `Number.parseInt`, which stops at the first character it cannot consume: `5s` → 5, `1e3` → 1, `0x10` → 0, and `9007199254740993` silently one lower. It now shares #152's grammar and keeps its own contract — `null`, never a throw — because the two sites do not disagree about what a number *is*, only about what an unreadable value *means*.
- **Corrected the issue's own severity before implementing it.** Grepping the servers for the three field names finds no consumer that retries or backs off on them: they are filled on `GithubApiError` and rendered into the message. So `0x10 → 0` changed what the client was *told*, not what it *did*. Still worth fixing — a wrong `rate-limit-remaining: 0` on an error path is the line someone debugs from — but a smaller claim than the body's.
- `Retry-After`'s HTTP-date form is now unsupported **by decision** rather than by accident. It mapped to `null` before because `parseInt` returned `NaN`; it maps to `null` now because it fails the gate. The test is named after that distinction and records what would have to change first if anything ever consumes the field for backoff.
- The magnitude bound is written in the exact spelling `check-numeric-env-grammar.mjs` recognizes. This file is outside that checker's population by its predicate (headers, not env), but if it ever gains an environment read it joins already passing rather than failing on a cosmetic difference.
- 10 new tests (23 cases), github-gists 144 → 167 green; all four servers and all ten repo checks green. Restoring `Number.parseInt` turns 8 red.

**Why this work, this session:** it was the repo's only open issue, and it was the half #152 deliberately measured and split out.

**Open questions / blockers:** none.

**Next session:** no open issues remain in this repo.

## 2026-09-01 — Issue #157: one space, a different database
**Branch:** `session/2026-09-01-0812-issue-157`

- `postgres-readonly` checked `DATABASE_URL` for falsiness and never trimmed it,
  and the programmatic guard behind it checked for zero length. A connection
  string with one stray leading space — what a `.env` line or a YAML block
  routinely produces — passes both, and `pg` then stops parsing it as a URL:
  the connection goes to a different host, with the entire connection string as
  the database name and no user at all, so it authenticates as whoever the
  process is running as. The server's own error message calls the read-only
  role "your defense-in-depth"; with a stray space, the role is not used.
- The argument for the fix was already in the file. The numeric env parser ten
  lines down trims before validating, and explains that env values routinely
  carry whitespace. Within a single call, the two numeric settings were
  normalised and the one that decides which database you reach was not.
- The tests assert where the connection would have gone rather than that an
  error was raised, since "it threw" was never the point. They also pin `pg`'s
  own behaviour separately, so if a future version starts trimming, that shows
  up as a moved row rather than as this fix quietly becoming decorative.

**Why this work, this session:** the repo had no open issues. Ranking files by
issue traffic put `handler.ts` first — sixty lines, twelve mentions in the
repo's entire issue history — and a claim in its docstring about what `pg`'s
error messages contain is what sent me into `db.ts`.

**Open questions / blockers:** none for this issue. The cross-server version of
the rule is filed as #158; the hard part there is telling a required string
setting from a defaulted one across four different config shapes, and a rule
that cannot is worse than none.

**Next session:** #158 is the durable follow-up.

## 2026-09-02 — #160: the last copy, and the one where I nearly shipped a vacuous test

`filesystem-sandbox-py`'s `_cap_base_for_temp` shortens a destination's
basename before it goes into the temp filename `.{base}.{random}.tmp`. Its
docstring promised to trim to "at most `MAX_TEMP_BASE_BYTES` **UTF-8 bytes**".
The budget it is actually enforcing is NAME_MAX, which limits the bytes handed
to the *kernel* — `os.fsencode`, i.e. `sys.getfilesystemencoding()` together
with `sys.getfilesystemencodeerrors()`. Those are the same number for every
name that is valid UTF-8 and a different thing entirely for the rest, because
strict `str.encode("utf-8")` *raises* on a lone surrogate instead of counting
it.

That broke a property the TS twin states outright, one file over:

> ...client-supplied path, that spurious failure is reachable; **the atomic
> helper must accept every name the filesystem does (#96)**.

`capBaseForTemp` measures with `Buffer.byteLength(base, "utf8")`, which never
throws — measured, `Buffer.byteLength("note\ud800.txt", "utf8")` is 11. So the
TS side has the property and the Python side did not, on exactly the input the
TS comment says must work. A parity port's twin is a free oracle: read the
other side's comment for the invariant yours is supposed to have.

The road in is a lone surrogate through legal JSON. MCP arguments arrive as
JSON, `json.loads` decodes the escape happily, and the client got back
`'utf-8' codec can't encode character …` — a complaint about this helper's
internal measurement, on a call whose *content* was pure ASCII, naming neither
the tool nor the path. The server never crashed; `UnicodeEncodeError` is a
`ValueError` and was already in the dispatch's clean-error tuple. The symptom
was purely a misleading message.

**And then the part that matters most.** I wrote the issue using `U+D800`,
because that is the lone surrogate this portfolio's representability work
always uses. It is the wrong one. `surrogateescape` only round-trips
**U+DC80–U+DCFF** — the codepoints it manufactures for the raw bytes 0x80–0xFF
— so `os.fsencode("note\ud800.txt")` raises too. That case fails *identically*
before and after the fix, and a test written against it would have passed
against the unfixed code. I only caught it because I re-ran the dispatch after
applying the fix and the message came back **byte-for-byte the same**. When a
fix changes nothing, suspect the input before the fix.

The repair is to pin both halves rather than just correcting the example: the
variant table uses U+DCFF, and a separate named control test asserts U+D800 is
*still* refused and says why it is out of scope. The population split is now
recorded instead of waiting to be re-derived by the next reader. Partition on
the property, not on the first member you reach for.

The parity assertion is stated as a property rather than a shell-out to node:
`test_cap_base_for_temp_is_total_over_every_name_os_fsencode_accepts` walks all
128 bytes 0x80–0xFF, which is the Python-side statement of the TS side's
totality.

Reverting the single measurement line turns 10 assertions red and leaves both
the encodable-name rows *and* the U+D800 control green.

**Two process notes.** My own docstring broke the import: I wrote a literal
`\ud800` into a Python docstring, the parser turned it into a real lone
surrogate inside the module, and the import died. Escape it. And this repo has
no local venv while CI runs Python 3.11/3.12 against a 3.14 machine
interpreter, so everything here was verified on a throwaway venv built with
CI's exact `pip install -e '.[server,dev]'` line: 226 passed, ruff clean.

The root README's test-count lock caught the delta immediately (121 → 129),
which is exactly what it is for. The per-server README is *not* locked and has
drifted to "60 tests" against a measured 206 on `main` — filed as #161 without
guessing a replacement, because the claim's scope is ambiguous: the number sits
on a `pytest` line that runs twelve files while the next paragraph names four.

**Why this work, this session:** the last of nine repos carrying a verbatim copy
of this helper, found by grepping the portfolio for `_MAX_TEMP_BASE_BYTES` after
hitting the same defect in `llm-eval-harness#226`. One shared line, nine
different consequences; the work each time was establishing what the local
callers actually catch.

**Open questions / blockers:** none.

**Next session:** #161 (per-server README count drift, and locking it), and
#158 (the string-env grammar checker) is still open and unworked.

## 2026-09-03 — #163: "cannot reach this port at all" reached it in one hop

`_error_message`'s docstring ended with a reachability claim: `json.dumps` and
`JSON.stringify` "agree on eight of nine awkward codepoints; the ninth is a
lone surrogate, which Python cannot encode to UTF-8 and so cannot reach this
port at all."

Both halves were wrong, and they failed in opposite directions.

**It reaches the port trivially.** A lone surrogate is legal *JSON escape
syntax*, and this is a JSON-RPC server. `json.loads('"\ud800bad.txt"')` on an
incoming argument produces one — no filesystem, no `sys.argv`, nothing exotic.
The claim was reasoning about the filesystem road while the server's actual
input road is JSON. Driven through the repo's own dispatch, the refusal was
built correctly and then could not be encoded to UTF-8, so it could not be
written to the stdio transport: the client gets no refusal at all, which is the
one outcome a sandbox refusal path must not have.

**And the ports do not agree on it.** `JSON.stringify` has been *well-formed*
since ES2019 and escapes lone surrogates; `json.dumps(ensure_ascii=False)`
emits the raw codepoint. So the ninth codepoint — the one dismissed in the same
breath as the reachability claim — is exactly where D-010's parity broke, and
the shared table had no row for it. A comment that excuses a case from a table
is the row to add.

`ensure_ascii=True` is not the fix. It matches JS on this codepoint and
diverges on every other non-ASCII one, turning `café.txt` into an escape while
the TS port still emits it raw — trading one diverging codepoint for all of
them. Escaping *surrogates only* is what ES2019 specified, and the two CONTROL
rows (`café.txt`, an astral pair) are what separate the two fixes. Verified
byte-for-byte against Node over ten inputs; all ten identical.

**The missing property was encodability, not equality.** Comparing a message to
an `expected` string could never have caught this: both sides held the same
unencodable text and compared equal. The assertion that catches it is
`message.encode("utf-8")` over every row, with an arm asserting the table
actually contains an unencodable input so the property is not vacuous.

Two mechanical notes. A JSON *file* cannot hold a raw lone surrogate — writing
the fixture with `ensure_ascii=False` truncated it mid-write; the input is
stored as a `\uXXXX` escape, which is also precisely the road the defect
arrives by. And for the fourth time tonight a non-raw docstring ate a `\u`
escape and made the module unimportable.

The README's static test count tripped exactly as expected (3 new `def test_`
functions, 129 → 132); all 18 `tools/check-*.mjs` gates run locally in one loop
and are green.

**Next session:** the TS port needed no change — it was already correct here.

## 2026-09-07 — Issue #158: a string-env grammar checker
**Duration:** ~34 min · **Branch:** `session/2026-09-07-0822-issue-158`

- Shipped `tools/check-string-env-grammar.mjs`, the cross-server sibling of the
  numeric grammar checker, wired into `package.json` and its own CI job.
- **The issue called the classification the hard part, and the answer was that
  you don't need one.** Required and defaulted string settings share a single
  invariant: *a whitespace-only value is indistinguishable from the setting
  being absent*. Required throws for both; defaulted defaults for both. The
  sketched classification (by `?? DEFAULT` versus a throw) is a proxy for the
  contract rather than the contract, and a wrong proxy fails on correct code.
- Prototyping the classifier against the real files *before* writing the plan is
  what surfaced the two reads that kill a same-statement rule: `rawToken` →
  `token` and `raw` → `parts` are trimmed one binding downstream of where they
  are read. The trace is a fixpoint because of them.
- The same fixpoint was needed in the other direction. The first version flagged
  `MCP_GITHUB_GISTS_TIMEOUT_MS`'s deliberate `!== ""` against the real file,
  because its `BigInt` coercion is two bindings away and a single backward pass
  missed it — a rule failing on correct code, caught before it shipped.
- **The trim decision, written into the tool.** Either spelling is accepted,
  matching the numeric sibling — but that sibling's stated reason ("differ in
  strictness, never in safety") relies on a grammar gate following the trim, and
  for a string setting nothing follows. The asymmetry is recorded rather than
  papered over: the residue case is a value that is *mostly* whitespace rather
  than *blank*, strictly smaller than the defect the rule exists for.

**Why this work, this session:** it was the one open, unblocked, non-gated issue
across the portfolio after four repos' worth of hunting, and it was fully
specified — deliverable, constraints, and acceptance criteria.

**Open questions / blockers:** none. #161 (per-server README test counts) still
wants a maintainer's call on scope; I did not guess a replacement count.

**Next session:** a sixth server inherits both env rules automatically — the
populations are discovered, and the discovery test derives the expected server
set from the tree rather than a list.

## 2026-09-08 — Issue #166: the lock pinned the wrong unit
**Duration:** ~40 min · **Branch:** `session/2026-09-08-1509-issue-166`

- Started on #161 — one per-server README claiming 60 tests against a real 250 —
  and found the root cause one level up. `tools/check-readme.mjs` compared every
  claim to a **static** count: test functions, times a parametrize factor it can
  only sometimes resolve. The README sentence those numbers annotate is a
  **command**, and what a command prints is test **cases**.
- All five claims were roughly half the truth, measured from each server's own
  command on `main`: 87 vs 185, 132 vs 250, 98 vs 167, 49 vs 67, 190 vs 276.
- **The lock is why nobody noticed.** It made each claim self-consistent with an
  approximation and froze it there. The script's own header said *static*, and
  the README is not making a static claim. A green lock on a wrong number is
  worse than no lock: it answers the question nobody will ask again.
- **The tell was already in the repo.** `internal-tools-bridge`'s README carries
  the one per-server claim anyone kept current, and it says 67 — the runtime
  count, exactly. The one nobody maintained said 60. When two readings compete,
  look for the instance a human actually maintained.
- `tools/test-counts.json` records the unit now, and three checks hold it: the
  README comparison (root *and* per-server, which nothing covered before); a
  `static ≤ runtime` floor, a real invariant, so a hand-lowered entry cannot
  pass without running anything; and a step in each server's own CI job that
  re-measures from the suite that job already runs — one flag, no sixth job,
  nothing executed twice.
- **A check cannot lock itself against its own deletion.** Deleting the
  per-server block from `check-readme.mjs` leaves `check-readme.mjs` green, so
  the assertion that catches it lives in `check-test-count.test.mjs`, which
  reads the real tree.
- **The rejection arm that matters** asserts the recorded count is *strictly*
  greater than the static one for every server — because equality *is* the bug,
  and a lock that only checks equality to a recorded number would happily
  re-freeze it.
- Four neighbours built and run: the counts file set to the static values with
  the README following (both checks red), one count hand-lowered below the
  static count (both red), and the per-server block deleted with the claim
  reverted (`check-readme` green, the independent test red).
- D-011 recorded; `docs/architecture.md` and the README decision range updated.

**Why this work, this session:** mcp-server-cookbook's only actionable open
issue was #161, and reproducing its measurement is what surfaced the unit
mismatch behind it.

**Open questions / blockers:** none.

**Next session:** the static counter's `it.each(TABLE)` / `parametrize(<non-literal>)`
under-count is documented as a lower bound rather than fixed — resolving it
needs partial evaluation of the module and is no longer load-bearing now that
the counter is a floor.

## 2026-09-09 — Issue #168: "across the cookbook", scanning one language
**Branch:** `session/2026-09-09-0852-issue-168`

`check-string-env-grammar.mjs` opens with "Every string environment setting
across the cookbook honours one rule", and explains that its population is
discovered rather than listed because a hand-written list is how `github-gists`
drifted: "nothing was looking at it". It discovers servers, then filters to
`.ts`, and within a file only sees a read bound to a variable. Both filters were
silent.

Its sibling `check-boot-config-guard.mjs` excludes the Python port too — but in
a function named `typescriptServers`, with the reason written down. Three checks
sharing a population, and one of them says what it is doing.

The two reasons are not equally strong, and the code now says so. The boot
guard's exclusion is about semantics: a Python traceback is not a Node
unhandled-throw block. The grammar rule is language-independent, so its
exclusion is only about the matcher reading TypeScript idioms. A weaker reason
stated honestly is worth more than a stronger one borrowed.

So the scope is declared *and* the gap is closed a different way.
`check-config-port-parity.mjs` compares the set of settings the two
`filesystem-sandbox` ports read, keyed on the variable *name* rather than on
either language's access syntax — which is exactly what differs between them. A
matcher keyed on the thing that is the same needs to know neither language. That
is also the drift the behavioural parity tests structurally cannot see:
`test_config_trim_parity.py` and its TS mirror are excellent and enumerate the
three settings by hand, so a fourth in one port only gets nothing from them.

The most useful result came from falsifying. Reverting the new coverage arm from
`check()` left all 32 tests green, because every coverage test called the
predicate directly. A predicate with no test of its call site is one the next
edit can orphan. Two tests now plant a tree and go through `check()`, including
a file whose only read is unbound — which is why the loop runs over the scoped
files and not over the recognised readers.

The arm also false-positived on its first run, flagging a setting named only in
a trailing comment. Widening the comment stripper needed quote-awareness,
because `github-gists` has `const DEFAULT_BASE = "https://api.github.com"` and a
naive `//` scan truncates that line at the protocol separator.

Both gaps are latent today and the issue says so rather than dressing it up:
every current TypeScript read is bound, and the Python port honours the rule
correctly — reached by hand through four parity fixes, with nothing checking it
stays there.

**Why this work, this session:** the repo had zero open issues, so the hunt was
the work, and the surface was the checker shipped in the PR this run merged
during Phase A.

**Next session:** nothing outstanding. If a Python-only setting ever appears,
the port-parity check is what will say so.

---

## 2026-09-10 — the fix's own table named both checkers (#170)

**Focus:** `tools/check-numeric-env-grammar.mjs`, and the comment-stripper both
grammar checkers now share.

**What got done.** #169, merged this morning, fixed three things in
`check-string-env-grammar.mjs`. Its own measurement table names *both* grammar
checkers side by side — 4 readers, 3 parsers, all `.ts` — and all three changes
landed on the first one.

The consequence in the sibling is a false pass. Every rule in its `violationsOf`
is stated as "must be PRESENT" — gate on the grammar, bound with BigInt, trim
before gating — and its `stripComments` removed comment-*only* lines, so a
trailing comment survived and was read as code. The same ungated function scores
3 violations bare and **1** with trailing comments naming the rules. And the
comments that do it are "we used to gate on…" and "the old code called…", which
is what someone writes *while removing a guard* — so the false pass lands at
exactly the moment the checker is needed.

That skip was not carelessness so much as a reason that stopped being true. The
string checker's docstring explains why the old rule had been fine there:
comment-only stripping is "conservative for a 'this must not appear' check
(leaving comment text in only ever makes it flag MORE)". That is a claim about
the *direction* of those rules, and every rule in the numeric checker points the
other way. A true reason for a narrow rule is still a reason that does not cover
the sibling.

`stripComments` now lives once, lifted **verbatim** so the shared definition is
byte-identical to the one #169 reviewed — including the quote-awareness that
exists because `github-gists` has a `https://` URL a naive `//` scan would
truncate. And the bare `.ts` filter becomes a named function whose reason is
written down, naming both where the Python port *is* covered and the gap that
remains: none of those covers a *new* Python server automatically, so the reason
expires if a second one arrives.

**The registration lock paid on its first run.** `tools/` has no glob runner —
every test is named explicitly in `package.json` and `ci.yml` — so adding a test
file, which this change does, is two edits away from being a test nobody runs.
That is the `stuck-registration` fingerprint the portfolio audit exists to
surface, so the lock came with the change. It immediately reported
`check-workflow-concurrency.mjs` *and* its test with **zero** `ci.yml`
references, while its three siblings in the same concern had two or three each.
A checker with tests, an npm alias and no CI step passes locally forever and
gates nothing. Wiring it is part of this change because the lock cannot go green
without it.

**And I did not assert a convention the repo does not have.** The lock initially
wanted every test named in `package.json` too. Measured: 6 of 14 have no alias
and CI invokes them directly. Requiring one would fail on correct code, so that
arm is gone and the measurement is written down in its place. CI is what gates,
so CI is what is asserted.

**Why this was prioritized.** The repo has zero open issues, and the freshest
surface is the PR merged at the top of the same run.

**Open questions / blockers:** none. Noticed, not filed: `SAFE_RANGE_BOUND`'s
regex is bound to the reference implementation's `trimmed` variable name, so any
correct rewrite that names the variable differently reads as a violation. That
caught one of my own control fixtures.

## 2026-09-11 — the registration lock recursed in one assertion and not the other (#172)

**What got done.** `tools/check-tools-test-registration.test.mjs` checks two
populations: every `*.test.mjs` must be named in CI, and every `check-*.mjs` must be
too. The test scan recursed, and its comment said exactly why — `#170` put a shared
helper in `tools/lib/`, and a flat `readdirSync` would not have seen its test at all.
The checker scan, fifty lines below that comment, was a flat scan of `tools/` alone.
Same file, same hazard, opposite treatment, with the lesson stated in prose
immediately above the place it was not applied.

Nothing was hidden by it. I checked every entry point: all eleven checkers have CI
references, and the two files with none — `capture-demo.mjs` and
`tools/lib/strip-comments.mjs` — are a demo recorder and a library, neither of which
owes CI a step of its own while its test does. So this was a latent gap in a guard.
Closed anyway, because the precedent for putting a file in `tools/lib/` is `#170`
itself, and this class has now been paid for four times across the portfolio.

Both discoveries share one recursive walk parameterised by a predicate. A second
corrected walk beside the first would be the copy-instead-of-share shape `#170` fixed
for `stripComments`, and a suite cannot tell one definition from two identical ones.

**The falsification changed the tests three times, which is the real content here.**
My synthetic-tree arm calls the walk function directly, so it stayed *green* when I
reverted the call site to a flat scan — the defect was caught only incidentally, by a
`readdirSync` call-count going from 2 to 3. A predicate with no test of where it is
called is one the next edit can orphan, which is the shape of this issue itself, so
there is now a call-site arm that goes red by name. Second: the real `tools/` cannot
prove recursion at all, because it holds no nested checker — which is precisely why
the gap survived `#170` — so the proof is over a fixture tree, including a run of the
old flat scan over that same tree to show it sees one file where the shared walk sees
two. Third: dropping the `check-` prefix reports the recorder and the library as
unwired checkers, so the prefix is load-bearing and is now written down as a decision.

**And the self-referential trap fired for the second time tonight.** My new arm
forbids a flat one-level scan of the tools directory, and my first assertion *message*
contained that literal call — so the arm failed against its own failure text, and took
the call-count arm with it. When a lock reads its own source, its messages and regex
literals are part of that source.

**Also verified clean, recorded so it reads as answered.** `tools/test-counts.json`
claims that each server's own CI job asserts its measured count equals the entry
there. That holds: all five servers are wired, against a `servers/` directory holding
exactly those five. The claim is true and the population is complete.

**Why this was prioritized.** `mcp-server-cookbook` has no open issues, so the work
came from hunting, and the file added last night was the freshest surface in the repo.

**Open questions / blockers:** none.

## 2026-09-29 — #174: the re-paste arm had never inspected the module it is about (~10 min)

`#173` closed a flat-vs-recursive scan mismatch and its own comment said "same
file, same directory, same hazard" — while fixing one file. Its sibling,
`tools/lib/strip-comments.test.mjs`, had two more flat `readdirSync(TOOLS_DIR)`
walks, and it is itself a file under `tools/lib/`.

That file carries "no tool declares its own stripComments", the arm whose comment
says only a structural check catches the next re-paste. It saw 27 of 29 `.mjs`
files, and the two it missed were `tools/lib/`'s — including the canonical
`strip-comments.mjs`. The arm had never once inspected the module it is about.
Fifth payment of a class `#173` itself counted at four.

A third copy of the walk would have been self-refuting — pasting a shared helper
into the file that forbids pasting shared helpers — so it moved to
`tools/lib/tools-files.mjs`, with its own test and a `ci.yml` entry, and the
registration lock's arms inverted from "exactly one directory walk" to "no
directory walk of its own".

**The probe found two real gaps in my own arms.** The separating arm built its own
flat and recursive lists and compared them — a true statement about the filesystem
that never touches the loop it is about, and 0 red against the faithful revert.
And because both hit sets are empty today, no assertion on `offenders` could ever
separate the two walks; the only observable difference is *what was looked at*, so
the scan now records its corpus and asserts its own subject is in it. Separately,
the exemption arm asserted properties of the `CANONICAL` constant, which are true
no matter what the guard does: swapping the path equality for `endsWith` or
`includes` was 0 red both times, so the arm now reads its own source and pins the
guard's shape.

And a partial revert is not a revert, for the second time today — the first probe
added a skip inside the loop instead of changing what the loop iterates.

Recorded as D-012.

## 2026-09-30 — Issue #176: the Python server's SDK is bounded, and the built server is tested (D-013)
**Duration:** ~2 min · **Branch:** session/2026-09-30-0912-issue-176

- The documented `pip install -e '.[server]'` resolved mcp 2.2.0 and the server crashed on startup, with CI green because nothing built the server. The extra is bounded `<2` (the TS major), and a new test builds the server as `main` does and calls its handlers; it fails on 2.2.0 with the startup error. Porting to 2.x is #177.

**Why this work, this session:** the most serious finding of the fresh-clone Quickstart audit.

**Open questions / blockers:** several smaller audit findings for this repo are recorded for the next session.

**Next session:** the remaining audit findings (allow-list mkdir, gists sample JSON-RPC fields, per-server count lines, repo-stats counting node_modules).

## 2026-09-30T09:29:15Z — #179: two server READMEs claimed 38 and 28 tests

The per-server test-count check only matched a number sitting directly before
"tests", so `# 38 hermetic vitest tests` (filesystem-sandbox) and
`# vitest, 28 hermetic unit tests` (github-gists) were never checked. The real
counts are 185 and 167. The check's safety net was "at least 2 claims found",
which the two other, well-worded READMEs satisfied on their own. The regex now
allows up to three words before "tests", both READMEs carry the runtime counts,
and the test pins *which* servers make a claim rather than how many parsed.
Reverting the regex turns 2 of 11 tests red.

## 2026-09-30T09:31:46Z — #181: a missing allow-list root printed a stack trace

The one-line "refusing to start" framing (#151) wrapped only env-parsing failures.
The allow-list roots are checked afterwards, when the sandbox is built, and that
error went out as a raw stack. A missing root is exactly what the root Quickstart
produces on a fresh machine, because it never created `/tmp/scratch`. The Python
port already refused this in one line. The TS server now gives the same one-liner
(naming the root and saying to create it or drop it from the allow-list). The
Quickstart now runs `mkdir -p` first, and the boot test's table has the new row.
Test count is 188. Merge note: #180 sets the filesystem-sandbox README's count to
185 on the same line; resolve to 188.

## 2026-09-30T09:34:20Z — #182: the gists README's sample requests got no answer

The github-gists README's "Sample client invocation" piped
`{"method":"tools/call",...}` into the server. With no `"jsonrpc":"2.0"` and no
`"id"`, that isn't a JSON-RPC request, and the server silently printed nothing
back, which looks exactly like a hang. Both lines now carry them. A new test
starts the real server, pipes each documented line verbatim, and requires an
answer to each (offline, with the API pointed at a closed local port). It also
checks each line's tool name and argument names against what the server
publishes. Separately, the capture-demo cheatsheet told the operator to pass
`gistId`, but the argument is `gist_id`. It's fixed, and all three stages' printed
arguments are now checked against the servers' declarations. Test count is 172.
Merge note: #180 sets the gists README's count to 167 on the same line, so
resolve it to 172.

## 2026-09-30T09:51:24Z — #185: a .env.example for every server

The portfolio handoff asks every repo for a `.env.example`. Here each server is
its own project with its own environment, and only postgres-readonly had one. The
two filesystem servers, github-gists and the tools bridge now have theirs too,
each listing its variables with the defaults. A new check reads each server's
source for every variable it uses and fails CI if the server's `.env.example`
misses one or lists one nobody reads. It has to recognise four spellings of "read
an environment variable", including postgres's `parseIntEnv("MAX_ROWS")`, which
a plain `process.env` search would miss. This finishes portfolio-ops#80 across
the repos it named.

## 2026-09-30T10:03:11Z — #187: the repo_stats example described a state you can't call it in

The tools bridge's README example claimed its numbers ("16 files") were "real on a
fresh clone". But the example is a call through the server, and the server
needs an install and a build before it can run. At that point the tool, which
skips nothing, also counts `node_modules/` and `dist/`: 1080 files when
measured. The README now says which state its numbers describe and that the tool
excludes nothing, and a new test pins that behaviour. Whether the tool should
skip dependency and build folders is left as an open question for JT.

## 2026-09-30T10:05:53Z — #189: the Python port reported the SDK's version, and its parity claim was false

Sending the same two requests to both filesystem servers turned up two problems.
The Python server told clients its version was 1.28.1, which is the MCP SDK's
version; the package is 0.1.0. Its README also said the two ports' traffic was
byte-identical except for the server name, and a docstring said a CI check would
catch any schema drift. In fact every tool and field description is worded
differently, only the structure matches, and the cited check never looks at
schemas. The server now reports its own version (tested through a real
handshake), a new test compares the two ports' tool structure, and the prose says
exactly what is and isn't identical.

## 2026-09-30T10:07:36Z — #191: the postgres Quickstart copied a .env nothing read

The postgres server's Quickstart copied `.env.example` to `.env` and then started
the server with the database URL typed inline. The server doesn't load `.env` at
all, so the copied file did nothing, and changing a setting in it had no effect.
It also started Postgres with `docker compose up -d`, which doesn't wait for the
database to be ready. The Quickstart now waits (`--wait`) and exports `.env`
before starting, so that file is the one place the settings live. A test pins
both rules. Same class as rag#239.

## 2026-09-30T10:09:42Z — #193: the demo script reported starting a database it never started

`capture-demo --launch-postgres` started the demo database with `spawn()` inside a
try/catch. `spawn()` never throws: a missing program shows up later as an event
nothing was listening for. So with no docker installed, the script printed "docker
compose started; healthcheck passes in ~5s" and exited successfully. Even with
docker, the "~5s" was a guess printed while startup was still running. It now
runs `docker compose up -d --wait` synchronously: success means the database
really is up, and any failure prints the "failed" line. Three tests use a fake
`docker` on the PATH to cover success, failure and a missing docker.

## 2026-10-01 — Issue #195: filesystem-sandbox-py refuses a dangling-symlink root, like the TS port
**Duration:** ~3 min · **Branch:** session/2026-10-01-0835-issue-195

- The Python root check still used `os.path.lexists`, the same pattern #141 fixed in `resolve()`. A dangling-symlink root therefore passed: the server started, published a root that doesn't exist, and refused every call as `outside_allowlist`. The TS port refuses to start in that case. The check now uses `os.path.exists`. Both suites pin the dangling-root case, and the Python test runs through `main()`. Counts updated: py 258 → 261, TS 188 → 189. The revert probe goes red.

**Why this work, this session:** found by this run's hunt; it's an incomplete sibling of #141.

**Open questions / blockers:** none.

**Next session:** two more findings from the same hunt are still unfiled. Both ports accept a regular-file root, and the TS servers don't enforce the `additionalProperties: false` they publish.

## 2026-10-01 — Issue #197: every TS server enforces its published input schema (D-014)
**Duration:** ~15 min · **Branch:** session/2026-10-01-0855-issue-197

- The four TS servers published `additionalProperties: false` and typed properties but enforced none of it, because the TS SDK doesn't validate `inputSchema`. As a result, filesystem-sandbox's `read_file` with an extra `max_bytes: 1` returned the whole file, while the Python port refused it. A small checker, copied byte for byte into each server, now runs before every handler reads `arguments`, and it words its errors the way jsonschema does. A tools/ lock checks that the copies stay identical and that every handler calls the checker. A shared table holds both filesystem-sandbox ports to the same verdicts.
- 39 new tests. Four revert probes all go red, and unwiring a handler fails the lock.

**Why this work, this session:** filed earlier this run from a hunt finding.

**Open questions / blockers:** none. Merge #196 first, then this one, and recompute the fs-sandbox counts after the rebase.

**Next session:** none queued.

## 2026-10-01T08:52Z — #200: write_file made every file owner-only

Both filesystem-sandbox ports write files atomically: write a temp file, then
rename it over the target. The temp file was created with mode 0600, and the
rename carried that mode across. So every file the `write_file` tool created was
readable only by its owner, whatever the umask said, and rewriting an existing
0644 file quietly made it 0600. The plain write it replaced did neither. Now the
temp file is created 0666 so the system applies the umask, and if the target
already exists it keeps that file's permissions (minus setuid/setgid). One shared
table drives both test suites, and every row runs through both the helper and the
real `write_file` tool. Part of the portfolio-wide portfolio-ops#81.

## 2026-10-02 — capture-demo no longer deletes a directory it does not own (#202)

`tools/capture-demo.mjs --sandbox-root <dir>` ran `rm -rf` on whatever it was
given, so `--sandbox-root .` or a typo deleted that tree. It now inspects the
root first and rebuilds only a directory that is empty, doesn't exist yet, or
holds exactly its own layout. Ownership is checked by name and by type, so a
symlink planted at `hello.txt` counts as foreign. Otherwise the run exits 2,
names the first foreign entry, and leaves everything in place. A root that is a
file or a symlink is refused as well. A trailing `--sandbox-root` used to print
"layout at undefined" and fall back to the default. A flag-like value was
treated as the value, which is how `--pause-seconds --skip-stage-1` silently
swallowed the skip. Both are now usage errors. 12 new tests; reverting the
script turns 11 red, and the remaining one is the "rebuild over its own
layout" control.

## 2026-10-02 — an allow-list root that is not a directory is refused, in both ports (#198)

Both filesystem-sandbox ports accepted a regular file as an allow-list root,
even though the Python `Sandbox.create` docstring says each root must be a
directory. Containment still held, because the file was the only path inside
it, but the server started with a root that `list_directory` would then refuse.
Both ports now raise `root_not_a_directory` at start-up. The check runs on the
resolved path, so a symlink to a directory is still accepted and a symlink to a
file is not. A shared table of six root kinds is read by both test suites.
Reverting either port's check turns three of its rows red.

## 2026-10-02 — `Sandbox.create` refuses a bare string, which could allow the whole filesystem (#205)

Found by sweeping the portfolio for public parameters typed as a collection of
strings. `Sandbox.create("/a")` read the string one character at a time. `/`
became an allow-list root, and `a` resolved against the current directory. If
a directory named `a` existed there, `/etc/hosts` resolved as allowed. Both
ports did this. The shipped servers pass the config loader's parsed list and
were not affected, but `Sandbox` is the exported library class. Both ports now
refuse a bare string before resolving any root, and both suites run the same
repro. The TypeScript check looks for a string rather than requiring an array,
so other iterables behave as before.

## 2026-10-02 — run_select returns what the database returned (#207)

Three ways the postgres tool's output differed from the database's answer.
`SELECT u.id, o.id` listed two `id` columns but kept only one value, so the
order id read as the user id. Dates and timestamps without a time zone were
converted through the server's local time zone, so `2024-01-01` became
December 31st on a server in Berlin. And `NaN`/`Infinity` came back as `null`,
indistinguishable from SQL NULL. Now duplicate column names are refused with a
hint to alias them, dates come back as the database's own text, and non-finite
numbers are written by name. The tests run pg's real result parser with the
tool's own settings.

## 2026-10-02 — the TS filesystem sandbox matches the Python port on content and ordering (#209)

The Python port promises identical results to the TS port, and three places
didn't match. TS wrote a lone surrogate as a replacement character and
reported success where Python refuses. TS dropped a leading byte-order mark on
read. And TS sorted listings with the host's locale rules, so the order changed
between machines. The TS port now refuses lone surrogates with Python's exact
message, keeps the BOM, and sorts by code point. A seventh shared table pins all
three in both test suites. A related, harder problem is filed as #210 and not
fixed: the Python server never answers a request containing a lone surrogate,
because the SDK drops it before the server sees it.

## 2026-10-02 — the tools bridge refuses a cwd that isn't a directory, at boot (#212)

#145 made the bridge check `MCP_BRIDGE_CWD` at start-up, but the check only
required an absolute path. A path to a regular file, or to a missing directory,
still started the server and advertised the tool. The call then failed, and in
the missing-directory case the error blamed the node binary. The bridge now
refuses both at boot with one line. It also refuses a bare string in place of
the argument array, which used to run the program with one argument per
character. 6 new tests.

## 2026-10-05 — the Python sandbox answers requests its SDK used to drop (#210, D-015)

A request carrying a lone-surrogate escape, like a path containing `\ud800`,
got no reply at all from the Python filesystem server. The MCP SDK's message
parser rejected the line, logged an internal error, and never answered the
request, so the client waited forever. The server now checks each incoming
line first. If the SDK would reject it, but it is a recognisable request with
an id, the server sends a JSON-RPC error for that id through the SDK's own
output channel. Everything else passes through untouched. Three tests run a
real stdio session. While editing the README I found that the README count
check silently ignores a count line containing a `#` after the number, and
filed it as #215.

## 2026-10-06 — main went red on a race in a test (#223)

Merging #214 turned `main` red. One of its new tests sent a valid request
and then immediately closed the server's input. The MCP SDK cancels any
request still running when its input closes, so the reply only came back when
the handler happened to finish first. Locally that failed 7 times in 20. The
PR's own CI run had just been lucky. The test now keeps the input open until
the replies it checks have arrived, the way a real client does. It passed 30
times in a row. With the wait removed it failed 13 of 30. The two tests that
deliberately end the input right after a bad request still do so: #214
guarantees that answer regardless of timing.

## 2026-10-05 — the README count check can't be switched off by an issue number (#215)

The check that keeps the README's per-server test counts honest skipped any
Quickstart line that had a `#` after the count, such as an issue reference. It
then passed while checking one server fewer, so a line claiming 9999 tests
went green. I found this while editing the README for #214. The check now reads
the number right after the comment marker, and requires exactly one count line
per server, so a deleted or unreadable line fails too. New tests run the
script end to end against edited copies of the real README.

## 2026-10-05 — the Python sandbox's tests can't rewrite committed files (#217)

A guard that fails the test session if any test modifies a committed file was
added to seven Python repos (portfolio-ops#79). This repo's Python server is a
Python test suite too, but it sits in a subfolder, so the port skipped it. It
now has the same guard. A throwaway test that edited the README failed the
session as intended.

## 2026-10-05 — the demo stops presenting a fake gist as real (#219)

The demo-fixture document held a made-up gist ID labelled as a placeholder,
but because it looked like a real ID, the capture script printed it as the
demo's input. Fetching it returns 404. The document now says the gist isn't
pinned yet, and the script says it's using a placeholder until someone pins a
real public gist. Choosing that gist is left to JT.

## 2026-10-05 — the gists server's env template keeps the token optional (#221)

The gists server's env template said the GitHub token is optional for public
gists, but shipped a fake one. Loading the file sent that fake token, so every
public read failed with "Bad credentials". It now ships empty, and a test loads
the template and checks that no token is set.

## 2026-10-06 — the demo checks its database seed against a pinned hash (#225)

The demo script printed a fingerprint of the sample database's seed file, "so
a re-capture can confirm the schema hasn't drifted". Nothing recorded what
the fingerprint should be, so an edited seed just printed a different value
and the demo carried on. The expected fingerprint is now written in the demo
fixture document, the script stops when the file does not match it, and a
test makes sure the two are updated together. The document also notes that
this checks the file, not an already-running database built from an older
copy, and gives the command to rebuild it.

## 2026-10-06 — github-gists' timeout covers the whole response (#227)

The gists server's README promises that a slow GitHub gives a clear timeout
error instead of a hang. The timer was stopped as soon as the response headers
arrived, so a server that sent headers and then stalled left the tool call
waiting forever. The timer now runs until the body has been read, and the same
stalled server now gets a timeout error after about a second.

## 2026-10-06 — postgres-readonly gives up on a silent database (#229)

The read-only Postgres server limits query time with a database-side timeout,
but that setting is only sent after a connection succeeds, and the client
itself waited forever. A database that accepted the connection and then said
nothing left the tool call hanging. The client now gives up connecting after
the configured timeout (at least five seconds) and on a query one second after
the database's own limit. The server README says so.

## 2026-10-07 — github-gists' upstream failures name the request (#231)

Two failures reached the MCP client as text nobody could act on. A refused
connection said only "fetch failed", and a proxy page returned with status 200
said "Unexpected token '<'". Both now name the request: the first becomes
`upstream_unreachable (GET /gists/abc): connect ECONNREFUSED …` and the second
becomes `github_api_error (200 GET /gists/abc): response was not JSON`. The
server README now lists every error message the tools can return.
## 2026-10-07 — the read-only SQL guard understands two more Postgres string forms (#236)

Security fix. The guard that keeps the Postgres server read-only mis-read two
Postgres syntaxes: escape strings (`E'...'`, where `\'` doesn't end the
string) and Unicode-escaped names (`U&"pg\005fsleep"`, which is `pg_sleep`).
With the first, a query that sneaked in `COMMIT; BEGIN READ WRITE; DROP TABLE`
passed the guard and dropped a table on a superuser connection. With the
second, blocked functions ran under a disguise. The guard now reads both the
way Postgres does, and refuses the rarer custom-escape variant outright.
## 2026-10-07 — the filesystem sandbox won't write to its own root folder (#238)

Asking either filesystem server to write a file at the sandbox's root folder
itself (rather than a file inside it) made the safe-write helper create its
temporary file one level up, outside the sandbox, before failing. Both servers
now refuse any write whose target is a folder, before touching the disk, with
the same message the read side uses.

## 2026-10-08 — github-gists refuses a gist id of "." or ".." (#241)

The gists server puts the caller's gist id into the request path after
percent-encoding it, but percent-encoding leaves dots alone. An id of `.` or
`..` therefore became a "this folder" / "parent folder" step that the URL
parser resolved before sending, so the request (with the token attached) went
to the user's gist list or to the API root instead of to a gist. Both answer
successfully, so `get_gist` returned an empty, id-less "gist" rather than an
error. Both tools now refuse those two ids before sending anything.

## 2026-10-08 — github-gists lists a gist's files in the same order everywhere (#243)

The gists server sorted a gist's files using the computer's language settings,
so the same gist came back in a different order on a US machine than on a
Swedish or Danish one. The filesystem server had exactly this problem and was
fixed in #209; the gists server had the same line and was missed. It now sorts
by plain character code, the same order the filesystem server uses.

## 2026-10-08 — the repo's check scripts run from any path (#245)

Each check script under `tools/` decided "was I run directly?" by comparing
two spellings of its own path that only agree when the path has no symlink
and no space. From a symlinked folder (macOS `/tmp` is one) or a folder with a
space in its name, every check did nothing and still reported success. CI's
path has neither, so it never showed. All fifteen scripts now share one
helper that compares the real paths, and a test runs a check from both kinds
of path and confirms it actually checks.
## 2026-10-08 — the Postgres server returns JSON columns exactly as stored (#247)

When a query returned a `json` or `jsonb` column, the server re-read the
document as JavaScript numbers before sending it on. A large id inside a
document, such as `12345678901234567891`, came back as `12345678901234567000`,
a different id. A huge number like `1e400` came back as the word "Infinity",
and a `json` value with a repeated key lost one of its values. The same id in a
plain `numeric` column was already exact. The server now passes the database's
own JSON text through untouched, so clients still get a nested object, now with
every digit intact.
## 2026-10-08 — the Postgres server keeps timestamps to the microsecond (#249)

Postgres stores timestamps-with-time-zone to the microsecond, but the server
turned them into JavaScript dates, which only keep milliseconds. Two events
0.0005 s apart came back with the same timestamp. A date far in the future,
past the year 275760 (allowed by Postgres, not by JavaScript), came back as
an empty value that looked like a missing one. Timestamps now keep every digit
the database stored, in the same format as before. A date JavaScript can't
represent is returned as the database's own text instead of an empty value.

## 2026-10-09 — postgres-readonly's SQL guard lexes three more forms the way Postgres does (#240)

The guard has to know where a quoted string or a comment ends, because
anything it thinks is inside one is hidden from its keyword checks. It got
three cases wrong. A `$` in the middle of a name (`x$y$`) was read as the start
of a dollar-quoted string. A dollar-quote tag with an accented or other
non-ASCII letter (`$é$`) was not recognised. Nested block comments
(`/* /* */ */`) were ended at the first `*/`. Each one let a forbidden call
through. On a superuser connection each also let a stacked `DROP TABLE` or
`CREATE TABLE` run, and I measured all six on a local Postgres 17. All three
now follow Postgres's rules, and all six queries are refused. I checked every
"this should still pass" test case on Postgres first.

## 2026-10-09 — postgres-readonly pins standard_conforming_strings (#252)

The guard reads a `'...'` string the modern, standard way, where a backslash
is just a character. Postgres still lets an administrator switch an old
setting back on per database or per role, so that a backslash escapes the next
quote. With that setting on, the guard and the server disagreed about where a
string like `'\''` ends. A stacked `DROP TABLE` passed the guard and ran; I
measured this on a local Postgres 17. The server now fixes the setting for its
own session before running anything, so the database always reads strings the
way the guard did.

## 2026-10-09 — postgres-readonly refuses functions that run a string as SQL (#254)

Before looking for forbidden words, the guard blanks out what is inside
strings, so that `SELECT 'DROP'` is not refused. A few Postgres functions
(`query_to_xml`, `ts_stat`, `ts_rewrite`, and `crosstab`/`connectby` from an
extension) take a string and run it as a query. Anything forbidden written
inside that string went unseen. Measured on a local Postgres 17, one such query
killed another database session. All five functions are now refused. The
similar functions that take a table name rather than SQL text still work.

## 2026-10-09 — The row limit protects the server's memory too (#256)

The Postgres server caps how many rows it returns (MAX_ROWS, 1,000 by
default). It loaded the entire result into memory first and only then cut it
down. One query asking for 10 rows out of 400,000 wide ones took the server
from 86 MB to 629 MB. It now runs the query through a database cursor and reads
only one row more than the limit; that extra row is how it knows to report
"truncated". The same query now stays at 86 MB and finishes in 32 ms instead of
656 ms.

## 2026-10-09 — The SQL guard is checked against the database's own function list (#258)

The guard's list of forbidden functions had been written by hand. Postgres
marks every function that can have a side effect as "volatile", so I put each
of those 234 functions through the guard. Several got through that are close
relatives of functions already blocked: two variants of `pg_sleep`, one that
writes to the write-ahead log, one that advances an internal counter, and four
that read server configuration files. All eight are now blocked. The sweep is
now a test: every volatile function must be blocked or appear on an allowed
list with a reason, and each reason was checked on a real Postgres 17.

## 2026-10-09 — The schema listing cannot be forged by a table name (#260)

`describe_schema` gives the model a plain-text list of tables and columns, one
per line. Postgres lets a table or column name contain a line break, and a
column default can too. Such a name could therefore add fake lines, for example
a "view" called admin_passwords that does not exist. Any name or default with a
line break or control character is now printed in quotes with the break
escaped, so it stays on one line. Ordinary names print exactly as before.

## 2026-10-12 — The Python filesystem server survives a deeply nested request (#262)

The Python port reads each incoming line once itself, to answer requests the
MCP SDK would otherwise silently drop. A request nested a million levels deep
made that read fail with an error it didn't catch, and the whole server shut
down. Separately, a request containing an enormous number lost its id and
was never answered. A line that can't be read at all is now passed on to the
SDK, which logs it and keeps going. A huge number no longer hides the
request's id, so the request gets an answer.

## 2026-10-12 — The GitHub token can't leak into a tool result (#264)

If `GITHUB_TOKEN` had a line break in the middle (a wrapped paste, say), the
HTTP library refused to send it and printed an error quoting the whole token.
That error went straight back to the client as the tool's result, which is
exactly what this server promises never to do. A token with characters a
header can't hold is now refused at startup, with a message naming the
character but never the token. Any network error text also has the token
blanked out, as a second safeguard.

## 2026-10-12 — `get_gist` says when GitHub cut the file list short (#267)

GitHub returns at most 300 files per gist, and sets a `truncated` flag when
there are more. The tool passed on each file's own "truncated" flag but
dropped the gist-wide one, so a gist with more than 300 files looked
complete. The flag is now in the result, and the docs explain it.

## 2026-10-13 — A password in the GitHub base URL can't leak into a tool result (#269)

The gists server's base URL setting was only checked to start with http or
https. A URL with a username and password in it, the usual way to reach a
proxy that needs a login, started fine, and then every request failed inside
the HTTP library with an error quoting the whole URL, password included. That
error was returned to the client as the tool's result. Such a URL, or one that
can't be parsed at all, is now refused at startup with a message that names
the host but never the password.

## 2026-10-13 — A broken User-Agent setting is caught at startup (#271)

The gists server sends its User-Agent setting as a request header. The
previous fix checked the GitHub token for characters a header can't hold, but
not this setting, which was only trimmed at the ends. A line break or a
non-Latin character inside it let the server start, and then every request
failed with a misleading "upstream unreachable" error. The server now refuses
to start with such a value, naming the character. Values that do work, like a
tab or an accented letter, are still accepted.

## 2026-10-13 — `EXPLAIN ANALYSE` is refused like `EXPLAIN ANALYZE` (#273)

The guard refuses `EXPLAIN ANALYZE`, which runs the query rather than just
planning it, and the README promises exactly that. Postgres also accepts the
British spelling `ANALYSE` as the same keyword, and the guard only knew the
American one, so `EXPLAIN ANALYSE ...` slipped through and ran. Both
spellings are now refused. The inner query was still read-only either way;
this closes a gap in a documented refusal, not a write.

## 2026-10-13 — Both file-server ports list a directory the same way (#275)

The Python port's directory listing added `"size": null` to every folder,
link and special file, while the TypeScript port just leaves `size` out for
those. The Python code even says its output is identical to the TypeScript
one. A client that checks "is there a size?" to spot files would read the
two servers differently. The Python port now leaves the key out too, and a
shared test table checks the whole listing from both sides.

## 2026-10-13 — A very long Postgres timeout no longer makes every query fail instantly (#277)

Setting `STATEMENT_TIMEOUT_MS` to anything above about 24.8 days (2147482647
ms) was accepted at startup, but then every query failed within a few
milliseconds with a "timeout" error. The client-side safety timers added in
#229 use Node's `setTimeout`, which quietly treats any delay that large as
1 ms. Postgres itself also rejects a statement timeout that big. The GitHub
and tools-bridge servers had refused this since #143; this server got its
timers later and missed the limit. A value past it is now refused at startup
with one line naming the limit.

## 2026-10-14 — A huge `MAX_ROWS` is refused at startup instead of breaking every query (#280)

The Postgres server accepted any `MAX_ROWS` up to about nine quadrillion.
Since `run_select` started reading through a cursor, it asks Postgres for
`MAX_ROWS + 1` rows, and Postgres only accepts a 32-bit number there. So a
setting of 2147483647 or more started fine, and then every `run_select`
failed with a SQL syntax error the model never wrote. Values above 2147483646
are now refused at startup with a one-line message, the same treatment the
statement timeout got the day before.

## 2026-10-14 — Cutting an error message short no longer breaks emoji in half (#282)

The bridge server shortens a failed command's error output to 500
characters, and the gists server shortens an upstream error to 200. Both
counted in JavaScript's internal units, where an emoji takes two. When the
cut landed in the middle of an emoji, the result ended in half a character.
The official Python MCP client treats that as invalid JSON and throws the
whole reply away, so the call just hung. A request was enough to trigger it:
the bridge echoes the requested path into its error, so a missing folder name
full of emoji did it. Both servers now cut one unit earlier when the cut
would split a character.

## 2026-10-14 — A very large file-size limit no longer crashes the file server (#279)

The file servers' size limit is accepted up to about 9 quadrillion bytes, and
both ports promise that same range. But reading a file set aside a buffer as
big as the limit, even for a 5-byte file. From about 2 GB up, Node can't do
that in one read, so the TypeScript server crashed outright on the first
read, and at the very top of the range the Python port ran out of memory.
Both now read in 1 MB pieces until they reach the limit or the end of the
file. The limit still works exactly as before, and the accepted range didn't
change.

## 2026-10-15 — Both file servers now accept and reject the same size-limit values (#287)

The two file servers are meant to read the size limit setting the same way.
They didn't in two cases. The Python one accepted the limit written in other
scripts' digits, like Arabic-Indic `٤٠٩٦` for 4096, because its pattern for
"a digit" matched any Unicode digit. The TypeScript one refused to start on
those. In the other direction, the Python one refused a zero-padded value
such as `09007199254740991`. Its check for numbers that are too big counted
the length of the text, leading zeros included, so it called that value too
large when it is the largest one allowed. The TypeScript one accepted it. The
Python server now only takes the digits 0-9 and ignores leading zeros when it
checks the size. Both servers' tests now run these cases from the shared
table.

## 2026-10-15 — The Python file server keeps entry kinds in a folder it can read but not enter (#285)

A folder whose permissions allow reading its names but not opening anything
inside it (mode 0644, which `chmod -R 644` leaves on every folder) listed
every entry as "other" in the Python port, subfolders and links included.
The TypeScript port listed the same folder correctly. The Python code asked
the filesystem about each entry separately, which that permission blocks.
It now takes each entry's kind from the folder read itself, as the
TypeScript port does. A shared test table checks the listing from both sides.

## 2026-10-15 — The TypeScript file server no longer opens `file.txt/..` on a Mac (#289)

On macOS, the TypeScript file server accepted paths like `notes.txt/..` and
`notes.txt/../notes.txt`, which the OS itself rejects with "Not a directory".
It read, listed and even wrote through them. The cause is that macOS's
path-resolving function quietly cleans up `.` and `..` after a file name
instead of failing. The Python server already refused these paths. An
earlier fix had handled the trailing-slash version of this but not these.
Nothing outside the allowed folders was ever reachable. The TypeScript
server now asks the OS whether the path exists exactly as written, the same
check the Python one makes. The shared tests also run with the macOS
behaviour simulated, so CI on Linux catches it too.

## 2026-10-15 — A dropped connection mid-reply now says which request failed (#291)

The gists server's README promises that every error names the request it
made. One didn't: when GitHub (or a proxy in front of it) started a
successful reply and then the connection dropped before the reply finished,
the tool said only `terminated`, which is Node's internal word for it. The
earlier fix for unhelpful upstream errors covered a connection that never
opened and a reply that wasn't JSON, but not a reply that stopped halfway.
It now reads `github_api_error (200 GET /gists/abc): response body could not
be read: ...` with the underlying network code, and a reply that is simply
too slow is still reported as a timeout.

## 2026-10-15 — A column called `__proto__` no longer disappears, or rewrites its row (#293)

The database server hands back each row as a JavaScript object keyed by
column name. JavaScript treats the name `__proto__` specially: assigning
to it changes the object's hidden parent instead of adding a key. So a
column with that name (any query alias, or a table column in quotes)
vanished from every row while the column list still named it. Worse, if
it held JSON, the server mistook the whole row for that JSON value and
printed the value in the row's place: a row with id 7 came back reading
`{"id": 999, "role": "admin"}`. Rows are now built so that every column
is an ordinary key, whatever it is called.

## 2026-10-16 — The gists server refuses a response that is not a gist (#296)

The GitHub gists server trusted that any successful response was a gist. A
proxy or a misconfigured base URL that returned an empty list or empty object
produced a "gist" with no id or link, reported as success. A `null` response
crashed with an error that didn't say which request failed. Both read paths
now check the response's shape and report a clear error naming the request,
the same way they already did for a response that wasn't JSON.

## 2026-10-19 — A database's date style setting no longer blanks every timestamp (#299)

Postgres lets an administrator choose how dates and durations are printed,
per server, database or user. The read-only server's result reader only
understands the default formats. So a user set to a European date style
(`SQL, DMY`, `German`) got every timestamp back as empty, which looks the same
as a missing value. A user set to the ISO duration style got every duration
back as an empty object, which looks the same as zero. The server now fixes
both formats at the start of every connection, as it already did for how
backslashes in strings are read.

## 2026-10-19 — Infinite durations are no longer reported as zero (#301)

PostgreSQL 17 added "infinity" and "-infinity" as possible durations. The
read-only server's duration reader doesn't recognise them and produced an
empty object, which is exactly what a zero-length duration looks like, and
the two infinities looked identical too. They now come back as the words
`"infinity"` and `"-infinity"`, the same way an infinite floating-point
number already does. Ordinary durations are unchanged.

## 2026-10-19 — Lists of exact decimals keep their digits (#303)

A single `numeric` value already came back exactly as the database stored
it. A list of them (`numeric[]`) went through a reader that turned each
element into an ordinary floating-point number. A 20-digit id lost its last
three digits, `1.10` turned into `1.1`, and a very large but finite value
came back as `"Infinity"`. Each element now comes back as the database's own
text, the same as a single value. This was checked against a real
PostgreSQL 17 server.

## 2026-10-19 — An upstream that echoes headers can no longer leak the token (#305)

When GitHub (or whatever sits at the configured base URL) answers with an
error, the gists server passes along a short reason taken from the response.
If that upstream quoted the request's `Authorization` header back, which some
proxies and debug endpoints do, the GitHub token went straight into the error
shown to the MCP client and the model. The reason now has the token replaced
with `[REDACTED]` before it is shortened, so even a token cut off at the
length limit can't leave its first characters behind. This is the same
protection #264 added for network failures.

## 2026-10-20 — The token is redacted from every GitHub error, not one surface at a time (#307)

The #305 fix covered the error reason taken from a non-2xx response. Two
other parts of a gists error also came from the upstream and were passed on
unchanged. One was the "response was not a gist" reason, which quotes a file
name from the response body. The other was GitHub's request-id header. A
proxy that echoes the `Authorization` header could put the token into either
one, and a huge file name produced a 100,000-character error. The error type
itself now removes the token from its reason and request id and limits their
length, so a new error surface gets this protection without needing its own
code.

## 2026-10-20 — Lists of enums, names, ranges and bits come back as lists (#308)

The read-only server relies on the `pg` library to turn Postgres lists
(arrays) into JSON lists, but that library only knows 28 of PostgreSQL 17's
296 list types. Every other one, including a list of any custom enum type,
came back as a single string in Postgres's own `{a,b}` notation. That string
can't be told apart from an ordinary text value that happens to look the same.
The server now asks the database whether such a column is a list type and,
if so, returns it as a JSON list of the database's text, the same as a list
of text already did. The question is only asked when a value could actually
be a list, so ordinary results cost no extra round trip. This was checked
against a real PostgreSQL 17 server.

## 2026-10-20 — A list of boxes is no longer split into fragments (#311)

The #308 change turned Postgres lists into JSON lists by splitting their
text on commas. Postgres lets each type choose its own separator, though,
and the `box` type uses a semicolon because a box's own text contains
commas. So a list of boxes came back as a tidy-looking list of meaningless
pieces such as `"(1"` and `"0);(3"`, which was worse than before. The server
now also asks the database which separator each list type uses. It only
splits lists that use a comma, and returns any other list exactly as the
database wrote it, as it did before #308. This was checked against a real
PostgreSQL 17 server.

## 2026-10-20 — A token with a stray space can no longer slip past redaction (#312)

Code that builds the gists server's config itself, instead of reading it
from `GITHUB_TOKEN`, could pass a token with a space at the end. The network
layer drops that space before sending, so a proxy that echoes the
`Authorization` header sent back the token without it. Redaction was
searching for the version with the space, never matched, and the token
appeared in the error. A token with spaces at either end is now refused when
the client is built, and the error doesn't show the token. That makes the
token the server is configured with the same one it sends. Tokens read from
the environment were already trimmed and are unchanged.

## 2026-10-21 — A base URL with a stray slash, space, `?` or `#` is refused up front (#316)

Code that builds the gists server's config itself could pass a base URL
that ended in a slash or a space, or that contained a `?` or `#`. The
server builds each request by tacking `/gists/<id>` onto the end of that
URL, so these values started up fine and then broke every call. A trailing
slash produced a double-slash path that GitHub answers with "not found". A
trailing space made the network layer reject the URL. A `?` or `#` sent the
request to the API's front page, while the error claimed it had asked for
the gist. All four are now refused when the client is built, the same way
#312 handled a padded token. The environment variable already trimmed
spaces and dropped a trailing slash, and it still does. It now also refuses
a `?` or `#`, and the error names the variable the operator actually set.

## 2026-10-21 — Binary values come back as the database's hex text (#315)

The Postgres server returned every binary (`bytea`) value as a dump of a
Node.js memory buffer, `{"type":"Buffer","data":[1,2]}`. That is exactly
what a JSON column holding the same text looks like, so a client couldn't
tell the two apart. It was also very large: a 100,000-byte value became a
1.5-million-character reply, against about 200,000 for its hex form. Binary
values, and lists of them, now come back as the database's own hex text,
such as `\x0102`. The server also tells each session to use hex output.
Without that, a database or role configured for the older "escape" format
would have changed what the text looks like. This was checked against a
real PostgreSQL 17 server.

## 2026-10-21 — `repo-stats --max-depth` accepts only a whole number (#318)

The small command-line tool behind the internal-tools bridge read
`--max-depth` by taking whatever number the value started with and dropping
the rest. So `2abc` ran as 2, `1e1` ran as 1 instead of 10, and `3.9` ran as
3, and none of them reported an error. That contradicted the tool's own
header, which promises a whole number from 1 to 10 and exit code 2 for bad
input. The value must now be plain digits before the range check, so all
three are refused with the existing message. The MCP tool was never
affected, because the bridge always passes a clean whole number.

## 2026-10-21 — The workflow test no longer passes without checking anything in a folder with a space (#317)

The test that checks the repo's real CI workflow files built its path in a
way that left a space in the folder name as `%20`. In a checkout under a
folder whose name has a space, it therefore couldn't find the workflows
folder. It quietly stopped and reported a pass, even when a workflow file
was broken. It now builds the path the same way the checkers have since
#245. A missing workflows folder now fails the test instead of being
skipped. New tests run the check in a temporary copy whose path has a
space: a broken workflow must fail it, and a clean one must pass. A repo-wide
check also keeps this path-building shape from coming back. It appeared in
only this one place.

## 2026-10-22 — The Python sandbox gives a file its real name on a Mac, as the TS one does (#298)

On a Mac's default disk, which ignores letter case, the two sandbox ports
disagreed about paths typed in a different case from the name on disk. The
TS port asks the operating system for the real path and gets back the name
as it is stored, so `root/f.txt` under a `Root` folder resolved to
`Root/f.txt`. The Python port kept the letters as typed and compared text.
It refused `root/f.txt`, reported `Root/F.TXT` as if that were the file's
name, and, when the allowed folder itself was configured as `root`, refused
even the correctly spelled `Root/f.txt`. On a Mac the Python port now asks
the same system function the TS port uses, at the same four places, so both
give identical answers on every case tried. Linux is unchanged, and it never
had the problem. Paths outside the allowed folder are still refused however
they are spelled. New tests on both sides pin the Mac behaviour. They skip on
the Linux CI machines, which is why the published test counts only grew by
the two Python tests that run everywhere.

## 2026-10-22 — Postgres floats can no longer be rounded by a role setting (#324)

The Postgres server already fixed several session settings on every
connection so that a role or database setting couldn't change how results
came back: the date and interval formats and the bytea format among them.
One setting of the same kind was missing. `extra_float_digits` controls how
many digits the server prints for floating-point values, and the server
reads them from that text. A role with it set to -15 got 1234.5678 back as
1000 and a point (1.23456, 9.87654) as (1, 10). A role at 0, the old
pre-PostgreSQL-12 default, got 0.1 + 0.2 as 0.3. Each looked like an exact
number. The server now sets it to 3 on every connection. On PostgreSQL 12
and later that prints the same shortest exact digits as the default, and on
older servers it is the value that keeps a double exact. Run against a
scratch PostgreSQL 17 cluster, both problem roles now get the same values as
the default role. Two new tests pin the setting. They check that it is
issued before the user's query and that the query never runs if the setting
is refused.

## 2026-10-22 — The workflow checks now read .yaml files as well as .yml (#325)

The repo has three checks that read its GitHub Actions workflow files: one
that they parse, one that every job has a time limit, and one that a newer
push cancels an older run. Each had its own copy of the code that finds the
files, and each copy only looked for names ending in `.yml`. GitHub also runs
files ending in `.yaml`, so a broken or unlimited workflow with that ending
would have passed all three checks. That can't happen today because the repo
has only one workflow, `ci.yml`, but the next one could have been named
either way. The file-finding code now lives in one shared place and accepts
both endings. Each check uses it, and a test makes sure none of them goes
back to a private copy. New tests give each check a bad `.yaml` file, a
folder holding only `.yaml` files, and look-alike names such as
`old.yml.bak` that must still be ignored.

## 2026-10-22 — Two settings that were quietly patched up are now refused (#326)

The demo-recording script's `--pause-seconds` option accepted almost
anything. `0x2` was read as 2 seconds, `1e0` as 1, and `2s`, `abc`, an empty
value or `-1` gave no pause at all, all without an error. It now accepts only
a plain number of seconds such as `2` or `0.5`. Anything else stops the
script with exit code 2 and a message naming the option. Separately, the
gists server's base URL could hold a tab, line feed or carriage return in
the middle. The URL parser silently deletes those, so `/api<tab>v3` was sent
as `/apiv3` without a word. The earlier fix (#316) only caught such
characters at the ends of the value. The server now refuses them anywhere,
with the same kind of error, whether the URL comes from the environment or
from code. A percent-encoded tab, the legitimate way to write one, still
works.

## 2026-10-23 — A gist response missing its link, or with wrong-typed fields, is now refused (#332)

The gists server already refused a 200 response that wasn't a gist at all
(#296), but it only checked for an `id` and a `files` list. A response with
no `html_url`, or with `html_url` set to a number, was still returned as a
successful gist with the link missing or wrong. The same went for a numeric
`description` or a numeric file `language`. Both tools promise those fields
as text. The server now also needs `html_url` to be a non-empty piece of
text, and turns away a `description` or `language` that is there but is
neither text nor null. Leaving those two out is still fine, because they
are reported as null. The error is the same one #296 gives, and it names
the request. One loose end remains and has no issue yet: the `public` flag
is still converted rather than checked, so the text `"false"` reads as
public.

## 2026-10-23 — The Postgres guard now refuses xml2's xpath_table (#330)

Earlier (#254) the Postgres server's query guard learned to refuse functions
that take a piece of SQL as a text argument and run it, such as
`query_to_xml` and `crosstab`. The guard skips over the contents of quoted
text when it looks for dangerous calls, so a dangerous call hidden inside
such an argument was invisible. The xml2 extension's `xpath_table` belongs
to the same group, but it was missed. Its arguments are pasted into a query
and run. On a scratch PostgreSQL 17 cluster, one such query passed the guard
and killed another database session. Another deleted rows from a table
through a separate dblink connection, a real write through the "read-only"
server. The guard now refuses `xpath_table` however it is spelled. To check
nothing else in the group was missed, every extension that ships with
PostgreSQL was installed and searched for code that runs SQL. `xpath_table`
was the only new one. The other xml2 functions and the built-in `xpath` and
`xmltable` still work. Eighteen new tests cover the refused spellings and
the allowed functions.

## 2026-10-23 — Contrib extension functions that change storage are now refused (#331)

The Postgres server's read-only guard had been checked against every built-in
function that can have side effects (#258), but not against functions that
optional extensions add. Two of those got through. pg_surgery's
`heap_force_kill` permanently deleted rows from a table even in a read-only
session, taking a test table from five rows to three, and `heap_force_freeze`
ran the same way. pg_buffercache's `pg_buffercache_evict` pushed pages out of
the shared memory cache that every session on the server uses. The guard now
refuses both families, including the PostgreSQL 18 variants of the evict
function. A new list holds all 140 such extension functions from a server
with every extension installed. A test requires each one to be either refused
or named in an allowed group with a written reason, so a new extension
function cannot slip through unnoticed. While doing this I found that
pg_walinspect can read rows written in other databases on the same server, by
reading the server's write-ahead log. Whether to block it is a separate
decision, so it is filed as #333.

## 2026-10-23 — The gists server now checks the public flag instead of guessing it (#335)

The previous fix (#332) checked the gist fields the tool returns, but it
left the `public` flag alone. That flag was still converted rather than
checked: a reply where `public` was the text `"false"` came back as a
public gist, and a reply with no `public` at all came back as a secret one.
GitHub always sends this flag as true or false. Now any other value is
refused with the same "response was not a gist" error, and that error
names the request. Real true and false values come back exactly as before.
Eight new tests cover this. When the fix was undone, the six refusal tests
failed and the two true/false checks still passed. The per-file and
gist-level `truncated` flags are still converted the same way. Those are
optional, so they need a slightly different rule, and they are left for a
later change.

## 2026-10-26 — The gists server refuses a base URL that fetch would rewrite (#339)

The base URL setting already refused tabs and line breaks inside it (#326),
because the URL parser deletes them and the request would go somewhere the
operator never wrote. Two other shapes did the same thing and were still
accepted: a backslash, which the parser treats as a `/`, and a `.` or `..`
path segment, which the parser resolves away along with the folder before
it. With a base URL of `/api/../v3`, a test server received the request,
and the token with it, at `/v3/gists/abc123`. Both shapes are now refused at
startup, whether the value comes from the environment or from code. Dots
that are part of a name, like `.hidden` or `v..3`, are sent as written and
still work. There are 29 new tests. When the fix was undone, the 25 refusal
tests failed and the four dot-in-a-name checks still passed.

## 2026-10-26 — The gists server checks the truncated, size and content fields too (#340)

The last fix (#335) stopped the server guessing the `public` flag, but the
same guessing was still done for three other fields in a gist reply. A
`truncated` flag sent as the text `"false"` was read as true, so a complete
gist or file was reported as cut short. A file size that was not a number
was quietly replaced with one the server worked out itself. And file content
that was not text came back as no content with `truncated: false`, which
tells the client the file is complete and empty. All of these are now
refused with the same "response was not a gist" error, naming the request.
Replies that leave these fields out, or send them correctly, come back
exactly as before. There are 25 new tests. When the fix was undone, the 20
refusal tests failed and the five checks on correct replies still passed.

## 2026-10-26 — repo-stats no longer reports an unreadable folder as empty (#341)

The bridge server's sample `repo-stats` tool already refused a folder that
does not exist and a path that is not a folder. A folder it was not allowed
to read was treated differently: it answered "0 files" and reported success,
exactly like an empty folder. It now stops with an input error saying the
folder is not readable. Folders it cannot read further down the tree are
still skipped, and everything else is still counted; reporting those is a
separate decision about the output format. One related message was also
wrong: a folder inside a parent the tool could not open was reported as
"does not exist" while it was there. That now says "not readable" too.
Other failures, such as a path too long to exist, keep their old message;
an older test on long emoji paths caught my first attempt at this. There
are 8 new tests. When the fix was undone, the 3 new refusal tests failed and
the 5 checks on unchanged behaviour still passed. The README example's file
count went up by one for the new test file.

## 2026-10-26 — repo_stats refuses a root it can list but not search (#345)

The fix for #341 made an unreadable root an error. A root with read but not
search permission (mode 444) still got through: listing it works, but reading
each file's size and opening each subfolder fails, so the tool answered with
the right file names, zero bytes and no subfolders, and exit 0. It now checks
both permissions on the root before walking it and refuses with the same "not
readable" message. Folders further down are still skipped as before. Three new
tests; two fail without the fix and the third checks the nested case.

## 2026-10-27 — run_select and sample_rows cap result bytes, so one huge value no longer crashes the server (#347)

The Postgres server limited how many rows a query could return but not how
big they were. One query, `SELECT repeat('x', 600000000)`, produced a value
too long for Node to hold as a string. The error happened inside the database
driver, where nothing catches it, so the whole server exited. A 400-million
character value did come back, but only after the process grew to almost
2 GB. There is now a `MAX_RESULT_BYTES` setting (16 MiB by default), and the
database enforces it: the query runs inside a wrapper that keeps a running
total of each row's size and fails as soon as the total passes the cap, before
the oversized row is sent. The tool returns an error naming the cap, and the
server stays at about 80 MB. `sample_rows` has the same limit. Two details
matter for safety. The row is measured as a whole, so a column that happens
to be called `s` cannot stand in for it. And a query with unbalanced
parentheses is refused, because it could close the wrapper early and skip the
check. Normal results came back byte-for-byte the same across 23 kinds of
query. `EXPLAIN` output is not covered and can still crash the server; that is
reported separately. There are 52 new tests (901 to 953). With the fix undone
at the call sites, 23 failed and the helper and control tests passed.

## 2026-10-27 — huge EXPLAIN plans and error messages no longer crash the Postgres server (#350)

The size cap from #347 works by running the query inside a wrapper that the
database checks. Two kinds of reply bypassed it. `EXPLAIN` cannot be wrapped,
and Postgres writes constants into the plan text, so `EXPLAIN VERBOSE` of a
600-million character string still crashed the server. Casting such a string
to a number crashed it as well, because the database's error message repeats
the whole value. The server now reads the small header in front of every
message the database sends, which states the message's size, before the
driver reads the message itself. If one message is bigger than the cap plus
64 KiB, or the plan lines of an `EXPLAIN` add up to more than the cap, the
server drops the connection at that header and returns an error naming the
limit. Memory stays around 54 MB, where it used to reach 1.7 GB or exit. The
second check does not apply to normal queries, because the database already
enforces their cap, and counting bytes on the wire would wrongly refuse
results the cap allows. Results were identical before and after for the
queries compared. There are 16 new tests (953 to 969). They use a small fake
database, so they run in CI. With the fix undone, 13 of the 16 failed and the
other 3 are controls.

## 2026-10-27 — tests pin that a dropped database connection is an error, not a crash (#352)

Before #351, the Postgres server crashed if the database closed its connection
in the middle of a query without first sending an error message. A backend
process that dies or a network reset both do this. The driver raised an error
event that nothing was listening for, and the process exited without
answering. This was reproduced on a local PostgreSQL 18 by killing the backend
mid-query. An administrator's `pg_terminate_backend` and a fast database
restart did not crash even then. The database sends an error message first,
and the server closes its side before the connection drops. #351 added a
listener for its own reasons, and that also fixed this crash. So this change
adds only tests and a README note. A small fake database closes the
connection mid-query in three ways, and the tests check that each tool returns
an error naming the drop and that the next call works on a new connection. One
test starts the real server process, so a missing listener fails as a test
rather than only as a warning. There are 12 new tests (969 to 981). With the
listener removed, the two process-level tests for a silent close failed. The
other arms reported 7 unhandled errors, which also fail the run.

## 2026-10-28 — The SQL guard now ends a `--` comment where Postgres does (#354)

Postgres ends a `--` comment at either a line feed or a carriage return. The
guard only stopped at a line feed. Everything after `--` plus a carriage
return therefore looked like a comment to the guard, but Postgres ran it.
On a local Postgres 17 cluster, an `EXPLAIN` with a stacked `DROP TABLE`
passed the guard and dropped the table. A hidden `pg_sleep(2)` also ran,
for two seconds. Both scanners that skip comments now use one shared rule
that stops at either character, and both inputs are refused. 23 new tests.
I checked Postgres's other character classes and found no other place where
the guard reads less as code than Postgres does. PR #356.

## 2026-10-28 — A multi-line escape string could hide an attack from the SQL guard (#357)

Postgres joins two quoted strings across a line break into one, and a string
marked with `E` keeps its backslash rules across that break. The read-only SQL
guard did not: it read the second line as a plain string and skipped over the
real SQL that followed, so a hidden `DROP TABLE` or `pg_sleep` passed. Measured
on PostgreSQL 17, a `pg_sleep(2)` hidden this way ran for two seconds before the
fix and is refused after it. All four of the guard's scanners now share one
rule that follows the continuation. PR #358.

## 2026-10-29 — A comment between the halves of a multi-line escape string no longer hides SQL (#359)

Postgres joins two quoted strings across a line break even when a `--`
comment sits in the gap, because it treats that comment as whitespace. Last
session's fix (#357) only joined them across plain whitespace. With a comment
in the gap, the guard read the second half as a plain string, and a hidden
`pg_sleep(2)` passed it and ran for two seconds on a local Postgres 17. The
guard now steps over `--` comments in that gap and still requires a line
break. A `/* */` comment still ends the string, which matches Postgres. I ran
30 kinds of gap through both Postgres and the guard. Before the fix 18 of
them disagreed. After it none do. 36 new tests. PR #360.

## 2026-10-29 — A block comment can no longer make the guard join two strings Postgres keeps apart (#361)

The guard reads a query twice. On the second read, a `/* */` comment has
already been replaced by a space. After a backslash-escaped string, that
space and a line break made the guard join the next quoted string onto the
first, which Postgres never does. One query hid a `pg_sleep` from the guard
this way, but Postgres refuses it as a syntax error, so nothing ever ran. The
guard now refuses any query in that shape. I recorded the guard's verdict on
5.2 million generated queries before and after the change. Nothing it refused
before is accepted now, and the 8 queries newly refused are all ones Postgres
rejects. Every new test row was checked against a local Postgres 17. 60 new
tests. PR #362.

## 2026-10-30 — `sample_rows` now goes through the same guard as `run_select` (#363)

`sample_rows` builds its own `SELECT * FROM "schema"."table" LIMIT n` and
never ran it past the SQL guard. The guard refuses three config-file views by
name: `pg_hba_file_rules`, `pg_ident_file_mappings` and `pg_file_settings`.
On a local Postgres 17 over a superuser connection, `run_select` refused all
three, but `sample_rows` on the same views returned rows from `pg_hba.conf`
and `postgresql.conf`. `sample_rows` now runs the guard on the query it builds
before it connects. I ran every one of the 211 tables and views in a fresh
Postgres 17 through both tools. Before the fix, 5 got different answers from
the two tools. After it, none do. One side effect is that a user table whose
name is a forbidden word, such as `lo_items`, is now refused by `sample_rows`.
`run_select` already refused it. 11 new tests. PR #364.

## 2026-10-30 — `describe_schema` now has the same size cap as the other two tools (#366)

`MAX_RESULT_BYTES` capped `run_select` and `sample_rows`, but not
`describe_schema`. A table whose column defaults held millions of control
characters made one listing hundreds of megabytes long, because each control
character is written as a six-byte escape. On Node 25 that crashed the
server, and on Node 20 and 22 the call was never answered. Both catalog
queries now run inside the same Postgres-side size cap, and the listing is
counted as it is built, after the escaping. On a local Postgres 17 with a
1 MiB cap, the four-column repro went from a 7.2-million-character reply to
the cap error. At the default cap, the full 16.5M-character version now gets
a short error, and the server keeps answering. Listings of ordinary schemas,
including `pg_catalog`, are byte-for-byte the same as before. 8 new tests.
PR #367.

## 2026-12-01 — the four server lockfiles no longer pin runtime packages with known advisories (#368)

Each TypeScript server's committed `package-lock.json` pinned runtime packages
that have since had security advisories published, so cloning the repo and
running `npm ci` installed them. On a clean copy of main, `npm audit
--omit=dev` reported 10 vulnerabilities in each of the four servers (2
critical), and plain `npm audit` reported 27. I ran `npm audit fix` without
`--force` in each server and committed the four lockfiles; no `package.json`
changed. Afterwards `npm audit --omit=dev` reports 0 in every server and
`npm audit` reports 6. Those 6 are all under the test runner and need Vitest
4, a major-version bump, which is filed as #369 for a decision. The MCP SDK
moved from 1.29.0 to 1.32.2 inside its existing `^1.5.0` range. I checked that
the protocol version each server negotiates is unchanged by sending
`initialize` with six different requested versions to all four built servers
on both trees: all 24 answers match. Lint, typecheck, tests and build pass in
all four servers. One thing to know: on a Mac the filesystem-sandbox suite
runs 320 cases where the recorded count is 307, because 13 cases only run on a
case-insensitive macOS volume. That is true on main as well, and 307 is the
number Linux CI measures. No new test, since the change is lockfile data.
PR #370.

## 2026-12-09 — the Python filesystem server no longer drops the answer to a rejected last request (#371)

CI on `main` went red on a commit that changed no Python. The failing test
was not merely flaky: the Python filesystem-sandbox server had a race. When a
request the SDK refuses to parse (for example one containing a lone surrogate
escape) is among the last lines of input, the server writes the error answer
from a separate task. The server told the SDK that input had ended as soon as
stdin ended, the SDK then closed its output stream, and an answer that had not
been sent yet was lost; the server exited 1 with a traceback. The input filter
now waits until every such answer has been handed over before it reports end
of input, and a closed output stream can no longer crash the forwarding task.
Measured with the SDK version CI installs (mcp 1.30.0): sending the test's
three lines and closing stdin at once failed in 1 of 600 sessions on Python
3.11 and 4 of 600 on 3.12 before the change, and in 0 of 600 on each after it.
With twenty such requests at the end of input, the old code failed in 200 of
200 sessions and the new code answers all of them in order. The TypeScript
port does not have this problem; 600 sessions against the built server all
answered. Five new tests, including one that forces the losing order with a
deliberately slow stdout; it fails every time against the old code. PR #372.

## 2026-12-21 — the read-only Postgres server refuses pg_walinspect (#333)

The SQL guard allowed `pg_walinspect`'s four functions. WAL is shared by
every database in a cluster, so a session connected to one database could
read rows written in another. Measured on a throwaway PostgreSQL 18.0
cluster: after a row was inserted in a second database, a query on
`pg_get_wal_block_info(...).block_data` run through the server's own
`runSelect` from the `postgres` database found it. The guard now refuses
that query.

The issue proposed four whole-word entries. The fix uses three narrow name
prefixes instead (`PG_GET_WAL_RECORD`, `PG_GET_WAL_STATS`,
`PG_GET_WAL_BLOCK_INFO`), because PostgreSQL 15's version of the extension
has two more functions, `pg_get_wal_records_info_till_end_of_wal` and
`pg_get_wal_stats_till_end_of_wal`, and a whole-word entry does not match a
longer name. A single `PG_GET_WAL_` prefix would have been too broad: it
refuses three core functions that only report replay or summarizer state.
Those stay allowed and a test pins that.

Sixteen new test cases; the contrib lock no longer allowlists the four
names. With the guard restored from main, 11 tests fail and the 9 controls
pass. The suite is 1149 passed. Not verified: the two PostgreSQL 15 names
were taken from the documentation, not run on a PostgreSQL 15 server. Left
alone: `pg_available_wal_summaries` and `pg_wal_summary_contents`, which
list changed blocks across the cluster but return no row data. PR #373.
