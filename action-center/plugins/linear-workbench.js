/**
 * @id workbench
 * @name Linear Workbench (All-Tasks Table)
 * Mizan Layout Plugin: Dense Linear-style cross-project task workbench with 1-click status cycling.
 */
(function registerLinearWorkbenchPlugin() {
  if (typeof window.registerLayout !== "function") return;

  window.registerLayout("workbench", function renderLinearWorkbench(state) {
    const esc = window.esc || ((s) => String(s ?? ""));
    const badge = window.badge || ((s) => `<span>${esc(s)}</span>`);
    const isAr = (typeof LANG !== "undefined" ? LANG : localStorage.getItem("mizan_lang")) === "ar";
    const filter = window.WB_STATUS_FILTER || "open";

    const rows = [];
    for (const pr of state.projects || []) {
      const board = state.projectBoards?.[pr.project] || { phases: [] };
      for (const ph of board.phases || []) {
        for (const task of ph.tasks || []) {
          if (filter === "open" && task.status === "done") continue;
          if (filter !== "all" && filter !== "open" && task.status !== filter) continue;
          rows.push({
            project: pr.project,
            phaseId: ph.id,
            phaseName: ph.name,
            ...task,
          });
        }
      }
    }

    const order = ["pending", "in_progress", "blocked", "done"];
    const nextStatus = (cur) => order[(order.indexOf(cur) + 1) % order.length];

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <strong style="font-size:15px">${isAr ? "منضدة المهام الموحّدة (Linear Workbench)" : "Linear Workbench — Cross-Project Tasks"}</strong>
          <span class="badge b-blue">${rows.length} ${isAr ? "مهمة" : "tasks"}</span>
          <select onchange="window.WB_STATUS_FILTER=this.value;render()">
            <option value="open" ${filter === "open" ? "selected" : ""}>${isAr ? "المفتوحة فقط" : "Open Only"}</option>
            <option value="in_progress" ${filter === "in_progress" ? "selected" : ""}>In Progress</option>
            <option value="blocked" ${filter === "blocked" ? "selected" : ""}>Blocked</option>
            <option value="all" ${filter === "all" ? "selected" : ""}>${isAr ? "الكل (بالمكتمل)" : "All (incl. Done)"}</option>
          </select>
        </div>
        <div style="display:flex;gap:6px">
          <button onclick="switchLayout('atc')">${isAr ? "برج المراقبة" : "Air-Traffic Ops"}</button>
          <button class="primary" onclick="switchLayout('aperture')">${isAr ? "رجوع لـ Aperture" : "Back to Aperture"}</button>
        </div>
      </div>

      <div class="card" style="padding:0;overflow:hidden">
        ${rows.length ? `
          <table style="width:100%;border-collapse:collapse;font-size:12.5px">
            <thead>
              <tr style="text-align:start;border-bottom:1px solid rgba(148,163,184,.16);color:var(--muted);font-size:11px;text-transform:uppercase">
                <th style="padding:10px 12px">${isAr ? "المشروع" : "Project"}</th>
                <th style="padding:10px 12px">${isAr ? "المهمة" : "Task"}</th>
                <th style="padding:10px 12px">${isAr ? "المسؤول" : "Owner"}</th>
                <th style="padding:10px 12px">${isAr ? "الحالة" : "Status"}</th>
                <th style="padding:10px 12px"></th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((r) => `
                <tr style="border-bottom:1px solid rgba(148,163,184,.08)">
                  <td style="padding:9px 12px;white-space:nowrap"><strong><bdi dir="auto">${esc(r.project)}</bdi></strong></td>
                  <td style="padding:9px 12px" dir="auto"><bdi dir="auto">${esc(r.title)}</bdi></td>
                  <td style="padding:9px 12px;color:var(--muted);white-space:nowrap"><bdi dir="auto">${esc(r.owner || "-")}</bdi></td>
                  <td style="padding:9px 12px;white-space:nowrap">
                    <button onclick="api('/api/projects/board/task',{method:'POST',body:JSON.stringify({project:${JSON.stringify(r.project).replace(/"/g, "&quot;")},phaseId:'${esc(r.phaseId)}',taskId:'${esc(r.id)}',status:'${nextStatus(r.status)}'})}).then(()=>refreshState(false))">${badge(r.status)}</button>
                  </td>
                  <td style="padding:9px 12px;text-align:end;white-space:nowrap">
                    <button onclick="selectProject(${JSON.stringify(r.project).replace(/"/g, "&quot;")});switchLayout('aperture');setMode('operate')">${isAr ? "فتح" : "Open"}</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        ` : `<div style="padding:16px;font-size:12.5px;color:var(--muted)">${isAr ? "لا توجد مهام مطابقة للفلتر الحالي." : "No tasks match the current filter."}</div>`}
      </div>
    `;
  });
})();
