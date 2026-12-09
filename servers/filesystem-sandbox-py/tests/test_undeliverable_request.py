r"""A request the SDK transport drops is answered, not left hanging (#210, D-015).

The pinned SDK (mcp 1.x) validates every stdio line with pydantic's JSON
parser, which refuses a lone surrogate escape (``"\ud800"``) that ``json.loads``
accepts. Such a line was turned into a logged "Internal Server Error" and its
request id was never answered. Measured on main in a real stdio session::

    -> {"jsonrpc":"2.0","id":4,"method":"tools/call",...{"path":"/etc/\ud800x"}}
    <- {"method":"notifications/message",...,"data":"Internal Server Error"}
       (no response for id 4)

The TS port answers the same request. These tests drive the real console
entry point over stdio, as a client does.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from filesystem_sandbox.server import _answer_undeliverable, _undeliverable_request

_INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {"name": "t", "version": "0"},
    },
}
_INITIALIZED = {"jsonrpc": "2.0", "method": "notifications/initialized"}
# Written by hand: `json.dumps` would escape the backslash, and this must be
# the six-character escape a client sends, not a literal backslash.
_LONE_SURROGATE_READ = (
    '{"jsonrpc":"2.0","id":4,"method":"tools/call",'
    '"params":{"name":"read_file","arguments":{"path":"/etc/\\ud800x"}}}'
)


def _read(request_id: int, path: str) -> str:
    return json.dumps(
        {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": "tools/call",
            "params": {"name": "read_file", "arguments": {"path": path}},
        }
    )


_RUN_MAIN = "import sys; from filesystem_sandbox.server import main; sys.exit(main())"

# The same entry point behind a stdout whose every write takes `{delay}` s, the
# way a pipe to a busy client does. The SDK's stdout writer takes one message
# at a time and hands each write to a thread, so while one reply is being
# written the next message waits to be sent. That wait is the window #371 is
# about, and a slow stdout holds it open for as long as the test needs.
_RUN_MAIN_SLOW_STDOUT = """
import io, os, sys, time


class SlowStdout(io.RawIOBase):
    def writable(self):
        return True

    def write(self, data):
        time.sleep({delay})
        return os.write(1, data)


class Stdout:
    buffer = SlowStdout()

    def flush(self):
        pass


sys.stdout = Stdout()
from filesystem_sandbox.server import main

