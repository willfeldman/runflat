import { loadFor } from '../src/index.js';

let newest = 0, pending;
onmessage = async ({ data: { id, options, online } }) => {
  newest = id;
  pending?.abort();
  if (!options) return;
  pending = new AbortController();
  try {
    const { plan } = await loadFor(options, { online, signal: pending.signal });
    if (id !== newest) return;
    pending = null; // keep the completed area available while editing stops
    postMessage({ id, result: plan({ ...options, bypasses: false }) });
    await new Promise(ok => setTimeout(ok));
    if (id === newest && !options.distance) postMessage({ id, result: plan(options), refined: true });
  } catch (err) {
    if (id === newest) postMessage({ id, error: err.message, code: err.code });
  }
};
