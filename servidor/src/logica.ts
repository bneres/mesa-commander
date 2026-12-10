// Jogadas da partida, em funções puras que alteram o estado recebido.
// Espelham as regras que a própria mesa já usa (mover, comprar, dano de
// comandante...), para o Claude e a pessoa verem exatamente o mesmo resultado.
// Quem chama (o Durable Object) trabalha numa cópia do estado e só grava se
// nada lançar erro, então uma jogada inválida nunca deixa a mesa pela metade.

import type { Ator, CartaInfo, Estado, Ficha, Inst, ItemPilha, Jogador, Mesa, ZonaNome } from './tipos';

// Erro "esperado": a jogada não pode ser feita. A mensagem volta ao Claude.
export class ErroJogo extends Error {}

export const ZONAS: Record<ZonaNome | 'pilha', string> = {
  campo: 'Campo de batalha', mao: 'Mão', cemiterio: 'Cemitério', exilio: 'Exílio',
  grimorio: 'Grimório', comando: 'Zona de comando', pilha: 'Pilha'
};

// Etapas do turno, na ordem. A mesa não as exige: servem para o Claude e a pessoa
// acompanharem em que ponto do turno estão.
export const ETAPAS: ReadonlyArray<readonly [string, string]> = [
  ['desvirar', 'Desvirar'], ['manutencao', 'Manutenção'], ['compra', 'Compra'],
  ['principal1', 'Fase principal 1'], ['combate', 'Combate'],
  ['principal2', 'Fase principal 2'], ['fim', 'Final do turno']
];
export const nomeEtapa = (id: string | null | undefined) => ETAPAS.find(e => e[0] === id)?.[1] ?? null;

const CORES = ['W', 'U', 'B', 'R', 'G', 'M', 'C'];
const MAX_LOG = 200;
const MAX_MENSAGENS = 40;

/* ---------- Utilitários ---------- */

export function novoUid(): string {
  const b = new Uint8Array(6); crypto.getRandomValues(b);
  return [...b].map(x => (x % 36).toString(36)).join('') + Date.now().toString(36).slice(-2);
}

// Embaralhamento Fisher-Yates com aleatoriedade criptográfica (igual ao da mesa)
export function embaralhar<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const r = new Uint32Array(1); crypto.getRandomValues(r);
    const j = r[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const norm = (s: string) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/æ/g, 'ae').replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();

export function limitar(v: unknown, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(Number(v)) || min));
}

export function horaNoFuso(agora: Date, fuso = 'America/Sao_Paulo'): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: fuso }).format(agora);
  } catch {
    return agora.toISOString().slice(11, 16); // fuso inválido: usa UTC
  }
}

// Relógio e fuso usados no histórico. Os testes trocam o relógio por um fixo.
export const relogio = { agora: () => new Date(), fuso: 'America/Sao_Paulo' };

export const nomeDe = (m: Mesa, inst: Inst): string =>
  inst.ficha ? inst.ficha.nome : (inst.carta ? m.cartas[inst.carta]?.nome : undefined) || 'Carta';
const cartaDe = (m: Mesa, inst: Inst): CartaInfo | undefined => (inst.carta ? m.cartas[inst.carta] : undefined);

/* ---------- Quem é quem ---------- */

// O jogador do Claude é o que a mesa marcou com controle "ia".
export function indiceDaIA(estado: Estado): number {
  const i = estado.jogadores.findIndex(j => j.controle === 'ia');
  if (i < 0) throw new ErroJogo('Nenhum jogador está marcado como Claude (IA). Na preparação da mesa, escolha "Claude" em "Quem controla".');
  return i;
}
export const oponenteDe = (estado: Estado, ji: number) => (ji + 1) % estado.jogadores.length;

// Uma linha com o essencial da mesa, que acompanha o resultado de cada jogada
// (assim o Claude não precisa chamar ver_mesa a cada passo). `revisao` serve de `desde` em ver_mesa.
export function resumoMesa(m: Mesa, ji: number, revisao: number): string {
  const e = m.estado, eu = e.jogadores[ji], op = e.jogadores[oponenteDe(e, ji)];
  const pilha = (e.pilha ?? []).map(p => nomeDe(m, p));
  return `T${e.turno} · vez de ${e.jogadores[e.vez]?.nome}${e.etapa ? ' · ' + nomeEtapa(e.etapa) : ''} · vida ${eu.nome} ${eu.vida} / ${op.nome} ${op.vida}`
    + ` · sua mão ${eu.zonas.mao.length} · mão do oponente ${op.maoOculta ? op.maoQtd : op.zonas.mao.length} · pilha ${pilha.length ? pilha.join(', ') : 'vazia'} · revisão ${revisao}`;
}

export function criarAtor(estado: Estado): Ator {
  const ji = indiceDaIA(estado);
  return { ji, autor: `${estado.jogadores[ji].nome} (conector)` };
}

export function exigirPartidaEmJogo(estado: Estado) {
  if (estado.fase !== 'jogo') throw new ErroJogo('A partida ainda não começou. Peça para a pessoa tocar em "Começar partida" na mesa.');
}

// Escreve no histórico: "HH:MM · T3 · Claude (conector): texto" (mais recente primeiro)
export function registrar(estado: Estado, autor: string, texto: string) {
  const hora = horaNoFuso(relogio.agora(), relogio.fuso);
  estado.log.unshift(`${hora} · T${estado.turno} · ${autor}: ${texto}`);
  estado.log.length = Math.min(estado.log.length, MAX_LOG);
}

/* ---------- Achar e mover cartas ---------- */

