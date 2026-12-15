// Gatilhos das cartas: a mesa NÃO resolve habilidades desencadeadas, mas lê o texto das
// permanentes, acha as linhas "Quando / Sempre que / No início de..." e LEMBRA a IA, junto
// com o resultado de cada jogada, de quais delas podem ter disparado ("entrou um terreno" →
// Landfall do Rampaging Baloths). A IA decide se vale e resolve com as ferramentas.
// É uma leitura por padrões do texto em inglês do Scryfall: pode errar para mais (lembra de
// um gatilho que não se aplica) ou para menos; por isso é lembrete, não regra.

import { achar, faceFicha, nomeDe, nomeEtapa } from './logica';
import type { Inst, Mesa } from './tipos';

export type Tag = string; // 'entra' 'sai' 'morre' 'ataca' 'bloqueia' 'bloqueada' 'dano' 'conjura' 'compra' 'inicio:<etapa>' 'outro'

const NOME_TAG: Record<string, string> = {
  entra: 'entra no campo', sai: 'sai do campo', morre: 'morre', ataca: 'ataca', bloqueia: 'bloqueia', bloqueada: 'fica bloqueada',
  dano: 'dano', conjura: 'uma mágica é conjurada', compra: 'compra de carta', outro: 'outra condição',
  'inicio:desvirar': 'início do turno (desvirar)', 'inicio:manutencao': 'início da manutenção', 'inicio:compra': 'início da compra',
  'inicio:principal1': 'início da fase principal 1', 'inicio:combate': 'início do combate', 'inicio:principal2': 'início da fase principal 2',
  'inicio:fim': 'início do final do turno'
};
export const nomeTag = (t: string) => NOME_TAG[t] ?? t;

const TIPOS = ['land', 'creature', 'artifact', 'enchantment', 'planeswalker', 'instant', 'sorcery', 'token'];

export interface LinhaGatilho {
  texto: string; // a linha do oracle, sem o texto de lembrete
  tags: Tag[];
  proprio: boolean; // fala da própria carta ("When Rampaging Baloths enters")
  escopo: 'seu' | 'oponente' | 'qualquer';
  citados: string[]; // tipos citados na condição (land, creature...)
  negados: string[]; // "noncreature", "nonland"...
}

export const textoDe = (m: Mesa, inst: Inst): string =>
  inst.ficha ? (faceFicha(inst)?.texto || '') : (inst.carta ? m.cartas[inst.carta]?.texto || '' : '');
const tipoDe = (m: Mesa, inst: Inst): string =>
  inst.ficha ? (faceFicha(inst)?.tipo || 'Token') : (inst.carta ? m.cartas[inst.carta]?.tipo || '' : '');

