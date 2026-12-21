const DEFAULT_CARD = {
  name: "Friend",
  message:
    "Four engineers from Tashkent, Nukus, and Astana signing off on 2026.\n\nWishing you calm servers, fast builds, curious teams, and projects you're proud to ship in 2027.\n\nHappy New Year from 423IN.CLUB.",
  from: "",
  lang: "en"
};

const VALID_LANGS = new Set(["en", "uz", "ru"]);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const tv = document.getElementById("tv");
const crtScreen = document.getElementById("crt-screen");
const crtContent = document.getElementById("crt-content");
const osdMode = document.getElementById("osd-mode");
const osdCounter = document.getElementById("osd-counter");
const srStatus = document.getElementById("sr-status");
const loadNotice = document.getElementById("load-notice");

const tapeBtn = document.getElementById("tape-btn");
const tapeSpineText = document.getElementById("tape-spine-text");
const btnPower = document.getElementById("btn-power");
const btnRew = document.getElementById("btn-rew");
const btnPlay = document.getElementById("btn-play");
const btnFf = document.getElementById("btn-ff");
const btnEject = document.getElementById("btn-eject");

const API_BASE = "/new-year/api/cards";
const CONFIG_URL = "/new-year/api/config";
const SHORT_ID_RE = /^[a-z0-9_-]{3,16}$/i;
const EMAIL_RE = /^[^\s@<>(),;]+@[^\s@<>(),;]+\.[^\s@<>(),;]{2,}$/;
const AUTHOR_LINK_RE = /(?:https?:\/\/|www\.|:\/\/)/i;

const openReaderBtn = document.getElementById("open-reader");
const readerDialog = document.getElementById("reader-dialog");
const closeReaderBtn = document.getElementById("close-reader");
const readerDoneBtn = document.getElementById("reader-done");
const readerTitle = document.getElementById("reader-title");
const readerBody = document.getElementById("reader-body");
const readerFrom = document.getElementById("reader-from");

const openMakerBtn = document.getElementById("open-maker");
const makerDialog = document.getElementById("maker-dialog");
const makerTitle = document.getElementById("maker-title");
const makerForm = document.getElementById("maker-form");
const makerResult = document.getElementById("maker-result");
const closeMakerBtn = document.getElementById("close-maker");

const inputName = document.getElementById("input-name");
const inputFrom = document.getElementById("input-from");
const inputLang = document.getElementById("input-lang");
const inputMessage = document.getElementById("input-message");
const inputEmail = document.getElementById("input-email");
const inputWebsite = document.getElementById("input-website");
const emailModeTag = document.getElementById("email-mode-tag");
const emailHint = document.getElementById("email-hint");
const turnstileWrap = document.getElementById("turnstile-wrap");
const countName = document.getElementById("count-name");
const countFrom = document.getElementById("count-from");
const countMessage = document.getElementById("count-message");
const makerStatus = document.getElementById("maker-status");
const btnCreate = document.getElementById("btn-create");

let emailConfig = { loaded: false, emailEnabled: true, turnstileSiteKey: "" };
let configFetchPromise = null;
let turnstileScriptPromise = null;
let turnstileWidgetId = null;
let turnstileToken = "";

const resultStatus = document.getElementById("result-status");
const shareUrlInput = document.getElementById("share-url");
const btnCopyAgain = document.getElementById("btn-copy-again");
const btnPreviewCard = document.getElementById("btn-preview-card");
const btnMakeAnother = document.getElementById("btn-make-another");

let state = "unloaded"; // off | unloaded | inserting | tracking | playing | paused | ejecting
let card = DEFAULT_CARD;
let loadErrorKind = null; // null | "not_found" | "network" | "invalid_hash"
let lastCreatedUrl = "";

let seqTimer = null;
let trackTimer = null;
let powerTimer = null;
let typeTimer = null;
let counterTimer = null;
let counterSec = 0;

let scrollEl = null;
let msgEl = null;
let fromEl = null;
let cursorEl = null;
let messageChars = [];
let typePos = 0;
let typeMs = 24;

