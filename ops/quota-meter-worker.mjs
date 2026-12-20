// Runs computeZeroTokenQuotaReport off the main thread: it scans GBs of agent transcripts (~9s cold)
// and must not block the Action Center event loop.
import { parentPort, workerData } from "node:worker_threads";
import { computeZeroTokenQuotaReport } from "./quota-meter.mjs";

try {
  parentPort.postMessage({ ok: true, report: computeZeroTokenQuotaReport({ brainRoot: workerData.brainRoot, persistStats: true }) });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e?.message || e) });
}
