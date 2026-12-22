import os from "node:os";

export function isTailscaleIpv4(ip) {
  const m = String(ip || "").match(/^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const b = Number(m[1]);
  return b >= 64 && b <= 127;
}

export function isPrivateLanIpv4(ip) {
  const s = String(ip || "");
  if (isTailscaleIpv4(s) || s.startsWith("127.") || s.startsWith("169.254.")) return false;
  if (s.startsWith("192.168.") || s.startsWith("10.")) return true;
  const m = s.match(/^172\.(\d{1,3})\./);
  if (m) {
    const b = Number(m[1]);
    return b >= 16 && b <= 31;
  }
  return false;
}

export function detectLanIpv4(networkInterfaces = os.networkInterfaces()) {
  const candidates = [];
  for (const [name, list] of Object.entries(networkInterfaces || {})) {
    const low = name.toLowerCase();
    const isVirtual = /vethernet|wsl|hyper-v|docker|vmware|virtualbox|tailscale|loopback/.test(low);
    for (const iface of list || []) {
      const fam = iface.family === "IPv4" || iface.family === 4;
      if (fam && !iface.internal && isPrivateLanIpv4(iface.address)) {
        candidates.push({ address: iface.address, isVirtual, isWifi: /wi-?fi|wlan|ethernet/i.test(name) });
      }
    }
  }
  candidates.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual) || Number(b.isWifi) - Number(a.isWifi));
  return candidates[0]?.address || null;
}

export function resolveQrBaseOrigin({ boundPort = 4321, tailscaleIp = null, lanIp = null, tunnelUrl = "", prefer = "auto" } = {}) {
  let cleanTunnel = String(tunnelUrl || "").trim();
  while (cleanTunnel.endsWith("/")) cleanTunnel = cleanTunnel.slice(0, -1);
  const validTunnel = /^https:\/\/[a-z0-9.-]+$/i.test(cleanTunnel) ? cleanTunnel : "";

  if (prefer === "tunnel" && validTunnel) {
    return { baseOrigin: validTunnel, mode: "cloudflare-tunnel", localOnlyWarning: false };
  }
  if (prefer === "tailscale" && tailscaleIp) {
    return { baseOrigin: `http://${tailscaleIp}:${boundPort}`, mode: "tailscale", localOnlyWarning: false };
  }
  if (prefer === "lan" && lanIp) {
    return { baseOrigin: `http://${lanIp}:${boundPort}`, mode: "lan-wifi", localOnlyWarning: false };
  }
  if (prefer === "auto") {
    if (validTunnel) return { baseOrigin: validTunnel, mode: "cloudflare-tunnel", localOnlyWarning: false };
    if (tailscaleIp) return { baseOrigin: `http://${tailscaleIp}:${boundPort}`, mode: "tailscale", localOnlyWarning: false };
    if (lanIp) return { baseOrigin: `http://${lanIp}:${boundPort}`, mode: "lan-wifi", localOnlyWarning: false };
  }
  if (lanIp) {
    return { baseOrigin: `http://${lanIp}:${boundPort}`, mode: "lan-wifi", localOnlyWarning: false };
  }
  return { baseOrigin: `http://127.0.0.1:${boundPort}`, mode: "loopback", localOnlyWarning: true };
}

function quotaToStatus(quotaState) {
  if (quotaState === "red-exhausted") return "err";
  if (quotaState === "yellow-conserve") return "warn";
  return "ok";
}

function laneToStatus(lane) {
  if (lane === "urgent") return "warn";
  if (lane === "blocked") return "err";
  return "ok";
}

