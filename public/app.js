const WIN_START = 480; // 08:00
const WIN_END = 840;   // 14:00
const MAX_CHART_KW = 220;

let activeConversationId = null;
let lastState = null;
let streamStatus = "connecting";

const MODE_HINTS = {
  baseline:
    '<strong>Unsafe (<code>baseline</code>):</strong> Deliberately unlocked autocommit <code>SELECT</code> → <code>INSERT</code>. Two concurrent 50 kW bookings race to 190 kW.',
  "v1-serial-control":
    '<strong>Serial (<code>v1-serial-control</code>):</strong> Sets <code>parallel_tool_calls: false</code> for one turn only. Two separate users still race to 190 kW.',
  "v2-atomic-tx":
    '<strong>Locked (<code>v2-atomic-tx</code>):</strong> Acquires <code>pg_advisory_xact_lock(1)</code> inside one Postgres transaction so concurrent bookings stay within 150 kW.',
};

const el = {
  peakBadge: document.getElementById("peakBadge"),
  peakValue: document.getElementById("peakValue"),
  invariantPill: document.getElementById("invariantPill"),
  modeHint: document.getElementById("modeHint"),
  envStatus: document.getElementById("envStatus"),
  loadChartWrap: document.getElementById("loadChartWrap"),
  bayList: document.getElementById("bayList"),
  violationsBox: document.getElementById("violationsBox"),
  promptInput: document.getElementById("promptInput"),
  runDispatchBtn: document.getElementById("runDispatchBtn"),
  runBurstBtn: document.getElementById("runBurstBtn"),
  newConvBtn: document.getElementById("newConvBtn"),
  seedDayBtn: document.getElementById("seedDayBtn"),
  resetSeedBtn: document.getElementById("resetSeedBtn"),
  exportRunsBtn: document.getElementById("exportRunsBtn"),
  convTag: document.getElementById("convTag"),
  replyFeed: document.getElementById("replyFeed"),
  runsBody: document.getElementById("runsBody"),
  actionError: document.getElementById("actionError"),
};

function updateModeHint() {
  const mode = getSelectedMode();
  if (el.modeHint && MODE_HINTS[mode]) {
    el.modeHint.innerHTML = MODE_HINTS[mode];
  }
}

function getSelectedMode() {
  const checked = document.querySelector('input[name="mode"]:checked');
  return checked ? checked.value : "v2-atomic-tx";
}

