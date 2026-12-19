// Testes do resolver_combate e dos lembretes de gatilhos.
import { describe, expect, it } from 'vitest';
import { resolverCombate, habilidadesDoTexto } from '../src/combate';
import { linhasDeGatilho, observar, gatilhosDesde } from '../src/gatilhos';
import { criarAtor, jogarCarta, resumoMesa } from '../src/logica';
import type { CartaInfo, Inst, Mesa } from '../src/tipos';
import { estadoEmJogo, cartasDeExemplo } from './fixtures';

const cartas: Record<string, CartaInfo> = { ...cartasDeExemplo };
const def = (id: string, nome: string, tipo: string, pt: string, texto = '') => { cartas[id] = { id, nome, tipo, custo: '', texto, pt }; return id; };
const urso = def('t-urso', 'Grizzly Bears', 'Creature — Bear', '2/2');
const gigante = def('t-gig', 'Big Guy', 'Creature — Giant', '5/5', 'Trample\nDeathtouch, lifelink');
const duelista = def('t-duel', 'Duelist', 'Creature — Human', '2/2', 'First strike');
const muro = def('t-muro', 'Wall', 'Creature — Wall', '0/4', 'Defender');
const baloths = def('t-bal', 'Rampaging Baloths', 'Creature — Beast', '6/6', 'Trample\nLandfall — Whenever a land enters the battlefield under your control, you may create a 4/4 green Beast creature token.');
const bello = def('t-bello', 'Bello, Bard of the Brambles', 'Legendary Creature — Elemental Bard', '4/4', 'Whenever Bello deals combat damage to a player, draw a card.\nAt the beginning of your upkeep, each opponent loses 1 life.');
const terreno = def('t-terr', 'Forest', 'Basic Land — Forest', '');

let n = 0;
const c = (carta: string, extra: Partial<Inst> = {}): Inst => ({ uid: `x${++n}`, carta, virada: false, cont: {}, ...extra });
function mesa(): Mesa {
  const estado = estadoEmJogo();
  estado.vez = 1; // vez da IA (indice 1)
  return { estado, cartas };
}
const at = (m: Mesa) => criarAtor(m.estado);

describe('palavras-chave do texto', () => {
  it('le so linhas de palavras-chave, nao frases soltas', () => {
    expect([...habilidadesDoTexto('Trample\nDeathtouch, lifelink')].sort()).toEqual(['atropelar', 'toque_mortifero', 'vinculo_com_a_vida']);
    expect(habilidadesDoTexto('Target creature gains trample until end of turn.').size).toBe(0);
    expect([...habilidadesDoTexto('Double strike (This creature deals both first-strike and regular combat damage.)')]).toEqual(['golpe_duplo']);
  });
});