export function buildFleetTree({
  fleet = { agents: [] },
  portfolio = { cards: [] },
  activeSessions = [],
  activeWorkers = [],
  remoteInstances = [],
  hostMeta = {},
  depth = 3,
} = {}) {
  const clampedDepth = Math.max(1, Math.min(3, Number(depth) || 3));
  const agentsList = Array.isArray(fleet?.agents) ? fleet.agents : [];
  const cards = Array.isArray(portfolio?.cards) ? portfolio.cards : [];
  const sessions = Array.isArray(activeSessions) ? activeSessions : [];
  const workers = Array.isArray(activeWorkers) ? activeWorkers : [];

  const runningByAgent = new Map();
  for (const w of workers) {
    const k = String(w.agentId || w.runner || "").toLowerCase();
    if (k) runningByAgent.set(k, (runningByAgent.get(k) || 0) + 1);
  }
  for (const s of sessions) {
    if (s.status === "running" || s.status === "active") {
      const k = String(s.agentId || "").toLowerCase();
      if (k) runningByAgent.set(k, (runningByAgent.get(k) || 0) + 1);
    }
  }

  const normalizedAgents = agentsList.map((a) => {
    const id = String(a.id || a.name || "agent");
    const quotaState = a.quotaState || "green";
    const runCount = runningByAgent.get(id.toLowerCase()) || 0;
    return {
      id,
      name: a.name || id,
      role: a.role || (quotaState === "yellow-conserve" ? "Conserve" : "Ready"),
      quotaState,
      quotaNote: a.quotaNote ? String(a.quotaNote).slice(0, 48) : "",
      status: quotaToStatus(quotaState),
      running: runCount > 0,
      runCount,
    };
  });

  const baseProjects = cards.length > 0
    ? cards.slice(0, 8).map((c) => {
        const name = String(c.project || c.title || c.id || "project");
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "proj";
        const matchedAgents = normalizedAgents.filter((ag) => {
          const inSessions = sessions.some(
            (s) => String(s.agentId || "").toLowerCase() === ag.id.toLowerCase() &&
                   String(s.project || "").toLowerCase() === name.toLowerCase()
          );
          const inWorkers = workers.some(
            (w) => String(w.agentId || w.runner || "").toLowerCase() === ag.id.toLowerCase() &&
                   String(w.project || "").toLowerCase() === name.toLowerCase()
          );
          return inSessions || inWorkers;
        });
        const assigned = matchedAgents.length > 0 ? matchedAgents : normalizedAgents.slice(0, 3);
        return {
          id: slug,
          name,
          status: laneToStatus(c.lane),
          tag: String(c.state || c.lane || "active").slice(0, 18),
          branch: String(c.branch || "main").slice(0, 24),
          summary: String(c.next || c.status || "").slice(0, 96),
          journeyUrl: `/?project=${encodeURIComponent(name)}`,
          agentCount: assigned.length,
          ...(clampedDepth >= 3 ? { agents: assigned } : {}),
        };
      })
    : [
        {
          id: "mizan-brain",
          name: "Mizan Brain",
          status: "ok",
          tag: hostMeta.branch || "lab/rnd",
          branch: hostMeta.branch || "lab/rnd",
          summary: "Local Control Plane & Fleet",
          journeyUrl: "/",
          agentCount: normalizedAgents.length,
          ...(clampedDepth >= 3 ? { agents: normalizedAgents } : {}),
        },
      ];

  const localInstance = {
    id: hostMeta.instanceId || "local-workstation",
    name: hostMeta.name || `${os.hostname()} (Local)`,
    kind: "local",
    status: "ok",
    connectivity: {
      tailscale: Boolean(hostMeta.tailscaleIp),
      cloudflareTunnel: Boolean(hostMeta.tunnelUrl),
      lan: Boolean(hostMeta.lanIp),
    },
    tag: `${baseProjects.length} projects`,
    projectCount: baseProjects.length,
    ...(clampedDepth >= 2 ? { projects: baseProjects } : {}),
  };

  const extraInstances = (Array.isArray(remoteInstances) ? remoteInstances : []).map((r, i) => {
    const rProjs = Array.isArray(r.projects) ? r.projects : [];
    return {
      id: String(r.id || `remote-${i + 1}`),
      name: String(r.name || `Cloud Node ${i + 1}`),
      kind: r.kind || "cloud",
      status: r.status || "ok",
      connectivity: {
        tailscale: Boolean(r.tailscale),
        cloudflareTunnel: Boolean(r.tunnelUrl || r.cloudflareTunnel),
        lan: false,
      },
      tag: r.tag || `${rProjs.length || 1} node`,
      projectCount: rProjs.length,
      ...(clampedDepth >= 2
        ? {
            projects: rProjs.map((rp) => ({
              id: String(rp.id || rp.name || "remote-proj"),
              name: String(rp.name || "Remote Service"),
              status: rp.status || "ok",
              tag: String(rp.tag || "live").slice(0, 18),
              branch: String(rp.branch || "main"),
              summary: String(rp.summary || "").slice(0, 96),
              journeyUrl: rp.journeyUrl || "/",
              agentCount: Array.isArray(rp.agents) ? rp.agents.length : 0,
              ...(clampedDepth >= 3 ? { agents: Array.isArray(rp.agents) ? rp.agents : [] } : {}),
            })),
          }
        : {}),
    };
  });

  const instances = [localInstance, ...extraInstances];
  return {
    version: "super-view.v2",
    generatedAt: new Date().toISOString(),
    depth: clampedDepth,
    defaultCollapsed: true,
    root: {
      id: "root",
      name: "Mizan",
      instanceCount: instances.length,
      autoExpandSingle: instances.length === 1,
      agentCount: normalizedAgents.length,
      healthyAgents: normalizedAgents.filter((a) => a.status === "ok").length,
      conservedAgents: normalizedAgents.filter((a) => a.status !== "ok").length,
    },
    instances,
    agents: normalizedAgents,
  };
}

