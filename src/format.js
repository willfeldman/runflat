// The graph file: gzip of [uint32 header length][JSON header][varint stream].
// Coordinates are 1e-6 degrees and elevations are decimeters, both delta coded.

/** What kind of way an edge is. Order is part of the file format. */
export const KINDS = ['street', 'busy', 'path', 'trail', 'sidewalk', 'stairs', 'alley'];
export const KIND = Object.fromEntries(KINDS.map((k, i) => [k, i]));
export const VERSION = 1;

export function encode({ meta, names, nodes, edges }) {
  const bytes = [];
  const u = (v) => { while (v > 127) { bytes.push((v & 127) | 128); v >>>= 7; } bytes.push(v); };
  const s = (v) => u(((v << 1) ^ (v >> 31)) >>> 0);
  let lat = 0, lng = 0, ele = 0, from = 0;
  for (const n of nodes) {
    s(n.lat - lat); s(n.lng - lng); s(n.ele - ele);
    ({ lat, lng, ele } = n);
  }
  for (const e of edges) {
    s(e.from - from); s(e.to - e.from); from = e.from;
    u(e.kind); u(e.name);
    u(e.shape.length);
    ({ lat, lng } = nodes[e.from]);
    for (const p of e.shape) { s(p.lat - lat); s(p.lng - lng); ({ lat, lng } = p); }
    // Elevation knots between the two ends: position along the edge in 1/255ths, then height.
    u(e.knots.length);
    let at = 0; ele = nodes[e.from].ele;
    for (const k of e.knots) { u(k.at - at); s(k.ele - ele); ({ at, ele } = k); }
  }
  const header = new TextEncoder().encode(JSON.stringify({
    version: VERSION, ...meta, names, nodeCount: nodes.length, edgeCount: edges.length,
  }));
  const out = new Uint8Array(4 + header.length + bytes.length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  out.set(bytes, 4 + header.length);
  return out;
}

/** Reads the header and returns readers for the unsigned and signed values after it. */
export function open(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const size = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(buffer.subarray(4, 4 + size)));
  if (header.version !== VERSION) throw new Error(`Unsupported graph version ${header.version}`);
  let i = 4 + size;
  const u = () => {
    let v = 0, shift = 0, b;
    do { b = buffer[i++]; v |= (b & 127) << shift; shift += 7; } while (b & 128);
    return v >>> 0;
  };
  const s = () => { const v = u(); return (v >>> 1) ^ -(v & 1); };
  return { header, u, s };
}
