"""Run real Node entry points with child-local controlled lifecycle failures."""
import concurrent.futures
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def run(service, failure, probe_mode=""):
    with tempfile.TemporaryDirectory() as storage, socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
        reservation.close()
        env = dict(os.environ, DATABASE_URL="postgres://localhost/unit",
                   QUEUE_DATABASE_URL="postgres://localhost/unit", FAIL_COMPONENT=failure,
                   EI_DATA_DIR=storage, API_PORT=str(port), PROBE_MODE=probe_mode)
        proc = subprocess.Popen(["node", "--import", "./verification/lifecycle-doubles.mjs",
                                 f"apps/{service}/src/main.ts"], cwd=ROOT, env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        try:
            first = json.loads(proc.stdout.readline())
            assert first["event"] == ("ready" if service == "worker" else "listening")
            if probe_mode:
                def request(path):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
                    try:
                        start = time.monotonic()
                        conn.request("GET", path)
                        response = conn.getresponse()
                        response.read()
                        return response.status, round(1000 * (time.monotonic() - start))
                    finally:
                        conn.close()
                for _ in range(2):
                    with concurrent.futures.ThreadPoolExecutor(4) as executor:
                        results = list(executor.map(request, ["/ready"] * 3 + ["/health"]))
                    print(probe_mode, results, flush=True)
                    assert all(status == (503 if probe_mode == "required" else 200)
                               and ms < 3250 for status, ms in results[:3])
                    assert results[-1][0] == 200 and results[-1][1] < 500
            proc.send_signal(signal.SIGTERM)
            proc.send_signal(signal.SIGINT)
            output = proc.communicate(timeout=5)[0].splitlines()
            expected = ["queue", "heartbeat", "database"] if service == "worker" else ["queue", "database"]
            assert [line for line in output if line in expected] == expected, output
            assert proc.returncode == 1 and any('"status":"failed"' in line for line in output)
            assert all('"status":"ok"' not in line for line in output)
            if probe_mode:
                assert output.count("ollama-probe") == 1
                with socket.socket() as check:
                    assert check.connect_ex(("127.0.0.1", port)) != 0
            print(service, failure, "PASS", flush=True)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


if __name__ == "__main__":
    for component in ("queue", "heartbeat", "database"):
        run("worker", component)
    for mode in ("optional", "required"):
        run("api", "database", mode)