sys.exit(main())
"""


def _session(
    tmp_path: Path,
    *lines: str,
    before_eof: frozenset[object] = frozenset(),
    slow_stdout: float = 0.0,
) -> dict[object, dict]:
    """Send `lines` over a real stdio session, close stdin, return replies by id.

    The server must exit by itself once stdin closes: a request left
    unanswered shows up as a missing id, and a server that hangs at shutdown
    fails the timeout.

    Stdin stays open until a reply for every id in `before_eof` has arrived,
    the way a client waits for its answers (#223). The SDK's `Server.run`
    cancels in-flight handlers when the transport closes, so a valid request
    sent just before end of input is answered only if its handler beats EOF.
    A session that closed right away lost id 5 in 7 of 20 runs. An
    undeliverable request on the last line is the exception: #214 answers it
    whatever the timing, and the tests that pin that pass no `before_eof`.

    `slow_stdout` makes every write to the server's stdout take that many
    seconds; see `_RUN_MAIN_SLOW_STDOUT`.
    """
    pytest.importorskip("mcp")
    env = {**os.environ, "MCP_FS_SANDBOX_ALLOWLIST": str(tmp_path)}
    proc = subprocess.Popen(
        [
            sys.executable,
            "-c",
            _RUN_MAIN_SLOW_STDOUT.format(delay=slow_stdout) if slow_stdout else _RUN_MAIN,
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=env,
    )
    # Kills the server if a reply never comes, so a readline below cannot
    # block forever; the missing id then fails the test's own assertion.
    deadline = threading.Timer(30, proc.kill)
    deadline.start()
    try:
        assert proc.stdin is not None
        assert proc.stdout is not None
        proc.stdin.write(("\n".join(lines) + "\n").encode())
        proc.stdin.flush()
        replies: list[dict] = []
        waiting = set(before_eof)
        while waiting:
            raw = proc.stdout.readline()
            if not raw:
                break
            if raw.strip():
                replies.append(json.loads(raw))
                waiting.discard(replies[-1].get("id"))
        proc.stdin.close()
        rest = proc.stdout.read()
        assert proc.wait(timeout=10) == 0, "the server did not exit cleanly at end of input"
        assert deadline.is_alive(), "the server needed the 30 s deadline to finish"
    finally:
        deadline.cancel()
        proc.kill()
        proc.wait(timeout=10)
    replies += [json.loads(line) for line in rest.decode().splitlines() if line.strip()]
    return {r["id"]: r for r in replies if "id" in r}


def test_a_lone_surrogate_request_is_answered_and_the_session_continues(tmp_path: Path) -> None:
    replies = _session(
        tmp_path,
        json.dumps(_INIT),
        json.dumps(_INITIALIZED),
        _LONE_SURROGATE_READ,
        _read(5, "/etc/passwd"),
        before_eof=frozenset({4, 5}),
    )
    assert replies[4]["error"]["code"] == -32602
    assert "lone surrogate" in replies[4]["error"]["message"]
    assert "result" not in replies[4]
    # The next request on the same session is still served normally.
    assert replies[5]["result"]["isError"] is True
    assert replies[5]["result"]["content"][0]["text"].startswith(
        "sandbox_escape (outside_allowlist)"
    )


def test_an_undeliverable_request_on_the_last_line_is_still_answered(tmp_path: Path) -> None:
    # End of input follows immediately: the answer must be written before the
    # server shuts down, not dropped with the rest of the task group.
    replies = _session(tmp_path, json.dumps(_INIT), json.dumps(_INITIALIZED), _LONE_SURROGATE_READ)
    assert replies[4]["error"]["code"] == -32602


def _lone_surrogate_read(request_id: int) -> str:
    return _LONE_SURROGATE_READ.replace('"id":4', f'"id":{request_id}')


def test_last_line_answers_are_written_when_the_stdout_writer_is_busy_at_end_of_input(
    tmp_path: Path,
) -> None:
    # The losing order of #371, forced. Three undeliverable requests end the
    # input and each stdout write takes 0.1 s, so when input ends the writer is
    # busy with one reply and at least one answer is still waiting to be sent.
    # On main the SDK session closed its write stream at that moment: the
    # waiting answer was withdrawn with `ClosedResourceError`, ids were left
    # unanswered and the server exited 1. Without the slow stdout that order
    # came up in 5 of 600 sessions, which is how CI went red on an unrelated
    # commit.
    replies = _session(
        tmp_path,
        json.dumps(_INIT),
        json.dumps(_INITIALIZED),
        _lone_surrogate_read(4),
        _lone_surrogate_read(5),
        _lone_surrogate_read(6),
        slow_stdout=0.1,
    )
    assert sorted(replies) == [1, 4, 5, 6]
    assert [replies[i]["error"]["code"] for i in (4, 5, 6)] == [-32602] * 3


def test_a_slow_stdout_alone_does_not_lose_a_reply(tmp_path: Path) -> None:
    # Control for the test above: the same slow stdout with the client waiting
    # for its answers before it closes stdin. This passed before #371 too, so a
    # failure above is about end of input, not about the slow writer.
    replies = _session(
        tmp_path,
        json.dumps(_INIT),
        json.dumps(_INITIALIZED),
        _lone_surrogate_read(4),
        _lone_surrogate_read(5),
        before_eof=frozenset({4, 5}),
        slow_stdout=0.1,
    )
    assert sorted(replies) == [1, 4, 5]


def test_the_filter_does_not_report_end_of_input_before_the_answers_are_forwarded() -> None:
    # The ordering itself, without a process: the receiver below stands in for
    # the SDK's stdout writer and does not take anything until the test lets
    # it. The filter must still be running (end of input not yet reported)
    # while the answer is unsent, and finish once it has been taken.
    pytest.importorskip("mcp")
    from filesystem_sandbox.server import _forward_answers

    async def run() -> tuple[bool, list[object]]:
        import math

        import anyio

        answers_send, answers_recv = anyio.create_memory_object_stream(math.inf)
        write, written = anyio.create_memory_object_stream(0)
        forwarded = anyio.Event()
        finished = anyio.Event()

        async def lines():
            yield _LONE_SURROGATE_READ

        async def read_all() -> None:
            async for _ in _answer_undeliverable(lines(), answers_send, forwarded):
                pass
            finished.set()

        async with anyio.create_task_group() as tg:
            tg.start_soon(read_all)
            tg.start_soon(_forward_answers, answers_recv, write, forwarded)
            # Long enough for the filter to read its one line, reach end of
            # input and for the forwarder to block on the send.
            await anyio.sleep(0.2)
            finished_early = finished.is_set()
            taken = [await written.receive()]
            with anyio.fail_after(5):
                await finished.wait()
        return finished_early, taken

    finished_early, taken = asyncio.run(run())
    assert finished_early is False
    assert [m.message.root.id for m in taken] == [4]


@pytest.mark.parametrize("how", ["closed", "broken"])
def test_an_answer_with_nowhere_to_go_is_dropped_without_raising(how: str) -> None:
    # "closed": the SDK session has already closed its write stream.
    # "broken": the stdout writer on the other side has gone.
    # Either way there is nowhere to write the answer. That used to raise out
    # of the forwarder and take the server down with a traceback (#371).
    #
    # The forwarder must also keep receiving afterwards. The second answer is
    # sent once the first has failed: if the forwarder had closed its side by
    # then, that send would raise `BrokenResourceError`, and in the server the
    # sender is the filter running inside the SDK's stdin reader.
    pytest.importorskip("mcp")
    from filesystem_sandbox.server import _forward_answers

    async def run() -> bool:
        import math

        import anyio
        from anyio.lowlevel import checkpoint

        answers_send, answers_recv = anyio.create_memory_object_stream(math.inf)
        write, written = anyio.create_memory_object_stream(0)
        if how == "closed":
            write.close()
        else:
            written.close()
        forwarded = anyio.Event()
        with anyio.fail_after(5):
            async with anyio.create_task_group() as tg:
                tg.start_soon(_forward_answers, answers_recv, write, forwarded)
                await answers_send.send("an answer")
                # Until the forwarder has tried the first answer and is
                # waiting for the next one.
                while answers_send.statistics().tasks_waiting_receive == 0:
                    await checkpoint()
                assert not forwarded.is_set()
                await answers_send.send("another")
                answers_send.close()
        return forwarded.is_set()

    assert asyncio.run(run()) is True


def test_a_request_the_sdk_rejects_for_another_reason_is_answered_too(tmp_path: Path) -> None:
    # No "jsonrpc" member: pydantic refuses it and the SDK dropped it the same
    # way. JSON-RPC's own code for that is Invalid Request.
    missing_version = json.dumps({"id": 7, "method": "tools/list"})
    replies = _session(tmp_path, json.dumps(_INIT), json.dumps(_INITIALIZED), missing_version)
    assert replies[7]["error"]["code"] == -32600


@pytest.mark.parametrize(
    "line",
    [
        pytest.param(_read(5, "/etc/passwd"), id="valid-request"),
        pytest.param(json.dumps(_INITIALIZED), id="valid-notification"),
        # Notifications have no id to answer; the SDK still sees them.
        pytest.param(
            '{"jsonrpc":"2.0","method":"notifications/x","params":{"p":"\\ud800"}}',
            id="lone-surrogate-notification",
        ),
        pytest.param("not json at all", id="unparseable"),
        # An id that is itself a lone surrogate cannot be echoed back.
        pytest.param(
            '{"jsonrpc":"2.0","id":"\\ud800","method":"tools/list"}', id="lone-surrogate-id"
        ),
        pytest.param(
            '{"jsonrpc":"2.0","id":true,"method":"tools/list","params":{"p":"\\ud800"}}',
            id="boolean-id",
        ),
    ],
)
def test_everything_else_reaches_the_sdk_unchanged(line: str) -> None:
    pytest.importorskip("mcp")
    assert _undeliverable_request(line) is None

    async def run() -> tuple[list[str], list[object]]:
        import anyio

        send, recv = anyio.create_memory_object_stream(10)

        async def lines():
            yield line

        passed = [x async for x in _answer_undeliverable(lines(), send)]
        answers = [x async for x in recv]
        return passed, answers

    passed, answers = asyncio.run(run())
    assert passed == [line]  # byte-identical
    assert answers == []


# --- input json.loads cannot read the usual way (#262) ------------------------


def _deep_read(request_id: int, depth: int) -> str:
    nested = "[" * depth + "]" * depth
    return (
        f'{{"jsonrpc":"2.0","id":{request_id},"method":"tools/call","params":{{"name":"read_file",'
        f'"arguments":{{"path":"/x","deep":{nested}}}}}}}'
    )


def test_a_deeply_nested_request_does_not_kill_the_server(tmp_path: Path) -> None:
    # 1,000,000 levels is past what `json.loads` can decode on any CPython the
    # CI matrix runs. On main the filter's `RecursionError` killed the server at
    # exit 1 and id 5 was never answered. The line has no id the filter can
    # read, so it goes to the SDK, which logs it and keeps serving.
    replies = _session(
        tmp_path,
        json.dumps(_INIT),
        json.dumps(_INITIALIZED),
        _deep_read(4, 1_000_000),
        json.dumps({"jsonrpc": "2.0", "id": 5, "method": "tools/list"}),
        before_eof=frozenset({5}),
    )
    assert "tools" in replies[5]["result"]


def test_a_surrogate_request_with_an_over_long_integer_is_still_answered(
    tmp_path: Path,
) -> None:
    # pydantic refuses the surrogate. `json.loads` refused the 5000-digit int
    # (CPython's int-string limit), so the filter returned None and id 4 hung.
    line = (
        '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_file",'
        '"arguments":{"path":"/etc/\\ud800x","n":' + "1" * 5000 + "}}}"
    )
    replies = _session(
        tmp_path,
        json.dumps(_INIT),
        json.dumps(_INITIALIZED),
        line,
        before_eof=frozenset({4}),
    )
    assert replies[4]["error"]["code"] == -32602


def test_a_recursion_error_from_json_loads_is_passed_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Forced, so the arm holds whatever depth this interpreter can decode.
    import filesystem_sandbox.server as server

    def deep(*_a: object, **_k: object) -> object:
        raise RecursionError("maximum recursion depth exceeded")

    monkeypatch.setattr(server.json, "loads", deep)
    assert _undeliverable_request(_LONE_SURROGATE_READ) is None


def test_a_recursion_error_from_json_dumps_is_answered(monkeypatch: pytest.MonkeyPatch) -> None:
    # The id was read, so the request is answered rather than raised out of the
    # filter.
    import filesystem_sandbox.server as server

    def deep(*_a: object, **_k: object) -> str:
        raise RecursionError("maximum recursion depth exceeded")

    monkeypatch.setattr(server.json, "dumps", deep)
    answer = _undeliverable_request(_LONE_SURROGATE_READ)
    assert answer is not None
    assert answer[:2] == (4, -32600)
