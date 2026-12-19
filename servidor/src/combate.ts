// Resolve o combate declarado na mesa: dano simultâneo (com primeiro golpe e golpe duplo),
// atropelar, toque mortífero, vínculo com a vida, indestrutível, dano de comandante e mortes.
// Usa o P/R que a mesa mostra (com marcadores +1/+1 e definir_pt), então efeitos contínuos que
// a mesa não conhece (Bello, anthem...) precisam estar em definir_pt ANTES de resolver.

import { ErroJogo, achar, combate, defensorDe, derrotado, limparCombate, mesaGrande, moverInterno, nomeDe, parPR, ptEfetivo, registrar } from './logica';
import { gatilhosDosEventos, textoDe, type Evento } from './gatilhos';
import type { Ator, Inst, Mesa } from './tipos';

export const HABILIDADES = ['atropelar', 'toque_mortifero', 'vinculo_com_a_vida', 'primeiro_golpe', 'golpe_duplo', 'indestrutivel'] as const;
export type Habilidade = typeof HABILIDADES[number];
export interface AjusteHabilidades { uid: string; tem?: Habilidade[]; nao_tem?: Habilidade[] }

const ROTULO: Record<Habilidade, string> = {
  atropelar: 'atropelar', toque_mortifero: 'toque mortífero', vinculo_com_a_vida: 'vínculo com a vida',
  primeiro_golpe: 'primeiro golpe', golpe_duplo: 'golpe duplo', indestrutivel: 'indestrutível'
};
const PALAVRA: Record<Habilidade, RegExp> = {
  atropelar: /^(trample|atropelar)$/i,
  toque_mortifero: /^(deathtouch|toque mort[ií]fero)$/i,
  vinculo_com_a_vida: /^(lifelink|v[ií]nculo com a vida)$/i,
  primeiro_golpe: /^(first strike|primeiro golpe)$/i,
  golpe_duplo: /^(double strike|golpe duplo)$/i,
  indestrutivel: /^(indestructible|indestrut[ií]vel)$/i
};

// Palavras-chave que a própria carta tem: as linhas do texto formadas só por palavras-chave
// ("Trample", "Flying, deathtouch"). Habilidades dadas por equipamentos ou efeitos entram pelo ajuste.
export function habilidadesDoTexto(texto: string): Set<Habilidade> {
  const r = new Set<Habilidade>();
  for (const linha of String(texto || '').split('\n')) {
    const sem = linha.replace(/\([^)]*\)/g, '').trim();
    for (const seg of sem.split(/[,;]/).map(s => s.trim())) {
      for (const h of HABILIDADES) if (PALAVRA[h].test(seg)) r.add(h);
    }
  }
  return r;
}

interface Comb {
  inst: Inst; ji: number; nome: string; atacante: boolean;
  p: number; t: number; dano: number; vivo: boolean; letal: boolean; // letal: recebeu dano de toque mortífero
  hab: Set<Habilidade>;
  bloqueadores: Comb[]; // do atacante
  di: number; // do atacante: índice do jogador que ele ataca
  bloqueia?: Comb; // do bloqueador
  bloqueado: boolean; // o atacante foi bloqueado (continua bloqueado se o bloqueador morrer)
  aoJogador: number; // dano de combate causado ao jogador
}

