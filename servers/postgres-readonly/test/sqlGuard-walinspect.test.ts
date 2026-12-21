/**
 * pg_walinspect's WAL readers are refused (#333).
 *
 * WAL is cluster-wide, so these functions return data from every database in
 * the cluster to a session connected to one of them. Measured on PostgreSQL
 * 18.0 (pg_walinspect 1.1) with `default_transaction_read_only = on`,
 * connected to `postgres`:
 *
 *   -- in otherdb:  create table secrets(s text);
 *   --              insert into secrets values ('OTHERDB-SECRET-333');
 *   select count(*) from pg_get_wal_block_info(<lsn>, pg_current_wal_lsn())
 *    where encode(block_data, 'escape') like '%OTHERDB-SECRET-333%';   -- 1
 *
 * All four passed `guardQuery` before this change. The population below is the
 * extension's whole function list: the four names PostgreSQL 16-18 install
 * (pg_proc joined to pg_extension through pg_depend, read on that 18.0
 * cluster) plus the two `_till_end_of_wal` names of PostgreSQL 15's
 * pg_walinspect 1.0, taken from the PostgreSQL 15 documentation because no
 * PostgreSQL 15 was available to run them on.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { guardQuery } from "../src/sqlGuard.js";

const PG16_TO_18 = ["pg_get_wal_block_info", "pg_get_wal_record_info", "pg_get_wal_records_info", "pg_get_wal_stats"];
const PG15_ONLY = ["pg_get_wal_records_info_till_end_of_wal", "pg_get_wal_stats_till_end_of_wal"];

const FAMILY: Record<string, string> = {
  pg_get_wal_block_info: "PG_GET_WAL_BLOCK_INFO",
  pg_get_wal_record_info: "PG_GET_WAL_RECORD",
  pg_get_wal_records_info: "PG_GET_WAL_RECORD",
  pg_get_wal_stats: "PG_GET_WAL_STATS",
  pg_get_wal_records_info_till_end_of_wal: "PG_GET_WAL_RECORD",
  pg_get_wal_stats_till_end_of_wal: "PG_GET_WAL_STATS",
};

describe("pg_walinspect's WAL readers (#333)", () => {
  it("the PG16-18 names are the extension's rows in the committed contrib fixture", () => {
    const fixture = readFileSync(new URL("./fixtures/pg17-contrib-volatile-functions.txt", import.meta.url), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("pg_walinspect "))
      .map((line) => line.split(" ")[1]);
    expect(fixture.sort()).toEqual([...PG16_TO_18].sort());
  });

  it.each([...PG16_TO_18, ...PG15_ONLY])("refused in every spelling: %s", (name) => {
    const reason = `forbidden function family: ${FAMILY[name]}*`;
    for (const q of [
      `SELECT * FROM ${name}('0/1', '0/2')`,
      `SELECT * FROM ${name.toUpperCase()}('0/1', '0/2')`,
      `SELECT * FROM public.${name}('0/1', '0/2')`,
      `SELECT * FROM "${name}"('0/1', '0/2')`,
      `SELECT * FROM public."${name}"('0/1', '0/2')`,
      `SELECT ${name} ('0/1')`,
      `SELECT x.* FROM t, LATERAL ${name}(t.lsn, t.lsn) AS x`,
      `WITH w AS (SELECT * FROM ${name}('0/1', '0/2')) SELECT count(*) FROM w`,
      `EXPLAIN SELECT * FROM ${name}('0/1', '0/2')`,
    ]) {
      expect(guardQuery(q), q).toEqual({ ok: false, reason });
    }
  });

  it("refuses the measured cross-database read", () => {
    const q =
      "select count(*) from pg_get_wal_block_info('0/1A2B3C8', pg_current_wal_lsn()) " +
      "where encode(block_data,'escape') like '%OTHERDB-SECRET-333%'";
    expect(guardQuery(q)).toEqual({ ok: false, reason: "forbidden function family: PG_GET_WAL_BLOCK_INFO*" });
  });

  // The reason the three entries are not one PG_GET_WAL_ prefix: these core
  // functions report replay / summarizer state or list resource-manager names,
  // and return no WAL contents.
  it.each([
    "SELECT pg_get_wal_replay_pause_state()",
    "SELECT * FROM pg_get_wal_resource_managers()",
    "SELECT * FROM pg_get_wal_summarizer_state()",
    "SELECT pg_current_wal_lsn()",
    "SELECT pg_is_wal_replay_paused()",
    "SELECT * FROM pg_stat_wal",
    // A column or alias that merely contains the stem mid-word is not a call.
    "SELECT my_pg_get_wal_stats FROM t",
    // The name inside a string literal is data.
    "SELECT 'pg_get_wal_block_info' AS name",
  ])("still allowed: %s", (q) => {
    expect(guardQuery(q)).toEqual({ ok: true });
  });
});
