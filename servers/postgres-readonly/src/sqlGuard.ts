// Server-side SELECT-only guard.
//
// Layered defense (D-004): the database role is ALSO read-only at the role level.
// This guard exists because (a) some operators forget the role step, and (b) even
// with a read-only role the server should refuse to *attempt* a write — silent
// failures at the DB layer leak less information than a clean rejection here.
//
// The guard is intentionally strict and conservative. If a query is ambiguous, it
// is rejected. False negatives (refusing a query a security analyst would call
// safe) are acceptable; false positives (allowing a query a security analyst
// would call unsafe) are not.

const ALLOWED_LEADING_KEYWORDS = new Set(["SELECT", "WITH", "VALUES", "TABLE", "EXPLAIN"]);

// EXPLAIN is allowed because it never executes the inner statement under default
// (non-ANALYZE) flags. EXPLAIN ANALYZE *would* execute writes and is rejected
// below by the "no ANALYZE on writes" check at the keyword scan, in both of the
// spellings Postgres accepts (ANALYZE and ANALYSE, #273).
//
// Statements like SHOW, RESET, BEGIN, COMMIT, etc. are deliberately not allowed.
// The MCP server is a per-call stateless surface; transactions and session
// settings have no business in this contract.

const FORBIDDEN_KEYWORDS_ANYWHERE = [
  // Write/DDL
  "INSERT", "UPDATE", "DELETE", "MERGE", "COPY",
  "CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME",
  // `SELECT ... INTO newtbl` is equivalent to `CREATE TABLE newtbl AS SELECT`
  // (a DDL write) but never emits the CREATE token, so it must be caught here.
  // Safe: literals are stripped before the scan, `INSERT INTO` is already
  // blocked via INSERT, and no read-only top-level query uses a bare INTO (#74).
  "INTO",
  "GRANT", "REVOKE",
  // Locking and admin
  "LOCK", "REINDEX", "VACUUM", "CLUSTER", "ANALYZE",
  // `ANALYSE` is the same reserved keyword as `ANALYZE` (pg_get_keywords()
  // lists both), so `EXPLAIN ANALYSE` / `EXPLAIN (ANALYSE)` executed the
  // statement while `EXPLAIN ANALYZE` was refused (#273). It is the only
  // keyword in the grammar that is a spelling of one listed here.
  "ANALYSE",
  // Function-call escape hatches we never want a read-only client invoking.
  // `pg_signal_backend(pid, sig)` is the generic PARENT of the two children
  // below — it delivers SIGTERM/SIGINT to another backend, so blocking the
  // children (`pg_terminate_backend`/`pg_cancel_backend`) but not the parent was
  // itself a sibling gap (#106). `pg_log_backend_memory_contexts(pid)` is a
  // fourth member of that cross-backend signal family — it signals ANOTHER
  // backend to dump its memory contexts to the server log, a side effect on a
  // process other than the caller's, the same class as pg_signal_backend and
  // its terminate/cancel children; blocking those three but not this one was the
  // same sibling gap (#116). `pg_promote` promotes a standby to primary and
  // `pg_wal_replay_pause`/`pg_wal_replay_resume` halt/resume WAL replay on a
  // standby — cluster/replication STATE changes in the same "exempt from
  // default_transaction_read_only, db.ts backstop can't gate it" class as the
  // WAL entries (`pg_switch_wal`) below (#106).
  "PG_TERMINATE_BACKEND", "PG_CANCEL_BACKEND", "PG_SIGNAL_BACKEND",
  "PG_LOG_BACKEND_MEMORY_CONTEXTS",
  "PG_PROMOTE", "PG_WAL_REPLAY_PAUSE", "PG_WAL_REPLAY_RESUME",
  "PG_RELOAD_CONF", "PG_SLEEP", "PG_NOTIFY",
  // Found by sweeping every VOLATILE pg_catalog function through this guard
  // (#258; test/sqlGuard-volatile-catalog.test.ts keeps the sweep). Each is
  // the sibling of an entry already here, missed because the list was written
  // from memory rather than from pg_proc. Measured in a READ ONLY transaction:
  // - `pg_sleep_for` / `pg_sleep_until` slept, like the whole-word `PG_SLEEP`
  //   they are not;
  // - `pg_log_standby_snapshot` WROTE WAL (insert LSN moved), the class of
  //   `pg_create_restore_point`;
  // - `pg_nextoid` advanced the cluster OID counter, the class of `nextval`;
  // - `pg_hba_file_rules` / `pg_ident_file_mappings` returned pg_hba.conf and
  //   pg_ident.conf, and `pg_show_all_file_settings` postgresql.conf with its
  //   path -- server-file reads, the class of `pg_read_file`;
  // - `pg_current_logfile` named the server log file, the class of
  //   `pg_stat_file`.
  "PG_SLEEP_FOR", "PG_SLEEP_UNTIL", "PG_LOG_STANDBY_SNAPSHOT", "PG_NEXTOID",
  "PG_HBA_FILE_RULES", "PG_IDENT_FILE_MAPPINGS", "PG_SHOW_ALL_FILE_SETTINGS",
  "PG_CURRENT_LOGFILE",
  // pg_sync_replication_slots (PG17) creates/updates logical slots on a standby
  // to match the primary — the standby-side copy verb of the slot lifecycle whose
  // create/drop/advance/consume and the primary-side PG_COPY_ copiers are blocked.
  // Same read-only-exempt class; whole-word (no shared PG_SYNC_ read-only sibling).
  "PG_SYNC_REPLICATION_SLOTS",
  // Sequence functions. Postgres EXEMPTS nextval/setval/currval from
  // `default_transaction_read_only`, so the db.ts session backstop does NOT
  // catch them — the guard is the only defense. `setval` persistently rewrites
  // a live sequence and `nextval` burns values; both are "modification" under
  // the README threat model even on a role that only has sequence USAGE (#94).
  "NEXTVAL", "SETVAL", "CURRVAL",
  // XID-assigning transaction functions. `txid_current()` and its Postgres-13+
  // alias `pg_current_xact_id()` force the current transaction to be assigned a
  // real, permanent XID — advancing the cluster-global counter and writing a
  // pg_xact/WAL record, contributing to XID-wraparound pressure. Like
  // nextval/setval this side effect is EXEMPT from `default_transaction_read_only`,
  // so the db.ts backstop can't gate it — the guard is the sole defense (#112).
  // Whole-word matching (`_` is a word char) blocks these but leaves the read-only
  // siblings that DON'T assign an XID allowed: `txid_current_if_assigned`,
  // `pg_current_xact_id_if_assigned`, `txid_status`, `txid_current_snapshot` —
  // the same consuming-vs-peeking split as pg_logical_slot_get_* vs _peek_.
  "TXID_CURRENT", "PG_CURRENT_XACT_ID",
  // Server-side FILE I/O. These read (or, for lo_export, write) files on the
  // database host — filesystem, not the transaction — so read-only txns don't
  // gate them. Arbitrary server-file reads are data exfiltration beyond the
  // schema surface (#94). The `lo_*`/dblink/advisory FAMILIES live in
  // FORBIDDEN_FUNCTION_PREFIXES below since whole-word matching misses variants.
  "PG_READ_FILE", "PG_READ_BINARY_FILE", "PG_STAT_FILE",
  // Large-object fast-path functions spelled WITHOUT the `lo_` underscore.
  // The rest of the large-object API (`lo_put`/`lo_import`/`lo_export`/`lo_get`/
  // `lo_open`/`lo_from_bytea`/...) is caught by the `LO_` PREFIX in
  // FORBIDDEN_FUNCTION_PREFIXES, but the two historical names `lowrite(fd, data)`
  // and `loread(fd, len)` have no underscore after `lo`, so that prefix misses
  // them. `lowrite` WRITES bytes into a large object (a mutation of
  // pg_largeobject) and `loread` reads large-object bytes (exfiltration) — both
  // exempt from `default_transaction_read_only`, so the guard is the sole
  // defense, exactly like the underscore-spelled siblings. They are the ONLY two
  // large-object functions without the underscore, so whole-word entries close
  // the gap with no read-only variant over-blocked (#114).
  "LOWRITE", "LOREAD",
  // More admin/side-effecting functions in the same "exempt from
  // default_transaction_read_only" class as the entries above — the db.ts
  // session backstop does NOT gate them, so the guard is the sole defense (the
  // sibling gap #94 left open). `set_config(name, value, is_local)` is the
  // function-form twin of the `SET`/`RESET` keywords below — whole-word `SET`
  // can't match `SET_CONFIG` (`_` is a word char) — and can flip the very
  // `default_transaction_read_only` GUC the layered defense relies on.
  // `pg_switch_wal` forces a WAL segment switch; `pg_logical_emit_message`
  // writes a WAL record. `pg_stat_statements_reset` clears the statement-stats
  // extension (the core `pg_stat_reset*` family is a PREFIX below, but this
  // name doesn't share that prefix). The DROP/CREATE/replication-origin
  // families also live in FORBIDDEN_FUNCTION_PREFIXES below.
  "SET_CONFIG",
  "PG_SWITCH_WAL", "PG_LOGICAL_EMIT_MESSAGE", "PG_STAT_STATEMENTS_RESET",
  // `pg_truncate_visibility_map(regclass)` (pg_visibility contrib extension)
  // TRUNCATES a relation's visibility-map fork — a persistent, destructive
  // mutation of on-disk storage in the same "extension storage-maintenance
  // mutation, exempt from default_transaction_read_only" class as the already-
  // blocked brin_summarize/brin_desummarize (BRIN_* prefixes), gin_clean_pending_list
  // and pg_prewarm (#110): the db.ts read-only backstop can't gate it, so the guard
  // is the sole defense. The extension's OTHER functions are all read-only inspectors
  // (pg_visibility, pg_visibility_map, pg_check_frozen, pg_check_visible) and none
  // shares this exact name, so a whole-word entry closes the gap with no read
  // over-blocked (a PG_VISIBILITY prefix would wrongly catch the inspector reads).
  "PG_TRUNCATE_VISIBILITY_MAP",
  // `pg_logdir_ls()` (adminpack) lists the server LOG directory as
  // (timestamp, filename) rows — server-directory exfiltration in the exact
  // same class as the already-blocked `pg_ls_logdir`/`pg_ls_dir` (PG_LS_ prefix
  // below, #94). It is spelled `pg_logdir_ls`, not `pg_ls_*`, so the PG_LS_
  // prefix misses it, and it belongs to the same adminpack family as the
  // PG_FILE_* mutators (#106). No read-only variant shares this exact name, so a
  // whole-word entry closes the gap with nothing over-blocked.
  "PG_LOGDIR_LS",
  // Backup / WAL-checkpoint / log-file admin functions in the same
  // "exempt from default_transaction_read_only, db.ts backstop can't gate it"
  // class as pg_switch_wal above (#116). `pg_backup_start`/`pg_backup_stop`
  // (and their pre-15 legacy spellings `pg_start_backup`/`pg_stop_backup`)
  // begin/end an online base backup, forcing a checkpoint and WAL activity;
  // `pg_rotate_logfile` (aka `pg_logfile_rotate`) forces the server to switch
  // to a new log file; `pg_export_snapshot` registers a snapshot for the
  // duration of the transaction (a shared-state side effect). None has a
  // read-only variant sharing its exact name, so whole-word entries close the
  // gap with nothing over-blocked. `pg_backup_start`/`stop` are also spelled
  // with the same `pg_backup_` stem but the legacy `pg_*_backup` names don't
  // share a prefix, so all four are enumerated as whole words rather than a
  // single prefix.
  "PG_BACKUP_START", "PG_BACKUP_STOP", "PG_START_BACKUP", "PG_STOP_BACKUP",
  "PG_ROTATE_LOGFILE", "PG_LOGFILE_ROTATE", "PG_EXPORT_SNAPSHOT",
  // Session changes
  "SET", "RESET",
  // Meta / out-of-band
  "DO", "CALL", "PREPARE", "EXECUTE", "DEALLOCATE", "DISCARD",
  "LISTEN", "UNLISTEN",
  "FOR UPDATE", "FOR SHARE", "FOR NO KEY UPDATE", "FOR KEY SHARE",
];