// Lê o texto e devolve as linhas que são habilidades desencadeadas.
export function linhasDeGatilho(texto: string, nome: string): LinhaGatilho[] {
  const saida: LinhaGatilho[] = [];
  const n1 = nome.toLowerCase(), n2 = nome.split(/,| \/\/ /)[0].toLowerCase();
  for (const bruta of String(texto || '').split('\n')) {
    let linha = bruta.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    linha = linha.replace(/^[^—]{1,32} — (?=(when|whenever|at the beginning)\b)/i, ''); // "Landfall — Whenever..."
    if (!/^(when|whenever|at the beginning of)\b/i.test(linha)) continue;
    const l = linha.toLowerCase();
    const virg = l.indexOf(', ');
    const cabeca = virg > 0 ? l.slice(0, virg) : l;
    const tags: Tag[] = [];
    if (l.startsWith('at the beginning of')) {
      if (/upkeep/.test(cabeca)) tags.push('inicio:manutencao');
      else if (/draw step/.test(cabeca)) tags.push('inicio:compra');
      else if (/end step|end of turn/.test(cabeca)) tags.push('inicio:fim');
      else if (/precombat main|first main/.test(cabeca)) tags.push('inicio:principal1');
      else if (/postcombat main|second main/.test(cabeca)) tags.push('inicio:principal2');
      else if (/combat/.test(cabeca)) tags.push('inicio:combate');
      else if (/untap/.test(cabeca)) tags.push('inicio:desvirar');
    } else {
      if (/\benters?\b/.test(cabeca)) tags.push('entra');
      if (/\bdies?\b|put into a graveyard from (the )?battlefield|\bis put into a graveyard\b/.test(cabeca)) tags.push('morre', 'sai');
      if (/leaves? the battlefield/.test(cabeca)) tags.push('sai');
      if (/\battacks?\b|\battacking\b/.test(cabeca)) tags.push('ataca');
      if (/\bblocks?\b/.test(cabeca)) tags.push('bloqueia');
      if (/\b(becomes?|is) blocked\b/.test(cabeca)) tags.push('bloqueada');
      if (/\bdeals?\b.*\bdamage\b|\bdealt (combat )?damage\b/.test(cabeca)) tags.push('dano');
      if (/\bcasts?\b/.test(cabeca)) tags.push('conjura');
      if (/\bdraws?\b/.test(cabeca)) tags.push('compra');
    }
    if (!tags.length) tags.push('outro');
    const escopo = /opponent/.test(cabeca) ? 'oponente' : /\byou\b|\byour\b/.test(cabeca) ? 'seu' : 'qualquer';
    const proprio = cabeca.includes(n1) || (n2.length > 2 && cabeca.includes(n2)) || /\bthis (creature|permanent|artifact|enchantment|land|planeswalker|equipment|aura|vehicle|spell)\b|~/.test(cabeca);
    const citados = TIPOS.filter(t => new RegExp(`\\b${t}s?\\b`).test(cabeca));
    const negados = TIPOS.filter(t => new RegExp(`\\bnon-?${t}\\b`).test(cabeca));
    saida.push({ texto: linha, tags, proprio, escopo, citados, negados });
  }
  return saida;
}

const curto = (s: string, n = 170) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Todas as habilidades desencadeadas das permanentes em campo (dos dois lados): é o que a IA
// consulta em ver_mesa para saber o que existe na mesa.
export function listarGatilhos(m: Mesa) {
  const lista: Array<{ uid: string; nome: string; dono: string; quando: string[]; texto: string }> = [];
  for (const j of m.estado.jogadores) {
    for (const x of j.zonas.campo) {
      const nome = nomeDe(m, x);
      for (const g of linhasDeGatilho(textoDe(m, x), nome)) {
        lista.push({ uid: x.uid, nome, dono: j.nome, quando: g.tags.map(nomeTag), texto: curto(g.texto) });
      }
    }
  }
  return lista.slice(0, 40);
}

/* ---------- Eventos: o que mudou numa jogada ---------- */

export interface Evento { tag: Tag; uid: string; ji: number; quem: string } // quem: texto do evento ("Forest entrou")

export interface Foto {
  campo: Map<string, { ji: number; nome: string }>;
  atacando: Set<string>; bloqueia: Set<string>; pilha: Set<string>;
  etapa: string | null | undefined; turno: number; seq: number;
}

export function observar(m: Mesa): Foto {
  const e = m.estado;
  const campo = new Map<string, { ji: number; nome: string }>();
  const atacando = new Set<string>(), bloqueia = new Set<string>();
  e.jogadores.forEach((j, ji) => j.zonas.campo.forEach(x => {
    campo.set(x.uid, { ji, nome: nomeDe(m, x) });
    if (x.atacando) atacando.add(x.uid);
    if (x.bloqueia) bloqueia.add(x.uid);
  }));
  return { campo, atacando, bloqueia, pilha: new Set((e.pilha ?? []).map(p => p.uid)), etapa: e.etapa, turno: e.turno, seq: e.seq ?? 0 };
}

