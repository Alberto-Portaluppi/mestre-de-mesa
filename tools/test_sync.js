// node tools/test_sync.js
const S = require("../sync.js"), assert = require("assert");
const clone = x => JSON.parse(JSON.stringify(x));
let n = 0; const id = () => "novo" + (++n);
const base = {
  sessions: [
    { id: "a", titulo: "A", data: "", roteiro: "um", encontros: [], imagens: [], ordem: 0 },
    { id: "b", titulo: "B", data: "", roteiro: "dois", encontros: [], imagens: [], ordem: 1 }],
  campaigns: [{ id: "c", nome: "C" }], customCreatures: [], treasureTags: { x: "arcano" }, conferidos: {}, notas: "oi"
};
function run(local, remote) {
  const l = clone(base), r = clone(base); local(l); remote(r);
  const res = S.apply(r, S.diff(S.hashes(base), l), id); return { r, res };
}
let t;
// nada mudou
assert.deepEqual(S.diff(S.hashes(base), clone(base)), {});
// sessões diferentes: os dois lados ficam
t = run(l => l.sessions[0].roteiro = "UM", r => r.sessions[1].roteiro = "DOIS");
assert.equal(t.r.sessions[0].roteiro, "UM"); assert.equal(t.r.sessions[1].roteiro, "DOIS"); assert.equal(t.res.copies.length, 0);
// mesma sessão, campos diferentes
t = run(l => l.sessions[0].roteiro = "UM", r => r.sessions[0].data = "2026-01-01");
assert.equal(t.r.sessions[0].roteiro, "UM"); assert.equal(t.r.sessions[0].data, "2026-01-01");
// mesmo roteiro: o remoto fica e o local vira cópia
t = run(l => l.sessions[0].roteiro = "local", r => r.sessions[0].roteiro = "remoto");
assert.equal(t.r.sessions.length, 3); assert.equal(t.r.sessions[0].roteiro, "remoto"); assert.equal(t.r.sessions[2].roteiro, "local"); assert.equal(t.res.copies.length, 1);
// já aplicado: nada a fazer
t = run(l => l.sessions[0].roteiro = "x", r => r.sessions[0].roteiro = "x"); assert.equal(t.res.applied, 0);
// sessão nova aqui
t = run(l => l.sessions.push({ id: "z", titulo: "Z", roteiro: "r", encontros: [], imagens: [] }), () => {});
assert.equal(t.r.sessions[2].titulo, "Z");
// apagar aqui
t = run(l => l.sessions.pop(), () => {}); assert.equal(t.r.sessions.length, 1);
// apagada aqui, editada lá: fica
t = run(l => l.sessions.pop(), r => r.sessions[1].roteiro = "novo"); assert.equal(t.r.sessions.length, 2);
// editada aqui, apagada lá: volta com o texto
t = run(l => l.sessions[1].roteiro = "meu", r => r.sessions.pop()); assert.equal(t.r.sessions[1].roteiro, "meu");
// notas, tesouro, conferidos, campanhas
t = run(l => { l.notas = "L"; delete l.treasureTags.x; l.conferidos.y = "d"; l.campaigns.push({ id: "k", nome: "K" }); }, r => r.notas = "R");
assert.ok(t.r.notas.includes("L") && t.r.notas.includes("R")); assert.ok(!t.r.treasureTags.x); assert.equal(t.r.conferidos.y, "d"); assert.equal(t.r.campaigns.length, 2);
// fichas de player: importar aqui, atualizar e apagar
t = run(l => l.players = [{ id: "pl_1", ficha: { nome: "M" } }], r => r.notas = "R"); assert.equal(t.r.players[0].ficha.nome, "M"); assert.equal(t.r.notas, "R");
base.players = [{ id: "pl_1", ficha: { nome: "M" } }, { id: "pl_2", ficha: { nome: "V" } }];
t = run(l => { l.players[0].ficha.nome = "M2"; l.players.pop(); }, () => {}); assert.equal(t.r.players.length, 1); assert.equal(t.r.players[0].ficha.nome, "M2");
console.log("sync ok");
