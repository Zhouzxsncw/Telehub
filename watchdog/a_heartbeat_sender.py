#!/usr/bin/env python3
"""A 端（中心云）-> B（边缘）心跳发送器：HTTP POST /heartbeat。

对应 PPT 的 A↔B 上行心跳。默认复用一条 keep-alive 连接（HTTP/1.1）。
对端若是 HTTP/1.0，会逐次声明关连接，发送器在下一 tick 自动重连，不记为失败；
对端若在未声明的情况下掐断 keep-alive 连接，则同一 tick 内重连重试一次。

发送语义保持不变：每 tick 一条独立 POST，单线程同步、无队列、无 pipeline；
超时/断链的 tick 直接丢弃，恢复后只发“当前”心跳，从不补发积压的旧心跳。
B 端由 cloud_watchdog_b.py 的 HTTP 接收端提供 /heartbeat、/estop、/estop/clear。
"""
import argparse
import http.client
import logging
import socket
import threading
import time
from urllib.parse import urlparse

logging.basicConfig(level=logging.INFO, format="%(asctime)s - [A-Heartbeat] - %(message)s")

# A keep-alive socket closed by the peer between beats surfaces as one of these;
# reconnecting once is the cure. Timeouts stay out on purpose (see _post).
_STALE_CONN_ERRORS = (
    http.client.RemoteDisconnected,
    http.client.BadStatusLine,
    ConnectionResetError,
    ConnectionAbortedError,
    BrokenPipeError,
)


class AHeartbeatSender:
    def __init__(self, url, interval_ms=50, timeout_ms=800, fail_log_threshold=3):
        self.url = url
        self.parsed = urlparse(url)
        self.host = self.parsed.hostname or "127.0.0.1"
        self.port = self.parsed.port or (443 if self.parsed.scheme == "https" else 80)
        self.path = self.parsed.path or "/heartbeat"
        if self.parsed.query:
            self.path = f"{self.path}?{self.parsed.query}"

        self.interval = interval_ms / 1000.0
        self.timeout = timeout_ms / 1000.0
        self.fail_log_threshold = max(1, int(fail_log_threshold))
        self.is_alive = False
        self.thread = None
        self._reported_down = False
        self._fail_streak = 0
        self._conn = None

    def _close_conn(self):
        conn, self._conn = self._conn, None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def _connect(self):
        if self.parsed.scheme == "https":
            conn = http.client.HTTPSConnection(self.host, self.port, timeout=self.timeout)
        else:
            conn = http.client.HTTPConnection(self.host, self.port, timeout=self.timeout)
        conn.connect()
        if conn.sock is not None:
            try:
                conn.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass
        return conn

    def _send_once(self):
        if self._conn is None:
            self._conn = self._connect()
        conn = self._conn
        # No "Connection: close": HTTP/1.1 keeps the socket for the next beat.
        conn.request(
            "POST",
            self.path,
            body=b"{}",
            headers={"Content-Type": "application/json"},
        )
        resp = conn.getresponse()
        resp.read()
        if resp.will_close:
            self._close_conn()
        if resp.status >= 400:
            raise RuntimeError(f"HTTP {resp.status}")

    def _post(self):
        reused = self._conn is not None
        try:
            try:
                self._send_once()
            except Exception as exc:
                # Only a keep-alive socket the peer closed while idle is worth an
                # immediate reconnect (HTTP/1.0 server, idle timeout). A timeout or
                # refused connect means B is unreachable/stalled: do not retry in
                # this tick, so a beat costs at most one short timeout and no
                # second frame is pushed at a wedged peer.
                if not (reused and isinstance(exc, _STALE_CONN_ERRORS)):
                    raise
                self._close_conn()
                # Sends the current beat; the failed attempt is not replayed.
                self._send_once()

            self._fail_streak = 0
            if self._reported_down or self._reported_down is None:
                logging.info(f"A->B 心跳恢复正常: {self.url}")
                self._reported_down = False
        except Exception as e:
            self._close_conn()
            self._fail_streak += 1
            if not self._reported_down and self._fail_streak >= self.fail_log_threshold:
                logging.warning(
                    f"A->B 心跳连续 {self._fail_streak} 次发送失败（B 可能不可达）: {e}"
                )
                self._reported_down = True

    def _loop(self):
        self._reported_down = None
        while self.is_alive:
            t0 = time.monotonic()
            self._post()
            spent = time.monotonic() - t0
            wait = self.interval - spent
            if wait > 0:
                time.sleep(wait)

    def start(self):
        if self.thread is not None:
            return
        self.is_alive = True
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()
        logging.info(
            f"A 端心跳已启动 -> {self.url} 每 {self.interval*1000:.0f}ms "
            f"(timeout={self.timeout*1000:.0f}ms, keep-alive)"
        )

    def stop(self):
        self.is_alive = False
        if self.thread is not None:
            self.thread.join(timeout=1.0)
            self.thread = None
        self._close_conn()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://192.168.50.248:5561/heartbeat")
    ap.add_argument("--interval-ms", type=int, default=20)
    ap.add_argument("--timeout-ms", type=int, default=80)
    ap.add_argument("--fail-log-threshold", type=int, default=3)
    args = ap.parse_args()

    sender = AHeartbeatSender(
        args.url,
        interval_ms=args.interval_ms,
        timeout_ms=args.timeout_ms,
        fail_log_threshold=args.fail_log_threshold,
    )
    sender.start()
    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        pass
    finally:
        sender.stop()