export interface Lugar { ji: number; zona: ZonaNome | 'pilha'; idx: number; inst: Inst }

export function achar(estado: Estado, uid: string): Lugar | null {
  for (let ji = 0; ji < estado.jogadores.length; ji++) {
    const jog = estado.jogadores[ji];
    for (const zona of Object.keys(jog.zonas) as ZonaNome[]) {
      const idx = jog.zonas[zona].findIndex(x => x.uid === uid);
      if (idx >= 0) return { ji, zona, idx, inst: jog.zonas[zona][idx] };
    }
  }
  const p = estado.pilha ?? [];
  const idx = p.findIndex(x => x.uid === uid);
  if (idx >= 0) return { ji: p[idx].dono, zona: 'pilha', idx, inst: p[idx] };
  return null;
}

function exigirCarta(estado: Estado, uid: string): Lugar {
  const a = achar(estado, uid);
  if (!a) throw new ErroJogo(`Não achei nenhuma carta com o uid "${uid}". Use ver_mesa para ver os uids atuais.`);
  return a;
}

const ordenarPool = (m: Mesa, arr: Inst[]) => arr.sort((a, b) => nomeDe(m, a).localeCompare(nomeDe(m, b)));

// Uma carta que sai do lugar solta o que estava anexado nela e deixa de estar anexada a alguém.
function soltarAnexos(estado: Estado, inst: Inst) {
  delete inst.anexa;
  for (const j of estado.jogadores) for (const x of j.zonas.campo) if (x.anexa === inst.uid) delete x.anexa;
}

export type Destino = ZonaNome | 'topo' | 'fundo' | 'pilha';

// Move uma carta entre zonas cuidando de fichas, mão oculta, imposto de comandante e pilha.
// Devolve o texto para o histórico.
export function moverInterno(m: Mesa, lugar: Lugar, destino: Destino, alvo?: string): string {
  const { estado } = m;
  const jog = estado.jogadores[lugar.ji];
  const inst = lugar.inst;
  if (lugar.zona === 'pilha') estado.pilha!.splice(lugar.idx, 1);
  else jog.zonas[lugar.zona].splice(lugar.idx, 1);
  // a carta deixa de ser "item da pilha": tira os campos extras
  delete (inst as Partial<ItemPilha>).dono; delete (inst as Partial<ItemPilha>).alvo;
  delete inst.revelada; // ao mudar de zona a carta volta a ser oculta
  soltarAnexos(estado, inst); // sair do campo desfaz os anexos (da carta e dos que estavam nela)

  if (inst.ficha && destino !== 'campo') return `ficha ${inst.ficha.nome} saiu do jogo`;
  if (destino !== 'campo' && destino !== 'pilha') { inst.virada = false; inst.cont = {}; inst.verso = false; }
  // conjurar o comandante da zona de comando (para o campo ou para a pilha) aumenta o imposto
  if (lugar.zona === 'comando' && (destino === 'campo' || destino === 'pilha')) inst.imposto = (inst.imposto || 0) + 1;

  if (destino === 'pilha') {
    (estado.pilha ??= []).push({ ...inst, dono: lugar.ji, ...(alvo ? { alvo } : {}) });
  } else if (jog.maoOculta && (destino === 'mao' || destino === 'topo' || destino === 'fundo')) {
    // mão oculta: as cartas ficam misturadas no grimório e só se conta quantas há na mão
    jog.zonas.grimorio.push(inst); ordenarPool(m, jog.zonas.grimorio);
    if (destino === 'mao') jog.maoQtd++;
  } else if (destino === 'topo') jog.zonas.grimorio.unshift(inst);
  else if (destino === 'fundo') jog.zonas.grimorio.push(inst);
  else jog.zonas[destino].push(inst);

  // planeswalker que entra no campo começa com a lealdade da carta
  const leal = inst.carta ? m.cartas[inst.carta]?.lealdade : null;
  let extra = '';
  if (destino === 'campo' && lugar.zona !== 'campo' && leal && !inst.cont?.Lealdade) { inst.cont = { ...inst.cont, Lealdade: leal }; extra = ` com ${leal} de lealdade`; }

  const rot = destino === 'topo' ? 'o topo do grimório' : destino === 'fundo' ? 'o fundo do grimório' : ZONAS[destino].toLowerCase();
  return `${nomeDe(m, inst)} (${jog.nome}) → ${rot}${extra}`;
}

// Descreve um alvo: se for o uid de uma carta, usa o nome dela; senão, o texto livre.
function descreverAlvo(m: Mesa, alvo?: string): string | undefined {
  const t = String(alvo ?? '').trim().slice(0, 120);
  if (!t) return undefined;
  const a = achar(m.estado, t);
  return a ? `${nomeDe(m, a.inst)} (${m.estado.jogadores[a.ji].nome})` : t;
}

/* ---------- O que o Claude enxerga ---------- */

