/**
 * @id zen-ma
 * @name Zen Ma (Japanese Minimalism)
 * Mizan Layout Plugin: Calm, low-stimulus control plane inspired by Japanese Ma (negative space).
 */
(function registerZenMaPlugin() {
  if (typeof window.registerLayout !== "function") return;

  window.registerLayout("zen-ma", function renderZenMa(state) {
    const esc = window.esc || ((s) => String(s ?? ""));
    const badge = window.badge || ((s) => `<span>${esc(s)}</span>`);
    const isAr = (typeof LANG !== "undefined" ? LANG : localStorage.getItem("mizan_lang")) === "ar";
    const projects = state.projects || [];
    if (!projects.length) {
      return `<div style="max-width:760px;margin:48px auto;text-align:center;color:var(--muted);font-size:14px">${isAr ? "لا توجد مشاريع بعد. افتح Setup لإضافة أول مشروع." : "No projects yet. Open Setup to add your first workspace."}</div>`;
    }

    let curProj = typeof SELECTED_PROJECT !== "undefined" ? SELECTED_PROJECT : window.SELECTED_PROJECT;
    if (!curProj || !projects.some((p) => p.project === curProj)) {
      curProj = projects[0].project;
      if (typeof SELECTED_PROJECT !== "undefined") SELECTED_PROJECT = curProj;
      else window.SELECTED_PROJECT = curProj;
    }
    const proj = projects.find((p) => p.project === curProj) || projects[0];
    const curAgentId = typeof SELECTED_AGENT_ID !== "undefined" ? SELECTED_AGENT_ID : window.SELECTED_AGENT_ID;
    const curLogText = typeof LAST_LOG_TEXT !== "undefined" ? LAST_LOG_TEXT : window.LAST_LOG_TEXT;
    const curToast = typeof TOAST_MSG !== "undefined" ? TOAST_MSG : window.TOAST_MSG;
    const curWtDiff = typeof WT_DIFF_PREVIEW !== "undefined" ? WT_DIFF_PREVIEW : window.WT_DIFF_PREVIEW;
    const tab = window.ZEN_TAB || "now"; // now | tasks | logs

    const projWorkers = (state.missionWorkers || []).filter(
      (w) => String(w.project || "").toLowerCase() === proj.project.toLowerCase()
    );
    const liveSessionsAll = state.liveSessions?.sessions || [];
    const projLiveSessions = liveSessionsAll.filter(
      (s) =>
        String(s.project || "").toLowerCase() === proj.project.toLowerCase() &&
        !(state.missionWorkers || []).some((w) => w.id === s.id)
    );
    const allRunningNow = [
      ...(state.missionWorkers || [])
        .filter((w) => ["running", "paused", "stalled", "blocked"].includes(String(w.status || "").toLowerCase()))
        .map((w) => ({
          id: w.id,
          project: w.project || "Unknown",
          label: w.personaName || w.cliRunner || w.id,
          status: w.status || "running",
          portInfo: w.portRange || (w.portBase ? String(w.portBase) : ""),
        })),
      ...liveSessionsAll
        .filter((s) => ["running", "active", "idle", "paused", "blocked"].includes(String(s.status || "").toLowerCase()))
        .filter((s) => !(state.missionWorkers || []).some((w) => w.id === s.id))
        .map((s) => ({
          id: s.id,
          project: s.project || "Unknown",
          label: s.role || s.agentId || s.id,
          status: s.status || "running",
          portInfo: "",
        })),
    ];
    const projWorktrees = (state.projectWorktrees?.[proj.project] || []).filter(
      (wt) => (wt.commitsAhead || 0) > 0 || (wt.dirtyCount || 0) > 0
    );
    const projDecisions = (state.decisions?.items || []).filter(
      (d) =>
        d.status === "pending" &&
        (String(d.project || "").toLowerCase() === proj.project.toLowerCase() ||
          (proj.project.toLowerCase().includes("venture") && String(d.project || "").toLowerCase() === "brain-v2"))
    );

    const board = state.projectBoards?.[proj.project] || { phases: [] };
    let totalTasks = 0;
    let doneTasks = 0;
    const openTasks = [];
    for (const ph of board.phases || []) {
      for (const tk of ph.tasks || []) {
        totalTasks++;
        if (tk.status === "done") doneTasks++;
        else openTasks.push({ phaseId: ph.id, phaseName: ph.name, ...tk });
      }
    }

    const failedOrBlocked = projWorkers.filter((w) => w.status === "failed" || w.status === "blocked").length;
    const needsYou = projDecisions.length + failedOrBlocked;
    const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
    const activeRunning =
      projWorkers.filter((w) => w.status === "running").length +
      projLiveSessions.filter((s) => ["running", "active"].includes(String(s.status || "").toLowerCase())).length;

    const elapsed = (iso) => {
      if (!iso) return "";
      const sec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
      if (sec < 60) return `${sec}s`;
      const m = Math.floor(sec / 60);
      return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
    };

    const fmtTok = (n) => {
      const v = Number(n) || 0;
      return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v);
    };

    const fmtUsage = (u) => {
      if (!u || !u.measured) return "";
      const costStr = u.cost_usd > 0 ? `$${u.cost_usd.toFixed(4)}` : "$0";
      return `${fmtTok(u.input_tokens)} in · ${fmtTok(u.output_tokens)} out · ${costStr}`;
    };

    const renderCalmAnswer = (text) => {
      const blocks = [];
      let s = String(text || "");
      // Extract fenced code & mermaid blocks before escaping
      s = s.replace(/```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g, (_, lang, code) => {
        const idx = blocks.length;
        const l = String(lang || "").toLowerCase();
        if (l === "mermaid") {
          blocks.push(`<div class="mermaid" style="background:rgba(2,6,23,.65);padding:12px;border-radius:10px;margin:10px 0;overflow:auto">${esc(code.trim())}</div>`);
        } else {
          blocks.push(`<pre style="background:rgba(2,6,23,.72);border:1px solid rgba(148,163,184,.16);padding:12px 14px;border-radius:10px;overflow:auto;margin:10px 0;font-size:12px;line-height:1.55"><code>${esc(code.trimEnd())}</code></pre>`);
        }
        return `@@ZENBLOCK_${idx}@@`;
      });

      const lines = esc(s).split(/\r?\n/);
      const out = [];
      let i = 0;
      const inline = (ln) => ln
        .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '<img src="$2" alt="$1" style="max-width:100%;border-radius:10px;margin:8px 0;display:block" />')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:#38bdf8;text-decoration:underline">$1</a>')
        .replace(/`([^`\n]+)`/g, '<code style="background:rgba(148,163,184,.15);padding:1px 5px;border-radius:4px;font-size:12px">$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong style="color:#f8fafc;font-weight:600">$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

      while (i < lines.length) {
        const line = lines[i];
        // Markdown table
        if (line.trim().startsWith("|") && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
          const splitRow = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          const headers = splitRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim().startsWith("|")) { rows.push(splitRow(lines[i])); i++; }
          out.push(`<div style="overflow-x:auto;margin:10px 0"><table style="width:100%;border-collapse:collapse;font-size:12.5px"><thead><tr>${headers.map((h) => `<th style="text-align:start;padding:6px 10px;border-bottom:1px solid rgba(148,163,184,.25);color:#f8fafc">${inline(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td style="padding:6px 10px;border-bottom:1px solid rgba(148,163,184,.1)">${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
          continue;
        }
        if (/^###\s+/.test(line)) { out.push(`<h4 style="margin:12px 0 6px;font-size:14px;color:#f8fafc">${inline(line.replace(/^###\s+/, ""))}</h4>`); i++; continue; }
        if (/^##\s+/.test(line)) { out.push(`<h3 style="margin:14px 0 6px;font-size:15px;color:#f8fafc">${inline(line.replace(/^##\s+/, ""))}</h3>`); i++; continue; }
        if (/^#\s+/.test(line)) { out.push(`<h2 style="margin:14px 0 8px;font-size:16.5px;color:#f8fafc">${inline(line.replace(/^#\s+/, ""))}</h2>`); i++; continue; }
        if (/^\s*[-*]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(`<li>${inline(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`); i++; }
          out.push(`<ul style="margin:6px 0 10px;padding-inline-start:20px;line-height:1.7">${items.join("")}</ul>`);
          continue;
        }
        if (/^&gt;\s?/.test(line)) { out.push(`<blockquote style="margin:8px 0;padding:6px 12px;border-inline-start:3px solid #d4a853;color:#cbd5e1;background:rgba(212,168,83,.06);border-radius:4px">${inline(line.replace(/^&gt;\s?/, ""))}</blockquote>`); i++; continue; }
        if (!line.trim()) { out.push('<div style="height:6px"></div>'); i++; continue; }
        out.push(`<div style="line-height:1.75">${inline(line)}</div>`);
        i++;
      }

      let html = out.join("");
      html = html.replace(/@@ZENBLOCK_(\d+)@@/g, (_, idx) => blocks[Number(idx)] || "");
      // Lazy-load Mermaid only when a diagram is actually rendered
      if (html.includes('class="mermaid"')) {
        setTimeout(() => {
          if (window.mermaid) { try { window.mermaid.run({ querySelector: ".mermaid" }); } catch {} return; }
          if (!document.getElementById("mizanMermaidCdn")) {
            const sc = document.createElement("script");
            sc.id = "mizanMermaidCdn";
            sc.src = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js";
            sc.onload = () => { try { window.mermaid.initialize({ startOnLoad: false, theme: "dark" }); window.mermaid.run({ querySelector: ".mermaid" }); } catch {} };
            document.head.appendChild(sc);
          }
        }, 50);
      }
      return html;
    };

    const answerMap = (window.__ZEN_ANSWERS = window.__ZEN_ANSWERS || {});
    if (typeof window.copyZenAnswer !== "function") {
      window.copyZenAnswer = function copyZenAnswer(wid) {
        const txt = (window.__ZEN_ANSWERS && window.__ZEN_ANSWERS[wid]) || "";
        if (!txt) return;
        const done = () => {
          if (typeof TOAST_MSG !== "undefined") TOAST_MSG = "Answer copied to clipboard.";
          else window.TOAST_MSG = "Answer copied to clipboard.";
          if (typeof render === "function") render();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(done).catch(done);
        } else {
          done();
        }
      };
    }

    const readonlyAnswers = projWorkers.filter(
      (w) => w.readonly && w.status === "done" && String(w.finalAnswer || "").trim().length > 0
    );
    for (const w of readonlyAnswers) {
      answerMap[w.id] = w.finalAnswer;
    }

    const dotColor = needsYou > 0 ? "#f59e0b" : activeRunning > 0 ? "#38bdf8" : "#4ade80";
    const statusText = needsYou > 0
      ? (isAr ? `${needsYou} يحتاج انتباهك` : `${needsYou} needs you`)
      : activeRunning > 0
        ? (isAr ? `${activeRunning} يعمل بهدوء الآن` : `${activeRunning} working quietly`)
        : (isAr ? "كل شيء هادئ وسليم" : "All clear");

    const savedModel = window.ZEN_MODEL || localStorage.getItem("mizan_zen_model") || "claude:sonnet";
    const curModel = savedModel.startsWith("web:") ? "claude:sonnet" : savedModel;
    const modelOptionsHtml = [
      ["claude:sonnet", "Claude Sonnet (Primary)"],
      ["claude:haiku", "Claude Haiku (Fast)"],
      ["codex:", "Codex (Diff / Tests)"],
      ["opencode:", "OpenCode ($0 Free)"],
    ].map(([v, label]) => `<option value="${v}" ${curModel === v ? "selected" : ""}>${label}</option>`).join("");

    const quickAskBarHtml = `
      <div id="zenQuickBar" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:12px 14px;border-radius:14px;margin-bottom:16px;border:1px solid rgba(212,168,83,.22);background:rgba(15,23,42,.58)">
        <select id="zenQuickModel" onchange="window.ZEN_MODEL=this.value;localStorage.setItem('mizan_zen_model',this.value)" style="font-size:12px;padding:7px 10px;border-radius:9px;background:rgba(2,6,23,.8);color:#f8fafc;border:1px solid rgba(148,163,184,.2)">
          ${modelOptionsHtml}
        </select>
        <input id="zenQuickInput" dir="auto" type="text" style="flex:1;min-width:180px;padding:8px 12px;border-radius:9px;font-size:13px" placeholder="${isAr ? "أرسل مهمة مباشرة إلى Claude أو Codex..." : "Dispatch a task to Claude or Codex..."}" onkeydown="if(event.key==='Enter')sendZenQuickPrompt()" />
        <button class="gold" onclick="sendZenQuickPrompt()" style="padding:8px 16px;border-radius:9px;font-size:12.5px">${isAr ? "إرسال" : "Send"}</button>
      </div>
    `;

    const nowHtml = `
      ${quickAskBarHtml}
      ${projDecisions.length ? `
        <div style="padding:18px 20px;border-radius:14px;border:1px solid rgba(245,158,11,.28);background:rgba(245,158,11,.05);margin-bottom:18px">
          <div style="font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:#fbbf24;margin-bottom:10px">${isAr ? "قرار مطلوب" : "Decision Needed"}</div>
          ${projDecisions.map((d) => `
            <div style="padding:8px 0">
              <div style="font-size:14px;font-weight:500;margin-bottom:4px" dir="auto"><bdi dir="auto">${esc(d.title)}</bdi></div>
              ${d.context ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:10px" dir="auto"><bdi dir="auto">${esc(d.context)}</bdi></div>` : ""}
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${(d.options || []).map((opt) => `<button class="primary" onclick="resolveDecision('${esc(d.id)}',${JSON.stringify(opt).replace(/"/g, "&quot;")})"><bdi dir="auto">${esc(opt)}</bdi></button>`).join("")}
              </div>
            </div>
          `).join("")}
        </div>
      ` : ""}

      ${projWorktrees.length ? `
        <div style="padding:18px 20px;border-radius:14px;border:1px solid rgba(74,222,128,.25);background:rgba(74,222,128,.04);margin-bottom:18px">
          <div style="font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:#86efac;margin-bottom:10px">${isAr ? "جاهز للمراجعة والدمج" : "Ready to Review"}</div>
          ${projWorktrees.map((wt) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:6px 0">
              <div dir="auto" style="font-size:13.5px">
                <strong><bdi dir="ltr">${esc(wt.branch)}</bdi></strong>
                <span style="color:var(--muted);margin-inline-start:8px;font-size:12px">${wt.commitsAhead || 0} commit(s)${wt.dirtyCount ? ` · ${wt.dirtyCount} edited` : ""}</span>
              </div>
              <div style="display:flex;gap:8px">
                <button onclick="inspectWorktreeDiff(${JSON.stringify(proj.project).replace(/"/g, "&quot;")},'${esc(wt.id)}')">${isAr ? "مراجعة" : "Diff"}</button>
                <button class="primary" onclick="mergeWorktreeUi(${JSON.stringify(proj.project).replace(/"/g, "&quot;")},'${esc(wt.id)}')">${isAr ? "دمج" : "Merge"}</button>
                <button onclick="discardWorktreeUi(${JSON.stringify(proj.project).replace(/"/g, "&quot;")},'${esc(wt.id)}')" style="color:var(--muted)">${isAr ? "حذف" : "Discard"}</button>
              </div>
            </div>
          `).join("")}
          ${curWtDiff && curWtDiff.project === proj.project ? `
            <div style="margin-top:12px;border-top:1px solid rgba(148,163,184,.14);padding-top:10px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <span style="font-size:12px;color:var(--muted)">${esc(curWtDiff.branch || curWtDiff.id)}</span>
                <button onclick="WT_DIFF_PREVIEW=null;render()">&times;</button>
              </div>
              <pre class="log-box" style="max-height:220px;overflow:auto;margin:0">${curWtDiff.loading ? "Loading diff..." : esc(curWtDiff.diff || "")}</pre>
            </div>
          ` : ""}
        </div>
      ` : ""}

      ${readonlyAnswers.length ? `
        <div style="display:flex;flex-direction:column;gap:14px;margin-bottom:18px">
          ${readonlyAnswers.map((w) => {
            const uStr = fmtUsage(w.usage);
            return `
              <div class="zen-answer-card" style="padding:20px 22px;border-radius:14px;border:1px solid rgba(212,168,83,.24);background:rgba(15,23,42,.72)">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <span style="width:8px;height:8px;border-radius:999px;background:#4ade80;display:inline-block"></span>
                    <span style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#d4a853">${isAr ? "إجابة جاهزة" : "Answer"}</span>
                    <strong style="font-size:13.5px;font-weight:500">${esc(w.personaName)}</strong>
                    <span style="font-size:11.5px;color:var(--muted)">${esc(w.cliRunner)}${uStr ? ` · ${esc(uStr)}` : ""}</span>
                  </div>
                  <div style="display:flex;gap:8px">
                    <button onclick="copyZenAnswer('${esc(w.id)}')" style="font-size:11.5px;padding:4px 10px">${isAr ? "نسخ" : "Copy"}</button>
                    <button onclick="SELECTED_AGENT_ID='${esc(w.id)}';window.ZEN_TAB='logs';DRAWER_OPEN=true;render();refreshSelectedLog()" style="font-size:11.5px;padding:4px 10px;color:var(--muted)">${isAr ? "السجل الخام" : "Raw logs"}</button>
                  </div>
                </div>
                ${w.goal ? `<div style="font-size:12px;color:var(--muted);margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(148,163,184,.1)" dir="auto"><bdi dir="auto">${esc(w.goal)}</bdi></div>` : ""}
                <div dir="auto" style="font-size:13.5px;line-height:1.8;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto">${renderCalmAnswer(w.finalAnswer)}</div>
              </div>
            `;
          }).join("")}
        </div>
      ` : ""}

      ${(projWorkers.length || projLiveSessions.length) ? `
        <div style="display:flex;flex-direction:column;gap:10px">
          ${projWorkers.map((w) => {
            const wDot = w.status === "running" ? "#38bdf8" : (w.status === "failed" || w.status === "blocked") ? "#f59e0b" : "#4ade80";
            const uStr = fmtUsage(w.usage);
            return `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;padding:16px 20px;border-radius:14px;border:1px solid rgba(148,163,184,.12);background:rgba(15,23,42,.55)">
                <div style="min-width:0;flex:1">
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                    <span style="width:8px;height:8px;border-radius:999px;background:${wDot};display:inline-block;flex-shrink:0"></span>
                    <strong style="font-size:14px;font-weight:500">${esc(w.personaName)}</strong>
                    <span style="font-size:12px;color:var(--muted)">${esc(w.cliRunner)} · ${esc(elapsed(w.startedAt))}${w.portRange ? ` · :${esc(w.portRange)}` : ""}${uStr ? ` · ${esc(uStr)}` : ""}</span>
                    ${w.worktreePath ? `<span style="font-size:11px;color:#a5b4fc;opacity:.85" title="Editing a safe copy, main stays untouched until Merge">${isAr ? "فرع معزول" : "Isolated"}</span>` : ""}
                  </div>
                  <div style="font-size:12.5px;color:var(--muted);margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" dir="auto">
                    <bdi dir="auto">${esc(w.blockerReason || w.lastSnippet || w.goal || w.status)}</bdi>
                  </div>
                </div>
                <div style="display:flex;gap:8px;align-items:center;flex-shrink:0">
                  ${badge(w.status)}
                  <button onclick="SELECTED_AGENT_ID='${esc(w.id)}';window.ZEN_TAB='logs';DRAWER_OPEN=true;render();refreshSelectedLog()" style="font-size:12px;padding:5px 12px">${isAr ? "السجل" : "Logs"}</button>
                </div>
              </div>
            `;
          }).join("")}
          ${projLiveSessions.map((s) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;padding:14px 18px;border-radius:14px;border:1px solid rgba(56,189,248,.18);background:rgba(15,23,42,.48)">
              <div style="min-width:0;flex:1">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                  <span style="width:8px;height:8px;border-radius:999px;background:#38bdf8;display:inline-block;flex-shrink:0"></span>
                  <strong style="font-size:13.5px;font-weight:500">${esc(s.role || s.agentId || s.id)}</strong>
                  <span style="font-size:12px;color:var(--muted)">${esc(s.agentId || "live")} · ${esc(elapsed(s.updatedAt || s.startedAt))}</span>
                </div>
                ${s.currentTask ? `<div style="font-size:12px;color:var(--muted);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" dir="auto"><bdi dir="auto">${esc(s.currentTask)}</bdi></div>` : ""}
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-shrink:0">
                ${badge(s.status || "running")}
                <button onclick="SELECTED_AGENT_ID='${esc(s.id)}';window.ZEN_TAB='logs';DRAWER_OPEN=true;render();refreshSelectedLog()" style="font-size:12px;padding:5px 12px">${isAr ? "تفاصيل" : "Inspect"}</button>
              </div>
            </div>
          `).join("")}
        </div>
      ` : `
        <div style="padding:44px 24px;text-align:center;border-radius:16px;border:1px dashed rgba(148,163,184,.16);background:rgba(15,23,42,.3)">
          <div style="font-size:15px;color:var(--text);font-weight:400;margin-bottom:6px">${isAr ? `الوضع هادئ على ${esc(proj.project)}` : `Quiet on ${esc(proj.project)}`}</div>
          <div style="font-size:12.5px;color:var(--muted);margin-bottom:18px">${isAr ? "لا يوجد وكلاء يعملون حالياً. اطلق مهمة جديدة في فرع معزول آمن." : "No active agents right now. Launch a scoped task in an isolated branch."}</div>
          <button class="gold" onclick="openMissionModal()" style="padding:8px 18px">${isAr ? "+ تشغيل وكيل" : "+ Launch Worker"}</button>
        </div>
      `}
    `;

    const tasksHtml = `
      <div style="display:flex;gap:8px;margin-bottom:16px">
        <input id="newTaskInput" dir="auto" type="text" style="flex:1;padding:10px 14px;border-radius:10px" placeholder="${isAr ? "أضف مهمة جديدة..." : "Add a focused task..."}" onkeydown="if(event.key==='Enter')addProjectTask()" />
        <button class="primary" onclick="addProjectTask()">${isAr ? "إضافة" : "Add"}</button>
      </div>
      ${openTasks.length ? `
        <div style="display:flex;flex-direction:column;gap:8px">
          ${openTasks.map((tk) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px;border-radius:12px;border:1px solid rgba(148,163,184,.12);background:rgba(15,23,42,.45)">
              <div dir="auto" style="font-size:13.5px"><bdi dir="auto">${esc(tk.title)}</bdi><div style="font-size:11.5px;color:var(--muted);margin-top:2px">${esc(tk.phaseName)}</div></div>
              <button onclick="cycleProjectTask('${esc(tk.phaseId)}','${esc(tk.id)}','${esc(tk.status)}')">${badge(tk.status)}</button>
            </div>
          `).join("")}
        </div>
      ` : `<div style="padding:32px;text-align:center;color:var(--muted);font-size:13px">${isAr ? `لا توجد مهام مفتوحة (${doneTasks} مكتمل).` : `No open tasks (${doneTasks} completed).`}</div>`}
    `;

    const logsHtml = `
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">
        ${projWorkers.length ? projWorkers.map((w) => `
          <button class="agent-tab ${w.id === curAgentId ? "active" : ""}" onclick="selectAgent('${esc(w.id)}')">
            <bdi dir="auto">${esc(w.personaName)}</bdi> ${badge(w.status)}
          </button>
        `).join("") : `<span style="font-size:12.5px;color:var(--muted)">${isAr ? "لا توجد سجلات وكلاء نشطة." : "No active worker logs."}</span>`}
      </div>
      <div id="liveLogScreen" class="log-screen" style="min-height:240px;border-radius:12px;border:1px solid rgba(148,163,184,.14)">${typeof renderBidiLogHtml === "function" ? renderBidiLogHtml(curLogText || "Select a worker above to inspect logs.") : esc(curLogText || "")}</div>
      ${curAgentId ? `
        <div class="intervene-bar" style="margin-top:10px;border-radius:12px;flex-wrap:wrap">
          <button onclick="workerControl('pause')">${isAr ? "إيقاف مؤقت" : "Pause"}</button>
          <button class="primary" onclick="workerControl('resume')">${isAr ? "استكمال" : "Resume"}</button>
          <button class="danger" onclick="workerControl('kill')">${isAr ? "إنهاء" : "Stop"}</button>
          <select id="agentModelSelect" onchange="window.ZEN_MODEL=this.value;localStorage.setItem('mizan_zen_model',this.value)" style="font-size:11.5px;padding:5px 8px;border-radius:8px" title="Model for follow-up">
            ${modelOptionsHtml}
          </select>
          <input id="agentInputBox" dir="auto" type="text" placeholder="${isAr ? "أرسل توجيهاً للوكيل..." : "Send guidance..."}" onkeydown="if(event.key==='Enter')sendAgentInput()" />
          <button class="gold" onclick="sendAgentInput()">${isAr ? "إرسال" : "Send"}</button>
        </div>
      ` : ""}
    `;

    return `
      <div style="max-width:840px;margin:8px auto 32px;padding:0 8px">
        <!-- Agents Running Now Across All Projects & Ports -->
        <div style="padding:12px 16px;border-radius:14px;margin-bottom:16px;border:1px solid rgba(56,189,248,.2);background:rgba(15,23,42,.52)">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:${allRunningNow.length ? "10px" : "0"}">
            <strong style="font-size:12.5px;font-weight:500">${isAr ? `الوكلاء الشغالون الآن عبر كل المشاريع والبورتات (${allRunningNow.length})` : `Agents Running Now Across All Projects & Ports (${allRunningNow.length})`}</strong>
            <span style="font-size:11px;color:var(--muted)">${isAr ? "اضغط على أي وكيل للانتقال المباشر" : "Tap any agent to jump straight to it"}</span>
          </div>
          ${allRunningNow.length ? `
            <div style="display:flex;gap:7px;flex-wrap:wrap">
              ${allRunningNow.map((a) => `
                <button onclick="jumpToRunningAgent(${JSON.stringify(a.project).replace(/"/g, "&quot;")},'${esc(a.id)}')" style="padding:5px 11px;border-radius:999px;font-size:11.5px;border:1px solid ${a.id === curAgentId ? "rgba(212,168,83,.6)" : "rgba(148,163,184,.18)"};background:${a.id === curAgentId ? "rgba(212,168,83,.14)" : "rgba(30,41,59,.6)"};color:#e2e8f0;display:inline-flex;align-items:center;gap:6px">
                  <span style="width:7px;height:7px;border-radius:999px;background:${a.status === "idle" ? "#4ade80" : "#38bdf8"};display:inline-block"></span>
                  <strong>${esc(a.label)}</strong>
                  <span style="color:var(--muted)">· ${esc(a.project)}${a.portInfo ? ` · :${esc(a.portInfo)}` : ""} · ${esc(a.status)}</span>
                </button>
              `).join("")}
            </div>
          ` : `<div style="font-size:11.5px;color:var(--muted);margin-top:4px">${isAr ? "مفيش وكلاء شغالين حالياً على أي مشروع." : "No agents running across any project right now."}</div>`}
        </div>

        <!-- Quiet Project Pills -->
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:22px;padding-bottom:14px;border-bottom:1px solid rgba(148,163,184,.1)">
          ${projects.map((p) => {
            const active = p.project === proj.project;
            return `<button onclick="selectProject(${JSON.stringify(p.project).replace(/"/g, "&quot;")})" style="padding:6px 14px;border-radius:999px;font-size:12.5px;border:1px solid ${active ? "rgba(212,168,83,.55)" : "rgba(148,163,184,.14)"};background:${active ? "rgba(212,168,83,.12)" : "transparent"};color:${active ? "#f8fafc" : "var(--muted)"}"><bdi dir="auto">${esc(p.project)}</bdi></button>`;
          }).join("")}
        </div>

        ${curToast ? `
          <div style="padding:10px 14px;border-radius:10px;margin-bottom:16px;border:1px solid rgba(74,222,128,.3);background:rgba(74,222,128,.06);display:flex;justify-content:space-between;align-items:center;font-size:12.5px">
            <span><bdi dir="auto">${esc(curToast)}</bdi></span>
            <button onclick="TOAST_MSG='';render()">&times;</button>
          </div>
        ` : ""}

        <!-- Minimal Hero Header -->
        <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:18px">
          <div>
            <h2 style="margin:0 0 6px;font-size:22px;font-weight:500;letter-spacing:-.01em"><bdi dir="auto">${esc(proj.project)}</bdi></h2>
            <div style="display:flex;align-items:center;gap:10px;font-size:13px;color:var(--muted)">
              <span style="display:inline-flex;align-items:center;gap:6px"><span style="width:8px;height:8px;border-radius:999px;background:${dotColor};display:inline-block"></span>${esc(statusText)}</span>
              ${totalTasks > 0 ? `<span>· ${doneTasks}/${totalTasks} (${pct}%)</span>` : ""}
            </div>
          </div>
          <button class="gold" onclick="openMissionModal()" style="padding:9px 18px;border-radius:10px;font-size:13px">${isAr ? "+ تشغيل وكيل" : "+ Launch"}</button>
        </div>

        <!-- 3-Word Quiet Sub-Navigation -->
        <div style="display:flex;gap:18px;align-items:center;margin-bottom:20px;border-bottom:1px solid rgba(148,163,184,.1);padding-bottom:10px">
          ${[
            ["now", isAr ? "الآن" : "Now"],
            ["tasks", `${isAr ? "المهام" : "Tasks"}${openTasks.length ? ` (${openTasks.length})` : ""}`],
            ["logs", `${isAr ? "السجلات" : "Logs"}${projWorkers.length ? ` (${projWorkers.length})` : ""}`],
          ].map(([id, label]) => `
            <button onclick="window.ZEN_TAB='${id}';${id === "logs" ? "DRAWER_OPEN=true;" : ""}render();${id === "logs" ? "refreshSelectedLog();" : ""}" style="background:none;border:none;padding:4px 2px;font-size:13.5px;cursor:pointer;color:${tab === id ? "#f8fafc" : "var(--muted)"};border-bottom:2px solid ${tab === id ? "#d4a853" : "transparent"};border-radius:0">${esc(label)}</button>
          `).join("")}
        </div>

        ${tab === "now" ? nowHtml : tab === "tasks" ? tasksHtml : logsHtml}
      </div>
    `;
  });
})();