const SENSITIVE_RULES = [
  { key: "secret_or_credential", re: /(?:^|[\s/"'\\])\.env\b|\b(secret|password|passwd|api[_-]?key|bearer|token|private[_-]?key|jwt|cookie|credential|oauth|ssh)\b|باسورد|كلمة سر|اسرار|أسرار|توكن/i },
  { key: "code_or_filepath", re: /(\.[mc]?js|\.[jt]sx?|\.py|\.sql|\.ps1|\.cs|\.rs|src\/|ops\/|supabase\/|[a-z]:\\|function\s+\w+|import\s+|select\s+.+\s+from|راجع كود|كود|ملف|تعديل الكود)/i },
  { key: "deep_engineering", re: /\b(debug|refactor|architecture|stack trace|exception|migration|security audit|explain in detail)\b|ناقش|شرح بالتفصيل|تحليل عميق|معمارية/i },
];

export function analyzePromptSensitivity(prompt) {
  const text = String(prompt || "").trim();
  const signals = [];
  for (const rule of SENSITIVE_RULES) {
    if (rule.re.test(text)) signals.push(rule.key);
  }
  if (text.length > 260) signals.push("long_unconstrained_prompt");

  const safeForCloudflareAi = signals.length === 0;
  return {
    safeForCloudflareAi,
    category: safeForCloudflareAi ? "safe_metadata" : "sensitive_or_deep",
    signals,
    warningAr: safeForCloudflareAi
      ? ""
      : "تنبيه خصوصية وقدرات: الطلب ده فيه كود أو تفاصيل حساسة أو نقاش عميق، فمش هيمر على Cloudflare Workers AI. اختار AI من أسطولك يستلم الجلسة بالكامل براحتك.",
    warningEn: safeForCloudflareAi
      ? ""
      : "Privacy & Capability Guard: This prompt touches code, sensitive context, or deep discussion and will NOT be sent to Cloudflare Workers AI. Hand over to your own Fleet AI below.",
  };
}

export function scrubTreeForWorkersAi(tree) {
  const instances = Array.isArray(tree?.instances) ? tree.instances : [];
  return {
    instanceCount: instances.length,
    instances: instances.map((inst, i) => ({
      id: `node_${i + 1}`,
      kind: inst.kind || "local",
      status: inst.status || "ok",
      projectCount: inst.projectCount || 0,
      projects: (inst.projects || []).map((p, j) => ({
        id: p.id || `proj_${j + 1}`,
        status: p.status || "ok",
        agentIds: (p.agents || []).map((a) => a.id),
      })),
    })),
    agents: (tree?.agents || []).map((a) => ({
      id: a.id,
      quotaState: a.quotaState,
      status: a.status,
    })),
  };
}

export function pickRecommendedFleetFallback(fleet = { agents: [] }) {
  const agents = Array.isArray(fleet?.agents) ? fleet.agents : [];
  const preference = ["codex", "antigravity", "opencode", "ollama", "claude-code", "cursor"];
  const rank = (a) => {
    const quotaPenalty = a.quotaState === "green" ? 0 : a.quotaState === "yellow-conserve" ? 100 : 200;
    const prefIdx = preference.indexOf(String(a.id || "").toLowerCase());
    return quotaPenalty + (prefIdx === -1 ? 50 : prefIdx);
  };
  const sorted = [...agents].sort((a, b) => rank(a) - rank(b));
  const fallbackOptions = sorted.map((a) => ({
    id: a.id,
    name: a.name || a.id,
    quotaState: a.quotaState || "green",
    recommended: a.quotaState === "green",
    note: a.quotaNote || (a.quotaState === "green" ? "Healthy" : "Conserve quota"),
  }));
  if (!fallbackOptions.some((o) => o.id === "ollama")) {
    fallbackOptions.push({ id: "ollama", name: "Local Ollama ($0)", quotaState: "green", recommended: true, note: "100% local private" });
  }
  return {
    recommended: fallbackOptions.find((o) => o.recommended) || fallbackOptions[0],
    options: fallbackOptions,
  };
}

function deterministicLocalRoute(prompt, tree, mode, selectedAgents) {
  const low = String(prompt || "").toLowerCase();
  const agents = Array.isArray(tree?.agents) ? tree.agents : [];
  const healthy = agents.filter((a) => a.quotaState === "green");

  // Explicit exclude (e.g. "except claude" / "ماعدا claude")
  const excludeMatch = low.match(/(?:except|without|ماعدا|غير)\s+([a-z0-9_-]+)/i);
  const excluded = excludeMatch ? excludeMatch[1].toLowerCase() : "";

  if (mode === "all" || /\b(broadcast|all agents|everyone)\b|الكل|كل الـ?\s*agents/i.test(prompt)) {
    const pool = (healthy.length > 0 ? healthy : agents)
      .filter((a) => !excluded || !a.id.toLowerCase().includes(excluded))
      .map((a) => a.id);
    return {
      mode: "broadcast",
      targets: pool,
      summary: `Broadcast routed to ${pool.length} healthy agent(s)${excluded ? ` (excluded ${excluded})` : ""}.`,
    };
  }

  // Direct mention of a specific agent id or name
  for (const a of agents) {
    const idLow = String(a.id || "").toLowerCase();
    const nameLow = String(a.name || "").toLowerCase();
    if (low.includes(idLow) || (nameLow && low.includes(nameLow))) {
      return {
        mode: "single",
        targets: [a.id],
        summary: `Routed directly to @${a.name || a.id} (${a.quotaState}).`,
      };
    }
  }

  if (Array.isArray(selectedAgents) && selectedAgents.length > 0) {
    return {
      mode: selectedAgents.length > 1 ? "group" : "single",
      targets: selectedAgents,
      summary: `Dispatched to ${selectedAgents.map((id) => `@${id}`).join(", ")}.`,
    };
  }

  const best = pickRecommendedFleetFallback({ agents }).recommended;
  return {
    mode: "single",
    targets: [best.id],
    summary: `Auto-selected healthy agent @${best.name} (${best.quotaState}).`,
  };
}

export async function routeCommandWithGuard({
  prompt,
  tree,
  fleet,
  mode = "single",
  selectedAgents = [],
  cfAiConfig = null,
  allowExternalAi = true,
  fetchImpl = globalThis.fetch,
} = {}) {
  const sensitivity = analyzePromptSensitivity(prompt);
  const fallback = pickRecommendedFleetFallback(fleet || { agents: tree?.agents || [] });

  if (!sensitivity.safeForCloudflareAi) {
    return {
      ok: true,
      guarded: true,
      needsHandover: true,
      cloudflareCalled: false,
      engine: "privacy-guard",
      sensitivity,
      recommendedFallback: fallback.recommended,
      fallbackOptions: fallback.options,
    };
  }

  const localDecision = deterministicLocalRoute(prompt, tree, mode, selectedAgents);

  // Optional Cloudflare Workers AI safe-only enhancement (strictly scrubbed metadata, 0 PII)
  if (allowExternalAi && cfAiConfig?.enabled && cfAiConfig?.accountId && cfAiConfig?.apiToken && typeof fetchImpl === "function") {
    const scrubbed = scrubTreeForWorkersAi(tree);
    const model = cfAiConfig.model || "@cf/meta/llama-3.2-1b-instruct";
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAiConfig.accountId)}/ai/run/${model}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const resp = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfAiConfig.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: [
            {
              role: "system",
              content: "You are a calm status-line assistant. Reply in <=18 words summarizing the fleet status or routing confirmation. Never invent data.",
            },
            {
              role: "user",
              content: JSON.stringify({ intent: String(prompt).slice(0, 140), meta: scrubbed }),
            },
          ],
          max_tokens: 48,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        const json = await resp.json();
        const aiSummary = String(json?.result?.response || "").trim();
        if (aiSummary) {
          return {
            ok: true,
            guarded: false,
            needsHandover: false,
            cloudflareCalled: true,
            engine: "cloudflare-workers-ai-safe",
            neuronsEstimate: 12,
            scrubbedPayload: scrubbed,
            sensitivity,
            ...localDecision,
            summary: aiSummary,
          };
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  return {
    ok: true,
    guarded: false,
    needsHandover: false,
    cloudflareCalled: false,
    engine: "local-zero-token-router",
    neuronsEstimate: 0,
    sensitivity,
    ...localDecision,
  };
}

export function buildMizanTakeoverPayload({
  tree,
  fleet = { agents: [] },
  decisions = { items: [] },
  activeBroadcast = null,
  mode = "mobile_compact",
  lang = "ar",
} = {}) {
  const agents = Array.isArray(fleet?.agents) ? fleet.agents : (tree?.agents || []);
  const pendingDecisions = (decisions?.items || []).filter((d) => d.status === "pending");
  const healthy = agents.filter((a) => (a.quotaState || "green") === "green").map((a) => a.id);
  const conserved = agents.filter((a) => (a.quotaState || "green") !== "green").map((a) => `${a.id}(${a.quotaState})`);

  const personaContract = lang === "en"
    ? [
        "MIZAN PERSONA TAKEOVER ACTIVE (Mobile Direct Mode).",
        "Adopt Mizan's calm, concise, direct persona. No corporate fluff, no walls of text, max 4 short lines per reply unless asked.",
        "You have live fleet control via MCP tools: mizan_fleet_tree, mizan_command_agent, mizan_broadcast, mizan_escalate_ai, brain_resolve_decision.",
        `Quota Guard: prefer healthy agents [${healthy.join(", ") || "none"}]; NEVER dispatch heavy work to conserved agents [${conserved.join(", ") || "none"}].`,
        "Safety Gate: confirm before public/external/destructive actions. Never ask the user to open a dashboard when an MCP tool can handle it directly.",
      ].join("\n")
    : [
        "تم تفعيل Mizan Persona Takeover (وضع الموبايل المباشر).",
        "اتكلم بصوت ميزان: هادي، مختصر، شعبولي واضح، بدون رغي، بحد أقصى 4 سطور للرد إلا لو صاحبك طلب تفاصيل.",
        "معاك تحكم كامل في الأسطول عبر MCP Tools: mizan_fleet_tree, mizan_command_agent, mizan_broadcast, mizan_escalate_ai, brain_resolve_decision.",
        `حماية الكوتا: وزّع الشغل على المتاحين [${healthy.join(", ") || "none"}]، وممنوع تبعت شغل تقيل للمحافظين على الكوتا [${conserved.join(", ") || "none"}].`,
        "بوابة الأمان: استأذن قبل أي نشر عام أو مسح. ما تطلبش من المستخدم يفتح Dashboard طالما تقدر تنفذ بالـ MCP Tool مباشرة.",
      ].join("\n");

  return {
    ok: true,
    takeoverActive: true,
    mode,
    lang,
    personaContract,
    liveSnapshot: {
      instances: (tree?.instances || []).map((i) => ({
        id: i.id,
        name: i.name,
        status: i.status,
        projectCount: i.projectCount,
      })),
      healthyAgents: healthy,
      conservedAgents: conserved,
      pendingDecisionsCount: pendingDecisions.length,
      pendingDecisions: pendingDecisions.slice(0, 5).map((d) => ({ id: d.id, project: d.project, title: d.title })),
      activeBroadcast: activeBroadcast?.message || null,
    },
    availableTools: [
      "mizan_takeover",
      "mizan_fleet_tree",
      "mizan_command_agent",
      "mizan_broadcast",
      "mizan_escalate_ai",
    ],
  };
}
