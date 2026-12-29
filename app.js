(function () {
  "use strict";

  // Captured once at load (document.currentScript só existe na execução
  // síncrona). Only meaningful in the single-file Artifact build.
  var SCRIPT_TEXT = document.currentScript ? document.currentScript.textContent : "";
  var appStyleEl = document.getElementById("appStyle");
  var STYLE_TEXT = appStyleEl ? appStyleEl.textContent : "";

  // O estado sincronizado vem de dois lugares: o <script id="planStateData">
  // embutido na página e o arquivo estado.json publicado ao lado dela.
  // Salvar grava só o estado.json, que não recarrega a página de quem salvou;
  // vale o mais recente dos dois (savedAt).
  function readEmbeddedState() {
    var tag = document.getElementById("planStateData");
    if (!tag) return null;
    try { return JSON.parse(tag.textContent); } catch (e) { return null; }
  }
  var embeddedState = readEmbeddedState();
  var booted = false;
  // Não deu para ler a versão mais nova: a página abre com os dados
  // embutidos (que podem estar velhos), mas não publica nada por cima.
  var loadTrouble = false;
  function boot(fileState, combatState) {
    if (booted) return;
    booted = true;
    var pick = embeddedState;
    if (fileState && (!pick || (fileState.savedAt || 0) >= (pick.savedAt || 0))) pick = fileState;
    var holder = document.getElementById("planBody");
    if (holder) holder.innerHTML = "";
    main(pick, combatState);
  }
  // Resolve null se o arquivo não existe; rejeita se não deu para saber.
  function loadJson(name, tries) {
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
    return fetch(name, { cache: "no-store", signal: ctl ? ctl.signal : undefined }).then(function (res) {
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("http " + res.status);
      return res.json();
    }).then(function (j) { clearTimeout(timer); return j; }, function (err) {
      clearTimeout(timer);
      if (tries > 1) return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return loadJson(name, tries - 1); });
      throw err;
    });
  }
  boot(null, null);

  function main(SYNCED_STATE, COMBAT_FILE) {

  var creatures = (typeof CREATURES !== "undefined" ? CREATURES : []).slice();

  // ---------- safe storage ----------
  var storage = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    remove: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  // ---------- edições deste aparelho que ainda não sincronizaram ----------
  // Tudo que muda vai logo para o localStorage ("mesa-pending"). Se a página
  // recarregar antes de publicar (outro aparelho salvou, aba fechada, sem
  // internet), as mudanças são reaplicadas por cima dos dados mais novos.
  var syncBase = MestreSync.hashes(SYNCED_STATE);
  var recovered = null;
  (function applyPendingEdits() {
    var raw = SYNCED_STATE ? storage.get("mesa-pending") : null;
    if (!raw) return;
    try {
      var res = MestreSync.apply(SYNCED_STATE, JSON.parse(raw).ch, function () { return uid("sess"); });
      if (res.applied) recovered = res; else storage.remove("mesa-pending");
    } catch (e) {}
  })();
  var pendingTimer = null;
  function writePending() {
    clearTimeout(pendingTimer);
    savePlanUi();
    if (!SYNCED_STATE) { if (planDirty) savePlanLocalFallback(); return; }
    var ch = MestreSync.diff(syncBase, syncedStateSnapshot(planState));
    if (!Object.keys(ch).length) { storage.remove("mesa-pending"); return; }
    if (storage.set("mesa-pending", JSON.stringify({ at: Date.now(), ch: ch }))) return;
    // Não coube: guarda pelo menos os textos, sem as imagens.
    Object.keys(ch).forEach(function (p) { if (/\|imagens$/.test(p)) delete ch[p]; });
    storage.set("mesa-pending", JSON.stringify({ at: Date.now(), ch: ch }));
  }
  function writePendingSoon() {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(writePending, 300);
  }

  // Custom creatures (GM-authored monsters) live in the exact same shape as
  // the official ones and get merged straight into `creatures` — from here
  // on they're just bestiary entries: filterable, searchable, pickable in
  // Encontro/Planejamento, exportable to Iniciativa with a full ficha.
  var srdOriginals = {}; // id -> ficha original do SRD, para as editadas
  (function loadCustomCreatures() {
    var list = null;
    if (SYNCED_STATE && Array.isArray(SYNCED_STATE.customCreatures)) {
      list = SYNCED_STATE.customCreatures;
    } else {
      var local = storage.get("mesa-custom-creatures");
      if (local) { try { list = JSON.parse(local); } catch (e) {} }
    }
    // Cada entrada é uma criatura personalizada ou uma ficha do SRD editada
    // (`editado: true`, mesmo id da original) que substitui a do SRD.
    if (Array.isArray(list)) list.forEach(function (c) {
      var idx = c.editado ? creatures.findIndex(function (x) { return x.id === c.id; }) : -1;
      if (idx !== -1) { srdOriginals[c.id] = creatures[idx]; creatures[idx] = c; }
      else { c.custom = true; c.editado = false; creatures.push(c); }
    });
  })();

  // Tema de tesouro de cada criatura: marcado à mão na ficha, sincronizado
  // junto com o Planejamento.
  var TREASURE_THEMES = {
    arcano: { nome: "Arcano", forma: "gemas" },
    belico: { nome: "Bélico", forma: "moedas e barras de comércio" },
    utensilios: { nome: "Utilitário", forma: "moedas, barras de comércio e bens" },
    reliquias: { nome: "Religioso", forma: "objetos de arte" }
  };
  // Linha "Tesouro" do SRD 5.2.1. Vale o que foi marcado na ficha
  // pelo site (treasureTags, sincronizado); sem isso, a propriedade
  // "tesouro" da criatura em data/monsters.js, que aceita a chave ou o nome
  // em português: nenhum, individual, qualquer, arcano, bélico, utilitário,
  // religioso. Vazio = não informado.
  var TREASURE_ALIASES = {
    nenhum: "nenhum", individual: "individual", qualquer: "qualquer",
    arcano: "arcano", arcanos: "arcano", belico: "belico", belicos: "belico",
    utilitario: "utensilios", utilitarios: "utensilios", utensilios: "utensilios",
    religioso: "reliquias", religiosos: "reliquias", reliquias: "reliquias"
  };
  var TREASURE_ORDER = ["nenhum", "individual", "qualquer", "arcano", "belico", "utensilios", "reliquias"];
  // Uma criatura pode ter mais de um tipo ("Bélico, Individual"): devolve a
  // lista, na ordem de TREASURE_ORDER. Ao rolar, um deles é sorteado.
  function treasureList(id) {
    var raw = treasureTags[id];
    if (!raw) {
      var c = creatures.find(function (x) { return x.id === id; });
      raw = c && c.tesouro ? c.tesouro : "";
    }
    var found = {};
    String(raw).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s*(?:[,;\/+]|\bou\b|\be\b)\s*/).forEach(function (part) {
      var key = TREASURE_ALIASES[part.trim()];
      if (key) found[key] = true;
    });
    return TREASURE_ORDER.filter(function (k) { return found[k]; });
  }
  function treasureLabel(list, joiner) {
    if (!list.length) return "";
    if (list.length === 1 && list[0] === "nenhum") return "Sem tesouro";
    var names = list.map(themeName);
    return names.length > 1 ? names.slice(0, -1).join(", ") + (joiner || " ou ") + names[names.length - 1] : names[0];
  }
  var treasureTags = {};
  (function loadTreasureTags() {
    if (SYNCED_STATE && SYNCED_STATE.treasureTags) treasureTags = SYNCED_STATE.treasureTags;
    else {
      var local = storage.get("mesa-treasure-tags");
      if (local) { try { treasureTags = JSON.parse(local) || {}; } catch (e) {} }
    }
  })();
  // Fichas já conferidas com o livro: id -> data (AAAA-MM-DD). Sincroniza
  // junto com o Planejamento, igual aos temas de tesouro.
  var conferidos = {};
  (function loadConferidos() {
    if (SYNCED_STATE && SYNCED_STATE.conferidos) conferidos = SYNCED_STATE.conferidos;
    else {
      var local = storage.get("mesa-conferidos");
      if (local) { try { conferidos = JSON.parse(local) || {}; } catch (e) {} }
    }
  })();
  // Tema de tesouro ou "conferido" mudou na ficha: sincroniza ao fechar.
  var treasureTagsDirty = false;

  function getCustomCreatures() { return creatures.filter(function (c) { return c.custom || c.editado; }); }
  function saveCustomCreaturesLocalFallback() { storage.set("mesa-custom-creatures", JSON.stringify(getCustomCreatures())); }

  // ---------- derived data ----------
  var ndValues = Array.from(new Set(creatures.map(function (c) { return c.ndValue; })))
    .sort(function (a, b) { return a - b; });
  var ndLabels = {};
  creatures.forEach(function (c) { ndLabels[c.ndValue] = c.nd; });
  var groups = Array.from(new Set(creatures.map(function (c) { return c.grupo; })))
    .sort(function (a, b) { return a.localeCompare(b, "pt-BR"); });

  function ndTier(ndValue) {
    if (ndValue <= 1) return { cls: "trivial", css: "--nd-trivial" };
    if (ndValue <= 4) return { cls: "low", css: "--nd-low" };
    if (ndValue <= 10) return { cls: "mid", css: "--nd-mid" };
    if (ndValue <= 16) return { cls: "high", css: "--nd-high" };
    return { cls: "extreme", css: "--nd-extreme" };
  }

  function formatND(nd) {
    if (nd === 0.125) return "1/8";
    if (nd === 0.25) return "1/4";
    if (nd === 0.5) return "1/2";
    return String(nd);
  }

  // XP por Nível de Desafio (SRD 5.2.1). ND 0 vale 10 XP
  // (0 se a criatura não tem ataques efetivos — aí é só editar na lista).
  var XP_BY_CR = {
    0: 10, 0.125: 25, 0.25: 50, 0.5: 100, 1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800,
    6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900, 11: 7200, 12: 8400, 13: 10000,
    14: 11500, 15: 13000, 16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000,
    21: 33000, 22: 41000, 23: 50000, 24: 62000, 25: 75000, 26: 90000, 27: 105000,
    28: 120000, 29: 135000, 30: 155000
  };
  function xpForCr(cr) { return XP_BY_CR[cr] != null ? XP_BY_CR[cr] : 0; }

  function abilityMod(score) { return Math.floor((score - 10) / 2); }
  function signedStr(n) { return (n >= 0 ? "+" : "") + n; }

  function fmtInt(n) { return Math.round(n).toLocaleString("pt-BR"); }
  function uid(prefix) { return prefix + "_" + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (m) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m];
    });
  }

  // Sandboxed artifact previews can block window.confirm()/alert(), which
  // makes a guard clause like `if (!confirm(...)) return;` silently no-op.
  // These two helpers give the same "are you sure?" / "fix this" UX inline,
  // with no native dialog involved.
  function flashInvalid(fieldEl) {
    fieldEl.classList.add("field-invalid");
    fieldEl.focus();
    setTimeout(function () { fieldEl.classList.remove("field-invalid"); }, 1200);
  }

  var toastStack = document.getElementById("toastStack");
  // `action` opcional: {label, run} vira um botão no aviso (ex.: Desfazer).
  // Mensagem repetida enquanto a anterior está na tela só soma ×2, ×3…
  function showToast(message, action) {
    if (!toastStack) return;
    var same = Array.prototype.find.call(toastStack.children, function (n) { return n.getAttribute("data-msg") === message && !n.classList.contains("hide"); });
    var count = 1;
    if (same) { count = parseInt(same.getAttribute("data-count"), 10) + 1; same.remove(); }
    var t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("data-msg", message);
    t.setAttribute("data-count", String(count));
    var span = document.createElement("span");
    span.textContent = message + (count > 1 ? " ×" + count : "");
    t.appendChild(span);
    function hide() {
      t.classList.remove("show");
      t.classList.add("hide");
      setTimeout(function () { t.remove(); }, 250);
    }
    if (action) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = action.label;
      b.addEventListener("click", function () { hide(); action.run(); });
      t.appendChild(b);
    }
    toastStack.appendChild(t);
    requestAnimationFrame(function () { t.classList.add("show"); });
    setTimeout(hide, action ? 7000 : 2600);
  }

  function armConfirm(btn, confirmLabel, action) {
    var originalLabel = btn.textContent;
    var armed = false;
    var timer = null;
    function reset() {
      armed = false;
      clearTimeout(timer);
      btn.textContent = originalLabel;
      btn.classList.remove("btn-armed");
    }
    btn.addEventListener("click", function () {
      if (!armed) {
        armed = true;
        btn.textContent = confirmLabel;
        btn.classList.add("btn-armed");
        timer = setTimeout(reset, 3000);
      } else {
        reset();
        action();
      }
    });
  }

  // Same two-click "are you sure" as armConfirm, but for tiny icon-only
  // buttons (a lone × ) where swapping in confirmLabel text would break
  // the layout — only the visual "armed" state changes, not the label.
  function armIconConfirm(btn, action) {
    var armed = false;
    var timer = null;
    function reset() { armed = false; clearTimeout(timer); btn.classList.remove("btn-armed"); }
    btn.addEventListener("click", function () {
      if (!armed) {
        armed = true;
        btn.classList.add("btn-armed");
        btn.title = "Clique de novo para confirmar";
        timer = setTimeout(reset, 3000);
      } else {
        reset();
        action();
      }
    });
  }

  // =====================================================================
  // BESTIÁRIO (filter / grid / detail)
  // =====================================================================
  var state = {
    q: "",
    ndMinIdx: 0,
    ndMaxIdx: ndValues.length - 1,
    activeGroups: new Set(),
    checked: "all",
    sort: "nd-asc"
  };

  var el = {
    grid: document.getElementById("grid"),
    empty: document.getElementById("emptyState"),
    count: document.getElementById("countPill"),
    search: document.getElementById("searchInput"),
    ndMin: document.getElementById("ndMin"),
    ndMax: document.getElementById("ndMax"),
    ndReadout: document.getElementById("ndReadout"),
    trackFill: document.getElementById("trackFill"),
    chipRow: document.getElementById("chipRow"),
    sort: document.getElementById("sortSelect"),
    clearBtn: document.getElementById("clearBtn"),
    modalOverlay: document.getElementById("modalOverlay"),
    modalBody: document.getElementById("modalBody"),
    modalClose: document.getElementById("modalClose"),
    themeBtn: document.getElementById("themeBtn"),
    searchRow: document.getElementById("searchRow"),
    createCreatureBtn: document.getElementById("createCreatureBtn")
  };

  function renderChipRow() {
    el.chipRow.innerHTML = "";
    groups.forEach(function (g) {
      var btn = document.createElement("button");
      btn.className = "chip";
      btn.type = "button";
      btn.textContent = g;
      btn.setAttribute("aria-pressed", state.activeGroups.has(g) ? "true" : "false");
      btn.addEventListener("click", function () {
        if (state.activeGroups.has(g)) {
          state.activeGroups.delete(g);
          btn.setAttribute("aria-pressed", "false");
        } else {
          state.activeGroups.add(g);
          btn.setAttribute("aria-pressed", "true");
        }
        render();
      });
      el.chipRow.appendChild(btn);
    });
  }
  renderChipRow();

  // A custom creature can introduce a region/group that isn't among the
  // official ones yet — add it to the filter chips on the spot instead of
  // making it unfindable until a full page reload.
  function ensureGroupChip(grupo) {
    if (!grupo || groups.indexOf(grupo) !== -1) return;
    groups.push(grupo);
    groups.sort(function (a, b) { return a.localeCompare(b, "pt-BR"); });
    renderChipRow();
  }

  el.ndMin.min = 0; el.ndMin.max = ndValues.length - 1; el.ndMin.value = 0;
  el.ndMax.min = 0; el.ndMax.max = ndValues.length - 1; el.ndMax.value = ndValues.length - 1;

  function fmtNdIdx(idx) { return "ND " + ndLabels[ndValues[idx]]; }

  function updateNdUI() {
    var minIdx = Math.min(state.ndMinIdx, state.ndMaxIdx);
    var maxIdx = Math.max(state.ndMinIdx, state.ndMaxIdx);
    var span = ndValues.length - 1 || 1;
    el.trackFill.style.left = (minIdx / span) * 100 + "%";
    el.trackFill.style.right = (100 - (maxIdx / span) * 100) + "%";
    el.ndReadout.innerHTML = "<span>" + fmtNdIdx(minIdx) + "</span><b>–</b><span>" + fmtNdIdx(maxIdx) + "</span>";
  }

  el.ndMin.addEventListener("input", function () { state.ndMinIdx = parseInt(el.ndMin.value, 10); updateNdUI(); render(); });
  el.ndMax.addEventListener("input", function () { state.ndMaxIdx = parseInt(el.ndMax.value, 10); updateNdUI(); render(); });

  var searchDebounce;
  el.search.addEventListener("input", function () {
    clearTimeout(searchDebounce);
    var val = el.search.value;
    searchDebounce = setTimeout(function () { state.q = val.trim().toLowerCase(); render(); }, 120);
  });

  el.sort.addEventListener("change", function () { state.sort = el.sort.value; render(); });
  var checkedFilterEl = document.getElementById("checkedFilter");
  checkedFilterEl.addEventListener("change", function () { state.checked = checkedFilterEl.value; render(); });

  el.clearBtn.addEventListener("click", function () {
    state.q = ""; el.search.value = "";
    state.ndMinIdx = 0; state.ndMaxIdx = ndValues.length - 1;
    el.ndMin.value = 0; el.ndMax.value = ndValues.length - 1;
    state.activeGroups.clear();
    Array.prototype.forEach.call(el.chipRow.children, function (c) { c.setAttribute("aria-pressed", "false"); });
    state.sort = "nd-asc"; el.sort.value = "nd-asc";
    state.checked = "all"; checkedFilterEl.value = "all";
    updateNdUI(); render();
  });

  if (el.createCreatureBtn) el.createCreatureBtn.addEventListener("click", function () { openCreatureForm(null); });

  // Busca sem acento, por palavras, aceitando outros nomes em português
  // (data/nomes-pt.js) e o nome original em inglês.
  function searchFold(txt) { return foldText(txt).replace(/[-’'(),]/g, " "); }
  var hayCache = {};
  function creatureHay(c) {
    var key = c.id + "|" + c.nome + "|" + c.tipo + "|" + c.grupo;
    if (hayCache[key]) return hayCache[key];
    var extra = "";
    if (!c.custom) {
      extra = c.id;
      if (typeof NOMES_PT !== "undefined") {
        if (NOMES_PT_FRASES[c.id]) extra += " " + NOMES_PT_FRASES[c.id];
        c.id.split("-").forEach(function (w) { if (Object.prototype.hasOwnProperty.call(NOMES_PT, w)) extra += " " + NOMES_PT[w]; });
      }
    }
    return (hayCache[key] = { name: searchFold(c.nome), all: " " + searchFold([c.nome, c.tipo, c.grupo, extra].join(" ")) });
  }
  function matchesQuery(c, q) {
    var hay = creatureHay(c);
    return searchFold(q).split(/\s+/).filter(Boolean).every(function (w) {
      return hay.all.indexOf(" " + w) !== -1 || hay.name.indexOf(w) !== -1;
    });
  }
  var srdIds = {};
  if (typeof SRD_IDS !== "undefined") SRD_IDS.split(" ").forEach(function (id) { srdIds[id] = true; });

  function matches(c) {
    var minIdx = Math.min(state.ndMinIdx, state.ndMaxIdx);
    var maxIdx = Math.max(state.ndMinIdx, state.ndMaxIdx);
    if (!(c.ndValue >= ndValues[minIdx] && c.ndValue <= ndValues[maxIdx])) return false;
    if (state.activeGroups.size && !state.activeGroups.has(c.grupo)) return false;
    if (state.checked === "yes" && !conferidos[c.id]) return false;
    if (state.checked === "no" && conferidos[c.id]) return false;
    if (state.q && !matchesQuery(c, state.q)) return false;
    return true;
  }

  function sortFn(a, b) {
    switch (state.sort) {
      case "nd-desc": return b.ndValue - a.ndValue || a.nome.localeCompare(b.nome, "pt-BR");
      case "name-asc": return a.nome.localeCompare(b.nome, "pt-BR");
      case "name-desc": return b.nome.localeCompare(a.nome, "pt-BR");
      default: return a.ndValue - b.ndValue || a.nome.localeCompare(b.nome, "pt-BR");
    }
  }

  // Filtros do bestiário sobrevivem a recarregar a página (ex.: outro
  // aparelho salvou e esta aba recarregou).
  var bestiaryUIRestored = false;
  function saveBestiaryUI() {
    if (!bestiaryUIRestored) return;
    storage.set("mesa-bestiary-ui", JSON.stringify({
      q: el.search.value, ndMin: ndValues[state.ndMinIdx], ndMax: ndValues[state.ndMaxIdx],
      groups: Array.from(state.activeGroups), sort: state.sort, checked: state.checked
    }));
  }
  function restoreBestiaryUI() {
    bestiaryUIRestored = true;
    var raw = storage.get("mesa-bestiary-ui");
    if (!raw) return;
    try {
      var u = JSON.parse(raw);
      el.search.value = u.q || ""; state.q = (u.q || "").trim().toLowerCase();
      var a = ndValues.indexOf(u.ndMin), b = ndValues.indexOf(u.ndMax);
      if (a !== -1) { state.ndMinIdx = a; el.ndMin.value = a; }
      if (b !== -1) { state.ndMaxIdx = b; el.ndMax.value = b; }
      (u.groups || []).forEach(function (g) { if (groups.indexOf(g) !== -1) state.activeGroups.add(g); });
      renderChipRow();
      if (u.sort) { state.sort = u.sort; el.sort.value = u.sort; }
      if (u.checked) { state.checked = u.checked; checkedFilterEl.value = u.checked; }
    } catch (e) {}
  }
  var scrollSaveTimer = null;
  window.addEventListener("scroll", function () {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = setTimeout(function () {
      if (tabs.bestiario.view.classList.contains("active")) storage.set("mesa-bestiary-scroll", String(window.scrollY));
    }, 200);
  }, { passive: true });
  function restoreBestiaryScroll() {
    if (!tabs.bestiario.view.classList.contains("active")) return;
    var y = parseInt(storage.get("mesa-bestiary-scroll"), 10);
    if (y > 0) requestAnimationFrame(function () { window.scrollTo(0, y); });
  }

  function render() {
    saveBestiaryUI();
    var list = creatures.filter(matches).sort(sortFn);
    el.grid.innerHTML = "";
    var nChecked = creatures.filter(function (c) { return conferidos[c.id]; }).length;
    el.count.innerHTML = "<strong>" + list.length + "</strong> de " + creatures.length + " criaturas · " + nChecked + (nChecked === 1 ? " conferida" : " conferidas");
    if (!list.length) { el.empty.hidden = false; return; }
    el.empty.hidden = true;
    var frag = document.createDocumentFragment();
    list.forEach(function (c) { frag.appendChild(buildCard(c)); });
    el.grid.appendChild(frag);
  }

  function onAddToCombatClicked(c, n) {
    n = Math.min(30, Math.max(1, n || 1));
    addMonsterFromBestiary(c, n);
    showToast((n > 1 ? n + "× " : "") + c.nome + " na Iniciativa", { label: "Desfazer", run: undoThis() });
  }

  function buildCard(c) {
    var tier = ndTier(c.ndValue);
    var card = document.createElement("div");
    card.className = "card";
    card.style.setProperty("--nd-color", "var(" + tier.css + ")");

    var top = document.createElement("div");
    top.className = "card-top";
    var name = document.createElement("button");
    name.type = "button";
    name.setAttribute("aria-haspopup", "dialog");
    name.className = "card-name";
    name.textContent = c.nome;
    var badge = document.createElement("span");
    badge.className = "nd-badge";
    badge.style.setProperty("--nd-color", "var(" + tier.css + ")");
    badge.textContent = "ND " + c.nd;
    top.appendChild(name);
    top.appendChild(badge);

    var type = document.createElement("div");
    type.className = "card-type";
    type.textContent = c.tipo;

    var desc = document.createElement("div");
    desc.className = "card-stats";
    desc.innerHTML = "<span>CA <b>" + escapeHtml(c.ca != null ? c.ca : "—") + "</b></span>" +
      "<span>PV <b>" + escapeHtml(c.pv != null ? c.pv : "—") + "</b></span>" +
      "<span><b>" + fmtInt(c.xp || 0) + "</b> XP</span>";

    var tags = document.createElement("div");
    tags.className = "card-tags";
    var groupTag = document.createElement("span");
    groupTag.className = "tag";
    groupTag.textContent = c.grupo;
    tags.appendChild(groupTag);
    var tList = treasureList(c.id);
    if (tList.length) {
      var treasureTagEl = document.createElement("span");
      treasureTagEl.className = "tag treasure-tag";
      treasureTagEl.textContent = tList.length === 1 && tList[0] === "nenhum" ? "Sem tesouro" : "Tesouro: " + treasureLabel(tList);
      tags.appendChild(treasureTagEl);
    }
    if (conferidos[c.id]) {
      var checkedTag = document.createElement("span");
      checkedTag.className = "tag checked-tag";
      checkedTag.textContent = "✓ Conferido";
      tags.appendChild(checkedTag);
    }
    if (c.editado) {
      var editedTag = document.createElement("span");
      editedTag.className = "tag custom-tag";
      editedTag.textContent = "Editada";
      tags.appendChild(editedTag);
    }
    if (c.custom) {
      var customTag = document.createElement("span");
      customTag.className = "tag custom-tag";
      customTag.textContent = "Personalizada";
      tags.appendChild(customTag);
    }

    var addBox = document.createElement("span");
    addBox.className = "card-add";
    addBox.addEventListener("click", function (e) { e.stopPropagation(); });
    var qtyIn = document.createElement("input");
    qtyIn.type = "number"; qtyIn.min = "1"; qtyIn.max = "30"; qtyIn.value = "1";
    qtyIn.className = "add-qty";
    qtyIn.title = "Quantos adicionar";
    qtyIn.setAttribute("aria-label", "Quantos " + c.nome + " adicionar");
    qtyIn.addEventListener("focus", function () { qtyIn.select(); });
    var addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "add-combat-btn";
    addBtn.title = "Adicionar à Iniciativa";
    addBtn.setAttribute("aria-label", "Adicionar " + c.nome + " à Iniciativa");
    addBtn.innerHTML = "&#9876;";
    function addNow() {
      onAddToCombatClicked(c, parseInt(qtyIn.value, 10));
      qtyIn.value = "1";
      addBtn.classList.add("added");
      setTimeout(function () { addBtn.classList.remove("added"); }, 500);
    }
    addBtn.addEventListener("click", addNow);
    qtyIn.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addNow(); } });
    addBox.appendChild(qtyIn);
    addBox.appendChild(addBtn);
    tags.appendChild(addBox);

    card.appendChild(top);
    card.appendChild(type);
    card.appendChild(desc);
    card.appendChild(tags);

    card.addEventListener("click", function () { openDetail(c); });
    return card;
  }

  // ---------- detail modal ----------
  var lastFocused = null;

  function statRow(label, value) {
    if (!value) return "";
    return '<div class="stat-row"><span class="label">' + label + '</span>' + value + "</div>";
  }

  // Ficha no formato de bloco de estatísticas 2024 — compartilhada entre o
  // modal do Bestiário e a consulta rápida 📖 da Iniciativa.
  var ATTR_KEYS = ["for", "des", "con", "int", "sab", "car"];
  var ATTR_LABELS = { for: "For", des: "Des", con: "Con", int: "Int", sab: "Sab", car: "Car" };

  function featureListHtml(title, list, intro) {
    if (!list || !list.length) return "";
    return '<div class="section-label">' + title + '</div>' +
      (intro ? '<p class="pe-hint" style="margin-top:0;">' + escapeHtml(intro) + '</p>' : '') +
      '<div class="powers">' + list.map(function (p) {
        return '<div class="power"><span class="p-name">' + escapeHtml(p.nome) +
          (p.uso ? ' (' + escapeHtml(p.uso) + ')' : '') + '.</span> <span class="p-text">' + escapeHtml(p.texto || "") + '</span></div>';
      }).join("") + '</div>';
  }

  function buildStatBlockHtml(c, opts) {
    opts = opts || {};
    var tier = ndTier(c.ndValue);
    var html = "";

    html += '<div class="stat-head">';
    html += '<div><h3>' + escapeHtml(c.nome) + '</h3><div class="type-line">' + escapeHtml(c.tipo || "") + '</div></div>';
    html += '<span class="nd-badge" style="--nd-color:var(' + tier.css + ')">ND ' + escapeHtml(c.nd) + '</span>';
    html += '</div>';

    if (!opts.skipDescription && c.descricao) html += '<p class="flavor">' + escapeHtml(c.descricao) + '</p>';

    var rows = "";
    rows += statRow("CA", escapeHtml(c.ca != null ? c.ca : "—") + (c.caNota ? ' <span class="muted">(' + escapeHtml(c.caNota) + ')</span>' : "") +
      '<span class="label" style="margin-left:14px;">Iniciativa</span>' + signedStr(c.iniciativa || 0));
    rows += statRow("PV", escapeHtml(c.pv != null ? c.pv : "—") + (c.pvDados ? ' <span class="muted">(' + escapeHtml(c.pvDados) + ')</span>' : ""));
    rows += statRow("Deslocamento", escapeHtml(c.deslocamento || "—"));
    html += '<div class="stat-rows">' + rows + '</div>';

    html += '<div class="attr-grid">' + ATTR_KEYS.map(function (k) {
      var v = c.atributos ? c.atributos[k] : null;
      var score = typeof v === "number" ? v : null;
      return '<div class="attr"><div class="k">' + ATTR_LABELS[k] + '</div><div class="v">' + (score != null ? score : "—") + '</div>' +
        '<div class="m">' + (score != null ? signedStr(abilityMod(score)) : "") + '</div></div>';
    }).join("") + '</div>';

    var extra = "";
    if (c.salvaguardas) extra += statRow("Salvaguardas", escapeHtml(c.salvaguardas));
    if (c.pericias) extra += statRow("Perícias", escapeHtml(c.pericias));
    if (c.vulnerabilidades) extra += statRow("Vulnerabilidades", escapeHtml(c.vulnerabilidades));
    if (c.resistencias) extra += statRow("Resistências", escapeHtml(c.resistencias));
    if (c.imunidades || c.imunCondicoes) extra += statRow("Imunidades", escapeHtml([c.imunidades, c.imunCondicoes].filter(Boolean).join("; ")));
    if (c.equipamento) extra += statRow("Equipamento", escapeHtml(c.equipamento));
    if (c.sentidos) extra += statRow("Sentidos", escapeHtml(c.sentidos));
    extra += statRow("Idiomas", escapeHtml(c.idiomas || "Nenhum"));
    extra += statRow("ND", escapeHtml(c.nd) + ' <span class="muted">(XP ' + fmtInt(c.xp || 0) +
      (c.xpCovil ? ', ou ' + fmtInt(c.xpCovil) + ' no covil' : '') + (c.bp ? '; BP +' + c.bp : '') + ')</span>');
    html += '<div class="stat-rows">' + extra + '</div>';

    html += featureListHtml("Traços", c.tracos);
    html += featureListHtml("Ações", c.acoes);
    html += featureListHtml("Ações Bônus", c.acoesBonus);
    html += featureListHtml("Reações", c.reacoes);
    html += featureListHtml("Ações Lendárias", c.lendarias);

    html += '<div class="foot-tags"><span class="tag">' + escapeHtml(c.grupo) + '</span>' +
      (c.custom ? '<span class="tag custom-tag">Personalizada</span>' : srdIds[c.id] ? '<span class="tag">SRD 5.2.1</span>' : '') +
      (c.editado ? '<span class="tag custom-tag">Editada</span>' : '') + '</div>';
    return html;
  }

  function openDetail(c) {
    var html = '<div class="detail-actions"><input type="number" class="add-qty" id="detailQty" min="1" max="30" value="1" aria-label="Quantos adicionar" title="Quantos adicionar">' +
      '<button type="button" class="modal-add-combat" data-add-id="' + c.id + '">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>' +
      'Adicionar à Iniciativa</button>';
    html += '<button type="button" class="btn-ghost" id="detailEditBtn">✎ Editar</button>';
    if (!c.custom) html += '<button type="button" class="btn-ghost" id="detailCopyBtn" title="Cria uma criatura nova a partir desta ficha, sem mexer na original">⧉ Copiar como nova</button>';
    html += '</div>' + buildStatBlockHtml(c);
    html += '<div class="section-label">Controle do Mestre</div>';
    var tSel = treasureList(c.id);
    html += '<div class="rw-tag-row"><span class="rw-tag-label" id="detailTreasureLabel">Tesouro</span>' +
      '<div class="chip-row" id="detailTreasure" role="group" aria-labelledby="detailTreasureLabel">' +
      [["nenhum", "Nenhum"], ["individual", "Individual"], ["qualquer", "Qualquer"], ["arcano", "Arcano"], ["belico", "Bélico"], ["utensilios", "Utilitário"], ["reliquias", "Religioso"]].map(function (o) {
        return '<button type="button" class="chip" data-treasure="' + o[0] + '" aria-pressed="' + (tSel.indexOf(o[0]) !== -1 ? "true" : "false") + '">' + o[1] + '</button>';
      }).join("") + '</div>' +
      '<span class="muted">Que tipo de tesouro ela guarda. Pode marcar mais de um: ao rolar o tesouro, o site sorteia um deles. Nenhum marcado = não informado.</span></div>';
    var conf = conferidos[c.id];
    html += '<label class="checked-row' + (conf ? ' is-checked' : '') + '" for="detailChecked">' +
      '<input type="checkbox" id="detailChecked"' + (conf ? ' checked' : '') + '>' +
      '<span><b>Conferido com o livro</b> <span class="muted" id="detailCheckedNote">' +
      (conf ? 'em ' + escapeHtml(conf.split("-").reverse().join("/")) : 'marque depois de checar (e ajustar, se precisar) no seu livro') +
      '</span></span></label>';

    el.modalBody.innerHTML = html;

    document.getElementById("detailChecked").addEventListener("change", function (e) {
      if (e.target.checked) {
        var d = new Date();
        conferidos[c.id] = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      } else delete conferidos[c.id];
      storage.set("mesa-conferidos", JSON.stringify(conferidos));
      treasureTagsDirty = true; writePendingSoon();
      e.target.closest(".checked-row").classList.toggle("is-checked", !!conferidos[c.id]);
      document.getElementById("detailCheckedNote").textContent = conferidos[c.id]
        ? "em " + conferidos[c.id].split("-").reverse().join("/")
        : "marque depois de checar (e ajustar, se precisar) no seu livro";
      render(); renderEncounter(); if (planState && planState.sessions) renderPlan();
    });

    el.modalBody.querySelectorAll("[data-treasure]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var key = btn.getAttribute("data-treasure");
        var cur = treasureList(c.id);
        var on = cur.indexOf(key) === -1;
        // "Nenhum" não combina com os outros
        if (on) cur = key === "nenhum" ? ["nenhum"] : cur.filter(function (k) { return k !== "nenhum"; }).concat(key);
        else cur = cur.filter(function (k) { return k !== key; });
        cur = TREASURE_ORDER.filter(function (k) { return cur.indexOf(k) !== -1; });
        // Vazio apaga a marcação do site; se o arquivo tiver "tesouro", grava
        // "-" pra continuar vazio de propósito.
        if (cur.length) treasureTags[c.id] = cur.join(",");
        else if (c.tesouro) treasureTags[c.id] = "-";
        else delete treasureTags[c.id];
        storage.set("mesa-treasure-tags", JSON.stringify(treasureTags));
        treasureTagsDirty = true; writePendingSoon();
        el.modalBody.querySelectorAll("[data-treasure]").forEach(function (b2) {
          b2.setAttribute("aria-pressed", cur.indexOf(b2.getAttribute("data-treasure")) !== -1 ? "true" : "false");
        });
        render();
        renderRewards();
        renderEncounter();
        if (planState && planState.sessions) renderPlan();
      });
    });

    var addModalBtn = el.modalBody.querySelector(".modal-add-combat");
    addModalBtn.addEventListener("click", function () {
      onAddToCombatClicked(c, parseInt(document.getElementById("detailQty").value, 10));
      addModalBtn.classList.add("added");
      addModalBtn.lastChild.textContent = " Adicionado!";
      setTimeout(function () {
        addModalBtn.classList.remove("added");
        addModalBtn.lastChild.textContent = " Adicionar à Iniciativa";
      }, 900);
    });

    var editBtn = document.getElementById("detailEditBtn");
    if (editBtn) editBtn.addEventListener("click", function () { openCreatureForm(c); });
    var copyBtn = document.getElementById("detailCopyBtn");
    if (copyBtn) copyBtn.addEventListener("click", function () {
      var copy = JSON.parse(JSON.stringify(c));
      delete copy.id;
      copy.nome = c.nome + " (variante)";
      openCreatureForm(copy, null, true);
    });

    showModalOverlay();
  }

  // Quick reference from a Iniciativa row: same stat block, no flavor text,
  // no "add to combat" (they're already on the table) — so the GM never
  // has to leave the tab mid-fight to look up a save or a power.
  function openCombatStatRef(charId) {
    var ch = initState.characters.find(function (x) { return x.id === charId; });
    var c = ch && ch.creatureId ? creatures.find(function (x) { return x.id === ch.creatureId; }) : null;
    if (!c) return;
    el.modalBody.innerHTML = buildStatBlockHtml(c, { skipDescription: true });
    showModalOverlay();
  }

  // ---------- custom creature editor ----------
  // A custom creature is a plain entry in `creatures` (tagged `custom:
  // true`) with the exact same shape as the SRD ones, so every path
  // that already reads from `creatures` — grid, filters, search, pickers,
  // export-to-Iniciativa, the 📖 quick ref — just works without special-casing.
  var ND_OPTIONS = Object.keys(XP_BY_CR).map(Number).sort(function (a, b) { return a - b; });

  // Traços/ações são editados como texto: um por linha, "Nome: descrição".
  // Um "(Recarga 5–6)" ou "(3/Dia)" logo depois do nome vira o campo `uso`.
  function featuresToText(list) {
    return (list || []).map(function (p) { return p.nome + (p.uso ? " (" + p.uso + ")" : "") + ": " + (p.texto || "").replace(/\n/g, "\n    "); }).join("\n");
  }
  function textToFeatures(text) {
    // Linha com recuo, ou lista de magias ("À vontade: ...", "1/dia cada: ..."),
    // continua o item anterior.
    var linhas = [];
    text.split("\n").forEach(function (bruta) {
      var l = bruta.trim();
      if (!l) return;
      if (linhas.length && (/^\s/.test(bruta) || /^(À vontade|At Will|\d+\/(dia|day))\b[^:]*:/i.test(l))) linhas[linhas.length - 1] += "\n" + l;
      else linhas.push(l);
    });
    return linhas.map(function (line) {
      var idx = line.indexOf(":");
      var nome = idx === -1 ? line : line.slice(0, idx).trim();
      var texto = idx === -1 ? "" : line.slice(idx + 1).trim();
      var entry = { nome: nome, texto: texto };
      var m = nome.match(/^(.*?)\s*\(([^)]*)\)$/);
      if (m) { entry.nome = m[1]; entry.uso = m[2]; }
      return entry;
    });
  }

  function renderCreatureForm(existing, isNew) {
    var c = existing || {};
    var atr = c.atributos || {};

    var ndOptHtml = ND_OPTIONS.map(function (v) {
      return '<option value="' + v + '"' + ((c.ndValue != null ? c.ndValue : 1) === v ? " selected" : "") + '>' + formatND(v) + ' (' + fmtInt(xpForCr(v)) + ' XP)</option>';
    }).join("");
    var grupoOptHtml = groups.map(function (g) { return '<option value="' + escapeHtml(g) + '">'; }).join("");
    function tf(id, label, value, placeholder, style) {
      return '<div class="field"' + (style ? ' style="' + style + '"' : '') + '><label for="' + id + '">' + label + '</label>' +
        '<input id="' + id + '" type="text"' + (placeholder ? ' placeholder="' + escapeHtml(placeholder) + '"' : '') + ' value="' + escapeHtml(value || "") + '"' + (style ? ' style="width:100%;"' : '') + '></div>';
    }
    function ta(id, label, list, placeholder) {
      return '<div class="section-label">' + label + '</div>' +
        '<textarea id="' + id + '" class="plan-roteiro" style="min-height:70px;" rows="3" placeholder="' + escapeHtml(placeholder) + '">' + escapeHtml(featuresToText(list)) + '</textarea>';
    }

    var editingSrd = existing && !isNew && !existing.custom;
    return '<h3 class="picker-title">' + (editingSrd ? "Editar ficha do SRD" : existing && !isNew ? "Editar" : "Criar") + (editingSrd ? "" : " criatura personalizada") + '</h3>' +
      (editingSrd ? '<p class="pe-hint">A edição substitui a ficha do SRD em todo o app (bestiário, combates novos, iniciativa). Dá pra voltar à original com "Restaurar ficha do SRD".</p>' : '') +

      '<div class="panel-row">' +
      tf("ceNome", "Nome", c.nome, "", "flex:2 1 220px;") +
      '<div class="field"><label for="ceNd">ND</label><select id="ceNd">' + ndOptHtml + '</select></div>' +
      '</div>' +
      '<div class="panel-row">' +
      '<div class="field" style="flex:1 1 160px;"><label for="ceGrupo">Tipo de criatura</label><input id="ceGrupo" list="ceGrupoList" type="text" style="width:100%;" value="' + escapeHtml(c.grupo || "Humanoide") + '"></div>' +
      tf("ceTipo", "Linha de tipo", c.tipo, "Humanoide Médio, Neutro e Mau", "flex:2 1 220px;") +
      '</div>' +
      '<datalist id="ceGrupoList">' + grupoOptHtml + '</datalist>' +
      '<div class="field"><label for="ceDescricao">Descrição (opcional)</label><textarea id="ceDescricao" rows="2" style="width:100%;">' + escapeHtml(c.descricao || "") + '</textarea></div>' +

      '<div class="section-label">Combate</div>' +
      '<div class="panel-row">' +
      '<div class="field"><label for="ceCa">CA</label><input id="ceCa" type="number" value="' + (c.ca != null ? c.ca : "") + '"></div>' +
      '<div class="field"><label for="cePv">PV</label><input id="cePv" type="number" value="' + (c.pv != null ? c.pv : "") + '"></div>' +
      tf("cePvDados", "Dados de PV", c.pvDados, "6d8 + 12") +
      '<div class="field"><label for="ceXp">XP</label><input id="ceXp" type="number" placeholder="pelo ND" value="' + (c.xp != null && c.xp !== xpForCr(c.ndValue) ? c.xp : "") + '"></div>' +
      '<div class="field"><label for="ceIniciativa">Iniciativa</label><input id="ceIniciativa" type="number" placeholder="mod. Des" value="' + (c.iniciativa != null ? c.iniciativa : "") + '"></div>' +
      tf("ceDeslocamento", "Deslocamento", c.deslocamento, "9 m, voo 18 m", "flex:2 1 200px;") +
      '</div>' +

      '<div class="section-label">Atributos (valores)</div>' +
      '<div class="panel-row">' +
      ATTR_KEYS.map(function (k) {
        return '<div class="field"><label for="ceAtr' + k + '">' + ATTR_LABELS[k] + '</label><input id="ceAtr' + k + '" type="number" style="width:72px;" value="' + (typeof atr[k] === "number" ? atr[k] : 10) + '"></div>';
      }).join("") +
      '</div>' +

      '<div class="section-label">Detalhes (opcional)</div>' +
      '<div class="panel-row">' +
      tf("ceSalvaguardas", "Salvaguardas", c.salvaguardas, "Des +5, Sab +3", "flex:1 1 200px;") +
      tf("cePericias", "Perícias", c.pericias, "Percepção +5, Furtividade +6", "flex:1 1 200px;") +
      '</div><div class="panel-row">' +
      tf("ceResistencias", "Resistências", c.resistencias, "frio, fogo", "flex:1 1 160px;") +
      tf("ceImunidades", "Imunidades", [c.imunidades, c.imunCondicoes].filter(Boolean).join("; "), "veneno; Envenenado", "flex:1 1 160px;") +
      tf("ceVulnerabilidades", "Vulnerabilidades", c.vulnerabilidades, "", "flex:1 1 160px;") +
      '</div><div class="panel-row">' +
      tf("ceSentidos", "Sentidos", c.sentidos, "visão no escuro 18 m, Percepção passiva 12", "flex:2 1 240px;") +
      tf("ceIdiomas", "Idiomas", c.idiomas, "Comum", "flex:1 1 160px;") +
      '</div><div class="panel-row">' +
      tf("ceCaNota", "Armadura (nota da CA)", c.caNota, "Camisão de Malha, Escudo", "flex:1 1 200px;") +
      tf("ceEquipamento", "Equipamento", c.equipamento, "", "flex:1 1 200px;") +
      '</div>' +

      ta("ceTracos", "Traços", c.tracos, "Um por linha. Ex: Táticas de Matilha: vantagem se um aliado estiver a 1,5 m do alvo.") +
      ta("ceAcoes", "Ações", c.acoes, "Ex: Mordida: Ataque corpo a corpo: +5, alcance 1,5 m. Acerto: 7 (1d10 + 2) de dano perfurante.") +
      ta("ceAcoesBonus", "Ações Bônus", c.acoesBonus, "") +
      ta("ceReacoes", "Reações", c.reacoes, "") +
      ta("ceLendarias", "Ações Lendárias", c.lendarias, "") +
      '<p class="pe-hint">Um item por linha no formato <em>Nome: descrição</em>. Pra recarga ou usos por dia, escreva <em>Sopro Ígneo (Recarga 5–6): …</em></p>' +

      '<div class="plan-editor-footer">' +
      (editingSrd
        ? (existing.editado ? '<button type="button" class="btn-ghost" id="ceRestoreBtn">↺ Restaurar ficha do SRD</button>' : '<span></span>')
        : existing && !isNew ? '<button type="button" class="btn-ghost" id="ceDeleteBtn">Excluir criatura</button>' : '<span></span>') +
      '<span class="saved-note"></span>' +
      '<button type="button" class="btn-primary" id="ceSaveBtn">Salvar criatura</button>' +
      '</div>';
  }

  // `isNew` marca um rascunho pré-preenchido (cópia de uma ficha do SRD)
  // que ainda não existe na lista — salva como criatura nova.
  function openCreatureForm(existing, onSaved, isNew) {
    el.modalBody.innerHTML = renderCreatureForm(existing, isNew);
    showModalOverlay(el.modalBody.querySelector("#ceNome"));

    document.getElementById("ceSaveBtn").addEventListener("click", function () {
      var nomeInput = document.getElementById("ceNome");
      var nome = nomeInput.value.trim();
      if (!nome) { flashInvalid(nomeInput); return; }
      var ndValue = parseFloat(document.getElementById("ceNd").value);

      function textOf(id) { return document.getElementById(id).value.trim(); }
      function numOrNull(id) { var v = document.getElementById(id).value; return v === "" ? null : parseInt(v, 10); }

      var atributos = {};
      ATTR_KEYS.forEach(function (k) {
        var v = document.getElementById("ceAtr" + k).value;
        atributos[k] = v === "" ? 10 : parseInt(v, 10);
      });
      var iniciativa = numOrNull("ceIniciativa");

      var editingSrd = existing && !isNew && !existing.custom;
      var xpTyped = numOrNull("ceXp");
      // Parte da ficha que o formulário não mostra (BP, XP no covil…) é
      // preservada; o resto vem dos campos.
      var creature = Object.assign({}, existing && !isNew ? existing : {}, {
        id: existing && !isNew ? existing.id : uid("custom"),
        custom: !editingSrd,
        editado: !!editingSrd,
        nome: nome,
        nd: formatND(ndValue),
        ndValue: ndValue,
        xp: xpTyped != null ? xpTyped : xpForCr(ndValue),
        grupo: textOf("ceGrupo") || "Personalizado",
        tipo: textOf("ceTipo") || textOf("ceGrupo") || "Criatura",
        descricao: textOf("ceDescricao"),
        ca: numOrNull("ceCa"),
        pv: numOrNull("cePv"),
        pvDados: textOf("cePvDados"),
        iniciativa: iniciativa != null ? iniciativa : abilityMod(atributos.des),
        deslocamento: textOf("ceDeslocamento"),
        atributos: atributos,
        salvaguardas: textOf("ceSalvaguardas"),
        pericias: textOf("cePericias"),
        resistencias: textOf("ceResistencias"),
        imunidades: textOf("ceImunidades"),
        imunCondicoes: "",
        caNota: textOf("ceCaNota"),
        equipamento: textOf("ceEquipamento"),
        vulnerabilidades: textOf("ceVulnerabilidades"),
        sentidos: textOf("ceSentidos"),
        idiomas: textOf("ceIdiomas"),
        tracos: textToFeatures(document.getElementById("ceTracos").value),
        acoes: textToFeatures(document.getElementById("ceAcoes").value),
        acoesBonus: textToFeatures(document.getElementById("ceAcoesBonus").value),
        reacoes: textToFeatures(document.getElementById("ceReacoes").value),
        lendarias: textToFeatures(document.getElementById("ceLendarias").value)
      });
      if (editingSrd && !srdOriginals[creature.id]) srdOriginals[creature.id] = existing;

      saveCustomCreature(creature);
      showToast(existing && !isNew ? "«" + nome + "» atualizada." : "«" + nome + "» criada.");
      if (onSaved) onSaved(); else closeModal();
    });

    var restoreBtn = document.getElementById("ceRestoreBtn");
    if (restoreBtn) armConfirm(restoreBtn, "Clique de novo para confirmar", function () {
      var original = srdOriginals[existing.id];
      if (!original) return;
      var idx = creatures.findIndex(function (x) { return x.id === existing.id; });
      if (idx !== -1) creatures[idx] = original;
      delete srdOriginals[existing.id];
      saveCustomCreaturesLocalFallback();
      render();
      closeModal();
      showToast("«" + original.nome + "» voltou à ficha do SRD.");
      savePlanNow();
    });

    var deleteBtn = document.getElementById("ceDeleteBtn");
    if (deleteBtn) armConfirm(deleteBtn, "Clique de novo para confirmar", function () {
      var nome = existing.nome;
      removeCustomCreature(existing.id);
      closeModal();
      showToast("«" + nome + "» excluída.");
    });
  }

  function saveCustomCreature(creature) {
    var idx = creatures.findIndex(function (x) { return x.id === creature.id; });
    if (idx === -1) creatures.push(creature); else creatures[idx] = creature;
    ensureGroupChip(creature.grupo);
    saveCustomCreaturesLocalFallback();
    render();
    savePlanNow();
  }

  function removeCustomCreature(id) {
    creatures = creatures.filter(function (x) { return x.id !== id; });
    saveCustomCreaturesLocalFallback();
    render();
    savePlanNow();
  }

  function showModalOverlay(focusEl) {
    if (el.modalOverlay.hidden) lastFocused = document.activeElement;
    modalDirty = false;
    el.modalOverlay.hidden = false;
    document.body.style.overflow = "hidden";
    (focusEl || el.modalClose).focus();
  }

  // Clicar fora, Esc ou × com o formulário de criatura preenchido pergunta
  // antes de jogar fora o que foi digitado.
  var modalDirty = false;
  el.modalBody.addEventListener("input", function () { if (document.getElementById("ceNome")) modalDirty = true; });
  function requestCloseModal() {
    if (!modalDirty || !document.getElementById("ceNome")) { closeModal(); return; }
    var bar = document.getElementById("modalGuard");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "modalGuard";
      bar.className = "modal-guard";
      bar.setAttribute("role", "alert");
      bar.innerHTML = '<span>Descartar o que você digitou nesta ficha?</span>' +
        '<button type="button" class="btn-ghost" id="modalDiscard">Descartar</button>' +
        '<button type="button" class="btn-primary" id="modalKeep">Continuar editando</button>';
      el.modalBody.insertBefore(bar, el.modalBody.firstChild);
      document.getElementById("modalDiscard").addEventListener("click", closeModal);
      document.getElementById("modalKeep").addEventListener("click", function () { bar.remove(); document.getElementById("ceNome").focus(); });
    }
    bar.scrollIntoView({ block: "center" });
    document.getElementById("modalKeep").focus();
  }

  function closeModal() {
    modalDirty = false;
    el.modalOverlay.hidden = true;
    document.body.style.overflow = "";
    if (lastFocused && lastFocused.focus) lastFocused.focus();
    // Tema de tesouro mudou na ficha: sincroniza uma vez, ao fechar.
    if (treasureTagsDirty) {
      treasureTagsDirty = false;
      if (claudeArtifact) savePlanNow();
    }
  }

  el.modalClose.addEventListener("click", requestCloseModal);
  el.modalOverlay.addEventListener("click", function (e) { if (e.target === el.modalOverlay) requestCloseModal(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !el.modalOverlay.hidden) requestCloseModal(); });

  // ---------- theme toggle ----------
  function applyTheme(t) {
    if (t) document.documentElement.setAttribute("data-theme", t);
    else document.documentElement.removeAttribute("data-theme");
    if (t) storage.set("mesa-theme", t); else storage.remove("mesa-theme");
  }
  var savedTheme = storage.get("mesa-theme");
  if (savedTheme) applyTheme(savedTheme);
  el.themeBtn.addEventListener("click", function () {
    var current = document.documentElement.getAttribute("data-theme");
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var effectiveDark = current ? current === "dark" : prefersDark;
    applyTheme(effectiveDark ? "light" : "dark");
  });

  // =====================================================================
  // TABS
  // =====================================================================
  var tabs = {
    iniciativa: { btn: document.getElementById("tabbtn-iniciativa"), view: document.getElementById("view-iniciativa") },
    players: { btn: document.getElementById("tabbtn-players"), view: document.getElementById("view-players") },
    bestiario: { btn: document.getElementById("tabbtn-bestiario"), view: document.getElementById("view-bestiario") },
    encontro: { btn: document.getElementById("tabbtn-encontro"), view: document.getElementById("view-encontro") },
    planejamento: { btn: document.getElementById("tabbtn-planejamento"), view: document.getElementById("view-planejamento") },
    recompensas: { btn: document.getElementById("tabbtn-recompensas"), view: document.getElementById("view-recompensas") },
    colinha: { btn: document.getElementById("tabbtn-colinha"), view: document.getElementById("view-colinha") }
  };
  function showTab(name) {
    Object.keys(tabs).forEach(function (k) {
      var active = k === name;
      tabs[k].btn.setAttribute("aria-selected", active ? "true" : "false");
      tabs[k].view.classList.toggle("active", active);
    });
    el.searchRow.style.display = name === "bestiario" ? "" : "none";
    var nav = tabs[name].btn.parentNode;
    nav.scrollLeft = tabs[name].btn.offsetLeft - nav.offsetLeft - (nav.clientWidth - tabs[name].btn.offsetWidth) / 2;
    measureHeader();
    // Lembra a aba: salvar sincroniza republicando a página, que recarrega.
    storage.set("mesa-tab", name);
    if (name === "recompensas" && typeof renderRewards === "function") renderRewards();
  }
  // No celular só as abas ficam presas no topo: o resto do cabeçalho rola
  // para fora (style.css usa --hdr-hide).
  function measureHeader() {
    var hdr = document.querySelector(".site-header"), nav = document.querySelector(".tabnav");
    if (hdr && nav) document.documentElement.style.setProperty("--hdr-hide", Math.max(0, nav.offsetTop - 8) + "px");
  }
  window.addEventListener("resize", measureHeader);
  function savedTab() {
    var t = storage.get("mesa-tab");
    return t && tabs[t] ? t : "planejamento";
  }
  Object.keys(tabs).forEach(function (k) {
    tabs[k].btn.addEventListener("click", function () { showTab(k); });
  });
  // A aba inicial é aberta no fim do carregamento (showTab(savedTab())).

  // =====================================================================
  // ENCONTRO — Planejador de Encontro (provisão de XP 2024 / rascunho)
  // =====================================================================
  var party = { level: 1, players: 4 };
  var encounter = []; // [{id, nome, nd, ndValue, xp, qty, pv, ca, tipo}] — rascunho local, não sincronizado

  // Entradas antigas (ou salvas sem xp) recebem XP pelo ND, e tipo padrão.
  function normalizeThreatList(list) {
    (list || []).forEach(function (e) {
      if (e.pv === undefined) e.pv = null;
      if (e.ca === undefined) e.ca = null;
      if (typeof e.xp !== "number") e.xp = xpForCr(e.ndValue);
      if (e.tipo !== "minion" && e.tipo !== "boss") e.tipo = "boss";
    });
    return list || [];
  }

  (function loadEncounterState() {
    var p = storage.get("mesa-party");
    if (p) { try { var parsed = JSON.parse(p); party.level = parsed.level || 1; party.players = parsed.players || 4; } catch (e) {} }
    var c = storage.get("mesa-encounter");
    if (c) { try { encounter = normalizeThreatList(JSON.parse(c) || []); } catch (e) {} }
  })();

  function saveParty() { storage.set("mesa-party", JSON.stringify(party)); }
  function saveEncounter() { storage.set("mesa-encounter", JSON.stringify(encounter)); }

  // Rascunho aberto a partir de um combate de sessão: {sessionId, encontroId}.
  // Com vínculo, "Salvar" grava de volta naquele combate em vez de criar outro.
  var encEditRef = null;
  (function () { var r = storage.get("mesa-encounter-ref"); if (r) { try { encEditRef = JSON.parse(r); } catch (e) {} } })();
  function setEncEditRef(ref) { encEditRef = ref; if (ref) storage.set("mesa-encounter-ref", JSON.stringify(ref)); else storage.remove("mesa-encounter-ref"); }
  function linkedCombat() {
    if (!encEditRef || !planState) return null;
    var s = findSession(encEditRef.sessionId);
    var enc = s && s.encontros.find(function (e) { return e.id === encEditRef.encontroId; });
    return enc ? { s: s, enc: enc } : null;
  }
  // Loot já rolado na aba Recompensas para o que está no Planejador: o do
  // combate vinculado ou, sem vínculo, o do rascunho.
  function renderEncLoot() {
    var box = document.getElementById("encLoot");
    if (!box || typeof rwState === "undefined" || !rwState) return;
    var L = linkedCombat();
    var loot = L ? L.enc.recompensa : rwState.draftLoot;
    var srcKey = L ? "s:" + L.s.id + ":" + L.enc.id : "draft";
    if (!encounter.length && !loot) { box.innerHTML = ""; return; }
    var html = '<div class="enc-loot-head"><span class="enc-loot-title">Recompensa</span>' +
      '<button type="button" class="link-btn" id="encLootOpen">' + (loot ? "abrir nas Recompensas" : "rolar na aba Recompensas") + '</button></div>';
    if (!loot) {
      html += '<div class="pe-hint" style="margin:0;">Nenhum tesouro rolado ainda para ' + (L ? "este combate" : "este rascunho") + '.</div>';
    } else {
      if (loot.individual) html += '<div class="enc-loot-row"><span class="label">Individual</span>' + escapeHtml(loot.individual.total.po || loot.individual.total.pl ? coinText(loot.individual.total) : "nada (criaturas sem tesouro individual)") + '</div>';
      if (loot.hoard && loot.hoard.none) html += '<div class="enc-loot-row"><span class="label">Covil</span>sem tesouro de covil (o sorteio deu Individual)</div>';
      else if (loot.hoard) {
        html += '<div class="enc-loot-row"><span class="label">Covil</span>' + escapeHtml(moneyForm(loot.hoard.gp, loot.hoard.moneyTheme).text) + '</div>';
        if (loot.hoard.items.length) html += '<div class="enc-loot-row"><span class="label">Itens</span><span>' + loot.hoard.items.map(function (it) {
          return '<span class="rw-rarity" style="--chip-color:var(' + RARITY_INFO[it.raridade].css + ')">' + RARITY_INFO[it.raridade].nome + '</span> ' + escapeHtml(it.nome || ("item da tabela " + itemTableName(it)));
        }).join('<br>') + '</span></div>';
      }
    }
    box.innerHTML = html;
    document.getElementById("encLootOpen").addEventListener("click", function () {
      rwState.source = srcKey;
      if (L && L.s.status === "concluida") rwState.showDone = true;
      saveRewardPrefs();
      showTab("recompensas");
      window.scrollTo(0, 0);
    });
  }
  function renderEncLink() {
    var box = document.getElementById("encLink"), L = linkedCombat();
    if (encEditRef && planState && planState.sessions.length && !L) setEncEditRef(null); // combate apagado
    encEl.saveToSessionBtn.textContent = L ? "💾 Salvar no combate" : "💾 Salvar numa sessão";
    if (!box) return;
    box.hidden = !L;
    if (!L) { box.innerHTML = ""; return; }
    box.innerHTML = '<span>✎ Editando <b>' + escapeHtml((L.s.titulo || "Sessão sem título") + " — " + (L.enc.nome || "Combate")) + '</b>. "Salvar no combate" grava as mudanças de volta nele.</span>' +
      '<button type="button" class="btn-ghost rw-mini" id="encUnlinkBtn" title="O rascunho continua aqui, mas Salvar passa a criar um combate novo">Desvincular</button>';
    document.getElementById("encUnlinkBtn").addEventListener("click", function () { setEncEditRef(null); renderEncLink(); renderEncLoot(); showToast("Desvinculado: Salvar agora cria um combate novo."); });
  }

  var encEl = {
    level: document.getElementById("calcLevel"),
    players: document.getElementById("calcPlayers"),
    threshBaixa: document.getElementById("threshBaixa"),
    threshModerada: document.getElementById("threshModerada"),
    threshAlta: document.getElementById("threshAlta"),
    openThreatPickerBtn: document.getElementById("openThreatPickerBtn"),
    saveToSessionBtn: document.getElementById("saveToSessionBtn"),
    clearCombatBtn: document.getElementById("clearCombatBtn"),
    exportToInitBtn: document.getElementById("exportToInitBtn"),
    combatList: document.getElementById("combatList"),
    diffBadge: document.getElementById("diffBadge"),
    encounterXp: document.getElementById("encounterXp"),
    encounterXpEach: document.getElementById("encounterXpEach"),
    encounterCount: document.getElementById("encounterCount"),
    budgetMeter: document.getElementById("budgetMeter"),
    warnings: document.getElementById("encWarnings"),
    combatBadge: document.getElementById("combatBadge"),
    encPlayers: document.getElementById("encPlayers")
  };

  encEl.level.value = party.level;
  encEl.players.value = party.players;

  encEl.players.addEventListener("change", function () {
    party.players = Math.max(1, parseInt(encEl.players.value, 10) || 1);
    encEl.players.value = party.players;
    saveParty(); renderEncounter();
    if (planState.campaigns) { queuePlanSave(); renderPlan(); }
  });
  encEl.level.addEventListener("change", function () {
    var lvl = Math.min(20, Math.max(1, parseInt(encEl.level.value, 10) || 1));
    encEl.level.value = lvl;
    party.level = lvl;
    saveParty(); renderEncounter();
    if (planState.campaigns) { queuePlanSave(); renderPlan(); }
  });

  // Provisão de XP por personagem (SRD 5.2.1, cap. 4) —
  // [Baixa, Moderada, Alta] por nível do grupo. Mesma tabela da Colinha.
  var XP_BUDGET = {
    1: [50, 75, 100], 2: [100, 150, 200], 3: [150, 225, 400], 4: [250, 375, 500],
    5: [500, 750, 1100], 6: [600, 1000, 1400], 7: [750, 1300, 1700], 8: [1000, 1700, 2100],
    9: [1300, 2000, 2600], 10: [1600, 2300, 3100], 11: [1900, 2900, 4100], 12: [2200, 3700, 4700],
    13: [2600, 4200, 5400], 14: [2900, 4900, 6200], 15: [3300, 5400, 7800], 16: [3800, 6100, 9800],
    17: [4500, 7200, 11700], 18: [5000, 8700, 14200], 19: [5500, 10700, 17200], 20: [6400, 13200, 22000]
  };

  function calcThresholds() {
    var row = XP_BUDGET[party.level] || XP_BUDGET[1];
    return { baixa: row[0] * party.players, moderada: row[1] * party.players, alta: row[2] * party.players };
  }

  encEl.openThreatPickerBtn.addEventListener("click", function () { openThreatPicker({ kind: "encounter" }); });
  encEl.saveToSessionBtn.addEventListener("click", function () {
    var L = linkedCombat();
    if (!L) { openSaveToSessionPicker(); return; }
    if (!encounter.length) { showToast("Adicione criaturas antes de salvar."); return; }
    L.enc.inimigos = JSON.parse(JSON.stringify(encounter));
    L.s.atualizadoEm = Date.now();
    planDirty = true;
    renderPlan();
    savePlanNow();
    showToast("Combate «" + (L.enc.nome || "Combate") + "» atualizado.");
  });

  armConfirm(encEl.clearCombatBtn, "Clique de novo para confirmar", function () {
    encounter = [];
    if (!linkedCombat()) {
      // o tesouro rolado era deste rascunho
      rwState.draftLoot = null;
      if (rwState.loadedFor === "draft") { rwState.individual = null; rwState.hoard = null; }
      saveRewardPrefs();
    }
    setEncEditRef(null);
    saveEncounter(); renderEncounter();
  });

  // O rascunho continua aqui depois de ir para a Iniciativa.
  encEl.exportToInitBtn.addEventListener("click", function () { exportThreatsToInitiative(encounter, ""); });

  // Players don't belong to the planning/encounter draft (only monsters get
  // saved into a Planejamento session) — but they should always be visible
  // here so you know who's at the table while you build the threat list.
  function renderEncPlayers() {
    if (!encEl.encPlayers) return;
    var players = initState.characters.filter(function (c) { return c.type === "player"; });
    if (!players.length) {
      encEl.encPlayers.innerHTML = '<div class="enc-players-empty">Ninguém na mesa ainda: escolha os players na aba Iniciativa e eles aparecem aqui.</div>';
      return;
    }
    encEl.encPlayers.innerHTML = players.map(function (p) {
      return '<span class="enc-player-chip">' + escapeHtml(p.name) + '</span>';
    }).join("");
  }

  // Barra da provisão: XP gasto contra as três faixas, com marcas em
  // Baixa/Moderada/Alta. A escala fixa vai até 125% da Alta; passou disso,
  // a barra fica cheia e o aviso abaixo diz quanto passou.
  function budgetMeterHtml(d) {
    var th = d.th;
    var max = th.alta * 1.25;
    function pct(v) { return Math.min(100, (v / max) * 100).toFixed(2) + "%"; }
    return '<div class="bm-track">' +
      '<div class="bm-fill" style="width:' + pct(d.xp) + ';background:var(' + d.diffVar + ')"></div>' +
      '<span class="bm-mark" style="left:' + pct(th.baixa) + '"><i>Baixa</i></span>' +
      '<span class="bm-mark" style="left:' + pct(th.moderada) + '"><i>Moderada</i></span>' +
      '<span class="bm-mark" style="left:' + pct(th.alta) + '"><i>Alta</i></span>' +
      '</div>';
  }

  function warningsHtml(d) {
    return d.warnings.map(function (w) { return '<div class="enc-warning">' + escapeHtml(w) + '</div>'; }).join("");
  }

  function renderEncounter() {
    var th = calcThresholds();
    encEl.threshBaixa.textContent = fmtInt(th.baixa) + " XP";
    encEl.threshModerada.textContent = fmtInt(th.moderada) + " XP";
    encEl.threshAlta.textContent = fmtInt(th.alta) + " XP";

    renderEncPlayers();

    var totalQty = encounter.reduce(function (a, m) { return a + m.qty; }, 0);
    if (encEl.combatBadge) {
      encEl.combatBadge.hidden = totalQty === 0;
      encEl.combatBadge.textContent = String(totalQty);
    }

    renderEncLink();
    renderEncLoot();
    encEl.combatList.innerHTML = threatListHtml(encounter);
    wireThreatRows(encEl.combatList, encounter, function () { saveEncounter(); renderEncounter(); });

    var d = computeDifficulty(encounter);
    if (!d) {
      encEl.diffBadge.textContent = "–";
      encEl.diffBadge.style.setProperty("--diff-color", "var(--ink-dim)");
      encEl.encounterXp.textContent = "0";
      encEl.encounterXpEach.textContent = "0";
      encEl.encounterCount.textContent = "0";
      encEl.budgetMeter.innerHTML = "";
      encEl.warnings.innerHTML = "";
      return;
    }
    encEl.diffBadge.textContent = d.diffText;
    encEl.diffBadge.style.setProperty("--diff-color", "var(" + d.diffVar + ")");
    encEl.encounterXp.textContent = fmtInt(d.xp);
    encEl.encounterXpEach.textContent = fmtInt(d.xpEach);
    encEl.encounterCount.textContent = d.count + (d.count === 1 ? " criatura" : " criaturas");
    encEl.budgetMeter.innerHTML = budgetMeterHtml(d);
    encEl.warnings.innerHTML = warningsHtml(d);
  }

  // =====================================================================
  // INICIATIVA — turn tracker
  // =====================================================================
  var defaultColors = { player: "#d4a53f", minion: "#8f8168", boss: "#c1493c" };

  // Condições do SRD 5.2.1, com os nomes da edição em português
  // (Imobilizado = Grappled, Contido = Restrained). A chave "agarrado" fica
  // por causa de combates já salvos. Depois vêm estados que não são
  // condições no livro mas se esquecem em mesa. `color` aponta pros mesmos
  // cinco tons de perigo do resto do app.
  var CONDITIONS = [
    { key: "amedrontado", name: "Amedrontado", icon: "😱", color: "--nd-mid", desc: "Desvantagem em testes de atributo e ataques com a fonte do medo à vista; não se aproxima dela" },
    { key: "atordoado", name: "Atordoado", icon: "💫", color: "--nd-extreme", desc: "Incapacitado; falha em salvaguardas de For e Des; ataques contra têm Vantagem" },
    { key: "caido", name: "Caído", icon: "⬇️", color: "--nd-trivial", desc: "Só rasteja (metade do Deslocamento para levantar); Desvantagem nos ataques; ataques contra têm Vantagem a até 1,5 m e Desvantagem de mais longe" },
    { key: "cego", name: "Cego", icon: "🕶️", color: "--nd-low", desc: "Falha em testes que dependem da visão; ataques contra têm Vantagem; seus ataques têm Desvantagem" },
    { key: "contido", name: "Contido", alias: "restrained preso", icon: "🕸️", color: "--nd-low", desc: "Deslocamento 0; ataques contra têm Vantagem; seus ataques e salvaguardas de Des têm Desvantagem" },
    { key: "enfeiticado", name: "Enfeitiçado", icon: "✨", color: "--nd-extreme", desc: "Não ataca nem mira efeitos nocivos em quem o enfeitiçou; ele tem Vantagem em interações sociais" },
    { key: "envenenado", name: "Envenenado", icon: "🧪", color: "--nd-high", desc: "Desvantagem em jogadas de ataque e testes de atributo" },
    { key: "exaustao", name: "Exaustão", icon: "😩", color: "--nd-mid", desc: "−2 por nível em Testes de D20 e −1,5 m de Deslocamento por nível; nível 6 = morte. Clique de novo para subir o nível", stacks: true },
    { key: "agarrado", name: "Imobilizado", alias: "agarrado grappled", icon: "✋", color: "--nd-trivial", desc: "Deslocamento 0; Desvantagem em ataques contra quem não é o imobilizador; pode ser arrastado por ele" },
    { key: "incapacitado", name: "Incapacitado", icon: "⛔", color: "--nd-high", desc: "Sem ações, Ações Bônus ou Reações; perde a Concentração; não fala; Desvantagem na Iniciativa" },
    { key: "inconsciente", name: "Inconsciente", icon: "😴", color: "--nd-extreme", desc: "Caído e Incapacitado; Deslocamento 0; falha For/Des; ataques contra têm Vantagem; acerto a até 1,5 m é Crítico" },
    { key: "invisivel", name: "Invisível", alias: "escondido oculto", icon: "👻", color: "--nd-low", desc: "Vantagem na Iniciativa; não é alvo de efeitos que exigem ver; ataques contra têm Desvantagem; seus ataques têm Vantagem" },
    { key: "paralisado", name: "Paralisado", icon: "⏸️", color: "--nd-extreme", desc: "Incapacitado; Deslocamento 0; falha For/Des; ataques contra têm Vantagem; acerto a até 1,5 m é Crítico" },
    { key: "petrificado", name: "Petrificado", icon: "🗿", color: "--nd-mid", desc: "Vira pedra: Incapacitado; Deslocamento 0; falha For/Des; ataques contra têm Vantagem; Resistência a todo dano; imune a Envenenado" },
    { key: "surdo", name: "Surdo", icon: "🔇", color: "--nd-low", desc: "Não ouve; falha em testes que dependem da audição" },
    { key: "concentrando", name: "Concentrando", icon: "🎯", color: "--brand-2", desc: "Ao sofrer dano: salvaguarda de Con, CD 10 ou metade do dano (máx. 30). Remover encerra as magias de Concentração dele", extra: true },
    { key: "esquivando", name: "Esquivando", icon: "🤸", color: "--brand-2", desc: "Até o início do próximo turno: ataques contra têm Desvantagem (se vê o atacante) e Vantagem em salvaguardas de Des", extra: true },
    { key: "em-chamas", name: "Em chamas", alias: "combustão fogo", icon: "🔥", color: "--nd-high", desc: "Combustão: 1d4 Ígneo no início de cada turno. Ação para apagar, ficando Caído", extra: true },
    { key: "cobertura-parcial", name: "Cobertura parcial", icon: "🧱", color: "--brand-2", desc: "+2 na CA e em salvaguardas de Des", extra: true },
    { key: "cobertura-34", name: "Cobertura de três quartos", icon: "🧱", color: "--brand-2", desc: "+5 na CA e em salvaguardas de Des", extra: true }
  ];
  var CONDITIONS_BY_KEY = {};
  CONDITIONS.forEach(function (c) { CONDITIONS_BY_KEY[c.key] = c; });

  // Magias que deixam efeito numa criatura (data/spells.js, gerado do Livro
  // do Jogador). Entram como chips iguais às condições, mas lembram quem
  // conjurou e, se for de Concentração, somem quando ela acaba.
  var SPELLS = typeof SPELL_EFFECTS !== "undefined" ? SPELL_EFFECTS : [];
  var SPELLS_BY_KEY = {};
  SPELLS.forEach(function (sp) { SPELLS_BY_KEY[sp.key] = sp; });
  function spellMeta(sp) {
    return (sp.lvl ? sp.lvl + "º círculo" : "Truque") + " · " + sp.dur;
  }
  // Uma definição única pra desenhar qualquer chip: condição, magia ou texto livre.
  function effectDef(cond) {
    if (cond.custom) return { name: cond.text, icon: "📝", color: "--ink-dim", desc: "Anotação livre" };
    var c = CONDITIONS_BY_KEY[cond.key];
    if (c) return c;
    var sp = SPELLS_BY_KEY[cond.key];
    if (sp) return { name: sp.name, icon: "✦", color: "--nd-extreme", desc: (sp.desc ? sp.desc + " · " : "") + spellMeta(sp) + (sp.conc ? " · exige Concentração" : " · sem Concentração"), spell: sp };
    return { name: cond.key, icon: "•", color: "--ink-dim", desc: "" };
  }
  // Efeitos que mexem em número da ficha (SRD 5.2.1). Ao entrar,
  // o ajuste é aplicado no combatente e o quanto mudou fica guardado no
  // próprio efeito (caDelta/hpDelta); ao sair, por qualquer caminho, desfaz
  // exatamente isso. Assim convive com ajuste manual de CA no meio.
  var EFFECT_MODS = {
    "m-escudo-da-fe": { ca: 2 },
    "m-escudo-arcano": { ca: 5 },
    "m-celeridade": { ca: 2 },
    "m-lentidao": { ca: -2 },
    "m-vinculo-de-protecao": { ca: 1 },
    "m-armadura-arcana": { caBaseDex: 13 },  // CA base vira 13 + mod. de Des
    "m-pele-casca": { caMin: 17 },           // CA 17 se for menor que isso
    "m-auxilio": { hp: 5 },                  // PV máximos e atuais +5
    "cobertura-parcial": { ca: 2 },
    "cobertura-34": { ca: 5 },
    // PV Temporários: `temp` é valor fixo, `tempRoll` [dados, faces, bônus],
    // `tempAsk` é o que o Mestre precisa anotar à mão. `endsWithTemp`: a magia
    // acaba quando os PV Temporários zeram. `clearOnEnd`: eles somem com a magia.
    "m-vitalidade-vazia": { tempRoll: [2, 4, 4] },
    "m-heroismo": { tempAsk: "o mod. de conjuração de quem conjurou, de novo no início de cada turno dele" },
    "m-polimorfia": { tempAsk: "os PV da forma de Fera", endsWithTemp: true, clearOnEnd: true },
    "m-polimorfia-total": { tempAsk: "os PV da nova forma", endsWithTemp: true, clearOnEnd: true },
    "m-formas-animais": { tempAsk: "os PV da forma de Fera", clearOnEnd: true },
    "m-metamorfose": { tempAsk: "os PV da nova forma", endsWithTemp: true, clearOnEnd: true }
  };
  // PV Temporários não acumulam: fica o maior (o Mestre pode trocar à mão).
  function grantTempHp(ch, amount, entry) {
    if ((ch.tempHp || 0) >= amount) return "já tem " + ch.tempHp + " PV Temporários (não acumulam)";
    ch.tempHp = amount;
    if (entry) ch.tempSrc = entry.iid;
    return amount + " PV Temporários";
  }
  // Recalcula a CA do zero a cada mudança, pra não depender da ordem em que
  // os efeitos entraram: CA "sem efeitos" (a anotada menos o que os efeitos
  // somaram) -> CA base de Armadura Arcana -> bônus e penalidades -> piso
  // de Pele-Casca. Devolve o que não deu pra calcular, se houver.
  function syncCa(ch) {
    if (ch.type === "player" || ch.ca == null) return "";
    var live = (ch.conditions || []).filter(function (x) { return !x.dead && EFFECT_MODS[x.key]; });
    var plain = ch.ca - (ch.conditions || []).reduce(function (sum, x) { return sum + (x.caDelta || 0); }, 0);
    var note = "", total = plain;
    live.forEach(function (x) {
      var mod = EFFECT_MODS[x.key];
      if (mod.caBaseDex == null) return;
      var base = ch.creatureId ? creatures.find(function (c) { return c.id === ch.creatureId; }) : null;
      if (!base || !base.atributos) { x.caDelta = 0; note = "sem Destreza na ficha, ajuste a CA à mão"; return; }
      x.caDelta = Math.max(0, mod.caBaseDex + abilityMod(base.atributos.des) - total);
      total += x.caDelta;
    });
    live.forEach(function (x) {
      var mod = EFFECT_MODS[x.key];
      if (mod.ca != null) { x.caDelta = mod.ca; total += mod.ca; }
    });
    live.forEach(function (x) {
      var mod = EFFECT_MODS[x.key];
      if (mod.caMin == null) return;
      x.caDelta = Math.max(0, mod.caMin - total);
      total += x.caDelta;
    });
    (ch.conditions || []).forEach(function (x) { if (x.dead) x.caDelta = 0; });
    ch.ca = total;
    return note;
  }
  function applyEffectMods(ch, entry) {
    var mod = EFFECT_MODS[entry.key];
    // Jogador controla a própria ficha: pra ele o chip é só informativo.
    if (!mod || ch.type === "player") return "";
    var notes = [];
    if (mod.ca != null || mod.caMin != null || mod.caBaseDex != null) {
      if (ch.ca == null) notes.push("sem CA anotada, ajuste à mão");
      else {
        var problem = syncCa(ch);
        if (problem) notes.push(problem);
        else if (entry.caDelta) notes.push("CA " + signedStr(entry.caDelta) + " (agora " + ch.ca + ")");
        else notes.push("CA já é " + ch.ca + ", não muda");
      }
    }
    if (mod.temp != null || mod.tempRoll || mod.tempAsk) {
      if (ch.hp == null) notes.push("sem PV anotado aqui, os PV Temporários ficam com o jogador");
      else if (mod.tempAsk) { ch.tempSrc = entry.iid; notes.push("anote no campo PVT " + mod.tempAsk); }
      else {
        var amount = mod.temp;
        if (mod.tempRoll) {
          var rolls = [];
          for (var r = 0; r < mod.tempRoll[0]; r++) rolls.push(1 + Math.floor(Math.random() * mod.tempRoll[1]));
          amount = rolls.reduce(function (a, b) { return a + b; }, 0) + mod.tempRoll[2];
          notes.push("rolou " + mod.tempRoll[0] + "d" + mod.tempRoll[1] + " + " + mod.tempRoll[2] + " (" + rolls.join(" + ") + " + " + mod.tempRoll[2] + ")");
        }
        notes.push(grantTempHp(ch, amount, entry));
      }
    }
    if (mod.hp != null) {
      if (ch.hp == null) notes.push("sem PV anotado, ajuste à mão");
      else {
        ch.hp += mod.hp; if (ch.hpMax != null) ch.hpMax += mod.hp;
        entry.hpDelta = mod.hp;
        notes.push("PV máximos e atuais " + signedStr(mod.hp));
      }
    }
    return notes.join("; ");
  }
  // Chamado quando o efeito está saindo (removido, expirado, Concentração perdida).
  function undoEffectMods(ch, entry) {
    if (entry.hpDelta && ch.hp != null) {
      if (ch.hpMax != null) { ch.hpMax -= entry.hpDelta; if (ch.hp > ch.hpMax) ch.hp = ch.hpMax; }
      else ch.hp = Math.max(0, ch.hp - entry.hpDelta);
    }
    entry.hpDelta = 0;
    var mod = EFFECT_MODS[entry.key];
    if (mod && mod.clearOnEnd && ch.tempSrc === entry.iid) { ch.tempHp = 0; }
    if (ch.tempSrc === entry.iid) ch.tempSrc = null;
    entry.dead = true;
    syncCa(ch);
  }
  function activeCaDelta(ch) {
    return (ch.conditions || []).reduce(function (sum, x) { return sum + (x.caDelta || 0); }, 0);
  }

  function foldText(t) {
    return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
  var pendingPickerTab = "cond";

  // Colinha: consulta de condições e magias, sem precisar abrir a Iniciativa.
  (function wireColinhaRef() {
    var box = document.getElementById("clRef");
    if (!box) return;
    var mode = "cond", conc = "all";
    var search = document.getElementById("clRefSearch"), list = document.getElementById("clRefList"), hint = document.getElementById("clRefHint"), concBox = document.getElementById("clRefConc");
    function draw() {
      var q = foldText(search.value).trim();
      var html = "";
      if (mode === "cond") {
        var conds = CONDITIONS.filter(function (c) { return !q || foldText(c.name + " " + (c.alias || "") + " " + c.desc).indexOf(q) !== -1; });
        html = conds.map(function (c) {
          return '<div class="cl-ref-item" style="--chip-color:var(' + c.color + ')"><div class="cl-ref-name"><span class="chip-icon">' + c.icon + '</span>' + escapeHtml(c.name) +
            (c.extra ? ' <span class="conc-badge">não é condição oficial</span>' : '') + '</div><div class="cl-ref-desc">' + escapeHtml(c.desc.replace(/\. Clique de novo para subir o nível$/, "").replace(/\. Remover encerra as magias de Concentração dele$/, "")) + '</div></div>';
        }).join("");
        hint.textContent = conds.length + " de " + CONDITIONS.length + ". As 15 condições do glossário do SRD, mais lembretes de estados comuns em combate.";
      } else {
        // Todas as magias do livro. Quem bate pelo nome vem antes de quem só
        // cita a palavra no efeito.
        var all = Object.keys(REGRAS.magias).filter(function (n) { var m = REGRAS.magias[n]; return conc === "all" || (conc === "conc") === !!m.conc; })
          .sort(function (a, b) { return a.localeCompare(b, "pt-BR"); }).map(function (n) { return Object.assign({ nome: n }, REGRAS.magias[n]); });
        var byName = all.filter(function (m) { return foldText(m.nome).indexOf(q) !== -1; });
        var byText = q ? all.filter(function (m) { return byName.indexOf(m) === -1 && foldText([m.r, m.dano, m.salv].join(" ")).indexOf(q) !== -1; }) : [];
        html = spellsByCircle(byName, true) + (byText.length ? (byName.length ? '<div class="cl-ref-more">Também citam “' + escapeHtml(search.value.trim()) + '”</div>' : '') + spellsByCircle(byText, true) : '');
        var found = byName.length + byText.length;
        hint.textContent = (q ? found + (found === 1 ? " magia encontrada" : " magias encontradas") : found + " magias do SRD, dos truques ao 9º círculo") + ". São resumos: na dúvida, vale o texto do SRD.";
      }
      list.classList.toggle("is-spells", mode === "spell");
      list.innerHTML = html || '<div class="pick-empty">Nada encontrado.</div>';
    }
    box.querySelectorAll("[data-cl-ref]").forEach(function (b) {
      b.addEventListener("click", function () {
        mode = b.getAttribute("data-cl-ref");
        box.querySelectorAll("[data-cl-ref]").forEach(function (x) { x.classList.toggle("active", x === b); });
        search.placeholder = mode === "cond" ? "Buscar condição…" : "Buscar magia (nome ou efeito)…";
        concBox.hidden = mode !== "spell";
        draw();
      });
    });
    concBox.querySelectorAll("[data-v]").forEach(function (b) {
      b.addEventListener("click", function () {
        conc = b.getAttribute("data-v");
        concBox.querySelectorAll("[data-v]").forEach(function (x) { x.classList.toggle("active", x === b); });
        draw();
      });
    });
    search.addEventListener("input", draw);
    draw();
  })();
  var pendingConcFilter = "all"; // all | conc | noconc
  var pendingDuration = { type: "turns", turns: 1 };
  // Efeitos com duração em rodadas ("até o fim do seu próximo turno", "por
  // 1 minuto") contam no turno de quem os causou, não no topo da ordem.
  // null = ninguém específico, que conta na virada da rodada.
  var pendingCasterId = null;

  var initState = { characters: [], currentTurn: -1, round: 0 };
  var editingId = null;

  // Combate sincronizado num arquivo próprio e pequeno (combate.json), pra
  // não reenviar as sessões a cada turno. initSync.base é o savedAt da última
  // versão em comum com o arquivo; dirty = mudou aqui e ainda não subiu.
  var initSync = { base: 0, dirty: false, at: 0 };
  var combatTrouble = !!(COMBAT_FILE && COMBAT_FILE.failed);
  var initDirty = false, combatNotice = null;
  var undoStack = [], lastCombat = "";

  function adoptCombat(p) {
    initState.characters = p.characters || [];
    initState.characters.forEach(function (c) { if (!c.conditions) c.conditions = []; });
    initState.currentTurn = p.currentTurn !== undefined ? p.currentTurn : -1;
    if (initState.currentTurn >= initState.characters.length) initState.currentTurn = initState.characters.length ? 0 : -1;
    initState.round = p.round || (initState.currentTurn !== -1 ? 1 : 0);
    initState.turnLog = p.turnLog || [];
  }
  function combatSnap() {
    return JSON.stringify({ characters: initState.characters, currentTurn: initState.currentTurn, round: initState.round, turnLog: initState.turnLog || [] });
  }
  (function loadInitState() {
    var local = null, remote = COMBAT_FILE && COMBAT_FILE.state ? COMBAT_FILE : null;
    try { local = JSON.parse(storage.get("mesa-initiative") || "null"); } catch (e) {}
    try { initSync = Object.assign(initSync, JSON.parse(storage.get("mesa-initiative-sync") || "{}")); } catch (e) {}
    if (local) {
      initState.mob = !!local.mob;
      if (local.mobUi) initState.mobUi = local.mobUi;
    }
    var hasLocal = !!(local && local.characters && local.characters.length);
    // Combate de antes da sincronização existir: conta como não enviado.
    if (hasLocal && !initSync.base && !initSync.at) initSync.dirty = true;
    var use = local;
    if (remote && remote.savedAt !== initSync.base) {
      var keepLocal = initSync.dirty && initSync.at > remote.savedAt;
      if (!keepLocal) {
        use = remote.state;
        if (initSync.dirty && hasLocal) {
          adoptCombat(local);
          undoStack.push({ snap: combatSnap() });
          combatNotice = "O combate veio do outro aparelho.";
        }
        initSync.dirty = false;
      }
      initSync.base = remote.savedAt;
    }
    if (use) adoptCombat(use);
    lastCombat = combatSnap();
    initDirty = initSync.dirty;
    storeInit();
  })();
  function storeInit() {
    storage.set("mesa-initiative", JSON.stringify(initState));
    storage.set("mesa-initiative-sync", JSON.stringify(initSync));
  }
  // Toda mudança no combate passa por aqui: guarda o estado anterior para o
  // Desfazer, grava no aparelho e agenda o envio. `key` junta mudanças
  // seguidas no mesmo campo (anotação) num passo só.
  function saveInit(key, isUndo) {
    var snap = combatSnap();
    if (snap !== lastCombat) {
      var top = undoStack[undoStack.length - 1];
      if (!isUndo && !(key && top && top.key === key)) {
        undoStack.push({ snap: lastCombat, key: key || null });
        if (undoStack.length > 40) undoStack.shift();
      }
      lastCombat = snap;
      initSync.dirty = true; initSync.at = Date.now();
      initDirty = true;
      queueInitSave();
    }
    storeInit();
    updateUndoBtn();
  }
  var initSaveTimer = null;
  function queueInitSave() {
    clearTimeout(initSaveTimer);
    initSaveTimer = setTimeout(function () { if (initDirty) flushSync(); }, 5000);
  }
  function undoCombat() {
    var u = undoStack.pop();
    if (!u) { showToast("Nada para desfazer."); return; }
    adoptCombat(JSON.parse(u.snap));
    cancelEditing();
    saveInit(null, true);
    renderInit();
  }
  // Desfazer de um aviso: só vale enquanto aquela for a última mudança.
  function undoThis() {
    var mine = undoStack[undoStack.length - 1];
    return function () {
      if (mine && undoStack[undoStack.length - 1] === mine) undoCombat();
      else showToast("O combate já mudou depois disso. Use o ↶ Desfazer da Iniciativa.");
    };
  }
  function updateUndoBtn() { if (initEl && initEl.undoBtn) initEl.undoBtn.disabled = !undoStack.length; }

  var initEl = {
    name: document.getElementById("initName"),
    initiative: document.getElementById("initInitiative"),
    type: document.getElementById("initType"),
    hp: document.getElementById("initHp"),
    ca: document.getElementById("initCa"),
    addBtn: document.getElementById("initAddBtn"),
    startBtn: document.getElementById("initStartBtn"),
    restartBtn: document.getElementById("initRestartBtn"),
    undoBtn: document.getElementById("initUndoBtn"),
    prevBtn: document.getElementById("initPrevBtn"),
    turnBar: document.getElementById("turnBar"),
    turnName: document.getElementById("turnName"),
    addCard: document.getElementById("initAddCard"),
    nextBtn: document.getElementById("initNextBtn"),
    rollBtn: document.getElementById("initRollBtn"),
    roundPill: document.getElementById("roundPill"),
    clearBtn: document.getElementById("initClearBtn"),
    body: document.getElementById("initBody"),
    empty: document.getElementById("initEmpty"),
    form: document.getElementById("initForm")
  };

  function nextName(baseName) {
    var already = initState.characters.some(function (c) { return c.name === baseName; });
    if (!already) return baseName;
    var maxNum = 1;
    initState.characters.forEach(function (c) {
      if (c.name.indexOf(baseName + " ") === 0) {
        var num = parseInt(c.name.substring(baseName.length + 1), 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      }
    });
    return baseName + " " + (maxNum + 1);
  }

  function resortKeepingActive(fn) {
    var activeId = initState.currentTurn !== -1 && initState.characters[initState.currentTurn]
      ? initState.characters[initState.currentTurn].id : null;
    fn();
    if (activeId !== null) {
      var idx = initState.characters.findIndex(function (c) { return c.id === activeId; });
      if (idx !== -1) initState.currentTurn = idx;
    }
  }

  // One combatant built from a bestiary creature — shared by the ⚔ button
  // and the encounter export. Initiative starts empty: roll it with 🎲.
  function monsterCombatant(c, opts) {
    opts = opts || {};
    var type = opts.type === "minion" ? "minion" : "boss";
    var hp = opts.hp != null ? opts.hp : (c && c.pv != null ? c.pv : null);
    return {
      id: Date.now() + Math.floor(Math.random() * 1e6),
      name: nextName(opts.name || c.nome),
      type: type,
      hp: hp, hpMax: hp,
      ca: opts.ca != null ? opts.ca : (c && c.ca != null ? c.ca : null),
      initBonus: c && typeof c.iniciativa === "number" ? c.iniciativa : 0,
      initiative: "",
      conditions: [],
      color: defaultColors[type],
      creatureId: c ? c.id : (opts.creatureId || null),
      ndValue: c ? c.ndValue : opts.ndValue,
      nd: c ? c.nd : opts.nd
    };
  }

  function addMonsterFromBestiary(c, n) {
    for (var i = 0; i < (n || 1); i++) initState.characters.push(monsterCombatant(c));
    if (initState.currentTurn !== -1) resortKeepingActive(sortByInitiative);
    saveInit(); renderInit();
  }

  function saveCharacterForm() {
    var name = initEl.name.value.trim();
    var type = initEl.type.value;
    var hpVal = initEl.hp.value;
    var caVal = initEl.ca.value;
    var initVal = initEl.initiative.value;
    if (!name) { flashInvalid(initEl.name); return; }

    if (editingId !== null) {
      var ch = initState.characters.find(function (c) { return c.id === editingId; });
      if (ch) {
        ch.name = name; ch.type = type;
        if (type === "player") { ch.hp = null; ch.hpMax = null; }
        else {
          var newMax = hpVal !== "" ? parseInt(hpVal, 10) : null;
          if (newMax !== ch.hpMax) { ch.hpMax = newMax; ch.hp = newMax; }
        }
        ch.ca = caVal !== "" ? parseInt(caVal, 10) : null;
        ch.initiative = initVal !== "" ? parseInt(initVal, 10) : "";
      }
      cancelEditing();
    } else {
      initState.characters.push({
        id: Date.now() + Math.floor(Math.random() * 1000),
        name: name, type: type,
        hp: type === "player" || hpVal === "" ? null : parseInt(hpVal, 10),
        hpMax: type === "player" || hpVal === "" ? null : parseInt(hpVal, 10),
        ca: caVal !== "" ? parseInt(caVal, 10) : null,
        initBonus: 0,
        initiative: initVal !== "" ? parseInt(initVal, 10) : "",
        conditions: [],
        color: defaultColors[type]
      });
    }
    initEl.name.value = ""; initEl.hp.value = ""; initEl.ca.value = ""; initEl.initiative.value = "";
    initEl.name.focus();

    if (initState.currentTurn !== -1) resortKeepingActive(sortByInitiative);
    saveInit(); renderInit();
  }
  initEl.addBtn.addEventListener("click", saveCharacterForm);
  function cancelEditing() {
    if (editingId === null) return;
    editingId = null;
    initEl.addBtn.textContent = "Adicionar";
    initEl.name.value = ""; initEl.hp.value = ""; initEl.ca.value = ""; initEl.initiative.value = "";
  }

  function editCharacter(id) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (!c) return;
    initEl.name.value = c.name;
    initEl.type.value = c.type;
    initEl.hp.value = c.hpMax != null ? c.hpMax : "";
    initEl.ca.value = c.ca != null ? c.ca : "";
    initEl.initiative.value = c.initiative;
    editingId = id;
    initEl.addBtn.textContent = "Salvar edição";
    initEl.addCard.open = true;
    initEl.name.focus();
  }

  function duplicateCharacter(id) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (!c) return;
    var baseName = c.name.replace(/\s+\d+$/, "").trim();
    initState.characters.push({
      id: Date.now() + Math.floor(Math.random() * 1000),
      name: nextName(baseName), type: c.type,
      hp: c.hpMax != null ? c.hpMax : c.hp, hpMax: c.hpMax != null ? c.hpMax : null,
      ca: c.ca != null ? c.ca : null,
      initBonus: c.initBonus || 0,
      initiative: c.initiative, color: c.color,
      creatureId: c.creatureId, ndValue: c.ndValue, nd: c.nd,
      conditions: (c.conditions || []).map(function (cond) {
        return Object.assign({}, cond, { iid: Date.now() + Math.floor(Math.random() * 1000) });
      })
    });
    if (initState.currentTurn !== -1) resortKeepingActive(sortByInitiative);
    saveInit(); renderInit();
  }

  function removeCharacter(id) {
    var idx = initState.characters.findIndex(function (c) { return c.id === id; });
    if (idx === -1) return;
    var goneName = initState.characters[idx].name;
    if (editingId === id) cancelEditing();
    initState.characters = initState.characters.filter(function (c) { return c.id !== id; });
    if (initState.currentTurn >= initState.characters.length) initState.currentTurn = initState.characters.length ? 0 : -1;
    else if (idx < initState.currentTurn) initState.currentTurn--;
    saveInit(); renderInit();
    showToast(goneName + " saiu do combate.", { label: "Desfazer", run: undoThis() });
  }

  // Dano positivo tira PV, negativo cura. PV fica entre 0 e o máximo.
  // Dano sai primeiro dos PV Temporários; cura (dano negativo) não mexe neles.
  // Devolve um aviso quando eles absorveram algo ou encerraram uma magia.
  function applyHpChange(c, dmg) {
    if (!c || c.hp == null) return "";
    var note = "";
    if (dmg > 0 && c.tempHp > 0) {
      var absorbed = Math.min(c.tempHp, dmg);
      c.tempHp -= absorbed; dmg -= absorbed;
      note = absorbed + " absorvido pelos PV Temporários";
      if (c.tempHp === 0) note += endEffectsTiedToTemp(c);
    }
    c.hp -= dmg;
    if (c.hp < 0) c.hp = 0;
    if (c.hpMax != null && c.hp > c.hpMax) c.hp = c.hpMax;
    return note;
  }
  // Polimorfia e afins: sem PV Temporários a magia acaba.
  function endEffectsTiedToTemp(c) {
    var ended = [];
    (c.conditions || []).slice().forEach(function (x) {
      var mod = EFFECT_MODS[x.key];
      if (!mod || !mod.endsWithTemp || c.tempSrc !== x.iid) return;
      ended.push(effectDef(x).name);
      undoEffectMods(c, x);
      c.conditions = c.conditions.filter(function (y) { return y !== x; });
      // Era o último alvo dessa conjuração: o conjurador para de se concentrar nela.
      var stillUp = initState.characters.some(function (ch) {
        return (ch.conditions || []).some(function (y) { return y.key === x.key && y.casterId === x.casterId; });
      });
      var caster = x.conc && !stillUp ? initState.characters.find(function (ch) { return ch.id === x.casterId; }) : null;
      if (caster && caster.conditions) caster.conditions = caster.conditions.filter(function (y) { return !(y.key === "concentrando" && y.spellKey === x.key); });
    });
    return ended.length ? "; " + ended.join(", ") + " acabou" : "";
  }
  function updateTempHp(id, value) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (!c) return;
    c.tempHp = Math.max(0, parseInt(value, 10) || 0);
    saveInit(); renderInit();
  }

  function applyDamage(id) {
    var input = document.getElementById("dmg-" + id);
    var dmg = parseInt(input.value, 10);
    if (isNaN(dmg)) return;
    var target = initState.characters.find(function (x) { return x.id === id; });
    var note = applyHpChange(target, dmg);
    saveInit(); renderInit();
    if (note) showToast(target.name + ": " + note + ".");
  }

  // ---------- multidão ----------
  // Média por cálculo próprio: chance de sucesso no d20 vezes o número de
  // criaturas. A área estima 1 criatura a cada 5 quadrados de 1,5 m.
  // [rótulo do tamanho, área em m²] por formato.
  var MOB_SHAPES = {
    cone: [3, 4.5, 6, 9, 12, 18].map(function (l) { return [l, l * l / 2]; }),
    cubo: [1.5, 3, 4.5, 6, 9, 12, 15].map(function (l) { return [l, l * l]; }),
    circ: [1.5, 3, 4.5, 6, 7.5, 9].map(function (r) { return [r, Math.PI * r * r]; }),
    linha: [[9, 1.5], [18, 1.5], [30, 1.5], [18, 3], [30, 3]].map(function (l) { return [l[0] + " × " + l[1], l[0] * l[1]]; })
  };
  function mobAreaCount(area) { return Math.max(1, Math.round(area / 2.25 / 5)); }
  var ABIL = [["for", "Força"], ["des", "Destreza"], ["con", "Constituição"], ["int", "Inteligência"], ["sab", "Sabedoria"], ["car", "Carisma"]];

  // Chance de tirar `needed` ou mais no d20. Em ataques, 1 sempre erra e 20 sempre acerta.
  function mobRow(needed, mode, isAttack) {
    var p = (21 - needed) / 20;
    p = isAttack ? Math.min(0.95, Math.max(0.05, p)) : Math.min(1, Math.max(0, p));
    return mode === "vant" ? 1 - (1 - p) * (1 - p) : mode === "desv" ? p * p : p;
  }
  function mobSuccesses(p, n) { return { hits: Math.min(n, Math.round(n * p)), frac: Math.round(p * 100) + "%" }; }

  function mobGroups() {
    var map = {};
    initState.characters.forEach(function (c) {
      if (c.type === "player") return;
      var key = c.creatureId || c.name.replace(/\s+\d+$/, "").trim();
      if (!map[key]) map[key] = { key: key, creatureId: c.creatureId || null, name: c.name.replace(/\s+\d+$/, "").trim(), alive: 0, total: 0 };
      map[key].total++;
      if (c.hp == null || c.hp > 0) map[key].alive++;
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }
  function mobAttacks(c) {
    var list = [];
    if (!c) return list;
    ["acoes", "acoesBonus", "reacoes", "lendarias"].forEach(function (k) {
      (c[k] || []).forEach(function (f) {
        // aceita o formato do SRD em inglês e o das fichas traduzidas
        var t = f.texto || "", m = t.match(/(?:Attack\s*Roll|Ataque (?:corpo a corpo|à distância)(?: ou à distância)?):\s*\+\s*(\d+)/i);
        if (!m) return;
        var hit = (t.split(/Hit:|Acerto:/)[1] || "").split(/\.\s/)[0];
        var avg = 0;
        (hit.match(/(\d+)\s*\(\s*\d+d\d+[^)]*\)|^\s*(\d+)\s+(?:[A-Z]|de dano)/g) || []).forEach(function (x) { avg += parseInt(x, 10) || 0; });
        list.push({ nome: f.nome, bonus: parseInt(m[1], 10), avg: avg, dmgText: hit.trim() });
      });
    });
    return list;
  }
  function mobSaveBonus(c, abil) {
    if (!c) return 0;
    var label = { "for": "For", des: "Des", con: "Con", "int": "Int", sab: "Sab", car: "Car" }[abil];
    var m = (c.salvaguardas || "").match(new RegExp(label + "\\s*([+−-])\\s*(\\d+)"));
    if (m) return (m[1] === "+" ? 1 : -1) * parseInt(m[2], 10);
    return abilityMod((c.atributos || {})[abil] || 10);
  }

  var mobEl = { toggle: document.getElementById("initMobToggle"), card: document.getElementById("mobCard"), body: document.getElementById("mobBody") };
  function mobUi() {
    if (!initState.mobUi) initState.mobUi = { mode: "atk", group: "", n: null, atk: 0, bonus: null, ac: 15, adv: "normal", abil: "des", dc: 13, sadv: "normal", shape: "circ", size: "", spread: 0 };
    return initState.mobUi;
  }

  function renderMob() {
    mobEl.toggle.checked = !!initState.mob;
    mobEl.card.hidden = !initState.mob;
    if (!initState.mob) return;
    var u = mobUi();
    mobEl.card.querySelectorAll("[data-mob-mode]").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-mob-mode") === u.mode); });
    var groups = mobGroups();
    if (!groups.some(function (g) { return g.key === u.group; })) { u.group = groups.length ? groups[0].key : ""; u.n = null; }
    var g = groups.find(function (x) { return x.key === u.group; });
    var c = g && g.creatureId ? creatures.find(function (x) { return x.id === g.creatureId; }) : null;
    var n = u.n != null ? u.n : (g ? g.alive : 4);
    var advSel = function (id, val) {
      return '<div class="dur-toggle" id="' + id + '">' + [["vant", "Vantagem"], ["normal", "Normal"], ["desv", "Desvantagem"]].map(function (o) {
        return '<button type="button" class="dur-opt' + (val === o[0] ? " active" : "") + '" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join("") + '</div>';
    };
    var groupField = '<div class="field"><label for="mobGroup">Multidão</label><select id="mobGroup">' +
      (groups.length ? groups.map(function (x) { return '<option value="' + escapeHtml(x.key) + '"' + (x.key === u.group ? " selected" : "") + '>' + escapeHtml(x.name) + ' (' + x.alive + ' de pé)</option>'; }).join("") : '<option value="">Nenhum monstro na Iniciativa</option>') +
      '</select></div>' +
      '<div class="field"><label for="mobN">' + (u.mode === "atk" ? "Quantos atacam" : "Quantos rolam") + '</label><input type="number" id="mobN" min="1" value="' + n + '"></div>';
    var html = "";
    if (u.mode === "atk") {
      var atks = mobAttacks(c);
      var a = atks[u.atk] || null;
      var bonus = u.bonus != null ? u.bonus : (a ? a.bonus : 0);
      var needed = u.ac - bonus;
      var row = mobRow(needed, u.adv, true), res = mobSuccesses(row, n);
      var avg = a ? a.avg : 0;
      html += '<div class="panel-row">' + groupField +
        '<div class="field"><label for="mobAtk">Ataque</label><select id="mobAtk">' + (atks.length ? atks.map(function (x, i) { return '<option value="' + i + '"' + (i === u.atk ? " selected" : "") + '>' + escapeHtml(x.nome) + ' (+' + x.bonus + ')</option>'; }).join("") : '<option value="0">sem ataque na ficha</option>') + '</select></div>' +
        '<div class="field"><label for="mobBonus">Bônus</label><input type="number" id="mobBonus" value="' + bonus + '"></div>' +
        '<div class="field"><label for="mobAc">CA do alvo</label><input type="number" id="mobAc" value="' + u.ac + '"></div>' +
        '</div><div class="cond-duration-row" style="margin-top:12px;"><span class="cdr-label">Jogada</span>' + advSel("mobAdv", u.adv) + '</div>' +
        '<div class="mob-result"><div class="mob-big">' + res.hits + ' <span>de ' + n + ' acertam</span></div>' +
        '<div class="pe-hint">Resultado necessário ' + needed + ' (CA ' + u.ac + ' − bônus ' + bonus + ') · chance de cada um: ' + escapeHtml(res.frac) + '</div>' +
        (a && res.hits ? '<div class="mob-dmg">Dano: ' + res.hits + ' × ' + avg + ' (média de ' + escapeHtml(a.nome) + ') = <b>' + (res.hits * avg) + '</b></div><div class="pe-hint">' + escapeHtml(a.dmgText) + '</div>' : '') +
        '</div>';
    } else if (u.mode === "save") {
      var sb = mobSaveBonus(c, u.abil);
      var neededS = u.dc - sb, rowS = mobRow(neededS, u.sadv, false), resS = mobSuccesses(rowS, n);
      html += '<div class="panel-row">' + groupField +
        '<div class="field"><label for="mobAbil">Salvaguarda de</label><select id="mobAbil">' + ABIL.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === u.abil ? " selected" : "") + '>' + o[1] + '</option>'; }).join("") + '</select></div>' +
        '<div class="field"><label for="mobDc">CD</label><input type="number" id="mobDc" value="' + u.dc + '"></div>' +
        '</div><div class="cond-duration-row" style="margin-top:12px;"><span class="cdr-label">Jogada</span>' + advSel("mobSadv", u.sadv) + '</div>' +
        '<div class="mob-result"><div class="mob-big">' + resS.hits + ' <span>de ' + n + ' passam</span> · ' + (n - resS.hits) + ' <span>falham</span></div>' +
        '<div class="pe-hint">Bônus de ' + (ABIL.find(function (o) { return o[0] === u.abil; })[1]) + ' da ficha: ' + signedStr(sb) + ' · resultado necessário ' + neededS + ' (CD ' + u.dc + ' − ' + (sb < 0 ? '(' + signedStr(sb) + ')' : sb) + ') · chance de cada um: ' + escapeHtml(resS.frac) + '</div>' +
        '<div class="pe-hint">Resistência à Magia ou outra vantagem: marque Vantagem.</div></div>';
    } else {
      var shapes = [["cone", "Cone"], ["cubo", "Cubo"], ["circ", "Esfera, cilindro ou emanação (raio)"], ["linha", "Linha"]];
      var opts = MOB_SHAPES[u.shape];
      var pick = opts.find(function (r) { return String(r[0]) === String(u.size); }) || opts[0];
      u.size = String(pick[0]);
      var base = mobAreaCount(pick[1]), total = Math.max(0, base + (u.spread || 0));
      html += '<div class="panel-row">' +
        '<div class="field"><label for="mobShape">Formato</label><select id="mobShape">' + shapes.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === u.shape ? " selected" : "") + '>' + o[1] + '</option>'; }).join("") + '</select></div>' +
        '<div class="field"><label for="mobSize">Tamanho</label><select id="mobSize">' + opts.map(function (r) { return '<option value="' + r[0] + '"' + (String(r[0]) === String(u.size) ? " selected" : "") + '>' + (u.shape === "circ" ? "raio de " : "") + String(r[0]).replace(/\./g, ",") + ' m</option>'; }).join("") + '</select></div>' +
        '</div><div class="enc-toolbar"><button type="button" class="btn-ghost" id="mobSpread">Espalhados (− 1d3)</button><button type="button" class="btn-ghost" id="mobPacked">Agrupados (+ 1d3)</button><button type="button" class="btn-ghost" id="mobSpreadReset">Zerar ajuste</button></div>' +
        '<div class="mob-result"><div class="mob-big">' + total + ' <span>criaturas na área</span></div>' +
        '<div class="pe-hint">Estimativa pela área (1 criatura a cada 5 quadrados): ' + base + (u.spread ? ' ' + (u.spread > 0 ? '+ ' : '− ') + Math.abs(u.spread) + ' (1d3)' : '') + '. Nunca mais criaturas do que as presentes no combate; seu julgamento vale mais que a conta.</div></div>';
    }
    mobEl.body.innerHTML = html;
    var bind = function (id, ev, fn) { var e = mobEl.body.querySelector("#" + id); if (e) e.addEventListener(ev, fn); };
    var num = function (v, d) { var x = parseInt(v, 10); return isNaN(x) ? d : x; };
    var done = function () { saveInit(); renderMob(); };
    bind("mobGroup", "change", function (e) { u.group = e.target.value; u.n = null; u.atk = 0; u.bonus = null; done(); });
    bind("mobN", "change", function (e) { u.n = Math.max(1, num(e.target.value, 1)); done(); });
    bind("mobAtk", "change", function (e) { u.atk = num(e.target.value, 0); u.bonus = null; done(); });
    bind("mobBonus", "change", function (e) { u.bonus = num(e.target.value, 0); done(); });
    bind("mobAc", "change", function (e) { u.ac = num(e.target.value, 10); done(); });
    bind("mobAbil", "change", function (e) { u.abil = e.target.value; done(); });
    bind("mobDc", "change", function (e) { u.dc = num(e.target.value, 10); done(); });
    bind("mobShape", "change", function (e) { u.shape = e.target.value; u.size = ""; u.spread = 0; done(); });
    bind("mobSize", "change", function (e) { u.size = e.target.value; u.spread = 0; done(); });
    bind("mobSpread", "click", function () { u.spread = -rollDieN(3); done(); });
    bind("mobPacked", "click", function () { u.spread = rollDieN(3); done(); });
    bind("mobSpreadReset", "click", function () { u.spread = 0; done(); });
    mobEl.body.querySelectorAll("#mobAdv [data-v], #mobSadv [data-v]").forEach(function (b) {
      b.addEventListener("click", function () { if (b.parentNode.id === "mobAdv") u.adv = b.getAttribute("data-v"); else u.sadv = b.getAttribute("data-v"); done(); });
    });
  }
  mobEl.toggle.addEventListener("change", function () { initState.mob = mobEl.toggle.checked; saveInit(); renderMob(); });
  mobEl.card.querySelectorAll("[data-mob-mode]").forEach(function (b) {
    b.addEventListener("click", function () { mobUi().mode = b.getAttribute("data-mob-mode"); saveInit(); renderMob(); });
  });

  // ---------- conditions ----------
  function charName(id) {
    var ch = initState.characters.find(function (x) { return x.id === id; });
    return ch ? ch.name : null;
  }

  function conditionChipHtml(charId, cond, removable) {
    var def = effectDef(cond);
    var durLabel = cond.durationType === "scene" ? "" : (cond.turnsLeft + (cond.turnsLeft === 1 ? " rodada" : " rodadas"));
    var xBtn = removable
      ? '<button type="button" class="chip-x" data-remove-cond-char="' + charId + '" data-remove-cond-iid="' + cond.iid + '" aria-label="Remover ' + escapeHtml(def.name) + '">&times;</button>'
      : "";
    var titleText = def.desc || "";
    var caster = cond.casterId != null ? charName(cond.casterId) : null;
    var label = escapeHtml(def.name);
    if (def.spell) {
      // Magia: mostra de quem é, que é o que decide quando ela acaba.
      if (def.spell.conc) label += ' <span class="chip-conc" title="Exige Concentração">C</span>';
      if (caster && cond.casterId !== charId) label += ' <span class="chip-by">' + escapeHtml(caster) + '</span>';
      if (caster) titleText += " · Conjurada por " + caster + (cond.conc ? " (acaba se perder a Concentração)" : "");
    } else if (cond.key === "concentrando" && cond.spellKey && SPELLS_BY_KEY[cond.spellKey]) {
      label += ' <span class="chip-by">' + escapeHtml(SPELLS_BY_KEY[cond.spellKey].name) + '</span>';
    }
    if (cond.durationType === "turns" && cond.casterId != null) {
      titleText += " · Conta no turno de " + (caster || "quem já saiu do combate");
    }
    return '<span class="cond-chip' + (def.spell ? " is-spell" : "") + (cond.custom ? " is-custom" : "") + '" style="--chip-color:var(' + def.color + ')" title="' + escapeHtml(titleText) + '">' +
      '<span class="chip-icon">' + def.icon + '</span>' + label +
      (cond.level ? ' ' + cond.level : '') +
      (cond.caDelta ? ' <span class="chip-mod">' + signedStr(cond.caDelta) + ' CA</span>' : '') +
      (cond.hpDelta ? ' <span class="chip-mod">' + signedStr(cond.hpDelta) + ' PV</span>' : '') +
      (durLabel ? ' <b>' + durLabel + '</b>' : '') + xBtn + '</span>';
  }

  function wireConditionRemovers(container) {
    container.querySelectorAll("[data-remove-cond-char]").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var charId = parseInt(btn.getAttribute("data-remove-cond-char"), 10);
        var iid = btn.getAttribute("data-remove-cond-iid");
        removeConditionFromCharacter(charId, iid);
      });
    });
  }

  function refreshPickerIfOpen(charId) {
    if (el.modalOverlay.hidden) return;
    var s = el.modalBody.querySelector("#condSearchInput");
    renderConditionPicker(charId, s ? s.value : "");
    var ns = el.modalBody.querySelector("#condSearchInput");
    if (ns) ns.focus();
  }

  function newEffectId() { return Date.now() + Math.floor(Math.random() * 1000); }

  function addConditionToCharacter(charId, key, casterId) {
    var c = initState.characters.find(function (x) { return x.id === charId; });
    if (!c) return;
    if (!c.conditions) c.conditions = [];
    if (SPELLS_BY_KEY[key]) { addSpellEffect(c, SPELLS_BY_KEY[key], casterId); return; }
    var def = CONDITIONS_BY_KEY[key];
    var stacked = def && def.stacks ? c.conditions.find(function (x) { return x.key === key; }) : null;
    if (stacked) {
      stacked.level = Math.min(6, (stacked.level || 1) + 1);
      saveInit(); renderInit();
      refreshPickerIfOpen(charId);
      return;
    }
    var entry = {
      iid: newEffectId(),
      key: key,
      durationType: pendingDuration.type,
      casterId: casterId != null ? casterId : null
    };
    if (def && def.stacks) { entry.level = 1; entry.durationType = "scene"; }
    else if (pendingDuration.type === "turns") entry.turnsLeft = pendingDuration.turns;
    c.conditions.push(entry);
    var modNote = applyEffectMods(c, entry);
    saveInit(); renderInit();
    refreshPickerIfOpen(charId);
    if (modNote) showToast(c.name + " — " + def.name + ": " + modNote + ".");
  }

  // Texto livre: qualquer efeito específico que não está nas listas.
  function addCustomEffect(charId, text, casterId) {
    var c = initState.characters.find(function (x) { return x.id === charId; });
    text = String(text || "").trim();
    if (!c || !text) return;
    if (!c.conditions) c.conditions = [];
    var entry = { iid: newEffectId(), key: "custom", custom: true, text: text.slice(0, 80), durationType: pendingDuration.type, casterId: casterId != null ? casterId : null };
    if (pendingDuration.type === "turns") entry.turnsLeft = pendingDuration.turns;
    c.conditions.push(entry);
    saveInit(); renderInit();
    refreshPickerIfOpen(charId);
  }

  // A magia entra com a duração do livro (1 minuto = 10 rodadas, contadas no
  // turno do conjurador; 10 minutos ou mais fica até remover). Se for de
  // Concentração, o conjurador ganha "Concentrando" e larga a magia de
  // Concentração anterior, como manda a regra.
  function addSpellEffect(target, sp, casterId) {
    var caster = casterId != null ? initState.characters.find(function (x) { return x.id === casterId; }) : null;
    if (target.conditions.some(function (x) { return x.key === sp.key && x.casterId === (caster ? caster.id : null); })) {
      showToast(target.name + " já está sob " + sp.name + ".");
      return;
    }
    var dropped = [];
    if (sp.conc && caster) {
      dropped = endConcentration(caster.id, sp.key);
      // Alvos seguintes da mesma conjuração herdam o tempo que resta.
      var running = (caster.conditions || []).find(function (x) { return x.key === "concentrando" && x.spellKey === sp.key; });
      if (!running) {
        if (!caster.conditions) caster.conditions = [];
        caster.conditions = caster.conditions.filter(function (x) { return x.key !== "concentrando"; });
        running = { iid: newEffectId(), key: "concentrando", spellKey: sp.key, casterId: caster.id, durationType: sp.rounds ? "turns" : "scene" };
        if (sp.rounds) running.turnsLeft = sp.rounds;
        caster.conditions.push(running);
      }
    }
    var entry = { iid: newEffectId() + 1, key: sp.key, casterId: caster ? caster.id : null, durationType: sp.rounds ? "turns" : "scene" };
    if (sp.rounds) entry.turnsLeft = (running && running.turnsLeft) || sp.rounds;
    if (sp.conc) entry.conc = true;
    target.conditions.push(entry);
    var modNote = applyEffectMods(target, entry);
    saveInit(); renderInit();
    refreshPickerIfOpen(target.id);
    if (modNote) showToast(target.name + " — " + sp.name + ": " + modNote + ".");
    if (dropped.length) showToast(caster.name + " trocou de Concentração: " + dropped.join(", ") + " acabou.");
  }

  // Tira de todo mundo as magias de Concentração desse conjurador (menos
  // `exceptKey`, a que ele acabou de conjurar). Devolve os nomes encerrados.
  function endConcentration(casterId, exceptKey) {
    var names = [];
    initState.characters.forEach(function (ch) {
      if (!ch.conditions) return;
      ch.conditions = ch.conditions.filter(function (x) {
        if (!x.conc || x.casterId !== casterId || x.key === exceptKey) return true;
        var sp = SPELLS_BY_KEY[x.key];
        if (sp && names.indexOf(sp.name) === -1) names.push(sp.name);
        undoEffectMods(ch, x);
        return false;
      });
    });
    return names;
  }

  function removeConditionFromCharacter(charId, iid) {
    var c = initState.characters.find(function (x) { return x.id === charId; });
    if (!c || !c.conditions) return;
    var gone = c.conditions.find(function (cond) { return String(cond.iid) === String(iid); });
    if (gone) undoEffectMods(c, gone);
    c.conditions = c.conditions.filter(function (cond) { return String(cond.iid) !== String(iid); });
    var ended = gone && gone.key === "concentrando" ? endConcentration(charId, null) : [];
    saveInit(); renderInit();
    refreshPickerIfOpen(charId);
    if (ended.length) showToast("Concentração de " + c.name + " encerrada: " + ended.join(", ") + " acabou.");
  }

  // Called every time a new combatant's turn starts. A turn-based condition
  // counts down only when play reaches the turn of whoever inflicted it —
  // not simply at the top of the initiative order. Conditions with no
  // recorded caster (or whose caster left combat) fall back to ticking on
  // the top-of-order wrap, so nothing gets stuck forever.
  function tickConditionsForActor(actorId, isRoundWrap, log) {
    initState.characters.forEach(function (c) {
      if (!c.conditions || !c.conditions.length) return;
      c.conditions = c.conditions.filter(function (cond) {
        if (cond.durationType !== "turns") return true;
        var casterStillHere = cond.casterId != null && initState.characters.some(function (x) { return x.id === cond.casterId; });
        var shouldTick = cond.casterId != null
          ? (casterStillHere ? cond.casterId === actorId : isRoundWrap)
          : isRoundWrap;
        if (shouldTick) {
          if (cond.turnsLeft <= 1) log.gone.push({ c: c.id, cond: JSON.parse(JSON.stringify(cond)) });
          else log.ticks.push([c.id, cond.iid]);
          cond.turnsLeft -= 1;
          if (cond.turnsLeft <= 0) undoEffectMods(c, cond);
          return cond.turnsLeft > 0;
        }
        return true;
      });
    });
  }

  function renderConditionPicker(charId, filterText) {
    var c = initState.characters.find(function (x) { return x.id === charId; });
    if (!c) return;
    if (!c.conditions) c.conditions = [];
    filterText = filterText || "";
    var q = foldText(filterText);
    var onSpells = pendingPickerTab === "spell";

    var html = "";
    html += '<h3 class="picker-title">Condições e efeitos — ' + escapeHtml(c.name) + '</h3>';

    if (c.conditions.length) {
      html += '<div class="picker-current">' + c.conditions.map(function (cond) {
        return conditionChipHtml(charId, cond, true);
      }).join("") + '</div>';
    }

    html += '<div class="cond-duration-row">' +
      '<span class="cdr-label">Causado por</span>' +
      '<select id="condCasterSelect" class="cond-caster-select">' +
      '<option value=""' + (pendingCasterId === null ? " selected" : "") + '>Ninguém específico (conta na virada da rodada)</option>' +
      initState.characters.map(function (ch) {
        return '<option value="' + ch.id + '"' + (pendingCasterId === ch.id ? " selected" : "") + '>' + escapeHtml(ch.name) + '</option>';
      }).join("") +
      '</select></div>';

    html += '<div class="picker-tabs" role="tablist">' +
      '<button type="button" class="picker-tab' + (!onSpells ? " active" : "") + '" data-picker-tab="cond">Condições <small>' + CONDITIONS.length + '</small></button>' +
      '<button type="button" class="picker-tab' + (onSpells ? " active" : "") + '" data-picker-tab="spell">Magias <small>' + SPELLS.length + '</small></button>' +
      '</div>';

    if (!onSpells) {
      html += '<div class="cond-duration-row">' +
        '<span class="cdr-label">Duração ao aplicar</span>' +
        '<div class="dur-toggle">' +
        '<button type="button" class="dur-opt' + (pendingDuration.type === "turns" ? " active" : "") + '" data-dur="turns">Rodadas</button>' +
        '<button type="button" class="dur-opt' + (pendingDuration.type === "scene" ? " active" : "") + '" data-dur="scene">Até remover</button>' +
        '</div>' +
        '<input type="number" id="condTurnsInput" min="1" value="' + pendingDuration.turns + '" class="init-num"' + (pendingDuration.type === "scene" ? " hidden" : "") + '>' +
        '</div>';
      html += '<div class="cond-free-row">' +
        '<input type="text" id="condFreeInput" class="cond-search" maxlength="80" placeholder="Texto livre: qualquer efeito específico (ex.: marcado pelo ladino)">' +
        '<button type="button" class="btn-ghost" id="condFreeBtn">Adicionar</button></div>';
    } else {
      html += '<p class="pe-hint picker-hint">A magia entra com a duração dela, contada no turno de quem conjurou. As de Concentração somem de todos os alvos quando você tira o "Concentrando" do conjurador.</p>';
    }

    html += '<input type="text" id="condSearchInput" class="cond-search" placeholder="' + (onSpells ? "Buscar magia…" : "Buscar condição…") + '" value="' + escapeHtml(filterText) + '">';

    if (!onSpells) {
      html += '<div class="cond-grid" id="condGrid">' + CONDITIONS.map(function (def) {
        var hidden = q && foldText(def.name + " " + (def.alias || "")).indexOf(q) === -1;
        return '<button type="button" class="cond-opt" style="--chip-color:var(' + def.color + ')" data-cond-key="' + def.key + '"' + (hidden ? " hidden" : "") + '>' +
          '<span class="chip-icon">' + def.icon + '</span>' +
          '<span class="co-text"><b>' + escapeHtml(def.name) + '</b><small>' + escapeHtml(def.desc) + '</small></span>' +
          '</button>';
      }).join("") + '</div>';
    } else {
      // Sem busca: só as mais usadas em combate (as que têm lembrete).
      // Buscando: todas as magias com duração do SRD 5.2.1.
      var list = SPELLS.filter(function (sp) {
        if (pendingConcFilter === "conc" && !sp.conc) return false;
        if (pendingConcFilter === "noconc" && sp.conc) return false;
        return q ? foldText(sp.name).indexOf(q) !== -1 : !!sp.desc;
      });
      html += '<div class="cond-duration-row"><div class="dur-toggle">' +
        [["all", "Todas"], ["conc", "Concentração"], ["noconc", "Sem concentração"]].map(function (o) {
          return '<button type="button" class="dur-opt' + (pendingConcFilter === o[0] ? " active" : "") + '" data-conc-filter="' + o[0] + '">' + o[1] + '</button>';
        }).join("") + '</div></div>';
      html += '<div class="cond-grid spell-grid" id="condGrid">' + (list.length ? list.map(function (sp) {
        return '<button type="button" class="cond-opt" style="--chip-color:var(--nd-extreme)" data-cond-key="' + sp.key + '">' +
          '<span class="chip-icon">✦</span>' +
          '<span class="co-text"><b>' + escapeHtml(sp.name) + '</b>' +
          '<span class="conc-badge' + (sp.conc ? " is-conc" : "") + '">' + (sp.conc ? "Concentração" : "Sem concentração") + '</span>' +
          '<small class="co-meta">' + escapeHtml(spellMeta(sp)) + '</small>' +
          (sp.desc ? '<small>' + escapeHtml(sp.desc) + '</small>' : '') + '</span>' +
          '</button>';
      }).join("") : '<div class="pick-empty">Nenhuma magia com esse nome. Use o texto livre na aba Condições.</div>') + '</div>';
      if (!q) html += '<p class="pe-hint picker-hint">Mostrando ' + list.length + ' das mais usadas em combate. Busque pelo nome para ver todas as ' + SPELLS.length + '.</p>';
    }

    el.modalBody.innerHTML = html;

    el.modalBody.querySelectorAll("[data-picker-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        pendingPickerTab = btn.getAttribute("data-picker-tab");
        renderConditionPicker(charId, "");
        var ns = el.modalBody.querySelector("#condSearchInput");
        if (ns) ns.focus();
      });
    });
    el.modalBody.querySelectorAll("[data-conc-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        pendingConcFilter = btn.getAttribute("data-conc-filter");
        refreshPickerIfOpen(charId);
      });
    });
    el.modalBody.querySelectorAll("[data-dur]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        pendingDuration.type = btn.getAttribute("data-dur");
        refreshPickerIfOpen(charId);
      });
    });
    var turnsInput = el.modalBody.querySelector("#condTurnsInput");
    if (turnsInput) turnsInput.addEventListener("change", function () {
      pendingDuration.turns = Math.max(1, parseInt(turnsInput.value, 10) || 1);
    });
    var casterSelect = el.modalBody.querySelector("#condCasterSelect");
    if (casterSelect) casterSelect.addEventListener("change", function () {
      pendingCasterId = casterSelect.value !== "" ? parseInt(casterSelect.value, 10) : null;
    });
    var freeInput = el.modalBody.querySelector("#condFreeInput");
    var freeBtn = el.modalBody.querySelector("#condFreeBtn");
    if (freeInput && freeBtn) {
      var addFree = function () {
        if (!freeInput.value.trim()) { flashInvalid(freeInput); return; }
        addCustomEffect(charId, freeInput.value, pendingCasterId);
      };
      freeBtn.addEventListener("click", addFree);
      freeInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addFree(); } });
    }

    var searchInput = el.modalBody.querySelector("#condSearchInput");
    searchInput.addEventListener("input", function () {
      if (onSpells) {
        // a lista de magias muda de tamanho com a busca: redesenha e devolve o cursor
        var v = searchInput.value;
        renderConditionPicker(charId, v);
        var ns = el.modalBody.querySelector("#condSearchInput");
        if (ns) { ns.focus(); ns.setSelectionRange(v.length, v.length); }
        return;
      }
      var sq = foldText(searchInput.value);
      el.modalBody.querySelectorAll(".cond-opt").forEach(function (btn) {
        var def = CONDITIONS_BY_KEY[btn.getAttribute("data-cond-key")];
        btn.hidden = !!sq && foldText(def.name + " " + (def.alias || "")).indexOf(sq) === -1;
      });
    });

    el.modalBody.querySelectorAll("[data-cond-key]").forEach(function (btn) {
      btn.addEventListener("click", function () { addConditionToCharacter(charId, btn.getAttribute("data-cond-key"), pendingCasterId); });
    });

    wireConditionRemovers(el.modalBody);
  }

  function openConditionPicker(charId) {
    pendingCasterId = (initState.currentTurn !== -1 && initState.characters[initState.currentTurn])
      ? initState.characters[initState.currentTurn].id
      : charId;
    renderConditionPicker(charId, "");
    showModalOverlay(el.modalBody.querySelector("#condSearchInput"));
  }

  function updateInitiative(id, value) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (c) { c.initiative = value !== "" ? parseInt(value, 10) : ""; saveInit(); }
  }
  function updateColor(id, value) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (c) { c.color = value; saveInit(); }
  }
  function updateCa(id, value) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    if (c) { c.ca = value !== "" ? (parseInt(value, 10) || 0) : null; saveInit(); }
  }
  function resetCa(id) {
    var c = initState.characters.find(function (x) { return x.id === id; });
    var base = c && c.creatureId ? creatures.find(function (x) { return x.id === c.creatureId; }) : null;
    if (!c || !base || base.ca == null) return;
    c.ca = base.ca + activeCaDelta(c);
    saveInit(); renderInit();
  }

  function sortByInitiative() {
    initState.characters.forEach(function (c) { c.initiative = parseInt(c.initiative, 10) || 0; });
    // Empate: maior bônus de iniciativa primeiro.
    initState.characters.sort(function (a, b) { return b.initiative - a.initiative || (b.initBonus || 0) - (a.initBonus || 0); });
  }

  // d20 + bônus (mod. de Des do bestiário) para cada não-jogador que ainda
  // está sem iniciativa. Jogadores rolam os próprios dados.
  initEl.rollBtn.addEventListener("click", function () {
    var rolled = rollMonsterInitiative();
    if (!rolled) { showToast("Todos os monstros já têm iniciativa."); return; }
    if (initState.currentTurn !== -1) resortKeepingActive(sortByInitiative);
    saveInit(); renderInit();
    showToast("Iniciativa rolada para " + rolled + " monstro(s).");
  });
  function rollMonsterInitiative() {
    var rolled = 0;
    initState.characters.forEach(function (c) {
      if (c.type === "player" || (c.initiative !== "" && c.initiative != null)) return;
      c.initiative = 1 + Math.floor(Math.random() * 20) + (c.initBonus || 0);
      rolled++;
    });
    return rolled;
  }
  function resetCombatKeepingPlayers() {
    initState.characters = initState.characters.filter(function (c) { return c.type === "player"; });
    initState.characters.forEach(function (c) { c.conditions = []; c.initiative = ""; });
    initState.currentTurn = -1;
    initState.round = 0;
    initState.turnLog = [];
  }

  function isDown(c) { return c.type !== "player" && c.hp != null && c.hp <= 0; }
  function startCombat() {
    if (!initState.characters.length) { showToast("Adicione alguém ao combate primeiro."); return; }
    if (document.activeElement) document.activeElement.blur();
    sortByInitiative();
    initState.currentTurn = Math.max(0, initState.characters.findIndex(function (c) { return !isDown(c); }));
    initState.round = 1;
    initState.turnLog = [];
    initEl.addCard.open = false;
    saveInit(); renderInit();
  }
  initEl.startBtn.addEventListener("click", startCombat);
  armConfirm(initEl.restartBtn, "Voltar à rodada 1?", startCombat);
  initEl.undoBtn.addEventListener("click", undoCombat);

  // Pula monstros com 0 PV, mas conta as durações presas ao turno deles.
  initEl.nextBtn.addEventListener("click", function () {
    var n = initState.characters.length;
    if (!n || initState.currentTurn === -1) return;
    if (document.activeElement && document.activeElement.tagName === "BUTTON") document.activeElement.blur();
    var i = initState.currentTurn, log = { from: initState.characters[i].id, round: initState.round || 1, ticks: [], gone: [] };
    for (var step = 0; step < n; step++) {
      i = (i + 1) % n;
      tickConditionsForActor(initState.characters[i].id, i === 0, log);
      if (i === 0) initState.round = (initState.round || 1) + 1;
      if (!isDown(initState.characters[i])) break;
    }
    initState.currentTurn = i;
    initState.turnLog = (initState.turnLog || []).concat(log).slice(-20);
    saveInit(); renderInit();
  });

  // Volta um turno e devolve as durações que tinham andado. Dano e outras
  // mudanças feitas no meio ficam: para essas existe o Desfazer.
  initEl.prevBtn.addEventListener("click", function () {
    var n = initState.characters.length;
    if (!n || initState.currentTurn === -1) return;
    if (document.activeElement) document.activeElement.blur();
    function byId(id) { return initState.characters.find(function (c) { return c.id === id; }); }
    var log = (initState.turnLog || []).slice(-1)[0];
    if (log) {
      initState.turnLog = initState.turnLog.slice(0, -1);
      log.ticks.forEach(function (x) {
        var c = byId(x[0]), cond = c && c.conditions.find(function (y) { return y.iid === x[1]; });
        if (cond) cond.turnsLeft += 1;
      });
      log.gone.forEach(function (x) {
        var c = byId(x.c);
        if (!c) return;
        var cond = JSON.parse(JSON.stringify(x.cond));
        delete cond.dead; cond.caDelta = 0;
        if (cond.hpDelta && c.hp != null) { c.hp += cond.hpDelta; if (c.hpMax != null) c.hpMax += cond.hpDelta; }
        c.conditions.push(cond);
        syncCa(c);
      });
    }
    var from = log ? initState.characters.findIndex(function (c) { return c.id === log.from; }) : -1;
    if (from !== -1) { initState.currentTurn = from; initState.round = log.round; }
    else if (initState.currentTurn > 0) initState.currentTurn--;
    else if (initState.round > 1) { initState.currentTurn = n - 1; initState.round--; }
    saveInit(); renderInit();
  });

  armConfirm(initEl.clearBtn, "Clique de novo para confirmar", function () {
    resetCombatKeepingPlayers();
    cancelEditing();
    initEl.addCard.open = true;
    saveInit(); renderInit();
    showToast("Combate limpo.", { label: "Desfazer", run: undoThis() });
  });

  function handleInitTab(event, currentIndex) {
    if (event.key !== "Tab") return;
    event.preventDefault();
    var inputs = document.querySelectorAll(".init-num");
    var dir = event.shiftKey ? -1 : 1;
    var next = currentIndex + dir;
    if (next >= 0 && next < inputs.length) inputs[next].focus();
    else initEl.name.focus();
  }

  document.addEventListener("keydown", function (e) {
    if (!tabs.iniciativa.view.classList.contains("active") || !el.modalOverlay.hidden) return;
    var a = document.activeElement, onPage = !a || a === document.body;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && (onPage || a.tagName !== "INPUT")) { e.preventDefault(); undoCombat(); return; }
    if (e.key !== "Enter" || e.defaultPrevented || e.repeat) return;
    if (initEl.form.contains(a)) {
      if (a.tagName !== "BUTTON") { e.preventDefault(); saveCharacterForm(); }
      return;
    }
    if (!onPage && a.classList.contains("dmg-input")) {
      var dmgId = a.id;
      applyDamage(parseInt(dmgId.split("-")[1], 10));
      var again = document.getElementById(dmgId);
      if (again) again.focus();
      return;
    }
    // Enter num campo só confirma o campo; passa o turno apenas quando não
    // há nada em foco.
    if (!onPage) { if (a.tagName === "INPUT" && a.type !== "checkbox" && a.type !== "color") a.blur(); return; }
    if (initState.currentTurn !== -1) initEl.nextBtn.click();
  });

  var typeLabels = { player: "Jogador", minion: "Lacaio", boss: "Monstro" };

  function renderInit() {
    renderMob();
    initEl.body.innerHTML = "";
    var running = initState.currentTurn !== -1;
    initEl.startBtn.hidden = running;
    initEl.restartBtn.hidden = !running;
    initEl.turnBar.hidden = !running;
    initEl.prevBtn.disabled = running && initState.currentTurn === 0 && (initState.round || 1) <= 1 && !(initState.turnLog || []).length;
    initEl.turnName.textContent = running && initState.characters[initState.currentTurn] ? initState.characters[initState.currentTurn].name : "";
    updateUndoBtn();
    initEl.roundPill.textContent = "Rodada " + (initState.round || 1);
    var total = initState.characters.length;
    initEl.empty.hidden = total > 0;
    document.getElementById("initTable").hidden = !total;
    renderInitPlayers();
    if (!total) { renderEncPlayers(); return; }

    var isActive = initState.currentTurn !== -1;
    var frag = document.createDocumentFragment();

    initState.characters.forEach(function (c, index) {
      var tr = document.createElement("tr");
      if (index === initState.currentTurn) tr.className = "active-turn";
      if (isDown(c)) tr.classList.add("is-down");
      var sheet = playerOf(c);

      var typeDot = document.createElement("td");
      typeDot.innerHTML = '<span class="type-dot" style="background:' + escapeHtml(c.color || defaultColors[c.type]) + '" title="' + escapeHtml(typeLabels[c.type] || c.type) + '"></span>';

      var nameTd = document.createElement("td");
      nameTd.innerHTML =
        '<div class="pawn-name">' +
        '<input type="color" class="pawn-swatch" value="' + escapeHtml(c.color || defaultColors[c.type]) + '" data-color-id="' + c.id + '" title="Cor do peão">' +
        (sheet ? '<button type="button" class="pawn-link" data-sheet-id="' + escapeHtml(sheet.id) + '" title="Ver ficha">' + escapeHtml(c.name) + '</button>' : '<span>' + escapeHtml(c.name) + '</span>') + '</div>';

      var hpTd = document.createElement("td");
      if (c.type !== "player" && c.hp != null) {
        var bloodied = c.hpMax ? c.hp <= c.hpMax / 2 : false;
        hpTd.innerHTML =
          '<div class="hp-cell"><span class="hp-val' + (c.hp === 0 ? " hp-down" : bloodied ? " hp-bloodied" : "") + '">' + c.hp + '</span>' +
          (c.hpMax != null ? '<span class="hp-max">/' + c.hpMax + '</span>' : '') +
          '<input type="number" min="0" class="temp-input' + (c.tempHp > 0 ? " has-temp" : "") + '" value="' + (c.tempHp > 0 ? c.tempHp : "") + '" placeholder="PVT" data-temp-id="' + c.id + '" title="PV Temporários — o dano sai daqui primeiro; não acumulam" aria-label="PV Temporários de ' + escapeHtml(c.name) + '">' +
          '<input type="number" class="dmg-input" id="dmg-' + c.id + '" placeholder="Dano" title="Dano (negativo cura)">' +
          '<button type="button" class="btn-dmg" data-dmg-id="' + c.id + '" title="Aplicar dano (negativo cura)" aria-label="Aplicar dano">−</button></div>';
      } else {
        hpTd.textContent = "—";
      }

      var caTd = document.createElement("td");
      var baseCreature = c.creatureId ? creatures.find(function (x) { return x.id === c.creatureId; }) : null;
      var baseCa = baseCreature && baseCreature.ca != null ? baseCreature.ca : null;
      var caFx = activeCaDelta(c);
      caTd.innerHTML =
        '<div class="cd-cell">' +
        '<input type="number" class="cd-num' + (caFx ? " ca-fx" : "") + '" value="' + (c.ca != null ? c.ca : "") + '" placeholder="—" data-ca-id="' + c.id + '" title="' + (caFx ? "CA com efeitos ativos (" + signedStr(caFx) + ")" : "CA atual — magias e cobertura da lista ajustam sozinhas") + '">' +
        (baseCa != null && baseCa + caFx !== c.ca ? '<button type="button" class="btn-cd-reset" data-careset-id="' + c.id + '" title="Voltar pra CA base (' + baseCa + (caFx ? " " + signedStr(caFx) + " dos efeitos" : "") + ')">↺</button>' : "") +
        '</div>';

      var condTd = document.createElement("td");
      var chipsHtml = (c.conditions || []).map(function (cond) { return conditionChipHtml(c.id, cond, true); }).join("");
      condTd.innerHTML =
        '<div class="cond-cell"><div class="cond-chips">' + chipsHtml + '</div>' +
        '<button type="button" class="cond-add-btn" data-cond-add="' + c.id + '" title="Adicionar condição, magia ou efeito" aria-label="Adicionar condição ou efeito a ' + escapeHtml(c.name) + '">+</button></div>' +
        '<input type="text" class="cond-note" maxlength="120" value="' + escapeHtml(c.note || "") + '" data-note-id="' + c.id + '" placeholder="anotação…" aria-label="Anotação de ' + escapeHtml(c.name) + '">';

      var initTd = document.createElement("td");
      initTd.innerHTML = '<input type="number" class="init-num" value="' + escapeHtml(String(c.initiative)) + '" data-init-id="' + c.id + '" data-init-idx="' + index + '"' + (isActive ? " disabled" : "") +
        (c.type !== "player" ? ' title="Bônus de iniciativa ' + signedStr(c.initBonus || 0) + '"' : '') + '>';

      var hasStatRef = c.creatureId && creatures.some(function (x) { return x.id === c.creatureId; });

      var actTd = document.createElement("td");
      actTd.innerHTML =
        '<div class="row-actions">' +
        (hasStatRef ? '<button type="button" class="ra-stats" data-statref-id="' + c.id + '" title="Ver ficha (ações, resistências, atributos…)">📖</button>' : "") +
        (sheet ? '<button type="button" class="ra-stats" data-sheet-id="' + escapeHtml(sheet.id) + '" title="Ver ficha do player" aria-label="Ver ficha de ' + escapeHtml(c.name) + '">📖</button>' : "") +
        '<button type="button" data-edit-id="' + c.id + '" title="Editar">✎</button>' +
        '<button type="button" data-dup-id="' + c.id + '" title="Duplicar">⧉</button>' +
        '<button type="button" class="ra-remove" data-remove-id="' + c.id + '" title="Remover">×</button>' +
        '</div>';

      typeDot.className = "c-dot"; nameTd.className = "c-name"; hpTd.className = "c-hp"; caTd.className = "c-ca";
      condTd.className = "c-cond"; initTd.className = "c-init"; actTd.className = "c-act";
      if (c.type === "player" || c.hp == null) hpTd.classList.add("no-hp");
      tr.appendChild(typeDot); tr.appendChild(nameTd); tr.appendChild(hpTd);
      tr.appendChild(caTd);
      tr.appendChild(condTd); tr.appendChild(initTd); tr.appendChild(actTd);
      frag.appendChild(tr);
    });

    initEl.body.appendChild(frag);

    initEl.body.querySelectorAll("[data-color-id]").forEach(function (i) {
      i.addEventListener("change", function () { updateColor(parseInt(i.getAttribute("data-color-id"), 10), i.value); renderInit(); });
    });
    initEl.body.querySelectorAll("[data-cond-add]").forEach(function (btn) {
      btn.addEventListener("click", function () { openConditionPicker(parseInt(btn.getAttribute("data-cond-add"), 10)); });
    });
    wireConditionRemovers(initEl.body);
    initEl.body.querySelectorAll("[data-temp-id]").forEach(function (i) {
      i.addEventListener("change", function () { updateTempHp(parseInt(i.getAttribute("data-temp-id"), 10), i.value); });
    });
    initEl.body.querySelectorAll("[data-note-id]").forEach(function (i) {
      // grava a cada tecla, sem redesenhar a tabela (senão perde o foco)
      i.addEventListener("input", function () {
        var ch = initState.characters.find(function (x) { return x.id === parseInt(i.getAttribute("data-note-id"), 10); });
        if (ch) { ch.note = i.value; saveInit("note:" + ch.id); }
      });
    });
    initEl.body.querySelectorAll("[data-init-id]").forEach(function (i) {
      i.addEventListener("change", function () { updateInitiative(parseInt(i.getAttribute("data-init-id"), 10), i.value); });
      i.addEventListener("keydown", function (e) { handleInitTab(e, parseInt(i.getAttribute("data-init-idx"), 10)); });
    });
    initEl.body.querySelectorAll("[data-dmg-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { applyDamage(parseInt(btn.getAttribute("data-dmg-id"), 10)); });
    });
    initEl.body.querySelectorAll("[data-ca-id]").forEach(function (i) {
      i.addEventListener("change", function () { updateCa(parseInt(i.getAttribute("data-ca-id"), 10), i.value); renderInit(); });
    });
    initEl.body.querySelectorAll("[data-careset-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { resetCa(parseInt(btn.getAttribute("data-careset-id"), 10)); });
    });
    initEl.body.querySelectorAll("[data-statref-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { openCombatStatRef(parseInt(btn.getAttribute("data-statref-id"), 10)); });
    });
    initEl.body.querySelectorAll("[data-sheet-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { openPlayerSheet(btn.getAttribute("data-sheet-id")); });
    });
    initEl.body.querySelectorAll("[data-edit-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { editCharacter(parseInt(btn.getAttribute("data-edit-id"), 10)); });
    });
    initEl.body.querySelectorAll("[data-dup-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { duplicateCharacter(parseInt(btn.getAttribute("data-dup-id"), 10)); });
    });
    initEl.body.querySelectorAll("[data-remove-id]").forEach(function (btn) {
      btn.addEventListener("click", function () { removeCharacter(parseInt(btn.getAttribute("data-remove-id"), 10)); });
    });

    renderEncPlayers();
  }

  // =====================================================================
  // PLANEJAMENTO — sessões (roteiro + inimigos), sincronizado via Claude
  // =====================================================================
  // Pristine copy of the static shell (header/nav/all four views/footer/
  // modal/toast-stack), captured before any render() call has populated
  // the dynamic containers — this is what buildFullDocument() rebuilds a
  // full page from. Script tags are excluded (they're reattached with
  // fresh content when the document is reconstructed).
  var BODY_SHELL_HTML = (function captureShell() {
    var parts = [];
    Array.prototype.forEach.call(document.body.children, function (node) {
      // title/meta/style/link são regenerados por buildFullDocument; o
      // resto é o shell estático da página.
      if (/^(SCRIPT|TITLE|META|STYLE|LINK)$/.test(node.tagName)) return;
      parts.push(node.outerHTML);
    });
    return parts.join("\n");
  })();

  var planState = { sessions: [], players: [], activeSessionId: null };
  var planDirty = false;
  var planPartyEditOpen = false;
  var planRoteiroMode = "preview"; // "edit" | "preview" — abre na Prévia
  // Onde a pessoa estava (sessão, modo, cursor), para uma recarga no meio da
  // escrita não tirar ninguém do lugar.
  var planUi = {};
  try { planUi = JSON.parse(storage.get("mesa-plan-ui") || "{}") || {}; } catch (e) {}
  if (planUi.mode === "edit" && Date.now() - planUi.at < 15 * 60000) planRoteiroMode = "edit";
  function savePlanUi() {
    var ta = document.getElementById("fRoteiro"), focused = ta && document.activeElement === ta;
    storage.set("mesa-plan-ui", JSON.stringify({
      id: planState.activeSessionId, mode: planRoteiroMode, at: Date.now(),
      y: tabs.planejamento.view.classList.contains("active") ? window.scrollY : 0,
      ta: ta ? { s: ta.selectionStart, e: ta.selectionEnd, top: ta.scrollTop, focused: focused, h: ta.offsetHeight } : null
    }));
  }
  function restorePlanUi() {
    if (!planUi.at || Date.now() - planUi.at > 15 * 60000 || planUi.id !== planState.activeSessionId) return;
    if (!tabs.planejamento.view.classList.contains("active")) return;
    var ta = document.getElementById("fRoteiro");
    if (ta && planUi.ta) {
      ta.style.height = planUi.ta.h + "px";
      if (planUi.ta.focused) ta.focus({ preventScroll: true });
      ta.setSelectionRange(planUi.ta.s, planUi.ta.e);
      ta.scrollTop = planUi.ta.top;
    }
    if (planUi.y) requestAnimationFrame(function () { window.scrollTo(0, planUi.y); });
  }
  var claudeArtifact = null;
  var filesPublishOk = true;

  // Markdown do Roteiro e do resumo de Recompensas: marked (GFM — citações,
  // tabelas, código, links) e DOMPurify limpando o HTML gerado, os dois
  // embutidos de vendor/. breaks: uma quebra de linha simples vira <br>,
  // como no editor.
  function renderMarkdownLite(raw) {
    if (!String(raw || "").trim()) return '<p class="roteiro-preview-empty">Nada escrito ainda.</p>';
    var html = marked.parse(String(raw), { gfm: true, breaks: true });
    // tabela larga rola de lado sem alargar a página no celular
    return DOMPurify.sanitize(html).replace(/<table>/g, '<div class="md-table"><table>').replace(/<\/table>/g, "</table></div>");
  }

  // Old sessions kept a single flat `inimigos` list (one combat per
  // session). Wrap that into `encontros: [{id, nome, inimigos}]` — the new
  // shape that lets one session hold several separate fights — so nothing
  // written before this change gets lost.
  function migrateSessionSchema(s) {
    if (!Array.isArray(s.encontros)) {
      if (Array.isArray(s.inimigos) && s.inimigos.length) {
        s.encontros = [{ id: uid("enc"), nome: "Combate 1", inimigos: s.inimigos }];
      } else {
        s.encontros = [];
      }
    }
    delete s.inimigos;
    s.encontros.forEach(function (enc) { normalizeThreatList(enc.inimigos); });
    if (!Array.isArray(s.imagens)) s.imagens = [];
  }

  (function loadPlanState() {
    if (SYNCED_STATE) {
      try {
        planState.sessions = Array.isArray(SYNCED_STATE.sessions) ? SYNCED_STATE.sessions : [];
        planState.sessions.forEach(migrateSessionSchema);
        planState.activeSessionId = SYNCED_STATE.activeSessionId || null;
        planState.players = Array.isArray(SYNCED_STATE.players) ? SYNCED_STATE.players : [];
        // cada aparelho volta para a sessão que estava aberta nele
        if (findSession(planUi.id)) planState.activeSessionId = planUi.id;
        if (SYNCED_STATE.party) {
          party.level = SYNCED_STATE.party.level || party.level;
          party.players = SYNCED_STATE.party.players || party.players;
        }
        ensureCampaigns(SYNCED_STATE);
        return;
      } catch (e) {}
    }
    var local = storage.get("mesa-plano");
    if (local) {
      try {
        var p = JSON.parse(local);
        planState.sessions = Array.isArray(p.sessions) ? p.sessions : [];
        planState.sessions.forEach(migrateSessionSchema);
        planState.activeSessionId = p.activeSessionId || null;
        planState.players = Array.isArray(p.players) ? p.players : [];
        ensureCampaigns(p);
      } catch (e) {}
    }
    if (!planState.campaigns) ensureCampaigns(null);
  })();

  // ---------- campanhas ----------
  // Campanha (ou one-shot) é a pasta das sessões, com o próprio grupo
  // (nível e jogadores). Bestiário, Iniciativa, Recompensas e Colinha são
  // compartilhados; só as sessões e o grupo mudam ao trocar de campanha.
  // `party` passa a apontar para o grupo da campanha ativa.
  function ensureCampaigns(src) {
    planState.campaigns = Array.isArray(src && src.campaigns) ? src.campaigns : [];
    if (!planState.campaigns.length) {
      // Dados de antes das campanhas: tudo vira a primeira campanha.
      planState.campaigns.push({ id: uid("camp"), nome: "Minha campanha", tipo: "campanha", party: { level: party.level, players: party.players }, criadoEm: Date.now() });
    }
    planState.campaigns.forEach(function (c) {
      if (!c.party) c.party = { level: party.level, players: party.players };
      if (c.tipo !== "oneshot") c.tipo = "campanha";
    });
    var first = planState.campaigns[0].id;
    planState.sessions.forEach(function (s) { if (!findCampaign(s.campanhaId)) s.campanhaId = first; });
    planState.players.forEach(function (p) { if (!findCampaign(p.campanhaId)) p.campanhaId = first; });
    // Cada aparelho lembra a campanha que estava aberta nele.
    var local = storage.get("mesa-campaign");
    planState.activeCampaignId = findCampaign(local) ? local : (findCampaign(src && src.activeCampaignId) ? src.activeCampaignId : first);
    applyCampaignParty();
    var cur = activeSession();
    if (!cur || cur.campanhaId !== planState.activeCampaignId) pickCampaignSession();
  }
  function findCampaign(id) { return id ? (planState.campaigns || []).find(function (c) { return c.id === id; }) : null; }
  function activeCampaign() { return findCampaign(planState.activeCampaignId) || planState.campaigns[0]; }
  function campaignLabel(c) { return (c.nome || "Sem nome") + (c.tipo === "oneshot" ? " (one-shot)" : ""); }
  function campaignSessions() {
    var id = activeCampaign().id;
    return planState.sessions.filter(function (s) { return s.campanhaId === id; });
  }
  function applyCampaignParty() {
    party = activeCampaign().party;
    if (encEl.level) encEl.level.value = party.level;
    if (encEl.players) encEl.players.value = party.players;
    saveParty();
  }
  // Abre a próxima sessão planejada da campanha (ou a última, se todas acabaram).
  function pickCampaignSession() {
    var list = sortedSessions(campaignSessions());
    var next = list.find(function (s) { return s.status !== "concluida"; }) || list[list.length - 1];
    planState.activeSessionId = next ? next.id : null;
  }
  // Sem ordem manual, a lista segue a data. Depois que alguém arrasta um card,
  // todas as sessões da campanha ganham `ordem` e ela passa a valer; sessão
  // nova (ainda sem `ordem`) entra no fim.
  function hasManualOrder(list) { return list.some(function (s) { return typeof s.ordem === "number"; }); }
  function sortedSessions(list) {
    return list.slice().sort(function (a, b) {
      var ma = typeof a.ordem === "number", mb = typeof b.ordem === "number";
      if (ma && mb && a.ordem !== b.ordem) return a.ordem - b.ordem;
      if (ma !== mb) return ma ? -1 : 1;
      return (a.data || "9999").localeCompare(b.data || "9999") || a.criadoEm - b.criadoEm;
    });
  }
  function setActiveCampaign(id) {
    if (!findCampaign(id)) return;
    planState.activeCampaignId = id;
    storage.set("mesa-campaign", id);
    applyCampaignParty();
    var cur = activeSession();
    if (!cur || cur.campanhaId !== id) pickCampaignSession();
    planPartyEditOpen = false;
    planRoteiroMode = "preview";
    renderCampaignBar(); renderPlan(); renderEncounter(); renderRewards(); renderPlayers(); renderInit();
  }
  var planSaveTimer = null;
  function queuePlanSave(ms) {
    planDirty = true;
    writePendingSoon();
    clearTimeout(planSaveTimer);
    planSaveTimer = setTimeout(function () { if (planDirty) flushSync(); }, ms || 1500);
  }

  var campEl = { select: document.getElementById("campaignSelect"), manageBtn: document.getElementById("campaignManageBtn") };
  function renderCampaignBar() {
    if (campEl.select) {
      campEl.select.innerHTML = planState.campaigns.map(function (c) {
        return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(campaignLabel(c)) + '</option>';
      }).join("");
      campEl.select.value = activeCampaign().id;
    }
    var n = document.getElementById("encCampaignName");
    if (n) n.textContent = "· " + campaignLabel(activeCampaign());
  }
  if (campEl.select) campEl.select.addEventListener("change", function () { setActiveCampaign(campEl.select.value); });
  if (campEl.manageBtn) campEl.manageBtn.addEventListener("click", function () { openCampaignManager(); });

  function openCampaignManager(focusId) {
    var html = '<h3 class="picker-title">Campanhas e one-shots</h3>' +
      '<p class="pe-hint">Cada uma guarda as próprias sessões, os próprios players e o próprio grupo. Bestiário, Iniciativa, Recompensas e Colinha valem para todas.</p>' +
      '<div class="camp-list">' + planState.campaigns.map(function (c) {
        var n = planState.sessions.filter(function (s) { return s.campanhaId === c.id; }).length;
        var active = c.id === activeCampaign().id;
        return '<div class="camp-row' + (active ? " active" : "") + '" data-camp="' + escapeHtml(c.id) + '">' +
          '<input type="text" class="camp-name" data-camp-name value="' + escapeHtml(c.nome || "") + '" placeholder="Nome" aria-label="Nome">' +
          '<div class="camp-fields">' +
          '<select data-camp-tipo aria-label="Tipo"><option value="campanha"' + (c.tipo !== "oneshot" ? " selected" : "") + '>Campanha</option><option value="oneshot"' + (c.tipo === "oneshot" ? " selected" : "") + '>One-shot</option></select>' +
          '<label>Nível <input type="number" min="1" max="20" data-camp-level value="' + c.party.level + '"></label>' +
          '<label>Jogadores <input type="number" min="1" max="10" data-camp-players value="' + c.party.players + '"></label>' +
          '<span class="muted">' + n + (n === 1 ? " sessão" : " sessões") + '</span>' +
          '</div>' +
          '<div class="camp-actions">' +
          (active ? '<span class="camp-current">aberta</span>' : '<button type="button" class="btn-ghost" data-camp-open>Abrir</button>') +
          (planState.campaigns.length > 1 ? '<button type="button" class="btn-ghost" data-camp-delete' + (n ? ' disabled title="Apague ou mova as sessões dela antes"' : '') + '>Excluir</button>' : '') +
          '</div></div>';
      }).join("") + '</div>' +
      '<div class="enc-toolbar"><button type="button" class="btn-primary" id="campNewBtn">+ Nova campanha</button><button type="button" class="btn-ghost" id="campNewOneshotBtn">+ Novo one-shot</button></div>';
    el.modalBody.innerHTML = html;
    el.modalBody.querySelectorAll("[data-camp]").forEach(function (row) {
      var c = findCampaign(row.getAttribute("data-camp"));
      function changed() { renderCampaignBar(); if (c === activeCampaign()) { applyCampaignParty(); renderPlan(); renderEncounter(); renderRewards(); } queuePlanSave(); }
      row.querySelector("[data-camp-name]").addEventListener("input", function (e) { c.nome = e.target.value; renderCampaignBar(); queuePlanSave(); });
      row.querySelector("[data-camp-name]").addEventListener("change", function () { renderPlan(); });
      row.querySelector("[data-camp-tipo]").addEventListener("change", function (e) { c.tipo = e.target.value; changed(); });
      row.querySelector("[data-camp-level]").addEventListener("change", function (e) { c.party.level = Math.min(20, Math.max(1, parseInt(e.target.value, 10) || c.party.level)); e.target.value = c.party.level; changed(); });
      row.querySelector("[data-camp-players]").addEventListener("change", function (e) { c.party.players = Math.min(10, Math.max(1, parseInt(e.target.value, 10) || c.party.players)); e.target.value = c.party.players; changed(); });
      var openB = row.querySelector("[data-camp-open]");
      if (openB) openB.addEventListener("click", function () { setActiveCampaign(c.id); closeModal(); showToast("Campanha aberta: " + campaignLabel(c) + "."); });
      var delB = row.querySelector("[data-camp-delete]");
      if (delB && !delB.disabled) armConfirm(delB, "Confirmar", function () {
        planState.campaigns = planState.campaigns.filter(function (x) { return x !== c; });
        planState.players.forEach(function (p) { if (p.campanhaId === c.id) p.campanhaId = planState.campaigns[0].id; });
        if (planState.activeCampaignId === c.id) setActiveCampaign(planState.campaigns[0].id); else renderCampaignBar();
        queuePlanSave(); openCampaignManager();
      });
    });
    function addCampaign(tipo) {
      var c = { id: uid("camp"), nome: tipo === "oneshot" ? "Novo one-shot" : "Nova campanha", tipo: tipo, party: { level: party.level, players: party.players }, criadoEm: Date.now() };
      planState.campaigns.push(c);
      setActiveCampaign(c.id);
      queuePlanSave();
      openCampaignManager(c.id);
    }
    document.getElementById("campNewBtn").addEventListener("click", function () { addCampaign("campanha"); });
    document.getElementById("campNewOneshotBtn").addEventListener("click", function () { addCampaign("oneshot"); });
    if (focusId) {
      var inp = el.modalBody.querySelector('[data-camp="' + focusId + '"] [data-camp-name]');
      if (inp) { inp.focus(); inp.select(); }
    }
    showModalOverlay();
  }

  // =====================================================================
  // PLAYERS — fichas exportadas pelo site dos jogadores, só para consulta
  // =====================================================================
  // Cada registro guarda a ficha como veio do .json; ficha.js calcula o que
  // aparece na tela. Importar de novo o mesmo personagem troca a ficha dele.
  var sheetCache = {};
  function findPlayer(id) { return planState.players.find(function (p) { return p.id === id; }); }
  function campaignPlayers() {
    var id = activeCampaign().id;
    return planState.players.filter(function (p) { return p.campanhaId === id; })
      .sort(function (a, b) { return a.ficha.nome.localeCompare(b.ficha.nome, "pt-BR"); });
  }
  function sheetOf(p) {
    var c = sheetCache[p.id];
    if (!c || c.ficha !== p.ficha) c = sheetCache[p.id] = { ficha: p.ficha, m: FichaPlayer.montar(p.ficha) };
    return c.m;
  }
  // Na mesa vale o primeiro nome ("Ana"), salvo se for curto demais ou se
  // outro player da campanha tiver o mesmo.
  function shortName(p) {
    var full = p.ficha.nome.trim(), first = full.split(/\s+/)[0];
    var twin = planState.players.some(function (o) { return o !== p && o.campanhaId === p.campanhaId && foldText(o.ficha.nome.trim().split(/\s+/)[0]) === foldText(first); });
    return first.length < 4 || twin ? full : first;
  }
  // Ficha de um combatente: pelo vínculo ou, para quem foi digitado à mão,
  // pelo nome.
  function playerOf(c) {
    if (c.type !== "player") return null;
    if (c.playerId) return findPlayer(c.playerId) || null;
    var n = foldText(c.name).trim();
    return campaignPlayers().find(function (p) { return n === foldText(p.ficha.nome).trim() || n === foldText(shortName(p)); }) || null;
  }
  function combatantOf(p) { return initState.characters.find(function (c) { return playerOf(c) === p; }); }
  function newPlayerCombatant(p) {
    var m = sheetOf(p);
    return {
      id: Date.now() + Math.floor(Math.random() * 1e6), name: shortName(p), type: "player", hp: null, hpMax: null,
      ca: m.ca, sheetCa: m.ca, initBonus: m.iniciativa, initiative: "", conditions: [], color: defaultColors.player, playerId: p.id
    };
  }
  function addPlayersToCombat(list) {
    list.forEach(function (p) { if (!combatantOf(p)) initState.characters.push(newPlayerCombatant(p)); });
    if (initState.currentTurn !== -1) resortKeepingActive(sortByInitiative);
    saveInit(); renderInit(); renderPlayers();
  }

  // Lista de players no cartão "Adicionar combatente" da Iniciativa.
  function renderInitPlayers() {
    var box = document.getElementById("initPlayers"), list = campaignPlayers();
    if (!list.length) {
      box.innerHTML = '<p class="pe-hint">Importe as fichas na aba <button type="button" class="link-btn" id="initGoPlayers">Players</button> para escolher os jogadores daqui.</p>';
      document.getElementById("initGoPlayers").addEventListener("click", function () { showTab("players"); });
      return;
    }
    var missing = list.filter(function (p) { return !combatantOf(p); });
    box.innerHTML = '<span class="pl-pick-label">Players</span>' + list.map(function (p) {
      var on = missing.indexOf(p) === -1;
      return '<button type="button" class="pl-chip" aria-pressed="' + on + '" data-pick="' + escapeHtml(p.id) + '" title="' + (on ? "Tirar do combate" : "Pôr no combate") + '">' + (on ? "✓ " : "+ ") + escapeHtml(shortName(p)) + '</button>';
    }).join("") + (missing.length > 1 ? '<button type="button" class="btn-ghost rw-mini" id="pickAllPlayers">Todos</button>' : '') +
      '<span class="pl-pick-or">ou digite alguém de fora:</span>';
    box.querySelectorAll("[data-pick]").forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-pick"), p = findPlayer(id), c = combatantOf(p);
        if (c) removeCharacter(c.id); else addPlayersToCombat([p]);
        var again = Array.prototype.find.call(box.querySelectorAll("[data-pick]"), function (x) { return x.getAttribute("data-pick") === id; });
        if (again) again.focus();
      });
    });
    var all = document.getElementById("pickAllPlayers");
    if (all) all.addEventListener("click", function () { addPlayersToCombat(missing); });
  }

  function portraitOf(p) {
    var img = p.ficha.imagem;
    return typeof img === "string" && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(img) ? '<img class="pl-face" src="' + img + '" alt="">' : "";
  }
  function fmtDay(iso) { var d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString("pt-BR"); }

  function renderPlayers() {
    var list = campaignPlayers(), grid = document.getElementById("plGrid");
    document.getElementById("plCampaign").textContent = campaignLabel(activeCampaign());
    var others = planState.players.length - list.length;
    document.getElementById("plFoot").textContent = others ? others + (others === 1 ? " ficha está" : " fichas estão") + " em outra campanha." : "";
    if (!list.length) {
      grid.innerHTML = '<div class="combat-empty pl-empty">Nenhuma ficha aqui. Peça a cada jogador o .json exportado do site <a href="https://zaitbr-bit.github.io/D-D_2024/site/" target="_blank" rel="noopener">Ficha 5.5</a> e importe tudo de uma vez, pelo botão ou arrastando os arquivos para cá.</div>';
      return;
    }
    grid.innerHTML = list.map(function (p) {
      var m = sheetOf(p), cd = m.conj[0], when = fmtDay(m.atualizado);
      return '<div class="card pl-card" data-player="' + escapeHtml(p.id) + '">' +
        '<div class="card-top"><div><button type="button" class="card-name">' + escapeHtml(m.nome) + '</button><div class="card-type">' + escapeHtml(m.linha) + '</div></div>' + portraitOf(p) + '</div>' +
        '<div class="card-stats"><span>CA <b>' + m.ca + '</b></span><span>Perc. passiva <b>' + m.percepcao + '</b></span>' + (cd ? '<span>CD <b>' + cd.cd + '</b></span>' : '') + '</div>' +
        '<div class="card-tags">' + (when ? '<span class="tag">Ficha de ' + when + '</span>' : '') + (combatantOf(p) ? '<span class="tag custom-tag">No combate</span>' : '') + '</div></div>';
    }).join("");
    grid.querySelectorAll("[data-player]").forEach(function (card) {
      card.addEventListener("click", function () { openPlayerSheet(card.getAttribute("data-player")); });
    });
  }

  // ---------- ficha ----------
  var sheetTab = "turno";
  var WHEN = [["A", "Ação"], ["B", "Ação bônus"], ["R", "Reação"], ["T", "No turno, sem gastar ação"]];
  function sg(n) { return FichaPlayer.sinal(n); }
  function spellRow(s, multi) {
    var bits = [];
    if (s.atq && s.bonus != null) bits.push("ataque " + sg(s.bonus));
    if (s.salv) bits.push("salv. " + s.salv + (s.cd != null ? " CD " + s.cd : ""));
    if (s.dano) bits.push(s.dano + (s.c === 0 && s.cd === undefined ? " (mais nos níveis 5, 11 e 17)" : ""));
    if (s.alc) bits.push(s.alc.replace(/ metros?\b/g, " m"));
    if (s.dur && s.dur !== "Instantânea") bits.push(s.dur.replace(/1 minuto$/, "1 minuto (10 rodadas)"));
    if (s.tempo) bits.push("leva " + s.tempo);
    return '<div class="pl-row"><div class="pl-row-top"><b>' + escapeHtml(s.nome) + '</b>' +
      (s.conc ? '<span class="pl-tag conc">Concentração</span>' : '') + (s.rit ? '<span class="pl-tag">Ritual</span>' : '') +
      (multi && WHEN_SHORT[s.q] ? '<span class="pl-tag when">' + WHEN_SHORT[s.q] + '</span>' : '') +
      (s.item ? '<span class="pl-tag">' + escapeHtml(s.item) + '</span>' : '') + (s.guardada ? '<span class="pl-tag">não preparada</span>' : '') + '</div>' +
      (bits.length ? '<div class="pl-facts">' + escapeHtml(bits.join(" · ")) + '</div>' : '') +
      (s.gat ? '<div class="pl-text"><i>Quando:</i> ' + escapeHtml(s.gat) + '</div>' : '') +
      '<div class="pl-text">' + escapeHtml(s.r || "Não está no SRD; veja no seu livro ou pergunte ao jogador.") + '</div></div>';
  }
  function circleName(c) { return c ? c + "º círculo" : "Truques"; }
  // Magias em blocos por círculo, dos truques ao 9º.
  function spellsByCircle(list, multi) {
    var by = {};
    list.forEach(function (s) { (by[s.c] = by[s.c] || []).push(s); });
    return Object.keys(by).map(Number).sort(function (a, b) { return a - b; }).map(function (c) {
      return '<section class="pl-circle"><h5' + (multi ? ' data-when="c' + c + '"' : '') + '>' + circleName(c) + '<span>' + by[c].length + (c ? " magia" : " truque") + (by[c].length === 1 ? "" : "s") + '</span></h5>' +
        '<div class="pl-rows">' + by[c].map(function (s) { return spellRow(s, multi); }).join("") + '</div></section>';
    }).join("");
  }
  var WHEN_SHORT = { A: "Ação", B: "Bônus", R: "Reação" };
  function featRow(x) {
    return '<div class="pl-row"><div class="pl-row-top"><b>' + escapeHtml(x.nome) + '</b><span class="pl-tag">' + escapeHtml(x.de) + '</span></div>' + (x.r ? '<div class="pl-text">' + escapeHtml(x.r) + '</div>' : '') + '</div>';
  }
  function sheetTurn(m) {
    var jump = '<div class="pl-jump">' + WHEN.map(function (w) { return '<button type="button" class="pl-chip" data-jump="' + w[0] + '">' + (w[0] === "T" ? "Sem gastar ação" : w[1]) + '</button>'; }).join("") + '</div>';
    var html = jump + WHEN.map(function (w) {
      var q = w[0], rows = "";
      if (q === "A" && m.armas.length) {
        rows += m.armas.filter(function (a, i) { return a.mao || !m.armas[0].mao && !i; }).map(function (a) {
          return '<div class="pl-row"><div class="pl-row-top"><b>' + escapeHtml(a.nome) + '</b>' + (m.ataques > 1 ? '<span class="pl-tag when">' + m.ataques + ' ataques</span>' : '') + (a.maestria ? '<span class="pl-tag">' + escapeHtml(a.maestria) + '</span>' : '') + '</div>' +
            '<div class="pl-facts">' + escapeHtml(["ataque " + sg(a.atq), a.dano].concat(a.props || []).join(" · ")) + '</div></div>';
        }).join("");
      }
      rows += m.secoes[q].map(featRow).join("");
      var sp = m.magias.filter(function (s) { return s.q === q && !s.guardada; }).concat(m.doItem.filter(function (s) { return s.q === q; }));
      if (q === "R") rows += '<div class="pl-row"><div class="pl-row-top"><b>Ataque de Oportunidade</b></div><div class="pl-text">Quando um inimigo à vista sai do alcance dele: um ataque corpo a corpo.</div></div>';
      return '<h4 class="pl-when" data-when="' + q + '">' + w[1] + '</h4><div class="pl-rows">' + (rows || (sp.length ? "" : '<p class="pe-hint">Nada em especial.</p>')) + '</div>' +
        spellsByCircle(sp);
    }).join("");
    var odd = m.magias.filter(function (s) { return s.q === "?" && !s.guardada; });
    if (odd.length) html += '<h4 class="pl-when">Magias de fora do SRD</h4>' + spellsByCircle(odd);
    if (m.secoes.P.length) html += '<h4 class="pl-when">Sempre ligado</h4><div class="pl-rows">' + m.secoes.P.map(featRow).join("") + '</div>';
    return html;
  }
  function sheetSpells(m) {
    if (!m.magias.length && !m.doItem.length) return '<p class="pe-hint">Nenhuma magia na ficha.</p>';
    var all = m.magias.concat(m.doItem), circles = [];
    all.forEach(function (x) { if (circles.indexOf(x.c) === -1) circles.push(x.c); });
    circles.sort(function (a, b) { return a - b; });
    return '<div class="pl-jump">' + circles.map(function (c) { return '<button type="button" class="pl-chip" data-jump="c' + c + '">' + (c ? c + "º" : "Truques") + '</button>'; }).join("") + '</div>' + spellsByCircle(all, true);
  }
  function sheetStats(m) {
    function line(label, v) { return v && v.length ? '<div class="stat-row"><span class="label">' + label + '</span>' + escapeHtml(Array.isArray(v) ? v.join(", ") : v) + '</div>' : ""; }
    return '<div class="attr-grid">' + m.atributos.map(function (a) {
      return '<div class="attr"><div class="k">' + a.sigla + '</div><div class="v">' + a.valor + ' <span class="m">(' + sg(a.mod) + ')</span></div><div class="m' + (a.prof ? " pl-prof" : "") + '">salv. ' + sg(a.salv) + '</div></div>';
    }).join("") + '</div>' +
      '<h4 class="pl-when">Perícias</h4><div class="pl-skills">' + m.pericias.map(function (p) {
        return '<div class="' + (p.prof ? "pl-prof" : "") + '"><span>' + p.nome + (p.esp ? " ★" : "") + '</span><b>' + sg(p.bonus) + '</b></div>';
      }).join("") + '</div><p class="pe-hint">Em destaque: com proficiência. ★ dobro da proficiência.</p>' +
      '<div class="stat-rows">' + line("Passivas", "Percepção " + m.percepcao + ", Intuição " + m.intuicao + ", Investigação " + m.investigacao) +
      line("Resistências", m.resistencias) + line("Imunidades", m.imunidades) + line("Vulnerabilidades", m.vulnerabilidades) +
      line("Talentos", m.talentos) + line("Idiomas", m.idiomas) + line("Ferramentas", m.ferramentas) + line("Formas conhecidas", m.formas) +
      line("Espécie", m.especie) + line("Antecedente", m.antecedente) + '</div>';
  }
  function sheetItems(m, f) {
    function cell(x) { return String(x == null ? "" : x).replace(/\|/g, "/").replace(/\n/g, " "); }
    var html = '<div class="pl-items">' + m.itens.slice().sort(function (a, b) { return !!b.equipado - !!a.equipado; }).map(function (i) {
      var d = i.dados || {};
      var text = String(d.descricao_magica || d.descricao || i.descricao || "");
      (Array.isArray(d.tabelas) ? d.tabelas : []).forEach(function (t) {
        if (!t || !Array.isArray(t.cabecalhos) || !Array.isArray(t.dados)) return;
        text += "\n\n| " + t.cabecalhos.map(cell).join(" | ") + " |\n|" + t.cabecalhos.map(function () { return "---|"; }).join("") + "\n" +
          t.dados.map(function (r) { return "| " + (r && Array.isArray(r.celulas) ? r.celulas : []).map(cell).join(" | ") + " |"; }).join("\n");
      });
      var head = '<b>' + escapeHtml(i.nome) + '</b>' + (i.quantidade > 1 ? ' ×' + escapeHtml(i.quantidade) : '') +
        (i.equipado ? ' <span class="pl-tag when">equipado</span>' : '') + (i.sintonizado ? ' <span class="pl-tag">sintonizado</span>' : '') +
        (d.raridade ? ' <span class="pl-tag">' + escapeHtml(d.raridade) + '</span>' : '');
      return text.trim() ? '<details><summary>' + head + '</summary><div class="roteiro-preview">' + renderMarkdownLite(text) + '</div></details>' : '<div class="pl-item">' + head + '</div>';
    }).join("") + '</div>';
    [["notas", "Notas do jogador"], ["historia_personagem", "História"], ["aparencia", "Aparência"], ["personalidade", "Personalidade"], ["ideais", "Ideais"], ["lacos", "Laços"], ["defeitos", "Defeitos"]].forEach(function (k) {
      if (typeof f[k[0]] === "string" && f[k[0]].trim()) html += '<h4 class="pl-when">' + k[1] + '</h4><div class="pl-text pl-pre">' + escapeHtml(f[k[0]].trim()) + '</div>';
    });
    return html;
  }

  function openPlayerSheet(id) {
    var p = findPlayer(id);
    if (!p) return;
    var m = sheetOf(p), cd = m.conj, when = fmtDay(m.atualizado);
    function tile(k, v, t) { return '<div class="pl-tile"' + (t ? ' title="' + escapeHtml(t) + '"' : '') + '><span>' + k + '</span><b>' + v + '</b></div>'; }
    var tabsHtml = [["turno", "No turno"], ["magias", "Magias"], ["stats", "Atributos e perícias"], ["itens", "Itens e notas"]].map(function (t) {
      return '<button type="button" class="picker-tab" role="tab" data-sheet-tab="' + t[0] + '">' + t[1] + '</button>';
    }).join("");
    el.modalBody.innerHTML = '<div class="pl-sheet"><div class="stat-head"><div><h3>' + escapeHtml(m.nome) + '</h3><div class="type-line">' + escapeHtml([m.linha, m.especie].filter(Boolean).join(" · ")) + '</div></div>' + portraitOf(p) + '</div>' +
      '<div class="pl-tiles">' + tile("CA", m.ca, m.caNota) + (m.pv != null ? tile("PV máx.", m.pv) : "") + tile("Perc. passiva", m.percepcao) + tile("Iniciativa", sg(m.iniciativa)) +
      cd.map(function (c) { var n = cd.length > 1 ? " " + escapeHtml(c.classe) : ""; return tile("CD magia" + n, c.cd) + tile("Ataque mágico" + n, sg(c.atq)); }).join("") + '</div>' +
      (m.foraDoLivro.length ? '<p class="pl-warn">' + escapeHtml(m.foraDoLivro.join(" e ")) + ' não está no SRD, então as características disso não aparecem aqui.</p>' : '') +
      '<div class="picker-tabs pl-tabs" role="tablist">' + tabsHtml + '</div><div id="plSheetBody"></div>' +
      '<div class="pl-sheet-foot"><span class="muted">' + (when ? "Ficha de " + when + ". " : "") + 'Para atualizar, importe o .json novo.</span>' +
      (planState.campaigns.length > 1 ? '<label>Campanha <select id="plCamp">' + planState.campaigns.map(function (c) { return '<option value="' + escapeHtml(c.id) + '"' + (c.id === p.campanhaId ? " selected" : "") + '>' + escapeHtml(campaignLabel(c)) + '</option>'; }).join("") + '</select></label>' : '') +
      '<button type="button" class="btn-ghost" id="plRemove">Excluir ficha</button></div></div>';
    function show(t) {
      sheetTab = t;
      el.modalBody.querySelectorAll("[data-sheet-tab]").forEach(function (b) { var on = b.getAttribute("data-sheet-tab") === t; b.classList.toggle("active", on); b.setAttribute("aria-selected", on); });
      document.getElementById("plSheetBody").innerHTML = t === "magias" ? sheetSpells(m) : t === "stats" ? sheetStats(m) : t === "itens" ? sheetItems(m, p.ficha) : sheetTurn(m);
    }
    el.modalBody.querySelectorAll("[data-sheet-tab]").forEach(function (b) { b.addEventListener("click", function () { show(b.getAttribute("data-sheet-tab")); }); });
    document.getElementById("plSheetBody").addEventListener("click", function (e) {
      var b = e.target.closest("[data-jump]");
      if (b) el.modalBody.querySelector('[data-when="' + b.getAttribute("data-jump") + '"]').scrollIntoView({ block: "start" });
    });
    show(sheetTab);
    var camp = document.getElementById("plCamp");
    if (camp) camp.addEventListener("change", function () { p.campanhaId = camp.value; queuePlanSave(); renderPlayers(); renderInit(); });
    armConfirm(document.getElementById("plRemove"), "Excluir mesmo?", function () {
      var at = planState.players.indexOf(p);
      planState.players = planState.players.filter(function (x) { return x !== p; });
      closeModal(); queuePlanSave(); renderPlayers(); renderInit();
      showToast("Ficha de " + m.nome + " excluída.", { label: "Desfazer", run: function () { if (!findPlayer(p.id)) planState.players.splice(at, 0, p); queuePlanSave(); renderPlayers(); renderInit(); } });
    });
    showModalOverlay();
    el.modalOverlay.scrollTop = 0;
  }

  // ---------- importar ----------
  function shrinkPortrait(f) {
    if (typeof f.imagem !== "string" || f.imagem.length < 80000 || f.imagem.indexOf("data:image/") !== 0) return Promise.resolve(f);
    return new Promise(function (ok) {
      var img = new Image();
      img.onload = function () {
        var k = Math.min(1, 320 / Math.max(img.width, img.height)), cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(img.width * k)); cv.height = Math.max(1, Math.round(img.height * k));
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        try { f.imagem = cv.toDataURL("image/jpeg", 0.8); } catch (e) { f.imagem = ""; }
        ok(f);
      };
      img.onerror = function () { f.imagem = ""; ok(f); };
      img.src = f.imagem;
    });
  }
  function storeSheet(f) {
    var id = FichaPlayer.idDe(f), p = findPlayer(id);
    if (p) { p.ficha = f; p.importadoEm = Date.now(); }
    else { p = { id: id, campanhaId: activeCampaign().id, ficha: f, importadoEm: Date.now() }; planState.players.push(p); }
    // Quem já está no combate ganha o vínculo, e a CA nova se ninguém mexeu nela.
    var c = combatantOf(p), m = sheetOf(p);
    if (c) {
      c.playerId = p.id; c.initBonus = m.iniciativa;
      if (c.ca == null || c.ca === c.sheetCa) c.ca = m.ca;
      c.sheetCa = m.ca;
    }
  }
  async function importSheets(files) {
    var added = [], updated = [], old = [], bad = [];
    for (var i = 0; i < files.length; i++) {
      try {
        var list = FichaPlayer.ler(await files[i].text());
        for (var j = 0; j < list.length; j++) {
          var f = await shrinkPortrait(list[j]);
          FichaPlayer.montar(f); // ficha que não dá para montar não entra
          var had = findPlayer(FichaPlayer.idDe(f));
          if (had && String(f.atualizado_em || "") < String(had.ficha.atualizado_em || "")) { old.push(f); continue; }
          storeSheet(f);
          (had ? updated : added).push(f.nome.trim());
        }
      } catch (e) { bad.push(files[i].name + ": " + (e && e.message || "erro ao ler")); }
    }
    function done() { queuePlanSave(); saveInit(); renderPlayers(); renderInit(); }
    if (added.length || updated.length) done();
    if (added.length) showToast((added.length === 1 ? "Ficha importada: " : "Fichas importadas: ") + added.join(", ") + ".");
    if (updated.length) showToast((updated.length === 1 ? "Ficha atualizada: " : "Fichas atualizadas: ") + updated.join(", ") + ".");
    old.forEach(function (f) {
      showToast("A ficha de " + f.nome + " nesse arquivo é mais antiga que a daqui. Não troquei.", { label: "Trocar mesmo assim", run: function () { storeSheet(f); done(); } });
    });
    bad.forEach(function (b) { showToast("Não importei " + b + ".", { label: "OK", run: function () {} }); });
  }
  (function wireImport() {
    var input = document.getElementById("plFile"), drop = document.getElementById("plDrop");
    document.getElementById("plImportBtn").addEventListener("click", function () { input.click(); });
    input.addEventListener("change", function () { var fs = Array.prototype.slice.call(input.files); input.value = ""; if (fs.length) importSheets(fs); });
    drop.addEventListener("dragover", function (e) { if (Array.prototype.indexOf.call(e.dataTransfer.types, "Files") === -1) return; e.preventDefault(); drop.classList.add("dropping"); });
    drop.addEventListener("dragleave", function (e) { if (!drop.contains(e.relatedTarget)) drop.classList.remove("dropping"); });
    drop.addEventListener("drop", function (e) { e.preventDefault(); drop.classList.remove("dropping"); var fs = Array.prototype.slice.call(e.dataTransfer.files); if (fs.length) importSheets(fs); });
  })();


  var storageFull = false;
  function savePlanLocalFallback() {
    var ok = storage.set("mesa-plano", JSON.stringify(planState));
    if (!ok && !storageFull) showToast("Não coube no navegador: a última mudança NÃO foi salva. Remova imagens das sessões.");
    storageFull = !ok;
    return ok;
  }
  function findSession(id) { return planState.sessions.find(function (s) { return s.id === id; }); }
  function activeSession() { return planState.activeSessionId ? findSession(planState.activeSessionId) : null; }

  var planEl = {
    syncPill: document.getElementById("syncPill"),
    syncLabel: document.getElementById("syncLabel"),
    newSessionBtn: document.getElementById("newSessionBtn"),
    body: document.getElementById("planBody")
  };

  function setSyncState(kind, label) {
    if (!planEl.syncPill) return;
    planEl.syncPill.setAttribute("data-state", kind);
    planEl.syncLabel.textContent = label;
  }

  async function initPlanSync() {
    try {
      claudeArtifact = (window.claude && typeof window.claude.use === "function") ? await window.claude.use("artifact") : null;
    } catch (e) { claudeArtifact = null; }
    syncReady = true;
    if (loadTrouble) setSyncState("error", "sem os dados novos");
    else setSyncState(claudeArtifact ? "synced" : "offline", claudeArtifact ? "sincronizado" : "salvo neste navegador");
    if (!claudeArtifact) return;
    if (recovered) {
      showToast(recovered.copies.length
        ? "Dois aparelhos mudaram a mesma sessão. Guardei a sua versão em «" + recovered.copies[0] + "»."
        : "Recuperei mudanças deste aparelho que não tinham sido salvas.");
    }
    if (combatNotice) showToast(combatNotice, { label: "Usar o deste aparelho", run: undoThis() });
    // Só publica depois de alguma ação da pessoa, nunca ao abrir.
    if (recovered || initDirty) {
      var resume = function () {
        document.removeEventListener("pointerdown", resume, true);
        document.removeEventListener("keydown", resume, true);
        if (recovered) queuePlanSave(2000);
        if (initDirty) queueInitSave();
      };
      document.addEventListener("pointerdown", resume, true);
      document.addEventListener("keydown", resume, true);
    }
  }

  // Regras de 2024: XP do combate = soma do XP das criaturas (sem
  // multiplicador), comparada com a provisão Baixa/Moderada/Alta do grupo.
  function computeDifficulty(inimigos) {
    if (!inimigos.length) return null;
    var th = calcThresholds();
    var xp = 0, count = 0, hasCr0 = false;
    inimigos.forEach(function (m) {
      xp += (m.xp || 0) * m.qty;
      count += m.qty;
      if (m.ndValue === 0) hasCr0 = true;
    });
    var diffText, diffVar;
    if (xp <= th.baixa) { diffText = "Baixa"; diffVar = "--nd-trivial"; }
    else if (xp <= th.moderada) { diffText = "Moderada"; diffVar = "--nd-low"; }
    else if (xp <= th.alta) { diffText = "Alta"; diffVar = "--nd-mid"; }
    else { diffText = "Acima de Alta"; diffVar = "--nd-high"; }

    // Avisos do SRD 5.2.1 (cap. 4), os mesmos da Colinha.
    var warnings = [];
    if (count > party.players * 2) warnings.push("Mais de duas criaturas por personagem (" + count + " contra " + party.players + "): golpes de sorte pesam muito. Misture criaturas frágeis para compensar.");
    if (xp > th.alta) warnings.push("Passou " + fmtInt(xp - th.alta) + " XP da provisão Alta: pode derrubar personagens.");
    if (hasCr0) warnings.push("Criaturas de ND 0: use com moderação. Se quiser muitas, prefira um enxame.");
    return { xp: xp, xpEach: xp / party.players, count: count, diffText: diffText, diffVar: diffVar, th: th, warnings: warnings };
  }

  function renderPlan() {
    if (!planEl.body) return;
    planEl.body.innerHTML = renderPlanRail() + renderPlanEditor();
    wirePlanRail();
    wirePlanEditor();
  }

  // Concluídas recolhidas: padrão no celular, onde a lista empurra o roteiro.
  var hideDone = (storage.get("mesa-hide-done") || (window.innerWidth <= 820 ? "1" : "0")) === "1";
  function visibleSessions() {
    var all = sortedSessions(campaignSessions());
    if (!hideDone || all.every(function (s) { return s.status === "concluida"; })) return all;
    return all.filter(function (s) { return s.status !== "concluida" || s.id === planState.activeSessionId; });
  }

  function renderPlanRail() {
    var sorted = sortedSessions(campaignSessions());
    var nDone = sorted.filter(function (s) { return s.status === "concluida"; }).length;
    var visible = visibleSessions();
    var cards = visible.map(function (s) {
      var n = s.encontros.length;
      var combatBadge = '<span>' + (n ? n + (n === 1 ? " combate" : " combates") : "sem combates") + '</span>';
      return '<button type="button" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" class="session-card' + (s.id === planState.activeSessionId ? " active" : "") + '" data-status="' + s.status + '" data-select-session="' + s.id + '">' +
        (visible.length > 1 ? '<span class="sc-grip" aria-hidden="true" title="Arraste para mudar a ordem">⠿</span>' : '') +
        '<span class="sc-title">' + escapeHtml(s.titulo || "Sessão sem título") + '</span>' +
        '<span class="sc-meta"><span>' + (s.data ? escapeHtml(s.data.split("-").reverse().join("/")) : "sem data") + ' · ' + combatBadge + '</span>' +
        '<span class="sc-status">' + (s.status === "concluida" ? "concluída" : "planejada") + '</span></span>' +
        '</button>';
    }).join("");
    return '<nav class="plan-rail" aria-label="Sessões">' +
      '<h2>' + sorted.length + (sorted.length === 1 ? " sessão" : " sessões") +
      (hasManualOrder(sorted) ? '<button type="button" id="sortByDateBtn" title="Desfazer a ordem manual e voltar a ordenar pela data">Ordenar por data</button>' : '') + '</h2>' +
      (nDone && nDone < sorted.length ? '<button type="button" class="rail-toggle" id="toggleDoneBtn" aria-expanded="' + !hideDone + '">' + (hideDone ? '▸ Mostrar' : '▾ Ocultar') + ' concluídas (' + nDone + ')</button>' : '') +
      (cards || '<div class="plan-rail-empty">Nenhuma sessão em ' + escapeHtml(campaignLabel(activeCampaign())) + ' ainda.<br>Clique em "+ Nova sessão".</div>') +
      '</nav>';
  }

  // ---------- reference images (maps, portraits, handouts to show players) ----------
  function renderImgGallery(imagens) {
    if (!imagens.length) return '<div class="img-gallery-empty">Nenhuma imagem anexada ainda.</div>';
    return imagens.map(function (img, idx) {
      return '<div class="img-thumb" data-img-idx="' + idx + '" title="' + escapeHtml(img.nome || "") + '">' +
        '<img src="' + img.dataUrl + '" alt="' + escapeHtml(img.nome || "imagem anexada") + '" loading="lazy">' +
        '<button type="button" class="img-thumb-remove" data-img-remove="' + idx + '" aria-label="Remover imagem">&times;</button>' +
        '</div>';
    }).join("");
  }

  function openImagePreview(img) {
    if (!img) return;
    el.modalBody.innerHTML = '<div class="img-preview"><img src="' + img.dataUrl + '" alt="' + escapeHtml(img.nome || "imagem anexada") + '"></div>';
    showModalOverlay();
  }

  // Downscales + re-encodes as JPEG client-side before it ever touches
  // planState — a raw phone photo can be several MB, and the whole
  // session (images included) gets re-published on every save.
  function compressImageFile(file) {
    return new Promise(function (resolve) {
      if (!file.type || file.type.indexOf("image/") !== 0) { resolve(null); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var maxSide = 1400;
          var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          var w = Math.max(1, Math.round(img.width * scale));
          var h = Math.max(1, Math.round(img.height * scale));
          var canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          try { resolve(canvas.toDataURL("image/jpeg", 0.72)); }
          catch (e) { resolve(typeof reader.result === "string" ? reader.result : null); }
        };
        img.onerror = function () { resolve(null); };
        img.src = reader.result;
      };
      reader.onerror = function () { resolve(null); };
      reader.readAsDataURL(file);
    });
  }

  // A session can hold more than one separate combat (e.g. an ambush and a
  // boss fight later that night) — each combat block has its own name,
  // its own threat list and its own difficulty readout, and exports on
  // its own so they never get mixed together in the Iniciativa tracker.
  function renderEncontrosBlock(s) {
    if (!s.encontros.length) {
      return '<div class="enemy-empty">Nenhum combate nesta sessão ainda. Clique em "+ Novo combate".</div>';
    }
    var last = s.encontros.length - 1;
    return s.encontros.map(function (enc, idx) {
      var d = computeDifficulty(enc.inimigos);
      return '<div class="combat-block">' +
        '<div class="combat-block-head">' +
        '<input type="text" class="combat-name-input" data-encontro-name="' + enc.id + '" value="' + escapeHtml(enc.nome) + '" placeholder="Nome do combate">' +
        '<div class="combat-block-actions">' +
        '<button type="button" class="combat-block-move" data-encontro-move="' + enc.id + '" data-dir="-1" title="Subir" aria-label="Subir combate"' + (idx === 0 ? " disabled" : "") + '>↑</button>' +
        '<button type="button" class="combat-block-move" data-encontro-move="' + enc.id + '" data-dir="1" title="Descer" aria-label="Descer combate"' + (idx === last ? " disabled" : "") + '>↓</button>' +
        '<button type="button" class="btn-ghost" data-encontro-edit="' + enc.id + '" title="Abrir em Montar combate para editar">✎ Editar</button>' +
        (enc.inimigos.length ? '<button type="button" class="btn-ghost" data-encontro-export="' + enc.id + '" title="Zera a Iniciativa (os jogadores ficam), coloca estas criaturas e rola a iniciativa delas">⚔ Levar para a Iniciativa</button>' : '') +
        '<button type="button" class="combat-block-remove" data-encontro-remove="' + enc.id + '" aria-label="Remover combate">&times;</button>' +
        '</div></div>' +
        '<div class="enemy-list" data-encontro-list="' + enc.id + '">' + threatListHtml(enc.inimigos) + '</div>' +
        (d ? '<div class="plan-difficulty combat-block-diff">' +
          '<div class="dp-stat"><div class="dk">Dificuldade</div><div class="dv" style="--diff-color:var(' + d.diffVar + ')">' + escapeHtml(d.diffText) + '</div></div>' +
          '<div class="dp-stat"><div class="dk">XP do combate</div><div class="dv mono">' + fmtInt(d.xp) + '</div></div>' +
          '<div class="dp-stat"><div class="dk">XP por jogador</div><div class="dv mono">' + fmtInt(d.xpEach) + '</div></div>' +
          '<div class="budget-meter">' + budgetMeterHtml(d) + '</div>' +
          '</div>' + (d.warnings.length ? '<div class="enc-warnings">' + warningsHtml(d) + '</div>' : '') : '') +
        (enc.recompensa ? '<div class="combat-loot"><span>💰 ' + escapeHtml(lootSummary(enc.recompensa)) + '</span>' +
          '<button type="button" class="link-btn" data-encontro-loot="' + enc.id + '">ver nas Recompensas</button></div>' : '') +
        '</div>';
    }).join("");
  }

  function renderPlanEditor() {
    var s = activeSession();
    if (!s) {
      return '<section class="plan-editor"><div class="plan-editor-empty">' +
        '<div class="pe-title">Nenhuma sessão selecionada</div>' +
        '<p>Crie uma sessão nova ou escolha uma na lista ao lado.</p>' +
        '</div></section>';
    }

    var partyLine = planPartyEditOpen
      ? '<div class="dp-party-edit">Grupo: nível ' +
        '<input type="number" id="partyLevelInput" min="1" max="20" value="' + party.level + '">' +
        ', <input type="number" id="partyPlayersInput" min="1" max="10" value="' + party.players + '"> jogadores ' +
        '<button type="button" class="btn-ghost" id="savePartyBtn">OK</button></div>'
      : '<div class="dp-party">Grupo de ' + escapeHtml(activeCampaign().nome || "Sem nome") + ': nível ' + party.level + ', ' + party.players + ' jogadores <button type="button" id="editPlanPartyBtn">editar</button></div>';

    return '<section class="plan-editor" data-session-id="' + s.id + '">' +
      '<div class="field plan-title-field"><input type="text" id="fTitulo" value="' + escapeHtml(s.titulo) + '" placeholder="Título da sessão"></div>' +
      '<div class="panel-row" style="margin-top:14px;">' +
      '<div class="field"><label for="fData">Data</label><input type="date" id="fData" value="' + escapeHtml(s.data || "") + '" style="width:auto;"></div>' +
      '<div class="field"><label>Status</label><div class="status-toggle">' +
      '<button type="button" data-status-set="planejada" class="' + (s.status !== "concluida" ? "active" : "") + '">Planejada</button>' +
      '<button type="button" data-status-set="concluida" class="' + (s.status === "concluida" ? "active" : "") + '">Concluída</button>' +
      '</div></div>' +
      (planState.campaigns.length > 1
        ? '<div class="field"><label for="fCampanha">Campanha</label><select id="fCampanha">' + planState.campaigns.map(function (c) {
            return '<option value="' + escapeHtml(c.id) + '"' + (c.id === s.campanhaId ? " selected" : "") + '>' + escapeHtml(campaignLabel(c)) + '</option>';
          }).join("") + '</select></div>'
        : '') +
      '</div>' +

      '<div class="section-label">Roteiro' +
      '<div class="status-toggle roteiro-mode-toggle">' +
      '<button type="button" data-roteiro-mode="edit" class="' + (planRoteiroMode !== "preview" ? "active" : "") + '">Editar</button>' +
      '<button type="button" data-roteiro-mode="preview" class="' + (planRoteiroMode === "preview" ? "active" : "") + '">Prévia</button>' +
      '</div></div>' +
      (planRoteiroMode === "preview"
        ? '<div class="roteiro-preview">' + renderMarkdownLite(s.roteiro) + '</div>'
        : '<textarea class="plan-roteiro" id="fRoteiro" placeholder="Ganchos, cenas, revelações, o que os jogadores podem fazer...">' + escapeHtml(s.roteiro) + '</textarea>' +
          '<p class="pe-hint"># Título · ## Subtítulo · **negrito** · *itálico* · - tópico · 1. tópico numerado · --- linha divisória</p>') +

      '<div class="section-label">Imagens<button type="button" class="btn-ghost" id="addImagesBtn">+ Adicionar imagem(ns)</button></div>' +
      '<input type="file" id="addImagesInput" accept="image/*" multiple hidden>' +
      '<div class="img-gallery">' + renderImgGallery(s.imagens) + '</div>' +
      '<p class="pe-hint">Comprimidas automaticamente ao anexar — evite exagerar na quantidade pra sessão não ficar pesada de salvar.</p>' +

      '<div class="section-label">Combates<button type="button" class="btn-ghost" id="addEncontroBtn">+ Novo combate</button></div>' +
      '<div class="combats-list">' + renderEncontrosBlock(s) + '</div>' +
      partyLine +

      '<div class="plan-editor-footer">' +
      '<button type="button" class="btn-ghost" id="deleteSessionBtn">Excluir sessão</button>' +
      '<span class="saved-note" id="savedNote">' + (planDirty ? "salvando em instantes…" : "salva sozinho") + '</span>' +
      '<button type="button" class="btn-primary" id="saveSessionBtn"' + (planDirty ? "" : " disabled") + '>Salvar agora</button>' +
      '</div>' +
      '</section>';
  }

  function wirePlanRail() {
    planEl.body.querySelectorAll("[data-select-session]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        planState.activeSessionId = btn.getAttribute("data-select-session");
        planPartyEditOpen = false;
        planRoteiroMode = "preview";
        renderPlan();
        savePlanUi();
        if (window.innerWidth <= 820) planEl.body.querySelector(".plan-editor").scrollIntoView({ block: "start" });
      });
      btn.addEventListener("pointerdown", function (ev) { startSessionDrag(btn, ev); });
      btn.addEventListener("keydown", function (ev) {
        if (!ev.altKey || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
        ev.preventDefault();
        var id = btn.getAttribute("data-select-session");
        var up = ev.key === "ArrowUp", shown = visibleSessions();
        var near = shown[shown.findIndex(function (s) { return s.id === id; }) + (up ? -1 : 1)];
        if (near) moveSession(id, near.id, !up);
        var again = planEl.body.querySelector('[data-select-session="' + id + '"]');
        if (again) again.focus();
      });
    });
    var toggleDone = document.getElementById("toggleDoneBtn");
    if (toggleDone) toggleDone.addEventListener("click", function () {
      hideDone = !hideDone;
      storage.set("mesa-hide-done", hideDone ? "1" : "0");
      refreshPlanRail();
      document.getElementById("toggleDoneBtn").focus();
    });
    var byDate = document.getElementById("sortByDateBtn");
    if (byDate) byDate.addEventListener("click", function () {
      campaignSessions().forEach(function (s) { delete s.ordem; });
      refreshPlanRail();
      queuePlanSave();
    });
  }

  // Só a lista: o editor ao lado fica como está (cursor e texto em edição).
  function refreshPlanRail() {
    var rail = planEl.body.querySelector(".plan-rail");
    if (!rail) return;
    rail.outerHTML = renderPlanRail();
    wirePlanRail();
  }

  // Põe a sessão antes (ou depois) de outra. Usa a vizinha, e não a posição,
  // porque a lista na tela pode estar sem as concluídas.
  function moveSession(id, nearId, after) {
    var list = sortedSessions(campaignSessions());
    var from = list.findIndex(function (s) { return s.id === id; });
    if (from < 0 || id === nearId) return;
    var moved = list.splice(from, 1)[0];
    var at = list.findIndex(function (s) { return s.id === nearId; });
    if (at < 0) return;
    list.splice(at + (after ? 1 : 0), 0, moved);
    list.forEach(function (s, i) { s.ordem = i; });
    refreshPlanRail();
    queuePlanSave();
  }

  // Mouse: arrasta o card inteiro. Toque: só pela alça (⠿), pra não brigar
  // com a rolagem da página. O DOM só muda ao soltar; durante o gesto os
  // cards se deslocam por transform.
  function startSessionDrag(card, ev) {
    if (ev.button !== 0 || !ev.isPrimary) return;
    if (ev.pointerType !== "mouse" && !ev.target.closest(".sc-grip")) return;
    var cards = Array.prototype.slice.call(planEl.body.querySelectorAll(".session-card"));
    var from = cards.indexOf(card), to = from;
    if (cards.length < 2) return;
    var y0 = ev.clientY, y = y0, scroll0 = window.scrollY, dragging = false, raf = 0;
    var rects = cards.map(function (c) { var r = c.getBoundingClientRect(); return { top: r.top, h: r.height }; });
    var gap = rects[1].top - rects[0].top - rects[0].h;
    var last = rects.length - 1;

    function paint() {
      var dy = y - y0 + window.scrollY - scroll0;
      dy = Math.max(rects[0].top - rects[from].top, Math.min(rects[last].top + rects[last].h - rects[from].top - rects[from].h, dy));
      var top = rects[from].top + dy, bottom = top + rects[from].h;
      to = from;
      rects.forEach(function (r, i) {
        var mid = r.top + r.h / 2;
        if (i < from && top < mid) to = Math.min(to, i);
        if (i > from && bottom > mid) to = Math.max(to, i);
      });
      cards.forEach(function (c, i) {
        var shift = i === from ? dy : (i > from && i <= to ? -(rects[from].h + gap) : (i < from && i >= to ? rects[from].h + gap : 0));
        c.style.transform = shift ? "translateY(" + shift + "px)" : "";
      });
    }
    function tick() {
      var edge = 60;
      var v = y < edge ? y - edge : (y > window.innerHeight - edge ? y - window.innerHeight + edge : 0);
      if (v) { window.scrollBy(0, v / 5); paint(); }
      raf = requestAnimationFrame(tick);
    }
    function onMove(e) {
      if (e.pointerId !== ev.pointerId) return;
      y = e.clientY;
      if (!dragging) {
        if (Math.abs(y - y0) < 5) return;
        dragging = true;
        card.classList.add("dragging");
        card.parentNode.classList.add("reordering");
        raf = requestAnimationFrame(tick);
      }
      paint();
    }
    function finish(commit) {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(raf);
      if (!dragging) return;
      // O clique que vem depois de soltar não deve abrir a sessão.
      function swallow(e) { e.preventDefault(); e.stopPropagation(); }
      window.addEventListener("click", swallow, true);
      setTimeout(function () { window.removeEventListener("click", swallow, true); }, 0);
      cards.forEach(function (c) { c.style.transform = ""; });
      card.classList.remove("dragging");
      if (card.parentNode) card.parentNode.classList.remove("reordering");
      if (commit && card.isConnected && to !== from) moveSession(card.getAttribute("data-select-session"), cards[to].getAttribute("data-select-session"), to > from);
    }
    function onUp(e) { if (e.pointerId === ev.pointerId) finish(true); }
    function onCancel(e) { if (e.pointerId === ev.pointerId) finish(false); }
    function onKey(e) { if (e.key === "Escape" && dragging) { e.stopPropagation(); finish(false); } }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  }

  function wirePlanEditor() {
    var s = activeSession();
    if (!s) return;

    function markPlanDirty() {
      planDirty = true;
      var btn = document.getElementById("saveSessionBtn");
      if (btn) btn.disabled = false;
      var note = document.getElementById("savedNote");
      if (note) note.textContent = "salvando em instantes…";
      s.atualizadoEm = Date.now();
      queuePlanSave(3000);
    }

    var fTitulo = document.getElementById("fTitulo");
    fTitulo.addEventListener("input", function () {
      s.titulo = fTitulo.value;
      markPlanDirty();
      var railEl = planEl.body.querySelector(".plan-rail");
      if (railEl) {
        var fresh = document.createElement("div");
        fresh.innerHTML = renderPlanRail();
        railEl.replaceWith(fresh.firstElementChild);
        wirePlanRail();
      }
    });

    var fData = document.getElementById("fData");
    fData.addEventListener("change", function () { s.data = fData.value; markPlanDirty(); refreshPlanRail(); });

    planEl.body.querySelectorAll("[data-status-set]").forEach(function (btn) {
      btn.addEventListener("click", function () { s.status = btn.getAttribute("data-status-set"); markPlanDirty(); renderPlan(); });
    });

    var fRoteiro = document.getElementById("fRoteiro");
    if (fRoteiro) fRoteiro.addEventListener("input", function () { s.roteiro = fRoteiro.value; markPlanDirty(); });

    planEl.body.querySelectorAll("[data-roteiro-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        planRoteiroMode = btn.getAttribute("data-roteiro-mode");
        renderPlan();
        savePlanUi();
      });
    });

    document.getElementById("addImagesBtn").addEventListener("click", function () {
      document.getElementById("addImagesInput").click();
    });
    document.getElementById("addImagesInput").addEventListener("change", function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = "";
      if (!files.length) return;
      Promise.all(files.map(compressImageFile)).then(function (results) {
        var added = 0;
        results.forEach(function (dataUrl, i) {
          if (dataUrl) { s.imagens.push({ id: uid("img"), nome: files[i].name, dataUrl: dataUrl }); added++; }
        });
        if (added) { markPlanDirty(); renderPlan(); showToast(added + " imagem(ns) adicionada(s).");}
        else showToast("Não consegui ler essas imagens.");
      });
    });
    planEl.body.querySelectorAll("[data-img-idx]").forEach(function (thumb) {
      thumb.addEventListener("click", function () {
        openImagePreview(s.imagens[parseInt(thumb.getAttribute("data-img-idx"), 10)]);
      });
    });
    planEl.body.querySelectorAll("[data-img-remove]").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var at = parseInt(btn.getAttribute("data-img-remove"), 10), img = s.imagens.splice(at, 1)[0];
        markPlanDirty(); renderPlan();
        showToast("Imagem removida.", { label: "Desfazer", run: function () { s.imagens.splice(at, 0, img); markPlanDirty(); renderPlan(); } });
      });
    });

    document.getElementById("addEncontroBtn").addEventListener("click", function () {
      s.encontros.push({ id: uid("enc"), nome: "Combate " + (s.encontros.length + 1), inimigos: [] });
      markPlanDirty(); renderPlan();
    });

    s.encontros.forEach(function (enc) {
      var listEl = planEl.body.querySelector('[data-encontro-list="' + enc.id + '"]');
      if (listEl) wireThreatRows(listEl, enc.inimigos, function () { markPlanDirty(); renderPlan(); });
    });

    planEl.body.querySelectorAll("[data-encontro-name]").forEach(function (inp) {
      inp.addEventListener("input", function () {
        var enc = s.encontros.find(function (e) { return e.id === inp.getAttribute("data-encontro-name"); });
        if (enc) { enc.nome = inp.value; markPlanDirty(); }
      });
    });
    planEl.body.querySelectorAll("[data-encontro-loot]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (s.status === "concluida") rwState.showDone = true;
        rwState.source = "s:" + s.id + ":" + btn.getAttribute("data-encontro-loot");
        saveRewardPrefs();
        showTab("recompensas");
        window.scrollTo(0, 0);
      });
    });
    planEl.body.querySelectorAll("[data-encontro-move]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var i = s.encontros.findIndex(function (e) { return e.id === btn.getAttribute("data-encontro-move"); });
        var j = i + parseInt(btn.getAttribute("data-dir"), 10);
        if (i < 0 || j < 0 || j >= s.encontros.length) return;
        var tmp = s.encontros[i]; s.encontros[i] = s.encontros[j]; s.encontros[j] = tmp;
        markPlanDirty(); renderPlan();
      });
    });
    planEl.body.querySelectorAll("[data-encontro-edit]").forEach(function (btn) {
      var encId = btn.getAttribute("data-encontro-edit");
      btn.addEventListener("click", function () {
        var enc = s.encontros.find(function (e) { return e.id === encId; });
        if (!enc) return;
        var sameLink = encEditRef && encEditRef.encontroId === encId;
        // Rascunho com criaturas que não estão salvas em lugar nenhum: pede um segundo clique.
        var linked = linkedCombat();
        var unsaved = encounter.length && !sameLink && !(linked && JSON.stringify(linked.enc.inimigos) === JSON.stringify(encounter));
        if (unsaved && !btn.classList.contains("btn-armed")) {
          btn.classList.add("btn-armed"); btn.textContent = "Substituir rascunho?";
          showToast("Montar combate tem um rascunho" + (linked ? " de outro combate" : "") + " não salvo. Clique de novo para trocar por este combate.");
          setTimeout(function () { btn.classList.remove("btn-armed"); btn.textContent = "✎ Editar"; }, 3500);
          return;
        }
        if (!sameLink || !encounter.length) encounter = JSON.parse(JSON.stringify(enc.inimigos));
        setEncEditRef({ sessionId: s.id, encontroId: encId });
        saveEncounter(); renderEncounter();
        showTab("encontro");
        window.scrollTo(0, 0);
      });
    });
    planEl.body.querySelectorAll("[data-encontro-export]").forEach(function (btn) {
      var encId = btn.getAttribute("data-encontro-export");
      btn.addEventListener("click", function () {
        var enc = s.encontros.find(function (e) { return e.id === encId; });
        if (!enc) return;
        exportThreatsToInitiative(enc.inimigos, enc.nome || "Combate");
      });
    });
    planEl.body.querySelectorAll("[data-encontro-remove]").forEach(function (btn) {
      var encId = btn.getAttribute("data-encontro-remove");
      armIconConfirm(btn, function () {
        s.encontros = s.encontros.filter(function (e) { return e.id !== encId; });
        markPlanDirty(); renderPlan();
      });
    });

    var editPartyBtn = document.getElementById("editPlanPartyBtn");
    if (editPartyBtn) editPartyBtn.addEventListener("click", function () { planPartyEditOpen = true; renderPlan(); });
    var savePartyBtn = document.getElementById("savePartyBtn");
    if (savePartyBtn) savePartyBtn.addEventListener("click", function () {
      var lvlInput = document.getElementById("partyLevelInput");
      var plrInput = document.getElementById("partyPlayersInput");
      party.level = Math.min(20, Math.max(1, parseInt(lvlInput.value, 10) || party.level));
      party.players = Math.max(1, parseInt(plrInput.value, 10) || party.players);
      saveParty();
      if (encEl.level) encEl.level.value = party.level;
      if (encEl.players) encEl.players.value = party.players;
      planPartyEditOpen = false;
      markPlanDirty(); renderPlan();
    });

    document.getElementById("saveSessionBtn").addEventListener("click", savePlanNow);

    var campSel = document.getElementById("fCampanha");
    if (campSel) campSel.addEventListener("change", function () {
      s.campanhaId = campSel.value;
      delete s.ordem; // a posição era da outra campanha
      s.atualizadoEm = Date.now();
      setActiveCampaign(s.campanhaId);
      planState.activeSessionId = s.id;
      renderPlan();
      queuePlanSave();
      showToast("Sessão movida para " + campaignLabel(activeCampaign()) + ".");
    });

    armConfirm(document.getElementById("deleteSessionBtn"), "Clique de novo para confirmar", function () {
      planState.sessions = planState.sessions.filter(function (x) { return x.id !== s.id; });
      pickCampaignSession();
      renderPlan(); renderEncounter();
      queuePlanSave(8000);
      showToast("Sessão «" + (s.titulo || "Sessão sem título") + "» excluída.", { label: "Desfazer", run: function () {
        planState.sessions.push(s);
        setActiveCampaign(s.campanhaId);
        planState.activeSessionId = s.id;
        renderPlan(); queuePlanSave();
      } });
    });
  }

  if (planEl.newSessionBtn) planEl.newSessionBtn.addEventListener("click", function () {
    var s = { id: uid("sess"), campanhaId: activeCampaign().id, titulo: "", data: "", status: "planejada", roteiro: "", encontros: [], imagens: [], criadoEm: Date.now(), atualizadoEm: Date.now() };
    planState.sessions.push(s);
    planState.activeSessionId = s.id;
    planPartyEditOpen = false;
    planRoteiroMode = "edit";
    queuePlanSave(4000);
    renderPlan();
    var t = document.getElementById("fTitulo");
    if (t) t.focus();
  });

  // ---------- shared threat-list rendering (Planejamento sessions + Encontro draft) ----------
  // Both lists share the same entry shape: {id, nome, nd, ndValue, xp, qty, pv, ca, tipo}.
  // Lacaio/Boss só muda a cor do peão na Iniciativa — clique no rótulo pra trocar.
  var typeLabelsThreat = { minion: "Lacaio", boss: "Monstro" };

  // Etiquetas de pendência da ficha: tesouro cadastrado e conferência com o
  // livro. Clicar abre a ficha no Bestiário pra resolver na hora.
  function creatureStatusHtml(id) {
    if (!id || !creatures.some(function (c) { return c.id === id; })) return "";
    var t = treasureList(id), conf = conferidos[id];
    return '<span class="er-status">' +
      (t.length
        ? '<button type="button" class="er-flag ok" data-enemy-ficha="' + escapeHtml(id) + '" title="Tesouro cadastrado no Bestiário">💰 ' + escapeHtml(t.join() === "nenhum" ? "Tesouro: Nenhum" : treasureLabel(t)) + '</button>'
        : '<button type="button" class="er-flag warn" data-enemy-ficha="' + escapeHtml(id) + '" title="A ficha não tem a linha Tesouro preenchida. Clique para abrir e marcar">⚠ tesouro não informado</button>') +
      (conf
        ? '<button type="button" class="er-flag ok" data-enemy-ficha="' + escapeHtml(id) + '" title="Conferido com o seu livro em ' + escapeHtml(conf.split("-").reverse().join("/")) + '">✓ conferido</button>'
        : '<button type="button" class="er-flag warn" data-enemy-ficha="' + escapeHtml(id) + '" title="Ainda não conferido com o seu livro. Clique para abrir a ficha">⚠ não conferido</button>') +
      '</span>';
  }
  function creatureStatusWarn(id) {
    if (!id) return "";
    var miss = [];
    if (!treasureList(id).length) miss.push("sem o tipo de tesouro cadastrado");
    if (!conferidos[id]) miss.push("não conferido com o livro");
    return miss.join(" e ");
  }

  function threatRowHtml(e, idx) {
    var tipo = e.tipo === "minion" ? "minion" : "boss";
    return '<div class="enemy-row">' +
      '<span class="er-name">' + escapeHtml(e.nome) + '</span>' +
      creatureStatusHtml(e.id) +
      '<button type="button" class="er-tipo" data-tipo="' + tipo + '" data-enemy-tipo="' + idx + '" title="Trocar entre Lacaio e Monstro (muda só a cor na Iniciativa)">' + typeLabelsThreat[tipo] + '</button>' +
      '<span class="er-nd">ND ' + escapeHtml(String(e.nd)) + '</span>' +
      (e.ca != null ? '<span class="er-pv">CA ' + escapeHtml(String(e.ca)) + '</span>' : '') +
      (e.pv != null ? '<span class="er-pv">PV ' + escapeHtml(String(e.pv)) + '</span>' : '') +
      '<span class="er-pv er-xp">' + fmtInt((e.xp || 0) * e.qty) + ' XP</span>' +
      '<span class="er-qty">' +
      '<button type="button" data-enemy-qty="-1" data-idx="' + idx + '" aria-label="Menos um">−</button>' +
      '<input type="number" class="er-qty-input" min="0" max="99" value="' + e.qty + '" data-enemy-setqty="' + idx + '" aria-label="Quantidade de ' + escapeHtml(e.nome) + '">' +
      '<button type="button" data-enemy-qty="1" data-idx="' + idx + '" aria-label="Mais um">+</button>' +
      '</span>' +
      '<button type="button" class="er-remove" data-enemy-remove="' + idx + '" aria-label="Remover">&times;</button>' +
      '</div>';
  }
  function threatListHtml(list) {
    return list.length ? list.map(threatRowHtml).join("") : '<div class="enemy-empty">Nenhuma criatura aqui ainda.</div>';
  }
  function wireThreatRows(container, list, onChange) {
    container.querySelectorAll("[data-enemy-ficha]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var c = creatures.find(function (x) { return x.id === btn.getAttribute("data-enemy-ficha"); });
        if (c) openDetail(c);
      });
    });
    container.querySelectorAll("[data-enemy-qty]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var idx = parseInt(btn.getAttribute("data-idx"), 10);
        var delta = parseInt(btn.getAttribute("data-enemy-qty"), 10);
        list[idx].qty += delta;
        if (list[idx].qty <= 0) list.splice(idx, 1);
        onChange();
      });
    });
    container.querySelectorAll("[data-enemy-setqty]").forEach(function (inp) {
      inp.addEventListener("focus", function () { inp.select(); });
      inp.addEventListener("change", function () {
        var idx = parseInt(inp.getAttribute("data-enemy-setqty"), 10), v = parseInt(inp.value, 10);
        if (isNaN(v)) { inp.value = list[idx].qty; return; }
        if (v <= 0) list.splice(idx, 1); else list[idx].qty = Math.min(99, v);
        onChange();
      });
    });
    container.querySelectorAll("[data-enemy-tipo]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var e = list[parseInt(btn.getAttribute("data-enemy-tipo"), 10)];
        e.tipo = e.tipo === "minion" ? "boss" : "minion";
        onChange();
      });
    });
    container.querySelectorAll("[data-enemy-remove]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        list.splice(parseInt(btn.getAttribute("data-enemy-remove"), 10), 1);
        onChange();
      });
    });
  }

  // Pushes each entry's qty as individual combatants into the Iniciativa
  // tracker (hp from pv, type from tipo) and jumps to that tab. Players are
  // never part of these lists — they're managed directly in Iniciativa and
  // always carried over, so nothing here can touch them.
  // Levar um combate (de Sessões ou de Montar combate) começa do zero: saem os monstros
  // antigos, os jogadores ficam sem iniciativa nem condições, e os monstros
  // que entram já vêm com a iniciativa rolada. Tudo num passo só do Desfazer.
  // Para somar reforços à luta em andamento existe o ⚔ do Bestiário.
  function exportThreatsToInitiative(list, sourceLabel) {
    if (!list.length) { showToast("Adicione criaturas primeiro."); return; }
    var count = 0;
    cancelEditing();
    resetCombatKeepingPlayers();
    list.forEach(function (e) {
      var full = creatures.find(function (x) { return x.id === e.id; });
      for (var i = 0; i < e.qty; i++) {
        initState.characters.push(monsterCombatant(full, {
          name: e.nome, type: e.tipo, hp: e.pv, ca: e.ca,
          creatureId: e.id, ndValue: e.ndValue, nd: e.nd
        }));
        count++;
      }
    });
    rollMonsterInitiative();
    saveInit();
    showTab("iniciativa");
    renderInit();
    var players = initState.characters.filter(function (c) { return c.type === "player"; });
    initEl.addCard.open = !players.length;
    window.scrollTo(0, 0);
    // cursor já na iniciativa do primeiro jogador; Tab vai para o próximo
    var first = players.length ? initEl.body.querySelector('[data-init-id="' + players[0].id + '"]') : null;
    if (first) first.focus();
    showToast((sourceLabel ? sourceLabel + ": " : "") + count + (count === 1 ? " monstro" : " monstros") + " com iniciativa rolada. " + (players.length ? "Falta a dos jogadores." : "Adicione os jogadores."), { label: "Desfazer", run: undoThis() });
  }

  // ---------- threat picker (reuses the shared modal for both the Encontro
  // draft and a Planejamento session's inimigos) ----------
  var pickerTarget = null; // {kind:"session", sessionId} | {kind:"encounter"}
  // Filtros lembrados entre uma abertura e outra do seletor.
  var pickerNd = "all", pickerType = "all";

  function openThreatPicker(target) {
    pickerTarget = target;
    renderThreatPicker("", pickerNd, pickerType);
    showModalOverlay(el.modalBody.querySelector("#pickerSearch"));
  }

  function renderThreatPicker(filterText, ndFilter, typeFilter) {
    typeFilter = typeFilter || "all";
    var q = (filterText || "").toLowerCase();
    var html = '<h3 class="picker-title">Adicionar criatura</h3>' +
      '<p class="pe-hint">Busque em português ou em inglês. Não achou o monstro? <button type="button" class="link-btn" id="pickerCreateBtn">Crie uma criatura personalizada</button> e ela passa a aparecer aqui junto com as outras.</p>' +
      '<div class="picker-tools">' +
      '<input type="text" id="pickerSearch" class="picker-search" placeholder="Buscar criatura (ex.: lobo, dragon)…" value="' + escapeHtml(filterText || "") + '">' +
      '<select id="pickerNdFilter" class="picker-nd-select">' +
      '<option value="all"' + (ndFilter === "all" ? " selected" : "") + '>Todos os ND</option>' +
      ndValues.map(function (v) { return '<option value="' + v + '"' + (String(ndFilter) === String(v) ? " selected" : "") + '>ND ' + escapeHtml(ndLabels[v]) + '</option>'; }).join("") +
      '</select>' +
      '<select id="pickerTypeFilter" class="picker-nd-select">' +
      '<option value="all"' + (typeFilter === "all" ? " selected" : "") + '>Todos os tipos</option>' +
      groups.map(function (g) { return '<option value="' + escapeHtml(g) + '"' + (typeFilter === g ? " selected" : "") + '>' + escapeHtml(g) + '</option>'; }).join("") +
      '</select>' +
      '</div>' +
      '<div class="pick-grid" id="pickerGrid">' + buildPickerGrid(q, ndFilter, typeFilter) + '</div>';
    el.modalBody.innerHTML = html;

    var searchInput = el.modalBody.querySelector("#pickerSearch");
    var ndSelect = el.modalBody.querySelector("#pickerNdFilter");
    var typeSelect = el.modalBody.querySelector("#pickerTypeFilter");
    function updateGrid() {
      pickerNd = ndSelect.value; pickerType = typeSelect.value;
      document.getElementById("pickerGrid").innerHTML = buildPickerGrid(searchInput.value.toLowerCase(), ndSelect.value, typeSelect.value);
      wirePickerGrid();
    }
    searchInput.addEventListener("input", updateGrid);
    ndSelect.addEventListener("change", updateGrid);
    typeSelect.addEventListener("change", updateGrid);
    wirePickerGrid();

    document.getElementById("pickerCreateBtn").addEventListener("click", function () {
      openCreatureForm(null, function () {
        renderThreatPicker("", pickerNd, pickerType);
        showModalOverlay(el.modalBody.querySelector("#pickerSearch"));
      });
    });
  }

  function buildPickerGrid(q, ndFilter, typeFilter) {
    var list = creatures.filter(function (c) {
      if (ndFilter !== "all" && String(c.ndValue) !== String(ndFilter)) return false;
      if (typeFilter && typeFilter !== "all" && c.grupo !== typeFilter) return false;
      if (q && !matchesQuery(c, q)) return false;
      return true;
    }).sort(function (a, b) { return a.ndValue - b.ndValue || a.nome.localeCompare(b.nome, "pt-BR"); });
    if (!list.length) return '<div class="pick-empty">Nenhuma criatura encontrada.</div>';
    return list.map(function (c) {
      var tier = ndTier(c.ndValue);
      var inDraft = encounter.find(function (e) { return e.id === c.id; });
      return '<button type="button" class="pick-opt" style="--pick-color:var(' + tier.css + ')" data-pick-id="' + c.id + '">' +
        '<span><span class="po-name">' + escapeHtml(c.nome) + '</span><br><span class="po-meta">' + escapeHtml(c.grupo) + ' · ' + fmtInt(c.xp || 0) + ' XP' + (c.custom ? ' · personalizada' : '') + '</span></span>' +
        '<span class="po-side"><span class="po-count"' + (inDraft ? '>×' + inDraft.qty : ' hidden>') + '</span><span class="po-nd">ND ' + escapeHtml(c.nd) + '</span></span>' +
        '</button>';
    }).join("");
  }

  function wirePickerGrid() {
    el.modalBody.querySelectorAll("[data-pick-id]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var c = creatures.find(function (x) { return x.id === btn.getAttribute("data-pick-id"); });
        if (!c) return;
        addThreatEntry({ id: c.id, nome: c.nome, nd: c.nd, ndValue: c.ndValue, xp: c.xp != null ? c.xp : xpForCr(c.ndValue), pv: c.pv != null ? c.pv : null, ca: c.ca != null ? c.ca : null, tipo: "boss" });
        var warn = creatureStatusWarn(c.id);
        var inList = encounter.find(function (e) { return e.id === c.id; }), tag = btn.querySelector(".po-count");
        if (inList && tag) { tag.hidden = false; tag.textContent = "×" + inList.qty; }
        showToast(c.nome + " adicionado." + (warn ? " ⚠ Ficha " + warn + "." : ""));
      });
    });
  }

  function addThreatEntry(entry) {
    if (!pickerTarget) return;
    var list;
    if (pickerTarget.kind === "encontro") {
      var s = findSession(pickerTarget.sessionId);
      var enc = s && s.encontros.find(function (e) { return e.id === pickerTarget.encontroId; });
      if (!enc) return;
      list = enc.inimigos;
    } else {
      list = encounter;
    }
    var existing = entry.id !== null ? list.find(function (e) { return e.id === entry.id; }) : null;
    if (existing) existing.qty++;
    else list.push({ id: entry.id, nome: entry.nome, nd: entry.nd, ndValue: entry.ndValue, xp: entry.xp, pv: entry.pv, ca: entry.ca, tipo: entry.tipo === "minion" ? "minion" : "boss", qty: 1 });

    if (pickerTarget.kind === "encontro") {
      planDirty = true;
      renderPlan();
      var saveBtn = document.getElementById("saveSessionBtn");
      if (saveBtn) saveBtn.disabled = false;
    } else {
      saveEncounter();
      renderEncounter();
    }
  }

  // ---------- save the Encontro draft into a Planejamento session ----------
  function openSaveToSessionPicker() {
    if (!encounter.length) { showToast("Adicione criaturas antes de salvar."); return; }
    var html = '<h3 class="picker-title">Salvar combate em… <small class="muted">' + escapeHtml(campaignLabel(activeCampaign())) + '</small></h3>';
    var camp = sortedSessions(campaignSessions());
    if (!camp.length) {
      html += '<p class="pe-hint">Nenhuma sessão ainda.</p>' +
        '<button type="button" class="btn-primary" id="createAndSaveBtn">+ Criar sessão e salvar aqui</button>';
    } else {
      html += '<div class="session-pick-list">' + camp.map(function (s) {
        return '<button type="button" class="session-pick-opt" data-save-session="' + s.id + '">' +
          escapeHtml(s.titulo || "Sessão sem título") +
          (s.encontros.length ? ' <small>(vira mais um combate — já tem ' + s.encontros.length + ')</small>' : '') +
          '</button>';
      }).join("") + '</div>' +
      '<button type="button" class="btn-ghost" id="createAndSaveBtn">+ Criar sessão nova e salvar aqui</button>';
    }
    el.modalBody.innerHTML = html;
    el.modalBody.querySelectorAll("[data-save-session]").forEach(function (btn) {
      btn.addEventListener("click", function () { saveEncounterIntoSession(btn.getAttribute("data-save-session")); });
    });
    var createBtn = document.getElementById("createAndSaveBtn");
    if (createBtn) createBtn.addEventListener("click", function () {
      var s = { id: uid("sess"), campanhaId: activeCampaign().id, titulo: "", data: "", status: "planejada", roteiro: "", encontros: [], imagens: [], criadoEm: Date.now(), atualizadoEm: Date.now() };
      planState.sessions.push(s);
      saveEncounterIntoSession(s.id);
    });
    showModalOverlay();
  }

  function saveEncounterIntoSession(sessionId) {
    var s = findSession(sessionId);
    if (!s) return;
    var newEnc = {
      id: uid("enc"),
      nome: "Combate " + (s.encontros.length + 1),
      inimigos: JSON.parse(JSON.stringify(encounter))
    };
    s.encontros.push(newEnc);
    setEncEditRef({ sessionId: s.id, encontroId: newEnc.id });
    renderEncLink();
    s.atualizadoEm = Date.now();
    planState.activeSessionId = sessionId;
    planDirty = true;
    closeModal();
    renderPlan();
    savePlanNow();
    showToast("Combate salvo em «" + (s.titulo || "Sessão sem título") + "».");
  }

  // ---------- sync (Claude artifact capability) ----------
  // Mesmo formato que a ferramenta de Artifact publica: esqueleto mínimo no
  // <head> e o conteúdo da página (title, style, shell, dados, script) no
  // <body>, pra uma publicação manual depois substituir o esqueleto em vez
  // de aninhar outro.
  var dmNotes = SYNCED_STATE && typeof SYNCED_STATE.notas === "string" ? SYNCED_STATE.notas : (storage.get("mesa-notas") || "");
  (function wireDmNotes() {
    var ta = document.getElementById("dmNotes"), st = document.getElementById("dmNotesStatus"), timer = null;
    if (!ta) return;
    ta.value = dmNotes;
    ta.addEventListener("input", function () {
      dmNotes = ta.value;
      storage.set("mesa-notas", dmNotes);
      writePendingSoon();
      st.textContent = "salvando…";
      clearTimeout(timer);
      timer = setTimeout(function () {
        Promise.resolve(savePlanNow()).then(function (ok) { st.textContent = ok ? "salvo" : "guardado neste aparelho, ainda não sincronizado"; });
      }, 1500);
    });
  })();

  function syncedStateSnapshot(newPlanState) {
    return {
      savedAt: Date.now(),
      sessions: newPlanState.sessions,
      players: newPlanState.players,
      activeSessionId: newPlanState.activeSessionId,
      campaigns: newPlanState.campaigns,
      activeCampaignId: newPlanState.activeCampaignId,
      party: party,
      customCreatures: getCustomCreatures(),
      treasureTags: treasureTags,
      conferidos: conferidos,
      notas: dmNotes
    };
  }

  function buildFullDocument(newPlanState) {
    var planJson = JSON.stringify(syncedStateSnapshot(newPlanState)).replace(/</g, "\\u003c");

    var pageHead =
      '<title>Mestre de Mesa</title>\n' +
      '<meta name="claude:search" content="Hub de mestre para RPG de mesa, compatível com a quinta edição (5E). Planeja sessões por campanha em cards que se arrastam para mudar a ordem, com roteiro, imagens e combates; tem fichas dos players com o que cada um pode fazer no turno, tracker de iniciativa, bestiário com busca, montagem de combates por XP e rolagem de tesouro. Painel em tons de pergaminho e vermelho, com abas.">\n' +
      '<meta name="description" content="Hub de mestre para RPG de mesa, compatível com a quinta edição (5E): sessões, fichas dos players, tracker de iniciativa, bestiário e montagem de combates pela provisão de XP.">\n' +
      '<style id="appStyle">' + STYLE_TEXT + '</style>';

    var bodyMarkup = BODY_SHELL_HTML +
      '\n<script type="application/json" id="planStateData">' + planJson + '</' + 'script>' +
      '\n<script id="appScript">' + SCRIPT_TEXT + '</' + 'script>';

    return '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style></style></head><body>' +
      pageHead + "\n" + bodyMarkup + "\n</body></html>";
  }

  // ---------- publicar ----------
  // Uma publicação por vez. O que mudar enquanto ela está no ar vai na
  // próxima; nada é marcado como salvo antes de ter subido.
  var syncReady = false, saving = null, saveAgain = false, holdSync = false, retries = 0, localToastShown = false;

  function savePlanNow() { planDirty = true; return flushSync(); }

  function flushSync() {
    clearTimeout(planSaveTimer);
    if (saving) { saveAgain = true; return saving; }
    saving = doFlush().catch(function () { return false; }).then(function (ok) {
      saving = null;
      if (saveAgain) { saveAgain = false; if (planDirty) queuePlanSave(); if (initDirty) queueInitSave(); }
      return ok;
    });
    return saving;
  }

  function saveUi(dirty, text) {
    var btn = document.getElementById("saveSessionBtn"), note = document.getElementById("savedNote");
    if (btn) btn.disabled = !dirty;
    if (note) note.textContent = text;
  }

  async function doFlush() {
    writePending();
    if (!syncReady) { queuePlanSave(1500); return false; }
    if (!claudeArtifact) {
      var saved = savePlanLocalFallback();
      planDirty = !saved; initDirty = false;
      saveUi(!saved, saved ? "salvo neste navegador" : "não coube no navegador");
      return true;
    }
    if (loadTrouble) {
      setSyncState("error", "sem os dados novos");
      saveUi(true, "guardado neste aparelho");
      if (!localToastShown) { localToastShown = true; showToast("Não consegui carregar a versão mais nova. Suas mudanças estão guardadas neste aparelho; recarregue para sincronizar.", { label: "Recarregar", run: function () { location.reload(); } }); }
      return false;
    }
    if (holdSync) return false;
    var files = {}, nextBase = null, combatAt = 0;
    if (planDirty) {
      var snap = syncedStateSnapshot(planState);
      files["estado.json"] = JSON.stringify(snap);
      nextBase = MestreSync.hashes(snap);
    }
    if (initDirty && filesPublishOk && !combatTrouble) {
      combatAt = Date.now();
      files["combate.json"] = JSON.stringify({ savedAt: combatAt, state: JSON.parse(combatSnap()) });
    }
    if (!nextBase && !combatAt) return true;
    planDirty = false; initDirty = false;
    setSyncState("saving", "salvando…");
    if (nextBase) saveUi(false, "salvando…");
    try {
      // Só os arquivos de dados: quem salvou continua na mesma tela
      // (filtros, rolagem, ficha aberta); as outras abas/aparelhos recarregam.
      if (filesPublishOk) {
        try {
          await claudeArtifact.publish(files);
          retries = 0;
          if (nextBase) syncBase = nextBase;
          if (combatAt) { initSync.base = combatAt; initSync.dirty = initDirty; storeInit(); }
          writePending();
          setSyncState("synced", "sincronizado");
          if (nextBase) saveUi(planDirty, planDirty ? "salvando em instantes…" : "salvo");
          return true;
        } catch (fe) {
          var fcode = fe && fe.code;
          // Sem o formato de arquivos aqui: cai pro jeito antigo (página inteira).
          if (fcode !== "capability_disabled" && fcode !== "capability_removed" && fcode !== "invalid_content" && fcode !== "transform_error") throw fe;
          filesPublishOk = false;
          if (!nextBase) { setSyncState("synced", "sincronizado"); return true; } // o combate fica só no aparelho
        }
      }
      await claudeArtifact.publish(buildFullDocument(planState));
      // sucesso: a própria página recarrega para a nova versão publicada
      return true;
    } catch (e) {
      if (nextBase) planDirty = true;
      if (combatAt) initDirty = true;
      writePending();
      var code = e && e.code;
      saveUi(true, "guardado neste aparelho");
      if (code === "conflict") {
        // O outro aparelho salvou primeiro: esta página vai recarregar e
        // reaplicar o que ficou em "mesa-pending".
        holdSync = true;
        setSyncState("saving", "juntando com o outro aparelho…");
        setTimeout(function () {
          showToast("Outro aparelho salvou mudanças. Recarregue para juntar com as suas.", { label: "Recarregar", run: function () { location.reload(); } });
        }, 15000);
      } else if (code === "not_writer" || code === "not_granted" || code === "consent_required" || code === "capability_disabled" || code === "capability_removed" || code === "not_declared") {
        claudeArtifact = null;
        savePlanLocalFallback();
        setSyncState("offline", "salvo neste navegador");
        planDirty = false;
        showToast("Sincronização indisponível: salvo só neste dispositivo.");
      } else if (code === "too_large") {
        setSyncState("error", "erro ao salvar");
        showToast("Ficou grande demais pra salvar. Remova alguma imagem e tente de novo.");
      } else if (code === "rate_limited" || retries < 2) {
        if (code !== "rate_limited") retries++;
        setSyncState("saving", "tentando de novo…");
        var wait = code === "rate_limited" ? 45000 : 6000 + Math.random() * 4000;
        if (planDirty) queuePlanSave(wait); else setTimeout(function () { if (initDirty) flushSync(); }, wait);
      } else {
        retries = 0;
        setSyncState("error", "erro ao salvar");
        showToast("Não consegui salvar agora. Está guardado neste aparelho.", { label: "Tentar de novo", run: savePlanNow });
      }
      return false;
    }
  }

  // Aba escondida ou fechando: grava já o que falta.
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "hidden") return;
    writePending();
    if ((planDirty || initDirty) && claudeArtifact) flushSync();
  });
  window.addEventListener("pagehide", writePending);

  // =====================================================================
  // RECOMPENSAS — tesouro individual e de covil (SRD 5.2.1)
  // =====================================================================
  // Fórmulas e chances próprias deste projeto. Os itens são os do SRD
  // (data/loot.js) e o valor por raridade também.
  var LOOT = typeof LOOT_TABLES !== "undefined" ? LOOT_TABLES : {};
  function lootName(tema, raridade, roll) {
    var rows = LOOT[tema] && LOOT[tema][raridade];
    if (!rows) return "";
    for (var i = 0; i < rows.length; i++) if (roll <= rows[i][0]) return rows[i][1];
    return "";
  }

  var INDIVIDUAL_TREASURE = [
    { n: 2, s: 6, m: 1, coin: "po" },
    { n: 3, s: 6, m: 5, coin: "po" },
    { n: 4, s: 6, m: 50, coin: "po" },
    { n: 6, s: 6, m: 200, coin: "po" }
  ];
  var HOARD_TREASURE = [
    { n: 3, s: 6, m: 30, items: { n: 1, s: 3, mod: -1 } },
    { n: 6, s: 6, m: 150, items: { n: 1, s: 4, mod: 0 } },
    { n: 6, s: 6, m: 1500, items: { n: 1, s: 4, mod: 0 } },
    { n: 8, s: 6, m: 10000, items: { n: 2, s: 3, mod: 0 } }
  ];
  // [limite superior do d100, raridade] por faixa de nível do grupo.
  var RARITY_BY_TIER = [
    [[60, "comum"], [95, "incomum"], [100, "raro"]],
    [[25, "comum"], [75, "incomum"], [97, "raro"], [100, "muitoRaro"]],
    [[10, "comum"], [35, "incomum"], [75, "raro"], [95, "muitoRaro"], [100, "lendario"]],
    [[25, "raro"], [70, "muitoRaro"], [100, "lendario"]]
  ];
  var RARITY_INFO = {
    comum: { nome: "Comum", valor: 100, css: "--nd-trivial" },
    incomum: { nome: "Incomum", valor: 400, css: "--nd-low" },
    raro: { nome: "Raro", valor: 4000, css: "--nd-mid" },
    muitoRaro: { nome: "Muito Raro", valor: 40000, css: "--nd-high" },
    lendario: { nome: "Lendário", valor: 200000, css: "--nd-extreme" }
  };
  var THEME_D4 = ["arcano", "belico", "utensilios", "reliquias"];
  var GEM_VALUES = [2000, 500, 200, 50, 20];
  var ART_VALUES = [3000, 800, 300, 100, 30];
  var TIER_LABELS = ["ND 0–4", "ND 5–10", "ND 11–16", "ND 17+"];

  function rollDieN(sides) { return 1 + Math.floor(Math.random() * sides); }
  function rollDiceN(n, sides) { var t = 0; for (var i = 0; i < n; i++) t += rollDieN(sides); return t; }
  function tierForCr(cr) { return cr <= 4 ? 0 : cr <= 10 ? 1 : cr <= 16 ? 2 : 3; }
  // A raridade dos itens é lida pelo NÍVEL dos
  // personagens (1–4, 5–10, 11–16, 17–20), não pelo ND do tesouro.
  function tierForLevel(lvl) { return lvl <= 4 ? 0 : lvl <= 10 ? 1 : lvl <= 16 ? 2 : 3; }
  var LEVEL_TIER_LABELS = ["níveis 1–4", "níveis 5–10", "níveis 11–16", "níveis 17–20"];
  function fmtFormula(f, m) { return f.n + "d" + f.s + (m && m !== 1 ? " × " + fmtInt(m) : ""); }

  // ---------- origem: rascunho do Planejador ou um combate de sessão ----------
  function rewardSources() {
    var list = [{ key: "draft", label: "Rascunho de Montar combate", inimigos: encounter, sessionId: null }];
    campaignSessions().forEach(function (s) {
      // Sessões concluídas ficam de fora, a não ser que peça pra mostrar.
      if (s.status === "concluida" && !rwState.showDone) return;
      s.encontros.forEach(function (enc) {
        list.push({ key: "s:" + s.id + ":" + enc.id, label: (s.titulo || "Sessão sem título") + " — " + (enc.nome || "Combate") + (enc.recompensa ? "  💰" : ""), inimigos: enc.inimigos, sessionId: s.id, encontroNome: enc.nome, enc: enc, session: s });
      });
    });
    return list;
  }

  var rwState = { source: "draft", theme: "auto", cr: "auto", individual: null, hoard: null };
  (function loadRewardState() {
    var raw = storage.get("mesa-reward");
    if (raw) { try { Object.assign(rwState, JSON.parse(raw)); } catch (e) {} }
  })();
  // O tesouro rolado fica guardado na origem: num combate de sessão, em
  // enc.recompensa (sincronizado com o resto do Planejamento); no rascunho,
  // só neste aparelho. rwState.individual/hoard são a cópia em uso.
  function saveRewardState() {
    var src = typeof currentSource === "function" && planState ? currentSource() : null;
    if (src && src.enc) {
      var loot = (rwState.individual || rwState.hoard) ? { individual: rwState.individual, hoard: rwState.hoard, salvoEm: Date.now() } : null;
      if (JSON.stringify(loot && { i: loot.individual, h: loot.hoard }) !== JSON.stringify(src.enc.recompensa && { i: src.enc.recompensa.individual, h: src.enc.recompensa.hoard })) {
        if (loot) src.enc.recompensa = loot; else delete src.enc.recompensa;
        planDirty = true;
        queuePlanSave();
      }
    } else if (src) {
      rwState.draftLoot = (rwState.individual || rwState.hoard) ? { individual: rwState.individual, hoard: rwState.hoard } : null;
    }
    saveRewardPrefs();
    if (typeof renderEncLoot === "function") renderEncLoot();
  }
  // Só as escolhas da aba (origem, tema, filtros), sem tocar no tesouro salvo.
  function saveRewardPrefs() {
    var copy = Object.assign({}, rwState);
    delete copy.individual; delete copy.hoard; delete copy.loadedFor;
    storage.set("mesa-reward", JSON.stringify(copy));
  }
  // Carrega o tesouro salvo da origem atual quando ela muda.
  function loadLootForSource() {
    var src = currentSource();
    if (rwState.loadedFor === src.key) return;
    // Versão anterior guardava um tesouro só, sem origem: passa a ser da origem atual.
    if (rwState.loadedFor === undefined && (rwState.individual || rwState.hoard)) { rwState.loadedFor = src.key; saveRewardState(); return; }
    var loot = src.enc ? src.enc.recompensa : rwState.draftLoot;
    rwState.individual = loot ? JSON.parse(JSON.stringify(loot.individual || null)) : null;
    rwState.hoard = loot ? JSON.parse(JSON.stringify(loot.hoard || null)) : null;
    rwState.loadedFor = src.key;
  }

  var rwEl = {
    source: document.getElementById("rwSource"),
    sourceSummary: document.getElementById("rwSourceSummary"),
    individualBtn: document.getElementById("rwIndividualBtn"),
    individual: document.getElementById("rwIndividual"),
    hoardCr: document.getElementById("rwHoardCr"),
    theme: document.getElementById("rwTheme"),
    themeNote: document.getElementById("rwThemeNote"),
    twice: document.getElementById("rwTwice"),
    showDone: document.getElementById("rwShowDone"),
    hoardBtn: document.getElementById("rwHoardBtn"),
    addItemBtn: document.getElementById("rwAddItemBtn"),
    hoard: document.getElementById("rwHoard"),
    summary: document.getElementById("rwSummary"),
    saveBtn: document.getElementById("rwSaveBtn"),
    copyBtn: document.getElementById("rwCopyBtn"),
    clearBtn: document.getElementById("rwClearBtn"),
    clearIndBtn: document.getElementById("rwClearIndBtn"),
    clearHoardBtn: document.getElementById("rwClearHoardBtn")
  };

  function currentSource() {
    var all = rewardSources();
    return all.find(function (x) { return x.key === rwState.source; }) || all[0];
  }

  function sourceStats(src) {
    var xp = 0, count = 0, maxCr = null;
    src.inimigos.forEach(function (e) {
      xp += (e.xp || 0) * e.qty;
      count += e.qty;
      if (maxCr === null || e.ndValue > maxCr) maxCr = e.ndValue;
    });
    return { xp: xp, count: count, maxCr: maxCr };
  }

  function hoardCr(src) {
    if (rwState.cr !== "auto") return parseFloat(rwState.cr);
    var st = sourceStats(src);
    return st.maxCr != null ? st.maxCr : 0;
  }

  // Tema automático: o da criatura de ND mais alto que tenha tema marcado
  // ("nenhum" e "não informado" são pulados). Sem nenhum, vira Qualquer.
  // Quem define o tesouro de covil é a criatura de ND mais alto que tenha
  // algum tipo que não seja só Individual/Nenhum. `options` são os tipos
  // dela (pode incluir Individual): com mais de um, o sorteio é na rolagem.
  function autoTheme(src) {
    var sorted = src.inimigos.slice().sort(function (a, b) { return b.ndValue - a.ndValue; });
    for (var i = 0; i < sorted.length; i++) {
      var list = treasureList(sorted[i].id).filter(function (k) { return k !== "nenhum"; });
      if (list.some(function (k) { return k !== "individual"; })) return { theme: list.length === 1 ? list[0] : null, options: list, from: sorted[i].nome };
    }
    // Todas marcadas como Individual/Nenhum: pelo livro não há tesouro de covil.
    var marked = src.inimigos.filter(function (e) { return treasureList(e.id).length; });
    // `missing`: criaturas sem tesouro cadastrado (vazio), que é diferente de
    // ter "Qualquer" marcado de propósito.
    var missing = src.inimigos.filter(function (e) { return !treasureList(e.id).length; }).map(function (e) { return e.nome; });
    return { theme: "qualquer", options: ["qualquer"], from: null, missing: missing, noHoard: src.inimigos.length > 0 && marked.length === src.inimigos.length };
  }

  function resolvedTheme(src) {
    if (rwState.theme !== "auto") return { theme: rwState.theme, options: [rwState.theme], from: null };
    return autoTheme(src);
  }

  function themeName(key) { return key === "qualquer" ? "Qualquer" : key === "individual" ? "Individual" : (TREASURE_THEMES[key] ? TREASURE_THEMES[key].nome : key); }

  function rollOneMagicItem(tier, theme) {
    var d100 = rollDieN(100);
    var raridade = RARITY_BY_TIER[tier].find(function (r) { return d100 <= r[0]; })[1];
    var tema = theme, temaRoll = null;
    if (theme === "qualquer") { temaRoll = rollDieN(4); tema = THEME_D4[temaRoll - 1]; }
    var itemRoll = rollDieN(100);
    return { raridade: raridade, tema: tema, d100: d100, temaRoll: temaRoll, itemRoll: itemRoll, nome: lootName(tema, raridade, itemRoll) };
  }
  // Valor pela tabela de raridades e valores de itens mágicos do SRD e sua
  // nota: consumível vale metade; Pergaminho de Magia vale o dobro do custo de
  // escrita (SRD 5.2.1). Só marco como consumível o que é sem dúvida.
  var SCROLL_COST = [15, 25, 100, 150, 1000, 1500, 10000, 12500, 15000, 50000];
  function itemValueText(it) {
    var base = RARITY_INFO[it.raridade].valor, nome = it.nome || "";
    var lv = nome.match(/^Pergaminho de Magia \((?:truque|(\d)º círculo)\)/);
    if (lv) return fmtInt(SCROLL_COST[lv[1] || 0] * 2) + " PO";
    if (/^(Poção|Óleo|Elixir|Filtro|Munição) /i.test(nome)) return fmtInt(base / 2) + " PO, consumível";
    if (/^(Arma|Armadura|Escudo) \+/i.test(nome)) return fmtInt(base) + " PO + o preço do item comum";
    return fmtInt(base) + " PO";
  }
  function itemTableName(it) { return themeName(it.tema) + " — " + RARITY_INFO[it.raridade].nome; }

  // Dinheiro do tesouro na forma do tema: Arcano em gemas, Religioso em
  // objetos de arte, o resto fica em moedas.
  function moneyForm(gp, tema) {
    var values = tema === "arcano" ? GEM_VALUES : tema === "reliquias" ? ART_VALUES : null;
    if (tema === "qualquer") return { text: fmtInt(gp) + " PO em qualquer forma: moedas, barras de comércio, mercadorias, gemas ou objetos de arte", parts: [] };
    if (!values) return { text: fmtInt(gp) + " PO em " + (TREASURE_THEMES[tema] ? TREASURE_THEMES[tema].forma : "moedas"), parts: [] };
    var left = gp, parts = [];
    values.forEach(function (v) {
      var q = Math.floor(left / v);
      if (q > 0) { parts.push({ qty: q, value: v }); left -= q * v; }
    });
    var one = tema === "arcano" ? "gema" : "objeto de arte", many = tema === "arcano" ? "gemas" : "objetos de arte";
    var txt = parts.map(function (p) { return p.qty + "× " + (p.qty > 1 ? many : one) + " de " + fmtInt(p.value) + " PO"; }).join(", ");
    if (left > 0) txt += (txt ? " + " : "") + fmtInt(left) + " PO em moedas";
    // a divisão em peças é só uma sugestão: o total é o que vale
    return { text: txt + " = " + fmtInt(gp) + " PO", parts: parts };
  }

  // ---------- rolagens ----------
  rwEl.individualBtn.addEventListener("click", function () {
    var src = currentSource();
    if (!src.inimigos.length) { showToast("Esse combate não tem criaturas."); return; }
    var rows = [], total = { po: 0, pl: 0 };
    src.inimigos.forEach(function (e) {
      if (treasureList(e.id).join() === "nenhum") return; // "Tesouro: Nenhum" no SRD 5.2.1
      var t = INDIVIDUAL_TREASURE[tierForCr(e.ndValue)];
      for (var i = 0; i < e.qty; i++) {
        var v = rollDiceN(t.n, t.s) * t.m;
        total[t.coin] += v;
        rows.push({ nome: e.qty > 1 ? e.nome + " " + (i + 1) : e.nome, nd: e.nd, valor: v, coin: t.coin, formula: fmtFormula(t, t.m) });
      }
    });
    rwState.individual = { rows: rows, total: total, sourceLabel: src.label };
    saveRewardState(); renderRewards();
  });

  // Lembrete: o tema caiu em "Qualquer" só porque ninguém no encontro tem
  // tesouro cadastrado. Com "Qualquer" marcado na ficha, rola direto.
  rwEl.hoardBtn.addEventListener("click", function () {
    var th = rwState.theme === "auto" ? autoTheme(currentSource()) : null;
    if (!th || th.from || !th.missing || !th.missing.length) { rollHoard(); return; }
    el.modalBody.innerHTML =
      '<h3 class="picker-title">Nenhum tesouro cadastrado</h3>' +
      '<p class="pe-hint">' + (th.missing.length === 1 ? 'Esta criatura está' : 'Estas criaturas estão') + ' sem a linha <b>Tesouro</b> preenchida:</p>' +
      '<div class="rw-chips" style="margin-bottom:14px;">' + th.missing.map(function (n) { return '<span class="enc-player-chip">' + escapeHtml(n) + '</span>'; }).join("") + '</div>' +
      '<p class="pe-hint">Sem isso o tesouro sai como <b>Qualquer</b> (1d4 de tema por item). Para usar o tema certo, marque o Tesouro na ficha do Bestiário ou escolha o tema no seletor desta aba.</p>' +
      '<div class="enc-toolbar" style="margin-bottom:0;">' +
      '<button type="button" class="btn-primary" id="rwRollAnyway">🎲 Rolar como Qualquer</button>' +
      '<button type="button" class="btn-ghost" id="rwRollCancel">Cancelar</button></div>';
    el.modalBody.querySelector("#rwRollAnyway").addEventListener("click", function () { closeModal(); rollHoard(); });
    el.modalBody.querySelector("#rwRollCancel").addEventListener("click", closeModal);
    showModalOverlay(el.modalBody.querySelector("#rwRollCancel"));
  });

  function rollHoard() {
    var src = currentSource();
    // Mais de um tipo na criatura: sorteia um. Se sair Individual, não há covil desta vez.
    var th = resolvedTheme(src);
    var drawnFrom = th.options.length > 1 ? th.options : null;
    var picked = drawnFrom ? drawnFrom[Math.floor(Math.random() * drawnFrom.length)] : th.theme;
    if (picked === "individual") {
      rwState.hoard = { none: true, drawnFrom: drawnFrom, themeFrom: th.from, items: [], sourceLabel: src.label };
      saveRewardState(); renderRewards();
      return;
    }
    th = { theme: picked, from: th.from };
    var cr = hoardCr(src);
    var tier = tierForCr(cr);
    var t = HOARD_TREASURE[tier];
    var mult = t.m;
    var coinDice = rollDiceN(t.n, t.s);
    var itemCount = Math.max(0, rollDiceN(t.items.n, t.items.s) + t.items.mod);
    // "Particularmente afeito a acumular tesouro (como um dragão)": rola duas vezes na tabela.
    var twice = !!rwState.twice;
    if (twice) { coinDice += rollDiceN(t.n, t.s); itemCount += Math.max(0, rollDiceN(t.items.n, t.items.s) + t.items.mod); }
    var moneyTheme = th.theme, moneyRoll = null; // "Qualquer": o livro deixa a forma do dinheiro livre
    var items = [];
    var levelTier = tierForLevel(party.level);
    for (var i = 0; i < itemCount; i++) items.push(rollOneMagicItem(levelTier, th.theme));
    rwState.hoard = {
      cr: cr, tier: tier, levelTier: levelTier, partyLevel: party.level, gp: coinDice * mult, twice: twice,
      coinFormula: (twice ? "2 × " : "") + fmtFormula(t, mult), coinDice: coinDice,
      itemFormula: (twice ? "2 × (" : "") + t.items.n + "d" + t.items.s + (t.items.mod ? " − " + (-t.items.mod) : "") + (twice ? ")" : ""), itemCount: itemCount,
      theme: th.theme, themeFrom: th.from, drawnFrom: drawnFrom, moneyTheme: moneyTheme, moneyRoll: moneyRoll,
      items: items, sourceLabel: src.label
    };
    saveRewardState(); renderRewards();
  }

  rwEl.addItemBtn.addEventListener("click", function () {
    var src = currentSource();
    if (!rwState.hoard || rwState.hoard.none) { showToast("Role o tesouro de covil primeiro."); return; }
    rwState.hoard.items.push(rollOneMagicItem(tierForLevel(party.level), rwState.hoard.theme));
    saveRewardState(); renderRewards();
  });

  rwEl.source.addEventListener("change", function () {
    rwState.source = rwEl.source.value;
    saveRewardPrefs(); renderRewards();
  });
  rwEl.hoardCr.addEventListener("change", function () { rwState.cr = rwEl.hoardCr.value; saveRewardPrefs(); renderRewards(); });
  rwEl.theme.addEventListener("change", function () { rwState.theme = rwEl.theme.value; saveRewardPrefs(); renderRewards(); });
  rwEl.twice.addEventListener("change", function () { rwState.twice = rwEl.twice.checked; saveRewardPrefs(); });
  rwEl.showDone.addEventListener("change", function () { rwState.showDone = rwEl.showDone.checked; saveRewardPrefs(); renderRewards(); });
  armConfirm(rwEl.clearBtn, "Clique de novo para confirmar", function () {
    rwState.individual = null; rwState.hoard = null;
    saveRewardState(); renderRewards();
  });
  armConfirm(rwEl.clearIndBtn, "Clique de novo para confirmar", function () {
    rwState.individual = null;
    saveRewardState(); renderRewards();
  });
  armConfirm(rwEl.clearHoardBtn, "Clique de novo para confirmar", function () {
    rwState.hoard = null;
    saveRewardState(); renderRewards();
  });

  // ---------- render ----------
  function lootSummary(loot) {
    var parts = [];
    if (loot.individual) parts.push("individual " + coinText(loot.individual.total));
    if (loot.hoard && loot.hoard.none) parts.push("sem covil (sorteio deu Individual)");
    else if (loot.hoard) {
      var named = loot.hoard.items.map(function (it) { return it.nome; }).filter(Boolean);
      parts.push("covil " + fmtInt(loot.hoard.gp) + " PO" + (loot.hoard.items.length ? " + " + loot.hoard.items.length + (loot.hoard.items.length === 1 ? " item" : " itens") + (named.length ? " (" + named.join(", ") + ")" : "") : ""));
    }
    return "Recompensa salva: " + (parts.join(" · ") || "vazia");
  }
  function coinText(c) {
    var parts = [];
    if (c.pl) parts.push(fmtInt(c.pl) + " PL");
    if (c.po) parts.push(fmtInt(c.po) + " PO");
    return parts.join(" + ") || "0 PO";
  }

  function itemRowHtml(it, idx) {
    var info = RARITY_INFO[it.raridade];
    // Tesouros rolados antes desta versão traziam um item do SRD já sorteado.
    var legacy = it.itemRoll == null;
    return '<div class="enemy-row rw-item">' +
      '<span class="rw-rarity" style="--chip-color:var(' + info.css + ')">' + info.nome + '</span>' +
      '<span class="rw-table" title="Raridade: d100 = ' + it.d100 + (it.temaRoll ? ' · tema: 1d4 = ' + it.temaRoll : '') + '">Tabela <b>' + escapeHtml(itemTableName(it)) + '</b></span>' +
      (legacy ? '' : '<span class="rw-d100" title="Rolagem na lista de itens do SRD deste tema e raridade">d100 = <b>' + it.itemRoll + '</b></span>') +
      '<span class="rw-value" title="Valor pela tabela de raridade do SRD: consumível vale metade; Pergaminho de Magia vale o dobro do custo de escrita; arma, armadura ou escudo soma o preço do item comum">' + escapeHtml(itemValueText(it)) + '</span>' +
      '<input type="text" class="rw-item-input" maxlength="80" value="' + escapeHtml(it.nome || "") + '" data-rw-name="' + idx + '" placeholder="nome do item" title="Pode trocar à mão" aria-label="Nome do item ' + (idx + 1) + '">' +
      (legacy ? '' : '<button type="button" class="btn-ghost rw-mini" data-rw-reroll="' + idx + '" title="Rolar o d100 de novo na mesma tabela">🎲</button>') +
      '<button type="button" class="er-remove" data-rw-remove="' + idx + '" aria-label="Remover item">&times;</button>' +
      '</div>';
  }

  function renderRewardSourceOptions() {
    var all = rewardSources();
    if (!all.some(function (x) { return x.key === rwState.source; })) rwState.source = "draft";
    if (rwEl.showDone) rwEl.showDone.checked = !!rwState.showDone;
    rwEl.source.innerHTML = all.map(function (x) {
      return '<option value="' + escapeHtml(x.key) + '"' + (x.key === rwState.source ? " selected" : "") + '>' + escapeHtml(x.label) + '</option>';
    }).join("");
  }

  function renderRewards() {
    renderRewardSourceOptions();
    loadLootForSource();
    var src = currentSource();
    var st = sourceStats(src);

    rwEl.sourceSummary.innerHTML = src.inimigos.length
      ? '<div class="rw-chips">' + src.inimigos.map(function (e) {
          var tag = treasureLabel(treasureList(e.id));
          return '<span class="enc-player-chip">' + escapeHtml(e.nome) + (e.qty > 1 ? ' ×' + e.qty : '') +
            ' <span class="muted">ND ' + escapeHtml(String(e.nd)) + (tag ? ' · ' + escapeHtml(tag.toLowerCase() === "sem tesouro" ? "sem tesouro" : tag) : '') + '</span></span>';
        }).join("") + '</div>' +
        '<p class="pe-hint" style="margin-bottom:0;">' + st.count + (st.count === 1 ? " criatura" : " criaturas") + ' · ' + fmtInt(st.xp) + ' XP (' + fmtInt(st.xp / party.players) + ' por jogador, grupo de ' + party.players + ')</p>'
      : '<div class="enemy-empty">Esse combate está vazio. Adicione criaturas em Montar combate.</div>';

    // ND do tesouro
    var autoCr = st.maxCr != null ? st.maxCr : 0;
    rwEl.hoardCr.innerHTML = '<option value="auto">Automático (ND ' + formatND(autoCr) + ')</option>' +
      ND_OPTIONS.map(function (v) { return '<option value="' + v + '"' + (String(rwState.cr) === String(v) ? " selected" : "") + '>ND ' + formatND(v) + '</option>'; }).join("");
    if (rwState.cr === "auto") rwEl.hoardCr.value = "auto";
    rwEl.theme.value = rwState.theme;

    var th = resolvedTheme(src);
    rwEl.twice.checked = !!rwState.twice;
    rwEl.themeNote.innerHTML = rwState.theme === "auto"
      ? (th.from
        ? (th.options.length > 1
            ? 'Tesouro de ' + escapeHtml(th.from) + ': <b>' + escapeHtml(treasureLabel(th.options)) + '</b>. Um deles é sorteado ao rolar' + (th.options.indexOf("individual") !== -1 ? ' (se sair Individual, não há tesouro de covil desta vez).' : '.')
            : 'Tema <b>' + escapeHtml(themeName(th.theme)) + '</b>, de ' + escapeHtml(th.from) + '. ' + escapeHtml(TREASURE_THEMES[th.theme] ? "Dinheiro em " + TREASURE_THEMES[th.theme].forma + "." : ""))
        : th.noHoard
          ? 'Estas criaturas <b>não têm tesouro de covil</b> (todas marcadas como Individual ou Nenhum): use só o Tesouro individual acima. Se rolar mesmo assim, vale <b>Qualquer</b>.'
          : 'Nenhuma criatura deste combate tem tema marcado, então vale <b>Qualquer</b> (1d4 por item). Marque o tema na ficha do Bestiário.')
      : '';
    rwEl.themeNote.innerHTML += ' Raridade dos itens pelo nível do grupo: <b>nível ' + party.level + '</b> (' + LEVEL_TIER_LABELS[tierForLevel(party.level)] + '), definido em Montar combate.';

    // tesouro individual
    var ind = rwState.individual;
    rwEl.individual.innerHTML = ind
      ? '<div class="rw-total">' + coinText(ind.total) + '</div>' +
        '<details class="rw-details"><summary>Rolagem por criatura (' + ind.rows.length + ')</summary><div class="rw-roll-list">' +
        ind.rows.map(function (r) { return '<div><span>' + escapeHtml(r.nome) + ' <span class="muted">ND ' + escapeHtml(String(r.nd)) + ' · ' + r.formula + '</span></span><b>' + fmtInt(r.valor) + ' ' + r.coin.toUpperCase() + '</b></div>'; }).join("") +
        '</div></details>'
      : '';

    // tesouro de covil
    var h = rwState.hoard;
    if (h && h.none) {
      rwEl.hoard.innerHTML = '<div class="enemy-empty"><b>Sorteio: Individual</b> (entre ' + escapeHtml(treasureLabel(h.drawnFrom, " e ")) + ', de ' + escapeHtml(h.themeFrom) + ').<br>Sem tesouro de covil desta vez: vale só o tesouro individual. Clique em rolar para sortear de novo.</div>';
    } else if (h) {
      var form = moneyForm(h.gp, h.moneyTheme);
      rwEl.hoard.innerHTML =
        '<div class="rw-total">' + fmtInt(h.gp) + ' PO</div>' +
        '<p class="pe-hint">' + TIER_LABELS[h.tier] + ' (ND ' + formatND(h.cr) + ') · moedas ' + h.coinFormula + ' (rolou ' + h.coinDice + ') · tema ' + escapeHtml(themeName(h.theme)) + (h.drawnFrom ? ' (sorteado entre ' + escapeHtml(treasureLabel(h.drawnFrom, " e ")) + ')' : '') +
        (h.twice ? ' · rolado duas vezes (acumulador)' : '') + '</p>' +
        '<div class="rw-form"><span class="label">Forma</span>' + escapeHtml(form.text) + '</div>' +
        '<div class="section-label">Itens mágicos · ' + h.itemFormula + ' = ' + h.itemCount + (h.partyLevel ? ' · raridade pelo grupo de nível ' + h.partyLevel : '') + '</div>' +
        '<div class="enemy-list">' + (h.items.length ? h.items.map(itemRowHtml).join("") : '<div class="enemy-empty">Nenhum item mágico neste tesouro.</div>') + '</div>';
      rwEl.hoard.querySelectorAll("[data-rw-name]").forEach(function (inp) {
        // sem redesenhar a cada tecla, pra não perder o foco; o resumo atualiza ao sair do campo
        inp.addEventListener("input", function () { h.items[parseInt(inp.getAttribute("data-rw-name"), 10)].nome = inp.value; saveRewardState(); });
        inp.addEventListener("change", function () { renderRewards(); });
      });
      rwEl.hoard.querySelectorAll("[data-rw-reroll]").forEach(function (b) {
        b.addEventListener("click", function () {
          var it = h.items[parseInt(b.getAttribute("data-rw-reroll"), 10)];
          it.itemRoll = rollDieN(100); it.nome = lootName(it.tema, it.raridade, it.itemRoll);
          saveRewardState(); renderRewards();
        });
      });
      rwEl.hoard.querySelectorAll("[data-rw-remove]").forEach(function (b) {
        b.addEventListener("click", function () {
          h.items.splice(parseInt(b.getAttribute("data-rw-remove"), 10), 1);
          saveRewardState(); renderRewards();
        });
      });
    } else {
      rwEl.hoard.innerHTML = "";
    }

    // cada Limpar só aparece quando há algo rolado naquela parte
    rwEl.clearIndBtn.hidden = !rwState.individual;
    rwEl.clearHoardBtn.hidden = !rwState.hoard;
    rwEl.clearBtn.hidden = !(rwState.individual || rwState.hoard);

    rwEl.summary.innerHTML = '<div class="rw-summary-text">' + renderMarkdownLite(rewardMarkdown()) + '</div>';
    rwEl.saveBtn.textContent = src.sessionId ? "📜 Adicionar ao roteiro da sessão" : "📜 Adicionar ao roteiro de uma sessão";
  }

  function rewardMarkdown() {
    var src = currentSource();
    var st = sourceStats(src);
    var lines = ["## Recompensas — " + (src.sessionId ? (src.encontroNome || "Combate") : "Combate")];
    if (st.count) lines.push("- **XP:** " + fmtInt(st.xp) + " (" + fmtInt(st.xp / party.players) + " por jogador)");
    if (rwState.individual) lines.push("- **Tesouro individual:** " + coinText(rwState.individual.total));
    // SRD 5.2.1: o tesouro é adicional ao equipamento do bloco de estatísticas.
    var gear = src.inimigos.map(function (e) {
      var c = creatures.find(function (x) { return x.id === e.id; });
      return c && c.equipamento ? e.nome + (e.qty > 1 ? " ×" + e.qty : "") + ": " + c.equipamento : null;
    }).filter(Boolean);
    if (gear.length) lines.push("- **Equipamento dos monstros (além do tesouro):** " + gear.join("; "));
    var h = rwState.hoard;
    if (h && h.none) {
      lines.push("- **Tesouro de covil:** não há. O sorteio entre " + treasureLabel(h.drawnFrom, " e ") + " deu Individual.");
    } else if (h) {
      lines.push("- **Tesouro de covil (" + TIER_LABELS[h.tier] + ", tema " + themeName(h.theme) + "):** " + moneyForm(h.gp, h.moneyTheme).text);
      if (h.items.length) {
        lines.push("- **Itens mágicos:**");
        h.items.forEach(function (it) {
          lines.push("- " + (it.nome ? it.nome + " — " : "Item mágico — ") + "tabela " + itemTableName(it) + (it.itemRoll != null ? ", d100 " + it.itemRoll : "") + " (" + itemValueText(it) + ")");
        });
      }
    }
    if (lines.length === 1) lines.push("Nada rolado ainda.");
    return lines.join("\n");
  }

  rwEl.copyBtn.addEventListener("click", function () {
    var text = rewardMarkdown();
    function fallback() {
      el.modalBody.innerHTML = '<h3 class="picker-title">Copiar recompensa</h3><textarea class="plan-roteiro" id="rwCopyArea" readonly>' + escapeHtml(text) + '</textarea>';
      showModalOverlay();
      var ta = document.getElementById("rwCopyArea"); ta.focus(); ta.select();
    }
    try {
      navigator.clipboard.writeText(text).then(function () { showToast("Recompensa copiada."); }, fallback);
    } catch (e) { fallback(); }
  });

  function appendRewardToSession(sessionId) {
    var s = findSession(sessionId);
    if (!s) return;
    s.roteiro = (s.roteiro ? s.roteiro.replace(/\s+$/, "") + "\n\n" : "") + rewardMarkdown() + "\n";
    s.atualizadoEm = Date.now();
    planState.activeSessionId = sessionId;
    planDirty = true;
    closeModal();
    renderPlan();
    showToast("Recompensa adicionada em «" + (s.titulo || "Sessão sem título") + "».");
    savePlanNow();
  }

  rwEl.saveBtn.addEventListener("click", function () {
    if (!rwState.individual && !rwState.hoard) { showToast("Role algum tesouro antes."); return; }
    var src = currentSource();
    if (src.sessionId) { appendRewardToSession(src.sessionId); return; }
    if (!campaignSessions().length) { showToast("Crie uma sessão na aba Sessões primeiro."); return; }
    el.modalBody.innerHTML = '<h3 class="picker-title">Adicionar ao roteiro de…</h3><div class="session-pick-list">' +
      sortedSessions(campaignSessions()).map(function (s) {
        return '<button type="button" class="session-pick-opt" data-rw-session="' + s.id + '">' + escapeHtml(s.titulo || "Sessão sem título") + '</button>';
      }).join("") + '</div>';
    el.modalBody.querySelectorAll("[data-rw-session]").forEach(function (b) {
      b.addEventListener("click", function () { appendRewardToSession(b.getAttribute("data-rw-session")); });
    });
    showModalOverlay();
  });

  // ---------- init ----------
  restoreBestiaryUI();
  updateNdUI();
  render();
  renderEncounter();
  renderInit();
  renderCampaignBar();
  renderPlan();
  renderRewards();
  renderPlayers();
  showTab(savedTab());
  if (initState.currentTurn !== -1) initEl.addCard.open = false;
  restoreBestiaryScroll();
  restorePlanUi();
  initPlanSync();
  function abrirPeloLink() {
    var h = location.hash.slice(1), c = h.indexOf("criatura-") === 0 && creatures.find(function (x) { return x.id === h.slice(9); });
    if (c) { showTab("bestiario"); openDetail(c); }
    else if (Object.prototype.hasOwnProperty.call(tabs, h)) showTab(h);
  }
  window.addEventListener("hashchange", abrirPeloLink);
  abrirPeloLink();
  }
})();
