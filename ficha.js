// Lê a ficha exportada pelo site dos jogadores (.json) e monta o que a aba
// Players mostra. Só leitura, sem DOM: testado em tools/test_ficha.js.
// CA, CDs e bônus são calculados aqui, porque o arquivo não traz prontos.
var FichaPlayer = (function () {
  var R = typeof REGRAS !== "undefined" ? REGRAS : require("./data/regras.js");
  var ATR = [["forca", "Força", "For"], ["destreza", "Destreza", "Des"], ["constituicao", "Constituição", "Con"],
    ["inteligencia", "Inteligência", "Int"], ["sabedoria", "Sabedoria", "Sab"], ["carisma", "Carisma", "Car"]];
  var PERICIAS = { "Acrobacia": "destreza", "Arcanismo": "inteligencia", "Atletismo": "forca", "Atuação": "carisma", "Enganação": "carisma",
    "Furtividade": "destreza", "História": "inteligencia", "Intimidação": "carisma", "Intuição": "sabedoria", "Investigação": "inteligencia",
    "Lidar com Animais": "sabedoria", "Medicina": "sabedoria", "Natureza": "inteligencia", "Percepção": "sabedoria", "Persuasão": "carisma",
    "Prestidigitação": "destreza", "Religião": "inteligencia", "Sobrevivência": "sabedoria" };
  var CONJURA = { bardo: "carisma", bruxo: "carisma", clerigo: "sabedoria", druida: "sabedoria", feiticeiro: "carisma", guardiao: "sabedoria", mago: "inteligencia", paladino: "carisma" };

  function fold(t) { return String(t == null ? "" : t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim(); }
  function lista(v) { return Array.isArray(v) ? v.filter(function (x) { return x != null; }) : []; }
  function num(v, d) { var n = typeof v === "number" ? v : parseInt(v, 10); return isFinite(n) ? n : d; }
  function sinal(n) { return (n >= 0 ? "+" : "−") + Math.abs(n); }
  function nomeDe(x) { return typeof x === "string" ? x : x && x.nome ? String(x.nome) : ""; }
  function achar(mapa, nome) {
    var f = fold(nome);
    return Object.keys(mapa).find(function (k) { return fold(k) === f; });
  }

  // Texto do arquivo -> lista de fichas. Lança Error com mensagem pronta.
  function ler(texto) {
    var j;
    try { j = JSON.parse(texto); } catch (e) { throw new Error("não é um .json válido"); }
    var l = Array.isArray(j) ? j : [j];
    l = l.filter(function (f) { return f && typeof f === "object" && typeof f.nome === "string" && f.nome.trim() && f.atributos && typeof f.atributos === "object"; });
    if (!l.length) throw new Error("não parece uma ficha exportada (faltam nome e atributos)");
    return l;
  }
  function idDe(f) { return "pl_" + (f.id ? String(f.id) : fold(f.nome)).replace(/[^\w-]+/g, "-"); }

  function classesDe(f) {
    var l = lista(f.classes).filter(function (c) { return c && c.classe; });
    if (!l.length && f.classe) l = [{ classe: f.classe, subclasse: f.subclasse, nivel: f.nivel }];
    return l.map(function (c) { return { nome: String(c.classe), sub: c.subclasse ? String(c.subclasse) : "", nivel: num(c.nivel, 1) }; });
  }

  function montar(f) {
    var classes = classesDe(f);
    var nivel = num(f.nivel, 0) || classes.reduce(function (s, c) { return s + c.nivel; }, 0) || 1;
    var pb = 2 + Math.floor((nivel - 1) / 4);
    var mod = {};
    ATR.forEach(function (a) { mod[a[0]] = Math.floor((num(f.atributos[a[0]], 10) - 10) / 2); });
    function nivelEm(nome) { var c = classes.find(function (x) { return fold(x.nome) === nome; }); return c ? c.nivel : 0; }
    var talentos = lista(f.talentos).map(nomeDe).filter(Boolean);
    if (f.talento_antecedente && talentos.indexOf(f.talento_antecedente) === -1) talentos.push(String(f.talento_antecedente));
    var escolhas = fold(JSON.stringify([talentos, f.escolhas_classe, f.extras_classe, f.escolhas_talento]));
    function temTalento(n) { return new RegExp('"' + fold(n) + '["( ]').test(escolhas); }

    // Item vale quando está equipado (e sintonizado, se precisar).
    var itens = lista(f.inventario).filter(function (i) { return i && i.nome; });
    function ativo(i) { return !!i.equipado && !(i.dados && i.dados.requer_sintonizacao && !i.sintonizado); }
    function soma(alvos, so) {
      return (so ? [so] : itens.filter(ativo)).reduce(function (s, i) {
        return s + lista(i.dados && i.dados.efeitos).reduce(function (t, e) { return t + (e && alvos.indexOf(fold(e.alvo)) !== -1 ? num(e.valor, 0) : 0); }, 0);
      }, 0);
    }

    // ---- CA ----
    var corpo = null, escudo = null;
    itens.filter(function (i) { return i.equipado && i.dados && i.dados.ca != null; }).forEach(function (i) {
      var txt = String(i.dados.ca), base = num((txt.match(/\d+/) || [])[0], 0);
      if (/escudo/.test(fold(i.dados.categoria) + " " + fold(i.nome))) { if (!escudo || base > escudo.v) escudo = { v: base, nome: i.nome }; return; }
      var des = /des/i.test(txt) ? mod.destreza : 0, max = txt.match(/m[aá]x\D*(\d+)/i);
      var teto = max ? +max[1] : Infinity;
      var v = base + Math.min(des, teto) + (temTalento("Defensivo") ? 1 : 0);
      if (!corpo || v > corpo.v) corpo = { v: v, nome: i.nome };
    });
    if (!corpo) {
      corpo = { v: 10 + mod.destreza, nome: "sem armadura" };
      if (nivelEm("barbaro")) corpo.v = Math.max(corpo.v, 10 + mod.destreza + mod.constituicao);
      if (nivelEm("monge") && !escudo) corpo.v = Math.max(corpo.v, 10 + mod.destreza + mod.sabedoria);
      if (classes.some(function (c) { return /draconica/.test(fold(c.sub)) || (/danca/.test(fold(c.sub)) && !escudo); })) corpo.v = Math.max(corpo.v, 10 + mod.destreza + mod.carisma);
    }
    var caItens = soma(["ca", "classe_armadura", "classe_de_armadura"]);
    var ca = corpo.v + (escudo ? escudo.v : 0) + caItens;
    var caNota = [corpo.nome + " " + corpo.v].concat(escudo ? [escudo.nome + " " + sinal(escudo.v)] : [], caItens ? ["itens " + sinal(caItens)] : []).join(", ");

    // ---- salvaguardas e perícias ----
    var prof = lista(f.salvaguardas_proficientes).map(fold);
    var aura = nivelEm("paladino") >= 6 ? Math.max(1, mod.carisma) : 0;
    var bonusSalv = soma(["salvaguarda", "salvaguardas"]) + aura;
    var atributos = ATR.map(function (a) {
      var p = prof.indexOf(fold(a[1])) !== -1;
      return { nome: a[1], sigla: a[2], valor: num(f.atributos[a[0]], 10), mod: mod[a[0]], salv: mod[a[0]] + (p ? pb : 0) + bonusSalv, prof: p };
    });
    var ppl = lista(f.pericias_proficientes).map(fold), pex = lista(f.pericias_expertise).map(fold);
    var ordem = fold([f.ordem_primal, f.ordem_divina, f.extras_classe && f.extras_classe.ordem].join(" "));
    var sabio = /xama/.test(ordem) ? ["Arcanismo", "Natureza"] : /taumaturgo/.test(ordem) ? ["Arcanismo", "Religião"] : [];
    var pericias = Object.keys(PERICIAS).map(function (n) {
      var e = pex.indexOf(fold(n)) !== -1, p = e || ppl.indexOf(fold(n)) !== -1;
      var b = mod[PERICIAS[n]] + (e ? 2 * pb : p ? pb : nivelEm("bardo") >= 2 ? Math.floor(pb / 2) : 0);
      if (sabio.indexOf(n) !== -1) b += Math.max(1, mod.sabedoria);
      return { nome: n, bonus: b, prof: p, esp: e };
    });
    function per(n) { return pericias.find(function (p) { return p.nome === n; }).bonus; }

    // ---- conjuração ----
    var atqMagia = soma(["ataque_magia"]), cdMagia = soma(["cd_magia", "cd_magias"]);
    var conj = classes.map(function (c) {
      var a = CONJURA[fold(c.nome)] || null;
      return a ? { classe: c.nome, cd: 8 + pb + mod[a] + cdMagia, atq: pb + mod[a] + atqMagia } : null;
    }).filter(Boolean);
    lista(f.iniciado_em_magia_instancias).forEach(function (i) {
      if (conj.length || !i || mod[fold(i.atributo)] == null) return;
      conj.push({ classe: String(i.lista || "Iniciado em Magia"), cd: 8 + pb + mod[fold(i.atributo)] + cdMagia, atq: pb + mod[fold(i.atributo)] + atqMagia });
    });

    var vistas = {}, magias = [];
    function magia(m, extra) {
      var nome = nomeDe(m);
      if (!nome) return null;
      var curto = nome.replace(/ de [^ ]+$/, "");
      var k = achar(R.magias, nome) || achar(R.magias, curto) || achar(R.magias, curto + " Arcana"), d = k ? R.magias[k] : null;
      var c = conj.find(function (x) { return fold(x.classe) === fold(m.classe); }) || conj[0];
      var o = { nome: k || nome, c: num(m.circulo, d ? d.c : 0), q: d ? d.q : "?", cd: c ? c.cd : null, bonus: c ? c.atq : null };
      if (d) {
        ["alc", "dur", "conc", "rit", "gat", "tempo", "salv", "dano", "atq", "r"].forEach(function (p) { if (d[p] != null) o[p] = d[p]; });
        // Truque: os dados crescem nos níveis 5, 11 e 17 (Raio Místico ganha raios).
        var vezes = nivel >= 17 ? 4 : nivel >= 11 ? 3 : nivel >= 5 ? 2 : 1;
        if (d.c === 0 && o.dano) o.dano = k === "Raio Místico" ? (vezes > 1 ? vezes + " raios de " : "") + o.dano : o.dano.replace(/^\d+/, function (n) { return n * vezes; });
      } else if (m.descricao) o.r = String(m.descricao).slice(0, 400);
      return Object.assign(o, extra);
    }
    function addMagia(m, extra) {
      var o = magia(m, extra);
      if (!o || vistas[fold(o.nome)]) return;
      vistas[fold(o.nome)] = true;
      magias.push(o);
    }
    lista(f.magias_preparadas).forEach(function (m) { addMagia(m); });
    lista(f.magias_conhecidas).forEach(function (m) { if (num(m.circulo, 0) === 0) addMagia(m); });
    lista(f.magias_customizadas).forEach(function (m) { addMagia(m); });
    // No grimório mas fora das preparadas: aparece na lista, não no turno.
    lista(f.magias_conhecidas).concat(lista(f.grimorio)).forEach(function (m) { addMagia(m, { guardada: true }); });
    magias.sort(function (a, b) { return a.c - b.c || a.nome.localeCompare(b.nome, "pt-BR"); });
    var doItem = [];
    itens.filter(ativo).forEach(function (i) {
      lista(i.dados && i.dados.magias).forEach(function (m) {
        var cargas = m.custo && num(m.custo.cargas, 0);
        var o = magia({ nome: m.nome, circulo: m.circulo_base }, { item: i.nome + (cargas ? ", " + cargas + (cargas === 1 ? " carga" : " cargas") : "") });
        if (o) doItem.push(o);
      });
    });

    // ---- características ----
    var secoes = { A: [], B: [], R: [], T: [], P: [] }, foraDoLivro = [], ataques = 1;
    function poe(q, nome, r, de) { if (secoes[q]) secoes[q].push({ nome: nome, r: r, de: de }); }
    classes.forEach(function (c) {
      var k = achar(R.classes, c.nome);
      if (!k) { foraDoLivro.push(c.nome); return; }
      var subs = R.classes[k], fs = fold(c.sub);
      var sk = fs && Object.keys(subs).find(function (s) { return s && (fold(s) === fs || fold(s).indexOf(fs) !== -1 || fs.indexOf(fold(s)) !== -1); });
      if (fs && !sk) foraDoLivro.push(c.sub);
      subs[""].map(function (x) { return [x, k]; }).concat(sk ? subs[sk].map(function (x) { return [x, sk]; }) : []).forEach(function (par) {
        var x = par[0];
        if (x[0] > c.nivel) return;
        var n = /^Ataque Extra$/.test(x[2]) ? 2 : /^Dois Ataques Extras$/.test(x[2]) ? 3 : /^Três Ataques Extras$/.test(x[2]) ? 4 : 0;
        if (n) { ataques = Math.max(ataques, n); return; }
        poe(x[1], x[2], x[3], par[1]);
      });
    });
    var esp = Object.keys(R.especies).find(function (e) { return f.especie && fold(f.especie).indexOf(fold(e)) === 0; });
    if (esp) R.especies[esp].forEach(function (x) { poe(x[0], x[1], x[2], esp); });
    talentos.forEach(function (t) {
      var k = achar(R.talentos, t) || achar(R.talentos, t.replace(/\s*\(.*$/, ""));
      if (k) poe(R.talentos[k][0], t, R.talentos[k][1], "Talento"); else poe("P", t, "", "Talento");
    });

    // ---- ataques com arma ----
    var armas = itens.filter(function (i) { return i.dados && i.dados.dano && (i.tipo === "arma" || i.dados.categoria); }).map(function (i) {
      var d = i.dados, props = fold(d.propriedades), a = fold(d.atributo);
      if (mod[a] == null) a = /distancia/.test(fold(d.categoria)) ? "destreza" : /acuidade/.test(props) && mod.destreza > mod.forca ? "destreza" : "forca";
      if (nivelEm("monge") && a === "forca" && mod.destreza > mod.forca && /simples/.test(fold(d.categoria))) a = "destreza";
      var vale = ativo(i), m = mod[a] + (vale ? soma(["dano_arma"], i) : 0);
      return { nome: i.nome, atq: mod[a] + pb + (vale ? soma(["ataque_arma"], i) : 0),
        dano: String(d.dano).replace(/^(\S+)/, "$1" + (m ? (m > 0 ? " + " : " − ") + Math.abs(m) : "")),
        props: d.propriedades && d.propriedades !== "—" ? String(d.propriedades) : "", maestria: d.maestria ? String(d.maestria) : "", mao: !!i.equipado };
    }).sort(function (a, b) { return b.mao - a.mao; });

    return {
      nome: f.nome.trim(), nivel: nivel, pb: pb, classes: classes, especie: f.especie || "", antecedente: f.antecedente || "",
      linha: classes.map(function (c) { return c.nome + " " + c.nivel + (c.sub ? " (" + c.sub + ")" : ""); }).join(" / "),
      ca: ca, caNota: caNota, pv: num(f.pv_max, null), mod: mod,
      iniciativa: mod.destreza + (temTalento("Alerta") ? pb : 0) + soma(["iniciativa"]),
      percepcao: 10 + per("Percepção"), intuicao: 10 + per("Intuição"), investigacao: 10 + per("Investigação"),
      atributos: atributos, pericias: pericias, conj: conj, magias: magias, doItem: doItem,
      secoes: secoes, foraDoLivro: foraDoLivro, ataques: ataques, armas: armas, itens: itens, talentos: talentos,
      resistencias: lista(f.resistencias).map(nomeDe), imunidades: lista(f.imunidades).map(nomeDe), vulnerabilidades: lista(f.vulnerabilidades).map(nomeDe),
      idiomas: lista(f.idiomas).map(nomeDe), ferramentas: lista(f.proficiencias_ferramentas).concat(lista(f.proficiencias_instrumentos)).map(nomeDe),
      formas: lista(f.recursos && f.recursos.druida && f.recursos.druida.formas_conhecidas).map(nomeDe),
      atualizado: typeof f.atualizado_em === "string" ? f.atualizado_em : ""
    };
  }
  return { ler: ler, idDe: idDe, montar: montar, fold: fold, sinal: sinal };
})();
if (typeof module !== "undefined") module.exports = FichaPlayer;