export function cartaParaIA(m: Mesa, jog: Jogador, inst: Inst, comTexto: boolean) {
  const c = cartaDe(m, inst);
  const o: Record<string, unknown> = { uid: inst.uid, nome: nomeDe(m, inst) };
  if (inst.ficha) {
    o.ficha = true;
    if (inst.ficha.tipo) o.tipo = inst.ficha.tipo;
    if (inst.ficha.pt) o.pt = inst.ficha.pt;
    if (comTexto && inst.ficha.texto) o.texto = inst.ficha.texto;
  } else if (c) {
    if (c.custo) o.custo = c.custo;
    o.tipo = c.tipo;
    if (c.pt) o.pt = c.pt;
    if (comTexto && c.texto) o.texto = c.texto;
  }
  if (inst.virada) o.virada = true;
  if (inst.revelada) o.revelada = true;
  if (inst.verso) o.transformada = true;
  if (inst.anexa) { const h = achar(m.estado, inst.anexa); o.anexadaA = { uid: inst.anexa, nome: h ? nomeDe(m, h.inst) : '?' }; }
  const anexos = m.estado.jogadores.flatMap(j => j.zonas.campo).filter(x => x.anexa === inst.uid).map(x => ({ uid: x.uid, nome: nomeDe(m, x) }));
  if (anexos.length) o.anexos = anexos;
  const marc = Object.entries(inst.cont || {}).filter(([, v]) => v);
  if (marc.length) o.marcadores = Object.fromEntries(marc);
  if (!inst.ficha && inst.carta && jog.comandantes.includes(inst.carta)) {
    o.comandante = true;
    o.impostoAPagar = (inst.imposto || 0) * 2;
  }
  return o;
}

function danoCmdRecebido(m: Mesa, jog: Jogador) {
  return Object.entries(jog.danoCmd || {}).filter(([, v]) => v).map(([k, v]) => {
    const [oi, id] = k.split(':');
    return { comandante: m.cartas[id]?.nome || id, de: m.estado.jogadores[+oi]?.nome || '?', dano: v };
  });
}

export function derrotado(jog: Jogador): string {
  if (jog.vida <= 0) return 'vida zerada';
  if (jog.veneno >= 10) return '10 marcadores de veneno';
  if (Object.values(jog.danoCmd || {}).some(v => v >= 21)) return '21 de dano de comandante';
  return '';
}

// A mesa como o jogador da IA pode vê-la: sem a mão e sem o grimório do adversário
// (só as quantidades) e sem a ordem do grimório dela mesma.
export function visaoParaIA(m: Mesa, ji: number, comTexto = false) {
  const { estado } = m;
  const oi = oponenteDe(estado, ji);
  // partes comuns aos dois lados da mesa (tudo que é público)
  const publico = (jog: Jogador) => ({
    nome: jog.nome, vida: jog.vida, veneno: jog.veneno,
    radiacao: jog.radiacao || 0, tentacoesDoAnel: jog.anel || 0, bencaoDaCidade: !!jog.bencao,
    monarca: estado.monarca === estado.jogadores.indexOf(jog),
    danoDeComandanteRecebido: danoCmdRecebido(m, jog),
    cartasNoGrimorio: jog.maoOculta ? Math.max(0, jog.zonas.grimorio.length - jog.maoQtd) : jog.zonas.grimorio.length,
    zonaDeComando: jog.zonas.comando.map(x => cartaParaIA(m, jog, x, comTexto)),
    campo: jog.zonas.campo.map(x => cartaParaIA(m, jog, x, comTexto)),
    cemiterio: jog.zonas.cemiterio.map(x => ({ uid: x.uid, nome: nomeDe(m, x) })),
    exilio: jog.zonas.exilio.map(x => ({ uid: x.uid, nome: nomeDe(m, x) }))
  });
  const eu = estado.jogadores[ji], op = estado.jogadores[oi];
  return {
    fase: estado.fase, turno: estado.turno, vezDe: estado.jogadores[estado.vez]?.nome, ehSuaVez: estado.vez === ji,
    etapa: estado.etapa ? { id: estado.etapa, nome: nomeEtapa(estado.etapa) } : null,
    primeiroTurnoDeQuemComeca: estado.turno === 1 && estado.vez === 0,
    // a sua mão aparece; a do oponente é só uma quantidade
    voce: { ...publico(eu), mao: eu.zonas.mao.map(x => cartaParaIA(m, eu, x, comTexto)) },
    // do oponente só se vê a quantidade de cartas na mão, mais as que ele revelou
    oponente: { ...publico(op), cartasNaMao: op.maoOculta ? op.maoQtd : op.zonas.mao.length,
      ...(op.zonas.mao.some(x => x.revelada) ? { maoRevelada: op.zonas.mao.filter(x => x.revelada).map(x => cartaParaIA(m, op, x, true)) } : {}) },
    pilha: (estado.pilha ?? []).map(p => ({
      uid: p.uid, nome: nomeDe(m, p), dono: estado.jogadores[p.dono]?.nome, ...(p.alvo ? { alvo: p.alvo } : {})
    })),
    ultimosEventos: estado.log.slice(0, 10).map(l => l.replace(/^\d\d:\d\d · /, ''))
  };
}

export function lerCarta(m: Mesa, ji: number, uid: string) {
  const a = exigirCarta(m.estado, uid);
  if (a.ji !== ji && !['campo', 'comando', 'cemiterio', 'exilio', 'pilha'].includes(a.zona)) {
    throw new ErroJogo('Essa carta está oculta para você (mão ou grimório do oponente).');
  }
  if (a.ji === ji && a.zona === 'grimorio') throw new ErroJogo('Essa carta está no seu grimório: use buscar_no_grimorio ou olhar_topo.');
  const jog = m.estado.jogadores[a.ji];
  return { ...cartaParaIA(m, jog, a.inst, true), dono: jog.nome, zona: ZONAS[a.zona] };
}

const lista = (m: Mesa, arr: Inst[]) => arr.map(x => ({ uid: x.uid, nome: nomeDe(m, x), tipo: x.ficha?.tipo || cartaDe(m, x)?.tipo || '' }));

