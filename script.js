(() => {
  /* 1. Touch / Click / Keyboard Pull-Out Media Holders */
  document.querySelectorAll(".vhs-holder, .disk-holder").forEach((holder) => {
    holder.addEventListener("click", () => {
      const pulled = holder.classList.toggle("is-pulled");
      holder.setAttribute("aria-pressed", String(pulled));
    });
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

  const dlgCrt = document.getElementById("dlg-crt");
  const modeBadge = document.getElementById("vcr-mode-badge");
  const chBadge = document.getElementById("vcr-ch-badge");
  const stageTs = document.getElementById("vcr-stage-ts");
  const stageTitle = document.getElementById("vcr-stage-title");
  const stageDetail = document.getElementById("vcr-stage-detail");
  const progressFill = document.getElementById("vcr-progress-fill");

  const rewBtn = document.getElementById("vcr-rew");
  const playBtn = document.getElementById("vcr-play");
  const ffBtn = document.getElementById("vcr-ff");
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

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

  function renderChapter(idx, moveFocus = false) {
    if (!activeTape) return;
    const chapters = activeTape.chapters;
    chapterIdx = (idx + chapters.length) % chapters.length;
    const ch = chapters[chapterIdx];

    if (chBadge) chBadge.textContent = `CH 0${chapterIdx + 1} / 0${chapters.length}`;
    if (stageTs) stageTs.textContent = ch.ts;
    if (stageTitle) stageTitle.textContent = ch.title;
    if (stageDetail) stageDetail.textContent = ch.detail;
    if (progressFill) progressFill.style.width = `${((chapterIdx + 1) / chapters.length) * 100}%`;
    if (dlgCrt) dlgCrt.setAttribute("aria-labelledby", `vcr-tab-${chapterIdx}`);

    dlgSteps?.querySelectorAll(".vcr-ch-btn").forEach((btn, i) => {
      const selected = i === chapterIdx;
      btn.classList.toggle("is-current", selected);
      btn.setAttribute("aria-selected", String(selected));
      btn.setAttribute("tabindex", selected ? "0" : "-1");
      if (selected && moveFocus) btn.focus();
    });
  }

  function restartPlayTimer() {
    clearInterval(playTimer);
    if (!isPlaying) return;
    playTimer = setInterval(() => {
      renderChapter(chapterIdx + 1);
    }, 3600);
  }

  function setPlaying(playing) {
    isPlaying = playing;
    dlg?.classList.toggle("is-playing", playing);
    if (playBtn) {
      playBtn.classList.toggle("is-active", playing);
      playBtn.setAttribute("aria-pressed", String(playing));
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
      restartPlayTimer();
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
          b.id = `vcr-tab-${idx}`;
          b.setAttribute("role", "tab");
          b.setAttribute("aria-controls", "dlg-crt");
          b.textContent = ch.label;
          b.addEventListener("click", () => {
            renderChapter(idx);
            restartPlayTimer();
            tapeSecs = (idx + 1) * 12;
            if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
          });
          b.addEventListener("keydown", (e) => {
            let nextIdx = null;
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              nextIdx = idx + 1;
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              nextIdx = idx - 1;
            } else if (e.key === "Home") {
              nextIdx = 0;
            } else if (e.key === "End") {
              nextIdx = item.chapters.length - 1;
            }
            if (nextIdx !== null) {
              e.preventDefault();
              renderChapter(nextIdx, true);
              restartPlayTimer();
              tapeSecs = (chapterIdx + 1) * 12;
              if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
            }
          });
          dlgSteps.appendChild(b);
        });
      }

      renderChapter(0);
      setPlaying(!reducedMotionQuery.matches);

      if (typeof dlg.showModal === "function") dlg.showModal();
    });
  });

  rewBtn?.addEventListener("click", () => {
    flashRewindEffect();
    renderChapter(chapterIdx - 1);
    restartPlayTimer();
    tapeSecs = Math.max(0, tapeSecs - 12);
    if (dlgCounter) dlgCounter.textContent = formatCounter(tapeSecs);
  });

  ffBtn?.addEventListener("click", () => {
    renderChapter(chapterIdx + 1);
    restartPlayTimer();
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
  const requiredFields = [
    { el: form?.elements.namedItem("name"), label: "NAME / ORG" },
    { el: form?.elements.namedItem("reply"), label: "EMAIL OR TELEGRAM" },
    { el: form?.elements.namedItem("message"), label: "MESSAGE" }
  ];

  requiredFields.forEach(({ el }) => {
    el?.addEventListener("input", () => {
      if (el.value.trim()) el.removeAttribute("aria-invalid");
    });
  });

  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const missing = [];
    requiredFields.forEach(({ el, label }) => {
      if (!el) return;
      if (!el.value.trim()) {
        el.setAttribute("aria-invalid", "true");
        missing.push({ el, label });
      } else {
        el.removeAttribute("aria-invalid");
      }
    });

    if (missing.length > 0) {
      if (msgEl) {
        msgEl.textContent = `ERR: REQUIRED — ${missing.map((m) => m.label).join(", ")}.`;
        msgEl.className = "form-msg is-error";
      }
      missing[0].el.focus();
      return;
    }

    const name = requiredFields[0].el.value.trim();
    const reply = requiredFields[1].el.value.trim();
    const msg = requiredFields[2].el.value.trim();
    const subject = encodeURIComponent(`[423IN Portfolio] Message from ${name}`);
    const body = encodeURIComponent(`From: ${name}\nReply via: ${reply}\n\n${msg}`);
    window.location.href = `mailto:crew@423in.dev?subject=${subject}&body=${body}`;

    if (msgEl) {
      msgEl.textContent = `MAIL DRAFT OPENED FOR CREW@423IN.DEV — OR COPY EMAIL ABOVE.`;
      msgEl.className = "form-msg is-success";
    }
  });
})();
