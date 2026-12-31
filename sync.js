/* Step 1 Tools — Client-side cross-device sync & unified backup engine.
 * - Reads/writes all 3 sibling apps' localStorage keys on the shared origin.
 * - Compresses into compact #sync= URL fragments (never sent to any server).
 * - Supports Smart Merge (union) or Replace, plus unified 1-file JSON backups.
 */
(() => {
  const APPS = {
    free120: {
      id: "free120",
      name: "Free 120",
      key: "free120_nbme_state_v1",
      total: 120,
      idRe: /^b[1-6]q([1-9]|1[0-9]|20)$/,
      zones: ["stem", "expl"],
    },
    hyArrows: {
      id: "hyArrows",
      name: "HY Arrows",
      key: "hy_arrows_nbme_state_v1",
      total: 168,
      idRe: /^q([1-9]|[1-9][0-9]|1[0-5][0-9]|16[0-8])$/,
      zones: ["stem", "expl"],
    },
    nbmeImages: {
      id: "nbmeImages",
      name: "NBME HY Images",
      key: "nbme_images_state_v1",
      total: 351,
      idRe: /^i([1-9]|[1-9][0-9]|[12][0-9]{2}|3[0-4][0-9]|35[01])$/,
      zones: ["headline", "notes"],
    },
  };

  const VALID_COLORS = new Set(["y", "g", "b", "p"]);
  const ANS_RE = /^[A-H]$/;
  const FREE120_FILTERS = new Set(["all", "starred", "missed"]);
  const NBME_FILTERS = new Set(["all", "repeats", "starred", "missed", "system"]);
  const NBME_MODES = new Set(["split", "mixed", "repeats"]);
  const NBME_ERAS = new Set(["all", "new", "classic"]);
  const NBME_SYSTEMS = new Set([
    "neuro", "renal", "micro", "gi", "derm", "pulm",
    "cardio", "heme", "msk", "repro", "endo", "genpath",
  ]);
  const MAX_BACKUP_BYTES = 1024 * 1024;
  const MAX_QR_URL_CHARS = 1850;

  // ---------- Highlight Range Normalization (matches all 3 apps) ----------
  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return [];
    const clean = [];
    for (const r of ranges) {
      if (!Array.isArray(r) || r.length < 3) continue;
      const s = Number(r[0]);
      const e = Number(r[1]);
      const c = String(r[2]);
      if (Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s && VALID_COLORS.has(c)) {
        clean.push([s, e, c]);
      }
    }
    clean.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    for (const item of clean) {
      if (!out.length) {
        out.push(item);
        continue;
      }
      const prev = out[out.length - 1];
      if (item[0] < prev[1]) {
        if (item[2] === prev[2]) {
          prev[1] = Math.max(prev[1], item[1]);
        } else if (item[1] > prev[1]) {
          out.push([prev[1], item[1], item[2]]);
        }
      } else if (item[0] === prev[1] && item[2] === prev[2]) {
        prev[1] = item[1];
      } else {
        out.push(item);
      }
    }
    return out.slice(0, 200);
  }

  function sanitizeFlags(obj, idRe) {
    const out = {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
      if (idRe.test(k) && v === true) out[k] = true;
    }
    return out;
  }

  function sanitizeHighlights(obj, idRe, zones) {
    const out = {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
    const [z0, z1] = zones;
    for (const [k, v] of Object.entries(obj)) {
      if (!idRe.test(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
      const r0 = normalizeRanges(Array.isArray(v[z0]) ? v[z0].slice(0, 200) : []);
      const r1 = normalizeRanges(Array.isArray(v[z1]) ? v[z1].slice(0, 200) : []);
      if (r0.length || r1.length) {
        out[k] = { [z0]: r0, [z1]: r1 };
      }
    }
    return out;
  }

  function sanitizeFree120(raw) {
    const clean = {
      block: 1,
      qnum: 1,
      scrollY: 0,
      quizMode: false,
      activeFilter: "all",
      answers: {},
      reviewed: {},
      starred: {},
      missed: {},
      highlights: {},
    };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    const b = Number(raw.block);
    const q = Number(raw.qnum);
    if (Number.isInteger(b) && b >= 1 && b <= 6) clean.block = b;
    if (Number.isInteger(q) && q >= 1 && q <= 20) clean.qnum = q;
    const sy = Number(raw.scrollY);
    if (Number.isFinite(sy) && sy >= 0 && sy < 100000) clean.scrollY = Math.round(sy);
    clean.quizMode = Boolean(raw.quizMode);
    if (typeof raw.activeFilter === "string" && FREE120_FILTERS.has(raw.activeFilter)) {
      clean.activeFilter = raw.activeFilter;
    }
    if (raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)) {
      for (const [k, v] of Object.entries(raw.answers)) {
        if (APPS.free120.idRe.test(k) && typeof v === "string" && ANS_RE.test(v)) {
          clean.answers[k] = v;
        }
      }
    }
    clean.reviewed = sanitizeFlags(raw.reviewed, APPS.free120.idRe);
    clean.starred = sanitizeFlags(raw.starred, APPS.free120.idRe);
    clean.missed = sanitizeFlags(raw.missed, APPS.free120.idRe);
    clean.highlights = sanitizeHighlights(raw.highlights, APPS.free120.idRe, APPS.free120.zones);
    return clean;
  }

  function sanitizeHyArrows(raw) {
    const clean = {
      qnum: 1,
      scrollY: 0,
      revealMode: true,
      activeFilter: "all",
      reviewed: {},
      starred: {},
      missed: {},
      highlights: {},
    };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    const q = Number(raw.qnum);
    if (Number.isInteger(q) && q >= 1 && q <= 168) clean.qnum = q;
    const sy = Number(raw.scrollY);
    if (Number.isFinite(sy) && sy >= 0 && sy < 100000) clean.scrollY = Math.round(sy);
    if (typeof raw.revealMode === "boolean") clean.revealMode = raw.revealMode;
    if (typeof raw.activeFilter === "string" && FREE120_FILTERS.has(raw.activeFilter)) {
      clean.activeFilter = raw.activeFilter;
    }
    clean.reviewed = sanitizeFlags(raw.reviewed, APPS.hyArrows.idRe);
    clean.starred = sanitizeFlags(raw.starred, APPS.hyArrows.idRe);
    clean.missed = sanitizeFlags(raw.missed, APPS.hyArrows.idRe);
    clean.highlights = sanitizeHighlights(raw.highlights, APPS.hyArrows.idRe, APPS.hyArrows.zones);
    return clean;
  }

  function sanitizeNbmeImages(raw) {
    const clean = {
      qnum: 1,
      scrollY: 0,
      revealMode: true,
      shuffle: false,
      shuffleSeed: 0,
      activeFilter: "all",
      activeSystem: "renal",
      systemMode: "split",
      systemEra: "all",
      reviewed: {},
      starred: {},
      missed: {},
      highlights: {},
    };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    const q = Number(raw.qnum);
    if (Number.isInteger(q) && q >= 1 && q <= 351) clean.qnum = q;
    const sy = Number(raw.scrollY);
    if (Number.isFinite(sy) && sy >= 0 && sy < 100000) clean.scrollY = Math.round(sy);
    if (typeof raw.revealMode === "boolean") clean.revealMode = raw.revealMode;
    clean.shuffle = Boolean(raw.shuffle);
    const seed = Number(raw.shuffleSeed);
    if (Number.isInteger(seed) && seed >= 0 && seed <= 0x7fffffff) clean.shuffleSeed = seed;
    if (typeof raw.activeFilter === "string" && NBME_FILTERS.has(raw.activeFilter)) {
      clean.activeFilter = raw.activeFilter;
    }
    if (typeof raw.activeSystem === "string" && NBME_SYSTEMS.has(raw.activeSystem)) {
      clean.activeSystem = raw.activeSystem;
    }
    if (typeof raw.systemMode === "string" && NBME_MODES.has(raw.systemMode)) {
      clean.systemMode = raw.systemMode;
    }
    if (typeof raw.systemEra === "string" && NBME_ERAS.has(raw.systemEra)) {
      clean.systemEra = raw.systemEra;
    }
    clean.reviewed = sanitizeFlags(raw.reviewed, APPS.nbmeImages.idRe);
    clean.starred = sanitizeFlags(raw.starred, APPS.nbmeImages.idRe);
    clean.missed = sanitizeFlags(raw.missed, APPS.nbmeImages.idRe);
    clean.highlights = sanitizeHighlights(raw.highlights, APPS.nbmeImages.idRe, APPS.nbmeImages.zones);
    return clean;
  }

  function sanitizeByApp(appId, raw) {
    if (appId === "free120") return sanitizeFree120(raw);
    if (appId === "hyArrows") return sanitizeHyArrows(raw);
    if (appId === "nbmeImages") return sanitizeNbmeImages(raw);
    return null;
  }

  // ---------- Local Storage Read / Write ----------
  function readAllLocal() {
    const out = {};
    for (const [id, meta] of Object.entries(APPS)) {
      try {
        const raw = localStorage.getItem(meta.key);
        if (raw) out[id] = sanitizeByApp(id, JSON.parse(raw));
      } catch (_) {}
    }
    return out;
  }

  function countHighlights(hlObj, zones) {
    if (!hlObj || typeof hlObj !== "object") return 0;
    let total = 0;
    for (const entry of Object.values(hlObj)) {
      if (!entry) continue;
      for (const z of zones) {
        if (Array.isArray(entry[z])) total += entry[z].length;
      }
    }
    return total;
  }

  function summarizeApp(appId, st) {
    const meta = APPS[appId];
    if (!st) return { done: 0, starred: 0, missed: 0, answers: 0, highlights: 0, hasData: false };
    const done = Object.keys(st.reviewed || {}).length;
    const starred = Object.keys(st.starred || {}).length;
    const missed = Object.keys(st.missed || {}).length;
    const answers = st.answers ? Object.keys(st.answers).length : 0;
    const highlights = countHighlights(st.highlights, meta.zones);
    const hasData = done > 0 || starred > 0 || missed > 0 || answers > 0 || highlights > 0;
    return { done, starred, missed, answers, highlights, hasData };
  }

  function summarizeBundle(bundle) {
    const perApp = {};
    let hasAny = false;
    for (const id of Object.keys(APPS)) {
      const s = summarizeApp(id, bundle[id]);
      perApp[id] = s;
      if (s.hasData) hasAny = true;
    }
    return { perApp, hasAny };
  }

  // ---------- Compact Index Encoding for Ultra-Small QR Payloads ----------
  function f120IdToIdx(id) {
    const m = /^b([1-6])q(\d+)$/.exec(id);
    return m ? (Number(m[1]) - 1) * 20 + (Number(m[2]) - 1) : -1;
  }
  function f120IdxToId(idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= 120) return null;
    return `b${Math.floor(idx / 20) + 1}q${(idx % 20) + 1}`;
  }
  function prefixIdToIdx(id, prefix) {
    const n = Number(id.slice(prefix.length));
    return Number.isInteger(n) ? n : -1;
  }

  function packFlagMap(map, toIdx) {
    const arr = [];
    for (const [k, v] of Object.entries(map || {})) {
      if (v === true) {
        const idx = toIdx(k);
        if (idx >= 0) arr.push(idx);
      }
    }
    arr.sort((a, b) => a - b);
    return arr;
  }

  function unpackFlagMap(arr, toId) {
    const out = {};
    if (!Array.isArray(arr)) return out;
    for (const idx of arr) {
      const id = toId(idx);
      if (id) out[id] = true;
    }
    return out;
  }

  function packHighlights(hlObj, zones, toIdx) {
    const out = {};
    const [z0, z1] = zones;
    for (const [k, v] of Object.entries(hlObj || {})) {
      const idx = toIdx(k);
      if (idx < 0 || !v) continue;
      const a = Array.isArray(v[z0]) ? v[z0] : [];
      const b = Array.isArray(v[z1]) ? v[z1] : [];
      if (a.length || b.length) out[String(idx)] = [a, b];
    }
    return out;
  }

  function unpackHighlights(packed, zones, toId) {
    const out = {};
    if (!packed || typeof packed !== "object") return out;
    const [z0, z1] = zones;
    for (const [k, pair] of Object.entries(packed)) {
      const id = toId(Number(k));
      if (!id || !Array.isArray(pair)) continue;
      const r0 = normalizeRanges(pair[0]);
      const r1 = normalizeRanges(pair[1]);
      if (r0.length || r1.length) out[id] = { [z0]: r0, [z1]: r1 };
    }
    return out;
  }

  function packBundle(bundle) {
    const wire = { v: 1 };

    if (bundle.free120 && summarizeApp("free120", bundle.free120).hasData) {
      const s = bundle.free120;
      const f = { p: [s.block, s.qnum, s.quizMode ? 1 : 0] };
      const r = packFlagMap(s.reviewed, f120IdToIdx);
      const st = packFlagMap(s.starred, f120IdToIdx);
      const m = packFlagMap(s.missed, f120IdToIdx);
      const a = {};
      for (const [k, v] of Object.entries(s.answers || {})) {
        const idx = f120IdToIdx(k);
        if (idx >= 0) a[String(idx)] = v;
      }
      const h = packHighlights(s.highlights, APPS.free120.zones, f120IdToIdx);
      if (r.length) f.r = r;
      if (st.length) f.s = st;
      if (m.length) f.m = m;
      if (Object.keys(a).length) f.a = a;
      if (Object.keys(h).length) f.h = h;
      wire.f = f;
    }

    if (bundle.hyArrows && summarizeApp("hyArrows", bundle.hyArrows).hasData) {
      const s = bundle.hyArrows;
      const a = { p: [s.qnum, s.revealMode ? 1 : 0] };
      const toIdx = (k) => prefixIdToIdx(k, "q");
      const r = packFlagMap(s.reviewed, toIdx);
      const st = packFlagMap(s.starred, toIdx);
      const m = packFlagMap(s.missed, toIdx);
      const h = packHighlights(s.highlights, APPS.hyArrows.zones, toIdx);
      if (r.length) a.r = r;
      if (st.length) a.s = st;
      if (m.length) a.m = m;
      if (Object.keys(h).length) a.h = h;
      wire.a = a;
    }

    if (bundle.nbmeImages && summarizeApp("nbmeImages", bundle.nbmeImages).hasData) {
      const s = bundle.nbmeImages;
      const n = { p: [s.qnum, s.revealMode ? 1 : 0, s.shuffle ? 1 : 0] };
      const toIdx = (k) => prefixIdToIdx(k, "i");
      const r = packFlagMap(s.reviewed, toIdx);
      const st = packFlagMap(s.starred, toIdx);
      const m = packFlagMap(s.missed, toIdx);
      const h = packHighlights(s.highlights, APPS.nbmeImages.zones, toIdx);
      if (r.length) n.r = r;
      if (st.length) n.s = st;
      if (m.length) n.m = m;
      if (Object.keys(h).length) n.h = h;
      wire.i = n;
    }

    return wire;
  }

  function unpackBundle(wire) {
    if (!wire || typeof wire !== "object" || wire.v !== 1) {
      throw new Error("Invalid sync payload");
    }
    const out = {};

    if (wire.f && typeof wire.f === "object") {
      const f = wire.f;
      const p = Array.isArray(f.p) ? f.p : [1, 1, 0];
      const answers = {};
      if (f.a && typeof f.a === "object") {
        for (const [k, v] of Object.entries(f.a)) {
          const id = f120IdxToId(Number(k));
          if (id) answers[id] = v;
        }
      }
      out.free120 = sanitizeFree120({
        block: p[0],
        qnum: p[1],
        quizMode: Boolean(p[2]),
        answers,
        reviewed: unpackFlagMap(f.r, f120IdxToId),
        starred: unpackFlagMap(f.s, f120IdxToId),
        missed: unpackFlagMap(f.m, f120IdxToId),
        highlights: unpackHighlights(f.h, APPS.free120.zones, f120IdxToId),
      });
    }

    if (wire.a && typeof wire.a === "object") {
      const a = wire.a;
      const p = Array.isArray(a.p) ? a.p : [1, 1];
      const toId = (idx) => (Number.isInteger(idx) && idx >= 1 && idx <= 168 ? `q${idx}` : null);
      out.hyArrows = sanitizeHyArrows({
        qnum: p[0],
        revealMode: p[1] !== 0,
        reviewed: unpackFlagMap(a.r, toId),
        starred: unpackFlagMap(a.s, toId),
        missed: unpackFlagMap(a.m, toId),
        highlights: unpackHighlights(a.h, APPS.hyArrows.zones, toId),
      });
    }

    if (wire.i && typeof wire.i === "object") {
      const n = wire.i;
      const p = Array.isArray(n.p) ? n.p : [1, 1, 0];
      const toId = (idx) => (Number.isInteger(idx) && idx >= 1 && idx <= 351 ? `i${idx}` : null);
      out.nbmeImages = sanitizeNbmeImages({
        qnum: p[0],
        revealMode: p[1] !== 0,
        shuffle: Boolean(p[2]),
        reviewed: unpackFlagMap(n.r, toId),
        starred: unpackFlagMap(n.s, toId),
        missed: unpackFlagMap(n.m, toId),
        highlights: unpackHighlights(n.h, APPS.nbmeImages.zones, toId),
      });
    }

    return out;
  }

  // ---------- Compression & Base64URL ----------
  function bytesToBase64Url(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToBytes(str) {
    const clean = str.replace(/-/g, "+").replace(/_/g, "/");
    const pad = (4 - (clean.length % 4)) % 4;
    const bin = atob(clean + "=".repeat(pad));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream === "undefined") return null;
    try {
      const cs = new CompressionStream("deflate-raw");
      const writer = cs.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch (_) {
      return null;
    }
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Browser does not support DecompressionStream");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }

  async function encodeSyncToken(bundle) {
    const wire = packBundle(bundle);
    const rawBytes = new TextEncoder().encode(JSON.stringify(wire));
    const compressed = await deflateRaw(rawBytes);
    if (compressed && compressed.length < rawBytes.length) {
      return "z." + bytesToBase64Url(compressed);
    }
    return "u." + bytesToBase64Url(rawBytes);
  }

  async function decodeSyncInput(input) {
    let token = String(input || "").trim();
    if (!token) throw new Error("Empty sync input");

    // Accept full URL (https://.../#sync=...) or #sync=... or raw token
    const hashIdx = token.indexOf("#sync=");
    if (hashIdx !== -1) {
      token = token.slice(hashIdx + 6).split("&")[0].trim();
    } else if (token.startsWith("sync=")) {
      token = token.slice(5).split("&")[0].trim();
    }

    // Also allow pasting a unified backup JSON directly
    if (token.startsWith("{")) {
      return parseBackupJson(token);
    }

    let bytes;
    if (token.startsWith("z.")) {
      bytes = await inflateRaw(base64UrlToBytes(token.slice(2)));
    } else if (token.startsWith("u.")) {
      bytes = base64UrlToBytes(token.slice(2));
    } else {
      throw new Error("Unrecognized sync link or code");
    }

    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    return unpackBundle(parsed);
  }

  // ---------- Unified JSON Backup ----------
  function buildBackupObject(bundle) {
    return {
      format: "step1-tools-backup-v1",
      exportedAt: new Date().toISOString(),
      apps: {
        free120: bundle.free120 || null,
        hyArrows: bundle.hyArrows || null,
        nbmeImages: bundle.nbmeImages || null,
      },
    };
  }

  function parseBackupJson(text) {
    if (typeof text !== "string" || text.length > MAX_BACKUP_BYTES) {
      throw new Error("Backup file is too large");
    }
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid backup JSON");
    }

    // Support unified backup format
    if (data.format === "step1-tools-backup-v1" && data.apps && typeof data.apps === "object") {
      const out = {};
      for (const id of Object.keys(APPS)) {
        if (data.apps[id]) out[id] = sanitizeByApp(id, data.apps[id]);
      }
      return out;
    }

    // Also gracefully accept a single-app backup exported from one of the 3 apps!
    const keys = [
      ...Object.keys(data.reviewed || {}),
      ...Object.keys(data.starred || {}),
      ...Object.keys(data.missed || {}),
      ...Object.keys(data.highlights || {}),
      ...Object.keys(data.answers || {}),
    ];
    if ("answers" in data || "block" in data || keys.some((k) => APPS.free120.idRe.test(k))) {
      return { free120: sanitizeFree120(data) };
    }
    if ("activeSystem" in data || "shuffleSeed" in data || keys.some((k) => APPS.nbmeImages.idRe.test(k))) {
      return { nbmeImages: sanitizeNbmeImages(data) };
    }
    if ("revealMode" in data || keys.some((k) => APPS.hyArrows.idRe.test(k))) {
      return { hyArrows: sanitizeHyArrows(data) };
    }

    throw new Error("Unrecognized backup format");
  }

  // ---------- Smart Merge & Replace ----------
  function mergeHighlights(localHl, incomingHl, zones) {
    const out = {};
    const allIds = new Set([...Object.keys(localHl || {}), ...Object.keys(incomingHl || {})]);
    const [z0, z1] = zones;
    for (const id of allIds) {
      const a = (localHl && localHl[id]) || {};
      const b = (incomingHl && incomingHl[id]) || {};
      const r0 = normalizeRanges([...(a[z0] || []), ...(b[z0] || [])]);
      const r1 = normalizeRanges([...(a[z1] || []), ...(b[z1] || [])]);
      if (r0.length || r1.length) out[id] = { [z0]: r0, [z1]: r1 };
    }
    return out;
  }

  function mergeAppState(appId, local, incoming) {
    const meta = APPS[appId];
    const base = local ? sanitizeByApp(appId, local) : sanitizeByApp(appId, {});
    const inc = sanitizeByApp(appId, incoming);
    const localHasProgress = summarizeApp(appId, base).hasData;

    const merged = {
      ...base,
      reviewed: { ...base.reviewed, ...inc.reviewed },
      starred: { ...base.starred, ...inc.starred },
      missed: { ...base.missed, ...inc.missed },
      highlights: mergeHighlights(base.highlights, inc.highlights, meta.zones),
    };

    if (appId === "free120") {
      merged.answers = { ...base.answers, ...inc.answers };
      if (!localHasProgress) {
        merged.block = inc.block;
        merged.qnum = inc.qnum;
        merged.quizMode = inc.quizMode;
      }
    } else if (!localHasProgress) {
      merged.qnum = inc.qnum;
      merged.revealMode = inc.revealMode;
      if (appId === "nbmeImages") {
        merged.shuffle = inc.shuffle;
      }
    }

    return sanitizeByApp(appId, merged);
  }

  function applyBundle(incomingBundle, mode = "merge") {
    const localAll = readAllLocal();
    const updated = [];
    for (const [id, meta] of Object.entries(APPS)) {
      if (!incomingBundle[id]) continue;
      const next =
        mode === "replace"
          ? sanitizeByApp(id, incomingBundle[id])
          : mergeAppState(id, localAll[id], incomingBundle[id]);
      localStorage.setItem(meta.key, JSON.stringify(next));
      updated.push(id);
    }
    return updated;
  }

  window.Step1Sync = {
    APPS,
    MAX_QR_URL_CHARS,
    readAllLocal,
    summarizeApp,
    summarizeBundle,
    encodeSyncToken,
    decodeSyncInput,
    buildBackupObject,
    parseBackupJson,
    mergeAppState,
    applyBundle,
  };
})();
