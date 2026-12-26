// Jogadas da partida, em funções puras que alteram o estado recebido.
// Espelham as regras que a própria mesa já usa (mover, comprar, dano de
// comandante...), para o Claude e a pessoa verem exatamente o mesmo resultado.
// Quem chama (o Durable Object) trabalha numa cópia do estado e só grava se
// nada lançar erro, então uma jogada inválida nunca deixa a mesa pela metade.

import type { Votacao, Ator, CartaInfo, Estado, Ficha, Inst, ItemPilha, Jogador, Mesa, ZonaNome } from './tipos';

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

// Face atual de uma ficha (a de trás, se ela foi transformada e tem verso)
export const faceFicha = (inst: Inst) => (inst.ficha && inst.verso && inst.ficha.verso ? { ...inst.ficha, ...inst.ficha.verso } : inst.ficha);
export const nomeDe = (m: Mesa, inst: Inst): string =>
  inst.ficha ? faceFicha(inst)!.nome : (inst.carta ? m.cartas[inst.carta]?.nome : undefined) || 'Carta';
const cartaDe = (m: Mesa, inst: Inst): CartaInfo | undefined => (inst.carta ? m.cartas[inst.carta] : undefined);

// P/R que vale agora: o base (informado à mão ou o impresso) + marcadores +1/+1 + modificador.
// Se o base não é numérico (como "*/*"), devolve o base e mostra o bônus ao lado.
export const parPR = (t: string) => { const r = /^\s*([+-]?\d+)\s*\/\s*([+-]?\d+)\s*$/.exec(t); return r ? [+r[1], +r[2]] : null; };
export function ptEfetivo(m: Mesa, inst: Inst): string {
  const c = cartaDe(m, inst);
  const base = inst.ptBase || (inst.ficha ? faceFicha(inst)!.pt : c?.pt) || '';
  const mc = inst.cont?.['+1/+1'] || 0;
  const mod = parPR(inst.ptMod || '') || [0, 0];
  const bonus = [mc + mod[0], mc + mod[1]];
  if (!base) return '';
  if (!bonus[0] && !bonus[1]) return base;
  const b = parPR(base);
  if (b) return `${b[0] + bonus[0]}/${b[1] + bonus[1]}`;
  return `${base} (${bonus[0] >= 0 ? '+' : ''}${bonus[0]}/${bonus[1] >= 0 ? '+' : ''}${bonus[1]})`;
}

/* ---------- Quem é quem ---------- */

// O jogador do conector é a IA marcada "pelo conector". Partidas antigas não dizem por onde a IA joga:
// aí vale a primeira IA. Uma IA marcada "pela chave da API" joga na página e nunca é a do conector.
// Com `vaga` (o /jN do endereço do conector, 0 = vaga 1), o conector joga só com aquele jogador:
// é assim que duas IAs (dois chats, ou claude.ai e ChatGPT) jogam pela mesma partida.
export function indiceDaIA(estado: Estado, vaga?: number): number {
  const js = estado.jogadores;
  if (vaga !== undefined) {
    const j = js[vaga];
    if (!j) throw new ErroJogo(`Esta mesa não tem a vaga ${vaga + 1} (tem ${js.length} jogadores). Confira o endereço do conector na janela Online da mesa.`);
    if (j.controle !== 'ia' || j.via === 'api') throw new ErroJogo(`A vaga ${vaga + 1} (${j.nome}) não está marcada como "IA pelo conector". Na preparação da mesa, escolha "IA pelo conector" em "Quem controla" para esse jogador.`);
    return vaga;
  }
  let i = js.findIndex(j => j.controle === 'ia' && j.via === 'conector');
  if (i < 0) i = js.findIndex(j => j.controle === 'ia' && j.via !== 'api');
  if (i < 0) throw new ErroJogo(js.some(j => j.controle === 'ia')
    ? 'Nenhum jogador está marcado para jogar pelo conector (as IAs desta mesa jogam pela chave da API). Na preparação, escolha "IA pelo conector" em "Quem controla".'
    : 'Nenhum jogador está marcado como IA. Na preparação da mesa, escolha "IA pelo conector" em "Quem controla".');
  return i;
}
// Mesa de 3 ou 4 jogadores (no 1x1 "o oponente" basta; aqui é preciso dizer qual).
export const mesaGrande = (estado: Estado) => estado.jogadores.length > 2;
// Quem é o oponente, em palavras: "a pessoa" ou, se ele também é uma IA, "o oponente (outra IA)".
export const quemEOponente = (estado: Estado, ji: number) =>
  mesaGrande(estado) ? 'os outros jogadores' : estado.jogadores[oponenteDe(estado, ji)]?.controle === 'ia' ? 'o oponente (outra IA; uma pessoa media a partida)' : 'a pessoa';
// O próximo jogador que ainda está no jogo, em ordem de turno (os derrotados são pulados).
// No 1x1 é sempre o outro.
export function oponenteDe(estado: Estado, ji: number): number {
  const n = estado.jogadores.length;
  for (let k = 1; k < n; k++) { const i = (ji + k) % n; if (!derrotado(estado.jogadores[i])) return i; }
  return (ji + 1) % n;
}
// Quem este atacante ataca
export const defensorDe = (estado: Estado, inst: Inst): number =>
  (inst.atacaJ !== undefined && estado.jogadores[inst.atacaJ] ? inst.atacaJ : oponenteDe(estado, estado.vez));

// "eu", "oponente", "j3" (vaga) ou o nome de um jogador -> índice. "oponente" só serve quando há um só no jogo.
export function qualJogador(estado: Estado, ji: number, quem: string): number {
  const js = estado.jogadores, q = norm(quem);
  if (q === 'eu') return ji;
  const nomes = js.map((j, i) => `"j${i + 1}" (${j.nome}${i === ji ? ', você' : ''}${derrotado(j) ? ', derrotado' : ''})`).join(', ');
  if (q === 'oponente') {
    if (!mesaGrande(estado) || js.filter((j, i) => i !== ji && !derrotado(j)).length === 1) return oponenteDe(estado, ji);
    throw new ErroJogo(`Há mais de um oponente nesta mesa: diga qual jogador. Opções: ${nomes}.`);
  }
  const v = /^j([1-4])$/.exec(q);
  const i = v ? +v[1] - 1 : js.findIndex(j => norm(j.nome) === q);
  if (!js[i]) throw new ErroJogo(`Não achei o jogador "${quem}". Opções: ${nomes}.`);
  return i;
}

