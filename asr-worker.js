// Runs TinyASR (WebAssembly). One message in, one message out per call; "partial" messages stream in between.
let x, vad, S = 0;
const models = {};
const mem = () => new Uint8Array(x.memory.buffer);
function str(p) { if (!p) return ""; const m = mem(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); }
function put(b) { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }
const free = ([p, n]) => x.tinyasr_dealloc(p, n);
let words = [];

function take(json) {
  for (const e of JSON.parse(json || "[]")) {
    if (e.type === "commit") words.push(...e.words);
    else if (e.type === "replace") words = e.words;
    else if (e.type === "partial") postMessage({ partial: join([...words, ...e.open, ...e.tail]) });
  }
}
// "join": the word attaches to the one before it without a space
const join = ws => ws.reduce((s, w) => s + (s && !w.join ? " " : "") + w.text, "").trim();

const calls = {
  async init({ wasm, vad: v }) {
    const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
    x = instance.exports; vad = new Uint8Array(v);
  },
  load({ file, buf }) {
    if (models[file]) return;
    const a = put(new Uint8Array(buf)), v = put(vad), err = put(new Uint8Array(256));
    const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err[0], 256), why = str(err[0]);
    free(a); free(v); free(err);
    if (!m) throw new Error(why || "Could not load the speech model");
    models[file] = m;
  },
  start({ file, code }) {
    calls.cancel(); words = [];
    const l = put(new TextEncoder().encode(code + "\0")), err = put(new Uint8Array(512));
    S = x.tinyasr_session_new(models[file], l[0], x.tinyasr_clock(), 0, 0, err[0], 512);
    const why = str(err[0]); free(l); free(err);
    if (!S) throw new Error(why || "Could not start listening");
  },
  audio({ pcm }) {
    if (!S) return;
    const n = pcm.length * 4, p = x.tinyasr_alloc(n);
    new Float32Array(x.memory.buffer, p, pcm.length).set(pcm);
    try { take(str(x.tinyasr_session_push(S, p, pcm.length))); } finally { x.tinyasr_dealloc(p, n); }
  },
  finish() {
    if (!S) return "";
    take(str(x.tinyasr_session_finish(S)));
    calls.cancel();
    return join(words);
  },
  cancel() { if (S) x.tinyasr_session_free(S); S = 0; },
};
// Handled strictly in order, so audio never overtakes start or finish.
let chain = Promise.resolve();
onmessage = ({ data: { id, name, arg } }) => {
  chain = chain.then(async () => {
    try { postMessage({ id, result: await calls[name](arg || {}) }); }
    catch (e) { postMessage({ id, error: String(e.message || e) }); }
  });
};