describe('resolver_combate', () => {
  it('atacante sem bloqueio: dano na vida do oponente', () => {
    const m = mesa();
    m.estado.jogadores[1].zonas.campo.push(c(urso, { atacando: true }));
    const r = resolverCombate(m, at(m));
    expect(m.estado.jogadores[0].vida).toBe(38);
    expect(r.danoAoJogador).toMatchObject({ dano: 2, vidaAntes: 40, vidaDepois: 38 });
    expect(m.estado.jogadores[1].zonas.campo[0].atacando).toBeUndefined(); // combate limpo
    expect(() => resolverCombate(m, at(m))).toThrow(/Não há atacantes/);
  });

  it('bloqueio: dano nas duas criaturas, mortes vao ao cemiterio', () => {
    const m = mesa();
    const a = c(urso, { atacando: true }), b = c(urso);
    m.estado.jogadores[1].zonas.campo.push(a);
    b.bloqueia = a.uid; m.estado.jogadores[0].zonas.campo.push(b);
    const r = resolverCombate(m, at(m));
    expect(r.mortes).toHaveLength(2);
    expect(m.estado.jogadores[0].zonas.cemiterio).toHaveLength(1);
    expect(m.estado.jogadores[1].zonas.cemiterio).toHaveLength(1);
    expect(m.estado.jogadores[0].vida).toBe(40);
  });

  it('atropelar + toque mortifero + vinculo com a vida', () => {
    const m = mesa();
    const a = c(gigante, { atacando: true }), b = c(muro);
    m.estado.jogadores[1].zonas.campo.push(a);
    b.bloqueia = a.uid; m.estado.jogadores[0].zonas.campo.push(b);
    const r = resolverCombate(m, at(m));
    // toque mortifero: 1 basta no bloqueador, 4 atropelam; vinculo com a vida soma 5
    expect(m.estado.jogadores[0].vida).toBe(36);
    expect(m.estado.jogadores[1].vida).toBe(45);
    expect(r.mortes).toEqual(['Wall']);
  });

  it('primeiro golpe mata o bloqueador antes de ele bater', () => {
    const m = mesa();
    const a = c(duelista, { atacando: true }), b = c(urso);
    m.estado.jogadores[1].zonas.campo.push(a);
    b.bloqueia = a.uid; m.estado.jogadores[0].zonas.campo.push(b);
    const r = resolverCombate(m, at(m));
    expect(r.mortes).toEqual(['Grizzly Bears']);
    expect(m.estado.jogadores[1].zonas.campo).toHaveLength(1);
    expect(m.estado.jogadores[0].vida).toBe(40); // bloqueada: sem dano ao jogador
  });

  it('P/R de definir_pt vale; ajuste de habilidade vale; comandante soma dano de comandante', () => {
    const m = mesa();
    const dina = c('c-dina', { atacando: true, ptMod: '+2/+2' }); // comandante da IA: 1/3 +2/+2 = 3/5
    m.estado.jogadores[1].zonas.campo.push(dina);
    const r = resolverCombate(m, at(m), [{ uid: dina.uid, tem: ['vinculo_com_a_vida'] }]);
    expect(r.danoAoJogador!.dano).toBe(3);
    expect(m.estado.jogadores[0].vida).toBe(37);
    expect(Object.values(m.estado.jogadores[0].danoCmd)).toEqual([3]);
    expect(m.estado.jogadores[1].vida).toBe(43);
  });

  it('recusa P/R nao numerico e lembra dos gatilhos de dano', () => {
    const m = mesa();
    const x = def('t-estrela', 'Star', 'Creature', '*/*');
    m.estado.jogadores[1].zonas.campo.push(c(x, { atacando: true }));
    expect(() => resolverCombate(m, at(m))).toThrow(/definir_pt/);
    const m2 = mesa();
    m2.estado.jogadores[1].zonas.campo.push(c(bello, { atacando: true }));
    const r = resolverCombate(m2, at(m2));
    expect(r.gatilhos?.join(' ')).toMatch(/Bello.*draw a card/);
  });
});

describe('gatilhos lembrados', () => {
  it('le as linhas desencadeadas, inclusive "Landfall —"', () => {
    const l = linhasDeGatilho(cartas[baloths].texto, 'Rampaging Baloths');
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ tags: ['entra'], escopo: 'seu', citados: ['land'] });
    const b = linhasDeGatilho(cartas[bello].texto, 'Bello, Bard of the Brambles');
    expect(b.map(x => x.tags[0])).toEqual(['dano', 'inicio:manutencao']);
    expect(b[0].proprio).toBe(true);
  });

  it('terreno entrando dispara o lembrete do Landfall; criatura nao', () => {
    const m = mesa();
    m.estado.jogadores[1].zonas.campo.push(c(baloths));
    const f = c(terreno); m.estado.jogadores[1].zonas.mao.push(f);
    const k = c(urso); m.estado.jogadores[1].zonas.mao.push(k);
    let antes = observar(m);
    jogarCarta(m, at(m), f.uid, 'campo');
    const g = gatilhosDesde(m, antes, 1);
    expect(g.join('\n')).toMatch(/Rampaging Baloths.*Forest entrou.*Landfall|Rampaging Baloths.*Forest entrou/s);
    antes = observar(m);
    jogarCarta(m, at(m), k.uid, 'campo');
    expect(gatilhosDesde(m, antes, 1)).toEqual([]);
  });

  it('o resumo da mesa traz [pendente] e [botoes]', () => {
    const m = mesa();
    m.estado.jogadores[1].zonas.campo.push(c(urso, { atacando: true }));
    const r = resumoMesa(m, 1, 5);
    expect(r).toMatch(/\[pendente\].*resolver_combate/);
    expect(r).toMatch(/\[botões\].*Na pilha.*Desfaz e responde/);
  });
});