function fmtMin(m) {
  const h = Math.floor(m / 60);
  const mins = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLoadChart(state) {
  const W = 680;
  const H = 250;
  const padL = 48;
  const padR = 28;
  const padT = 18;
  const padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const capKw = state.capKw;
  const timeline = state.report.timeline || [];
  const yMax = Math.max(MAX_CHART_KW, state.report.peak_kw + 20);

  const xOf = (m) => padL + ((m - WIN_START) / (WIN_END - WIN_START)) * innerW;
  const yOf = (kw) => padT + innerH - (Math.min(kw, yMax) / yMax) * innerH;

  const gridTicks = [0, 50, 100, 150, 200].filter((t) => t <= yMax);
  const gridLines = gridTicks
    .map((kw) => {
      const y = yOf(kw);
      const isCap = kw === capKw;
      const stroke = isCap ? "#ff4a1f" : "#2b2e33";
      const dash = isCap ? 'stroke-dasharray="6 4"' : "";
      const width = isCap ? 1.5 : 1;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${stroke}" stroke-width="${width}" ${dash} />
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="11" fill="${isCap ? "#ff7e5c" : "#9c9ea3"}">${kw}</text>`;
    })
    .join("");

  const xLabels = [480, 540, 600, 660, 720, 780, 840]
    .map(
      (m) =>
        `<text x="${xOf(m)}" y="${H - 10}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#9c9ea3">${fmtMin(m)}</text>`
    )
    .join("");

  const bars = timeline
    .filter((s) => s.end_min > WIN_START && s.start_min < WIN_END)
    .map((s) => {
      const x1 = xOf(Math.max(s.start_min, WIN_START));
      const x2 = xOf(Math.min(s.end_min, WIN_END));
      const baseH = yOf(0) - yOf(Math.min(s.kw, capKw));
      const safeRect = `<rect x="${x1}" y="${yOf(Math.min(s.kw, capKw))}" width="${Math.max(2, x2 - x1)}" height="${baseH}" fill="#5ab9fc" opacity="0.9" />`;
      const overRect =
        s.kw > capKw
          ? `<rect x="${x1}" y="${yOf(s.kw)}" width="${Math.max(2, x2 - x1)}" height="${yOf(capKw) - yOf(s.kw)}" fill="#ff4a1f" />
             <text x="${(x1 + x2) / 2}" y="${Math.max(padT + 12, yOf(s.kw) - 5)}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#ff7e5c">${s.kw} kW</text>`
          : s.kw >= capKw - 25
            ? `<text x="${(x1 + x2) / 2}" y="${yOf(s.kw) + 16}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#18191b">${s.kw} kW</text>`
            : `<text x="${(x1 + x2) / 2}" y="${yOf(s.kw) - 5}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#eff0f1">${s.kw} kW</text>`;
      return safeRect + overRect;
    })
    .join("");

  const capLabel = `<text x="${W - padR - 4}" y="${yOf(capKw) - 6}" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="#ff7e5c">${Number(capKw)} kW breaker limit</text>`;

  el.loadChartWrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    ${gridLines}
    ${bars}
    ${capLabel}
    <line x1="${padL}" y1="${yOf(0)}" x2="${W - padR}" y2="${yOf(0)}" stroke="#4a4e55" stroke-width="1" />
    ${xLabels}
  </svg>`;
}

function renderBays(state) {
  const isFault = !state.report.ok;
  el.bayList.innerHTML = state.bays
    .map((bay) => {
      const items = state.reservations.filter(
        (r) => r.bay_id === bay.bay_id && r.end_min > WIN_START && r.start_min < WIN_END
      );
      const bars = items
        .map((r) => {
          const clampedStart = Math.max(r.start_min, WIN_START);
          const clampedEnd = Math.min(r.end_min, WIN_END);
          const leftPct = ((clampedStart - WIN_START) / (WIN_END - WIN_START)) * 100;
          const widthPct = Math.max(4, ((clampedEnd - clampedStart) / (WIN_END - WIN_START)) * 100);
          const label = widthPct >= 11 ? `${Number(r.kw)} kW` : "";
          return `<div class="bay-bar ${isFault ? "fault" : ""}" style="inset-inline-start:${leftPct}%;width:${widthPct}%" title="${escapeHtml(r.vehicle_id)} · ${Number(r.kw)} kW · ${fmtMin(r.start_min)}–${fmtMin(r.end_min)}">${label}</div>`;
        })
        .join("");
      const summary = items.length
        ? items.map((r) => `${escapeHtml(r.vehicle_id)} (${Number(r.kw)} kW)`).join(", ")
        : "Open";
      return `<li class="bay-item">
        <div class="bay-row-head">
          <span class="bay-name">${escapeHtml(bay.label)}</span>
          <span class="bay-cap mono">${summary}</span>
        </div>
        <div class="bay-track">${bars}</div>
      </li>`;
    })
    .join("");

  if (state.report.violations.length > 0) {
    el.violationsBox.hidden = false;
    el.violationsBox.innerHTML = `<strong>Invariant violation detected in Postgres</strong><ul>${state.report.violations
      .map((v) => `<li>${escapeHtml(v)}</li>`)
      .join("")}</ul>`;
  } else {
    el.violationsBox.hidden = true;
    el.violationsBox.innerHTML = "";
  }
}

function renderSafeReply(value) {
  return escapeHtml(value).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
}

function renderRuns(state) {
  const runs = state.recentRuns || [];
  if (el.exportRunsBtn) el.exportRunsBtn.disabled = runs.length === 0;
  if (runs.length === 0) {
    el.runsBody.innerHTML = '<tr><td colspan="10" class="empty-cell">No runs recorded yet.</td></tr>';
    el.replyFeed.innerHTML = '<p class="empty-state">No run executed yet in this session.</p>';
    return;
  }

  el.runsBody.innerHTML = runs
    .map((r) => {
      const checkCls = r.invariantOk ? "ok-text" : "fault-text";
      const checkLabel = r.invariantOk ? "OK" : "OVERLOAD";
      const uniqueTraceIds = [...new Set(r.traceIds.filter(Boolean))];
      const traceButtons = uniqueTraceIds
        .map(
          (id) =>
            `<button type="button" class="copy-trace-btn mono" data-trace-id="${escapeHtml(id)}" title="Copy full Sentry trace ID">${escapeHtml(id.slice(0, 10))}</button>`
        )
        .join(" ");
      return `<tr>
        <td class="mono">${escapeHtml(r.mode)}</td>
        <td>${escapeHtml(r.kind)}</td>
        <td class="mono">${r.peakKwAfter} / ${r.limitKw}</td>
        <td class="${checkCls}">${checkLabel}</td>
        <td class="mono">${r.llmCalls}</td>
        <td class="mono">${r.toolCalls}</td>
        <td class="mono">${r.rejectedCount}</td>
        <td class="mono">${r.inputTokens + r.outputTokens}</td>
        <td class="mono">${r.latencyMs} ms</td>
        <td class="mono">${traceButtons || "—"}</td>
      </tr>`;
    })
    .join("");

  for (const btn of el.runsBody.querySelectorAll(".copy-trace-btn")) {
    btn.addEventListener("click", async () => {
      const traceId = btn.dataset.traceId;
      if (!traceId) return;
      try {
        await navigator.clipboard.writeText(traceId);
        const orig = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = orig;
        }, 1200);
      } catch {
        setError(`Trace ID: ${traceId}`);
      }
    });
  }

  el.replyFeed.innerHTML = runs
    .slice(0, 4)
    .map((r) =>
      r.replies
        .map(
          (text, idx) =>
            `<div class="reply-entry ${r.invariantOk ? "safe" : "fault"}">
              <div class="reply-meta mono">${escapeHtml(r.mode)} · ${escapeHtml(r.kind)} · DB peak ${r.peakKwAfter}/${r.limitKw} kW${r.conversationIds[idx] ? ` · ${escapeHtml(r.conversationIds[idx])}` : ""}</div>
              <p class="reply-text">${renderSafeReply(text)}</p>
            </div>`
        )
        .join("")
    )
    .join("");
}

function updateStatusLine(state) {
  el.envStatus.textContent = `model=${state.model} · postgres=${state.dbConnected ? "connected" : "missing DATABASE_URL"} · groq=${state.groqConfigured ? "set" : "missing"} · sentry=${state.sentryConfigured ? "set" : "missing"} · live=${streamStatus}`;
}

function renderState(state) {
  lastState = state;
  const isFault = !state.report.ok;
  el.peakBadge.dataset.state = isFault ? "fault" : "safe";
  el.peakValue.textContent = `${state.report.peak_kw} / ${state.capKw} kW`;
  el.invariantPill.dataset.state = isFault ? "fault" : "safe";
  el.invariantPill.textContent = isFault ? "Overload > 150 kW" : "Within limit";
  updateStatusLine(state);

  renderLoadChart(state);
  renderBays(state);
  renderRuns(state);
}

function setError(msg) {
  if (!msg) {
    el.actionError.hidden = true;
    el.actionError.textContent = "";
    return;
  }
  el.actionError.hidden = false;
  el.actionError.textContent = msg;
}

function setBusy(busy) {
  el.runDispatchBtn.disabled = busy;
  el.runBurstBtn.disabled = busy;
  if (el.seedDayBtn) el.seedDayBtn.disabled = busy;
  el.resetSeedBtn.disabled = busy;
  el.newConvBtn.disabled = busy;
}

if (el.seedDayBtn) {
  el.seedDayBtn.addEventListener("click", async () => {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/seed-day", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderState(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  });
}

async function fetchState() {
  const res = await fetch("/api/state");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  renderState(await res.json());
}

el.resetSeedBtn.addEventListener("click", async () => {
  setError("");
  setBusy(true);
  try {
    const res = await fetch("/api/seed", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderState(data);
  } catch (err) {
    setError(err.message);
  } finally {
    setBusy(false);
  }
});

el.newConvBtn.addEventListener("click", () => {
  activeConversationId = null;
  el.convTag.textContent = "New conversation";
});

for (const btn of document.querySelectorAll(".preset-btn")) {
  btn.addEventListener("click", () => {
    el.promptInput.value = btn.dataset.prompt || "";
    el.promptInput.focus();
  });
}

el.runDispatchBtn.addEventListener("click", async () => {
  const prompt = el.promptInput.value.trim();
  if (!prompt) {
    setError("Enter a dispatch request first.");
    return;
  }
  setError("");
  setBusy(true);
  try {
    const res = await fetch("/api/dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: getSelectedMode(),
        prompt,
        ...(activeConversationId ? { conversationId: activeConversationId } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    activeConversationId = data.run.conversationIds[0] || null;
    el.convTag.textContent = activeConversationId ? `Chat ${activeConversationId}` : "New conversation";
    renderState(data.state);
  } catch (err) {
    setError(err.message);
  } finally {
    setBusy(false);
  }
});

el.runBurstBtn.addEventListener("click", async () => {
  setError("");
  setBusy(true);
  try {
    const res = await fetch("/api/burst", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: getSelectedMode(), resetSeed: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderState(data.state);
  } catch (err) {
    setError(err.message);
  } finally {
    setBusy(false);
  }
});

for (const input of document.querySelectorAll('input[name="mode"]')) {
  input.addEventListener("change", updateModeHint);
}

if (el.exportRunsBtn) {
  el.exportRunsBtn.addEventListener("click", () => {
    const runs = lastState?.recentRuns ?? [];
    if (runs.length === 0) return;
    const blob = new Blob([JSON.stringify(runs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "voltlock-session-runs.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
}

function connectLiveStream() {
  if (typeof EventSource === "undefined") {
    streamStatus = "off";
    return;
  }
  const source = new EventSource("/api/events");
  source.addEventListener("open", () => {
    streamStatus = "connected";
    if (lastState) updateStatusLine(lastState);
  });
  source.addEventListener("state", (evt) => {
    streamStatus = "connected";
    try {
      renderState(JSON.parse(evt.data));
    } catch {
      // ignore malformed event
    }
  });
  source.addEventListener("error", () => {
    streamStatus = "reconnecting";
    if (lastState) updateStatusLine(lastState);
  });
}

updateModeHint();
fetchState()
  .then(() => connectLiveStream())
  .catch((err) => setError(`Could not load state: ${err.message}`));