// Uma linha com o essencial da mesa, que acompanha o resultado de cada jogada
// (assim o Claude não precisa chamar ver_mesa a cada passo). `revisao` serve de `desde` em ver_mesa.
export function resumoMesa(m: Mesa, ji: number, revisao: number): string {
  const e = m.estado, eu = e.jogadores[ji], op = e.jogadores[oponenteDe(e, ji)];
  const outros = e.jogadores.filter((_, i) => i !== ji), grande = mesaGrande(e);
  const maoDe = (j: Jogador) => (j.maoOculta ? j.maoQtd : j.zonas.mao.length);
  const pilha = (e.pilha ?? []).map(p => nomeDe(m, p));
  return `T${e.turno} · vez de ${e.jogadores[e.vez]?.nome}${e.etapa ? ' · ' + nomeEtapa(e.etapa) : ''} · vida ${eu.nome} ${eu.vida} / ${grande ? outros.map(j => `${j.nome} ${j.vida}${derrotado(j) ? ' (derrotado)' : ''}`).join(' / ') : `${op.nome} ${op.vida}`}`
    + ` · sua mão ${eu.zonas.mao.length} · ${grande ? 'mãos: ' + outros.map(j => `${j.nome} ${maoDe(j)}`).join(', ') : `mão do oponente ${maoDe(op)}`} · pilha ${pilha.length ? pilha.join(', ') : 'vazia'} · revisão ${revisao}`
    + `\n[pendente] ${pendencias(m, ji)}\n[botões] ${BOTOES}`;
}

// Botões de chat que a IA deve pôr no fim de cada resposta (em clientes que criam botões).
export const BOTOES = 'ponha ao fim da sua resposta: Na pilha | Eu ataquei | Passo | Passo a vez | Sem resposta | Resolveu | Bloqueios feitos | Desfaz e responde';

// O que ainda falta fazer agora: acompanha todo resultado, para a IA não parar no meio da jogada.
export function pendencias(m: Mesa, ji: number): string {
  const e = m.estado;
  if (e.fase !== 'jogo') return 'a partida não está em jogo.';
  const p: string[] = [];
  const quem = quemEOponente(e, ji);
  const v = e.votacao;
  if (v && !votacaoTerminou(v) && quemPodeVotar(v).includes(ji)) p.push(`votação ${v.secreta ? 'secreta' : 'pública'} "${v.titulo}": vote agora com votar (opções: ${v.opcoes.join(', ')})`);
  else if (v && !votacaoTerminou(v) && v.ordem.includes(ji) && votosDados(v, ji) < votosDe(v, ji)) p.push(`votação "${v.titulo}": espere a sua vez de votar (agora vota ${e.jogadores[quemPodeVotar(v)[0]]?.nome})`);
  if (e.prioridade?.para === ji) p.push(`${mesaGrande(e) ? e.jogadores[e.prioridade.de].nome : quem} passou a vez e espera você: responda se quiser e chame passar_prioridade`);
  const pilha = e.pilha ?? [];
  if (pilha.length) p.push(`pilha com ${pilha.length} item(ns): responda ou resolva (resolver_pilha)`);
  const atacantes = e.jogadores[e.vez].zonas.campo.filter(x => x.atacando);
  // na mesa grande, o ataque a outro jogador não é pendência deste
  const atacando = atacantes.some(x => e.vez === ji || !mesaGrande(e) || defensorDe(e, x) === ji);
  if (atacando && e.vez !== ji && mesaGrande(e)) p.push(`${e.jogadores[e.vez].nome} atacou VOCÊ: declare seus bloqueios (bloquear); chame resolver_combate só depois que todos os atacados tiverem bloqueado`);
  else if (atacando) p.push(e.vez === ji ? 'atacantes declarados: leia os bloqueios (ver_mesa, combate) e chame resolver_combate' : `${quem} atacou: declare seus bloqueios (bloquear) e chame resolver_combate`);
  if (e.vez === ji && !e.prioridade) p.push(`é a sua vez (${nomeEtapa(e.etapa) ?? 'sem etapa'}): continue as jogadas e termine com passar_vez; gatilhos e dano são seus`);
  return p.length ? p.join('; ') + `. Só pare de chamar ferramentas se estiver esperando ${quem}.` : `nada. Aguarde ${quem} (a vez é ${mesaGrande(e) ? `de ${e.jogadores[e.vez].nome}` : 'do oponente'}).`;
}