export function buscarNoGrimorio(m: Mesa, ji: number, texto: string) {
  const q = norm(texto || '');
  const achadas = m.estado.jogadores[ji].zonas.grimorio
    .filter(x => !q || norm(nomeDe(m, x) + ' ' + (cartaDe(m, x)?.tipo || '')).includes(q))
    .sort((a, b) => nomeDe(m, a).localeCompare(nomeDe(m, b), 'pt-BR')); // A–Z: a ordem do grimório não pode vazar
  return { total: achadas.length, cartas: lista(m, achadas.slice(0, 100)) };
}

export function olharTopo(m: Mesa, ji: number, quantidade: number) {
  return lista(m, m.estado.jogadores[ji].zonas.grimorio.slice(0, limitar(quantidade, 1, 20)));
}

/* ---------- Jogadas (todas gravam no histórico com o autor) ---------- */

// Quem começa não compra no primeiro turno. A mesa bloqueia a compra na etapa de compra desse turno;
// compras por efeito de carta (Jace, Rhystic Study...) passam com efeito=true.
export function comprar(m: Mesa, ator: Ator, quantidade: number, efeito = false) {
  const { estado } = m;
  const etapaDeCompra = !estado.etapa || ['desvirar', 'manutencao', 'compra'].includes(estado.etapa);
  if (!efeito && estado.turno === 1 && estado.vez === 0 && ator.ji === estado.vez && etapaDeCompra) {
    throw new ErroJogo('Quem começa a partida não compra carta no primeiro turno. Se esta compra é de um efeito de carta, chame comprar de novo com efeito=true.');
  }
  const jog = m.estado.jogadores[ator.ji];
  const n = limitar(quantidade, 1, 20);
  const compradas: Inst[] = [];
  if (jog.maoOculta) jog.maoQtd += n;
  else for (let k = 0; k < n && jog.zonas.grimorio.length; k++) {
    const c = jog.zonas.grimorio.shift()!; jog.zonas.mao.push(c); compradas.push(c);
  }
  const faltou = jog.maoOculta ? 0 : n - compradas.length;
  registrar(m.estado, ator.autor, `comprou ${n - faltou} carta(s)`);
  return {
    compradas: compradas.map(x => cartaParaIA(m, jog, x, true)),
    ...(faltou ? { aviso: `O grimório acabou: faltaram ${faltou} carta(s). Quem precisa comprar de um grimório vazio perde a partida.` } : {})
  };
}

// Joga uma carta da mão (ou o comandante, que sai da zona de comando)
export function jogarCarta(m: Mesa, ator: Ator, uid: string, destino: 'campo' | 'pilha' | 'cemiterio', alvo?: string) {
  const a = exigirCarta(m.estado, uid);
  // da mão, do comando e também do cemitério e do exílio (flashback, retrace, foretell, "pode ser jogada do exílio"...)
  if (a.ji !== ator.ji || !['mao', 'comando', 'cemiterio', 'exilio'].includes(a.zona)) {
    throw new ErroJogo('jogar_carta serve para cartas da sua mão, da zona de comando, do seu cemitério ou do seu exílio. Para outras zonas, use mover_carta.');
  }
  const textoAlvo = destino === 'pilha' ? descreverAlvo(m, alvo) : undefined;
  const doComando = a.zona === 'comando';
  const texto = moverInterno(m, a, destino, textoAlvo);
  const imposto = a.inst.imposto || 0;
  const deOnde = a.zona === 'cemiterio' ? ' (do cemitério)' : a.zona === 'exilio' ? ' (do exílio)' : '';
  registrar(m.estado, ator.autor, `jogou${deOnde} ${texto}${textoAlvo ? ` — alvo: ${textoAlvo}` : ''}`);
  return `${nomeDe(m, a.inst)} foi para ${ZONAS[destino].toLowerCase()}${textoAlvo ? ` com alvo ${textoAlvo}` : ''}.` +
    (doComando ? ` Imposto de comandante pago agora: +${(imposto - 1) * 2}; na próxima vez será +${imposto * 2}.` : '') +
    (destino === 'pilha' ? ' Quando resolver, use mover_carta para levá-la ao campo ou ao cemitério' + (a.zona === 'cemiterio' ? ' (se for flashback, ao exílio)' : '') + '.' : '');
}

export function moverCarta(m: Mesa, ator: Ator, uid: string, destino: Destino) {
  const a = exigirCarta(m.estado, uid);
  if (a.ji !== ator.ji && a.zona !== 'campo' && a.zona !== 'pilha') {
    throw new ErroJogo('Das cartas do oponente, você só pode mover as que estão no campo ou na pilha.');
  }
  if (a.zona === 'grimorio' && a.ji !== ator.ji) throw new ErroJogo('Essa carta está oculta para você.');
  if (destino === 'comando' && (a.inst.ficha || !a.inst.carta || !m.estado.jogadores[a.ji].comandantes.includes(a.inst.carta))) {
    throw new ErroJogo('Só o comandante vai para a zona de comando.');
  }
  if (a.zona === destino) throw new ErroJogo('A carta já está nessa zona.');
  const texto = moverInterno(m, a, destino);
  registrar(m.estado, ator.autor, texto);
  return `${texto}.` + (a.zona === 'comando' && destino === 'campo' ? ` Na próxima vez, o imposto será +${(a.inst.imposto || 0) * 2}.` : '');
}

function exigirNoCampo(m: Mesa, uid: string): Lugar {
  const a = exigirCarta(m.estado, uid);
  if (a.zona !== 'campo') throw new ErroJogo(`${nomeDe(m, a.inst)} não está no campo de batalha.`);
  return a;
}

