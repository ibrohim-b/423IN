# 423IN New Year Short-Link Card API

Zero-dependency Python 3 stdlib server (`server.py`) powering short links like:
`https://423in.club/new-year?k9x2m7`

- Stores cards in a SQLite database (`/var/lib/423in-cards/cards.db`, WAL mode, `0600` permissions, outside git so deploys never wipe cards).
- On startup, idempotently migrates any legacy JSON files from `/var/lib/423in-cards/cards/*.json` into SQLite (`INSERT OR IGNORE`) without deleting or modifying them.
- Only returns the exact card matching `:id` (never leaks other cards or timestamps).
- Hardened against floods: 16 KB max body, per-IP rate limit (15 / 10 min using `CF-Connecting-IP`), global rate limit (120 / min), `MAX_CARDS=5000` disk cap, tight socket timeouts, and systemd `MemoryMax=96M` / `ProtectSystem=strict`.

## Endpoints
- `POST /new-year/api/cards` — `{ "name": "Alex", "message": "...", "from": "...", "lang": "en", "recipientEmail": "optional@example.com", "website": "", "turnstileToken": "..." }` → `201 { "id": "k9x2m7" }` (or `{ "id": "k9x2m7", "emailSent": true }` / `{ "id": "k9x2m7", "emailSent": false, "emailError": "..." }` when `recipientEmail` is provided)
- `GET /new-year/api/cards/:id` → `200 { "id": "k9x2m7", "name": "Alex", "message": "..." }`
- `GET /new-year/api/config` → `200 { "emailEnabled": true, "turnstileSiteKey": "..." }` (public config only, never leaks secrets)
- `GET /new-year/api/health` → `200 { "ok": true, "count": ..., "max": 5000, "storage": "sqlite", "emailEnabled": true }`

## Email Delivery (Resend) & Anti-Abuse
- Zero extra dependencies or processes: `server.py` calls Resend's transactional API (`https://api.resend.com/emails`) directly with Python stdlib `urllib.request`.
- Never stores `recipientEmail`, `website`, `turnstileToken`, or raw client IPs on disk — only SHA-256 hashes (`ip_hash`, `recipient_hash`) are kept in the `email_sends` SQLite table so cooldowns and daily caps persist across restarts.
- If the card has an optional `from` author name, the email includes it (sanitized, links and `@` blocked when sending by email). If `from` is blank, the email is sent anonymously.
- Never includes the card's `message` body or recipient `name` inside the email — only a fixed localized template (`en`, `uz`, `ru`) and the card link.
- Multi-layer protection: Cloudflare Turnstile (when configured), honeypot field (`website`), `Origin` allowlist (`ALLOWED_ORIGINS`), strict email validation, concurrency cap (`Semaphore(4)`), per-IP limits (`3/hour`, `5/day`), per-recipient cooldown (`1 / 30 min`, `2/day` via SHA-256 hash), and global daily cap (`90/day`, safety buffer under Resend's 100/day free tier).

## Secret Environment File (`/etc/423in-cards.env`)
Create `/etc/423in-cards.env` (readable only by root/ubuntu, e.g. `chmod 640`, `chown root:ubuntu`):
```ini
RESEND_API_KEY=re_...
RESEND_SENDER_EMAIL=cards@423in.club
RESEND_SENDER_NAME=423IN.CLUB
# Optional (strongly recommended to block bots):
TURNSTILE_SITE_KEY=0x4AAAAAAA...
TURNSTILE_SECRET_KEY=0x4AAAAAAA...
```
In Cloudflare DNS for `423in.club`, add the **DKIM** and **SPF** records shown by Resend when adding your domain, plus a **DMARC** TXT record (`_dmarc` → `v=DMARC1; p=none;`).

Then reload systemd without deleting any existing cards:
```bash
sudo cp /var/www/423in.club/new-year/server/423in-cards.service /etc/systemd/system/423in-cards.service
sudo systemctl daemon-reload
sudo systemctl restart 423in-cards
```

## Local test
```bash
DATA_DIR=/tmp/423in-cards-test python3 new-year/server/server.py
```

## VPS Setup (systemd + Nginx + Cloudflare)
Installed at `/etc/systemd/system/423in-cards.service` and proxied behind `/etc/nginx/sites-enabled/423in.club` with:
- `/etc/nginx/conf.d/423in-limits.conf` (Cloudflare real-IP ranges + rate/connection limits)
- `location ^~ /new-year/server/` blocked (`404`)
- `location /new-year/api/` proxied to `127.0.0.1:8787` with `client_max_body_size 20k;`
