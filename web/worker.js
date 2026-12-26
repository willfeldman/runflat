import { load } from '../src/index.js';

const planner = load();
planner.then((p) => postMessage({ ready: p.region }), (err) => postMessage({ failed: err.message }));

let newest = 0;
onmessage = async ({ data: { id, options } }) => {
  newest = id;
  try {
    const { plan } = await planner;
    // Let any newer request in the queue overtake this one before each slow step.
    const pause = () => new Promise((ok) => setTimeout(ok));
    await pause();
    if (id !== newest) return;
    postMessage({ id, result: plan({ ...options, bypasses: false }) });
    await pause();
    if (id === newest && !options.distance) postMessage({ id, result: plan(options), refined: true }); // adds ways around each hill
  } catch (err) { postMessage({ id, error: err.message }); }
};
