# postgres-readonly MCP server

A stdio-transport MCP server that exposes three safe-read tools against any
Postgres database reachable by `DATABASE_URL`.

## Tools

| Tool              | Input                                                | Output                                            |
|-------------------|------------------------------------------------------|---------------------------------------------------|
| `describe_schema` | `{ schema?: string }` (default `"public"`)           | Plain-text listing of tables, views, columns      |
| `run_select`      | `{ sql: string }` — single SELECT-shaped statement   | JSON: `{ row_count, truncated, fields, rows }`    |
| `sample_rows`     | `{ schema?, table, limit? }` (`limit` capped at 50)  | JSON: `{ row_count, fields, rows }`               |

`describe_schema` lists one object per line. A table name, column name or
default that contains a line break or other control character is printed
JSON-quoted, so it cannot add lines of its own (#260).

`run_select` accepts statements whose top-level keyword is `SELECT`, `WITH`,
`VALUES`, `TABLE`, or `EXPLAIN` (without `ANALYZE`). Everything else is
rejected by [`src/sqlGuard.ts`](src/sqlGuard.ts).

`rows` holds what the database returned. `date` and `timestamp` values are
the database's text (#207). `json` and `jsonb` values are written into the
payload as the database's JSON text, not re-parsed, so a big integer or `1e400`
inside a document keeps every digit (#247). `bytea` values are the database's
hex text, `\x0102`, not a Node `Buffer` dump (#315).

## Threat model

This server is intended to be wired into an LLM agent that the operator
trusts to *read* but does not trust to *write*. The threats it defends
against, ranked by severity:

### 1. Data destruction or modification

The agent emits `DROP TABLE`, `DELETE`, `UPDATE`, `INSERT`, `TRUNCATE`,
`ALTER`, `GRANT`, `REVOKE`, etc.

**Defenses (D-004 — defense in depth):**
- **DB-side enforcement.** The connection string must point to a role with
  no write privileges. The bundled `sample-db/init.sql` creates an
  `mcp_reader` role that is granted only `SELECT` on schema `public` and
  has writes explicitly `REVOKE`d.
- **Server-side enforcement.** Every input to `run_select` passes through
  [`src/sqlGuard.ts`](src/sqlGuard.ts), which:
  - strips comments before any keyword check (an attacker can't hide writes
    inside a `--` or `/* */` comment); block comments nest, as they do in
    Postgres, so `/* /* */ ' */` is one comment (#240), and a `--` comment
    ends at a carriage return as well as a line feed, Postgres's
    `newline [\n\r]`, so nothing after `--<CR>` is mistaken for comment (#354),
  - splits on `;` while honoring single, double, and dollar-quoted strings
    (so `SELECT 'a;b'` doesn't get falsely split), and `E'...'` escape
    strings, where `\'` does not end the literal (#236). A dollar quote
    opens only at a token start, so the `$y$` in an alias like `x$y$` is not
    one, and its tag may be non-ASCII (`$é$...$é$`) (#240),
  - decodes `U&"..."` identifiers before the keyword scan, so
    `U&"pg\005fsleep"` is seen as `pg_sleep`; a custom `UESCAPE` is
    refused (#236),
  - rejects multi-statement input outright,
  - requires the leading keyword be in a small allow-list,
  - rejects any input where any forbidden keyword (every write/DDL verb
    plus the dangerous functions and session-mutators below) appears as a
    whole word.
- **Session-side enforcement.** Each query is run inside a session that
  has `default_transaction_read_only = on` set, so even if both of the
  above were bypassed the engine would refuse. The session also pins
  `standard_conforming_strings = on`, so the server reads every `'...'`
  literal the way the guard does even when the database or role has it off
  (with it off, `'\''` ends where the guard does not) (#252).

### 2. Server denial-of-service via expensive queries

The agent emits `SELECT * FROM big_table CROSS JOIN big_table` or sleeps.

**Defenses:**
- `statement_timeout` is set per session (default 5s, configurable via
  `STATEMENT_TIMEOUT_MS`). The client is bounded too: connecting waits at
  most `max(STATEMENT_TIMEOUT_MS, 5s)` and each query at most
  `STATEMENT_TIMEOUT_MS + 1s`, so a database that accepts the connection and
  never answers fails the call instead of hanging it (#229). Because those
  are Node timers, `STATEMENT_TIMEOUT_MS` is capped at `2147482647`
  (`2**31 - 1` less the 1s backstop): above it `setTimeout` fires after ~1 ms
  and every call would fail as a timeout, so the server refuses to start
  (#277).
- `pg_sleep` is in the forbidden-keywords list.
- `MAX_ROWS` (default 1000) caps the rows the server reads, not only the
  ones it returns: `run_select` runs the query unchanged inside the body of a
  cursor and fetches `MAX_ROWS + 1` rows, the extra one telling it whether to
  report `truncated` (#256). Before, every row was loaded into the server
  first. A 400,000-row query asked for 10 rows took the process from 86 MB to
  629 MB; it now stays at 86 MB. `EXPLAIN` output is a plan, so it is read
  directly. Postgres reads a FETCH count as a 32-bit integer, so `MAX_ROWS`
  above 2147483646 is refused at boot rather than failing every `run_select`
  with a syntax error (#280).
- `MAX_RESULT_BYTES` (default 16 MiB) caps the bytes of row text one
  `run_select`, `sample_rows` or `describe_schema` reads, and Postgres
  enforces it (#347). Rows alone were not enough:
  `SELECT repeat('x', 600000000)` crashed the server.
  The string was too long for V8, and the error was thrown inside
  `pg-protocol`'s socket handler, where nothing catches it. A 4e8-character
  value was returned after a 1960 MB peak. The query now runs as a subquery
  whose running total of `octet_length((s.*)::text)` fails the FETCH at the
  first row past the cap, before that row leaves the database. The result is
  an `isError` naming the cap, and the server stays at about 80 MB. A query
  with unbalanced parentheses is refused rather than embedded, because it
  could close the subquery early. The setting is capped at V8's maximum string
  length (536870888). Replies the subquery cannot bound are bounded on the
  wire (#350). The planner folds constants into `EXPLAIN` text, so
  `EXPLAIN VERBOSE SELECT repeat('x', 600000000)` crashed the server the
  same way. `SELECT repeat('x', 600000000)::int` crashed it too, because its
  error message quotes the whole value. The server reads each reply's
  message headers before `pg-protocol` does. It drops the connection, and
  returns an `isError`, at the header of any message longer than the cap
  plus 64 KiB of framing, or of the `EXPLAIN` row that takes the plan past
  the cap.
  `describe_schema` was not capped until #366. Four column defaults of
  16.5M control characters made one 396,000,155-character listing, which
  crashed the server on Node 25 and went unanswered on Node 20 and 22. Its
  two catalog queries now run inside the same subquery. The listing is also
  counted as it is built, after control characters are quoted, because
  quoting writes six bytes for each one. A listing past the cap is an
  `isError` naming it.

### 3. Backend disruption

The agent emits `pg_terminate_backend(...)`, `pg_cancel_backend(...)`,
`pg_reload_conf(...)`, `LISTEN`, `pg_notify`, etc.

**Defenses:** every one is in the forbidden-keywords list. So are the
functions that run a string argument as SQL (`query_to_xml*`, `ts_stat`,
`ts_rewrite`, and `tablefunc`'s `crosstab`/`connectby`). The keyword scan
cannot see inside a string, so `query_to_xml('SELECT pg_terminate_backend(…)',
…)` would otherwise run a forbidden call (#254).

The lists are checked against the catalog, not memory: a test runs every
`VOLATILE` `pg_catalog` function on PostgreSQL 17 through the guard and
requires each to be refused or allowed for a stated reason (#258). That sweep
found `pg_sleep_for`/`pg_sleep_until`, `pg_log_standby_snapshot` (writes WAL),
`pg_nextoid` (advances the OID counter), and the config-file readers
`pg_hba_file_rules`, `pg_ident_file_mappings`, `pg_show_all_file_settings` and
`pg_current_logfile`. All of them are now refused.

A second test does the same for every `VOLATILE` function a contrib extension
installs (#331). `pg_walinspect`'s readers (`pg_get_wal_block_info`,
`pg_get_wal_record_info`, `pg_get_wal_records_info`, `pg_get_wal_stats`, and
PostgreSQL 15's two `_till_end_of_wal` variants) are refused: WAL is
cluster-wide, so a session connected to one database could read rows written
in another (#333). The core state readers `pg_get_wal_replay_pause_state`,
`pg_get_wal_resource_managers` and `pg_get_wal_summarizer_state` return no WAL
contents and stay allowed.

The other direction is the database dropping the server's connection
mid-query: an administrator's `pg_terminate_backend`, a restart, a backend
that dies, a network reset. The call returns an `isError` naming the drop,
and the next call opens a new connection. Before #351 a connection that
closed without an error message from Postgres crashed the server (#352).

### 4. Identifier injection via `sample_rows`

`sample_rows` interpolates `schema` and `table` into the SQL because
Postgres won't bind identifiers as parameters. We validate both against
`/^[A-Za-z_][A-Za-z0-9_]*$/` before any quoting; non-bare-identifier input
is rejected with a clear error.

The SQL `sample_rows` builds then goes through the same guard as
`run_select`, before it connects (#363). Until #363 it did not, so
`sample_rows {schema: "pg_catalog", table: "pg_hba_file_rules"}` returned
`pg_hba.conf` (and `pg_ident_file_mappings` / `pg_file_settings` their files)
while `run_select` refused the same views. The guard reads the double-quoted
names `sample_rows` emits, so a test runs every relation in `pg_class` on
PostgreSQL 17 through both tools and requires the same verdict. A table whose
name is a forbidden keyword or starts with a forbidden function prefix (a
table called `lo_items`, say) is refused by both.

### 5. Connection-level escapes

`SET ROLE`, `SET search_path`, `SET session_replication_role`, etc., would
let an agent change identity or alter constraint enforcement.

**Defenses:** `SET` and `RESET` are in the forbidden-keywords list, so
even a single isolated `SET` rejects.

## Out of scope

- **AuthN/Z of the MCP client.** Stdio transport assumes the client (a
  Claude Desktop or an agent process) is trusted to invoke the server at
  all. If you need network-reachable hosting with auth, that's a separate
  pattern (and a separate cookbook entry).
- **Audit logging.** The server logs operational errors to stderr. It does
  not write a structured audit log of accepted queries — that's the
  agent's trace concern (see `agent-orchestration-platform` issue #6).
- **Row-level security.** RLS is the right tool for "this agent should
  only see rows for tenant X." This server doesn't add that semantic; use
  Postgres RLS at the DB layer.

### Programmatic-entry config validation (#44)

`withClient(cfg, fn)` calls `validateDbConfig(cfg)` before opening any
connection or issuing SQL. The gate rejects empty `connectionString`,
non-positive `maxRows`, and non-positive `statementTimeoutMs`. The last
one is security-relevant: Postgres treats `statement_timeout = 0` as
**no timeout**, so a programmatic `0` would silently disable the
per-query timeout that the server documents as defense in depth.
Mirrors the `BridgeConfig` validation pattern in
[`servers/internal-tools-bridge/src/bridge.ts`](../internal-tools-bridge/src/bridge.ts)
(D-009) — same loud-failure-at-entry posture on a sibling `Config` type.

## Quickstart

**Sample DB (Docker):**

```bash
cd servers/postgres-readonly
docker compose up -d --wait          # Postgres on :5433 with seed data + mcp_reader role; waits for pg_isready
cp .env.example .env                 # uses mcp_reader credentials
set -a; . ./.env; set +a             # nothing loads .env for you; this exports it
npm install
npm run build
npm start
```

**Tests (no DB needed for the guard suite):**

```bash
npm test                             # runs vitest; sqlGuard tests are hermetic
```

**Wiring into Claude Desktop** (path-substitute `$HOME/path/to/...`):

```json
{
  "mcpServers": {
    "postgres-readonly": {
      "command": "node",
      "args": ["$HOME/path/to/mcp-server-cookbook/servers/postgres-readonly/dist/server.js"],
      "env": {
        "DATABASE_URL": "postgresql://mcp_reader:mcp_reader@localhost:5433/bench"
      }
    }
  }
}
```

## How `run_select` decides

```mermaid
flowchart LR
  IN[sql: string] --> STRIP[strip -- and /* */ comments]
  STRIP --> SPLIT[split on ;<br/>honoring quoted strings]
  SPLIT --> COUNT{exactly 1<br/>statement?}
  COUNT -- no --> REJECT1[reject: multi-statement]
  COUNT -- yes --> LEADING{leading keyword<br/>in {SELECT, WITH,<br/>VALUES, TABLE, EXPLAIN}?}
  LEADING -- no --> REJECT2[reject: forbidden leading keyword]
  LEADING -- yes --> SCAN{any forbidden<br/>whole-word keyword<br/>anywhere?}
  SCAN -- yes --> REJECT3[reject: forbidden keyword present]
  SCAN -- no --> EXEC[execute]
```

The `WITH` allowance combined with the forbidden-keyword scan is what
catches the `WITH x AS (INSERT ... RETURNING ...) SELECT * FROM x` bypass.

## Reference

- MCP spec: <https://modelcontextprotocol.io/>
- `@modelcontextprotocol/sdk` (Node): <https://www.npmjs.com/package/@modelcontextprotocol/sdk>
- Postgres `default_transaction_read_only`: <https://www.postgresql.org/docs/current/runtime-config-client.html>