// Function FAMILIES a read-only client has no business invoking, where a plain
// whole-word entry would miss the variants (the pre-#94 `DBLINK` entry blocked
// `dblink(...)` but not `dblink_connect`/`dblink_send_query`, which are distinct
// tokens). Matched as a name PREFIX at a word boundary so every member is caught.
// Like the sequence/file functions above, these bypass BOTH the keyword list and
// the `default_transaction_read_only` backstop:
//   DBLINK*          — runs on a SEPARATE libpq connection the session setting
//                      never reaches, so a remote INSERT/DELETE runs for real.
//   LO_*             — large-object API; lo_export writes a server file, lo_import
//                      reads one, others read/write large-object data.
//   PG_ADVISORY* /   — advisory locks are session-scoped side effects (note
//   PG_TRY_ADVISORY*   pg_try_advisory_lock does NOT start with PG_ADVISORY).
//   PG_FILE_*        — adminpack server-file MUTATION family:
//                      pg_file_write/pg_file_unlink/pg_file_rename/pg_file_sync
//                      write/delete/rename/fsync files on the database host. The
//                      write twin of the already-blocked pg_read_file/lo_export
//                      file I/O — #94 closed the read + large-object-write
//                      direction but left this adminpack write family open (#106).
//                      No read-only pg_file_* exists (even pg_file_read is
//                      server-file exfiltration), so the prefix is safe.
//   PG_LS_*          — pg_ls_dir/pg_ls_waldir/pg_ls_logdir/... list server dirs.
//   PG_DROP_*        — pg_drop_replication_slot destroys a replication slot
//                      (breaks CDC/standbys); every pg_drop_* is destructive.
//   PG_CREATE_*      — pg_create_restore_point (writes WAL) and
//                      pg_create_{logical,physical}_replication_slot; no
//                      read-only pg_create_* exists.
//   PG_STAT_RESET*   — pg_stat_reset / _shared / _single_table_counters / _slru
//                      wipe server monitoring state. The read-only stat readers
//                      are pg_stat_get_* / pg_stat_file (already listed) and
//                      views, none of which start with PG_STAT_RESET.
//   PG_REPLICATION_ORIGIN* — replication-origin create/drop/advance/session
//                      side effects; the read-only status reader is
//                      pg_show_replication_origin_status (different prefix).
//   PG_REPLICATION_SLOT_ADVANCE — advances a replication slot, discarding WAL a
//                      standby/consumer still needs (breaks CDC/replication). The
//                      advance verb of the same slot lifecycle whose create
//                      (PG_CREATE_) and drop (PG_DROP_) are already blocked; the
//                      read-only slot reader is the pg_replication_slots *view*
//                      (trailing S, no _ADVANCE), which this exact prefix leaves
//                      allowed.
//   PG_LOGICAL_SLOT_GET_ — pg_logical_slot_get_changes / _get_binary_changes are
//                      the *consuming* decode variants: they advance the slot's
//                      confirmed position (destructive), unlike the read-only
//                      pg_logical_slot_PEEK_changes twins. The GET_ prefix blocks
//                      both consumers and deliberately does NOT catch _PEEK_.
//                      Advance/consume are the write verbs of the replication-slot
//                      lifecycle the #106 create/drop/origin pass left open.
//   PG_COPY_         — pg_copy_logical_replication_slot / pg_copy_physical_
//                      replication_slot create a NEW persistent slot by copying an
//                      existing one — the *copy* verb of the same slot lifecycle
//                      whose create (PG_CREATE_), drop (PG_DROP_), advance
//                      (PG_REPLICATION_SLOT_ADVANCE) and consume (PG_LOGICAL_SLOT_
//                      GET_) are already blocked (#108/#109). These are the ONLY two
//                      SQL-callable pg_copy_* functions and both create slots, so
//                      the prefix over-blocks no read-only surface. (pg_sync_
//                      replication_slots, PG17, is the standby-side sibling — a
//                      whole-word entry in FORBIDDEN_KEYWORDS_ANYWHERE.)
//   PG_IMPORT_*      — pg_import_system_collations writes rows into the
//                      pg_collation catalog (a catalog mutation); no read-only
//                      pg_import_* exists.
//   BRIN_SUMMARIZE* /   — brin_summarize_new_values / brin_summarize_range /
//   BRIN_DESUMMARIZE*     brin_desummarize_range mutate BRIN index storage. The
//                      read-only brin inspectors are pageinspect's
//                      brin_page_items / brin_metapage_info / brin_revmap_data
//                      (distinct prefixes), so these two exact prefixes leave the
//                      reads allowed.
//   GIN_CLEAN_PENDING_LIST — flushes the GIN pending list into the main index (an
//                      index write); the read-only gin inspectors are pageinspect's
//                      gin_metapage_info / gin_page_opaque_info / gin_leafpage_items
//                      (distinct prefix).
//   PG_PREWARM*      — forces table/index pages into the buffer cache: a
//                      resource-consuming side effect in the same class as the
//                      already-blocked PG_SLEEP, and the guard is the sole defense.
//   AUTOPREWARM_*    — the pg_prewarm extension's autoprewarm module exposes
//                      exactly two SQL-callable functions, both side-effecting:
//                      autoprewarm_dump_now() immediately WRITES the
//                      autoprewarm.blocks state file to $PGDATA (a persistent
//                      on-disk side effect) and autoprewarm_start_worker()
//                      launches the autoprewarm background worker. Same extension
//                      as PG_PREWARM above, but these start with `autoprewarm`,
//                      not `pg`, so the PG_PREWARM prefix misses them (#110
//                      sibling gap). Both mutate/side-effect and neither has a
//                      read-only variant, so the prefix over-blocks no reads.
//   HEAP_FORCE_*     — pg_surgery's heap_force_kill / heap_force_freeze rewrite
//                      heap tuples in place, outside MVCC and WAL-logged as page
//                      surgery. Measured on Postgres 17.6 under
//                      default_transaction_read_only, heap_force_kill took a
//                      table from 5 rows to 3 for good (#331). These are the
//                      extension's only two functions. The pageinspect heap
//                      readers (heap_page_items, heap_tuple_infomask_flags) use a
//                      different prefix and are still allowed.
//   PG_BUFFERCACHE_EVICT* — pg_buffercache_evict(bufferid) throws a shared
//                      buffer out of the cluster-wide cache, writing it out
//                      first if it is dirty (it returned `t` in the same session,
//                      #331). This is the inverse of PG_PREWARM above. The prefix
//                      also covers PG18's pg_buffercache_evict_relation and
//                      pg_buffercache_evict_all. The extension's readers
//                      (pg_buffercache_pages, _summary, _usage_counts) are
//                      named differently and are still allowed.
//                      #258 swept only pg_catalog, and both families came out of
//                      the contrib sweep that test/sqlGuard-volatile-catalog-
//                      contrib.test.ts now keeps.
//   PG_GET_WAL_RECORD* / — pg_walinspect's readers decode the cluster's WAL, and
//   PG_GET_WAL_STATS* /  WAL is cluster-wide: a session connected to one
//   PG_GET_WAL_BLOCK_INFO  database reads rows written in another. Measured on
//                      Postgres 18.0 (pg_walinspect 1.1) under
//                      default_transaction_read_only: a row inserted in a second
//                      database was found from `postgres` in
//                      pg_get_wal_block_info(...).block_data (#333). That is past
//                      the schema surface describe_schema advertises, the same
//                      class as pg_read_file on pg_wal/ (refused above), and the
//                      functions need the same pg_read_server_files privilege.
//                      Prefixes rather than the four PG17 names as whole words,
//                      because PostgreSQL 15's pg_walinspect 1.0 also has
//                      pg_get_wal_records_info_till_end_of_wal and
//                      pg_get_wal_stats_till_end_of_wal, which whole words would
//                      let through. Deliberately NOT a PG_GET_WAL_ prefix: the
//                      core state readers pg_get_wal_replay_pause_state,
//                      pg_get_wal_resource_managers and
//                      pg_get_wal_summarizer_state return no WAL contents and
//                      stay allowed.
//   QUERY_TO_XML* /  — functions that EXECUTE a string argument as SQL (#254).
//   TS_STAT /          stripStringLiterals blanks every string before the scan,
//   TS_REWRITE /       so a forbidden call written inside one of these strings
//   CROSSTAB /         was hidden from every list here. The inner query runs
//   CONNECTBY          read-only (SPI refuses DDL/DML), but each function on
//                      these lists that the read-only backstop does NOT cover
//                      ran: measured on Postgres 17, `query_to_xml('SELECT
//                      pg_terminate_backend(<pid>)', ...)` passed the guard and
//                      killed another session. From pg_proc: query_to_xml,
//                      query_to_xmlschema, query_to_xml_and_xmlschema,
//                      ts_stat(text[, text]) and ts_rewrite(tsquery, text);
//                      tablefunc adds crosstab(text...) and connectby(text...).
//                      ts_rewrite's three-tsquery form is safe and goes too.
//                      cursor_to_xml* takes a refcursor, which nothing the
//                      guard allows can open, and table_/schema_/database_to_xml
//                      take a name, not SQL, so those stay allowed.
//   XPATH_TABLE      — the xml2 contrib's xpath_table(key, xmlfield, relation,
//                      xpaths, condition) pastes its key, field, relation and
//                      condition strings into a SELECT and runs it through SPI
//                      (#330, a #254 sibling the #254 pass missed). Measured on
//                      Postgres 17.6: a relation string of `(SELECT 1 AS k,
//                      '<a>1</a>'::text AS d, pg_terminate_backend(<pid>)) s`
//                      passed the guard and killed another session, and
//                      `dblink_exec(...)` in the same slot deleted rows through a
//                      separate connection. Enumerated from the catalog, not from
//                      memory: with all 56 shipped extensions created, the
//                      libraries importing an SPI execute symbol are dblink
//                      (DBLINK* above), tablefunc (CROSSTAB/CONNECTBY above),
//                      refint (trigger-only, not callable), the PL handlers
//                      (reached only through DO/CREATE, both refused) and pgxml,
//                      where xpath_table is the one caller; no extension SQL or
//                      plpgsql function runs a dynamic EXECUTE. The other xml2
//                      xpath_* functions evaluate an XPath over a document
//                      argument and stay allowed (none starts with XPATH_TABLE).
// All of these are exempt from default_transaction_read_only, so like the
// families above the guard is their sole defense (#94 sibling gap). The guard's
// stated stance (sqlGuard.ts header) accepts over-blocking a query a security
// analyst would call safe; only UNDER-blocking is unacceptable — so prefix
// breadth is deliberate and aligned.
const FORBIDDEN_FUNCTION_PREFIXES = [
  "DBLINK",
  "LO_",
  "PG_FILE_",
  "PG_ADVISORY",
  "PG_TRY_ADVISORY",
  "PG_LS_",
  "PG_DROP_",
  "PG_CREATE_",
  "PG_STAT_RESET",
  "PG_REPLICATION_ORIGIN",
  "PG_REPLICATION_SLOT_ADVANCE",
  "PG_LOGICAL_SLOT_GET_",
  "PG_COPY_",
  "PG_IMPORT_",
  "BRIN_SUMMARIZE",
  "BRIN_DESUMMARIZE",
  "GIN_CLEAN_PENDING_LIST",
  "PG_PREWARM",
  "AUTOPREWARM_",
  "HEAP_FORCE_",
  "PG_BUFFERCACHE_EVICT",
  "PG_GET_WAL_RECORD",
  "PG_GET_WAL_STATS",
  "PG_GET_WAL_BLOCK_INFO",
  "QUERY_TO_XML",
  "TS_STAT",
  "TS_REWRITE",
  "CROSSTAB",
  "CONNECTBY",
  "XPATH_TABLE",
];

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

