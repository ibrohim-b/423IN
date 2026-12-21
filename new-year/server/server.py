#!/usr/bin/env python3
"""Zero-dependency short-link card API for 423IN.CLUB /new-year."""

import hashlib
import html
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlencode, urlparse

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8787"))
DATA_DIR = Path(os.environ.get("DATA_DIR", "/var/lib/423in-cards/cards"))
if os.environ.get("DB_PATH"):
    DB_PATH = Path(os.environ["DB_PATH"])
elif os.environ.get("DATA_DIR"):
    DB_PATH = DATA_DIR / "cards.db"
else:
    DB_PATH = Path("/var/lib/423in-cards/cards.db")
MAX_BODY_BYTES = 16 * 1024
MAX_CARDS = int(os.environ.get("MAX_CARDS", "5000"))

ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
ID_RE = re.compile(r"^[a-z0-9_-]{3,16}$", re.IGNORECASE)
VALID_LANGS = {"en", "uz", "ru"}

PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "https://423in.club/new-year").rstrip("/")
RESEND_API_KEY = os.environ.get("RESEND_API_KEY", "").strip()
RESEND_SENDER_EMAIL = os.environ.get("RESEND_SENDER_EMAIL", "").strip()
RESEND_SENDER_NAME = os.environ.get("RESEND_SENDER_NAME", "423IN.CLUB").strip() or "423IN.CLUB"
RESEND_API_URL = os.environ.get("RESEND_API_URL", "https://api.resend.com/emails").strip()
TURNSTILE_SITE_KEY = os.environ.get("TURNSTILE_SITE_KEY", "").strip()
TURNSTILE_SECRET_KEY = os.environ.get("TURNSTILE_SECRET_KEY", "").strip()
TURNSTILE_VERIFY_URL = os.environ.get(
    "TURNSTILE_VERIFY_URL",
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
).strip()
ALLOWED_ORIGINS = {
    o.strip().rstrip("/").lower()
    for o in os.environ.get("ALLOWED_ORIGINS", "").split(",")
    if o.strip()
}

EMAIL_IP_HOUR_WINDOW_SEC = 3600
EMAIL_IP_HOUR_LIMIT = int(os.environ.get("EMAIL_IP_HOUR_LIMIT", "3"))
EMAIL_IP_DAY_WINDOW_SEC = 86400
EMAIL_IP_DAY_LIMIT = int(os.environ.get("EMAIL_IP_DAY_LIMIT", "5"))
EMAIL_RECIPIENT_COOLDOWN_SEC = int(os.environ.get("EMAIL_RECIPIENT_COOLDOWN_SEC", "1800"))
EMAIL_RECIPIENT_DAY_LIMIT = int(os.environ.get("EMAIL_RECIPIENT_DAY_LIMIT", "2"))
EMAIL_GLOBAL_DAY_LIMIT = int(os.environ.get("EMAIL_GLOBAL_DAY_LIMIT", "90"))

_EMAIL_LOCAL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$")
_EMAIL_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
_EMAIL_TLD_RE = re.compile(r"^[A-Za-z]{2,63}$")
_CTRL_OR_WS_RE = re.compile(r"[\x00-\x1f\x7f\s]+")
_AUTHOR_LINK_RE = re.compile(r"(?:https?://|www\.|://)", re.IGNORECASE)
_RESERVED_DOMAINS = {"localhost", "example.com", "example.org", "example.net"}
_RESERVED_TLDS = (".local", ".localhost", ".invalid", ".test", ".example")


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
_thread_local = threading.local()
_ip_hits: dict[str, list[float]] = {}
_global_hits: list[float] = []
_email_semaphore = threading.Semaphore(4)
_card_count = 0


