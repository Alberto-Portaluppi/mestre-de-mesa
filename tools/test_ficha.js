// node tools/test_ficha.js — ficha de exemplo no formato que o site dos jogadores exporta
const F = require("../ficha.js"), assert = require("assert");
const base = { nome: "Teste Um", id: "a-1", nivel: 8, especie: "Humano", classes: [{ classe: "Druida", subclasse: "Círculo da Terra", nivel: 8 }], talentos: ["Atacante Selvagem"],
  atributos: { forca: 10, destreza: 14, constituicao: 15, inteligencia: 10, sabedoria: 20, carisma: 12 }, pv_max: 59,
  salvaguardas_proficientes: ["Sabedoria"], pericias_proficientes: ["Percepção"], inventario: [
    { nome: "Couraça", equipado: true, dados: { ca: "14 + Modificador de Des (máx. 2)", categoria: "Média" } },
    { nome: "Escudo", equipado: true, dados: { ca: "+2", categoria: "Escudo" } },
    { nome: "Cajado", tipo: "arma", equipado: true, sintonizado: true, dados: { dano: "1d6 Contundente", atributo: "sabedoria", requer_sintonizacao: true,
      efeitos: [{ alvo: "ataque_arma", valor: 2 }, { alvo: "dano_arma", valor: 2 }, { alvo: "ataque_magia", valor: 2 }], magias: [{ nome: "Pele-Casca", circulo_base: 2, custo: { cargas: 2 } }] } }],
  magias_conhecidas: [{ nome: "Raio de Gelo", circulo: 0, classe: "Druida" }], magias_preparadas: [{ nome: "Palavra Curativa", circulo: 1, classe: "Druida" }, { nome: "Magia da Casa", circulo: 2 }] };
const clone = x => JSON.parse(JSON.stringify(x)), com = o => F.montar(Object.assign(clone(base), o));
let m = F.montar(F.ler(JSON.stringify([base]))[0]);
assert.equal(m.ca, 18); assert.equal(m.conj[0].cd, 16); assert.equal(m.conj[0].atq, 10); assert.equal(m.percepcao, 18);
assert.equal(m.armas[0].atq, 10); assert.equal(m.armas[0].dano, "1d6 + 7 Contundente");
assert.equal(m.magias.find(x => x.nome === "Raio de Gelo").dano, "2d8 Gélido"); assert.equal(m.magias.find(x => x.nome === "Palavra Curativa").q, "B");
assert.equal(m.magias.find(x => x.nome === "Magia da Casa").q, "?"); assert.equal(m.doItem[0].item, "Cajado, 2 cargas");
assert.ok(m.secoes.A.some(x => x.nome === "Auxílio da Terra")); assert.ok(m.secoes.T.some(x => x.nome === "Atacante Selvagem")); assert.ok(!m.secoes.P.some(x => x.nome === "Proteção Natural"));
// sem sintonia o item não conta; sem armadura
let i = clone(base.inventario); i[2].sintonizado = false; m = com({ inventario: i }); assert.equal(m.conj[0].atq, 8); assert.equal(m.doItem.length, 0);
assert.equal(com({ inventario: [] }).ca, 12);
m = com({ inventario: [], classes: [{ classe: "Bárbaro", subclasse: "Trilha do Berserker", nivel: 8 }] }); assert.equal(m.ca, 14); assert.equal(m.ataques, 2); assert.equal(m.conj.length, 0); assert.ok(m.secoes.T.some(x => x.nome === "Frenesi"));
// classe de fora do SRD não quebra
m = com({ classes: [{ classe: "Artífice", subclasse: "Alquimista", nivel: 8 }] }); assert.deepEqual(m.foraDoLivro, ["Artífice"]);
// paladino soma a aura; Pau pra Toda Obra
assert.equal(com({ classes: [{ classe: "Paladino", nivel: 6 }] }).atributos[0].salv, 1); assert.equal(com({ classes: [{ classe: "Bardo", nivel: 2 }] }).pericias.find(p => p.nome === "História").bonus, 1);
// quase vazia, e arquivos errados
F.montar({ nome: "X", atributos: {} });
for (const t of ["{", "[]", '{"nome":"x"}', "[null, 3]"]) assert.throws(() => F.ler(t));
console.log("ficha ok");