export function resolverCombate(m: Mesa, ator: Ator, ajustes: AjusteHabilidades[] = []) {
  const { estado } = m;
  if (estado.fase !== 'jogo') throw new ErroJogo('A partida ainda não começou.');
  const ji = estado.vez, ativo = estado.jogadores[ji];
  const lista = combate(m);
  if (!lista.length) throw new ErroJogo('Não há atacantes declarados. Quem ataca declara com atacar (você) ou "Virar atacando" (a pessoa); depois os bloqueios, e só então resolver_combate.');

  const todos = estado.jogadores.flatMap((j, idx) => j.zonas.campo.map(inst => ({ inst, idx })));
  const ajuste = new Map(ajustes.map(a => [a.uid, a]));
  const aviso: string[] = [];
  const monta = (inst: Inst, idx: number, atacante: boolean): Comb => {
    const pr = parPR(ptEfetivo(m, inst));
    const nome = nomeDe(m, inst);
    if (!pr) throw new ErroJogo(`${nome} não tem força/resistência numéricas (${ptEfetivo(m, inst) || 'sem P/R'}). Use definir_pt (base) para dar o valor atual antes de resolver o combate.`);
    const hab = habilidadesDoTexto(textoDe(m, inst));
    const aj = ajuste.get(inst.uid);
    aj?.tem?.forEach(h => hab.add(h));
    aj?.nao_tem?.forEach(h => hab.delete(h));
    return { inst, ji: idx, nome, atacante, p: Math.max(0, pr[0]), t: pr[1], dano: 0, vivo: true, letal: false, hab, bloqueadores: [], di: defensorDe(estado, inst), bloqueado: false, aoJogador: 0 };
  };

  const atacantes = ativo.zonas.campo.filter(x => x.atacando).map(x => monta(x, ji, true));
  const bloqueadores: Comb[] = [];
  for (const a of atacantes) {
    for (const { inst, idx } of todos) {
      if (inst.bloqueia !== a.inst.uid) continue;
      const b = monta(inst, idx, false);
      b.bloqueia = a; a.bloqueadores.push(b); bloqueadores.push(b);
    }
    a.bloqueado = a.bloqueadores.length > 0;
  }
  const combatentes = [...atacantes, ...bloqueadores];

  const vidaAntes = estado.jogadores.map(j => j.vida);
  const defensores = [...new Set(atacantes.map(a => a.di))]; // quem foi atacado
  const linhas: string[] = [];
  const eventos: Evento[] = [];
  const ganhos = new Map<number, number>(); // vida ganha por vínculo com a vida, por jogador

  // um passo de dano: todos os que causam dano agora o fazem ao mesmo tempo
  const passo = (causa: (c: Comb) => boolean) => {
    const dados: Array<{ de: Comb; para: Comb | 'jogador'; q: number }> = [];
    for (const c of combatentes) {
      if (!c.vivo || c.p <= 0 || !causa(c)) continue;
      if (!c.atacante) { if (c.bloqueia?.vivo) dados.push({ de: c, para: c.bloqueia, q: c.p }); continue; }
      const vivos = c.bloqueadores.filter(b => b.vivo);
      if (!c.bloqueado) { dados.push({ de: c, para: 'jogador', q: c.p }); continue; }
      let resto = c.p;
      for (const b of vivos) {
        if (resto <= 0) break;
        const letal = c.hab.has('toque_mortifero') ? 1 : Math.max(0, b.t - b.dano);
        const q = Math.min(resto, letal);
        if (q > 0) { dados.push({ de: c, para: b, q }); resto -= q; }
      }
      if (resto > 0) {
        if (c.hab.has('atropelar')) dados.push({ de: c, para: 'jogador', q: resto });
        else if (vivos.length) dados.push({ de: c, para: vivos[vivos.length - 1], q: resto });
      }
    }
    for (const d of dados) {
      const di = d.de.di, def = estado.jogadores[di];
      if (d.para === 'jogador') {
        d.de.aoJogador += d.q;
        def.vida -= d.q;
        if (d.de.inst.carta && !d.de.inst.ficha) {
          const donoIdx = d.de.inst.donoOriginal ?? d.de.ji;
          if (estado.jogadores[donoIdx].comandantes.includes(d.de.inst.carta) && donoIdx !== di) {
            const k = `${donoIdx}:${d.de.inst.carta}`;
            def.danoCmd[k] = (def.danoCmd[k] || 0) + d.q;
          }
        }
      } else {
        d.para.dano += d.q;
        if (d.de.hab.has('toque_mortifero')) d.para.letal = true;
      }
      if (d.de.hab.has('vinculo_com_a_vida')) ganhos.set(d.de.ji, (ganhos.get(d.de.ji) || 0) + d.q);
      eventos.push({ tag: 'dano', uid: d.de.inst.uid, ji: d.de.ji, quem: `${d.de.nome} causou dano de combate` + (d.para === 'jogador' ? ` a ${def.nome}` : ` a ${d.para.nome}`) });
    }
    for (const [idx, q] of ganhos) { estado.jogadores[idx].vida += q; }
    ganhos.clear();
    // criaturas que sofreram dano letal morrem agora (antes do passo seguinte)
    for (const c of combatentes) {
      if (!c.vivo) continue;
      const letal = c.t <= 0 || ((c.dano >= c.t || c.letal) && c.dano > 0);
      if (!letal) continue;
      if (c.hab.has('indestrutivel') && c.t > 0) { aviso.push(`${c.nome} é indestrutível e sobrevive (${c.dano} de dano marcado até o fim do turno).`); continue; }
      c.vivo = false;
    }
  };

  const temPrimeiro = combatentes.some(c => c.hab.has('primeiro_golpe') || c.hab.has('golpe_duplo'));
  if (temPrimeiro) passo(c => c.hab.has('primeiro_golpe') || c.hab.has('golpe_duplo'));
  passo(c => !c.hab.has('primeiro_golpe') || c.hab.has('golpe_duplo'));

  // aplica as mortes na mesa
  const mortos = combatentes.filter(c => !c.vivo);
  const sobreviventes = combatentes.filter(c => c.vivo && c.dano > 0);
  const saiu: string[] = [];
  for (const c of mortos) {
    const lugar = achar(estado, c.inst.uid);
    if (lugar && lugar.zona === 'campo') saiu.push(moverInterno(m, lugar, 'cemiterio'));
  }

  // resumo
  for (const a of atacantes) {
    const habs = [...a.hab].map(h => ROTULO[h]);
    const bl = a.bloqueadores.map(b => `${b.nome} ${b.p}/${b.t}${b.hab.size ? ' [' + [...b.hab].map(h => ROTULO[h]).join(', ') + ']' : ''}`);
    linhas.push(`${a.nome} ${a.p}/${a.t}${habs.length ? ' [' + habs.join(', ') + ']' : ''}: ` +
      (a.bloqueado ? `bloqueado por ${bl.join(' + ')}` : 'sem bloqueio') +
      (a.aoJogador ? ` → ${a.aoJogador} de dano em ${estado.jogadores[a.di].nome}` : '') + (a.vivo ? '' : ' → morreu'));
  }
  const danos = defensores.map(i => ({ jogador: estado.jogadores[i].nome, dano: atacantes.filter(a => a.di === i).reduce((s, a) => s + a.aoJogador, 0), vidaAntes: vidaAntes[i], vidaDepois: estado.jogadores[i].vida }));
  const sobraTxt = sobreviventes.map(c => `${c.nome} (${c.dano} de dano marcado até o fim do turno; a mesa não guarda, lembre ao dar mais dano)`);
  limparCombate(estado);
  registrar(estado, ator.autor, `combate resolvido: ${linhas.join(' | ')}${saiu.length ? ` | mortes: ${mortos.map(c => c.nome).join(', ')}` : ''} | vida ${[ji, ...defensores].map(i => `${estado.jogadores[i].nome} ${estado.jogadores[i].vida}`).join(' / ')}`);

  const gatilhos = gatilhosDosEventos(m, eventos);
  const derrotados = [ji, ...defensores].map(i => estado.jogadores[i]).map(j => ({ j, motivo: derrotado(j) })).filter(x => x.motivo).map(x => `${x.j.nome} está derrotado (${x.motivo})`);
  return {
    combate: linhas,
    danoAoJogador: mesaGrande(estado) ? undefined : danos[0],
    danoAosJogadores: mesaGrande(estado) ? danos : undefined,
    ...(ativo.vida !== vidaAntes[ji] ? { vidaDoAtacanteMudou: { jogador: ativo.nome, antes: vidaAntes[ji], depois: ativo.vida, motivo: 'vínculo com a vida' } } : {}),
    mortes: mortos.map(c => c.nome),
    ...(sobraTxt.length ? { sobreviventesComDano: sobraTxt } : {}),
    ...(aviso.length ? { avisos: aviso } : {}),
    ...(derrotados.length ? { ATENCAO: derrotados } : {}),
    ...(gatilhos.length ? { gatilhos } : {}),
    lembrete: 'Efeitos que a mesa não conhece (anthem, Bello, equipamentos) precisam estar em definir_pt/ajustes antes de resolver. Confira os gatilhos acima (dano e mortes) e resolva cada um.'
  };
}
