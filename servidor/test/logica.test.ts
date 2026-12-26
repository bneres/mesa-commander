// Testes da lógica pura das jogadas (sem rede nem Durable Object).
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import { ErroJogo } from '../src/logica';
import type { Ator, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';

let m: Mesa;
let ator: Ator; // Claude é o jogador 1
const claude = () => m.estado.jogadores[1];
const bielan = () => m.estado.jogadores[0];
const uidNaMao = (nome: string) => claude().zonas.mao.find(x => L.nomeDe(m, x) === nome)!.uid;

beforeEach(() => {
  m = { estado: estadoEmJogo(), cartas: structuredClone(cartasDeExemplo) };
  ator = L.criarAtor(m.estado);
  // relógio fixo: 10:30 em São Paulo
  L.relogio.agora = () => new Date('2026-12-08T13:30:00Z');
  L.relogio.fuso = 'America/Sao_Paulo';
});

describe('quem e o Claude', () => {
  it('acha o jogador com controle "ia" e da o autor do historico', () => {
    expect(ator).toEqual({ ji: 1, autor: 'Claude (conector)' });
  });
  it('avisa quando ninguem e a IA', () => {
    m.estado.jogadores[1].controle = 'humano';
    expect(() => L.criarAtor(m.estado)).toThrow(/Nenhum jogador está marcado como IA/);
  });
  it('IA x IA: o conector joga com a IA marcada "conector", mesmo que a outra venha antes', () => {
    m.estado.jogadores[0].controle = 'ia'; m.estado.jogadores[0].via = 'api';
    m.estado.jogadores[1].via = 'conector';
    expect(L.indiceDaIA(m.estado)).toBe(1);
    m.estado.jogadores[0].via = 'conector'; m.estado.jogadores[1].via = 'api';
    expect(L.indiceDaIA(m.estado)).toBe(0);
  });
  it('IA x IA: as duas pela chave da API deixam o conector sem jogador', () => {
    m.estado.jogadores[0].controle = 'ia'; m.estado.jogadores[0].via = 'api';
    m.estado.jogadores[1].via = 'api';
    expect(() => L.indiceDaIA(m.estado)).toThrow(/pelo conector/);
  });
  it('IA x IA: as pendencias falam do oponente, nao da pessoa', () => {
    m.estado.jogadores[0].controle = 'ia'; m.estado.jogadores[0].via = 'api';
    m.estado.vez = 0;
    expect(L.pendencias(m, 1)).toMatch(/Aguarde o oponente \(outra IA/);
    m.estado.jogadores[0].controle = 'humano';
    expect(L.pendencias(m, 1)).toMatch(/Aguarde a pessoa/);
  });
  it('recusa jogadas antes de a partida comecar', () => {
    m.estado.fase = 'preparacao';
    expect(() => L.exigirPartidaEmJogo(m.estado)).toThrow(ErroJogo);
  });
});

describe('o que o Claude enxerga', () => {
  it('mostra a propria mao e so a QUANTIDADE de cartas do oponente', () => {
    const v = L.visaoParaIA(m, 1);
    expect(v.voce.mao.map(c => c.nome)).toEqual(['Forest', 'Swamp', 'Lightning Bolt', 'Grizzly Bears', 'Delver of Secrets // Insectile Aberration']);
    expect(v.oponente).toMatchObject({ nome: 'Bielan', cartasNaMao: 3, cartasNoGrimorio: 4 });
    const texto = JSON.stringify(v.oponente);
    // nem o nome nem o uid de cartas da mão/grimório do oponente aparecem
    for (const x of [...bielan().zonas.mao, ...bielan().zonas.grimorio]) expect(texto).not.toContain(x.uid);
    expect(texto).not.toContain('Sol Ring');
  });
  it('nao revela a ordem do proprio grimorio', () => {
    const v = L.visaoParaIA(m, 1);
    expect(v.voce.cartasNoGrimorio).toBe(6);
    expect(v.voce).not.toHaveProperty('grimorio');
  });
  it('oponente com mao oculta: usa o contador, sem contar as cartas misturadas no grimorio', () => {
    bielan().maoOculta = true; bielan().maoQtd = 7;
    bielan().zonas.grimorio = [...bielan().zonas.grimorio, ...bielan().zonas.mao]; bielan().zonas.mao = [];
    const v = L.visaoParaIA(m, 1);
    expect(v.oponente!.cartasNaMao).toBe(7);
    expect(v.oponente!.cartasNoGrimorio).toBe(0);
  });
  it('texto das cartas so vem quando pedido', () => {
    expect(JSON.stringify(L.visaoParaIA(m, 1, false))).not.toContain('Texto de');
    expect(JSON.stringify(L.visaoParaIA(m, 1, true))).toContain('Texto de Grizzly Bears');
  });
  it('mostra o comandante com o imposto a pagar', () => {
    claude().zonas.comando[0].imposto = 2;
    const v = L.visaoParaIA(m, 1);
    expect(v.voce.zonaDeComando![0]).toMatchObject({ comandante: true, impostoAPagar: 4 });
  });
  it('ler_carta: cartas publicas do oponente sim, mao dele nao', () => {
    const noCampo = bielan().zonas.mao[0];
    bielan().zonas.campo.push(bielan().zonas.mao.splice(0, 1)[0]);
    expect(L.lerCarta(m, 1, noCampo.uid)).toMatchObject({ nome: 'Sol Ring', dono: 'Bielan', zona: 'Campo de batalha' });
    expect(() => L.lerCarta(m, 1, bielan().zonas.mao[0].uid)).toThrow(/oculta/);
    expect(() => L.lerCarta(m, 1, bielan().zonas.grimorio[0].uid)).toThrow(/oculta/);
    expect(() => L.lerCarta(m, 1, 'nao-existe')).toThrow(/Não achei/);
  });
});

describe('comprar', () => {
  it('passa cartas do topo do grimorio para a mao', () => {
    const topo = claude().zonas.grimorio[0].uid;
    const r = L.comprar(m, ator, 2);
    expect(r.compradas).toHaveLength(2);
    expect(claude().zonas.mao).toHaveLength(7);
    expect(claude().zonas.mao.at(-2)!.uid).toBe(topo);
    expect(claude().zonas.grimorio).toHaveLength(4);
  });
  it('avisa quando o grimorio acaba', () => {
    const r = L.comprar(m, ator, 10);
    expect(r.compradas).toHaveLength(6);
    expect(r.aviso).toMatch(/faltaram 4/);
  });
  it('grava no historico com autor e horario', () => {
    L.comprar(m, ator, 1);
    expect(m.estado.log[0]).toBe('10:30 · T1 · Claude (conector): comprou 1 carta(s)');
  });
});

describe('jogar_carta', () => {
  it('terreno da mao para o campo', () => {
    const uid = uidNaMao('Forest');
    L.jogarCarta(m, ator, uid, 'campo');
    expect(claude().zonas.campo.map(x => x.uid)).toContain(uid);
    expect(claude().zonas.mao.map(x => x.uid)).not.toContain(uid);
  });
  it('magica para a pilha com alvo (uid vira o nome da carta alvo)', () => {
    const alvo = bielan().zonas.mao[2]; // Grizzly Bears
    bielan().zonas.campo.push(bielan().zonas.mao.splice(2, 1)[0]);
    const uid = uidNaMao('Lightning Bolt');
    const r = L.jogarCarta(m, ator, uid, 'pilha', alvo.uid);
    expect(r).toMatch(/com alvo Grizzly Bears \(Bielan\)/);
    expect(m.estado.pilha).toEqual([expect.objectContaining({ uid, dono: 1, alvo: 'Grizzly Bears (Bielan)' })]);
    expect(L.visaoParaIA(m, 1).pilha).toEqual([{ uid, nome: 'Lightning Bolt', dono: 'Claude', alvo: 'Grizzly Bears (Bielan)' }]);
    expect(m.estado.log[0]).toContain('— alvo: Grizzly Bears (Bielan)');
  });
  it('alvo em texto livre', () => {
    L.jogarCarta(m, ator, uidNaMao('Lightning Bolt'), 'pilha', 'o jogador Bielan');
    expect(m.estado.pilha![0].alvo).toBe('o jogador Bielan');
  });
  it('resolver: da pilha para o cemiterio do dono', () => {
    const uid = uidNaMao('Lightning Bolt');
    L.jogarCarta(m, ator, uid, 'pilha', 'x');
    L.moverCarta(m, ator, uid, 'cemiterio');
    expect(m.estado.pilha).toEqual([]);
    expect(claude().zonas.cemiterio.map(x => x.uid)).toEqual([uid]);
    expect(claude().zonas.cemiterio[0]).not.toHaveProperty('alvo');
    expect(claude().zonas.cemiterio[0]).not.toHaveProperty('dono');
  });
  it('magica direto para o cemiterio', () => {
    L.jogarCarta(m, ator, uidNaMao('Lightning Bolt'), 'cemiterio');
    expect(claude().zonas.cemiterio).toHaveLength(1);
  });
  it('comandante: cada conjuracao aumenta o imposto em 2', () => {
    const cmd = claude().zonas.comando[0].uid;
    expect(L.jogarCarta(m, ator, cmd, 'campo')).toMatch(/pago agora: \+0; na próxima vez será \+2/);
    L.moverCarta(m, ator, cmd, 'comando');
    expect(L.jogarCarta(m, ator, cmd, 'pilha')).toMatch(/pago agora: \+2; na próxima vez será \+4/);
    // sair da pilha para o campo não cobra imposto de novo
    L.moverCarta(m, ator, cmd, 'campo');
    expect(claude().zonas.campo[0].imposto).toBe(2);
  });
  it('recusa cartas que nao estao na sua mao', () => {
    expect(() => L.jogarCarta(m, ator, bielan().zonas.mao[0].uid, 'campo')).toThrow(/serve para cartas da sua mão/);
    expect(() => L.jogarCarta(m, ator, claude().zonas.grimorio[0].uid, 'campo')).toThrow(/serve para cartas/);
  });
});

describe('mover_carta', () => {
  it('suas cartas vao para qualquer zona; virada e marcadores zeram fora do campo', () => {
    const uid = uidNaMao('Grizzly Bears');
    L.jogarCarta(m, ator, uid, 'campo');
    L.virar(m, ator, [uid], true); L.marcadores(m, ator, uid, '+1/+1', 2);
    L.moverCarta(m, ator, uid, 'cemiterio');
    expect(claude().zonas.cemiterio[0]).toMatchObject({ virada: false, cont: {} });
  });
  it('topo e fundo do grimorio', () => {
    const uid = uidNaMao('Swamp');
    L.moverCarta(m, ator, uid, 'topo');
    expect(claude().zonas.grimorio[0].uid).toBe(uid);
    const uid2 = uidNaMao('Forest');
    L.moverCarta(m, ator, uid2, 'fundo');
    expect(claude().zonas.grimorio.at(-1)!.uid).toBe(uid2);
  });
  it('cartas do oponente: so campo e pilha, e vao para as zonas do dono', () => {
    const urso = bielan().zonas.mao[2];
    expect(() => L.moverCarta(m, ator, urso.uid, 'cemiterio')).toThrow(/só pode mover as que estão no campo/);
    bielan().zonas.campo.push(bielan().zonas.mao.splice(2, 1)[0]);
    L.moverCarta(m, ator, urso.uid, 'cemiterio');
    expect(bielan().zonas.cemiterio.map(x => x.uid)).toEqual([urso.uid]);
  });
  it('ficha que sai do campo desaparece', () => {
    L.criarFicha(m, ator, 'Zumbi', '2/2', 'B', 1);
    const f = claude().zonas.campo[0];
    L.moverCarta(m, ator, f.uid, 'cemiterio');
    expect(claude().zonas.campo).toHaveLength(0);
    expect(claude().zonas.cemiterio).toHaveLength(0);
  });
  it('so o comandante vai para a zona de comando', () => {
    expect(() => L.moverCarta(m, ator, uidNaMao('Swamp'), 'comando')).toThrow(/Só o comandante/);
  });
  it('erros: uid inexistente e mesma zona', () => {
    expect(() => L.moverCarta(m, ator, 'xx', 'campo')).toThrow(/Não achei/);
    expect(() => L.moverCarta(m, ator, uidNaMao('Swamp'), 'mao')).toThrow(/já está/);
  });
});

describe('virar e desvirar', () => {
  it('vira varias e desvira todas', () => {
    L.jogarCarta(m, ator, uidNaMao('Forest'), 'campo'); L.jogarCarta(m, ator, uidNaMao('Swamp'), 'campo');
    const uids = claude().zonas.campo.map(x => x.uid);
    L.virar(m, ator, uids, true);
    expect(claude().zonas.campo.every(x => x.virada)).toBe(true);
    L.desvirarTudo(m, ator);
    expect(claude().zonas.campo.some(x => x.virada)).toBe(false);
  });
  it('e tudo ou nada: um uid ruim nao vira os outros', () => {
    L.jogarCarta(m, ator, uidNaMao('Forest'), 'campo');
    const uid = claude().zonas.campo[0].uid;
    expect(() => L.virar(m, ator, [uid, claude().zonas.mao[0].uid], true)).toThrow(/não está no campo/);
    expect(claude().zonas.campo[0].virada).toBe(false);
  });
});

describe('vida, veneno, comandante e marcadores', () => {
  it('ajusta a vida e avisa derrota', () => {
    expect(L.ajustarVida(m, ator, 'oponente', -5, 'Lightning Bolt')).toMatch(/Bielan: vida -5, agora 35/);
    expect(bielan().vida).toBe(35);
    expect(L.ajustarVida(m, ator, 'oponente', -40)).toMatch(/derrotado \(vida zerada\)/);
    expect(() => L.ajustarVida(m, ator, 'eu', 0)).toThrow(/diferente de zero/);
  });
  it('veneno nao fica negativo; 10 e derrota', () => {
    L.ajustarVeneno(m, ator, 'oponente', 3); L.ajustarVeneno(m, ator, 'oponente', -9);
    expect(bielan().veneno).toBe(0);
    expect(L.ajustarVeneno(m, ator, 'oponente', 10)).toMatch(/derrotado/);
  });
  it('dano de comandante soma no contador e tira vida (na mesma conta da mesa)', () => {
    const cmd = claude().zonas.comando[0].uid;
    L.danoComandante(m, ator, cmd, 'oponente', 7);
    expect(bielan().danoCmd).toEqual({ '1:c-dina': 7 });
    expect(bielan().vida).toBe(33);
    expect(L.danoComandante(m, ator, cmd, 'oponente', 14)).toMatch(/21 no total.*derrotado \(21 de dano de comandante\)/);
  });
  it('dano de comandante: so comandante, e so em quem nao e o dono', () => {
    expect(() => L.danoComandante(m, ator, uidNaMao('Swamp'), 'oponente', 1)).toThrow(/não é de um comandante/);
    expect(() => L.danoComandante(m, ator, claude().zonas.comando[0].uid, 'eu', 1)).toThrow(/quem o recebe/);
  });
  it('marcadores: so no campo; +1/+1 pode ficar negativo, os outros param em 0', () => {
    const uid = uidNaMao('Grizzly Bears');
    expect(() => L.marcadores(m, ator, uid, '+1/+1', 1)).toThrow(/não está no campo/);
    L.jogarCarta(m, ator, uid, 'campo');
    L.marcadores(m, ator, uid, '+1/+1', -2);
    expect(claude().zonas.campo[0].cont['+1/+1']).toBe(-2);
    L.marcadores(m, ator, uid, 'Carga', -3);
    expect(claude().zonas.campo[0].cont['Carga']).toBe(0);
  });
});

describe('buscar_no_grimorio', () => {
  it('lista em ordem alfabetica, sem revelar a ordem do grimorio', () => {
    const r = L.buscarNoGrimorio(m, 1, '');
    const nomes = r.cartas.map(c => c.nome);
    expect(nomes).toEqual([...nomes].sort((a, b) => a.localeCompare(b, 'pt-BR')));
    expect(nomes).not.toEqual(claude().zonas.grimorio.map(x => L.nomeDe(m, x)));
    expect(r.total).toBe(6);
  });
});

describe('revelar_ate, lealdade, jogar do cemiterio, compra no turno 1', () => {
  // grimório do Claude (de cima para baixo): Swamp, Forest, Lightning Bolt, Sol Ring, Delver, Grizzly Bears
  const topo = () => claude().zonas.grimorio.map(x => L.nomeDe(m, x));
  it('revela ate achar o tipo, sem passar pela mao, e deixa as cartas no topo', () => {
    const r = L.revelarAte(m, ator, 'Instant', 1) as any;
    expect(r.reveladas.map((x: any) => x.nome)).toEqual(['Swamp', 'Forest', 'Lightning Bolt']);
    expect(r.achadas).toHaveLength(1);
    expect(claude().zonas.mao).toHaveLength(5); // nada foi comprado
    expect(topo()[0]).toBe('Swamp');
    expect(m.estado.log[0]).toContain('revelou do grimório até achar Instant');
  });
  it('com destinos: achada vai para a mao e o resto para o fundo; aceita negacao e portugues', () => {
    const r = L.revelarAte(m, ator, 'nonland', 1, 'mao', 'fundo') as any;
    expect(r.reveladas).toHaveLength(3);
    expect(claude().zonas.mao.map(x => L.nomeDe(m, x))).toContain('Lightning Bolt');
    expect(topo()).toHaveLength(5);
    expect(topo().slice(0, 3)).toEqual(['Sol Ring', 'Delver of Secrets // Insectile Aberration', 'Grizzly Bears']);
    expect(topo().slice(3).sort()).toEqual(['Forest', 'Swamp']);
    const r2 = L.revelarAte(m, ator, 'criatura', 1) as any;
    expect(r2.reveladas.at(-1).nome).toBe('Delver of Secrets // Insectile Aberration');
  });
  it('avisa quando o grimorio acaba sem achar', () => {
    const r = L.revelarAte(m, ator, 'Planeswalker', 1) as any;
    expect(r.achadas).toEqual([]);
    expect(r.aviso).toMatch(/grimório acabou/);
    expect(() => L.revelarAte(m, ator, '  ', 1)).toThrow(/tipo/);
  });
  it('planeswalker entra com a lealdade da carta (so se nao tiver marcador)', () => {
    m.cartas['c-jace'] = { id: 'c-jace', nome: 'Jace', tipo: 'Legendary Planeswalker — Jace', custo: '{2}{U}{U}', texto: '', pt: '', lealdade: 4 };
    claude().zonas.mao.push({ uid: 'jace1', carta: 'c-jace', virada: false, cont: {} });
    expect(L.jogarCarta(m, ator, 'jace1', 'campo')).toBeTruthy();
    expect(claude().zonas.campo[0].cont).toEqual({ Lealdade: 4 });
    expect(m.estado.log[0]).toContain('com 4 de lealdade');
  });
  it('jogar_carta aceita cemiterio e exilio (flashback, foretell)', () => {
    const bolt = uidNaMao('Lightning Bolt');
    L.moverCarta(m, ator, bolt, 'cemiterio');
    expect(L.jogarCarta(m, ator, bolt, 'pilha', 'o oponente')).toMatch(/flashback/);
    expect(m.estado.log[0]).toContain('jogou (do cemitério)');
    const urso = uidNaMao('Grizzly Bears');
    L.moverCarta(m, ator, urso, 'exilio');
    L.jogarCarta(m, ator, urso, 'campo');
    expect(claude().zonas.campo.map(x => x.uid)).toContain(urso);
    expect(() => L.jogarCarta(m, ator, 'inexistente', 'campo')).toThrow(/uid/);
  });
  it('quem comeca nao compra no turno 1 (salvo efeito de carta)', () => {
    // a regra vale para quem tem a vez 0 no turno 1: põe o Claude como jogador 0
    const j0 = m.estado.jogadores[0], j1 = m.estado.jogadores[1];
    m.estado.jogadores = [j1, j0]; m.estado.vez = 0; ator = L.criarAtor(m.estado);
    expect(() => L.comprar(m, ator, 1)).toThrow(/não compra carta no primeiro turno/);
    expect(() => L.comprar(m, ator, 1, true)).not.toThrow();
    m.estado.etapa = 'principal1'; // fase principal: pode ser efeito
    expect(() => L.comprar(m, ator, 1)).not.toThrow();
    m.estado.turno = 2;
    expect(() => L.comprar(m, ator, 1)).not.toThrow();
  });
});

describe('revelar da mao e passar permanente para outra mesa', () => {
  it('revelar mostra a carta ao oponente (aqui, ao Claude) e some ao mudar de zona', () => {
    const op = bielan();
    op.zonas.mao[0].revelada = true;
    const v = L.visaoParaIA(m, 1) as any;
    expect(v.oponente!.maoRevelada).toHaveLength(1);
    expect(v.oponente!.maoRevelada[0].uid).toBe(op.zonas.mao[0].uid);
    expect(v.oponente!.cartasNaMao).toBe(3); // a quantidade continua aparecendo
    L.moverInterno(m, L.achar(m.estado, op.zonas.mao[0].uid)!, 'campo');
    expect(op.zonas.campo[0].revelada).toBeUndefined();
  });
  it('Claude revela e esconde cartas da propria mao, so da mao', () => {
    const urso = uidNaMao('Grizzly Bears');
    expect(L.revelarCarta(m, ator, urso, true)).toMatch(/revelada/);
    expect((L.visaoParaIA(m, 1) as any).voce.mao.find((c: any) => c.uid === urso).revelada).toBe(true);
    expect(L.revelarCarta(m, ator, urso, false)).toMatch(/escondida/);
    expect(claude().zonas.mao.find(x => x.uid === urso)!.revelada).toBeUndefined();
    L.jogarCarta(m, ator, urso, 'campo');
    expect(() => L.revelarCarta(m, ator, urso, true)).toThrow(/na sua mão/);
  });
  it('enviar_para_mesa leva marcadores junto e recusa quando ja esta la', () => {
    const urso = uidNaMao('Grizzly Bears');
    L.jogarCarta(m, ator, urso, 'campo');
    L.marcadores(m, ator, urso, '+1/+1', 2);
    expect(() => L.enviarParaMesa(m, ator, urso, 'eu')).toThrow(/já está na mesa/);
    L.enviarParaMesa(m, ator, urso, 'oponente');
    expect(claude().zonas.campo).toHaveLength(0);
    expect(bielan().zonas.campo.at(-1)).toMatchObject({ uid: urso, cont: { '+1/+1': 2 } });
    L.enviarParaMesa(m, ator, urso, 'eu'); // e de volta (roubo)
    expect(claude().zonas.campo.map(x => x.uid)).toEqual([urso]);
    expect(() => L.enviarParaMesa(m, ator, uidNaMao('Forest'), 'oponente')).toThrow(/não está no campo/);
  });
});

describe('status: radiacao, Anel, bencao da cidade e monarca', () => {
  it('radiacao e Anel somam (Anel vai de 0 a 4) e aparecem para a IA', () => {
    L.ajustarStatus(m, ator, 'eu', 'radiacao', 3);
    L.ajustarStatus(m, ator, 'oponente', 'radiacao', -2);
    for (let i = 0; i < 6; i++) L.ajustarStatus(m, ator, 'eu', 'anel', 1);
    expect(claude().radiacao).toBe(3);
    expect(bielan().radiacao).toBe(0);
    expect(claude().anel).toBe(4);
    const v = L.visaoParaIA(m, 1) as any;
    expect(v.voce).toMatchObject({ radiacao: 3, tentacoesDoAnel: 4, bencaoDaCidade: false, monarca: false });
  });
  it('so existe um monarca; a bencao e por jogador', () => {
    L.ajustarStatus(m, ator, 'eu', 'monarca', undefined, true);
    L.ajustarStatus(m, ator, 'oponente', 'monarca', undefined, true);
    expect(m.estado.monarca).toBe(0);
    L.ajustarStatus(m, ator, 'eu', 'monarca', undefined, false); // não era monarca: nada muda
    expect(m.estado.monarca).toBe(0);
    L.ajustarStatus(m, ator, 'oponente', 'monarca', undefined, false);
    expect(m.estado.monarca).toBeNull();
    L.ajustarStatus(m, ator, 'eu', 'bencao_cidade', undefined, true);
    expect((L.visaoParaIA(m, 1) as any).voce.bencaoDaCidade).toBe(true);
  });
  it('exige delta ou ativo conforme o status', () => {
    expect(() => L.ajustarStatus(m, ator, 'eu', 'radiacao')).toThrow(/delta/);
    expect(() => L.ajustarStatus(m, ator, 'eu', 'monarca')).toThrow(/ativo/);
  });
});

describe('anexar (equipar e auras)', () => {
  const campoDaIA = () => claude().zonas.campo;
  const poeNoCampo = (nome: string) => { const u = uidNaMao(nome); L.jogarCarta(m, ator, u, 'campo'); return u; };

  it('anexa a outra permanente, aparece nos dois lados para a IA e desanexa', () => {
    const urso = poeNoCampo('Grizzly Bears'), sol = poeNoCampo('Forest');
    expect(L.anexar(m, ator, sol, urso)).toMatch(/anexada a Grizzly Bears/);
    const v = L.visaoParaIA(m, ator.ji) as any;
    const noUrso = v.voce.campo.find((x: any) => x.uid === urso), noSol = v.voce.campo.find((x: any) => x.uid === sol);
    expect(noSol.anexadaA).toEqual({ uid: urso, nome: 'Grizzly Bears' });
    expect(noUrso.anexos).toEqual([{ uid: sol, nome: 'Forest' }]);
    expect(L.anexar(m, ator, sol)).toMatch(/desanexada/);
    expect(campoDaIA().find(x => x.uid === sol)!.anexa).toBeUndefined();
  });
  it('quando o hospedeiro sai do campo, o anexo fica solto no campo', () => {
    const urso = poeNoCampo('Grizzly Bears'), sol = poeNoCampo('Forest');
    L.anexar(m, ator, sol, urso);
    L.moverInterno(m, L.achar(m.estado, urso)!, 'cemiterio');
    expect(campoDaIA().map(x => x.uid)).toEqual([sol]);
    expect(campoDaIA()[0].anexa).toBeUndefined();
  });
  it('recusa anexar a si mesma, em ciclo, carta de outro jogador ou fora do campo', () => {
    const urso = poeNoCampo('Grizzly Bears'), sol = poeNoCampo('Forest');
    expect(() => L.anexar(m, ator, sol, sol)).toThrow(/a si mesma/);
    L.anexar(m, ator, sol, urso);
    expect(() => L.anexar(m, ator, urso, sol)).toThrow(/anexada à carta/);
    expect(() => L.anexar(m, ator, uidNaMao('Lightning Bolt'), urso)).toThrow(/não está no campo/);
    expect(() => L.anexar(m, ator, urso)).toThrow(/não está anexada/);
  });
});

describe('fichas, transformar, embaralhar, mulligan', () => {
  it('cria fichas no campo, com cor valida', () => {
    L.criarFicha(m, ator, 'Soldado', '1/1', 'W', 3);
    expect(claude().zonas.campo).toHaveLength(3);
    expect(claude().zonas.campo[0].ficha).toEqual({ nome: 'Soldado', pt: '1/1', cor: 'W' });
    L.criarFicha(m, ator, 'Tesouro', '', 'XX', 1);
    expect(claude().zonas.campo[3].ficha!.cor).toBe('C');
    // uids únicos
    expect(new Set(claude().zonas.campo.map(x => x.uid)).size).toBe(4);
  });
  it('transforma so carta de duas faces', () => {
    const dupla = uidNaMao('Delver of Secrets // Insectile Aberration');
    L.jogarCarta(m, ator, dupla, 'campo');
    expect(L.transformar(m, ator, dupla)).toMatch(/face de trás/);
    expect(claude().zonas.campo[0].verso).toBe(true);
    const urso = uidNaMao('Grizzly Bears'); L.jogarCarta(m, ator, urso, 'campo');
    expect(() => L.transformar(m, ator, urso)).toThrow(/não é uma carta de duas faces/);
  });
  it('embaralhar mantem as mesmas cartas', () => {
    const antes = claude().zonas.grimorio.map(x => x.uid).sort();
    L.embaralharGrimorio(m, ator);
    expect(claude().zonas.grimorio.map(x => x.uid).sort()).toEqual(antes);
  });
  it('mulligan devolve a mao e compra 7 (com o grimorio que ha)', () => {
    const total = claude().zonas.mao.length + claude().zonas.grimorio.length;
    const r = L.mulligan(m, ator);
    expect(claude().zonas.mao).toHaveLength(7);
    expect(claude().zonas.mao.length + claude().zonas.grimorio.length).toBe(total);
    expect(r.lembrete).toMatch(/fundo/);
  });
  it('buscar no grimorio e olhar o topo', () => {
    expect(L.buscarNoGrimorio(m, 1, 'sol').cartas.map(c => c.nome)).toEqual(['Sol Ring']);
    expect(L.buscarNoGrimorio(m, 1, 'creature').total).toBe(2);
    expect(L.buscarNoGrimorio(m, 1, '').total).toBe(6);
    expect(L.olharTopo(m, 1, 2).map(c => c.nome)).toEqual(['Swamp', 'Forest']);
  });
});

describe('turno', () => {
  it('passar_fase avanca uma etapa por vez e pode saltar', () => {
    expect(L.passarFase(m, ator)).toMatch(/Desvirar/);
    expect(L.passarFase(m, ator)).toMatch(/Manutenção/);
    expect(L.passarFase(m, ator, 'principal2')).toMatch(/Fase principal 2/);
    L.passarFase(m, ator);
    expect(() => L.passarFase(m, ator)).toThrow(/passar_vez/);
    expect(() => L.passarFase(m, ator, 'inexistente')).toThrow(/Etapa desconhecida/);
  });
  it('passar_vez so na sua vez; cada vez conta um turno e comeca em desvirar', () => {
    expect(() => L.passarVez(m, ator)).toThrow(/Não é a sua vez/);
    m.estado.vez = 1; m.estado.etapa = 'combate';
    expect(L.passarVez(m, ator)).toMatch(/vez de Bielan \(turno 2/);
    expect(m.estado).toMatchObject({ vez: 0, turno: 2, etapa: 'desvirar' });
  });
  it('mensagem vai para o painel e para o historico', () => {
    L.mensagem(m, ator, '  Vou atacar com a Dina.  ');
    expect(m.estado.mensagens).toEqual([{ autor: 'Claude', texto: 'Vou atacar com a Dina.', hora: '10:30', em: Date.parse('2026-12-08T13:30:00Z') }]);
    expect(m.estado.log[0]).toBe('10:30 · T1 · Claude (conector): disse: Vou atacar com a Dina.');
    expect(() => L.mensagem(m, ator, '   ')).toThrow(/vazia/);
  });
  it('guarda no maximo 40 mensagens e 200 linhas de historico', () => {
    for (let i = 0; i < 60; i++) L.mensagem(m, ator, `m${i}`);
    expect(m.estado.mensagens).toHaveLength(40);
    expect(m.estado.mensagens!.at(-1)!.texto).toBe('m59');
    for (let i = 0; i < 250; i++) L.embaralharGrimorio(m, ator);
    expect(m.estado.log).toHaveLength(200);
  });
});

describe('validacao do estado vindo da mesa', () => {
  it('aceita um estado bom e recusa estados quebrados', () => {
    expect(L.validarEstado(estadoEmJogo())).toBe('');
    expect(L.validarEstado(null)).toBe('estado ausente');
    expect(L.validarEstado({ ...estadoEmJogo(), versao: 2 })).toMatch(/versao/);
    expect(L.validarEstado({ ...estadoEmJogo(), vez: 5 })).toMatch(/vez/);
    const semZona = estadoEmJogo(); (semZona.jogadores[0].zonas as unknown as Record<string, unknown>).campo = null;
    expect(L.validarEstado(semZona)).toMatch(/zona campo/);
  });
  it('filtra cartas malformadas', () => {
    expect(L.filtrarCartas({ a: { nome: 'A' }, b: { x: 1 }, c: 5, d: null })).toEqual({ a: { id: 'a', nome: 'A' } });
  });
});

describe('IA x IA pelo conector (endereço por vaga)', () => {
  it('com vaga, o conector joga com aquele jogador', () => {
    m.estado.jogadores[0].controle = 'ia'; m.estado.jogadores[0].via = 'conector';
    m.estado.jogadores[1].via = 'conector';
    expect(L.criarAtor(m.estado, 0)).toEqual({ ji: 0, autor: `${m.estado.jogadores[0].nome} (conector)` });
    expect(L.indiceDaIA(m.estado, 1)).toBe(1);
  });
  it('recusa vaga de pessoa, de IA da chave ou que nao existe', () => {
    expect(() => L.indiceDaIA(m.estado, 0)).toThrow(/não está marcada/);
    m.estado.jogadores[1].via = 'api';
    expect(() => L.indiceDaIA(m.estado, 1)).toThrow(/não está marcada/);
    expect(() => L.indiceDaIA(m.estado, 3)).toThrow(/não tem a vaga 4/);
  });
});
