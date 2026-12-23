// Testes da rodada de ajustes depois de uma partida real: dono x controlador, fichas de duas faces,
// comandante do oponente, resolver pilha, nota, P/R manual, mulligan, prioridade e turno por jogador.
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import { dadosDaFicha } from '../src/scryfall';
import type { Ator, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';

let m: Mesa;
let ator: Ator; // Claude é o jogador 1
const claude = () => m.estado.jogadores[1];
const bielan = () => m.estado.jogadores[0];
const naMao = (j: 0 | 1, nome: string) => m.estado.jogadores[j].zonas.mao.find(x => L.nomeDe(m, x) === nome)!.uid;

beforeEach(() => {
  m = { estado: estadoEmJogo(), cartas: structuredClone(cartasDeExemplo) };
  ator = L.criarAtor(m.estado);
  L.relogio.agora = () => new Date('2026-12-08T13:30:00Z');
});

// põe uma permanente do Bielan no campo dele e devolve o uid
function ursoDoBielan() {
  const uid = naMao(0, 'Grizzly Bears');
  L.moverInterno(m, L.achar(m.estado, uid)!, 'campo');
  return uid;
}

describe('dono x controlador', () => {
  it('permanente roubada vai ao exilio/cemiterio do DONO, nao de quem a controla', () => {
    const uid = ursoDoBielan();
    L.enviarParaMesa(m, ator, uid, 'eu');
    expect(claude().zonas.campo.some(x => x.uid === uid)).toBe(true);
    expect(L.achar(m.estado, uid)!.inst.donoOriginal).toBe(0);
    L.moverCarta(m, ator, uid, 'exilio');
    expect(bielan().zonas.exilio.map(x => x.uid)).toContain(uid);
    expect(claude().zonas.exilio).toHaveLength(0);
    expect(L.achar(m.estado, uid)!.inst.donoOriginal).toBeUndefined();
  });
  it('voltar ao dono limpa a marca; na pilha a carta continua do dono', () => {
    const uid = ursoDoBielan();
    L.enviarParaMesa(m, ator, uid, 'eu');
    L.enviarParaMesa(m, ator, uid, 'oponente');
    expect(L.achar(m.estado, uid)!.inst.donoOriginal).toBeUndefined();
    L.enviarParaMesa(m, ator, uid, 'eu');
    L.moverCarta(m, ator, uid, 'pilha');
    expect(m.estado.pilha![0].dono).toBe(0);
  });
  it('comandante roubado continua sendo do dono (comando e dano)', () => {
    const adv = bielan().zonas.comando[0].uid;
    L.moverInterno(m, L.achar(m.estado, adv)!, 'campo');
    L.enviarParaMesa(m, ator, adv, 'eu');
    const v = L.visaoParaIA(m, 1).voce.campo.find(c => c.uid === adv) as Record<string, unknown>;
    expect(v).toMatchObject({ comandante: true, dono: 'Bielan' });
    L.moverCarta(m, ator, adv, 'cemiterio');
    expect(bielan().zonas.cemiterio.map(x => x.uid)).toContain(adv);
  });
});

describe('comandante do oponente', () => {
  it('volta do cemiterio/exilio para a zona de comando do dono; mão e comando dos outros continuam bloqueados', () => {
    const adv = bielan().zonas.comando[0].uid;
    L.moverInterno(m, L.achar(m.estado, adv)!, 'exilio');
    L.moverCarta(m, ator, adv, 'comando');
    expect(() => L.moverCarta(m, ator, adv, 'mao')).toThrow(/só pode mover/);
    expect(bielan().zonas.comando.map(x => x.uid)).toContain(adv);
    const outra = bielan().zonas.mao[0].uid;
    expect(() => L.moverCarta(m, ator, outra, 'comando')).toThrow();
  });
  it('mandar o comandante ao cemiterio avisa que pode ir ao comando', () => {
    const adv = bielan().zonas.comando[0].uid;
    L.moverInterno(m, L.achar(m.estado, adv)!, 'campo');
    expect(L.moverCarta(m, ator, adv, 'cemiterio')).toMatch(/zona de comando/);
  });
});

describe('ficha de duas faces', () => {
  const scry = {
    name: 'Incubator // Phyrexian', layout: 'double_faced_token', scryfall_uri: 'https://x',
    card_faces: [
      { name: 'Incubator', type_line: 'Token Artifact — Incubator', oracle_text: '{2}: Transform.', image_uris: { normal: 'https://f.jpg', small: 'https://fs.jpg' } },
      { name: 'Phyrexian', type_line: 'Token Artifact Creature — Phyrexian', oracle_text: 'Trample', power: '2', toughness: '2', image_uris: { normal: 'https://v.jpg', small: 'https://vs.jpg' } }
    ]
  };
  it('guarda o verso e transforma', () => {
    const dados = dadosDaFicha(scry as never);
    expect(dados.nome).toBe('Incubator');
    expect(dados.verso).toMatchObject({ nome: 'Phyrexian', pt: '2/2', img: 'https://v.jpg' });
    L.criarFicha(m, ator, 'Incubator', '', '', 1, dados);
    const f = claude().zonas.campo[0];
    expect(L.transformar(m, ator, f.uid)).toMatch(/face de trás/);
    const o = L.cartaParaIA(m, claude(), f, true);
    expect(o).toMatchObject({ nome: 'Phyrexian', pt: '2/2', tipo: 'Token Artifact Creature — Phyrexian' });
    L.transformar(m, ator, f.uid);
    expect(L.nomeDe(m, f)).toBe('Incubator');
  });
  it('ficha de uma face continua recusando', () => {
    L.criarFicha(m, ator, 'Treasure', '', 'C', 1);
    expect(() => L.transformar(m, ator, claude().zonas.campo[0].uid)).toThrow(/duas faces/);
  });
});

describe('resolver_pilha', () => {
  it('feitico vai ao cemiterio do dono; permanente vai ao campo; topo por padrao', () => {
    const raio = naMao(1, 'Lightning Bolt');
    L.jogarCarta(m, ator, raio, 'pilha', 'o oponente');
    expect(L.resolverPilha(m, ator)).toMatch(/Resolvida/);
    expect(claude().zonas.cemiterio.map(x => x.uid)).toContain(raio);
    const urso = naMao(1, 'Grizzly Bears');
    L.jogarCarta(m, ator, urso, 'pilha');
    L.resolverPilha(m, ator, urso);
    expect(claude().zonas.campo.map(x => x.uid)).toContain(urso);
    expect(() => L.resolverPilha(m, ator)).toThrow(/vazia/);
  });
  it('mágica do oponente resolve para o cemitério dele; destino forcado vale', () => {
    const sol = naMao(0, 'Sol Ring');
    L.moverInterno(m, L.achar(m.estado, naMao(0, 'Forest'))!, 'pilha');
    L.moverInterno(m, L.achar(m.estado, sol)!, 'pilha');
    L.resolverPilha(m, ator, sol, 'exilio');
    expect(bielan().zonas.exilio.map(x => x.uid)).toContain(sol);
  });
});

describe('nota e P/R manual', () => {
  it('anotar poe e apaga; some ao sair do campo', () => {
    const uid = ursoDoBielan();
    L.anotar(m, ator, uid, ' Mardu ');
    expect(L.achar(m.estado, uid)!.inst.nota).toBe('Mardu');
    expect(L.cartaParaIA(m, bielan(), L.achar(m.estado, uid)!.inst, false)).toMatchObject({ nota: 'Mardu' });
    L.anotar(m, ator, uid, '');
    expect(L.achar(m.estado, uid)!.inst.nota).toBeUndefined();
    L.anotar(m, ator, uid, 'x'); L.moverCarta(m, ator, uid, 'cemiterio');
    expect(L.achar(m.estado, uid)!.inst.nota).toBeUndefined();
  });
  it('P/R = base + marcadores +1/+1 + modificador', () => {
    const uid = ursoDoBielan();
    const inst = () => L.achar(m.estado, uid)!.inst;
    expect(L.ptEfetivo(m, inst())).toBe('2/2');
    L.marcadores(m, ator, uid, '+1/+1', 2);
    L.definirPT(m, ator, uid, undefined, '+1/+1');
    expect(L.ptEfetivo(m, inst())).toBe('5/5');
    L.definirPT(m, ator, uid, '4/4');
    expect(L.ptEfetivo(m, inst())).toBe('7/7');
    L.definirPT(m, ator, uid, '*/*');
    expect(L.ptEfetivo(m, inst())).toBe('*/* (+3/+3)');
    expect(() => L.definirPT(m, ator, uid, undefined, 'abc')).toThrow(/modificador/);
    expect(() => L.definirPT(m, ator, uid)).toThrow(/Informe/);
    L.definirPT(m, ator, uid, '', '');
    expect(L.ptEfetivo(m, inst())).toBe('4/4'); // volta ao impresso 2/2 + dois marcadores
  });
  it('ficha X/X mostra o numero informado em vez de */*', () => {
    L.criarFicha(m, ator, 'Construct', '*/*', 'C', 1);
    const f = claude().zonas.campo[0];
    L.definirPT(m, ator, f.uid, '3/3');
    expect(L.cartaParaIA(m, claude(), f, false)).toMatchObject({ pt: '3/3' });
  });
});

describe('mulligan e decisao da mao', () => {
  beforeEach(() => { m.estado.decisaoMao = ['pendente', 'pendente']; });
  it('o primeiro mulligan e gratis; os seguintes mandam cartas ao fundo', () => {
    expect(L.mulligan(m, ator)).toMatchObject({ mulligans: 1, cartasParaOFundo: 0 });
    expect(L.mulligan(m, ator)).toMatchObject({ mulligans: 2, cartasParaOFundo: 1 });
  });
  it('ficar com a mao fecha a decisao e informa quem falta; depois nao dá mais mulligan', () => {
    expect(L.ficarComAMao(m, ator)).toMatch(/Ainda decidindo: Bielan/);
    expect(m.estado.decisaoMao).toEqual(['pendente', 'ficou']);
    expect(() => L.mulligan(m, ator)).toThrow(/já decidiu/);
    expect(() => L.ficarComAMao(m, ator)).toThrow(/já decidiu/);
    expect(L.visaoParaIA(m, 1)).toMatchObject({ decisaoDaMao: { voce: 'ficou', oponente: 'pendente' } });
    m.estado.decisaoMao![0] = 'ficou';
    expect(L.visaoParaIA(m, 1)).not.toHaveProperty('decisaoDaMao');
  });
});

describe('prioridade e turnos', () => {
  it('passar_prioridade conclui a troca de vez pedida pela pessoa', () => {
    m.estado.vez = 0; m.estado.prioridade = { de: 0, para: 1 }; m.estado.etapa = 'fim';
    expect(L.visaoParaIA(m, 1).prioridade).toMatch(/passar_prioridade/);
    expect(L.passarPrioridade(m, ator)).toMatch(/vez de Claude/);
    expect(m.estado).toMatchObject({ vez: 1, turno: 2, etapa: 'desvirar', prioridade: null });
    expect(() => L.passarPrioridade(m, ator)).toThrow(/Ninguém/);
  });
  it('quem nao e o destino da prioridade nao pode passar', () => {
    m.estado.prioridade = { de: 1, para: 0 };
    expect(() => L.passarPrioridade(m, ator)).toThrow(/outro jogador/);
  });
  it('cada passar_vez conta um turno (T1, T2, T3...)', () => {
    m.estado.vez = 1; m.estado.turno = 2;
    L.passarVez(m, ator);
    expect(m.estado).toMatchObject({ vez: 0, turno: 3 });
  });
});

describe('jogar_carta entrando virada', () => {
  it('entra_virada deixa a permanente virada', () => {
    const uid = naMao(1, 'Forest');
    L.jogarCarta(m, ator, uid, 'campo', undefined, true);
    expect(L.achar(m.estado, uid)!.inst.virada).toBe(true);
    const outra = naMao(1, 'Swamp');
    L.jogarCarta(m, ator, outra, 'campo');
    expect(L.achar(m.estado, outra)!.inst.virada).toBe(false);
  });
});

describe('triturar e revelar_topo', () => {
  const topoNomes = (n: number) => claude().zonas.grimorio.slice(0, n).map(x => L.nomeDe(m, x));
  it('triturar manda o topo ao cemiterio (ou exilio) na ordem', () => {
    const esperado = topoNomes(2);
    const r = L.triturar(m, ator, 2);
    expect(r.trituradas.map(x => x.nome)).toEqual(esperado);
    expect(claude().zonas.cemiterio).toHaveLength(2);
    L.triturar(m, ator, 1, 'exilio');
    expect(claude().zonas.exilio).toHaveLength(1);
    expect(L.triturar(m, ator, 50)).toHaveProperty('aviso');
    expect(claude().zonas.grimorio).toHaveLength(0);
  });
  it('revelar_topo so revela e deixa no topo; com escolhidas, pega e manda o resto', () => {
    const antes = topoNomes(4);
    const r = L.revelarTopo(m, ator, 4);
    expect(r.reveladas.map(x => x.nome)).toEqual(antes);
    expect(r).toHaveProperty('aviso');
    expect(topoNomes(4)).toEqual(antes);
    const [a, b, , d] = r.reveladas;
    const r2 = L.revelarTopo(m, ator, 4, [a.uid, b.uid], 'mao', 'fundo');
    expect(claude().zonas.mao.map(x => x.uid)).toEqual(expect.arrayContaining([a.uid, b.uid]));
    expect(claude().zonas.grimorio.map(x => x.uid)).toContain(d.uid);
    expect(claude().zonas.grimorio.length).toBe(6 - 2);
    expect(r2.escolhidas).toHaveLength(2);
    expect(m.estado.log[0]).toMatch(/revelou 4 carta/);
  });
  it('recusa escolhida fora das reveladas', () => {
    const fora = claude().zonas.grimorio[5].uid;
    expect(() => L.revelarTopo(m, ator, 2, [fora])).toThrow(/não está entre/);
  });
});
