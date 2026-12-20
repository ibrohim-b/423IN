#!/usr/bin/env python3
"""Zero-dependency short-link card API for 423IN.CLUB /new-year."""

import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8787"))
DATA_DIR = Path(os.environ.get("DATA_DIR", "/var/lib/423in-cards/cards"))
MAX_BODY_BYTES = 16 * 1024
MAX_CARDS = int(os.environ.get("MAX_CARDS", "5000"))

ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
ID_RE = re.compile(r"^[a-z0-9_-]{3,16}$", re.IGNORECASE)
VALID_LANGS = {"en", "uz", "ru"}


def normalize_lang(value) -> str:
    if not isinstance(value, str):
        return "en"
    norm = value.strip().lower()
    return norm if norm in VALID_LANGS else "en"

IP_WINDOW_SEC = 600
IP_LIMIT = 15
GLOBAL_WINDOW_SEC = 60
GLOBAL_LIMIT = 120

_lock = threading.Lock()
_ip_hits: dict[str, list[float]] = {}
_global_hits: list[float] = []
_card_count = 0


def ensure_store() -> None:
    global _card_count
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(DATA_DIR, 0o700)
    except OSError:
        pass
    _card_count = sum(1 for p in DATA_DIR.iterdir() if p.suffix == ".json" and not p.name.startswith("."))


def card_path(card_id: str) -> Path:
    return DATA_DIR / f"{card_id.lower()}.json"


def generate_id(length: int = 6) -> str:
    for _ in range(25):
        cid = "".join(secrets.choice(ID_ALPHABET) for _ in range(length))
        if not card_path(cid).exists():
            return cid
    return secrets.token_hex(5)


def write_card_atomic(card_id: str, payload: dict) -> None:
    target = card_path(card_id)
    tmp = DATA_DIR / f".{card_id}.{os.getpid()}.{time.time_ns()}.tmp"
    tmp.write_text(json.dumps(payload, ensure_ascii=False) + "\n", encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, target)


def read_card(card_id: str) -> dict | None:
    p = card_path(card_id)
    if not p.is_file():
        return None
    try:
        parsed = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(parsed, dict) and isinstance(parsed.get("name"), str) and isinstance(parsed.get("message"), str):
            return parsed
    except Exception:
        return None
    return None


def is_rate_limited(ip: str) -> bool:
    now = time.monotonic()
    with _lock:
        global _global_hits
        _global_hits = [t for t in _global_hits if now - t < GLOBAL_WINDOW_SEC]
        if len(_global_hits) >= GLOBAL_LIMIT:
            return True

        hits = [t for t in _ip_hits.get(ip, []) if now - t < IP_WINDOW_SEC]
        if len(hits) >= IP_LIMIT:
            _ip_hits[ip] = hits
            return True

        hits.append(now)
        _ip_hits[ip] = hits
        _global_hits.append(now)

        if len(_ip_hits) > 2000:
            stale = [k for k, v in _ip_hits.items() if not any(now - t < IP_WINDOW_SEC for t in v)]
            for k in stale:
                del _ip_hits[k]
    return False


class CardHandler(BaseHTTPRequestHandler):
    server_version = "423in"
    sys_version = ""

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def _client_ip(self) -> str:
        cf_ip = self.headers.get("CF-Connecting-IP", "").strip()
        if cf_ip:
            return cf_ip
        real_ip = self.headers.get("X-Real-IP", "").strip()
        if real_ip:
            return real_ip
        fwd = self.headers.get("X-Forwarded-For", "").strip()
        if fwd:
            return fwd.split(",")[0].strip()
        return self.client_address[0] if self.client_address else "unknown"

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        pathname = urlparse(self.path).path.rstrip("/") or "/"

        if pathname == "/new-year/api/health":
            with _lock:
                count = _card_count
            return self._send_json(200, {"ok": True, "count": count, "max": MAX_CARDS})

        if pathname.startswith("/new-year/api/cards/"):
            raw_id = unquote(pathname[len("/new-year/api/cards/"):])
            if not ID_RE.match(raw_id):
                return self._send_json(400, {"error": "Invalid card ID."})
            entry = read_card(raw_id)
            if not entry:
                return self._send_json(404, {"error": "Card not found."})
            from_val = entry.get("from")
            return self._send_json(200, {
                "id": raw_id,
                "name": entry["name"],
                "message": entry["message"],
                "from": from_val if isinstance(from_val, str) else "",
                "lang": normalize_lang(entry.get("lang")),
            })

        return self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        global _card_count
        pathname = urlparse(self.path).path.rstrip("/") or "/"
        if pathname != "/new-year/api/cards":
            return self._send_json(404, {"error": "Not found"})

        if is_rate_limited(self._client_ip()):
            return self._send_json(429, {"error": "Too many cards created. Try again shortly."})

        with _lock:
            if _card_count >= MAX_CARDS:
                return self._send_json(503, {"error": "Card storage limit reached."})

        cl_header = self.headers.get("Content-Length")
        if not cl_header:
            return self._send_json(411, {"error": "Content-Length required."})
        try:
            length = int(cl_header)
        except ValueError:
            return self._send_json(400, {"error": "Invalid Content-Length."})

        if length <= 0:
            return self._send_json(400, {"error": "Empty body."})
        if length > MAX_BODY_BYTES:
            return self._send_json(413, {"error": "Payload too large."})

        try:
            raw = self.rfile.read(length)
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            return self._send_json(400, {"error": "Invalid JSON."})

        if not isinstance(body, dict):
            return self._send_json(400, {"error": "Invalid JSON object."})

        name = body.get("name")
        message = body.get("message")
        from_val = body.get("from")
        name = name.strip()[:80] if isinstance(name, str) else ""
        message = message.strip()[:4000] if isinstance(message, str) else ""
        from_val = from_val.strip()[:60] if isinstance(from_val, str) else ""
        lang = normalize_lang(body.get("lang"))

        if not name or not message:
            return self._send_json(400, {"error": "Both name and message are required."})

        record = {
            "name": name,
            "message": message,
            "lang": lang,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }
        if from_val:
            record["from"] = from_val

        with _lock:
            if _card_count >= MAX_CARDS:
                return self._send_json(503, {"error": "Card storage limit reached."})
            cid = generate_id()
            write_card_atomic(cid, record)
            _card_count += 1

        return self._send_json(201, {"id": cid})


class SafeHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def finish_request(self, request, client_address) -> None:
        request.settimeout(8.0)
        super().finish_request(request, client_address)


def main() -> None:
    ensure_store()
    srv = SafeHTTPServer((HOST, PORT), CardHandler)
    print(f"423in-cards API listening on http://{HOST}:{PORT} (dir: {DATA_DIR}, count: {_card_count}/{MAX_CARDS})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
