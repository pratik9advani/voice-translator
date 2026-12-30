// To add a language: put its TinyASR file in models/, its Mozilla models to and from English in models/mt/, and add a line here.
// asr: speech file, code: TinyASR's language code, voice: spoken-voice language, mb: rough download size of its translation files.
const LANGS = {
  en: { name: "English",  asr: "en-ru-uk",    code: "en",      voice: "en-US", mt: 0,  tap: "Tap to speak",        stop: "Tap when done" },
  hi: { name: "हिन्दी",     asr: "hi-mr-ur",    code: "hi-Deva", voice: "hi-IN", mt: 30, tap: "बोलने के लिए टैप करें",  stop: "पूरा होने पर टैप करें" },
  fr: { name: "Français", asr: "fr-de",       code: "fr",      voice: "fr-FR", mt: 52, tap: "Touchez pour parler", stop: "Touchez pour terminer" },
  es: { name: "Español",  asr: "en-es-it-pt", code: "es",      voice: "es-ES", mt: 52, tap: "Toca para hablar",    stop: "Toca al terminar" },
  de: { name: "Deutsch",  asr: "fr-de",       code: "de",      voice: "de-DE", mt: 51, tap: "Zum Sprechen tippen", stop: "Tippen, wenn fertig" },
};
const ASR_MB = { "en-ru-uk": 33, "hi-mr-ur": 32, "fr-de": 32, "en-es-it-pt": 32 };
const CACHE = "models-1";
const VAD = "models/silero_vad.onnx.gz";
const $ = id => document.getElementById(id);

const saved = JSON.parse(localStorage.getItem("langs") || "null");
const side = { a: { lang: saved?.a in LANGS ? saved.a : "en" }, b: { lang: saved?.b in LANGS ? saved.b : "fr" } };
const other = k => (k === "a" ? "b" : "a");
let listening = null, busy = false, last = null;

function status(text, bad = false) { $("status").textContent = text; $("status").classList.toggle("bad", bad); }

// ---- files -------------------------------------------------------------------------------------------------------
const pairFiles = p => ["model", "lexicalShortlist", "vocab"].map(k => `models/mt/${p}.${k}.gz`);
const route = (from, to) => from === to ? [] : from === "en" || to === "en" ? [`${from}-${to}`] : [`${from}-en`, `en-${to}`];
function filesFor(a, b) {
  return [...new Set([VAD, `models/${LANGS[a].asr}.tzf.gz`, `models/${LANGS[b].asr}.tzf.gz`,
    ...[...route(a, b), ...route(b, a)].flatMap(pairFiles)])];
}
async function missing(files) {
  const c = await caches.open(CACHE), out = [];
  for (const f of files) if (!await c.match(f)) out.push(f);
  return out;
}
async function download(files, onBytes) {
  const c = await caches.open(CACHE);
  for (const f of files) {
    const r = await fetch(f);
    if (!r.ok) throw new Error(`Could not download ${f} (${r.status})`);
    const parts = [], reader = r.body.getReader();
    for (let x; !(x = await reader.read()).done;) { parts.push(x.value); onBytes(x.value.length); }
    // Stored whole only after the last byte arrived, so an interrupted download is never mistaken for a finished one.
    await c.put(f, new Response(new Blob(parts)));
  }
}
async function file(f) {
  const r = await (await caches.open(CACHE)).match(f);
  if (!r) throw new Error("A language file is missing. Reopen the app while online.");
  const buf = await r.arrayBuffer(), b = new Uint8Array(buf, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;  // the server already unpacked it
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// ---- workers -----------------------------------------------------------------------------------------------------
function rpc(url, wrap, onOther) {
  const w = new Worker(url), waiting = new Map();
  let n = 0;
  w.onmessage = ({ data }) => {
    const p = waiting.get(data.id);
    if (!p) return onOther?.(data);
    waiting.delete(data.id);
    data.error !== undefined ? p.no(new Error(data.error.message || data.error)) : p.ok(data.result);
  };
  w.onerror = e => { for (const p of waiting.values()) p.no(new Error(e.message || "Worker failed")); waiting.clear(); };
  return (name, arg, transfer = []) => new Promise((ok, no) => { const id = ++n; waiting.set(id, { ok, no }); w.postMessage(wrap(id, name, arg), transfer); });
}
// Relaxed SIMD is faster where the browser has it (a one-instruction test module).
const relaxed = WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,15,1,13,0,65,1,253,15,65,2,253,15,253,128,2,11]));