// Compara com a foto de antes e devolve os eventos que mudaram (entrou, saiu, morreu, atacou...).
export function eventosDesde(m: Mesa, antes: Foto, atorJi: number): Evento[] {
  const e = m.estado, agora = observar(m), ev: Evento[] = [];
  for (const [uid, d] of agora.campo) if (!antes.campo.has(uid)) ev.push({ tag: 'entra', uid, ji: d.ji, quem: `${d.nome} entrou` });
  for (const [uid, d] of antes.campo) {
    if (agora.campo.has(uid)) continue;
    const a = achar(e, uid);
    ev.push({ tag: 'sai', uid, ji: d.ji, quem: `${d.nome} saiu do campo` });
    if (!a || a.zona === 'cemiterio') ev.push({ tag: 'morre', uid, ji: d.ji, quem: `${d.nome} morreu` });
  }
  for (const uid of agora.atacando) if (!antes.atacando.has(uid)) { const d = agora.campo.get(uid)!; ev.push({ tag: 'ataca', uid, ji: d.ji, quem: `${d.nome} atacou` }); }
  for (const uid of agora.bloqueia) if (!antes.bloqueia.has(uid)) {
    const d = agora.campo.get(uid)!; ev.push({ tag: 'bloqueia', uid, ji: d.ji, quem: `${d.nome} bloqueou` });
    const alvo = achar(e, achar(e, uid)!.inst.bloqueia!);
    if (alvo) ev.push({ tag: 'bloqueada', uid: alvo.inst.uid, ji: alvo.ji, quem: `${nomeDe(m, alvo.inst)} foi bloqueada` });
  }
  for (const p of e.pilha ?? []) if (!antes.pilha.has(p.uid)) ev.push({ tag: 'conjura', uid: p.uid, ji: p.dono, quem: `${nomeDe(m, p)} foi para a pilha` });
  const novas = Math.max(0, agora.seq - antes.seq);
  if (e.log.slice(0, novas).some(l => / comprou \d/.test(l))) ev.push({ tag: 'compra', uid: '', ji: atorJi, quem: `${e.jogadores[atorJi].nome} comprou` });
  if (agora.etapa && (agora.etapa !== antes.etapa || agora.turno !== antes.turno)) {
    ev.push({ tag: `inicio:${agora.etapa}`, uid: '', ji: e.vez, quem: `começou a etapa ${nomeEtapa(agora.etapa)} de ${e.jogadores[e.vez].nome}` });
  }
  return ev;
}

// Para cada evento, as habilidades que podem ter disparado (permanentes em campo e a própria carta do evento).
export function gatilhosDosEventos(m: Mesa, eventos: Evento[]): string[] {
  const e = m.estado, achados = new Map<string, string[]>();
  const fontes: Array<{ inst: Inst; ji: number }> = [];
  e.jogadores.forEach((j, ji) => j.zonas.campo.forEach(inst => fontes.push({ inst, ji })));
  for (const ev of eventos) {
    const origem = ev.uid ? achar(e, ev.uid) : null;
    const lugares = origem && !fontes.some(f => f.inst.uid === ev.uid) ? [...fontes, { inst: origem.inst, ji: origem.ji }] : fontes;
    const tipoEv = origem ? tipoDe(m, origem.inst).toLowerCase() : '';
    for (const f of lugares) {
      const nome = nomeDe(m, f.inst);
      for (const g of linhasDeGatilho(textoDe(m, f.inst), nome)) {
        if (!g.tags.includes(ev.tag)) continue;
        if (g.proprio ? f.inst.uid !== ev.uid : false) continue;
        if (!g.proprio) {
          if (ev.tag.startsWith('inicio:')) { if (g.escopo === 'seu' && f.ji !== ev.ji) continue; if (g.escopo === 'oponente' && f.ji === ev.ji) continue; }
          else if (g.escopo === 'seu' && f.ji !== ev.ji) continue;
          else if (g.escopo === 'oponente' && f.ji === ev.ji) continue;
          if (tipoEv) {
            if (g.citados.length && !g.citados.some(t => tipoEv.includes(t))) continue;
            if (g.negados.some(t => tipoEv.includes(t))) continue;
          }
        }
        const chave = `${f.inst.uid}|${g.texto}`;
        const lista = achados.get(chave) ?? [];
        if (!lista.includes(ev.quem)) lista.push(ev.quem);
        achados.set(chave, lista);
      }
    }
  }
  const saida: string[] = [];
  for (const [chave, quando] of achados) {
    const i = chave.indexOf('|'), uid = chave.slice(0, i), texto = chave.slice(i + 1);
    const a = achar(e, uid);
    saida.push(`${a ? nomeDe(m, a.inst) : '?'} (${uid}) — ${quando.join('; ')} → "${curto(texto)}"`);
  }
  return saida.slice(0, 12);
}

export const gatilhosDesde = (m: Mesa, antes: Foto, atorJi: number): string[] => gatilhosDosEventos(m, eventosDesde(m, antes, atorJi));
