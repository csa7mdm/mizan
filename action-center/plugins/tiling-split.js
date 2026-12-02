/**
 * @id tiling
 * @name Multi-Pane Tiling (2x2 Live Agents)
 * Mizan Layout Plugin: Displays up to 4 active/recent agents or workers side-by-side.
 */
(function registerTilingPlugin() {
  if (typeof window.registerLayout !== "function") return;

  window.registerLayout("tiling", function renderTilingSplit(state) {
    const esc = window.esc || ((s) => String(s ?? ""));
    const badge = window.badge || ((s) => `<span>${esc(s)}</span>`);
    const isAr = (typeof LANG !== "undefined" ? LANG : localStorage.getItem("mizan_lang")) === "ar";

    const workers = (state.missionWorkers || []).map((w) => ({
      id: w.id,
      project: w.project,
      title: `${w.personaName} (${w.cliRunner})`,
      status: w.status,
      detail: w.blockerReason || w.lastSnippet || `Port ${w.portRange || "default"} | ${w.branch || "mission"}`,
      isWorker: true,
    }));
    const sessions = (state.liveSessions?.sessions || [])
      .filter((s) => !workers.some((w) => w.id === s.id))
      .map((s) => ({
        id: s.id,
        project: s.project,
        title: s.role || s.agentId,
        status: s.status,
        detail: s.blockerReason || s.currentTask || s.lastTool || "Idle",
        isWorker: false,
      }));

    const tiles = [...workers, ...sessions].slice(0, 4);

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div>
          <strong style="font-size:15px">${isAr ? "عرض متوازي للوكلاء (Multi-Pane Tiling)" : "Multi-Pane Tiling — Live Agent Panes"}</strong>
          <span class="badge b-blue" style="margin-inline-start:6px">${tiles.length} / 4 ${isAr ? "نشط" : "Panes"}</span>
        </div>
        <div style="display:flex;gap:6px">
          <button onclick="switchLayout('atc')">${isAr ? "برج المراقبة (ATC)" : "Air-Traffic Ops"}</button>
          <button class="primary" onclick="switchLayout('aperture')">${isAr ? "رجوع لـ Aperture" : "Back to Aperture"}</button>
        </div>
      </div>

      ${tiles.length ? `
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px">
          ${tiles.map((pane) => `
            <div class="card" style="display:flex;flex-direction:column;gap:8px;min-height:210px;${pane.status === "blocked" || pane.status === "waiting_input" ? "border-color:rgba(245,158,11,.55)" : ""}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                <div>
                  <div style="font-weight:700;font-size:13.5px"><bdi dir="auto">${esc(pane.title)}</bdi></div>
                  <div style="font-size:11px;color:var(--muted)"><bdi dir="auto">${esc(pane.project || "Workspace")}</bdi></div>
                </div>
                ${badge(pane.status)}
              </div>
              <div class="log-box" dir="auto" style="flex:1;min-height:90px;max-height:140px;overflow:auto"><bdi dir="auto">${esc(pane.detail)}</bdi></div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
                <div style="display:flex;gap:6px">
                  ${pane.status === "waiting_input" || pane.status === "blocked" ? `<button class="primary" onclick="sendQuickReply('${esc(pane.id)}',${JSON.stringify(pane.project || "ALL").replace(/"/g, "&quot;")},'Proceed')">${isAr ? "كمّل" : "Proceed"}</button>` : ""}
                  <button onclick="selectProject(${JSON.stringify(pane.project || "").replace(/"/g, "&quot;")});selectAgent('${esc(pane.id)}');switchLayout('aperture');setMode('operate')">${isAr ? "فتح الشاشة الكاملة" : "Open Live Screen"}</button>
                </div>
                ${pane.isWorker ? `<button class="danger" onclick="killWorker('${esc(pane.id)}')">${isAr ? "إيقاف" : "Terminate"}</button>` : ""}
              </div>
            </div>
          `).join("")}
        </div>
      ` : `<div class="card" style="font-size:13px;color:var(--muted)">${isAr ? "لا توجد جلسات وكلاء نشطة حالياً. اضغط + Launch Worker لبدء وكيل." : "No active agent sessions right now. Click + Launch Worker to start one."}</div>`}
    `;
  });
})();
