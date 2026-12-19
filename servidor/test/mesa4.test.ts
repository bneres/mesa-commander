// Mesa de 3 e 4 jogadores: alvos, combate com vários defensores, ordem dos turnos e o que cada IA vê.
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import { resolverCombate } from '../src/combate';
import type { Ator, Inst, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';
import { conectar, criarPartida } from './ajuda';
import { segredoDeExemplo } from './fixtures';

let m: Mesa;
const de = (ji: number): Ator => ({ ji, autor: m.estado.jogadores[ji].nome + ' (conector)' });
const j = (i: number) => m.estado.jogadores[i];
function mesa(n: number) {
  const a = estadoEmJogo(), b = structuredClone(a);
  b.jogadores.forEach((x, i) => { x.nome = ['Ana', 'Gemini'][i]; x.id = 'k' + i;
    for (const z of Object.values(x.zonas)) z.forEach(c => { c.uid = 'k' + c.uid; }); });
  a.jogadores = [...a.jogadores, ...b.jogadores].slice(0, n); // Bielan, Claude, Ana, Gemini
  return a;
}
const urso = (ji: number, uid: string, x: Partial<Inst> = {}) => { const c: Inst = { uid, carta: 'c-urso', virada: false, cont: {}, ...x }; j(ji).zonas.campo.push(c); return c; };

beforeEach(() => { m = { estado: mesa(4), cartas: structuredClone(cartasDeExemplo) }; });

describe('escolher o jogador', () => {
  it('aceita eu, vaga e nome; "oponente" só quando há um', () => {
    expect(L.qualJogador(m.estado, 1, 'eu')).toBe(1);
    expect(L.qualJogador(m.estado, 1, 'j4')).toBe(3);
    expect(L.qualJogador(m.estado, 1, 'ana')).toBe(2);
    expect(() => L.qualJogador(m.estado, 1, 'oponente')).toThrow(/mais de um oponente.*j3/);
    expect(() => L.qualJogador(m.estado, 1, 'j9')).toThrow(/Não achei/);
    j(0).vida = 0; j(3).vida = 0;
    expect(L.qualJogador(m.estado, 1, 'oponente')).toBe(2);
  });
  it('vida, veneno, dano de comandante e controle vão para o jogador certo', () => {
    L.ajustarVida(m, de(1), 'j3', -5); L.ajustarVeneno(m, de(1), 'Gemini', 2);
    const cmd = j(1).zonas.comando[0].uid;
    L.danoComandante(m, de(1), cmd, 'j4', 7);
    urso(1, 'x1'); L.enviarParaMesa(m, de(1), 'x1', 'j3');
    expect(m.estado.jogadores.map(x => x.vida)).toEqual([40, 40, 35, 33]);
    expect(j(3).veneno).toBe(2);
    expect(j(2).zonas.campo[0]).toMatchObject({ uid: 'x1', donoOriginal: 1 });
  });
});

describe('combate com vários defensores', () => {
  beforeEach(() => { m.estado.vez = 1; m.estado.turno = 2; urso(1, 'a1'); urso(1, 'a2'); urso(1, 'a3'); urso(3, 'd1'); urso(2, 'c1'); });
  it('cada atacante causa dano em quem ele ataca', () => {
    L.atacar(m, de(1), ['a1'], true, 'j1'); L.atacar(m, de(1), ['a2', 'a3'], true, 'Gemini');
    expect(L.combate(m).map(x => x.ataca)).toEqual(['Bielan', 'Gemini', 'Gemini']);
    L.bloquear(m, de(3), 'd1', 'a2');
    const r = resolverCombate(m, de(1));
    expect(m.estado.jogadores.map(x => x.vida)).toEqual([38, 40, 40, 38]);
    expect(r.danoAosJogadores).toEqual([
      { jogador: 'Bielan', dano: 2, vidaAntes: 40, vidaDepois: 38 }, { jogador: 'Gemini', dano: 2, vidaAntes: 40, vidaDepois: 38 }]);
    expect(j(1).zonas.campo.every(x => x.atacaJ === undefined)).toBe(true);
  });
  it('o comandante soma dano de comandante só em quem ele atacou', () => {
    L.moverCarta(m, de(1), j(1).zonas.comando[0].uid, 'campo');
    const c = j(1).zonas.campo.find(x => x.carta === 'c-dina')!;
    L.atacar(m, de(1), [c.uid], true, 'j3'); resolverCombate(m, de(1));
    expect(j(2).danoCmd).toEqual({ '1:c-dina': 1 });
    expect(j(0).danoCmd).toEqual({}); expect(j(3).danoCmd).toEqual({});
  });
  it('exige dizer quem ataca, e recusa a si mesmo e quem já perdeu', () => {
    expect(() => L.atacar(m, de(1), ['a1'])).toThrow(/mais de um oponente/);
    expect(() => L.atacar(m, de(1), ['a1'], true, 'eu')).toThrow(/a si mesmo/);
    j(0).vida = 0;
    expect(() => L.atacar(m, de(1), ['a1'], true, 'j1')).toThrow(/fora do jogo/);
  });
  it('só quem é atacado bloqueia e tem pendência', () => {
    L.atacar(m, de(1), ['a1'], true, 'j4');
    expect(() => L.bloquear(m, de(2), 'c1', 'a1')).toThrow(/atacando Gemini, não você/);
    expect(L.pendencias(m, 3)).toMatch(/Claude atacou VOCÊ/);
    expect(L.pendencias(m, 2)).not.toMatch(/atacou/);
  });
});

describe('turnos', () => {
  it('a vez segue a ordem e pula os derrotados', () => {
    j(1).vida = 0; j(2).veneno = 10;
    L.passarVez(m, de(0)); expect(m.estado.vez).toBe(3);
    L.passarVez(m, de(3)); expect(m.estado.vez).toBe(0);
  });
  it('no 1x1 nada muda: passa ao outro mesmo com a vida zerada', () => {
    m.estado = mesa(2); j(1).vida = 0;
    L.passarVez(m, de(0)); expect(m.estado.vez).toBe(1);
  });
  it('fim do turno: cada um responde, em ordem, antes de a vez mudar', () => {
    m.estado.prioridade = { de: 0, para: 1, fila: [2, 3] };
    j(2).vida = 0; // saiu do jogo: não precisa responder
    L.passarPrioridade(m, de(1));
    expect(m.estado.prioridade).toEqual({ de: 0, para: 3 }); expect(m.estado.vez).toBe(0);
    expect(() => L.passarPrioridade(m, de(1))).toThrow(/outro jogador/);
    L.passarPrioridade(m, de(3));
    expect(m.estado.prioridade).toBeNull(); expect(m.estado.vez).toBe(1);
  });
  it('com 3 ou 4, quem começa compra no primeiro turno; no 1x1 não', () => {
    m.estado.etapa = 'compra';
    expect(L.comprar(m, de(0), 1).compradas).toHaveLength(1);
    m.estado = mesa(2); m.estado.etapa = 'compra';
    expect(() => L.comprar(m, de(0), 1)).toThrow(/não compra/);
  });
});

describe('o que a IA vê', () => {
  it('todos os oponentes, em ordem de turno, sem as mãos', () => {
    const v = L.visaoParaIA(m, 1);
    expect(v.oponente).toBeUndefined();
    expect(v.oponentes!.map(o => [o.vaga, o.nome, o.cartasNaMao])).toEqual([['j3', 'Ana', 3], ['j4', 'Gemini', 5], ['j1', 'Bielan', 3]]);
    const txt = JSON.stringify(v);
    for (const i of [0, 2, 3]) for (const z of ['mao', 'grimorio'] as const) for (const c of j(i).zonas[z]) expect(txt).not.toContain(`"${c.uid}"`);
    expect(L.resumoMesa(m, 1, 5)).toMatch(/Claude 40 \/ Bielan 40 \/ Ana 40 \/ Gemini 40.*mãos: Bielan 3, Ana 3, Gemini 5/);
  });
  it('pelo conector da vaga 4, de ponta a ponta', async () => {
    const s = segredoDeExemplo('mesa4');
    j(3).via = 'conector'; m.estado.vez = 3; m.estado.turno = 4; urso(3, 'g1');
    await criarPartida(s, m.estado);
    const c = await conectar(s, '/j4');
    const chama = async (name: string, args = {}) => { const r: any = await c.callTool({ name, arguments: args }); return { erro: !!r.isError, txt: r.content[0].text as string }; };
    expect((await chama('ver_mesa')).txt).toMatch(/"oponentes"/);
    expect((await chama('atacar', { uids: ['g1'] })).erro).toBe(true);
    expect((await chama('executar_acoes', { acoes: [{ ferramenta: 'atacar', uids: ['g1'], quem: 'Ana' }] })).erro).toBe(false);
    expect((await chama('resolver_combate')).txt).toMatch(/2 de dano em Ana/);
    expect((await chama('passar_vez')).txt).toMatch(/vez de Bielan/);
    await c.close();
  });
});
