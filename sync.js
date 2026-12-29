// Mescla de edições entre aparelhos (sem DOM: testado em tools/test_sync.js).
//
// O estado vira um mapa de caminho -> JSON do valor (cada campo de sessão é
// um caminho). O que mudou neste aparelho desde a última sincronização é
// guardado como {b: hash do valor de antes, v: valor novo}; ao abrir a página
// com dados mais novos, só essas mudanças são reaplicadas por cima.
var MestreSync = (function () {
  function hash(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function flatten(st) {
    var out = {};
    function put(path, v) { var j = JSON.stringify(v); if (j !== undefined) out[path] = j; }
    st = st || {};
    (st.sessions || []).forEach(function (s) {
      Object.keys(s).forEach(function (k) { if (k !== "id") put("S|" + s.id + "|" + k, s[k]); });
    });
    (st.campaigns || []).forEach(function (c) { put("C|" + c.id, c); });
    (st.customCreatures || []).forEach(function (c) { put("K|" + c.id, c); });
    (st.players || []).forEach(function (c) { put("P|" + c.id, c); });
    Object.keys(st.treasureTags || {}).forEach(function (id) { put("T|" + id, st.treasureTags[id]); });
    Object.keys(st.conferidos || {}).forEach(function (id) { put("F|" + id, st.conferidos[id]); });
    put("N|", st.notas || "");
    return out;
  }

  function hashes(st) {
    var f = flatten(st), out = {};
    Object.keys(f).forEach(function (p) { out[p] = hash(f[p]); });
    return out;
  }

  // Mudanças de `st` em relação à base (hashes da última sincronização).
  function diff(base, st) {
    var cur = flatten(st), ch = {};
    Object.keys(cur).forEach(function (p) {
      if (base[p] !== hash(cur[p])) ch[p] = { b: base[p] || null, v: cur[p] };
    });
    Object.keys(base).forEach(function (p) { if (!(p in cur)) ch[p] = { b: base[p], v: null }; });
    return ch;
  }

  var CONTENT = { roteiro: 1, encontros: 1, imagens: 1 };

  // Reaplica `ch` em `st` (muda o próprio objeto). Se os dois lados mexeram
  // no mesmo conteúdo de uma sessão, a versão deste aparelho vira uma cópia.
  function apply(st, ch, newId) {
    var now = hashes(st), applied = 0, copies = [];
    var bySession = {};
    ["sessions", "campaigns", "customCreatures", "players"].forEach(function (k) { if (!Array.isArray(st[k])) st[k] = []; });
    ["treasureTags", "conferidos"].forEach(function (k) { if (!st[k]) st[k] = {}; });

    Object.keys(ch).forEach(function (p) {
      var c = ch[p], kind = p.charAt(0), id = p.slice(2);
      if (kind === "S") {
        var cut = id.lastIndexOf("|"), sid = id.slice(0, cut);
        (bySession[sid] = bySession[sid] || {})[id.slice(cut + 1)] = c;
        return;
      }
      var same = c.v === null ? !(p in now) : now[p] === hash(c.v);
      if (same) return;
      var untouched = (now[p] || null) === c.b;
      if (c.v === null && !untouched) return; // apagado aqui, mudado lá: fica o de lá
      var val = c.v === null ? null : JSON.parse(c.v);
      if (kind === "N") {
        st.notas = untouched ? val : (st.notas ? st.notas + "\n\n— anotações não sincronizadas —\n" : "") + val;
      } else if (kind === "T" || kind === "F") {
        var map = kind === "T" ? st.treasureTags : st.conferidos;
        if (val === null) delete map[id]; else map[id] = val;
      } else {
        var list = kind === "C" ? st.campaigns : kind === "P" ? st.players : st.customCreatures;
        var i = list.findIndex(function (x) { return x.id === id; });
        if (val === null) { if (i !== -1) list.splice(i, 1); }
        else if (i === -1) list.push(val); else list[i] = val;
      }
      applied++;
    });

    Object.keys(bySession).forEach(function (sid) {
      var f = bySession[sid], keys = Object.keys(f);
      var s = st.sessions.find(function (x) { return x.id === sid; });
      function remote(k) { return now["S|" + sid + "|" + k] || null; }
      function set(target, k) { if (f[k].v === null) delete target[k]; else target[k] = JSON.parse(f[k].v); }

      if (f.titulo && f.titulo.v === null) { // sessão apagada aqui
        if (!s) return;
        var intact = Object.keys(s).every(function (k) { return k === "id" || (f[k] && f[k].b === remote(k)); });
        if (intact) { st.sessions = st.sessions.filter(function (x) { return x !== s; }); applied++; }
        return;
      }
      if (!s) { // nova aqui, ou apagada no outro aparelho enquanto era editada
        s = { id: sid, titulo: "Sessão recuperada", data: "", status: "planejada", roteiro: "", encontros: [], imagens: [], criadoEm: Date.now() };
        keys.forEach(function (k) { set(s, k); });
        st.sessions.push(s);
        applied++;
        return;
      }
      var pend = keys.filter(function (k) { return f[k].v === null ? remote(k) !== null : remote(k) !== hash(f[k].v); });
      if (!pend.length) return;
      var clash = pend.some(function (k) { return CONTENT[k] && remote(k) !== f[k].b; });
      if (clash) {
        var copy = JSON.parse(JSON.stringify(s));
        keys.forEach(function (k) { set(copy, k); });
        copy.id = newId();
        copy.titulo = (copy.titulo || "Sessão sem título") + " (versão não sincronizada)";
        if (typeof copy.ordem === "number") copy.ordem += 0.5;
        st.sessions.push(copy);
        copies.push(copy.titulo);
      }
      pend.forEach(function (k) {
        if (clash && (CONTENT[k] || k === "titulo") && remote(k) !== f[k].b) return;
        set(s, k);
      });
      applied++;
    });
    return { applied: applied, copies: copies };
  }

  return { hash: hash, flatten: flatten, hashes: hashes, diff: diff, apply: apply };
})();
if (typeof module !== "undefined") module.exports = MestreSync;
