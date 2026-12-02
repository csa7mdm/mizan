/**
 * @id atc
 * @name Air-Traffic Ops (Grid)
 * Mizan Layout Plugin: Air-Traffic Ops Grid (`atc`)
 * Drop-in plugin demonstrating the Headless State + window.MizanLayouts contract.
 * Shows ALL projects simultaneously in a dense live radar grid with 1-click focus jump.
 */
(function registerAtcGridPlugin() {
  if (typeof window.registerLayout !== "function") return;

  window.registerLayout("atc", function renderAtcGrid(state) {
    const projects = state.projects || [];
    const esc = window.esc || ((s) => String(s ?? ""));
    const badge = window.badge || ((s) => `<span>${esc(s)}</span>`);
    const isAr = (typeof LANG !== "undefined" ? LANG : localStorage.getItem("mizan_lang")) === "ar";
    const alertsByProj = {};
    for (const a of state.needsAttention || []) {
      const k = String(a.project || "").toLowerCase();
      alertsByProj[k] = (alertsByProj[k] || 0) + 1;
    }

    const totalActive = (state.hierarchy || []).reduce((sum, h) => sum + (h.activeCount || 0), 0);
    const totalWts = Object.values(state.projectWorktrees || {}).reduce((sum, list) => sum + list.length, 0);

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div>
          <strong style="font-size:15px">${isAr ? "برج المراقبة (Air-Traffic Ops Grid)" : "Air-Traffic Ops — Multi-Project Radar"}</strong>
          <span class="badge b-blue" style="margin-inline-start:6px">${projects.length} ${isAr ? "مشاريع" : "Projects"}</span>
          <span class="badge ${totalActive ? "b-green" : "b-muted"}">${totalActive} ${isAr ? "وكيل شغال" : "Active Agents"}</span>
          ${totalWts ? `<span class="badge b-purple">${totalWts} Worktrees</span>` : ""}
        </div>
        <button class="primary" onclick="switchLayout('aperture')">${isAr ? "رجوع لـ Aperture Mix" : "Back to Aperture Mix"}</button>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px">
        ${projects.map((p) => {
          const h = (state.hierarchy || []).find((x) => x.project === p.project) || { activeCount: 0, sessions: [] };
          const board = state.projectBoards?.[p.project] || { phases: [] };
          const openTasks = (board.phases || []).reduce(
            (n, ph) => n + (ph.tasks || []).filter((t) => t.status !== "done").length,
            0
          );
          const receipt = state.projectReceipts?.[p.project] || null;
          const lint = p.agentsLint || null;
          const wts = state.projectWorktrees?.[p.project] || [];
          const alertCnt = alertsByProj[p.project.toLowerCase()] || 0;

          const receiptPill = receipt
            ? receipt.stale
              ? `<span class="badge b-yellow">STALE</span>`
              : `<span class="badge ${receipt.effectiveVerdict === "FAIL" ? "b-red" : "b-green"}">${esc(receipt.effectiveVerdict)}</span>`
            : `<span class="badge b-muted">UNVERIFIED</span>`;

          const lintPill = lint && lint.exists
            ? `<span class="badge ${lint.status === "bloated" ? "b-yellow" : "b-green"}">AGENTS ${lint.maxLines}L</span>`
            : "";

          return `
            <div class="card" style="display:flex;flex-direction:column;gap:8px;${alertCnt ? "border-color:rgba(239,68,68,.55)" : ""}">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                <div>
                  <div style="font-weight:700;font-size:14px"><bdi dir="auto">${esc(p.project)}</bdi></div>
                  <div style="font-size:11px;color:var(--muted)"><bdi dir="auto">${esc(p.stack || "Workspace")}</bdi></div>
                </div>
                ${alertCnt ? `<span class="badge b-red">${alertCnt} ALERT</span>` : `<span class="badge ${h.activeCount ? "b-green" : "b-muted"}">${h.activeCount} LIVE</span>`}
              </div>

              <div style="display:flex;flex-wrap:wrap;gap:5px">
                <span class="badge b-blue">${openTasks} ${isAr ? "مهام مفتوحة" : "open tasks"}</span>
                ${receiptPill}
                ${lintPill}
                ${wts.length ? `<span class="badge b-purple">${wts.length} WT</span>` : ""}
                ${p.fsWarning ? `<span class="badge b-yellow">FS GUARD</span>` : ""}
              </div>

              <div style="font-size:11.5px;color:var(--muted);min-height:18px">
                ${(h.sessions || []).slice(0, 2).map((s) => `<div>${badge(s.status)} <bdi dir="auto">${esc(s.role || s.agentId)}</bdi></div>`).join("") || (isAr ? "لا توجد جلسات نشطة حالياً" : "No active sessions")}
              </div>

              <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:auto;padding-top:6px;border-top:1px solid rgba(148,163,184,.12)">
                <button class="primary" onclick="selectProject(${JSON.stringify(p.project).replace(/"/g, "&quot;")});switchLayout('aperture');setMode('operate')">${isAr ? "فتح في Aperture" : "Focus in Aperture"}</button>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;
  });
})();