export function criarAtor(estado: Estado, vaga?: number): Ator {
  const ji = indiceDaIA(estado, vaga);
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
  estado.seq = (estado.seq ?? 0) + 1;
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
// `para` (só com destino campo ou pilha): quem passa a controlar a carta; o dono não muda.
export function moverInterno(m: Mesa, lugar: Lugar, destino: Destino, alvo?: string, para?: number): string {
  const { estado } = m;
  const inst = lugar.inst;
  // a carta volta às zonas do DONO, mesmo que outro jogador a controle no campo; no campo fica com quem controla
  const donoReal = inst.donoOriginal ?? lugar.ji;
  const pega = para !== undefined && (destino === 'campo' || destino === 'pilha');
  const donoIdx = pega ? para : destino === 'campo' ? lugar.ji : donoReal;
  const jog = estado.jogadores[donoIdx];
  if (lugar.zona === 'pilha') estado.pilha!.splice(lugar.idx, 1);
  else estado.jogadores[lugar.ji].zonas[lugar.zona].splice(lugar.idx, 1);
  if (pega && para !== donoReal) inst.donoOriginal = donoReal;
  else if (pega || destino !== 'campo') delete inst.donoOriginal;
  if (destino !== 'campo') { delete inst.nota; delete inst.ptBase; delete inst.ptMod; }
  // a carta deixa de ser "item da pilha": tira os campos extras
  delete (inst as Partial<ItemPilha>).dono; delete (inst as Partial<ItemPilha>).alvo;
  delete inst.revelada; // ao mudar de zona a carta volta a ser oculta
  delete inst.atacando; delete inst.atacaJ; delete inst.bloqueia; // sair do campo tira a carta do combate
  for (const j of estado.jogadores) for (const y of j.zonas.campo) if (y.bloqueia === inst.uid) delete y.bloqueia;
  soltarAnexos(estado, inst); // sair do campo desfaz os anexos (da carta e dos que estavam nela)

  if (inst.ficha && destino !== 'campo') return `ficha ${inst.ficha.nome} saiu do jogo`;
  if (destino !== 'campo' && destino !== 'pilha') { inst.virada = false; inst.cont = {}; inst.verso = false; }
  // conjurar o comandante da zona de comando (para o campo ou para a pilha) aumenta o imposto
  if (lugar.zona === 'comando' && (destino === 'campo' || destino === 'pilha')) inst.imposto = (inst.imposto || 0) + 1;

  if (destino === 'pilha') {
    (estado.pilha ??= []).push({ ...inst, dono: donoIdx, ...(alvo ? { alvo } : {}) });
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
  const dica = ['cemiterio', 'exilio', 'mao', 'topo', 'fundo'].includes(destino) && inst.carta && jog.comandantes.includes(inst.carta)
    ? ' [é um comandante: se o dono quiser, mova para a zona de comando]' : '';
  return `${nomeDe(m, inst)} (${jog.nome}${pega && para !== donoReal ? `, carta de ${estado.jogadores[donoReal].nome}` : ''}) → ${rot}${extra}${dica}`;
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
    const f = faceFicha(inst)!;
    o.ficha = true;
    if (f.tipo) o.tipo = f.tipo;
    if (comTexto && f.texto) o.texto = f.texto;
    if (inst.ficha.verso) o.duasFaces = true;
  } else if (c) {
    if (c.custo) o.custo = c.custo;
    o.tipo = c.tipo;
    if (comTexto && c.texto) o.texto = c.texto;
  }
  const pt = ptEfetivo(m, inst);
  if (pt) o.pt = pt;
  if (inst.ptBase || inst.ptMod) o.ptManual = { ...(inst.ptBase ? { base: inst.ptBase } : {}), ...(inst.ptMod ? { modificador: inst.ptMod } : {}) };
  if (inst.nota) o.nota = inst.nota;
  if (inst.donoOriginal !== undefined) o.dono = m.estado.jogadores[inst.donoOriginal]?.nome;
  if (inst.virada) o.virada = true;
  if (inst.revelada) o.revelada = true;
  if (inst.atacando) { o.atacando = true; if (mesaGrande(m.estado)) o.ataca = m.estado.jogadores[defensorDe(m.estado, inst)].nome; }
  if (inst.bloqueia) { const b = achar(m.estado, inst.bloqueia); if (b) o.bloqueia = { uid: inst.bloqueia, nome: nomeDe(m, b.inst) }; }
  if (inst.verso) o.transformada = true;
  if (inst.anexa) { const h = achar(m.estado, inst.anexa); o.anexadaA = { uid: inst.anexa, nome: h ? nomeDe(m, h.inst) : '?' }; }
  const anexos = m.estado.jogadores.flatMap(j => j.zonas.campo).filter(x => x.anexa === inst.uid).map(x => ({ uid: x.uid, nome: nomeDe(m, x) }));
  if (anexos.length) o.anexos = anexos;
  const marc = Object.entries(inst.cont || {}).filter(([, v]) => v);
  if (marc.length) o.marcadores = Object.fromEntries(marc);
  const donoCmd = inst.donoOriginal !== undefined ? m.estado.jogadores[inst.donoOriginal] ?? jog : jog;
  if (!inst.ficha && inst.carta && donoCmd.comandantes.includes(inst.carta)) {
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

// Standard: 20 de vida, sem comandante. No 1x1 dele o primeiro mulligan não é grátis; no Commander e na mesa de 3 ou 4, é.
export const ehStandard = (e: Estado) => e.formato === 'standard';
const cartasParaOFundo = (e: Estado, jog: Jogador) => Math.max(0, (jog.mulligans || 0) - (ehStandard(e) && !mesaGrande(e) ? 0 : 1));

export function derrotado(jog: Jogador): string {
  if (jog.vida <= 0) return 'vida zerada';
  if (jog.veneno >= 10) return '10 marcadores de veneno';
  if (Object.values(jog.danoCmd || {}).some(v => v >= 21)) return '21 de dano de comandante';
  return '';
}

// A mesa como o jogador da IA pode vê-la: sem a mão e sem o grimório do adversário
// (só as quantidades) e sem a ordem do grimório dela mesma.
// Histórico em ordem cronológica, sem o horário do relógio.
const semHora = (log: string[]) => log.map(l => l.replace(/^\d\d:\d\d · /, '')).reverse();

// Tudo o que aconteceu depois da última jogada da IA (é o que a pessoa fez). Um recado
// da IA não conta como jogada, para não esconder o que veio antes dele.
function desdeUltimaJogada(estado: Estado, ji: number) {
  const marca = ' · ' + estado.jogadores[ji].nome + ' (conector): ';
  const i = estado.log.findIndex(l => l.includes(marca) && !l.includes(marca + 'disse: '));
  return semHora(i < 0 ? estado.log : estado.log.slice(0, i));
}

export function verHistorico(m: Mesa, quantidade: number) {
  return semHora(m.estado.log.slice(0, limitar(quantidade, 1, MAX_LOG)));
}

export function visaoParaIA(m: Mesa, ji: number, comTexto = false) {
  const { estado } = m;
  const oi = oponenteDe(estado, ji);
  // partes comuns aos dois lados da mesa (tudo que é público)
  const grande = mesaGrande(estado);
  const publico = (jog: Jogador) => ({
    ...(grande ? { vaga: `j${estado.jogadores.indexOf(jog) + 1}`, ...(derrotado(jog) ? { derrotado: derrotado(jog) } : {}) } : {}),
    nome: jog.nome, vida: jog.vida, veneno: jog.veneno,
    radiacao: jog.radiacao || 0, tentacoesDoAnel: jog.anel || 0, bencaoDaCidade: !!jog.bencao,
    monarca: estado.monarca === estado.jogadores.indexOf(jog),
    ...(ehStandard(estado) ? {} : { danoDeComandanteRecebido: danoCmdRecebido(m, jog) }),
    cartasNoGrimorio: jog.maoOculta ? Math.max(0, jog.zonas.grimorio.length - jog.maoQtd) : jog.zonas.grimorio.length,
    ...(ehStandard(estado) ? {} : { zonaDeComando: jog.zonas.comando.map(x => cartaParaIA(m, jog, x, comTexto)) }),
    campo: jog.zonas.campo.map(x => cartaParaIA(m, jog, x, comTexto)),
    cemiterio: jog.zonas.cemiterio.map(x => ({ uid: x.uid, nome: nomeDe(m, x) })),
    exilio: jog.zonas.exilio.map(x => ({ uid: x.uid, nome: nomeDe(m, x) }))
  });
  const eu = estado.jogadores[ji], op = estado.jogadores[oi];
  // de um oponente só se vê a quantidade de cartas na mão, mais as que ele revelou
  const deFora = (j: Jogador) => ({ ...publico(j), cartasNaMao: j.maoOculta ? j.maoQtd : j.zonas.mao.length,
    ...(j.zonas.mao.some(x => x.revelada) ? { maoRevelada: j.zonas.mao.filter(x => x.revelada).map(x => cartaParaIA(m, j, x, true)) } : {}) });
  // os outros, na ordem em que jogam depois deste
  const outros = estado.jogadores.map((_, k) => (ji + k) % estado.jogadores.length).slice(1);
  return {
    formato: ehStandard(estado) ? 'Standard: 20 de vida, sem comandante, zona de comando nem dano de comandante' : 'Commander',
    fase: estado.fase, turno: estado.turno, vezDe: estado.jogadores[estado.vez]?.nome, ehSuaVez: estado.vez === ji,
    etapa: estado.etapa ? { id: estado.etapa, nome: nomeEtapa(estado.etapa) } : null,
    ...(grande ? { jogadores: estado.jogadores.length, ordemDosTurnos: estado.jogadores.map(j => j.nome) } : {}),
    primeiroTurnoDeQuemComeca: !grande && estado.turno === 1 && estado.vez === 0,
    desdeSuaUltimaJogada: desdeUltimaJogada(estado, ji),
    pendente: pendencias(m, ji),
    ...(combate(m).length ? { combate: combate(m) } : {}),
    ...(estado.votacao ? { votacao: visaoVotacao(m, ji) } : {}),
    ...(estado.decisaoMao?.includes('pendente') ? { decisaoDaMao: { voce: estado.decisaoMao[ji], ...(grande ? { outros: Object.fromEntries(outros.map(i => [estado.jogadores[i].nome, estado.decisaoMao![i]])) } : { oponente: estado.decisaoMao[oi] }) } } : {}),
    ...(estado.prioridade ? { prioridade: estado.prioridade.para === ji
      ? `${estado.jogadores[estado.prioridade.de].nome} passou a vez e espera a sua resposta: jogue o que quiser (instantâneas) e depois chame passar_prioridade.`
      : grande ? `${estado.jogadores[estado.prioridade.de].nome} passou a vez; ${estado.jogadores[estado.prioridade.para].nome} está respondendo no fim do turno.`
      : 'Você passou a vez; aguardando a resposta do oponente.' } : {}),
    // a sua mão aparece; a do oponente é só uma quantidade
    voce: { ...publico(eu), mao: eu.zonas.mao.map(x => cartaParaIA(m, eu, x, comTexto)) },
    oponente: grande ? undefined : deFora(op),
    oponentes: grande ? outros.map(i => deFora(estado.jogadores[i])) : undefined,
    pilha: (estado.pilha ?? []).map(p => ({
      uid: p.uid, nome: nomeDe(m, p), dono: estado.jogadores[p.dono]?.nome, ...(p.donoOriginal !== undefined ? { cartaDe: estado.jogadores[p.donoOriginal]?.nome } : {}), ...(p.alvo ? { alvo: p.alvo } : {})
    }))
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

// No 1x1, quem começa não compra no primeiro turno (com 3 ou mais jogadores, compra). A mesa bloqueia a compra na etapa de compra desse turno;
// compras por efeito de carta (Jace, Rhystic Study...) passam com efeito=true.
export function comprar(m: Mesa, ator: Ator, quantidade: number, efeito = false) {
  const { estado } = m;
  const etapaDeCompra = !estado.etapa || ['desvirar', 'manutencao', 'compra'].includes(estado.etapa);
  if (!efeito && !mesaGrande(estado) && estado.turno === 1 && estado.vez === 0 && ator.ji === estado.vez && etapaDeCompra) {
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
export function jogarCarta(m: Mesa, ator: Ator, uid: string, destino: 'campo' | 'pilha' | 'cemiterio', alvo?: string, entraVirada = false) {
  const a = exigirCarta(m.estado, uid);
  // da mão, do comando e também do cemitério e do exílio (flashback, retrace, foretell, "pode ser jogada do exílio"...),
  // inclusive os de outro jogador, quando um efeito deixa jogar as cartas dele: quem joga controla, o dono não muda
  if (!(a.zona === 'cemiterio' || a.zona === 'exilio' || (a.ji === ator.ji && (a.zona === 'mao' || a.zona === 'comando')))) {
    throw new ErroJogo('jogar_carta serve para cartas da sua mão, da zona de comando e de qualquer cemitério ou exílio (o de outro jogador, só quando um efeito deixar). Para outras zonas, use mover_carta.');
  }
  const textoAlvo = destino === 'pilha' ? descreverAlvo(m, alvo) : undefined;
  const doComando = a.zona === 'comando';
  const alheia = a.ji !== ator.ji ? ` de ${m.estado.jogadores[a.ji].nome}` : '';
  const texto = moverInterno(m, a, destino, textoAlvo, ator.ji);
  const imposto = a.inst.imposto || 0;
  if (entraVirada && destino === 'campo') a.inst.virada = true; // "entra no campo virada"
  const deOnde = a.zona === 'cemiterio' ? ` (do cemitério${alheia})` : a.zona === 'exilio' ? ` (do exílio${alheia})` : '';
  registrar(m.estado, ator.autor, `jogou${deOnde} ${texto}${entraVirada && destino === 'campo' ? ' (entrou virada)' : ''}${textoAlvo ? ` — alvo: ${textoAlvo}` : ''}`);
  return `${nomeDe(m, a.inst)} foi para ${ZONAS[destino].toLowerCase()}${entraVirada && destino === 'campo' ? ' virada' : ''}${textoAlvo ? ` com alvo ${textoAlvo}` : ''}.` +
    (doComando ? ` Imposto de comandante pago agora: +${(imposto - 1) * 2}; na próxima vez será +${imposto * 2}.` : '') +
    (destino === 'pilha' ? ' Quando resolver, use mover_carta para levá-la ao campo ou ao cemitério' + (a.zona === 'cemiterio' ? ' (se for flashback, ao exílio)' : '') + '.' : '');
}

export function moverCarta(m: Mesa, ator: Ator, uid: string, destino: Destino) {
  const a = exigirCarta(m.estado, uid);
  const dono = m.estado.jogadores[a.inst.donoOriginal ?? a.ji];
  const ehComandante = !!a.inst.carta && !a.inst.ficha && dono.comandantes.includes(a.inst.carta);
  // de outro jogador: só as zonas que todos veem; mão e grimório são ocultos, e o comando é dele
  if (a.ji !== ator.ji && !['campo', 'pilha', 'cemiterio', 'exilio'].includes(a.zona)) {
    throw new ErroJogo('Das cartas de outro jogador, você só pode mover as que estão no campo, na pilha, no cemitério ou no exílio.');
  }
  if (destino === 'comando' && !ehComandante) throw new ErroJogo('Só o comandante vai para a zona de comando.');
  if (a.zona === destino) throw new ErroJogo('A carta já está nessa zona.');
  const texto = moverInterno(m, a, destino);
  registrar(m.estado, ator.autor, texto);
  return `${texto}.` + (a.ji !== ator.ji && destino === 'campo' ? ` Está na mesa de ${m.estado.jogadores[a.ji].nome}; se o efeito dá o controle a você, use enviar_para_mesa com para="eu".` : '') + (a.zona === 'comando' && destino === 'campo' ? ` Na próxima vez, o imposto será +${(a.inst.imposto || 0) * 2}.` : '');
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

/* ----- Combate ----- */

// Atacantes declarados (de quem está na vez) e quem bloqueia cada um.
export function combate(m: Mesa) {
  const { estado } = m;
  const todos = estado.jogadores.flatMap(j => j.zonas.campo);
  return estado.jogadores[estado.vez].zonas.campo.filter(x => x.atacando).map(x => ({
    atacante: { uid: x.uid, nome: nomeDe(m, x), ...(ptEfetivo(m, x) ? { pt: ptEfetivo(m, x) } : {}) },
    ...(mesaGrande(estado) ? { ataca: estado.jogadores[defensorDe(estado, x)].nome } : {}),
    bloqueadaPor: todos.filter(y => y.bloqueia === x.uid).map(y => ({ uid: y.uid, nome: nomeDe(m, y), ...(ptEfetivo(m, y) ? { pt: ptEfetivo(m, y) } : {}) }))
  }));
}

export function limparCombate(estado: Estado) {
  for (const j of estado.jogadores) for (const x of j.zonas.campo) { delete x.atacando; delete x.atacaJ; delete x.bloqueia; }
}

// Declara atacantes (vira as cartas, a menos que virar=false) e leva o turno à etapa de combate.
// `quem` é o jogador atacado; para dividir o ataque, chame uma vez para cada jogador.
export function atacar(m: Mesa, ator: Ator, uids: string[], virarCartas = true, quem = 'oponente') {
  const { estado } = m;
  if (estado.vez !== ator.ji) throw new ErroJogo('Só dá para atacar na sua vez.');
  const di = qualJogador(estado, ator.ji, quem), def = estado.jogadores[di], grande = mesaGrande(estado);
  if (di === ator.ji) throw new ErroJogo('Você não pode atacar a si mesmo.');
  if (grande && derrotado(def)) throw new ErroJogo(`${def.nome} já está fora do jogo.`);
  const alvos = uids.map(u => {
    const a = exigirNoCampo(m, u);
    if (a.ji !== ator.ji) throw new ErroJogo(`${nomeDe(m, a.inst)} não é sua: só dá para atacar com as suas permanentes.`);
    return a;
  });
  alvos.forEach(a => { a.inst.atacando = true; a.inst.atacaJ = di; if (virarCartas) a.inst.virada = true; });
  if (ETAPAS.findIndex(e => e[0] === estado.etapa) < ETAPAS.findIndex(e => e[0] === 'combate')) estado.etapa = 'combate';
  registrar(estado, ator.autor, `ataca ${grande ? def.nome + ' ' : ''}com ${alvos.map(a => nomeDe(m, a.inst)).join(', ')}${virarCartas ? '' : ' (sem virar)'}`);
  return `Atacando ${grande ? def.nome + ' ' : ''}com: ${alvos.map(a => nomeDe(m, a.inst)).join(', ')}. ${grande ? 'Quem foi atacado' : 'A pessoa'} escolhe os bloqueios; leia ver_mesa (combate) e pergunte só se faltar algo.`;
}

// Diz qual atacante esta permanente bloqueia (sem atacante_uid, deixa de bloquear).
export function bloquear(m: Mesa, ator: Ator, bloqueadorUid: string, atacanteUid?: string) {
  const b = exigirNoCampo(m, bloqueadorUid);
  if (b.ji !== ator.ji) throw new ErroJogo(`${nomeDe(m, b.inst)} não é sua: só dá para bloquear com as suas permanentes.`);
  if (!atacanteUid) {
    delete b.inst.bloqueia;
    registrar(m.estado, ator.autor, `${nomeDe(m, b.inst)} não bloqueia`);
    return `${nomeDe(m, b.inst)} não bloqueia mais.`;
  }
  const at = exigirNoCampo(m, atacanteUid);
  if (!at.inst.atacando || at.ji === ator.ji) throw new ErroJogo(`${nomeDe(m, at.inst)} não está atacando você agora. Veja os atacantes em ver_mesa (combate).`);
  const di = defensorDe(m.estado, at.inst);
  if (mesaGrande(m.estado) && di !== ator.ji) throw new ErroJogo(`${nomeDe(m, at.inst)} está atacando ${m.estado.jogadores[di].nome}, não você: só quem é atacado bloqueia.`);
  b.inst.bloqueia = at.inst.uid;
  registrar(m.estado, ator.autor, `${nomeDe(m, b.inst)} bloqueia ${nomeDe(m, at.inst)}`);
  return `${nomeDe(m, b.inst)} bloqueia ${nomeDe(m, at.inst)}.`;
}

export function desvirarTudo(m: Mesa, ator: Ator) {
  const jog = m.estado.jogadores[ator.ji];
  const n = jog.zonas.campo.filter(x => x.virada).length;
  jog.zonas.campo.forEach(x => { x.virada = false; });
  registrar(m.estado, ator.autor, 'desvirou tudo');
  return `Suas permanentes foram desviradas (${n} estavam viradas).`;
}

export function ajustarVida(m: Mesa, ator: Ator, quem: string, delta: number, motivo?: string) {
  const alvo = m.estado.jogadores[qualJogador(m.estado, ator.ji, quem)];
  const d = Math.trunc(Number(delta)) || 0;
  if (!d) throw new ErroJogo('delta precisa ser um número inteiro diferente de zero.');
  alvo.vida += d;
  registrar(m.estado, ator.autor, `${alvo.nome}: vida ${d > 0 ? '+' : ''}${d} (agora ${alvo.vida})${motivo ? ` — ${String(motivo).slice(0, 120)}` : ''}`);
  const der = derrotado(alvo);
  return `${alvo.nome}: vida ${d > 0 ? '+' : ''}${d}, agora ${alvo.vida}.` + (der ? ` ATENÇÃO: ${alvo.nome} está derrotado (${der}).` : '');
}

export function ajustarVeneno(m: Mesa, ator: Ator, quem: string, delta: number) {
  const alvo = m.estado.jogadores[qualJogador(m.estado, ator.ji, quem)];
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

// Passa uma permanente do campo de um jogador para o campo do outro (Donate, Control Magic...), ou põe no campo
// de alguém uma carta de um cemitério ou exílio, de qualquer dono (Reanimate, Beacon of Unrest...).
// Marcadores, virada e anexos vão junto. Só o controle muda: se morrer ou for exilada, vai às zonas do dono.
export function enviarParaMesa(m: Mesa, ator: Ator, uid: string, para: string) {
  const a = exigirCarta(m.estado, uid);
  if (!['campo', 'cemiterio', 'exilio'].includes(a.zona)) throw new ErroJogo('Essa carta não está no campo, num cemitério nem num exílio.');
  const destino = qualJogador(m.estado, ator.ji, para);
  if (a.zona !== 'campo') {
    const deOnde = `do ${ZONAS[a.zona].toLowerCase()} de ${m.estado.jogadores[a.ji].nome}`;
    const texto = moverInterno(m, a, 'campo', undefined, destino);
    registrar(m.estado, ator.autor, `${texto} (${deOnde})`);
    return `${texto}, vinda ${deOnde}.`;
  }
  if (a.ji === destino) throw new ErroJogo(`${nomeDe(m, a.inst)} já está na mesa de ${m.estado.jogadores[destino].nome}.`);
  m.estado.jogadores[a.ji].zonas.campo.splice(a.idx, 1);
  m.estado.jogadores[destino].zonas.campo.push(a.inst);
  // muda só o CONTROLADOR: a carta lembra quem é o dono e volta às zonas dele quando sair do campo
  const dono = a.inst.donoOriginal ?? a.ji;
  if (destino === dono) delete a.inst.donoOriginal; else a.inst.donoOriginal = dono;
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

// "Mill X cartas": as X do topo do grimório vão para o cemitério (ou o exílio), de cima para baixo.
export function triturar(m: Mesa, ator: Ator, quantidade: number, destino: 'cemiterio' | 'exilio' = 'cemiterio') {
  const jog = m.estado.jogadores[ator.ji];
  if (jog.maoOculta) throw new ErroJogo('Este jogador tem mão oculta; mova as cartas à mão.');
  const n = limitar(quantidade, 1, 50);
  const topo = jog.zonas.grimorio.slice(0, n);
  topo.forEach(x => moverInterno(m, achar(m.estado, x.uid)!, destino));
  const nomes = topo.map(x => nomeDe(m, x));
  registrar(m.estado, ator.autor, `triturou ${topo.length} carta(s) para ${ZONAS[destino].toLowerCase()}: ${nomes.join(', ') || '(grimório vazio)'}`);
  return { trituradas: topo.map(x => ({ uid: x.uid, nome: nomeDe(m, x), tipo: cartaDe(m, x)?.tipo || x.ficha?.tipo || '' })),
    ...(topo.length < n ? { aviso: `O grimório acabou: só ${topo.length} de ${n} carta(s).` } : {}) };
}

// "Revele as X cartas do topo; coloque Y na mão": revela (todos veem, vai ao histórico) sem mover.
// `escolhidas` (uids entre as reveladas) já vão para `destino_escolhidas`; o resto vai para `destino_resto`
// (fundo = ordem aleatória). Sem escolhidas, só revela: depois use mover_carta.
export function revelarTopo(m: Mesa, ator: Ator, quantidade: number, escolhidas: string[] = [], destinoEscolhidas: Destino = 'mao', destinoResto?: Destino) {
  const jog = m.estado.jogadores[ator.ji];
  if (jog.maoOculta) throw new ErroJogo('Este jogador tem mão oculta; revele cartas à mão.');
  const n = limitar(quantidade, 1, 30);
  const reveladas = jog.zonas.grimorio.slice(0, n);
  const nomesR = reveladas.map(x => nomeDe(m, x)).join(', ') || '(grimório vazio)';
  const uids = new Set(reveladas.map(x => x.uid));
  for (const u of escolhidas) if (!uids.has(u)) throw new ErroJogo(`A carta ${u} não está entre as ${n} reveladas do topo.`);
  const esc = reveladas.filter(x => escolhidas.includes(x.uid));
  const resto = reveladas.filter(x => !esc.includes(x));
  registrar(m.estado, ator.autor, `revelou ${reveladas.length} carta(s) do topo: ${nomesR}` + (esc.length ? ` — pegou ${esc.map(x => nomeDe(m, x)).join(', ')} (${destinoEscolhidas})` : ''));
  if (esc.length) esc.forEach(x => moverInterno(m, achar(m.estado, x.uid)!, destinoEscolhidas));
  if (destinoResto) {
    if (destinoResto === 'fundo') embaralhar(resto);
    resto.forEach(x => moverInterno(m, achar(m.estado, x.uid)!, destinoResto));
  }
  const d = (arr: Inst[]) => arr.map(x => ({ uid: x.uid, nome: nomeDe(m, x), tipo: cartaDe(m, x)?.tipo || x.ficha?.tipo || '' }));
  return { reveladas: d(reveladas),
    ...(esc.length ? { escolhidas: d(esc) } : {}),
    ...(!esc.length && !destinoResto ? { aviso: 'As cartas reveladas continuam no topo do grimório. Leve cada uma ao destino certo com mover_carta (e o resto, ao fundo/cemitério).' } : {}),
    ...(reveladas.length < n ? { aviso: `O grimório só tinha ${reveladas.length} carta(s).` } : {}) };
}

export const STATUS = ['radiacao', 'anel', 'bencao_cidade', 'monarca'] as const;
export type Status = typeof STATUS[number];

// Radiação e tentações do Anel usam delta; bênção da cidade e monarca usam ativo (true/false).
// O monarca é um só: tornar alguém monarca tira de quem era.
export function ajustarStatus(m: Mesa, ator: Ator, quem: string, status: Status, delta?: number, ativo?: boolean) {
  const ji = qualJogador(m.estado, ator.ji, quem);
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
export function danoComandante(m: Mesa, ator: Ator, comandanteUid: string, quem: string, quantidade: number) {
  const a = exigirCarta(m.estado, comandanteUid);
  const donoIdx = a.inst.donoOriginal ?? a.ji; // comandante roubado continua sendo do dono original
  const dono = m.estado.jogadores[donoIdx];
  if (a.inst.ficha || !a.inst.carta || !dono.comandantes.includes(a.inst.carta)) throw new ErroJogo('Esse uid não é de um comandante.');
  const alvoIdx = qualJogador(m.estado, ator.ji, quem);
  if (alvoIdx === donoIdx) throw new ErroJogo('O dano de comandante é contado em quem o recebe, vindo do comandante do outro jogador.');
  const alvo = m.estado.jogadores[alvoIdx];
  const q = limitar(quantidade, 1, 999);
  const k = `${donoIdx}:${a.inst.carta}`;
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
    if (!pt || !dados.pt || pt === dados.pt) { ficha.img = dados.img; ficha.imgP = dados.imgP; ficha.link = dados.link; if (dados.verso) ficha.verso = dados.verso; }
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
  const duas = a.inst.ficha ? !!a.inst.ficha.verso : !!(a.inst.carta && m.cartas[a.inst.carta]?.imgVerso);
  if (!duas) throw new ErroJogo(`${nomeDe(m, a.inst)} não é uma carta de duas faces.`);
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
  if (m.estado.decisaoMao?.[ator.ji] === 'ficou') throw new ErroJogo('Você já decidiu ficar com a sua mão: não dá mais para fazer mulligan.');
  jog.mulligans = (jog.mulligans || 0) + 1;
  jog.zonas.grimorio.push(...jog.zonas.mao); jog.zonas.mao = [];
  embaralhar(jog.zonas.grimorio);
  const r = comprar(m, ator, 7);
  const fundo = cartasParaOFundo(m.estado, jog);
  registrar(m.estado, ator.autor, `fez mulligan (${jog.mulligans}º)`);
  return { ...r, mulligans: jog.mulligans, cartasParaOFundo: fundo,
    lembrete: fundo ? `Mande ${fundo} carta(s) da mão para o fundo do grimório com mover_carta (destino "fundo"), depois chame ficar_com_a_mao.` : 'Primeiro mulligan é grátis: nenhuma carta vai para o fundo. Decida: mulligan de novo ou ficar_com_a_mao.' };
}

// Fecha a etapa de mulligan do jogador: ele mantém a mão atual.
export function ficarComAMao(m: Mesa, ator: Ator) {
  const e = m.estado, jog = e.jogadores[ator.ji];
  if (e.decisaoMao) {
    if (e.decisaoMao[ator.ji] === 'ficou') throw new ErroJogo('Você já decidiu ficar com a sua mão.');
    e.decisaoMao[ator.ji] = 'ficou';
  }
  const fundo = cartasParaOFundo(e, jog);
  registrar(e, ator.autor, `ficou com a mão${jog.mulligans ? ` (após ${jog.mulligans} mulligan(s))` : ''}`);
  const faltam = (e.decisaoMao || []).map((d, i) => (d === 'pendente' ? e.jogadores[i].nome : '')).filter(Boolean);
  return `Você ficou com a mão${fundo ? ` (confira que mandou ${fundo} carta(s) ao fundo)` : ''}.` + (faltam.length ? ` Ainda decidindo: ${faltam.join(', ')}.` : ' Todos decidiram: a partida pode começar.');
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
  if (id !== 'combate') limparCombate(estado);
  registrar(estado, ator.autor, `etapa: ${nomeEtapa(id)}`);
  return `Etapa atual: ${nomeEtapa(id)}.`;
}

// Passa a vez para o próximo jogador (só quem está na vez pode passar)
// Troca a vez de verdade: o próximo jogador começa o turno na etapa de desvirar.
// `turno` conta os turnos de cada jogador (T1 de quem começa, T2 do outro, T3...).
function trocarVez(estado: Estado, autor: string) {
  limparCombate(estado);
  estado.vez = oponenteDe(estado, estado.vez); // pula quem já foi derrotado
  estado.turno++;
  estado.etapa = 'desvirar';
  estado.prioridade = null;
  registrar(estado, autor, 'passou a vez');
}

export function passarVez(m: Mesa, ator: Ator) {
  const { estado } = m;
  if (estado.vez !== ator.ji) throw new ErroJogo('Não é a sua vez, então você não pode passá-la.');
  if (estado.prioridade) throw new ErroJogo('A vez já foi passada e a pessoa está respondendo no fim do turno; aguarde ela terminar.');
  trocarVez(estado, ator.autor);
  return `Vez passada. Agora é a vez de ${estado.jogadores[estado.vez].nome} (turno ${estado.turno}, etapa de desvirar).`;
}

// A pessoa passou a vez, mas o turno só muda quando quem pode responder (um ou mais, em fila) abre mão da prioridade no fim do turno.
export function passarPrioridade(m: Mesa, ator: Ator) {
  const { estado } = m;
  const p = estado.prioridade;
  if (!p) throw new ErroJogo('Ninguém está esperando a sua prioridade agora.');
  if (p.para !== ator.ji) throw new ErroJogo('Quem precisa responder é o outro jogador.');
  const fila = (p.fila ?? []).filter(i => estado.jogadores[i] && !derrotado(estado.jogadores[i]));
  if (fila.length) { // mais alguém pode responder antes de a vez mudar
    const [para, ...resto] = fila;
    estado.prioridade = { de: p.de, para, ...(resto.length ? { fila: resto } : {}) };
    registrar(estado, ator.autor, 'não responde no fim do turno');
    return `Sem respostas suas. Agora ${estado.jogadores[para].nome} pode responder, e depois a vez passa.`;
  }
  estado.vez = p.de; // garante que a troca parte de quem passou
  trocarVez(estado, ator.autor);
  return `Sem respostas: a vez passou. Agora é a vez de ${estado.jogadores[estado.vez].nome} (turno ${estado.turno}, etapa de desvirar).`;
}

// Tira da pilha a mágica (a do topo, se não disser qual): permanentes vão ao campo, o resto ao cemitério do dono.
export function resolverPilha(m: Mesa, ator: Ator, uid?: string, destino?: 'campo' | 'cemiterio' | 'exilio' | 'mao') {
  const pilha = m.estado.pilha ?? [];
  if (!pilha.length) throw new ErroJogo('A pilha está vazia.');
  const item = uid ? pilha.find(x => x.uid === uid) : pilha[pilha.length - 1];
  if (!item) throw new ErroJogo(`A carta ${uid} não está na pilha.`);
  const a = exigirCarta(m.estado, item.uid);
  const tipo = cartaDe(m, a.inst)?.tipo || '';
  const permanente = /creature|artifact|enchantment|land|planeswalker|battle/i.test(tipo) && !/instant|sorcery/i.test(tipo);
  const dest = destino ?? (permanente ? 'campo' : 'cemiterio');
  const texto = moverInterno(m, a, dest);
  registrar(m.estado, ator.autor, `resolveu ${texto}`);
  return `${texto}. Resolvida.` + (dest === 'campo' && /aura/i.test(tipo) ? ' É uma aura: use anexar para ligá-la ao alvo.' : '');
}

// Nota livre numa permanente (escolhas feitas ao entrar: "Mardu", "Elfo", "Nome escolhido: Sol Ring").
export function anotar(m: Mesa, ator: Ator, uid: string, texto: string) {
  const a = exigirNoCampo(m, uid);
  const t = String(texto ?? '').trim().slice(0, 120);
  if (t) a.inst.nota = t; else delete a.inst.nota;
  registrar(m.estado, ator.autor, t ? `${nomeDe(m, a.inst)}: nota "${t}"` : `${nomeDe(m, a.inst)}: nota apagada`);
  return t ? `Nota em ${nomeDe(m, a.inst)}: ${t}` : `Nota de ${nomeDe(m, a.inst)} apagada.`;
}

// P/R manual: `base` substitui o P/R impresso (fichas X/X, */*); `modificador` ("+2/+2") soma por cima, junto com
// os marcadores +1/+1. Texto vazio apaga. O P/R que a mesa mostra é base + marcadores + modificador.
export function definirPT(m: Mesa, ator: Ator, uid: string, base?: string, modificador?: string) {
  const a = exigirNoCampo(m, uid);
  if (base === undefined && modificador === undefined) throw new ErroJogo('Informe base e/ou modificador.');
  if (base !== undefined) {
    const b = String(base).replace(/\s/g, '').slice(0, 10);
    if (b && !/^[^/]+\/[^/]+$/.test(b)) throw new ErroJogo('base deve ter o formato "3/3" (ou "*/*").');
    if (b) a.inst.ptBase = b; else delete a.inst.ptBase;
  }
  if (modificador !== undefined) {
    const md = String(modificador).replace(/\s/g, '');
    if (md && !parPR(md)) throw new ErroJogo('modificador deve ter o formato "+2/+2" ou "-1/-1".');
    if (md) a.inst.ptMod = md; else delete a.inst.ptMod;
  }
  const pt = ptEfetivo(m, a.inst);
  registrar(m.estado, ator.autor, `${nomeDe(m, a.inst)}: P/R ${pt || 'sem valor'}`);
  return `${nomeDe(m, a.inst)} agora está com P/R ${pt || '(sem valor)'}.`;
}

/* ---------- Votação ---------- */
// Estas regras são as mesmas da mesa (mesa-commander.html): mudou aqui, mude lá.
export const votosDe = (v: Votacao, ji: number) => 1 + (v.extras?.[ji] ?? 0);
export const votosDados = (v: Votacao, ji: number) => v.votos.filter(x => x.ji === ji).length;
export const votacaoTerminou = (v: Votacao) => v.ordem.every(i => votosDados(v, i) >= votosDe(v, i));
// Na pública, só um vota por vez (o primeiro da ordem que ainda tem voto); na secreta, todos que ainda têm.
export const quemPodeVotar = (v: Votacao) => {
  const faltam = v.ordem.filter(i => votosDados(v, i) < votosDe(v, i));
  return v.secreta ? faltam : faltam.slice(0, 1);
};
export const contagemVotos = (v: Votacao) => v.opcoes.map((o, k) => ({ opcao: o, votos: v.votos.filter(x => x.opcao === k).length }));
export function vencedoras(v: Votacao) {
  const c = contagemVotos(v), max = Math.max(...c.map(x => x.votos));
  return max > 0 ? c.filter(x => x.votos === max).map(x => x.opcao) : [];
}
const textoContagem = (v: Votacao) => contagemVotos(v).map(x => `${x.opcao} ${x.votos}`).join(', ');
const textoVotos = (e: Estado, v: Votacao) => v.votos.map(x => `${e.jogadores[x.ji]?.nome}: ${v.opcoes[x.opcao]}`).join('; ');
export function textoResultado(e: Estado, v: Votacao) {
  const venc = vencedoras(v);
  return `${textoContagem(v)}${venc.length > 1 ? ` (empate: ${venc.join(', ')})` : venc.length ? ` (mais votada: ${venc[0]})` : ''}`;
}
const MAX_OPCOES = 12;

export function iniciarVotacao(m: Mesa, ator: Ator, titulo: string, opcoes: string[], secreta = false, extras: Array<{ quem: string; quantidade: number }> = []) {
  const { estado } = m;
  if (estado.votacao && !votacaoTerminou(estado.votacao)) throw new ErroJogo(`Já há uma votação aberta (${estado.votacao.titulo}). Espere terminar ou peça para a pessoa cancelá-la na mesa.`);
  const t = String(titulo ?? '').trim().slice(0, 80);
  if (!t) throw new ErroJogo('Diga o que está sendo votado (o nome da carta ou do efeito).');
  const ops = [...new Set(opcoes.map(o => String(o ?? '').trim().slice(0, 60)).filter(Boolean))];
  if (ops.length < 2 || ops.length > MAX_OPCOES) throw new ErroJogo(`A votação precisa de 2 a ${MAX_OPCOES} opções diferentes.`);
  const n = estado.jogadores.length;
  const ordem = estado.jogadores.map((_, k) => (ator.ji + k) % n).filter(i => !derrotado(estado.jogadores[i]));
  const ext: Record<string, number> = {};
  for (const x of extras) {
    const i = qualJogador(estado, ator.ji, x.quem);
    const q = limitar(x.quantidade, 0, 10);
    if (q) ext[i] = (ext[i] ?? 0) + q;
  }
  estado.votacao = { id: novoUid(), titulo: t, opcoes: ops, secreta: !!secreta, de: ator.ji, ordem, votos: [], ...(Object.keys(ext).length ? { extras: ext } : {}) };
  const quem = Object.entries(ext).map(([i, q]) => `${estado.jogadores[+i].nome} +${q}`).join(', ');
  registrar(estado, ator.autor, `pediu votação ${secreta ? 'secreta' : 'pública'}: ${t} — opções: ${ops.join(', ')}${quem ? ` (votos a mais: ${quem})` : ''}`);
  const v = estado.votacao;
  return `Votação ${secreta ? 'secreta' : 'pública'} aberta: ${t}. Votam, ${secreta ? 'em qualquer ordem' : 'nesta ordem'}: ${ordem.map(i => `${estado.jogadores[i].nome}${votosDe(v, i) > 1 ? ` (${votosDe(v, i)} votos)` : ''}`).join(', ')}.`
    + (quemPodeVotar(v).includes(ator.ji) ? ' Comece votando com votar.' : '');
}

// Aceita o número da opção (1, 2...) ou o texto (sem diferenciar maiúsculas e acentos; um trecho que só caiba numa).
function acharOpcao(v: Votacao, texto: string): number {
  const q = norm(String(texto ?? '').trim());
  const lista = v.opcoes.map((o, k) => `${k + 1}. ${o}`).join('; ');
  if (/^\d+$/.test(q) && v.opcoes[+q - 1] !== undefined && !v.opcoes.some(o => norm(o) === q)) return +q - 1;
  const exata = v.opcoes.findIndex(o => norm(o) === q);
  if (exata >= 0) return exata;
  const parecidas = v.opcoes.map((o, k) => (q && norm(o).includes(q) ? k : -1)).filter(k => k >= 0);
  if (parecidas.length === 1) return parecidas[0];
  throw new ErroJogo(`Opção "${texto}" não encontrada. Opções: ${lista}.`);
}

export function votar(m: Mesa, ator: Ator, opcao: string) {
  const { estado } = m, v = estado.votacao;
  if (!v || votacaoTerminou(v)) throw new ErroJogo('Não há votação aberta.');
  const eu = estado.jogadores[ator.ji].nome;
  if (!v.ordem.includes(ator.ji)) throw new ErroJogo(`${eu} não participa desta votação.`);
  if (votosDados(v, ator.ji) >= votosDe(v, ator.ji)) throw new ErroJogo('Você já deu todos os seus votos nesta votação.');
  const podem = quemPodeVotar(v);
  if (!podem.includes(ator.ji)) throw new ErroJogo(`Ainda não é a sua vez de votar: a votação é pública e agora vota ${estado.jogadores[podem[0]].nome}.`);
  const k = acharOpcao(v, opcao);
  v.votos.push({ ji: ator.ji, opcao: k });
  registrar(estado, ator.autor, v.secreta ? `votou (votação secreta: ${v.titulo})` : `votou em ${v.opcoes[k]} (${v.titulo})`);
  const resta = votosDe(v, ator.ji) - votosDados(v, ator.ji);
  if (votacaoTerminou(v)) {
    registrar(estado, 'Votação', `resultado de ${v.titulo}: ${textoResultado(estado, v)}${v.secreta ? ` — votos revelados: ${textoVotos(estado, v)}` : ''}`);
    return `Voto registrado (${v.opcoes[k]}). A votação terminou: ${textoResultado(estado, v)}.${v.secreta ? ` Votos: ${textoVotos(estado, v)}.` : ''} Quem pediu a votação (${estado.jogadores[v.de].nome}) aplica o efeito da carta conforme o resultado.`;
  }
  const prox = quemPodeVotar(v);
  return `Voto registrado (${v.opcoes[k]}).${resta ? ` Você ainda tem ${resta} voto(s): chame votar de novo.` : ''}` + (v.secreta ? ` Faltam votar: ${prox.map(i => estado.jogadores[i].nome).join(', ')}.` : resta ? '' : ` Agora vota ${estado.jogadores[prox[0]].nome}.`);
}

// O que um jogador enxerga da votação: na secreta, os votos dos outros só depois do fim.
export function visaoVotacao(m: Mesa, ji: number) {
  const { estado } = m, v = estado.votacao;
  if (!v) return undefined;
  const nome = (i: number) => estado.jogadores[i]?.nome;
  const fim = votacaoTerminou(v), podem = quemPodeVotar(v);
  const mostrar = !v.secreta || fim;
  return {
    titulo: v.titulo, tipo: v.secreta ? 'secreta' : 'pública', pediu: nome(v.de),
    opcoes: v.opcoes, ordem: v.ordem.map(i => `${nome(i)}${votosDe(v, i) > 1 ? ` (${votosDe(v, i)} votos)` : ''}`),
    votos: mostrar ? v.votos.map(x => ({ jogador: nome(x.ji), opcao: v.opcoes[x.opcao] }))
      : v.votos.map(x => (x.ji === ji ? { jogador: nome(x.ji), opcao: v.opcoes[x.opcao] } : { jogador: nome(x.ji), opcao: '(secreto)' })),
    ...(fim ? { terminou: true, resultado: contagemVotos(v), maisVotadas: vencedoras(v) }
      : { faltam: v.ordem.filter(i => votosDados(v, i) < votosDe(v, i)).map(nome), suaVezDeVotar: podem.includes(ji),
          ...(v.ordem.includes(ji) ? { seusVotosRestantes: votosDe(v, ji) - votosDados(v, ji) } : {}) })
  };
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
  if (x.formato !== undefined && x.formato !== 'standard') return 'formato inválido';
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
  if (x.decisaoMao !== undefined && !Array.isArray(x.decisaoMao)) return 'decisaoMao inválida';
  if (x.votacao) {
    const v = x.votacao;
    if (typeof v.titulo !== 'string' || !Array.isArray(v.opcoes) || !Array.isArray(v.ordem) || !Array.isArray(v.votos)
      || v.opcoes.some(o => typeof o !== 'string') || v.ordem.some(i => !x.jogadores![i])
      || v.votos.some(y => !y || !x.jogadores![y.ji] || v.opcoes[y.opcao] === undefined)) return 'votacao inválida';
  }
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

