/**
 * Mizan Surface Protocol v1 (`ops/surface-protocol.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Hardware-agnostic, <=100-char terse I/O contract allowing ANY thin adapter
 * (CLI, Web/PWA, Mobile Companion, Android Bridge APK, Voice/Earbuds,
 * 600x600 Smart Glasses HUD, or Future Spatial/VR Renderer) to subscribe
 * to the headless Mizan Core daemon without rewriting core logic.
 */

export const SURFACE_SCHEMA = "mizan.surface.v1";
export const MAX_SUMMARY_CHARS = 100;
export const VALID_KINDS = new Set(["approval", "alert", "status", "brief"]);
export const VALID_ACTIONS = new Set(["approve", "deny", "defer", "open", "ack"]);

function cleanSingleLine(text) {
  return String(text ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function truncateSummary(text, max = MAX_SUMMARY_CHARS) {
  const clean = cleanSingleLine(text);
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(0, max - 3)).trimEnd() + "...";
}

export function createSurfaceCard({
  id,
  kind = "status",
  title = "Mizan",
  summary,
  actions = ["ack"],
  ttlSec = 300,
  source = "mizan-core",
  ts = new Date().toISOString(),
}) {
  if (!id || typeof id !== "string") throw new Error("Surface card requires string id");
  if (!VALID_KINDS.has(kind)) throw new Error(`Invalid surface kind '${kind}'`);
  const cleanActions = [...new Set(actions)].filter((a) => VALID_ACTIONS.has(a));
  if (cleanActions.length === 0) throw new Error("Surface card requires at least one valid action");

  return {
    schema: SURFACE_SCHEMA,
    id: cleanSingleLine(id).slice(0, 64),
    kind,
    title: cleanSingleLine(title).slice(0, 32),
    summary: truncateSummary(summary, MAX_SUMMARY_CHARS),
    actions: cleanActions,
    ttlSec: Math.max(10, Math.min(86400, Number(ttlSec) || 300)),
    source: cleanSingleLine(source).slice(0, 32),
    ts,
  };
}

export function validateSurfaceCard(card) {
  const errors = [];
  if (!card || typeof card !== "object") return { ok: false, errors: ["card must be an object"] };
  if (card.schema !== SURFACE_SCHEMA) errors.push(`schema must be ${SURFACE_SCHEMA}`);
  if (!card.id || typeof card.id !== "string") errors.push("missing id");
  if (!VALID_KINDS.has(card.kind)) errors.push(`invalid kind: ${card.kind}`);
  if (typeof card.summary !== "string" || card.summary.length === 0) errors.push("missing summary");
  else if (card.summary.length > MAX_SUMMARY_CHARS) errors.push(`summary exceeds ${MAX_SUMMARY_CHARS} chars (${card.summary.length})`);
  if (!Array.isArray(card.actions) || card.actions.length === 0) errors.push("actions must be non-empty array");
  else if (card.actions.some((a) => !VALID_ACTIONS.has(a))) errors.push("actions contains invalid verb");
  return { ok: errors.length === 0, errors };
}

export function validateSurfaceAction(reply) {
  if (!reply || typeof reply !== "object") return { ok: false, error: "reply must be an object" };
  if (!reply.cardId || typeof reply.cardId !== "string") return { ok: false, error: "missing cardId" };
  if (!VALID_ACTIONS.has(reply.action)) return { ok: false, error: `invalid action '${reply.action}'` };
  return { ok: true };
}

export function formatForSurface(card, target = "cli") {
  const check = validateSurfaceCard(card);
  if (!check.ok) throw new Error(`Invalid surface card: ${check.errors.join("; ")}`);

  if (target === "hud") {
    // 600x600 monocular smart-glasses / watch HUD: 2 terse lines max
    return {
      line1: `[${card.kind.toUpperCase()}] ${card.title}`.slice(0, 40),
      line2: card.summary,
      chips: card.actions.slice(0, 3),
    };
  }
  if (target === "voice") {
    const prompt = card.actions.includes("approve") ? "Say approve, deny, or defer." : "Say acknowledge.";
    return `${card.title}: ${card.summary} ${prompt}`;
  }
  if (target === "push") {
    return {
      title: card.title,
      body: card.summary,
      category: `mizan.${card.kind}`,
      actions: card.actions,
      cardId: card.id,
    };
  }
  if (target === "spatial") {
    // Decoupled envelope for future VR/MR Spatial Renderer adapters
    return {
      envelope: "mizan.spatial.event.v1",
      card,
      priority: card.kind === "approval" || card.kind === "alert" ? "high" : "ambient",
    };
  }
  // cli default
  return `[${card.kind.toUpperCase()}] ${card.title}: ${card.summary} (${card.actions.join("/")})`;
}