/**
 * Strip SQL comments. Both line (`--`) and block (`/* ... *\/`) styles. We do
 * this BEFORE keyword detection so an attacker can't hide writes inside comments
 * (which would be safe at execution time but dangerous if the guard relied on
 * keyword-after-comment heuristics).
 *
 * Comment markers are recognised ONLY outside string literals (#54). A `--` or
 * `/* *\/` that appears *inside* a single-quoted string, a double-quoted
 * identifier, or a dollar-quoted string is literal data, not a comment — so the
 * literal is copied through verbatim (delimiters included). Without this, a `--`
 * inside a string truncated the input to end-of-line/EOF and could delete a real
 * forbidden call that followed the closing quote, e.g.
 * `SELECT 'a -- b', pg_sleep(1)` — valid SQL Postgres runs — was reduced to
 * `SELECT 'a ` before the keyword scan and wrongly passed the guard.
 */
/**
 * Postgres lexical forms the scanners below must know, because each one
 * changes where a literal ENDS or what an identifier SAYS (#236):
 *
 * - `E'...'` escape strings. Inside one, a backslash escapes the next
 *   character, so `E'\''` is a complete 3-character literal. The scanners
 *   knew only the `''` escape, read `\'` as the end of the string, and so
 *   saw the rest of the input as still inside it: `SELECT E'\''; COMMIT;
 *   BEGIN READ WRITE; DROP TABLE t; COMMIT; --'` passed as ONE statement and
 *   dropped `t` on a superuser connection (measured on Postgres 17).
 * - `U&"..."` Unicode-escape identifiers. `U&"pg\005fsleep"` IS `pg_sleep`,
 *   and the keyword scan saw the escaped spelling and let it through.
 *
 * `E` and `U&` start these forms only at a token start, so a letter that
 * ends a longer identifier does not.
 */