let asr, mt;
const asrLoaded = new Map(), mtLoaded = new Map();
const once = (map, key, make) => {
  if (!map.has(key)) { const p = make(); map.set(key, p); p.catch(() => map.delete(key)); }
  return map.get(key);
};
const asrReady = () => asr ??= (async () => {
  const call = rpc("asr-worker.js", (id, name, arg) => ({ id, name, arg }), d => { if (d.partial !== undefined && listening) show(listening, d.partial, ""); });
  const wasm = await (await fetch(relaxed ? "vendor/tinyasr-relaxed.wasm" : "vendor/tinyasr.wasm")).arrayBuffer();
  await call("init", { wasm, vad: await file(VAD) });
  return call;
})().catch(e => { asr = null; throw e; });
const mtReady = () => mt ??= (async () => {
  const call = rpc("vendor/translator-worker.js", (id, name, args) => ({ id, name, args }));
  await call("initialize", [{ cacheSize: 0 }]);
  return call;
})().catch(e => { mt = null; throw e; });

const loadAsr = f => once(asrLoaded, f, async () => (await asrReady())("load", { file: f, buf: await file(`models/${f}.tzf.gz`) }));
const pair = p => { const [from, to] = p.split("-"); return { from, to }; };
const loadPair = p => once(mtLoaded, p, async () => {
  const [model, shortlist, vocab] = await Promise.all(pairFiles(p).map(file));
  await (await mtReady())("loadTranslationModel", [pair(p), { model, shortlist, vocabs: [vocab], config: {} }]);
});
async function translate(text, from, to) {
  const steps = route(from, to);
  if (!steps.length || !text) return text;
  for (const p of steps) await loadPair(p);
  const r = await (await mtReady())("translate", [{ models: steps.map(pair), texts: [{ text, html: false }] }]);
  return r[0].target.text.trim();
}

// ---- microphone --------------------------------------------------------------------------------------------------
// Records at the phone's own rate and resamples to the 16 kHz that TinyASR needs.
const MIC = `registerProcessor("mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.acc = 0; this.n = 0; this.pos = 0; this.out = []; }
  process([[c]]) {
    if (!c) return true;
    for (const v of c) { this.acc += v; this.n++; if (++this.pos >= this.r) { this.pos -= this.r; this.out.push(this.acc / this.n); this.acc = this.n = 0; } }
    if (this.out.length >= 1600) { const o = Float32Array.from(this.out); this.out = []; this.port.postMessage(o, [o.buffer]); }
    return true;
  } })`;
let mic = null;
async function openMic(onPcm) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  const ctx = new AudioContext();
  try {
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([MIC], { type: "text/javascript" })));
    const node = new AudioWorkletNode(ctx, "mic");
    node.port.onmessage = e => onPcm(e.data);
    ctx.createMediaStreamSource(stream).connect(node);
    await ctx.resume();
  } catch (e) { stream.getTracks().forEach(t => t.stop()); ctx.close(); throw e; }
  return () => { stream.getTracks().forEach(t => t.stop()); ctx.close(); };
}

