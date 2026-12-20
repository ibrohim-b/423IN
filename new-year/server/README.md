# 423IN New Year Short-Link Card API

Zero-dependency Python 3 stdlib server (`server.py`) powering short links like:
`https://423in.club/new-year?k9x2m7`

- Stores one small JSON file per card in `/var/lib/423in-cards/cards/<id>.json` (atomic writes, outside git so deploys never wipe cards).
- Only returns the exact card matching `:id` (never leaks other cards or timestamps).
- Hardened against floods: 16 KB max body, per-IP rate limit (15 / 10 min using `CF-Connecting-IP`), global rate limit (120 / min), `MAX_CARDS=5000` disk cap, tight socket timeouts, and systemd `MemoryMax=96M` / `ProtectSystem=strict`.

## Endpoints
- `POST /new-year/api/cards` — `{ "name": "Alex", "message": "..." }` → `201 { "id": "k9x2m7" }`
- `GET /new-year/api/cards/:id` → `200 { "id": "k9x2m7", "name": "Alex", "message": "..." }`
- `GET /new-year/api/health` → `200 { "ok": true, "count": ..., "max": 5000 }`

## Local test
```bash
DATA_DIR=/tmp/423in-cards-test python3 new-year/server/server.py
```

## VPS Setup (systemd + Nginx + Cloudflare)
Installed at `/etc/systemd/system/423in-cards.service` and proxied behind `/etc/nginx/sites-enabled/423in.club` with:
- `/etc/nginx/conf.d/423in-limits.conf` (Cloudflare real-IP ranges + rate/connection limits)
- `location ^~ /new-year/server/` blocked (`404`)
- `location /new-year/api/` proxied to `127.0.0.1:8787` with `client_max_body_size 20k;`
