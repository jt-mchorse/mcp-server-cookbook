# mcp-server-cookbook
> Four production-pattern MCP servers — Postgres read-only, filesystem sandbox, API-with-auth, internal-tools bridge — each with explicit security notes and example clients. Local-first; aligned to current MCP spec.

![CI](https://github.com/jt-mchorse/mcp-server-cookbook/actions/workflows/ci.yml/badge.svg)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

## What this is

A cookbook of small, opinionated MCP server implementations. Each lives in
its own subdirectory (`servers/<name>/`) with its own `package.json`,
README, threat model, and tests, so each is independently installable and
independently grep-able. Servers don't share runtime code — they're
patterns, not a framework.

The point isn't to wrap every possible API with an MCP server. It's to
demonstrate four distinct patterns of *agent ↔ external system* mediation
that come up in real LLM applications, with the security work done
visibly:

1. **Read-only data access** to a stateful system — `postgres-readonly`.
2. **Sandboxed filesystem access** with an explicit allow-list — `filesystem-sandbox` (TS) + `filesystem-sandbox-py` (Python parity).
3. **API wrapper with auth** for a SaaS tool integration — `github-gists`.
4. **Internal-tools bridge** wrapping a small custom CLI — `internal-tools-bridge`.

Each subdirectory's README leads with the threat model — what the server is
defending against, what it isn't, and where the operator's responsibility
starts. Every defensive measure is visible in code (no security-through-
obscurity), and every server uses defense in depth (no single point of
failure).

## Architecture

See [`docs/architecture.md`](docs/architecture.md) for the cross-server
layout, the shared conventions, and the design decisions behind each
one (D-002…D-015). Per-server design and threat model live next to the
server itself.

## Quickstart

Each server is independently runnable.

**`postgres-readonly`** — read-only Postgres MCP server with three tools
(`describe_schema`, `run_select`, `sample_rows`) and a defense-in-depth
SQL guard. Brings up a sample DB via Docker compose:

```bash
cd servers/postgres-readonly
docker compose up -d --wait                              # sample DB on :5433; waits for pg_isready
npm install && npm run build
DATABASE_URL=postgresql://mcp_reader:mcp_reader@localhost:5433/bench npm start
```

**`filesystem-sandbox`** — filesystem MCP server with three tools
(`list_directory`, `read_file`, `write_file`) constrained to an
operator-defined allow-list. Symlink-safe, path-traversal-rejecting,
mandatory allow-list at boot. No external setup:

```bash
cd servers/filesystem-sandbox
npm install && npm run build
mkdir -p /tmp/scratch /tmp/uploads   # every allow-list root must exist
MCP_FS_SANDBOX_ALLOWLIST=/tmp/scratch:/tmp/uploads npm start
```

**`github-gists`** — SaaS-API-wrapper MCP server with two tools
(`get_gist`, `update_gist_file`) over the GitHub Gists REST API. Token
auth via `GITHUB_TOKEN`; redaction at error boundaries so the bearer
value never appears in tool results, error messages, or logs. Demonstrates
the cookbook's auth-token pattern. No external setup beyond the token:

```bash
cd servers/github-gists
npm install && npm run build
GITHUB_TOKEN=ghp_yourTokenWithGistScope npm start
```

API error responses follow the contract `github_api_error (<status> <endpoint>): <reason> | request-id=<X-GitHub-Request-Id> rate-limit-remaining=<n> rate-limit-reset=<unix-epoch> retry-after-seconds=<n>` — non-null diagnostic fields are appended in that order; missing headers are omitted (no `field=null` noise), so a non-GitHub-API path or a 5xx with headers stripped renders the unchanged base message.

**`internal-tools-bridge`** — wraps an in-repo CLI as a structured-args
MCP tool. The bundled CLI is `bin/repo-stats.mjs` (dep-free Node;
returns file counts by extension and total bytes for a directory).
The interesting code is `src/bridge.ts`: a `child_process.spawn` helper
that is shell-free (`shell: false`, array argv), runs only allow-listed
binaries, scrubs env to a documented passlist, caps stdout/stderr at
1 MiB, and SIGKILLs on a 10-second timeout. Demonstrates the
cookbook's internal-CLI-as-MCP-tool pattern. No external setup:

```bash
cd servers/internal-tools-bridge
npm install && npm run build
npm start
```

**`filesystem-sandbox-py`** — Python parity port of `filesystem-sandbox`
(#5). Same threat model, same tools, same security primitive, exposed
via the official `mcp` Python SDK. The security primitive is itself
dep-free — the MCP SDK is needed only to run the server, not to
exercise the tests:

```bash
cd servers/filesystem-sandbox-py
python -m venv .venv && . .venv/bin/activate
pip install -e '.[server]'
mkdir -p /tmp/scratch
MCP_FS_SANDBOX_ALLOWLIST=/tmp/scratch mcp-filesystem-sandbox-py
```

Test suites are hermetic (no Docker / no network needed). Each number is
the **test-case count the command beside it prints** — not a count of test
functions, which is roughly half as many once parametrized tables are
expanded. `tools/test-counts.json` is the recorded value, each server's own
CI job re-measures it after running its suite, and `tools/check-readme.mjs`
holds these lines to it (#166).


```bash
cd servers/postgres-readonly      && npm install && npm test    # 1133 SQL-guard (+ SELECT-INTO, EXPLAIN ANALYSE spelling, comment-merged-keyword, CR-terminated `--` comment, E-string newline-continuation (incl. a `--` comment separator, and a block comment refused where only the stripped text would join), backslash-quote-split, E-string & U&-identifier lexing, $-in-identifier / non-ASCII dollar-tag / nested-comment lexing & side-effect/admin-function guards incl. adminpack pg_file_*/pg_logdir_ls + signal/promote/wal-replay/log-backend-memory-contexts + backup/rotate-logfile/export-snapshot + replication-slot advance/consume/copy + pg_sync_replication_slots + catalog/index-maintenance pg_import_system_collations/brin/gin/pg_prewarm/autoprewarm/pg_truncate_visibility_map + XID-assigning txid_current/pg_current_xact_id + large-object lowrite/loread + SQL-string executors query_to_xml*/ts_stat/ts_rewrite/crosstab/connectby/xpath_table) + public-surface + sample_rows through the same guard (every PG17 relation gets run_select's verdict) + cfg-validation + describe_schema type-resolution + non-string-identifier guards + handler isError-contract + boot-config-failure (spawned; one actionable line, not a stack) + numeric-env grammar (MAX_ROWS/STATEMENT_TIMEOUT_MS reject unit suffixes, scientific notation, separators and precision-losing magnitudes) + DATABASE_URL whitespace (a padded connection string resolves to the same host as the unpadded one; a blank one is refused exactly like an unset one, because `pg` reads ` postgres://…` as a keyword/value string and connects elsewhere as the OS user) + run_select/sample_rows payload fidelity (duplicate column names refused, date/timestamp returned as the database text under any TZ, NaN/Infinity named rather than null, json/jsonb returned as the database text so a big int or 1e400 inside a document is not re-rounded, timestamptz keeping its microseconds and a year past JS Date range instead of null, PG17 infinity/-infinity intervals named rather than {} like a zero interval, numeric[] elements returned as the database text like scalar numeric rather than re-rounded doubles, arrays of element types pg does not parse -- enum[], name[], range[], "char"[], bit[] -- returned as arrays rather than one array-literal string, while box[] and any other array whose element type's delimiter is not a comma keeps the database text instead of being split on the commas inside each element, bytea and bytea[] returned as the database hex text rather than a Node Buffer dump identical to a json value of that shape) + silent-database bound (a loopback host that accepts and never answers) + session pins (standard_conforming_strings = on, DateStyle = ISO, IntervalStyle = postgres, bytea_output = hex and extra_float_digits = 3 before the query) + run_select cursor (MAX_ROWS + 1 rows fetched, never the whole result) + every VOLATILE pg_catalog function refused or allowed for a stated reason + every VOLATILE contrib-extension function refused or allowed for a stated reason (pg_surgery heap_force_* and pg_buffercache_evict* refused) + describe_schema line integrity (a name or default with a newline is JSON-quoted) + STATEMENT_TIMEOUT_MS upper bound (refused past 2147482647, where the client timers overflow setTimeout and fire after ~1ms) + MAX_ROWS upper bound (refused past 2147483646, where the cursor's FETCH count leaves Postgres's 32-bit range) + `__proto__` column (an own key of every row, not the row's prototype) + MAX_RESULT_BYTES (a 600M-character value is an isError naming the cap, not a crash; enforced in Postgres through a subquery wrapper that refuses unbalanced parentheses; describe_schema's catalog queries run inside it too, and its listing is counted after control characters are quoted) + wire byte guard (an EXPLAIN plan or an error message carrying a huge value is an isError, not a crash; read from message headers on a loopback fake Postgres) + connection drop (a backend that dies, a reset or an administrator's termination mid-query is an isError, and the next call is answered on a new connection; one arm spawns the server) tests
cd servers/filesystem-sandbox     && npm install && npm test    # 307 sandbox (+ leaf-symlink write-path guard, + directory write target refused, + dangling-symlink root, + non-directory root with a shared table with the Python port, + bare-string roots refused) + tool (+ non-string content typeof guard) + config (+ MAX_BYTES grammar parity) + max-bytes value-domain parity (shared table with the Python port) + config trim-set parity (shared codepoint table with the Python port) + resolve() parity (shared path table with the Python port) + error-message parity (shared table with the Python port) + tool-args schema enforcement (shared table with the Python port) + public-surface + atomic-write (+ NAME_MAX-basename temp-name, + umask-honouring file mode with a shared table with the Python port) + boot-config-failure (spawned; one actionable line, not a stack, incl. a missing allow-list root) + content parity (shared table with the Python port: lone-surrogate write refused, BOM kept, code-point listing order, no size key on a non-file entry, kinds kept in an unsearchable directory) + bounded read under a growing file + read cap is a bound not an allocation (a 5-byte file reads under caps 2**31-1 .. MAX_SAFE_INTEGER; exact across chunk boundaries) tests
cd servers/github-gists           && npm install && npm test    # 430 config + client (redaction + rate-limit diag + cfg validation + filename-trim + non-string gist_id/filename/description typeof guard + single-read-Response error body + capped JSON error message) + timeoutMs setTimeout-clamp upper bound (env grammar + programmatic) + error-message-format + boot-config-failure (spawned; one actionable line, not a stack) + numeric-env grammar (TIMEOUT_MS refuses hex/scientific notation, which bare `Number()` accepted) + diagnostic-header grammar (the same gate on GitHub's rate-limit headers, mapping to `null` instead of throwing; `0x10` no longer reads as a rate-limit of 0) + tool + public-surface + README sample requests (spawned; each documented line is answered) + stalled-body timeout (a loopback server that stalls after the headers) + upstream-failure messages (a refused loopback port and an HTML 200 name the request) + dot-segment gist_id (`.`/`..` refused before fetch resolves them) + file order (by code point, not host-locale collation) + token never echoed (a CR/LF token refused at boot, fetch-failure text and an upstream error body that echoes the Authorization header redacted) + gist-level truncated flag (a 300-file list says it is partial) + base URL fetch refuses (credentials or unparseable, refused at boot without echoing them) + User-Agent header gate (a value fetch refuses is refused at boot; the accepted ones reach a loopback server) + error text capped on a code point (an emoji the 200 cap splits no longer leaves a lone surrogate a Python MCP client refuses to parse) + body read cut off (a 2xx the peer drops mid-body names the request, not bare `terminated`) + gist response shape (a 2xx JSON body that is not a gist, or whose `html_url`, `description`, `public`, `truncated` or file `language`, `truncated`, `size` or `content` is the wrong type, names the request instead of passing as a gist) + API error text sanitized (the token is redacted from, and a cap put on, every reason and request id an error carries) + padded token refused in a built config (fetch strips the space, so the echoed token escaped redaction) + base URL join shape (a trailing slash, padding, `?` or `#` in a built config, or a TAB, LF or CR anywhere in it, refused at boot; an accepted prefix requests the path it names) + base URL path rewrites (a backslash or a `.`/`..` segment, which fetch resolves into another path, refused at boot) tests
cd servers/internal-tools-bridge  && npm install && npm test    # 98 bridge + tool + repo-stats --max-depth integer grammar + repo-stats unreadable or unsearchable root (exits 2 instead of reporting zero files or zero bytes; a nested unreadable directory is still skipped) + public-surface + repo-stats-readme-lock + timeoutMs setTimeout-clamp upper bound + spawned-server boot-config + stderr capped on a code point (spawned; an emoji path the 500 cap splits no longer leaves a lone surrogate) tests (no shell, env scrub, output cap, wall-clock-bound timeout, validateConfig at boot AND at first use, cwd must be an existing directory, args must be an array)
cd servers/filesystem-sandbox-py  && pip install -e '.[dev]' && pytest  # 373 sandbox (+ directory write target refused, + dangling-symlink root, + non-directory root with a shared table with the TS port, + bare-string roots refused) + tool (+ non-string content typeof guard) + config (+ MAX_BYTES grammar parity) + max-bytes value-domain parity (shared table with the TS port) + config trim-set parity (shared codepoint table with the TS port) + resolve() parity (shared path table with the TS port) + tool-args parity against jsonschema (shared table with the TS port) + error-message parity (shared table with the TS port, + lone-surrogate rows and a transport-encodability property) + public-surface + atomic-write (+ NAME_MAX-basename temp-name, + filesystem-byte name-encoding with a shared surrogateescape-range table, + umask-honouring file mode with a shared table with the TS port) + isError-parity (wire-level, SDK-major-stable) + server-builds-on-the-bounded-SDK + ruff-config-scope + content parity (shared table with the TS port, + no "size": null on a non-file listing entry, + kinds kept in an unsearchable directory) + undeliverable-request answers (a real stdio session, + a request nested too deep to decode, + last-line answers written before the SDK closes its write stream) + committed-files session guard + bounded read under a growing file + read cap is a bound not an allocation (MAX_SAFE_INTEGER no longer raises MemoryError; exact across chunk boundaries) tests
```

Wiring into Claude Desktop, the Claude Code CLI, or your own MCP client is
documented in each server's README, alongside the threat model.

### Spec alignment

The MCP spec revision and the pinned `@modelcontextprotocol/sdk`
version every server agrees on are declared in
[`docs/spec-version.md`](docs/spec-version.md). The `spec-version`
CI job runs `tools/check-spec-version.mjs` on every PR and fails if
any server's `package.json` drifts from the doc, or if the servers
disagree among themselves. The bump procedure is in the same doc
(read the SDK release notes, update doc + every server in one PR).

## Benchmarks / Results

This repo doesn't carry benchmark numbers — its quality bar is "the threat
model is honest and the tests prove it." See each server's README for the
threat model and the test suite that exercises it.

## Demo

Today the live "demo" is a per-server `npm start` (Python parity uses
`mcp-filesystem-sandbox-py`) against the documented client wiring —
every server brings up locally in under a minute on a fresh clone, no
account setup. Each server's README leads with the threat model and
copy-pasteable client wiring (Claude Desktop, Claude Code CLI, or your
own MCP client).

A captured 60-second walkthrough (GIF or video) is **pending** — tracked
in [#16](https://github.com/jt-mchorse/mcp-server-cookbook/issues/16). The
intended path: bring up `postgres-readonly` + `filesystem-sandbox` (or
its Python parity) + `github-gists` against a single MCP client, exercise
one tool per server, and capture the trace.

`tools/capture-demo.mjs` makes the inputs to that recording reproducible:
it fingerprints the postgres seed, writes a deterministic allow-list
layout for the sandbox, and surfaces the public fixture gist ID
documented in [`docs/demo_fixture.md`](docs/demo_fixture.md). Re-run it
on every re-capture so the operator's screen recorder sees identical
arguments and results across takes. `--sandbox-root` rebuilds only a
directory that is empty, does not exist yet, or holds this script's own
layout; anything else is refused with exit 2 before a file is touched.

## Why these decisions

See [`MEMORY/core_decisions_human.md`](MEMORY/core_decisions_human.md). Notable:

- **D-002.** Each server is a self-contained subdirectory with its own
  `package.json`, README, and tests. No shared runtime code. Cookbook over
  framework.
- **D-003.** Every server's README leads with an explicit threat model.
  Security notes are mandatory, not optional.
- **D-004.** `postgres-readonly` enforces default-deny on writes via
  *both* a read-only DB role and server-side SQL parsing. Defense in depth.
- **D-007.** Token-bearing servers (`github-gists` and any future
  cookbook entry that holds a credential) redact auth at error
  boundaries: the bearer value never appears in error messages, tool
  results, or logs, and the request body is dropped from error context
  so user-supplied content can't leak through that path either.
- **D-009.** The `internal-tools-bridge` server invokes its bundled
  CLI via `child_process.spawn` with `shell: false`, an explicit
  binary allow-list, an env passlist (`PATH`, `LANG`, `LC_ALL`, `TZ`,
  `NODE_OPTIONS` only), a 1 MiB per-stream output cap, and a per-call
  timeout — every layer enforced by regression tests. The MCP tool's
  input is structured args, never a raw command string.
- **D-010.** The refusal string `filesystem-sandbox` returns is a
  client-visible contract, identical in both ports and pinned by a
  shared table (`test-fixtures/error_message_parity.json`). The path is
  JSON-quoted: an unquoted path carrying a space, a trailing separator,
  or a NUL is ambiguous in a refusal message, and ambiguity is exactly
  what a sandbox refusal must not have.

## License

MIT