function clipChars(value, max) {
  if (typeof value !== "string") return "";
  return Array.from(value.trim()).slice(0, max).join("");
}

function normalizeLang(value) {
  if (typeof value !== "string") return "en";
  const norm = value.trim().toLowerCase();
  return VALID_LANGS.has(norm) ? norm : "en";
}

function formatGreetingHeading(data) {
  if (data.lang === "uz") return `Yangi 2027-yil muborak, ${data.name}`;
  if (data.lang === "ru") return `С Новым 2027 годом, ${data.name}`;
  return `Happy New Year 2027, ${data.name}`;
}

function announce(text) {
  if (!srStatus) return;
  srStatus.textContent = "";
  requestAnimationFrame(() => {
    srStatus.textContent = text;
  });
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(token) {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function deflateBytes(input) {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(input);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function inflateBytes(input) {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(input);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function normalizeCardObj(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const name = clipChars(parsed.n ?? parsed.name, 80);
  const message = clipChars(parsed.m ?? parsed.message, 4000);
  const from = clipChars(parsed.f ?? parsed.from, 60);
  const lang = normalizeLang(parsed.l ?? parsed.lang);
  if (!name && !message) return null;
  return { name: name || "Friend", message, from, lang };
}

async function encodeCard(data) {
  const payload = { n: data.name, m: data.message };
  if (data.from) payload.f = data.from;
  if (data.lang && data.lang !== "en") payload.l = data.lang;
  const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await deflateBytes(rawBytes);
  if (compressed && compressed.length < rawBytes.length) {
    return `z.${bytesToBase64Url(compressed)}`;
  }
  return bytesToBase64Url(rawBytes);
}

async function decodeCard(token) {
  if (!token) return null;
  try {
    if (token.startsWith("z.")) {
      const inflated = await inflateBytes(base64UrlToBytes(token.slice(2)));
      if (!inflated) return null;
      return normalizeCardObj(JSON.parse(new TextDecoder().decode(inflated)));
    }
    const bytes = base64UrlToBytes(token);
    return normalizeCardObj(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

function extractShortIdFromLocation() {
  const search = window.location.search || "";
  if (search.startsWith("?") && search.length > 1) {
    const params = new URLSearchParams(search);
    const explicit = params.get("id");
    if (explicit && SHORT_ID_RE.test(explicit.trim())) {
      return explicit.trim();
    }
    for (const part of search.slice(1).split("&")) {
      if (!part || part.includes("=")) continue;
      let decoded = part;
      try {
        decoded = decodeURIComponent(part);
      } catch {}
      decoded = decoded.trim();
      if (SHORT_ID_RE.test(decoded)) return decoded;
    }
  }
  const hash = window.location.hash.replace(/^#/, "").trim();
  if (hash && !hash.startsWith("z.") && !hash.startsWith("t=") && SHORT_ID_RE.test(hash)) {
    return hash;
  }
  return null;
}

async function fetchCardById(id) {
  try {
    const res = await fetch(`${API_BASE}/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (res.status === 404 || res.status === 400) {
      return { status: "not_found", card: null };
    }
    if (!res.ok) {
      return { status: "network", card: null };
    }
    const data = await res.json();
    const normalized = normalizeCardObj(data);
    if (!normalized) return { status: "not_found", card: null };
    return { status: "ok", card: normalized };
  } catch {
    return { status: "network", card: null };
  }
}

async function loadCardFromLocation() {
  const shortId = extractShortIdFromLocation();
  if (shortId) {
    const result = await fetchCardById(shortId);
    if (result.status === "ok") {
      return { card: result.card, errorKind: null, shortId };
    }
    return { card: DEFAULT_CARD, errorKind: result.status, shortId };
  }
  const raw = window.location.hash.replace(/^#/, "").trim();
  if (!raw) {
    return { card: DEFAULT_CARD, errorKind: null, shortId: null };
  }
  const decoded = await decodeCard(raw.startsWith("t=") ? raw.slice(2) : raw);
  if (decoded) {
    return { card: decoded, errorKind: null, shortId: null };
  }
  return { card: DEFAULT_CARD, errorKind: "invalid_hash", shortId: null };
}

function renderLoadNotice(errorKind, shortId) {
  loadNotice.replaceChildren();
  if (!errorKind) {
    loadNotice.hidden = true;
    return;
  }

  const prefix = document.createElement("span");
  prefix.className = "notice-prefix";
  prefix.textContent = "!";

  const text = document.createElement("span");
  if (errorKind === "not_found") {
    text.textContent = `Card "${shortId}" was not found. Showing the default 423IN.CLUB tape.`;
  } else if (errorKind === "invalid_hash") {
    text.textContent = "This card link looks broken or incomplete. Showing the default 423IN.CLUB tape.";
  } else {
    text.textContent = "Could not load this card right now. Showing the default 423IN.CLUB tape.";
  }

  loadNotice.append(prefix, text);

  if (errorKind === "network") {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "notice-retry";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => {
      applyLocationCard();
    });
    loadNotice.appendChild(retry);
  }

  loadNotice.hidden = false;
}

function updateTapeLabel() {
  if (!tapeSpineText) return;
  if (card === DEFAULT_CARD) {
    tapeSpineText.textContent = "NEW YEAR 2027";
    tapeBtn.setAttribute("aria-label", "Insert VHS tape to play greeting");
  } else {
    const shortName = clipChars(card.name, 20).toUpperCase();
    tapeSpineText.textContent = `FOR ${shortName}`;
    tapeBtn.setAttribute("aria-label", `Insert VHS tape for ${card.name}`);
  }
}

function formatTime(sec) {
  const h = String(Math.floor(sec / 3600)).padStart(2, "0");
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function clearTimers() {
  clearTimeout(seqTimer);
  clearInterval(typeTimer);
  clearInterval(counterTimer);
  seqTimer = null;
  typeTimer = null;
  counterTimer = null;
}

function startCounter() {
  clearInterval(counterTimer);
  counterTimer = setInterval(() => {
    counterSec += 1;
    osdCounter.textContent = formatTime(counterSec);
  }, 1000);
}

function resetCounter() {
  clearInterval(counterTimer);
  counterTimer = null;
  counterSec = 0;
  osdCounter.textContent = "00:00:00";
}

function syncControlsDisabled(next) {
  tapeBtn.disabled = next !== "unloaded";
  btnPlay.disabled = next === "off" || next === "inserting" || next === "tracking" || next === "ejecting";
  btnRew.disabled = next !== "playing" && next !== "paused";
  btnFf.disabled = next !== "playing" && next !== "paused";
  btnEject.disabled = next === "off" || next === "unloaded" || next === "ejecting";
  openReaderBtn.hidden = !(next === "playing" || next === "paused");
}

function setState(next, modeText) {
  state = next;
  tv.dataset.state = next;
  btnPower.setAttribute("aria-pressed", String(next !== "off"));
  btnPlay.classList.toggle("is-active", next === "playing");
  btnPlay.setAttribute("aria-pressed", String(next === "playing"));
  syncControlsDisabled(next);

  const labels = {
    off: "",
    unloaded: "NO TAPE",
    inserting: "LOADING",
    tracking: "TRACKING",
    playing: "PLAY ▶",
    paused: "PAUSE ❚❚",
    ejecting: "EJECT ▲"
  };
  osdMode.textContent = modeText ?? labels[next] ?? "";
}

function flashTracking(ms = 560) {
  clearTimeout(trackTimer);
  if (reducedMotion.matches) return;
  tv.classList.add("is-tracking");
  trackTimer = setTimeout(() => tv.classList.remove("is-tracking"), ms);
}

function flashPower(on) {
  clearTimeout(powerTimer);
  crtScreen.classList.remove("is-power-on", "is-power-off");
  if (reducedMotion.matches) return;
  void crtScreen.offsetWidth;
  crtScreen.classList.add(on ? "is-power-on" : "is-power-off");
  powerTimer = setTimeout(() => crtScreen.classList.remove("is-power-on", "is-power-off"), 360);
}

function updateScrollableFade() {
  if (!scrollEl) return;
  const scrollable = scrollEl.scrollHeight > scrollEl.clientHeight + 2;
  scrollEl.classList.toggle("is-scrollable", scrollable);
}

function renderIdle() {
  crtContent.replaceChildren();
  scrollEl = null;
  msgEl = null;
  fromEl = null;
  cursorEl = null;

  const wrap = document.createElement("div");
  wrap.className = "screen-idle";

  const title = document.createElement("p");
  title.className = "idle-title";
  title.textContent = loadErrorKind === "not_found" ? "TAPE NOT FOUND" : "NO SIGNAL";

  const sub = document.createElement("p");
  sub.className = "idle-sub";
  sub.textContent = loadErrorKind ? "TAP DEFAULT TAPE" : "TAP TAPE TO PLAY";

  wrap.append(title, sub);
  crtContent.appendChild(wrap);
}

function renderTracking() {
  crtContent.replaceChildren();
  const msg = document.createElement("div");
  msg.className = "tracking-msg";
  msg.textContent = "AUTO TRACKING...";
  crtContent.appendChild(msg);
}

function finishTyping() {
  clearInterval(typeTimer);
  typeTimer = null;
  typePos = messageChars.length;
  if (msgEl) {
    msgEl.textContent = card.message;
  }
  if (fromEl) {
    fromEl.hidden = !card.from;
  }
  if (cursorEl) {
    cursorEl.remove();
    cursorEl = null;
  }
  updateScrollableFade();
}

function runTyping() {
  clearInterval(typeTimer);
  if (!msgEl || typePos >= messageChars.length) {
    finishTyping();
    return;
  }
  typeTimer = setInterval(() => {
    if (state !== "playing") {
      clearInterval(typeTimer);
      typeTimer = null;
      return;
    }
    typePos += 1;
    if (msgEl) msgEl.textContent = messageChars.slice(0, typePos).join("");
    updateScrollableFade();
    if (typePos >= messageChars.length) finishTyping();
  }, typeMs);
}

function renderGreeting() {
  crtContent.replaceChildren();

  const wrap = document.createElement("article");
  wrap.className = "greeting";

  const heading = document.createElement("h2");
  heading.className = "greeting-to";
  heading.textContent = formatGreetingHeading(card);

  const body = document.createElement("p");
  body.className = "greeting-text";

  msgEl = document.createElement("span");
  cursorEl = document.createElement("span");
  cursorEl.className = "type-cursor";
  cursorEl.setAttribute("aria-hidden", "true");
  body.append(msgEl, cursorEl);

  fromEl = document.createElement("p");
  fromEl.className = "greeting-from";
  fromEl.textContent = card.from ? `— ${card.from}` : "";
  fromEl.hidden = true;

  wrap.append(heading, body, fromEl);
  crtContent.appendChild(wrap);
  scrollEl = wrap;
  scrollEl.scrollTop = 0;

  messageChars = Array.from(card.message);
  const len = messageChars.length;
  typePos = 0;
  // Scale speed smoothly so long messages finish in ~4–8s
  typeMs = len > 0 ? Math.max(10, Math.min(28, Math.round(5200 / len))) : 24;

  const fullAnnouncement = [
    formatGreetingHeading(card),
    card.message,
    card.from ? `From ${card.from}` : ""
  ].filter(Boolean).join(". ");
  announce(`Playing greeting. ${fullAnnouncement}`);

  if (reducedMotion.matches || len === 0) {
    finishTyping();
  } else {
    runTyping();
  }
}

function insertTape() {
  if (state !== "unloaded") return;
  clearTimers();
  setState("inserting");
  announce("Inserting tape.");

  seqTimer = setTimeout(() => {
    setState("tracking");
    renderTracking();
    flashTracking(reducedMotion.matches ? 100 : 580);

    seqTimer = setTimeout(() => {
      tv.classList.remove("is-tracking");
      resetCounter();
      setState("playing");
      renderGreeting();
      startCounter();
    }, reducedMotion.matches ? 120 : 580);
  }, reducedMotion.matches ? 100 : 480);
}

function togglePlay() {
  if (state === "off") return;
  if (state === "unloaded") {
    insertTape();
    return;
  }
  if (state === "playing") {
    clearInterval(typeTimer);
    clearInterval(counterTimer);
    setState("paused");
    announce("Paused.");
  } else if (state === "paused") {
    setState("playing");
    startCounter();
    announce("Playing.");
    if (typePos < messageChars.length) runTyping();
  }
}

function rewindTape() {
  if (state !== "playing" && state !== "paused") return;
  clearTimers();
  flashTracking(260);
  resetCounter();
  setState("playing", "REW ◀◀");
  renderGreeting();
  startCounter();
  seqTimer = setTimeout(() => {
    if (state === "playing") osdMode.textContent = "PLAY ▶";
  }, 420);
}

function fastForwardTape() {
  if (state !== "playing" && state !== "paused") return;
  if (typePos < messageChars.length) {
    finishTyping();
  }
  if (scrollEl) scrollEl.scrollTop = 0;
  osdMode.textContent = "FF ▶▶";
  announce("Skipped to full message.");
  clearTimeout(seqTimer);
  seqTimer = setTimeout(() => {
    if (state === "playing") osdMode.textContent = "PLAY ▶";
    else if (state === "paused") osdMode.textContent = "PAUSE ❚❚";
  }, 380);
}

function ejectTape() {
  if (state === "off" || state === "unloaded" || state === "ejecting") return;
  clearTimers();
  tv.classList.remove("is-tracking");
  resetCounter();
  setState("ejecting");
  renderIdle();
  announce("Tape ejected.");

  seqTimer = setTimeout(() => {
    setState("unloaded");
  }, reducedMotion.matches ? 80 : 400);
}

function togglePower() {
  clearTimers();
  tv.classList.remove("is-tracking");
  if (state === "off") {
    flashPower(true);
    resetCounter();
    setState("unloaded");
    renderIdle();
    announce("TV powered on.");
  } else {
    flashPower(false);
    resetCounter();
    setState("off");
    crtContent.replaceChildren();
    announce("TV powered off.");
  }
}

async function copyToClipboard(text, hostEl = document.body) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    hostEl.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function attachSafeBackdropClose(dialog) {
  let startedOnBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => {
    startedOnBackdrop = e.target === dialog;
  });
  dialog.addEventListener("click", (e) => {
    if (startedOnBackdrop && e.target === dialog) {
      dialog.close();
    }
    startedOnBackdrop = false;
  });
}

function updateCharCount(inputEl, countEl, max) {
  const used = Array.from(inputEl.value).length;
  countEl.textContent = `${used}/${max}`;
}

function clearFieldError(inputEl) {
  inputEl.removeAttribute("aria-invalid");
  inputEl.removeAttribute("aria-describedby");
}

function fetchEmailConfig() {
  if (emailConfig.loaded) return Promise.resolve(emailConfig);
  if (configFetchPromise) return configFetchPromise;
  configFetchPromise = fetch(CONFIG_URL, { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (data && typeof data === "object") {
        emailConfig = {
          loaded: true,
          emailEnabled: data.emailEnabled !== false,
          turnstileSiteKey: typeof data.turnstileSiteKey === "string" ? data.turnstileSiteKey.trim() : ""
        };
      }
      updateEmailUI();
      return emailConfig;
    })
    .catch(() => emailConfig)
    .finally(() => {
      configFetchPromise = null;
    });
  return configFetchPromise;
}

function loadTurnstileScript() {
  if (window.turnstile && typeof window.turnstile.render === "function") {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-turnstile="1"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.turnstile), { once: true });
      existing.addEventListener("error", () => reject(new Error("turnstile_load_failed")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.dataset.turnstile = "1";
    script.addEventListener("load", () => resolve(window.turnstile), { once: true });
    script.addEventListener("error", () => reject(new Error("turnstile_load_failed")), { once: true });
    document.head.appendChild(script);
  }).catch((err) => {
    turnstileScriptPromise = null;
    throw err;
  });
  return turnstileScriptPromise;
}

function ensureTurnstileRendered() {
  const siteKey = emailConfig.turnstileSiteKey;
  if (!siteKey || !inputEmail.value.trim()) return;
  loadTurnstileScript()
    .then((api) => {
      if (!api || typeof api.render !== "function") return;
      if (!inputEmail.value.trim()) return;
      if (turnstileWidgetId !== null) return;
      turnstileWrap.innerHTML = "";
      turnstileWidgetId = api.render(turnstileWrap, {
        sitekey: siteKey,
        theme: "dark",
        callback: (token) => {
          turnstileToken = typeof token === "string" ? token : "";
        },
        "expired-callback": () => {
          turnstileToken = "";
        },
        "error-callback": () => {
          turnstileToken = "";
        }
      });
    })
    .catch(() => {
      turnstileToken = "";
    });
}

function resetTurnstile() {
  turnstileToken = "";
  if (turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.reset === "function") {
    try {
      window.turnstile.reset(turnstileWidgetId);
    } catch {}
  }
}

function updateEmailUI() {
  const fromVal = clipChars(inputFrom.value, 60);
  const emailVal = inputEmail.value.trim();

  if (fromVal) {
    emailModeTag.textContent = "With author";
    emailModeTag.classList.add("is-author");
    emailHint.textContent = `Email will show it's from "${fromVal}" — your email address is never asked or stored.`;
  } else {
    emailModeTag.textContent = "Anonymous";
    emailModeTag.classList.remove("is-author");
    emailHint.textContent = 'Leave "From" blank to send anonymously — your own email is never asked or stored.';
  }

  if (!btnCreate.disabled) {
    btnCreate.textContent = emailVal ? "Create & Send Email" : "Create & Copy Link";
  }

  const showTurnstile = Boolean(emailConfig.turnstileSiteKey && emailVal);
  turnstileWrap.hidden = !showTurnstile;
  if (showTurnstile) {
    ensureTurnstileRendered();
  }
}

function showMakerFormView() {
  makerTitle.textContent = "Make a card";
  makerForm.hidden = false;
  makerResult.hidden = true;
  makerStatus.textContent = "";
  makerStatus.className = "maker-status";
  updateEmailUI();
}

function showMakerResultView(url, statusText, isWarning = false) {
  makerTitle.textContent = "Your card is ready";
  makerForm.hidden = true;
  makerResult.hidden = false;
  shareUrlInput.value = url;
  resultStatus.textContent = statusText;
  resultStatus.className = isWarning ? "maker-status is-warning" : "maker-status";
  btnCopyAgain.focus();
}

function openReader() {
  readerTitle.textContent = formatGreetingHeading(card);
  readerBody.textContent = card.message;
  if (card.from) {
    readerFrom.textContent = `— ${card.from}`;
    readerFrom.hidden = false;
  } else {
    readerFrom.hidden = true;
  }
  readerDialog.showModal();
}

// Controls
tapeBtn.addEventListener("click", () => {
  if (state === "unloaded") insertTape();
});
btnPlay.addEventListener("click", togglePlay);
btnRew.addEventListener("click", rewindTape);
btnFf.addEventListener("click", fastForwardTape);
btnEject.addEventListener("click", ejectTape);
btnPower.addEventListener("click", togglePower);

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (makerDialog.open || readerDialog.open) return;
  const tag = e.target?.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    rewindTape();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    fastForwardTape();
  } else if (e.key === "e" || e.key === "E") {
    ejectTape();
  } else if (e.key === "p" || e.key === "P") {
    togglePower();
  }
});

// Reader Modal
openReaderBtn.addEventListener("click", openReader);
closeReaderBtn.addEventListener("click", () => readerDialog.close());
readerDoneBtn.addEventListener("click", () => readerDialog.close());
attachSafeBackdropClose(readerDialog);

// Maker Modal
openMakerBtn.addEventListener("click", () => {
  showMakerFormView();
  updateCharCount(inputName, countName, 80);
  updateCharCount(inputFrom, countFrom, 60);
  updateCharCount(inputMessage, countMessage, 4000);
  fetchEmailConfig();
  makerDialog.showModal();
});

closeMakerBtn.addEventListener("click", () => makerDialog.close());
attachSafeBackdropClose(makerDialog);

inputName.addEventListener("input", () => {
  clearFieldError(inputName);
  updateCharCount(inputName, countName, 80);
});
inputFrom.addEventListener("input", () => {
  clearFieldError(inputFrom);
  updateCharCount(inputFrom, countFrom, 60);
  updateEmailUI();
});
inputMessage.addEventListener("input", () => {
  clearFieldError(inputMessage);
  updateCharCount(inputMessage, countMessage, 4000);
});
inputEmail.addEventListener("input", () => {
  clearFieldError(inputEmail);
  updateEmailUI();
});

shareUrlInput.addEventListener("focus", () => shareUrlInput.select());

btnCopyAgain.addEventListener("click", async () => {
  if (!lastCreatedUrl) return;
  const ok = await copyToClipboard(lastCreatedUrl, makerDialog);
  resultStatus.textContent = ok
    ? "Link copied to clipboard."
    : "Copy blocked — select the link above and copy manually.";
});

btnPreviewCard.addEventListener("click", () => {
  makerDialog.close();
  clearTimers();
  tv.classList.remove("is-tracking");
  resetCounter();
  setState("unloaded");
  renderIdle();
  insertTape();
});

btnMakeAnother.addEventListener("click", () => {
  inputName.value = "";
  inputFrom.value = "";
  inputMessage.value = "";
  inputEmail.value = "";
  inputWebsite.value = "";
  clearFieldError(inputName);
  clearFieldError(inputFrom);
  clearFieldError(inputMessage);
  clearFieldError(inputEmail);
  updateCharCount(inputName, countName, 80);
  updateCharCount(inputFrom, countFrom, 60);
  updateCharCount(inputMessage, countMessage, 4000);
  resetTurnstile();
  showMakerFormView();
  inputName.focus();
});

makerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = clipChars(inputName.value, 80);
  const from = clipChars(inputFrom.value, 60);
  const lang = normalizeLang(inputLang.value);
  const message = clipChars(inputMessage.value, 4000);
  const recipientEmail = inputEmail.value.trim();
  const website = inputWebsite.value;

  clearFieldError(inputName);
  clearFieldError(inputFrom);
  clearFieldError(inputMessage);
  clearFieldError(inputEmail);

  if (!name || !message) {
    if (!name) {
      inputName.setAttribute("aria-invalid", "true");
      inputName.setAttribute("aria-describedby", "maker-status");
    }
    if (!message) {
      inputMessage.setAttribute("aria-invalid", "true");
      inputMessage.setAttribute("aria-describedby", "maker-status");
    }
    makerStatus.textContent = "! Fill in both Name and Message.";
    makerStatus.className = "maker-status is-error";
    (!name ? inputName : inputMessage).focus();
    return;
  }

  if (recipientEmail) {
    if (recipientEmail.length > 254 || !EMAIL_RE.test(recipientEmail)) {
      inputEmail.setAttribute("aria-invalid", "true");
      inputEmail.setAttribute("aria-describedby", "maker-status");
      makerStatus.textContent = "! Enter a valid recipient email address.";
      makerStatus.className = "maker-status is-error";
      inputEmail.focus();
      return;
    }
    if (from && (AUTHOR_LINK_RE.test(from) || from.includes("@"))) {
      inputFrom.setAttribute("aria-invalid", "true");
      inputFrom.setAttribute("aria-describedby", "maker-status");
      makerStatus.textContent = "! Author name cannot include links or emails when sending by email.";
      makerStatus.className = "maker-status is-error";
      inputFrom.focus();
      return;
    }
    if (emailConfig.turnstileSiteKey && !turnstileToken) {
      makerStatus.textContent = "! Complete the security check below before sending an email.";
      makerStatus.className = "maker-status is-error";
      return;
    }
  }

  const nextCard = { name, message, from, lang };
  const apiPayload = recipientEmail
    ? { ...nextCard, recipientEmail, website, ...(turnstileToken ? { turnstileToken } : {}) }
    : nextCard;

  btnCreate.disabled = true;
  btnCreate.textContent = recipientEmail ? "Sending..." : "Saving...";
  makerStatus.textContent = "";
  makerStatus.className = "maker-status";

  let url = "";
  let usedShortLink = false;
  let emailSent = null;
  let emailError = "";

  try {
    const res = await fetch(API_BASE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(apiPayload)
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.id && SHORT_ID_RE.test(data.id)) {
        url = `${window.location.origin}${window.location.pathname}?${data.id}`;
        window.history.replaceState(null, "", `?${data.id}`);
        usedShortLink = true;
        if (recipientEmail) {
          emailSent = data.emailSent === true;
          emailError = typeof data.emailError === "string" ? data.emailError : "";
        }
      }
    }
  } catch {
    // Fall back to compressed hash link when API is unreachable (e.g. local static server)
  }

  if (recipientEmail) {
    resetTurnstile();
  }

  if (!url) {
    const token = await encodeCard(nextCard);
    url = `${window.location.origin}${window.location.pathname}#${token}`;
    window.history.replaceState(null, "", `#${token}`);
  }

  lastCreatedUrl = url;
  const copied = await copyToClipboard(url, makerDialog);
  card = nextCard;
  loadErrorKind = null;
  renderLoadNotice(null, null);
  updateTapeLabel();

  clearTimers();
  tv.classList.remove("is-tracking");
  resetCounter();
  setState("unloaded");
  renderIdle();

  btnCreate.disabled = false;
  updateEmailUI();

  if (usedShortLink && recipientEmail) {
    if (emailSent) {
      const label = from ? "Email sent!" : "Anonymous email sent!";
      showMakerResultView(
        url,
        copied ? `${label} Short link copied.` : `${label} Select the link below to copy.`
      );
    } else {
      showMakerResultView(
        url,
        `Card saved${copied ? " & link copied" : ""}, but email failed: ${emailError || "could not send."}`,
        true
      );
    }
  } else if (usedShortLink) {
    showMakerResultView(
      url,
      copied ? "Short link copied! Send it to your loved one." : "Saved! Select the link below to copy."
    );
  } else if (recipientEmail) {
    showMakerResultView(
      url,
      copied
        ? "Server offline — email wasn't sent, copied full compressed link instead."
        : "Server offline — email wasn't sent, copy the full compressed link below.",
      true
    );
  } else {
    showMakerResultView(
      url,
      copied
        ? "Short-link server offline — copied full compressed link instead."
        : "Short-link server offline — copy the full compressed link below.",
      true
    );
  }
});

async function applyLocationCard() {
  const result = await loadCardFromLocation();
  card = result.card;
  loadErrorKind = result.errorKind;
  renderLoadNotice(result.errorKind, result.shortId);
  updateTapeLabel();
  clearTimers();
  tv.classList.remove("is-tracking");
  resetCounter();
  setState("unloaded");
  renderIdle();
  if (result.errorKind) {
    announce("Card link could not be loaded. Showing the default greeting tape.");
  }
}

window.addEventListener("hashchange", applyLocationCard);
window.addEventListener("popstate", applyLocationCard);
window.addEventListener("resize", updateScrollableFade);

// Boot
fetchEmailConfig();
applyLocationCard();