// ---- voice -------------------------------------------------------------------------------------------------------
const norm = s => s.replace("_", "-").toLowerCase();
function voiceFor(lang) {
  const want = LANGS[lang].voice, all = speechSynthesis.getVoices().filter(v => norm(v.lang).startsWith(lang));
  const score = v => (v.localService ? 2 : 0) + (norm(v.lang) === norm(want) ? 1 : 0);
  return all.sort((a, b) => score(b) - score(a))[0];
}
function speak(text, lang) {
  if (!("speechSynthesis" in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text), v = voiceFor(lang);
  u.lang = v?.lang || LANGS[lang].voice;
  if (v) u.voice = v;
  u.onerror = e => { if (!["interrupted", "canceled"].includes(e.error)) status(`No ${LANGS[lang].name} voice on this phone. Install it in Settings, Text-to-speech.`, true); };
  speechSynthesis.speak(u);
}

// ---- screen ------------------------------------------------------------------------------------------------------
function build(k) {
  const el = $("side-" + k), s = side[k];
  const sel = document.createElement("select"), text = document.createElement("div"), box = document.createElement("div"), btn = document.createElement("button");
  const big = document.createElement("div"), small = document.createElement("div");
  sel.setAttribute("aria-label", k === "a" ? "Your language" : "Their language");
  for (const [l, d] of Object.entries(LANGS)) sel.add(new Option(d.name, l, false, l === s.lang));
  text.className = "text"; big.className = "big"; small.className = "small"; btn.className = "mic";
  big.setAttribute("aria-live", "polite");
  box.append(big, small); text.append(box); el.append(sel, text, btn);
  Object.assign(s, { sel, big, small, btn });
  sel.onchange = () => {
    if (sel.value === side[other(k)].lang) { side[other(k)].lang = s.lang; side[other(k)].sel.value = s.lang; }  // picked the other side's: swap
    s.lang = sel.value;
    localStorage.setItem("langs", JSON.stringify({ a: side.a.lang, b: side.b.lang }));
    show("a", "", ""); show("b", "", ""); last = null;
    prepare();
  };
  btn.onclick = () => (listening === k ? finish() : start(k));
}
function show(k, big, small) { side[k].big.textContent = big; side[k].small.textContent = small; }
function draw() {
  for (const k of ["a", "b"]) {
    const s = side[k], on = listening === k;
    s.btn.textContent = on ? LANGS[s.lang].stop : LANGS[s.lang].tap;
    s.btn.classList.toggle("on", on);
    s.btn.disabled = busy || (listening && !on);
    s.sel.disabled = busy || !!listening;
  }
  $("repeat").disabled = !last || busy || !!listening;
}

async function start(k) {
  if (busy || listening) return;
  busy = true; draw();
  speechSynthesis?.cancel();
  try {
    const L = LANGS[side[k].lang], call = await asrReady();
    await call("start", { file: L.asr, code: L.code });
    mic = await openMic(pcm => { if (listening === k) call("audio", { pcm }, [pcm.buffer]).catch(fail); });
    listening = k; show(k, "…", ""); show(other(k), "", "");
    status("Listening…");
  } catch (e) {
    fail(e.name === "NotAllowedError" ? new Error("Allow the microphone for this app to translate speech.") : e);
  }
  busy = false; draw();
}
async function finish() {
  const k = listening, from = side[k].lang, to = side[other(k)].lang;
  busy = true; draw();
  await new Promise(r => setTimeout(r, 250));  // the last syllable is still in the microphone's buffer
  listening = null; mic?.(); mic = null; draw();
  try {
    status("Writing…");
    const heard = await (await asrReady())("finish");
    if (!heard) { show(k, "", ""); status("I didn't hear any speech. Try again."); return; }
    show(k, heard, "");
    status("Translating…");
    const said = await translate(heard, from, to);
    show(other(k), said, heard); show(k, heard, said);
    last = { said, to };
    status("Ready");
    speak(said, to);
  } catch (e) { fail(e); } finally { busy = false; draw(); }
}
function fail(e) { console.error(e); status(e.message || String(e), true); }

// Downloads what the chosen pair needs (asking first), then loads it so the first translation is quick.
let turn = 0;
async function prepare() {
  const mine = ++turn, a = side.a.lang, b = side.b.lang;
  busy = true; draw();
  try {
    const need = await missing(filesFor(a, b));
    if (mine !== turn) return;
    if (need.length) await setup(a, b, need);
    if (mine !== turn) return;
    status("Loading languages…");
    await Promise.all([loadAsr(LANGS[a].asr), loadAsr(LANGS[b].asr)]);
    for (const p of [...route(a, b), ...route(b, a)]) await loadPair(p);
    if (mine === turn) status("Ready. Works offline.");
  } catch (e) { if (mine === turn) fail(e); }
  if (mine === turn) { busy = false; draw(); }
}
function setup(a, b, need) {
  const mb = need.reduce((n, f) => {
    const asrName = f.match(/^models\/([^/]+)\.tzf/)?.[1], mtLang = f.match(/^models\/mt\/(\w\w)-(\w\w)\.model/);
    return n + (asrName ? ASR_MB[asrName] : mtLang ? LANGS[mtLang[1] === "en" ? mtLang[2] : mtLang[1]].mt / 2 : 0);
  }, 2);
  $("setup-text").textContent = `${LANGS[a].name} and ${LANGS[b].name} need about ${Math.round(mb)} MB on this phone. You download them once, then the app works without internet.`;
  $("setup-note").textContent = ""; $("setup-bar").hidden = true; $("setup-go").disabled = false; $("setup-go").textContent = "Download";
  $("setup").hidden = false; $("setup-go").focus();
  status("Download needed");
  return new Promise(done => {
    $("setup-go").onclick = async () => {
      $("setup-go").disabled = true; $("setup-go").textContent = "Downloading…"; $("setup-bar").hidden = false; $("setup-note").textContent = "Keep the app open until this finishes.";
      navigator.storage?.persist?.();  // asks the phone not to clear the files when space runs low
      let got = 0;
      try {
        await download(need, n => { got += n; $("setup-bar").value = Math.min(1, got / (mb * 1e6)); });
        $("setup").hidden = true; done();
      } catch (e) {
        need = await missing(need);  // keep what already arrived
        $("setup-note").textContent = navigator.onLine ? `${e.message || e}. Try again.` : "You're offline. Connect to the internet and try again.";
        $("setup-go").disabled = false; $("setup-go").textContent = "Try again";
      }
    };
  });
}

build("a"); build("b"); draw();
speechSynthesis?.getVoices();  // Android fills the list after the first call
$("repeat").onclick = () => last && speak(last.said, last.to);
const flip = on => { $("side-b").classList.toggle("flip", on); localStorage.setItem("flip", on ? "1" : ""); };
flip(localStorage.getItem("flip") === "1");
$("flip").onclick = () => flip(!$("side-b").classList.contains("flip"));
navigator.serviceWorker?.register("sw.js").catch(e => console.warn("Offline mode unavailable", e));
prepare();