def get_db() -> sqlite3.Connection:
    conn = getattr(_thread_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(str(DB_PATH), timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
        conn.execute("PRAGMA temp_store=MEMORY;")
        _thread_local.conn = conn
    return conn


def is_email_configured() -> bool:
    return bool(RESEND_API_KEY and RESEND_SENDER_EMAIL)


def hash_recipient(email: str) -> str:
    return hashlib.sha256(email.lower().encode("utf-8")).hexdigest()


def hash_ip(ip: str) -> str:
    return hashlib.sha256(ip.strip().encode("utf-8")).hexdigest()


def validate_recipient_email(value) -> tuple[str | None, str | None]:
    if not isinstance(value, str):
        return None, "Please enter a valid recipient email address."
    cleaned = value.strip()
    if not cleaned or len(cleaned) > 254:
        return None, "Please enter a valid recipient email address."
    if any(ch in cleaned for ch in (",", ";", "<", ">")) or re.search(r"[\x00-\x1f\x7f\s]", cleaned):
        return None, "Please enter a single valid email address."
    if cleaned.count("@") != 1:
        return None, "Please enter a valid recipient email address."
    local, domain = cleaned.split("@", 1)
    if not _EMAIL_LOCAL_RE.match(local) or local.startswith(".") or local.endswith(".") or ".." in local:
        return None, "Please enter a valid recipient email address."
    domain_lower = domain.lower()
    if len(domain_lower) > 253 or "." not in domain_lower:
        return None, "Please enter a valid recipient email address."
    labels = domain_lower.split(".")
    if any(not _EMAIL_LABEL_RE.match(lbl) for lbl in labels) or not _EMAIL_TLD_RE.match(labels[-1]):
        return None, "Please enter a valid recipient email address."
    if domain_lower in _RESERVED_DOMAINS or domain_lower.endswith(_RESERVED_TLDS):
        return None, "Please enter a real recipient email address."
    normalized = f"{local.lower()}@{domain_lower}"
    if RESEND_SENDER_EMAIL and normalized == RESEND_SENDER_EMAIL.lower():
        return None, "Cannot send a card to the sender address."
    return normalized, None


def sanitize_email_author(from_val: str) -> tuple[str, str | None]:
    if not isinstance(from_val, str):
        return "", None
    cleaned = _CTRL_OR_WS_RE.sub(" ", from_val).strip()[:60]
    if not cleaned:
        return "", None
    if _AUTHOR_LINK_RE.search(cleaned) or "@" in cleaned:
        return "", "Author name cannot contain links or email addresses when sending by email."
    return cleaned, None


def verify_turnstile(token, remote_ip: str) -> bool:
    if not TURNSTILE_SECRET_KEY:
        return True
    if not isinstance(token, str):
        return False
    token = token.strip()
    if not token or len(token) > 4096:
        return False
    data = urlencode({
        "secret": TURNSTILE_SECRET_KEY,
        "response": token,
        "remoteip": remote_ip,
    }).encode("utf-8")
    req = urllib.request.Request(
        TURNSTILE_VERIFY_URL,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
            "User-Agent": "423in-cards/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            if resp.status != 200:
                return False
            parsed = json.loads(resp.read(8192).decode("utf-8"))
            return isinstance(parsed, dict) and parsed.get("success") is True
    except Exception:
        return False


def _check_email_limits_locked(
    conn: sqlite3.Connection,
    ip_hash: str,
    recipient_hash: str,
    now_sec: int,
) -> str | None:
    day_cutoff = now_sec - EMAIL_IP_DAY_WINDOW_SEC
    hour_cutoff = now_sec - EMAIL_IP_HOUR_WINDOW_SEC
    cooldown_cutoff = now_sec - EMAIL_RECIPIENT_COOLDOWN_SEC

    conn.execute("DELETE FROM email_sends WHERE sent_at <= ?", (day_cutoff,))

    global_count = conn.execute(
        "SELECT COUNT(*) FROM email_sends WHERE sent_at > ? AND status = 'sent'",
        (day_cutoff,),
    ).fetchone()[0]
    if global_count >= EMAIL_GLOBAL_DAY_LIMIT:
        return "Daily email limit reached. Please share the card link directly."

    ip_day_count = conn.execute(
        "SELECT COUNT(*) FROM email_sends WHERE ip_hash = ? AND sent_at > ?",
        (ip_hash, day_cutoff),
    ).fetchone()[0]
    if ip_day_count >= EMAIL_IP_DAY_LIMIT:
        return "Daily email limit reached for your connection. Share the link directly."

    ip_hour_count = conn.execute(
        "SELECT COUNT(*) FROM email_sends WHERE ip_hash = ? AND sent_at > ?",
        (ip_hash, hour_cutoff),
    ).fetchone()[0]
    if ip_hour_count >= EMAIL_IP_HOUR_LIMIT:
        return "Too many emails sent recently. Please try again later."

    rec_day_count = conn.execute(
        "SELECT COUNT(*) FROM email_sends WHERE recipient_hash = ? AND sent_at > ? AND status = 'sent'",
        (recipient_hash, day_cutoff),
    ).fetchone()[0]
    if rec_day_count >= EMAIL_RECIPIENT_DAY_LIMIT:
        return "This recipient already reached today's card email limit."

    rec_recent_count = conn.execute(
        "SELECT COUNT(*) FROM email_sends WHERE recipient_hash = ? AND sent_at > ? AND status = 'sent'",
        (recipient_hash, cooldown_cutoff),
    ).fetchone()[0]
    if rec_recent_count >= 1:
        return "A card was recently emailed to this address. Please wait before sending again."

    return None


def check_email_rate_limit(ip: str, recipient_hash: str) -> str | None:
    now_sec = int(time.time())
    ip_h = hash_ip(ip)
    with _lock:
        conn = get_db()
        with conn:
            return _check_email_limits_locked(conn, ip_h, recipient_hash, now_sec)


def reserve_email_slot(ip: str, recipient_hash: str, card_id: str) -> tuple[str | None, int]:
    now_sec = int(time.time())
    ip_h = hash_ip(ip)
    with _lock:
        conn = get_db()
        with conn:
            err = _check_email_limits_locked(conn, ip_h, recipient_hash, now_sec)
            if err:
                return err, 0
            cur = conn.execute(
                "INSERT INTO email_sends (ip_hash, recipient_hash, card_id, sent_at, status) VALUES (?, ?, ?, ?, 'sent')",
                (ip_h, recipient_hash, card_id, now_sec),
            )
            return None, int(cur.lastrowid)


def refund_email_slot(row_id: int) -> None:
    if not row_id:
        return
    with _lock:
        conn = get_db()
        with conn:
            conn.execute(
                "UPDATE email_sends SET status = 'failed_transient' WHERE id = ?",
                (row_id,),
            )


def build_email_content(card_id: str, lang: str, author: str) -> tuple[str, str, str]:
    card_url = f"{PUBLIC_BASE_URL}?{card_id}"
    lang_key = normalize_lang(lang)

    if author:
        if lang_key == "uz":
            subject = f"{author} sizga 423IN.CLUB orqali Yangi 2027-yil tabriknomasini yubordi"
            intro = f"{author} sizga Yangi 2027-yil VHS tabriknomasini yubordi."
            tape_label = "YANGI YIL 2027"
            tape_cta = "▶ KASSETANI BOSIB OCHING"
            osd_mode = "KASSETA TAYYOR"
            cta = "Tabriknomani ochish"
            footer = "423in.club/new-year orqali yuborildi. Agar bu xatni kutmagan bo'lsangiz, e'tibor bermang."
        elif lang_key == "ru":
            subject = f"{author} отправил(а) вам новогоднюю открытку 2027 на 423IN.CLUB"
            intro = f"{author} отправил(а) вам новогоднюю VHS-открытку 2027."
            tape_label = "НОВЫЙ ГОД 2027"
            tape_cta = "▶ НАЖМИТЕ НА КАССЕТУ"
            osd_mode = "КАССЕТА ГОТОВА"
            cta = "Открыть открытку"
            footer = "Отправлено через 423in.club/new-year. Если вы не ждали это письмо, просто проигнорируйте его."
        else:
            subject = f"{author} sent you a New Year 2027 card on 423IN.CLUB"
            intro = f"{author} sent you a New Year 2027 VHS tape."
            tape_label = "NEW YEAR 2027"
            tape_cta = "▶ TAP TAPE TO PLAY"
            osd_mode = "NO TAPE"
            cta = "Open your card"
            footer = "Sent via 423in.club/new-year. Didn't expect this? You can safely ignore this email."
    else:
        if lang_key == "uz":
            subject = "Kimdir sizga 423IN.CLUB orqali Yangi 2027-yil tabriknomasini yubordi"
            intro = "Kimdir sizga anonim Yangi 2027-yil VHS tabriknomasini yubordi."
            tape_label = "YANGI YIL 2027"
            tape_cta = "▶ KASSETANI BOSIB OCHING"
            osd_mode = "KASSETA TAYYOR"
            cta = "Tabriknomani ochish"
            footer = "423in.club/new-year orqali anonim yuborildi. Agar bu xatni kutmagan bo'lsangiz, e'tibor bermang."
        elif lang_key == "ru":
            subject = "Кто-то отправил вам новогоднюю открытку 2027 на 423IN.CLUB"
            intro = "Кто-то отправил вам анонимную новогоднюю VHS-открытку 2027."
            tape_label = "НОВЫЙ ГОД 2027"
            tape_cta = "▶ НАЖМИТЕ НА КАССЕТУ"
            osd_mode = "КАССЕТА ГОТОВА"
            cta = "Открыть открытку"
            footer = "Отправлено анонимно через 423in.club/new-year. Если вы не ждали это письмо, просто проигнорируйте его."
        else:
            subject = "Someone sent you a New Year 2027 card on 423IN.CLUB"
            intro = "Someone sent you an anonymous New Year 2027 VHS tape."
            tape_label = "NEW YEAR 2027"
            tape_cta = "▶ TAP TAPE TO PLAY"
            osd_mode = "NO TAPE"
            cta = "Open your card"
            footer = "Sent anonymously via 423in.club/new-year. Didn't expect this? You can safely ignore this email."

    text_content = f"{intro}\n\n{cta}: {card_url}\n\n{footer}\n"

    esc_subject = html.escape(subject, quote=True)
    esc_intro = html.escape(intro, quote=True)
    esc_tape_label = html.escape(tape_label, quote=True)
    esc_tape_cta = html.escape(tape_cta, quote=True)
    esc_osd = html.escape(osd_mode, quote=True)
    esc_footer = html.escape(footer, quote=True)
    esc_url = html.escape(card_url, quote=True)

    stripes_cell = (
        '<td width="22" style="width:22px;vertical-align:middle;padding:0;">'
        '<table role="presentation" width="22" cellspacing="0" cellpadding="0" border="0">'
        '<tr><td height="4" style="height:4px;line-height:4px;font-size:1px;background:#df3624;">&nbsp;</td></tr>'
        '<tr><td height="2" style="height:2px;line-height:2px;font-size:1px;">&nbsp;</td></tr>'
        '<tr><td height="4" style="height:4px;line-height:4px;font-size:1px;background:#ef7618;">&nbsp;</td></tr>'
        '<tr><td height="2" style="height:2px;line-height:2px;font-size:1px;">&nbsp;</td></tr>'
        '<tr><td height="4" style="height:4px;line-height:4px;font-size:1px;background:#f0b82e;">&nbsp;</td></tr>'
        "</table></td>"
    )

    html_content = (
        "<!DOCTYPE html>"
        f'<html lang="{lang_key}">'
        '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{esc_subject}</title></head>"
        '<body style="margin:0;padding:24px 10px;background:#0c0c0b;color:#f2ede2;'
        'font-family:Helvetica,Arial,sans-serif;">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#0c0c0b;">'
        '<tr><td align="center">'
        # Outer 1990s Matte-Black TV/VCR Chassis
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="max-width:480px;background:#131210;border:2px solid #2e2c27;border-radius:14px;">'
        '<tr><td style="padding:18px 18px 16px;">'
        # CRT Screen Housing
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="background:#0d1525;border:3px solid #24221e;border-radius:10px;">'
        '<tr><td style="padding:12px 14px 14px;">'
        # Top VCR OSD row
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr>'
        '<td align="left" style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;'
        f'font-weight:700;letter-spacing:0.1em;color:#f2ede2;"><span style="background:#070706;padding:2px 6px;border-radius:2px;">{esc_osd}</span></td>'
        '<td align="right" style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;'
        'font-weight:700;letter-spacing:0.1em;color:#f2ede2;"><span style="background:#070706;padding:2px 6px;border-radius:2px;">SP</span></td>'
        '</tr></table>'
        # Center CRT Screen Greeting
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr><td align="center" style="padding:26px 12px 24px;">'
        '<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;font-weight:700;'
        'letter-spacing:0.18em;color:#f0b82e;margin-bottom:10px;">423IN.CLUB // 2027</div>'
        f'<div style="font-size:18px;line-height:1.45;font-weight:700;color:#f2ede2;margin-bottom:10px;">{esc_intro}</div>'
        '<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;font-weight:700;'
        f'letter-spacing:0.12em;color:#f0b82e;">{esc_tape_cta}</div>'
        '</td></tr></table>'
        # Bottom VCR OSD row
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr>'
        '<td align="left" style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;'
        'font-weight:700;letter-spacing:0.1em;color:#f2ede2;"><span style="background:#070706;padding:2px 6px;border-radius:2px;">423-NY27</span></td>'
        '<td align="right" style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;'
        'font-weight:700;letter-spacing:0.1em;color:#f2ede2;"><span style="background:#070706;padding:2px 6px;border-radius:2px;">00:20:27</span></td>'
        '</tr></table>'
        '</td></tr></table>'
        # Brand Badge above VHS Slot
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr><td align="center" style="padding:12px 0 10px;">'
        '<span style="display:inline-block;padding:3px 10px;background:#0c0c0b;'
        'border:1px solid #4d4329;border-radius:2px;font-family:ui-monospace,Menlo,Consolas,monospace;'
        'font-size:10px;font-weight:700;letter-spacing:0.18em;color:#e4c16a;">'
        '<span style="color:#df3624;">&#9632;</span>'
        '<span style="color:#ef7618;">&#9632;</span>'
        '<span style="color:#f0b82e;">&#9632;</span> '
        '423IN.CLUB</span>'
        '</td></tr></table>'
        # Clickable VHS Tape inside VCR Slot
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="background:#070706;border:1px solid #2b2823;border-radius:6px;">'
        '<tr><td style="padding:6px;">'
        f'<a href="{esc_url}" target="_blank" rel="noopener noreferrer" '
        'style="display:block;text-decoration:none;background:#191815;border:1px solid #3c3831;border-radius:4px;padding:5px 8px;">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr>'
        '<td width="8" style="width:8px;border-right:1px solid #2c2924;">&nbsp;</td>'
        '<td style="padding:0 5px;">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        'style="background:#f2ede2;border-radius:3px;">'
        '<tr>'
        f'{stripes_cell}'
        '<td align="center" style="padding:9px 8px;">'
        '<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;font-weight:700;'
        f'letter-spacing:0.14em;color:#161513;line-height:1.2;">{esc_tape_label}</div>'
        '<div style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;font-weight:700;'
        f'letter-spacing:0.1em;color:#bd2617;margin-top:3px;">{esc_tape_cta}</div>'
        '</td>'
        f'{stripes_cell}'
        '</tr></table>'
        '</td>'
        '<td width="8" style="width:8px;border-left:1px solid #2c2924;">&nbsp;</td>'
        '</tr></table></a>'
        '</td></tr></table>'
        # Physical VCR Buttons & RCA Jacks / Power LED Strip
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">'
        '<tr>'
        '<td align="left" valign="middle" style="padding:12px 2px 2px;font-size:10px;letter-spacing:2px;white-space:nowrap;">'
        '<span style="color:#f0b82e;">&#9679;</span>'
        '<span style="color:#f2ede2;">&#9679;</span>'
        '<span style="color:#df3624;">&#9679;</span>'
        '</td>'
        '<td align="center" valign="middle" style="padding:12px 4px 2px;font-family:ui-monospace,Menlo,Consolas,monospace;'
        'font-size:9px;font-weight:700;letter-spacing:0.08em;color:#7a7469;">'
        'POWER &nbsp;&middot;&nbsp; REW &nbsp;&middot;&nbsp; '
        '<span style="color:#e4c16a;">PLAY</span> &nbsp;&middot;&nbsp; FF &nbsp;&middot;&nbsp; EJECT'
        '</td>'
        '<td align="right" valign="middle" style="padding:12px 2px 2px;font-size:10px;color:#f0b82e;white-space:nowrap;">&#9679;</td>'
        '</tr></table>'
        '</td></tr></table>'
        # Direct Link & Footer below TV
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;">'
        '<tr><td align="center" style="padding:14px 12px 6px;font-family:ui-monospace,Menlo,Consolas,monospace;'
        'font-size:12px;word-break:break-all;">'
        f'<a href="{esc_url}" style="color:#f0b82e;text-decoration:underline;">{esc_url}</a>'
        '</td></tr>'
        '<tr><td align="center" style="padding:4px 12px 0;font-size:11px;line-height:1.45;color:#9a9488;">'
        f'{esc_footer}'
        '</td></tr></table>'
        '</td></tr></table></body></html>'
    )
    return subject, text_content, html_content


def send_resend_email(recipient_email: str, card_id: str, lang: str, author: str) -> tuple[bool, str | None, bool]:
    subject, text_content, html_content = build_email_content(card_id, lang, author)
    sender_name_clean = _CTRL_OR_WS_RE.sub(" ", RESEND_SENDER_NAME).replace("<", "").replace(">", "").strip()
    from_header = f"{sender_name_clean} <{RESEND_SENDER_EMAIL}>" if sender_name_clean else RESEND_SENDER_EMAIL
    payload = {
        "from": from_header,
        "to": [recipient_email],
        "subject": subject,
        "html": html_content,
        "text": text_content,
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        RESEND_API_URL,
        data=raw,
        method="POST",
        headers={
            "Authorization": f"Bearer {RESEND_API_KEY}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "423in-cards/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=6.0) as resp:
            if resp.status in (200, 201, 202):
                return True, None, False
            if 400 <= resp.status < 500:
                return False, "Could not deliver email. Please check the address and try again.", False
            return False, "Email service is temporarily unavailable. Share the link directly instead.", True
    except urllib.error.HTTPError as exc:
        if 400 <= exc.code < 500:
            return False, "Could not deliver email. Please check the address and try again.", False
        return False, "Email service is temporarily unavailable. Share the link directly instead.", True
    except Exception:
        return False, "Email service is temporarily unavailable. Share the link directly instead.", True


def ensure_store() -> None:
    global _card_count
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(DB_PATH.parent, 0o700)
    except OSError:
        pass

    conn = get_db()
    with conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS cards (
                id         TEXT PRIMARY KEY,
                name       TEXT NOT NULL,
                message    TEXT NOT NULL,
                from_name  TEXT NOT NULL DEFAULT '',
                lang       TEXT NOT NULL DEFAULT 'en',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS email_sends (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_hash        TEXT NOT NULL,
                recipient_hash TEXT NOT NULL,
                card_id        TEXT NOT NULL,
                sent_at        INTEGER NOT NULL,
                status         TEXT NOT NULL DEFAULT 'sent'
            )
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_email_sends_sent_at ON email_sends(sent_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_email_sends_ip ON email_sends(ip_hash, sent_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_email_sends_recipient ON email_sends(recipient_hash, sent_at)")

        if DATA_DIR.is_dir():
            migrated = 0
            for p in DATA_DIR.iterdir():
                if p.suffix != ".json" or p.name.startswith(".") or not ID_RE.match(p.stem):
                    continue
                try:
                    parsed = json.loads(p.read_text(encoding="utf-8"))
                    if not (
                        isinstance(parsed, dict)
                        and isinstance(parsed.get("name"), str)
                        and isinstance(parsed.get("message"), str)
                    ):
                        continue
                    cid = p.stem.lower()
                    from_name = parsed.get("from") if isinstance(parsed.get("from"), str) else ""
                    lang = normalize_lang(parsed.get("lang"))
                    created_at = parsed.get("createdAt")
                    if not isinstance(created_at, str) or not created_at.strip():
                        created_at = datetime.fromtimestamp(p.stat().st_mtime, tz=timezone.utc).isoformat()
                    cur = conn.execute(
                        """
                        INSERT OR IGNORE INTO cards (id, name, message, from_name, lang, created_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (cid, parsed["name"], parsed["message"], from_name, lang, created_at),
                    )
                    if cur.rowcount:
                        migrated += 1
                except Exception:
                    continue
            if migrated:
                print(f"Migrated {migrated} legacy JSON card(s) into {DB_PATH}", flush=True)

    try:
        os.chmod(DB_PATH, 0o600)
    except OSError:
        pass

    _card_count = conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0]


def generate_id(conn: sqlite3.Connection, length: int = 6) -> str:
    for _ in range(25):
        cid = "".join(secrets.choice(ID_ALPHABET) for _ in range(length))
        row = conn.execute("SELECT 1 FROM cards WHERE id = ?", (cid,)).fetchone()
        if row is None:
            return cid
    return secrets.token_hex(5)


def insert_card(conn: sqlite3.Connection, card_id: str, record: dict) -> None:
    conn.execute(
        """
        INSERT INTO cards (id, name, message, from_name, lang, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            card_id.lower(),
            record["name"],
            record["message"],
            record.get("from", ""),
            normalize_lang(record.get("lang")),
            record["createdAt"],
        ),
    )


def read_card(card_id: str) -> dict | None:
    try:
        conn = get_db()
        row = conn.execute(
            "SELECT name, message, from_name, lang FROM cards WHERE id = ?",
            (card_id.lower(),),
        ).fetchone()
    except Exception:
        return None
    if row is None:
        return None
    return {
        "name": row["name"],
        "message": row["message"],
        "from": row["from_name"],
        "lang": normalize_lang(row["lang"]),
    }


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
            return self._send_json(200, {
                "ok": True,
                "count": count,
                "max": MAX_CARDS,
                "storage": "sqlite",
                "emailEnabled": is_email_configured(),
            })

        if pathname == "/new-year/api/config":
            return self._send_json(200, {
                "emailEnabled": is_email_configured(),
                "turnstileSiteKey": TURNSTILE_SITE_KEY if TURNSTILE_SECRET_KEY else "",
            })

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

        recipient_raw = body.get("recipientEmail")
        honeypot = body.get("website")
        turnstile_token = body.get("turnstileToken")
        has_recipient = recipient_raw is not None and not (isinstance(recipient_raw, str) and not recipient_raw.strip())

        with _lock:
            if _card_count >= MAX_CARDS:
                return self._send_json(503, {"error": "Card storage limit reached."})
            conn = get_db()
            with conn:
                cid = generate_id(conn)
                insert_card(conn, cid, record)
            _card_count += 1

        if not has_recipient:
            return self._send_json(201, {"id": cid})

        email_sent = False
        email_error = ""
        client_ip = self._client_ip()

        if isinstance(honeypot, str) and honeypot.strip():
            email_error = "Email request rejected."
        elif ALLOWED_ORIGINS and self.headers.get("Origin", "").strip().rstrip("/").lower() not in ALLOWED_ORIGINS:
            email_error = "Invalid request origin."
        elif not is_email_configured():
            email_error = "Email delivery is not configured on the server yet."
        else:
            normalized_email, email_val_err = validate_recipient_email(recipient_raw)
            if email_val_err or not normalized_email:
                email_error = email_val_err or "Please enter a valid recipient email address."
            else:
                safe_author, author_err = sanitize_email_author(from_val)
                if author_err:
                    email_error = author_err
                else:
                    rec_hash = hash_recipient(normalized_email)
                    rate_err = check_email_rate_limit(client_ip, rec_hash)
                    if rate_err:
                        email_error = rate_err
                    elif TURNSTILE_SECRET_KEY and not verify_turnstile(turnstile_token, client_ip):
                        email_error = "Security check failed. Please retry."
                    elif not _email_semaphore.acquire(blocking=False):
                        email_error = "Email service is busy right now. Please share the link directly."
                    else:
                        try:
                            reserve_err, row_id = reserve_email_slot(client_ip, rec_hash, cid)
                            if reserve_err:
                                email_error = reserve_err
                            else:
                                ok, send_err, is_transient = send_resend_email(
                                    normalized_email,
                                    cid,
                                    lang,
                                    safe_author,
                                )
                                if ok:
                                    email_sent = True
                                else:
                                    email_error = send_err or "Could not deliver email."
                                    if is_transient:
                                        refund_email_slot(row_id)
                        finally:
                            _email_semaphore.release()

        resp_payload: dict = {"id": cid, "emailSent": email_sent}
        if not email_sent and email_error:
            resp_payload["emailError"] = email_error
        return self._send_json(201, resp_payload)


class SafeHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def finish_request(self, request, client_address) -> None:
        request.settimeout(15.0)
        super().finish_request(request, client_address)


def main() -> None:
    ensure_store()
    srv = SafeHTTPServer((HOST, PORT), CardHandler)
    print(f"423in-cards API listening on http://{HOST}:{PORT} (db: {DB_PATH}, count: {_card_count}/{MAX_CARDS})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