function startsToken(sql: string, i: number): boolean {
  return i === 0 || !/[A-Za-z0-9_$\u0080-\uffff]/.test(sql[i - 1] ?? "");
}

function isEscapeStringStart(sql: string, i: number): boolean {
  return (sql[i] === "E" || sql[i] === "e") && sql[i + 1] === "'" && startsToken(sql, i);
}

/** Index just past the closing quote of one backslash-escaped `'...'` body whose
 *  opening quote is at `q`, or -1 if it never closes. Applies the `\\` escape and
 *  the `''` doubled-quote rule. */
function escapeBodyEnd(sql: string, q: number): number {
  let j = q + 1;
  while (j < sql.length) {
    if (sql[j] === "\\") {
      j += 2;
      continue;
    }
    if (sql[j] === "'") {
      if (sql[j + 1] === "'") {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j++;
  }
  return -1;
}

/** If a string constant ending at `end` is continued by `{whitespace_with_newline}'`
 *  (Postgres's `quotecontinue` rule), the index of that next opening quote, else -1.
 *  The separating run must be whitespace AND contain a newline: without a newline the
 *  two `'...'` are separate constants, which Postgres rejects as a syntax error, so the
 *  guard need not join them. `space` is `[ \t\n\r\f\v]` (scan.l).
 *
 *  Whitespace there includes `--` line comments (#359): `E'a' -- c<LF>'\''` is one
 *  constant to Postgres. Skipping only raw whitespace left the guard reading `'\''` as
 *  an ordinary string, and a `pg_sleep` after it passed. Each comment ends where
 *  `lineCommentEnd` ends it, and the newline after it counts. A block comment is NOT
 *  separator whitespace there (Postgres ends the string at it), so it stops the scan. */
function stringContinuationQuote(sql: string, end: number): number {
  let j = end;
  let sawNewline = false;
  while (j < sql.length) {
    if (sql[j] === "-" && sql[j + 1] === "-") {
      j = lineCommentEnd(sql, j);
      continue;
    }
    if (!" \t\n\r\f\v".includes(sql[j])) break;
    if (sql[j] === "\n" || sql[j] === "\r") sawNewline = true;
    j++;
  }
  return sawNewline && sql[j] === "'" ? j : -1;
}

/** Index just past the end of the E-string whose `E` is at `i` (#236), INCLUDING any
 *  backslash-escaped continuations across a newline (#357), or -1 if it never closes.
 *  Postgres carries escape-string semantics into each continued constant, so
 *  `E'a'\n'\''` is one constant there -- the guard read the continuation as an ordinary
 *  string and swallowed the live SQL after it. */
function escapeStringEnd(sql: string, i: number): number {
  let end = escapeBodyEnd(sql, i + 1);
  if (end === -1) return -1;
  for (;;) {
    const q = stringContinuationQuote(sql, end);
    if (q === -1) return end;
    const next = escapeBodyEnd(sql, q);
    if (next === -1) return -1;
    end = next;
  }
}

function isUnicodeIdentifierStart(sql: string, i: number): boolean {
  return (sql[i] === "U" || sql[i] === "u") && sql[i + 1] === "&" && sql[i + 2] === '"' && startsToken(sql, i);
}

/**
 * Decode the body of a `U&"..."` identifier (default escape character `\`).
 * Returns null on an escape Postgres would reject, so the caller fails closed.
 */
function decodeUnicodeEscapes(body: string): string | null {
  let out = "";
  for (let k = 0; k < body.length; k++) {
    if (body[k] !== "\\") {
      out += body[k];
      continue;
    }
    if (body[k + 1] === "\\") {
      out += "\\";
      k++;
      continue;
    }
    const m = body.slice(k + 1).match(/^(\+[0-9A-Fa-f]{6}|[0-9A-Fa-f]{4})/);
    if (!m) return null;
    const hex = m[1].startsWith("+") ? m[1].slice(1) : m[1];
    const cp = Number.parseInt(hex, 16);
    if (cp > 0x10ffff) return null;
    out += String.fromCodePoint(cp);
    k += m[1].length;
  }
  return out;
}

/**
 * The dollar-quote opener at `i` (`$$` or `$tag$`), or null (#240).
 *
 * Two rules the old `^\$([A-Za-z_][A-Za-z0-9_]*)?\$` match got wrong, each
 * measured as a bypass on Postgres 17:
 * - An opener counts only at a token START. Postgres allows `$` inside an
 *   identifier after its first character, so `x$y$` is an alias, and the old
 *   match blanked everything from that `$y$` to the next one -- hiding
 *   `txid_current()` and `pg_sleep()` between two such aliases.
 * - A tag follows the unquoted-identifier rules minus `$`, and Postgres's lexer
 *   treats every non-ASCII byte as a letter (`ident_start` is
 *   `[A-Za-z\200-\377_]`). `$é$...$é$` is a dollar string to the server; the
 *   ASCII-only class read the `'` inside it as a string opener instead.
 *
 * `startsToken` is the same rule `E'` uses, measured on Postgres 17: a quote
 * before the `$` ends a token, so `"int4"$$1$$` and `'a'$$b$$` open a dollar
 * string here as they do there. Postgres also opens one straight after a
 * number (`1$$x$$`), which this does not model; that input is a syntax error
 * on the server whatever follows, so nothing in it runs.
 */
const DOLLAR_OPEN = /^\$(?:[A-Za-z_\u0080-\u{10ffff}][A-Za-z0-9_\u0080-\u{10ffff}]*)?\$/u;

function dollarQuoteOpenAt(sql: string, i: number): string | null {
  if (sql[i] !== "$" || !startsToken(sql, i)) return null;
  const m = sql.slice(i).match(DOLLAR_OPEN);
  return m ? m[0] : null;
}

/**
 * Index of the newline that ends the `--` comment starting at `i`, or the
 * input's length when nothing does.
 *
 * Postgres ends a line comment at `newline [\n\r]` (scan.l), so a bare CR ends
 * it too. Both `--` skips below stopped at LF only, so everything after
 * `--<CR>` was a comment to the guard and live SQL to Postgres: a stacked
 * `DROP TABLE` and a `pg_sleep` passed, and `--<CR>) s) w` closed #349's
 * size-cap wrapper early (#354). One definition, so the two scanners cannot
 * disagree on it again.
 */
function lineCommentEnd(sql: string, i: number): number {
  while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i++;
  return i;
}

/**
 * `sql` with its comments replaced by spaces, and whether a block comment's
 * space joined a `'...'` onto an `E'...'` string where Postgres does not (#361).
 *
 * Postgres ends an `E'...'` string at a block comment, which is not
 * continuation whitespace (#359). The space it becomes here is. So for `E'a'`,
 * a block comment, a newline and `'\' AS a, pg_sleep(0) AS z'`, the later
 * passes over `text` joined `'\'` onto the E-string as an escaped quote and
 * never saw the `pg_sleep`, while Postgres reads two adjacent constants. That
 * text is a syntax error to Postgres, so `guardQuery` refuses it on this flag
 * instead of re-lexing it: refusing adds no way in, and no valid query has that
 * shape.
 * The check is the later passes' own rule (`stringContinuationQuote`) applied
 * to the text they will read.
 */
function stripComments(sql: string): { text: string; splitContinuation: boolean } {
  let out = "";
  let i = 0;
  let splitContinuation = false;
  // Index in `out` just past the last E-string copied, until the next `'`.
  let eStringEnd = -1;
  while (i < sql.length) {
    const c = sql[i];

    // Dollar-quoted string ($tag$ ... $tag$ or $$ ... $$): copy verbatim so its
    // contents can't be mistaken for comment markers.
    if (c === "$") {
      const tag = dollarQuoteOpenAt(sql, i);
      if (tag !== null) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end === -1) {
          // Unterminated dollar literal: copy the remainder verbatim and stop.
          // What to DO about an unterminated literal is the keyword scan's call
          // (guardQuery, see #55); stripComments must not silently eat it here.
          out += sql.slice(i);
          break;
        }
        out += sql.slice(i, end + tag.length);
        i = end + tag.length;
        continue;
      }
    }

    // E'...' escape string (#236): backslash escapes, so find its real end.
    if (isEscapeStringStart(sql, i)) {
      const end = escapeStringEnd(sql, i);
      if (end === -1) {
        out += sql.slice(i);
        break;
      }
      out += sql.slice(i, end);
      i = end;
      eStringEnd = out.length;
      continue;
    }

    // Single-quoted string literal ('...' with '' escape): copy verbatim.
    if (c === "'") {
      if (eStringEnd !== -1 && stringContinuationQuote(out + c, eStringEnd) === out.length) {
        splitContinuation = true;
      }
      eStringEnd = -1;
      out += c;
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += "''"; // doubled-quote escape stays inside the string
          i += 2;
          continue;
        }
        out += sql[i];
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Double-quoted identifier ("..." with "" escape): not a string, but comment
    // markers inside a quoted identifier are still literal — copy verbatim.
    if (c === '"') {
      out += c;
      i++;
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += '""';
          i += 2;
          continue;
        }
        out += sql[i];
        if (sql[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Line comment (outside any string literal). Emit a single space, NOT the
    // empty string: a SQL comment is a token separator, so eliding it can merge
    // the tokens on either side into one word and hide a forbidden keyword from
    // the whole-word scan (e.g. `INSERT/**/INTO` -> `INSERTINTO`, which
    // `(^|\W)INSERT(\W|$)` no longer matches). A space matches Postgres
    // tokenization exactly — a comment can separate tokens but never split one
    // (#74).
    if (c === "-" && sql[i + 1] === "-") {
      i = lineCommentEnd(sql, i);
      out += " ";
      continue;
    }
    // Block comment. Same space-not-empty rule as the line comment above (#74).
    if (c === "/" && sql[i + 1] === "*") {
      // Postgres block comments NEST (#240): `/* /* */ ' */` is one comment to
      // the server. Ending at the first `*/` left `' */` outside it, where the
      // `'` opened a phantom string that hid the rest of the statement --
      // measured as a stacked `DROP TABLE` passing on a superuser connection.
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      out += " ";
      continue;
    }

    out += c;
    i++;
  }
  return { text: out, splitContinuation };
}

/** Walk the string and split on `;` boundaries, but ignore semicolons inside string literals. */
function splitStatements(sql: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;
  let inDollar = false;
  let dollarTag = "";
  let i = 0;

  while (i < sql.length) {
    const c = sql[i];

    if (inDollar) {
      // Walk until we hit the matching $tag$.
      if (c === "$" && sql.startsWith(dollarTag, i)) {
        buf += dollarTag;
        i += dollarTag.length;
        inDollar = false;
        continue;
      }
      buf += c;
      i++;
      continue;
    }

    if (!inSingle && !inDouble && isEscapeStringStart(sql, i)) {
      // E'...' escape string (#236): its `\'` does not close it, so a `;`
      // after one is still string content until the real closing quote.
      const end = escapeStringEnd(sql, i);
      const stop = end === -1 ? sql.length : end;
      buf += sql.slice(i, stop);
      i = stop;
      continue;
    }

    if (!inSingle && !inDouble && c === "$") {
      // Detect a dollar-quoted string opening like $foo$ or $$.
      const tag = dollarQuoteOpenAt(sql, i);
      if (tag !== null) {
        buf += tag;
        i += tag.length;
        dollarTag = tag;
        inDollar = true;
        continue;
      }
    }

    // Postgres escapes a quote inside a string literal by DOUBLING it (''),
    // not with a backslash — backslash is a literal character under
    // standard_conforming_strings (the default since 9.1). The pre-fix
    // `sql[i-1] !== "\\"` check treated a backslash-then-quote as an escaped
    // (non-closing) quote, so a string ending in a backslash (`'a\'`) kept
    // `inSingle` set, a following `;` was mistaken for string content, and a
    // genuine multi-statement input parsed as one — silently bypassing the
    // multi-statement guard (#76). This mirrors the quote-doubling logic that
    // `stripComments` and `stripStringLiterals` already use; `splitStatements`
    // was the lone inconsistent scanner.
    if (!inDouble && c === "'") {
      if (inSingle && sql[i + 1] === "'") {
        // Doubled-quote escape inside the string — consume both, stay inside.
        buf += "''";
        i += 2;
        continue;
      }
      inSingle = !inSingle;
      buf += c;
      i++;
      continue;
    }

    if (!inSingle && c === '"') {
      if (inDouble && sql[i + 1] === '"') {
        // Doubled double-quote inside a quoted identifier — consume both.
        buf += '""';
        i += 2;
        continue;
      }
      inDouble = !inDouble;
      buf += c;
      i++;
      continue;
    }

    if (!inSingle && !inDouble && c === ";") {
      parts.push(buf);
      buf = "";
      i++;
      continue;
    }

    buf += c;
    i++;
  }

  if (buf.trim().length > 0) parts.push(buf);
  return parts.map((s) => s.trim()).filter((s) => s.length > 0);
}

/**
 * Replace single-quoted, double-quoted, and dollar-quoted string literals with
 * neutral placeholders. Used before scanning for forbidden keywords so
 * `SELECT 'INSERT INTO foo'` doesn't false-positive on the `INSERT` substring.
 *
 * The string-content is replaced with a single space (never the empty string)
 * so adjacent identifiers don't merge into a forbidden keyword by accident
 * (e.g., `'pg_'||'sleep'` musn't become `pg_sleep` after stripping).
 *
 * Returns `unterminated: true` when an opener (dollar-quoted, single-quoted, or
 * double-quoted) has no matching closer (#55). Such input is malformed SQL that
 * Postgres rejects anyway, but more importantly the swallow-to-EOF that closing
 * an open literal requires would hide any forbidden keyword appearing AFTER the
 * opener (e.g. `SELECT 1, $x$DROP TABLE users` — the `$x$...` runs to EOF and
 * the keyword scan never sees DROP). `guardQuery` fails closed on this flag.
 */
function stripStringLiterals(sql: string): {
  text: string;
  unterminated: boolean;
  malformed?: string;
} {
  let out = "";
  let unterminated = false;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];

    // E'...' escape string (#236): replaced like any literal, but ended where
    // Postgres ends it.
    if (isEscapeStringStart(sql, i)) {
      const end = escapeStringEnd(sql, i);
      out += " ";
      if (end === -1) {
        unterminated = true;
        i = sql.length;
      } else {
        i = end;
      }
      continue;
    }

    // U&"..." identifier (#236): decoded, so the keyword scan sees the name
    // Postgres sees. A custom UESCAPE character or an escape Postgres would
    // reject is refused outright rather than modelled.
    if (isUnicodeIdentifierStart(sql, i)) {
      let j = i + 3;
      let body = "";
      let closed = false;
      while (j < sql.length) {
        if (sql[j] === '"' && sql[j + 1] === '"') {
          body += '"';
          j += 2;
          continue;
        }
        if (sql[j] === '"') {
          j++;
          closed = true;
          break;
        }
        body += sql[j];
        j++;
      }
      if (!closed) {
        unterminated = true;
        out += " ";
        i = sql.length;
        continue;
      }
      if (/^\s*UESCAPE\b/i.test(sql.slice(j))) {
        return { text: out, unterminated, malformed: "U&\"...\" UESCAPE is not supported" };
      }
      const decoded = decodeUnicodeEscapes(body);
      if (decoded === null) {
        return { text: out, unterminated, malformed: "invalid escape in a U&\"...\" identifier" };
      }
      out += '"' + decoded.replace(/"/g, '""') + '"';
      i = j;
      continue;
    }

    // Dollar-quoted string: $tag$...$tag$ or $$...$$
    if (c === "$") {
      const tag = dollarQuoteOpenAt(sql, i);
      if (tag !== null) {
        const start = i + tag.length;
        const end = sql.indexOf(tag, start);
        if (end === -1) {
          // Unterminated dollar literal — fail closed (#55). Swallowing the rest
          // would hide any forbidden keyword after the opener.
          unterminated = true;
          out += " ";
          i = sql.length;
          continue;
        }
        out += " ";
        i = end + tag.length;
        continue;
      }
    }

    if (c === "'") {
      out += " ";
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          // Escaped single quote inside the string.
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      // Unterminated single-quoted literal — fail closed (#55).
      if (!closed) unterminated = true;
      continue;
    }

    if (c === '"') {
      // Double-quoted identifier (NOT a string in Postgres). Keep contents
      // visible so an attacker can't smuggle a forbidden keyword as a quoted
      // identifier — `"DROP" TABLE x` should still trip the DROP scan.
      out += '"';
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += '""';
          i += 2;
          continue;
        }
        out += sql[i];
        if (sql[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      // Unterminated quoted identifier — fail closed (#55). Contents stay visible
      // here so this is belt-and-suspenders, but malformed SQL is rejected
      // consistently with the guard's "ambiguous → reject" stance.
      if (!closed) unterminated = true;
      continue;
    }

    out += c;
    i++;
  }
  return { text: out, unterminated };
}

/** True iff `text` contains `kw` as a whole word (case-insensitive). */
function containsKeyword(text: string, kw: string): boolean {
  const re = new RegExp(`(^|\\W)${kw.replace(/ /g, "\\s+")}(\\W|$)`, "i");
  return re.test(text);
}

/**
 * True iff `text` contains a token that STARTS with `prefix` at a word boundary
 * (case-insensitive) — e.g. prefix `DBLINK` matches `dblink_connect`. Used for
 * forbidden function families (#94). Prefixes are `[A-Za-z_]`-only, so no regex
 * metacharacters need escaping.
 */
function containsFunctionPrefix(text: string, prefix: string): boolean {
  const re = new RegExp(`(^|\\W)${prefix}[A-Za-z0-9_]*`, "i");
  return re.test(text);
}

/**
 * The upper-cased leading keyword of a query `guardQuery` accepted -- `SELECT`,
 * `WITH`, `VALUES`, `TABLE` or `EXPLAIN` -- read the way the guard reads it
 * (comments stripped first). `runSelect` uses it to decide whether the
 * statement can be the body of a cursor (#256).
 */
export function leadingKeyword(sqlInput: string): string | undefined {
  const stmt = splitStatements(stripComments(sqlInput).text)[0] ?? "";
  return (stmt.match(/^\s*([A-Za-z]+)/) || [])[1]?.toUpperCase();
}

/**
 * A query `guardQuery` accepted, as text that can sit inside `( ... )` as a
 * subquery, or null when it cannot (#347).
 *
 * `run_select` bounds a result's bytes in Postgres by running the query as a
 * subquery of its own SQL. Two shapes the guard accepts do not survive that:
 * - A trailing `;`, which ended the old `DECLARE ... FOR <q>` statement and is
 *   a syntax error inside parentheses. The text is cut at the first `;` outside
 *   a literal, identifier or comment; the guard admitted one statement, so only
 *   whitespace and comments follow it.
 * - A `)` that closes the wrapper early. `SELECT repeat('x', 600000000)) s) w /*`
 *   is refused by Postgres as a statement of its own, but inside the wrapper it
 *   closes the subquery and comments out the size check. Every valid query has
 *   balanced parentheses outside its literals, identifiers and comments, so an
 *   unbalanced one is refused here rather than embedded.
 *
 * Lexed with the guard's own rules: nested block comments (#240), `E'...'`
 * (#236), dollar quotes at a token start, and doubled quotes. An unterminated
 * literal or comment returns null; Postgres would refuse it anyway.
 */
export function subqueryBody(sql: string): string | null {
  let depth = 0;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const tag = c === "$" ? dollarQuoteOpenAt(sql, i) : null;
    if (tag !== null) {
      const end = sql.indexOf(tag, i + tag.length);
      if (end === -1) return null;
      i = end + tag.length;
      continue;
    }
    if (isEscapeStringStart(sql, i)) {
      const end = escapeStringEnd(sql, i);
      if (end === -1) return null;
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) return null;
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      i = j + 1;
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      i = lineCommentEnd(sql, i);
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      let nest = 1;
      i += 2;
      while (nest > 0) {
        if (i >= sql.length) return null;
        if (sql[i] === "/" && sql[i + 1] === "*") {
          nest++;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          nest--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    if (c === "(") depth++;
    if (c === ")" && --depth < 0) return null;
    if (c === ";") return depth === 0 ? sql.slice(0, i) : null;
    i++;
  }
  return depth === 0 ? sql : null;
}

export function guardQuery(sqlInput: string): GuardResult {
  if (typeof sqlInput !== "string" || sqlInput.trim().length === 0) {
    return { ok: false, reason: "empty query" };
  }

  const { text: stripped, splitContinuation } = stripComments(sqlInput);
  if (splitContinuation) {
    return {
      ok: false,
      reason: "a block comment between an E'...' string and a following '...' string",
    };
  }
  const statements = splitStatements(stripped);

  if (statements.length === 0) {
    return { ok: false, reason: "no executable statement after stripping comments" };
  }

  if (statements.length > 1) {
    return {
      ok: false,
      reason: `multi-statement input rejected (got ${statements.length} statements)`,
    };
  }

  const stmt = statements[0];

  const leading = (stmt.match(/^\s*([A-Za-z]+)/) || [])[1]?.toUpperCase();
  if (!leading || !ALLOWED_LEADING_KEYWORDS.has(leading)) {
    return {
      ok: false,
      reason: `leading keyword ${leading ?? "<none>"} not in allowed set { ${[...ALLOWED_LEADING_KEYWORDS].join(", ")} }`,
    };
  }

  // Strip string literals before keyword scanning so a SELECT containing the
  // literal 'INSERT INTO foo' doesn't false-positive. Double-quoted identifiers
  // are NOT stripped (they're identifiers, not string contents in Postgres).
  const { text: scanText, unterminated, malformed } = stripStringLiterals(stmt);

  if (malformed !== undefined) {
    return { ok: false, reason: malformed };
  }

  // Fail closed on a malformed (unterminated) literal (#55). Otherwise the
  // swallow-to-EOF needed to consume the open literal would hide any forbidden
  // keyword that follows the opener, e.g. `SELECT 1, $x$DROP TABLE users`.
  if (unterminated) {
    return { ok: false, reason: "unterminated string literal" };
  }

  for (const kw of FORBIDDEN_KEYWORDS_ANYWHERE) {
    if (containsKeyword(scanText, kw)) {
      return { ok: false, reason: `forbidden keyword present: ${kw}` };
    }
  }

  for (const pfx of FORBIDDEN_FUNCTION_PREFIXES) {
    if (containsFunctionPrefix(scanText, pfx)) {
      return { ok: false, reason: `forbidden function family: ${pfx}*` };
    }
  }

  return { ok: true };
}
