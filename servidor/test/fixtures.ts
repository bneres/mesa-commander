// Partida de exemplo para os testes: Bielan (pessoa) contra Claude (IA), cada um com um
// grimório pequeno, e algumas cartas no formato do cache da mesa.

import type { CartaInfo, Cartas, Estado, Inst, Jogador } from '../src/tipos';

export const cartasDeExemplo: Cartas = {};
function carta(id: string, nome: string, tipo: string, extra: Partial<CartaInfo> = {}): string {
  cartasDeExemplo[id] = { id, nome, tipo, custo: '', texto: `Texto de ${nome}.`, pt: '', ...extra };
  return id;
}
const dina = carta('c-dina', 'Dina, Soul Steeper', 'Legendary Creature — Dryad Warlock', { custo: '{B}{G}', pt: '1/3', podeComandar: true, lendaria: true });
const sol = carta('c-sol', 'Sol Ring', 'Artifact', { custo: '{1}' });
const floresta = carta('c-floresta', 'Forest', 'Basic Land — Forest');
const pantano = carta('c-pantano', 'Swamp', 'Basic Land — Swamp');
const raio = carta('c-raio', 'Lightning Bolt', 'Instant', { custo: '{R}', texto: 'Lightning Bolt deals 3 damage to any target.' });
const urso = carta('c-urso', 'Grizzly Bears', 'Creature — Bear', { custo: '{1}{G}', pt: '2/2' });
const cmdAdv = carta('c-adv', 'Atraxa, Praetors\' Voice', 'Legendary Creature — Phyrexian Angel Horror', { custo: '{G}{W}{U}{B}', pt: '7/7', podeComandar: true, lendaria: true });
const dupla = carta('c-dupla', 'Delver of Secrets // Insectile Aberration', 'Creature — Human Wizard', { pt: '1/1', imgVerso: 'https://img/verso.jpg' });

let n = 0;
const inst = (carta: string): Inst => ({ uid: `u${String(++n).padStart(3, '0')}`, carta, virada: false, cont: {} });

function jogador(nome: string, controle: 'humano' | 'ia', cartas: { comando: string; grimorio: string[]; mao: string[] }): Jogador {
  return {
    id: `j-${nome}`, nome, maoOculta: false, controle, lista: '', itens: [], comandantes: [cartas.comando], naoEncontradas: [],
    vida: 40, veneno: 0, danoCmd: {}, maoQtd: 0,
    zonas: { grimorio: cartas.grimorio.map(inst), mao: cartas.mao.map(inst), campo: [], cemiterio: [], exilio: [], comando: [inst(cartas.comando)] }
  };
}

// Partida já começada: vez do jogador 0 (Bielan), turno 1.
export function estadoEmJogo(): Estado {
  n = 0;
  return {
    versao: 1, fase: 'jogo', turno: 1, vez: 0, log: [],
    jogadores: [
      jogador('Bielan', 'humano', { comando: cmdAdv, grimorio: [floresta, pantano, raio, urso], mao: [sol, floresta, urso] }),
      jogador('Claude', 'ia', { comando: dina, grimorio: [pantano, floresta, raio, sol, dupla, urso], mao: [floresta, pantano, raio, urso, dupla] })
    ]
  };
}

export const segredoDeExemplo = (sufixo: string) => ('segredo-de-teste-' + sufixo).padEnd(43, 'x');
