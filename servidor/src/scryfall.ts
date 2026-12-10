// Busca de fichas (tokens) no Scryfall durante a partida.
// O Worker só consulta o Scryfall quando o Claude cria uma ficha; cartas de baralho continuam vindo da mesa.
// A mesma lógica existe em mesa-commander.html (buscarFicha): mantenha as duas parecidas.

import type { Ficha } from './tipos';

export type Buscador = (url: string, init?: RequestInit) => Promise<Response>;

const API = 'https://api.scryfall.com';
const CABECALHOS = { Accept: 'application/json', 'User-Agent': 'MesaCommander/1.0' };

// Nomes em português mais comuns -> nome oficial da ficha no Scryfall (sem acento, minúsculo)
const FICHAS_PT: Record<string, string> = {
  tesouro: 'Treasure', comida: 'Food', pista: 'Clue', sangue: 'Blood', mapa: 'Map', soldado: 'Soldier', zumbi: 'Zombie',
  espirito: 'Spirit', elfo: 'Elf', besta: 'Beast', passaro: 'Bird', gato: 'Cat', lobo: 'Wolf', rato: 'Rat', esqueleto: 'Skeleton',
  dragao: 'Dragon', anjo: 'Angel', vampiro: 'Vampire', inseto: 'Insect', serpente: 'Snake', golem: 'Golem', tubarao: 'Shark',
  humano: 'Human', guerreiro: 'Warrior', ladrao: 'Rogue', mago: 'Wizard', sapo: 'Frog', cavaleiro: 'Knight'
};

const semAcento = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
export const nomeOficialFicha = (nome: string): string => FICHAS_PT[semAcento(nome)] || nome.trim();

// Dados de uma ficha como o Scryfall descreve (só o que a partida usa)
interface CartaScryfall {
  name: string; type_line?: string; oracle_text?: string; power?: string; toughness?: string; colors?: string[];
  image_uris?: { normal?: string; small?: string }; scryfall_uri?: string; layout?: string; oversized?: boolean;
  card_faces?: Array<{ name?: string; oracle_text?: string; type_line?: string; power?: string; toughness?: string; colors?: string[]; image_uris?: { normal?: string; small?: string } }>;
}

export function consultaFicha(nome: string, pt: string, cor: string, estrito: boolean): string {
  let q = `t:token !"${nome.replace(/"/g, '')}"`;
  if (estrito) {
    const m = pt.match(/^(\d+)\/(\d+)$/);
    if (m) q += ` pow=${m[1]} tou=${m[2]}`;
    if (cor && 'WUBRG'.includes(cor)) q += ` c=${cor.toLowerCase()}`;
    else if (cor === 'M') q += ' c>=2';
    else if (cor === 'C') q += ' c=c';
  }
  return `${API}/cards/search?q=${encodeURIComponent(q)}&unique=cards&order=released&dir=desc`;
}

export type FichaScryfall = Required<Omit<Ficha, 'verso'>> & Pick<Ficha, 'verso'>;

export function dadosDaFicha(c: CartaScryfall): FichaScryfall {
  const f0 = c.card_faces?.[0];
  const img = c.image_uris || f0?.image_uris || {};
  const cores = c.colors || f0?.colors || [];
  const poder = c.power != null ? `${c.power}/${c.toughness}` : f0?.power != null ? `${f0.power}/${f0.toughness}` : '';
  // ficha de duas faces (Incubator // Phyrexian): guarda a face de trás para a ficha poder transformar
  const f1 = c.card_faces?.[1];
  const verso = f0 && f1 && f1.image_uris?.normal ? {
    nome: (f1.name || '').trim() || 'Verso', tipo: f1.type_line || '', texto: f1.oracle_text || '',
    pt: f1.power != null ? `${f1.power}/${f1.toughness}` : '', img: f1.image_uris.normal, imgP: f1.image_uris.small || f1.image_uris.normal
  } : undefined;
  return {
    ...(verso ? { verso } : {}),
    nome: f0 && f1 ? (f0.name || c.name) : c.name, tipo: c.type_line || f0?.type_line || '',
    texto: c.oracle_text ?? (c.card_faces || []).map(f => f.oracle_text || '').filter(Boolean).join('\n// \n'),
    pt: poder, cor: cores.length > 1 ? 'M' : (cores[0] || 'C'),
    img: img.normal || '', imgP: img.small || img.normal || '', link: c.scryfall_uri || ''
  };
}

// Prefere o resultado que bate em P/R e cor; ignora os sem imagem, arte-série e oversized.
export function melhorFicha(lista: CartaScryfall[], pt: string, cor: string): CartaScryfall | null {
  const bons = (lista || []).filter(c => (c.image_uris || c.card_faces?.[0]?.image_uris) && c.layout !== 'art_series' && !c.oversized);
  const nota = (c: CartaScryfall) => { const d = dadosDaFicha(c); return (pt && d.pt === pt ? 2 : 0) + (cor && d.cor === cor ? 2 : 0); };
  return bons.map((c, i) => ({ c, n: nota(c), i })).sort((a, b) => b.n - a.n || a.i - b.i)[0]?.c || null;
}

// Memória do isolate: o mesmo token (ex.: Tesouro) não vai ao Scryfall duas vezes
const memoria = new Map<string, FichaScryfall>();

// Procura a ficha: primeiro com P/R e cor pedidos, depois só pelo nome. Devolve null se o Scryfall
// não responder (ou não tiver a ficha): a ficha é criada só com o que foi informado.
export async function buscarFicha(nome: string, pt = '', cor = '', buscar: Buscador = fetch): Promise<FichaScryfall | null> {
  const oficial = nomeOficialFicha(nome);
  const chave = `${semAcento(oficial)}|${pt}|${cor}`;
  const guardada = memoria.get(chave);
  if (guardada) return guardada;
  try {
    for (const estrito of pt || cor ? [true, false] : [false]) {
      const r = await buscar(consultaFicha(oficial, pt, cor, estrito), { headers: CABECALHOS, signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const c = melhorFicha(((await r.json()) as { data?: CartaScryfall[] }).data || [], pt, cor);
      if (c) {
        const d = dadosDaFicha(c);
        if (memoria.size > 300) memoria.clear();
        memoria.set(chave, d);
        return d;
      }
    }
  } catch { /* sem rede ou demorou: segue sem dados */ }
  return null;
}

export const limparMemoriaFichas = () => memoria.clear();
