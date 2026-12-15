(() => {
  /* 1. Analog Grain Toggle */
  const grainBtn = document.getElementById("toggle-grain");
  grainBtn?.addEventListener("click", () => {
    const off = document.body.classList.toggle("grain-off");
    grainBtn.textContent = off ? "GRAIN: OFF" : "GRAIN: ON";
    grainBtn.setAttribute("aria-pressed", String(!off));
  });

  /* 2. Touch / Click Pull-Out VHS Holders */
  document.querySelectorAll(".vhs-holder").forEach((holder) => {
    holder.addEventListener("click", () => {
      holder.classList.toggle("is-pulled");
    });
  });

  /* 2b. Lightweight Contact Sheet <-> Credits Hover Sync */
  const filmFrames = Array.from(document.querySelectorAll(".film-frame"));
  const creditRows = Array.from(document.querySelectorAll(".credit-row"));

  function highlightMember(key) {
    filmFrames.forEach((el) => el.classList.toggle("is-highlighted", el.dataset.member === key));
    creditRows.forEach((el) => el.classList.toggle("is-highlighted", el.dataset.member === key));
  }

  [...filmFrames, ...creditRows].forEach((el) => {
    const key = el.dataset.member;
    if (!key) return;
    el.addEventListener("mouseenter", () => highlightMember(key));
    el.addEventListener("focusin", () => highlightMember(key));
    el.addEventListener("mouseleave", () => highlightMember(null));
    el.addEventListener("focusout", () => highlightMember(null));
  });

  /* 3. Physical VHS Back Cover + Playable VCR Chapter Deck */
  const tapes = {
    fidescore: {
      tag: "TAPE-01 // VHS HI-FI",
      cat: "CAT. NO. 423-01",
      format: "VHS HI-FI // SP",
      where: "1ST PLACE · EUROTECH × HKTE HACKATHON · MUNICH · JUN 2026",
      title: "FidesCore",
      desc: "Multi-agent company evaluation platform. Specialist agents gather, cross-examine, and verify evidence into a transparent verdict instead of an opaque black-box score.",
      credits: [
        ["EVENT", "EUROTECH × HKTE (MUNICH)"],
        ["AWARD", "1ST PLACE — FINTECH TRACK"],
        ["ARCHITECTURE", "MULTI-AGENT VERIFICATION"],
        ["FORMAT", "NTSC-423 / 36H SPRINT"]
      ],
      chapters: [
        {
          label: "01. DATA INGESTION",
          ts: "T+00:08:15",
          title: "Ingest Company Filings & Live Signals",
          detail: "Pulls financial statements, corporate registries, and public risk filings into structured entity records with source provenance."
        },
        {
          label: "02. SPECIALIST AGENTS",
          ts: "T+00:19:40",
          title: "Parallel Domain Audits",
          detail: "Dedicated financial, legal, and market agents evaluate risk independently without sharing premature bias."
        },
        {
          label: "03. CROSS-CHECK",
          ts: "T+00:31:10",
          title: "Adversarial Evidence Review",
          detail: "Agents challenge conflicting claims and flag missing citations before any score is allowed to finalize."
        },
        {
          label: "04. AUDITABLE VERDICT",
          ts: "T+00:44:00",
          title: "Traceable Risk Report",
          detail: "Outputs a human-readable due-diligence verdict linked line-by-line to underlying evidence."
        }
      ],
      repo: "https://github.com/itsamirkhon/fidescore"
    },
    lagrange: {
      tag: "TAPE-02 // VHS SP",
      cat: "CAT. NO. 423-02",
      format: "VHS SP // ARCHIVE",
      where: "3RD PLACE · NATIONAL AI HACKATHON · TASHKENT · NOV 2026",
      title: "Lagrange Rx",
      desc: "Procurement planner for prescription pharma importers. Verified documents feed a ClientGraph ontology and digital twin, followed by MILP optimization and an Order #3735 legality audit.",
      credits: [
        ["EVENT", "NATIONAL AI (TASHKENT)"],
        ["AWARD", "3RD PLACE OVERALL"],
        ["ENGINE", "CLIENTGRAPH + MILP SOLVER"],
        ["COMPLIANCE", "MIN. HEALTH ORDER #3735"]
      ],
      chapters: [
        {
          label: "01. DOC VERIFICATION",
          ts: "T+00:06:30",
          title: "Human-in-the-Loop Intake",
          detail: "Parses supplier invoices and prescription import manifests with mandatory human sign-off on sensitive fields."
        },
        {
          label: "02. CLIENTGRAPH",
          ts: "T+00:18:05",
          title: "Ontology & Digital Twin",
          detail: "Maps drugs, warehouses, shelf-life windows, and demand curves into a unified ClientGraph knowledge model."
        },
        {
          label: "03. MILP SOLVER",
          ts: "T+00:32:50",
          title: "Stochastic Procurement Plan",
          detail: "Runs Mixed-Integer Linear Programming under demand uncertainty to minimize stockouts and expiry waste."
        },
        {
          label: "04. ORDER #3735 AUDIT",
          ts: "T+00:45:20",
          title: "Independent Legality Gate",
          detail: "Validates every proposed order against Ministry of Health Order #3735 regulations before dispatch."
        }
      ],
      repo: "https://github.com/itsamirkhon/lagrange-main"
    }
  };

  const dlg = document.getElementById("tape-dialog");
  const dlgClose = document.getElementById("dlg-close");
  const dlgTag = document.getElementById("dlg-tag");
  const dlgCounter = document.getElementById("dlg-counter");
  const dlgCat = document.getElementById("dlg-cat");
  const dlgFormat = document.getElementById("dlg-format");
  const dlgWhere = document.getElementById("dlg-where");
  const dlgTitle = document.getElementById("dlg-title");
  const dlgDesc = document.getElementById("dlg-desc");
  const dlgCredits = document.getElementById("dlg-credits");
  const dlgSteps = document.getElementById("dlg-steps");
  const dlgRepo = document.getElementById("dlg-repo");

  const modeBadge = document.getElementById("vcr-mode-badge");
  const chBadge = document.getElementById("vcr-ch-badge");
  const stageTs = document.getElementById("vcr-stage-ts");
  const stageTitle = document.getElementById("vcr-stage-title");
  const stageDetail = document.getElementById("vcr-stage-detail");
  const progressFill = document.getElementById("vcr-progress-fill");

  const rewBtn = document.getElementById("vcr-rew");
  const playBtn = document.getElementById("vcr-play");
  const ffBtn = document.getElementById("vcr-ff");

  let activeTape = null;
  let chapterIdx = 0;
  let isPlaying = false;
  let playTimer = null;
  let counterTimer = null;
  let tapeSecs = 0;

  function formatCounter(sec) {
    const h = String(Math.floor(sec / 3600)).padStart(2, "0");
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function renderChapter(idx) {
    if (!activeTape) return;
    const chapters = activeTape.chapters;
    chapterIdx = (idx + chapters.length) % chapters.length;
    const ch = chapters[chapterIdx];

    if (chBadge) chBadge.textContent = `CH 0${chapterIdx + 1} / 0${chapters.length}`;
    if (stageTs) stageTs.textContent = ch.ts;
    if (stageTitle) stageTitle.textContent = ch.title;
    if (stageDetail) stageDetail.textContent = ch.detail;
    if (progressFill) progressFill.style.width = `${((chapterIdx + 1) / chapters.length) * 100}%`;

    dlgSteps?.querySelectorAll(".vcr-ch-btn").forEach((btn, i) => {
      btn.classList.toggle("is-current", i === chapterIdx);
      btn.setAttribute("aria-selected", String(i === chapterIdx));
    });
  }

  function setPlaying(playing) {
    isPlaying = playing;
    dlg?.classList.toggle("is-playing", playing);
    if (playBtn) {
      playBtn.classList.toggle("is-active", playing);
      playBtn.textContent = playing ? "PAUSE ❚❚" : "PLAY ▶";
    }
    if (modeBadge) {
      modeBadge.textContent = playing ? "PLAY ▶" : "PAUSED ❚❚";
    }

    clearInterval(playTimer);
    clearInterval(counterTimer);

    if (playing) {
      counterTimer = setInterval(() => {
        tapeSecs += 1;
        if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
      }, 1000);
      playTimer = setInterval(() => {
        renderChapter(chapterIdx + 1);
      }, 3600);
    }
  }

  function flashRewindEffect() {
    dlg?.classList.add("is-rewinding");
    setTimeout(() => dlg?.classList.remove("is-rewinding"), 450);
  }

  document.querySelectorAll(".btn-inspect").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = tapes[btn.dataset.tape];
      if (!item || !dlg) return;

      activeTape = item;
      tapeSecs = 8;
      if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
      if (dlgTag) dlgTag.textContent = item.tag;
      if (dlgCat) dlgCat.textContent = item.cat;
      if (dlgFormat) dlgFormat.textContent = item.format;
      if (dlgWhere) dlgWhere.textContent = item.where;
      if (dlgTitle) dlgTitle.textContent = item.title;
      if (dlgDesc) dlgDesc.textContent = item.desc;
      if (dlgRepo) dlgRepo.href = item.repo;

      if (dlgCredits) {
        dlgCredits.innerHTML = "";
        item.credits.forEach(([k, v]) => {
          const row = document.createElement("div");
          row.className = "vhs-credit-row";
          const dt = document.createElement("dt");
          dt.textContent = k;
          const dd = document.createElement("dd");
          dd.textContent = v;
          row.append(dt, dd);
          dlgCredits.appendChild(row);
        });
      }

      if (dlgSteps) {
        dlgSteps.innerHTML = "";
        item.chapters.forEach((ch, idx) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "vcr-ch-btn";
          b.setAttribute("role", "tab");
          b.textContent = ch.label;
          b.addEventListener("click", () => {
            renderChapter(idx);
            tapeSecs = (idx + 1) * 12;
            if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
          });
          dlgSteps.appendChild(b);
        });
      }

      renderChapter(0);
      setPlaying(true);

      if (typeof dlg.showModal === "function") dlg.showModal();
    });
  });

  rewBtn?.addEventListener("click", () => {
    flashRewindEffect();
    renderChapter(chapterIdx - 1);
    tapeSecs = Math.max(0, tapeSecs - 12);
    if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
  });

  ffBtn?.addEventListener("click", () => {
    renderChapter(chapterIdx + 1);
    tapeSecs += 12;
    if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
  });

  playBtn?.addEventListener("click", () => {
    setPlaying(!isPlaying);
  });

  function ejectTape() {
    setPlaying(false);
    dlg?.close();
  }

  dlgClose?.addEventListener("click", ejectTape);
  dlg?.addEventListener("close", () => setPlaying(false));
  dlg?.addEventListener("click", (e) => {
    if (e.target === dlg) ejectTape();
  });

  // Optional deep-link ?inspect=fidescore|lagrange
  const initialInspect = new URLSearchParams(window.location.search).get("inspect");
  if (initialInspect && tapes[initialInspect]) {
    document.querySelector(`.btn-inspect[data-tape="${initialInspect}"]`)?.click();
  }

  /* 4. Copy Button */
  document.querySelectorAll("button.btn-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const val = btn.dataset.copy;
      if (!val) return;
      const orig = btn.textContent;
      try {
        await navigator.clipboard.writeText(val);
        btn.textContent = `${val.toUpperCase()} [COPIED]`;
      } catch {
        btn.textContent = val.toUpperCase();
      }
      setTimeout(() => {
        btn.textContent = orig;
      }, 1800);
    });
  });

  /* 5. Contact Form */
  const form = document.getElementById("signal-form");
  const msgEl = document.getElementById("form-msg");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = form.elements.namedItem("name")?.value.trim();
    const reply = form.elements.namedItem("reply")?.value.trim();
    const msg = form.elements.namedItem("message")?.value.trim();

    if (!name || !reply || !msg) {
      if (msgEl) {
        msgEl.textContent = "ERR: FILL ALL FIELDS.";
        msgEl.style.color = "var(--red)";
      }
      return;
    }

    if (msgEl) {
      msgEl.textContent = `SIGNAL LOGGED FOR ${name.toUpperCase()}.`;
      msgEl.style.color = "var(--gold)";
    }
    form.reset();
  });
})();