export function virar(m: Mesa, ator: Ator, uids: string[], virada: boolean) {
  const alvos = uids.map(u => exigirNoCampo(m, u)); // confere todas antes de mexer em qualquer uma
  alvos.forEach(a => { a.inst.virada = virada; });
  registrar(m.estado, ator.autor, `${virada ? 'virou' : 'desvirou'} ${alvos.map(a => nomeDe(m, a.inst)).join(', ')}`);
  return `${alvos.length} carta(s) ${virada ? 'viradas' : 'desviradas'}: ${alvos.map(a => nomeDe(m, a.inst)).join(', ')}.`;
}

export function desvirarTudo(m: Mesa, ator: Ator) {
  const jog = m.estado.jogadores[ator.ji];
  const n = jog.zonas.campo.filter(x => x.virada).length;
  jog.zonas.campo.forEach(x => { x.virada = false; });
  registrar(m.estado, ator.autor, 'desvirou tudo');
  return `Suas permanentes foram desviradas (${n} estavam viradas).`;
}

export function ajustarVida(m: Mesa, ator: Ator, quem: 'eu' | 'oponente', delta: number, motivo?: string) {
  const alvo = m.estado.jogadores[quem === 'eu' ? ator.ji : oponenteDe(m.estado, ator.ji)];
  const d = Math.trunc(Number(delta)) || 0;
  if (!d) throw new ErroJogo('delta precisa ser um número inteiro diferente de zero.');
  alvo.vida += d;
  registrar(m.estado, ator.autor, `${alvo.nome}: vida ${d > 0 ? '+' : ''}${d} (agora ${alvo.vida})${motivo ? ` — ${String(motivo).slice(0, 120)}` : ''}`);
  const der = derrotado(alvo);
  return `${alvo.nome}: vida ${d > 0 ? '+' : ''}${d}, agora ${alvo.vida}.` + (der ? ` ATENÇÃO: ${alvo.nome} está derrotado (${der}).` : '');
}

export function ajustarVeneno(m: Mesa, ator: Ator, quem: 'eu' | 'oponente', delta: number) {
  const alvo = m.estado.jogadores[quem === 'eu' ? ator.ji : oponenteDe(m.estado, ator.ji)];
  const d = Math.trunc(Number(delta)) || 0;
  if (!d) throw new ErroJogo('delta precisa ser um número inteiro diferente de zero.');
  alvo.veneno = Math.max(0, alvo.veneno + d);
  registrar(m.estado, ator.autor, `${alvo.nome}: veneno ${d > 0 ? '+' : ''}${d} (agora ${alvo.veneno})`);
  const der = derrotado(alvo);
  return `${alvo.nome}: veneno ${d > 0 ? '+' : ''}${d}, agora ${alvo.veneno}.` + (der ? ` ATENÇÃO: ${alvo.nome} está derrotado (${der}).` : '');
}

// Mostra (ou volta a esconder) uma carta da sua mão ao oponente. A carta sai de "revelada" ao mudar de zona.
export function revelarCarta(m: Mesa, ator: Ator, uid: string, revelar: boolean) {
  const a = exigirCarta(m.estado, uid);
  if (a.ji !== ator.ji || a.zona !== 'mao') throw new ErroJogo('Você só revela cartas que estão na sua mão.');
  if (revelar) a.inst.revelada = true; else delete a.inst.revelada;
  registrar(m.estado, ator.autor, `${revelar ? 'revelou' : 'escondeu de novo'} ${nomeDe(m, a.inst)} (mão)`);
  return `${nomeDe(m, a.inst)} ${revelar ? 'revelada ao oponente' : 'escondida de novo'}.`;
}

// Passa uma permanente do campo de um jogador para o campo do outro (Donate, Control Magic...).
// Marcadores, virada e anexos vão junto. Quando morrer, vai para o cemitério de quem a controla na mesa.
export function enviarParaMesa(m: Mesa, ator: Ator, uid: string, para: 'eu' | 'oponente') {
  const a = exigirNoCampo(m, uid);
  const destino = para === 'eu' ? ator.ji : oponenteDe(m.estado, ator.ji);
  if (a.ji === destino) throw new ErroJogo(`${nomeDe(m, a.inst)} já está na mesa de ${m.estado.jogadores[destino].nome}.`);
  m.estado.jogadores[a.ji].zonas.campo.splice(a.idx, 1);
  m.estado.jogadores[destino].zonas.campo.push(a.inst);
  registrar(m.estado, ator.autor, `${nomeDe(m, a.inst)} passou para a mesa de ${m.estado.jogadores[destino].nome}`);
  return `${nomeDe(m, a.inst)} está agora na mesa de ${m.estado.jogadores[destino].nome}.`;
}

const TIPOS_PT: Record<string, string> = { criatura: 'creature', terreno: 'land', artefato: 'artifact', encantamento: 'enchantment',
  feitico: 'sorcery', instantanea: 'instant', magica: 'instant', planeswalker: 'planeswalker', lendaria: 'legendary', batalha: 'battle' };

// "Creature", "Land", "Legendary Creature", "nonland"/"não terreno" (negação), em inglês ou português.
function casaComTipo(m: Mesa, inst: Inst, criterio: string): boolean {
  const c = norm(criterio);
  const neg = /^(non-?|nao |sem )/.test(c);
  const palavra = c.replace(/^(non-?|nao |sem )/, '').trim();
  const alvo = TIPOS_PT[palavra] || palavra;
  const tipo = norm(inst.ficha?.tipo || (inst.carta ? m.cartas[inst.carta]?.tipo : '') || '');
  return neg ? !tipo.includes(alvo) : tipo.includes(alvo);
}

