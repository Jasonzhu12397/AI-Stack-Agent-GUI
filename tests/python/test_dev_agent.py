from __future__ import annotations

from pathlib import Path

from apps.dev_agent.performance import analyse_performance
from apps.dev_agent.reviewer import review_paths


def test_network_timeout_rule_detects_urllib_import_forms(tmp_path: Path) -> None:
    (tmp_path / "network.py").write_text(
        "import urllib.request\n"
        "import urllib.request as urlrequest\n"
        "from urllib.request import urlopen as open_url\n"
        "def fetch():\n"
        "    urllib.request.urlopen('https://example.test/a')\n"
        "    urlrequest.urlopen('https://example.test/b')\n"
        "    open_url('https://example.test/c')\n"
        "    urllib.request.urlopen('https://example.test/d', timeout=3)\n"
    )
    findings = [
        item for item in review_paths(tmp_path).findings
        if item.rule == "missing-network-timeout"
    ]
    assert [item.line for item in findings] == [5, 6, 7]


def test_network_timeout_rule_ignores_unrelated_get_methods(tmp_path: Path) -> None:
    (tmp_path / "models.py").write_text(
        "def lookup(payload, queryset):\n"
        "    payload.get('name')\n"
        "    queryset.get(pk=1)\n"
    )
    findings = [
        item for item in review_paths(tmp_path).findings
        if item.rule == "missing-network-timeout"
    ]
    assert findings == []


def test_network_timeout_rule_ignores_request_and_handler_constructors(tmp_path: Path) -> None:
    (tmp_path / "client.py").write_text(
        "import ssl\n"
        "import urllib.request\n"
        "def build():\n"
        "    req = urllib.request.Request('https://example.test/a')\n"
        "    opener = urllib.request.build_opener(\n"
        "        urllib.request.HTTPSHandler(context=ssl.create_default_context())\n"
        "    )\n"
        "    return opener.open(req, timeout=5)\n"
    )
    findings = [
        item for item in review_paths(tmp_path).findings
        if item.rule == "missing-network-timeout"
    ]
    assert findings == []


def test_performance_loop_read_catches_hoistable_read_and_ignores_chunk_streaming(
    tmp_path: Path,
) -> None:
    (tmp_path / "perf.py").write_text(
        "import os\n"
        "def ok(paths, stream, fd):\n"
        "    for path in paths:\n"
        "        path.read_text()\n"
        "    while True:\n"
        "        chunk = stream.read(1024 * 1024)\n"
        "        if not chunk:\n"
        "            break\n"
        "        os.read(fd, 8192)\n"
        "def bad(items, config_path):\n"
        "    for _ in items:\n"
        "        config_path.read_text()\n"
    )
    findings = [
        item for item in analyse_performance(tmp_path)
        if item.rule == "file-read-in-loop"
    ]
    assert [item.line for item in findings] == [12]


def test_test_assertions_and_marker_strings_are_not_reported(tmp_path: Path) -> None:
    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "test_sample.py").write_text(
        "assert True\n"
        "value = 'TODO: this is data, not a comment'\n"
    )
    rules = {item.rule for item in review_paths(tmp_path).findings}
    assert "assert-for-validation" not in rules
    assert "unfinished-marker" not in rules


def test_unfinished_markers_are_reported_only_in_comments(tmp_path: Path) -> None:
    (tmp_path / "sample.py").write_text(
        "value = 'FIXME is literal text'\n"
        "# TODO: add a timeout\n"
    )
    findings = [
        item for item in review_paths(tmp_path).findings
        if item.rule == "unfinished-marker"
    ]
    assert len(findings) == 1
    assert findings[0].line == 2