// "Revele cartas do topo do seu grimório até revelar X": revela de cima para baixo, na ordem, até achar
// `quantidade` cartas do tipo pedido. Opcionalmente já leva as achadas e o resto aos destinos dados
// (resto no fundo vai em ordem aleatória). Sem destinos, só revela: use mover_carta depois. Não use comprar para isso.
export function revelarAte(m: Mesa, ator: Ator, tipo: string, quantidade: number, destinoAchadas?: string, destinoResto?: string) {
  if (!String(tipo || '').trim()) throw new ErroJogo('Informe o tipo procurado (ex.: "Creature", "Land", "nonland").');
  const jog = m.estado.jogadores[ator.ji];
  if (jog.maoOculta) throw new ErroJogo('Este jogador tem mão oculta; revele cartas à mão.');
  const quer = limitar(quantidade, 1, 10);
  const reveladas: Inst[] = [], achadas: Inst[] = [];
  for (const x of jog.zonas.grimorio) {
    reveladas.push(x);
    if (casaComTipo(m, x, tipo) && achadas.push(x) >= quer) break;
  }
  const resto = reveladas.filter(x => !achadas.includes(x));
  const descrever = (arr: Inst[]) => arr.map(x => ({ uid: x.uid, nome: nomeDe(m, x), tipo: cartaDe(m, x)?.tipo || '' }));
  registrar(m.estado, ator.autor, `revelou do grimório até achar ${tipo}: ${reveladas.map(x => nomeDe(m, x)).join(', ') || '(grimório vazio)'}${achadas.length ? ` — achou ${achadas.map(x => nomeDe(m, x)).join(', ')}` : ' — não achou'}`);
  const levar = (arr: Inst[], destino?: string) => { if (destino) for (const x of arr) moverInterno(m, achar(m.estado, x.uid)!, destino as Destino); };
  if (destinoResto === 'fundo') embaralhar(resto);
  levar(achadas, destinoAchadas); levar(resto, destinoResto);
  return {
    reveladas: descrever(reveladas), achadas: achadas.map(x => x.uid),
    ...(destinoAchadas || destinoResto ? { movidas: { achadas: destinoAchadas ?? 'ficaram no grimório', resto: destinoResto ?? 'ficaram no grimório' } } : { aviso: 'As cartas reveladas continuam no topo do grimório, nessa ordem. Leve cada uma ao destino certo com mover_carta.' }),
    ...(achadas.length < quer ? { aviso: `Só achei ${achadas.length} de ${quer} carta(s) do tipo "${tipo}": o grimório acabou.` } : {})
  };
}

export const STATUS = ['radiacao', 'anel', 'bencao_cidade', 'monarca'] as const;
export type Status = typeof STATUS[number];

// Radiação e tentações do Anel usam delta; bênção da cidade e monarca usam ativo (true/false).
// O monarca é um só: tornar alguém monarca tira de quem era.
export function ajustarStatus(m: Mesa, ator: Ator, quem: 'eu' | 'oponente', status: Status, delta?: number, ativo?: boolean) {
  const ji = quem === 'eu' ? ator.ji : oponenteDe(m.estado, ator.ji);
  const alvo = m.estado.jogadores[ji];
  let texto: string;
  if (status === 'radiacao' || status === 'anel') {
    const d = Math.trunc(Number(delta)) || 0;
    if (!d) throw new ErroJogo(`${status} precisa de "delta" inteiro diferente de zero.`);
    if (status === 'radiacao') { alvo.radiacao = Math.max(0, (alvo.radiacao || 0) + d); texto = `radiação ${d > 0 ? '+' : ''}${d} (agora ${alvo.radiacao})`; }
    else { alvo.anel = limitar((alvo.anel || 0) + d, 0, 4); texto = `tentações do Anel: ${alvo.anel}`; }
  } else {
    if (typeof ativo !== 'boolean') throw new ErroJogo(`${status} precisa de "ativo" (true ou false).`);
    if (status === 'bencao_cidade') { alvo.bencao = ativo; texto = `bênção da cidade ${ativo ? 'ganha' : 'perdida'}`; }
    else {
      if (ativo) m.estado.monarca = ji; else if (m.estado.monarca === ji) m.estado.monarca = null;
      texto = ativo ? 'agora é o monarca' : 'deixou de ser o monarca';
    }
  }
  registrar(m.estado, ator.autor, `${alvo.nome}: ${texto}`);
  return `${alvo.nome}: ${texto}.`;
}

// Dano de combate causado por um comandante: soma no dano de comandante de quem recebe
// e tira a mesma quantidade de vida (igual ao botão da mesa).
export function danoComandante(m: Mesa, ator: Ator, comandanteUid: string, quem: 'eu' | 'oponente', quantidade: number) {
  const a = exigirCarta(m.estado, comandanteUid);
  const dono = m.estado.jogadores[a.ji];
  if (a.inst.ficha || !a.inst.carta || !dono.comandantes.includes(a.inst.carta)) throw new ErroJogo('Esse uid não é de um comandante.');
  const alvoIdx = quem === 'eu' ? ator.ji : oponenteDe(m.estado, ator.ji);
  if (alvoIdx === a.ji) throw new ErroJogo('O dano de comandante é contado em quem o recebe, vindo do comandante do outro jogador.');
  const alvo = m.estado.jogadores[alvoIdx];
  const q = limitar(quantidade, 1, 999);
  const k = `${a.ji}:${a.inst.carta}`;
  alvo.danoCmd[k] = (alvo.danoCmd[k] || 0) + q;
  alvo.vida -= q;
  registrar(m.estado, ator.autor, `${alvo.nome}: ${q} de dano de comandante de ${nomeDe(m, a.inst)}`);
  const der = derrotado(alvo);
  return `${alvo.nome} recebeu ${q} de ${nomeDe(m, a.inst)}: ${alvo.danoCmd[k]} no total, vida ${alvo.vida}.` +
    (der ? ` ATENÇÃO: ${alvo.nome} está derrotado (${der}).` : '');
}

export function marcadores(m: Mesa, ator: Ator, uid: string, tipo: string, delta: number) {
  const a = exigirNoCampo(m, uid);
  const d = Math.trunc(Number(delta)) || 0;
  if (!d) throw new ErroJogo('delta precisa ser um número inteiro diferente de zero.');
  const nome = String(tipo).trim().slice(0, 20);
  if (!nome) throw new ErroJogo('Diga o tipo do marcador (ex.: +1/+1, Lealdade, Carga).');
  a.inst.cont ||= {};
  // só o +1/+1 pode ficar negativo (a mesa mostra como -N/-N); os outros param em zero
  const novo = (a.inst.cont[nome] || 0) + d;
  a.inst.cont[nome] = nome === '+1/+1' ? novo : Math.max(0, novo);
  registrar(m.estado, ator.autor, `${nomeDe(m, a.inst)}: marcador ${nome} ${d > 0 ? '+' : ''}${d} (agora ${a.inst.cont[nome]})`);
  return `${nomeDe(m, a.inst)}: ${nome} ${d > 0 ? '+' : ''}${d} (agora ${a.inst.cont[nome]}).`;
}

// `dados` são os dados da ficha real no Scryfall (ver buscarFicha), se foram achados.
// Sem eles, a ficha nasce simples, só com nome, P/R e cor.
export function criarFicha(m: Mesa, ator: Ator, nome: string, pt: string, cor: string, quantidade: number, dados?: Ficha | null) {
  const jog = m.estado.jogadores[ator.ji];
  const qtd = limitar(quantidade, 1, 50);
  const fichaNome = String(dados?.nome || nome || 'Ficha').trim().slice(0, 40) || 'Ficha';
  const poder = String(pt || dados?.pt || '').trim().slice(0, 10);
  const c = CORES.includes(cor) ? cor : (dados && CORES.includes(dados.cor) ? dados.cor : 'C');
  const ficha: Ficha = { nome: fichaNome, pt: poder, cor: c };
  if (dados) {
    ficha.tipo = dados.tipo; ficha.texto = dados.texto;
    // se o Scryfall só tinha uma ficha com outro P/R, a imagem dela mostraria o P/R errado: fica sem imagem
    if (!pt || !dados.pt || pt === dados.pt) { ficha.img = dados.img; ficha.imgP = dados.imgP; ficha.link = dados.link; }
  }
  const uids: string[] = [];
  for (let k = 0; k < qtd; k++) {
    const f: Inst = { uid: novoUid(), carta: null, ficha: { ...ficha }, virada: false, cont: {} };
    jog.zonas.campo.push(f); uids.push(f.uid);
  }
  const resumo = `${fichaNome}${ficha.tipo ? ` (${ficha.tipo}${poder ? ' ' + poder : ''})` : poder ? ' ' + poder : ''}`;
  registrar(m.estado, ator.autor, `criou ${qtd} ficha(s) ${resumo}`);
  return `Criou ${qtd} ficha(s) ${resumo}${dados ? '' : ' [não achei essa ficha no Scryfall: criada só com nome, P/R e cor informados]'}. uids: ${uids.join(', ')}`;
}

// Anexa uma permanente sua (equipamento, aura...) a outra permanente do campo, de qualquer jogador.
// Sem alvo, desanexa. A mesa não confere se a regra permite: é com você.
export function anexar(m: Mesa, ator: Ator, uid: string, alvo?: string) {
  const a = exigirNoCampo(m, uid);
  if (a.ji !== ator.ji) throw new ErroJogo('Você só anexa permanentes suas.');
  if (!alvo) {
    if (!a.inst.anexa) throw new ErroJogo(`${nomeDe(m, a.inst)} não está anexada a nada.`);
    delete a.inst.anexa;
    registrar(m.estado, ator.autor, `desanexou ${nomeDe(m, a.inst)}`);
    return `${nomeDe(m, a.inst)} desanexada.`;
  }
  const h = exigirNoCampo(m, alvo);
  if (h.inst.uid === a.inst.uid) throw new ErroJogo('Uma carta não se anexa a si mesma.');
  if (h.inst.anexa === a.inst.uid) throw new ErroJogo('Essa permanente está anexada à carta que você quer anexar nela.');
  a.inst.anexa = h.inst.uid;
  registrar(m.estado, ator.autor, `anexou ${nomeDe(m, a.inst)} a ${nomeDe(m, h.inst)}`);
  return `${nomeDe(m, a.inst)} anexada a ${nomeDe(m, h.inst)} (${m.estado.jogadores[h.ji].nome}).`;
}

export function transformar(m: Mesa, ator: Ator, uid: string) {
  const a = exigirNoCampo(m, uid);
  if (a.ji !== ator.ji) throw new ErroJogo('Você só transforma cartas suas.');
  if (!a.inst.carta || !m.cartas[a.inst.carta]?.imgVerso) throw new ErroJogo(`${nomeDe(m, a.inst)} não é uma carta de duas faces.`);
  a.inst.verso = !a.inst.verso;
  registrar(m.estado, ator.autor, `transformou ${nomeDe(m, a.inst)}`);
  return `${nomeDe(m, a.inst)} transformada (${a.inst.verso ? 'face de trás' : 'face da frente'}).`;
}

export function embaralharGrimorio(m: Mesa, ator: Ator) {
  embaralhar(m.estado.jogadores[ator.ji].zonas.grimorio);
  registrar(m.estado, ator.autor, 'embaralhou o grimório');
  return 'Grimório embaralhado.';
}

export function mulligan(m: Mesa, ator: Ator) {
  const jog = m.estado.jogadores[ator.ji];
  jog.zonas.grimorio.push(...jog.zonas.mao); jog.zonas.mao = [];
  embaralhar(jog.zonas.grimorio);
  const r = comprar(m, ator, 7);
  registrar(m.estado, ator.autor, 'fez mulligan');
  return { ...r, lembrete: 'No Commander o primeiro mulligan é grátis. Para cada mulligan além do primeiro, mande uma carta para o fundo com mover_carta (destino "fundo").' };
}

export function passarFase(m: Mesa, ator: Ator, para?: string) {
  const { estado } = m;
  let id: string;
  if (para) {
    if (!ETAPAS.some(e => e[0] === para)) throw new ErroJogo(`Etapa desconhecida. Use uma destas: ${ETAPAS.map(e => e[0]).join(', ')}.`);
    id = para;
  } else {
    const i = estado.etapa ? ETAPAS.findIndex(e => e[0] === estado.etapa) : -1;
    if (i >= ETAPAS.length - 1) throw new ErroJogo('O turno já está na última etapa (final do turno). Use passar_vez para terminar o turno.');
    id = ETAPAS[i + 1][0];
  }
  estado.etapa = id;
  registrar(estado, ator.autor, `etapa: ${nomeEtapa(id)}`);
  return `Etapa atual: ${nomeEtapa(id)}.`;
}

// Passa a vez para o próximo jogador (só quem está na vez pode passar)
export function passarVez(m: Mesa, ator: Ator) {
  const { estado } = m;
  if (estado.vez !== ator.ji) throw new ErroJogo('Não é a sua vez, então você não pode passá-la.');
  estado.vez = (estado.vez + 1) % estado.jogadores.length;
  if (estado.vez === 0) estado.turno++;
  delete estado.etapa;
  registrar(estado, ator.autor, 'passou a vez');
  return `Vez passada. Agora é a vez de ${estado.jogadores[estado.vez].nome} (turno ${estado.turno}).`;
}

export function mensagem(m: Mesa, ator: Ator, texto: string) {
  const t = String(texto ?? '').trim().slice(0, 500);
  if (!t) throw new ErroJogo('A mensagem está vazia.');
  const { estado } = m;
  const agora = relogio.agora();
  const msgs = (estado.mensagens ??= []);
  msgs.push({ autor: estado.jogadores[ator.ji].nome, texto: t, hora: horaNoFuso(agora, relogio.fuso), em: agora.getTime() });
  if (msgs.length > MAX_MENSAGENS) msgs.splice(0, msgs.length - MAX_MENSAGENS);
  registrar(estado, ator.autor, `disse: ${t.slice(0, 300)}`);
  return 'Mensagem enviada ao painel da mesa.';
}

/* ---------- Validação do estado que chega da mesa ---------- */

// Confere o essencial para as ferramentas não quebrarem. Devolve o problema, ou '' se estiver ok.
export function validarEstado(e: unknown): string {
  const x = e as Partial<Estado> | null;
  if (!x || typeof x !== 'object') return 'estado ausente';
  if (x.versao !== 1) return 'versao deve ser 1';
  if (x.fase !== 'preparacao' && x.fase !== 'jogo') return 'fase inválida';
  if (!Number.isInteger(x.turno) || !Number.isInteger(x.vez)) return 'turno/vez inválidos';
  if (!Array.isArray(x.log) || x.log.some(l => typeof l !== 'string')) return 'log inválido';
  if (!Array.isArray(x.jogadores) || x.jogadores.length < 2 || x.jogadores.length > 4) return 'jogadores inválidos';
  if (x.vez! < 0 || x.vez! >= x.jogadores.length) return 'vez fora do intervalo';
  for (const j of x.jogadores) {
    if (!j || typeof j.nome !== 'string' || typeof j.vida !== 'number' || typeof j.veneno !== 'number') return 'jogador inválido';
    if (!j.zonas || typeof j.zonas !== 'object') return 'zonas ausentes';
    for (const z of ['grimorio', 'mao', 'campo', 'cemiterio', 'exilio', 'comando']) {
      if (!Array.isArray((j.zonas as Record<string, unknown>)[z])) return `zona ${z} inválida`;
    }
    if (!Array.isArray(j.comandantes) || typeof j.danoCmd !== 'object' || !j.danoCmd) return 'comandantes/danoCmd inválidos';
  }
  if (x.pilha !== undefined && !Array.isArray(x.pilha)) return 'pilha inválida';
  if (x.mensagens !== undefined && !Array.isArray(x.mensagens)) return 'mensagens inválidas';
  return '';
}

// Aceita só cartas bem formadas (id e nome em texto); ignora o resto.
export function filtrarCartas(c: unknown): Record<string, CartaInfo> {
  const saida: Record<string, CartaInfo> = {};
  if (!c || typeof c !== 'object') return saida;
  for (const [id, v] of Object.entries(c as Record<string, CartaInfo>)) {
    if (v && typeof v === 'object' && typeof v.nome === 'string' && id.length < 80) saida[id] = { ...v, id };
  }
  return saida;
}

