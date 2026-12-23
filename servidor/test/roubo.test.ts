// Usar cartas dos outros: roubar do campo, reanimar e conjurar do cemitério ou exílio alheio, numa chamada só.
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import type { Ator, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';

let m: Mesa;
const ator: Ator = { ji: 1, autor: 'Claude (conector)' };
const bielan = () => m.estado.jogadores[0], claude = () => m.estado.jogadores[1];
// põe uma carta do Bielan numa zona dele e devolve o uid
function doBielan(nome: string, zona: 'cemiterio' | 'exilio' | 'campo') {
  const carta = Object.values(m.cartas).find(c => c.nome === nome)!.id;
  const uid = 'b-' + nome + zona;
  bielan().zonas[zona].push({ uid, carta, virada: false, cont: {} });
  return uid;
}
beforeEach(() => { m = { estado: estadoEmJogo(), cartas: structuredClone(cartasDeExemplo) }; });

describe('cartas de outro jogador', () => {
  for (const zona of ['cemiterio', 'exilio'] as const) {
    it(`enviar_para_mesa reanima do ${zona} do oponente direto no meu campo, e a carta volta ao dono`, () => {
      const uid = doBielan('Grizzly Bears', zona);
      expect(L.enviarParaMesa(m, ator, uid, 'eu')).toMatch(/Claude, carta de Bielan/);
      expect(claude().zonas.campo.find(x => x.uid === uid)!.donoOriginal).toBe(0);
      expect(bielan().zonas[zona].some(x => x.uid === uid)).toBe(false);
      L.moverCarta(m, ator, uid, 'cemiterio');
      expect(bielan().zonas.cemiterio.some(x => x.uid === uid)).toBe(true);
      expect(L.achar(m.estado, uid)!.inst.donoOriginal).toBeUndefined();
    });
  }
  it('uma carta minha do meu cemitério entra sem marca de dono', () => {
    const uid = doBielan('Grizzly Bears', 'cemiterio');
    L.enviarParaMesa(m, { ji: 0, autor: 'Bielan' }, uid, 'eu');
    expect(bielan().zonas.campo.find(x => x.uid === uid)!.donoOriginal).toBeUndefined();
  });
  it('jogar_carta conjura do cemitério alheio pela pilha: eu controlo, o dono não muda', () => {
    const urso = doBielan('Grizzly Bears', 'cemiterio'), raio = doBielan('Lightning Bolt', 'exilio');
    L.jogarCarta(m, ator, urso, 'pilha');
    expect(m.estado.log[0]).toMatch(/do cemitério de Bielan/);
    expect(m.estado.pilha![0]).toMatchObject({ dono: 1, donoOriginal: 0 });
    L.resolverPilha(m, ator);
    expect(claude().zonas.campo.find(x => x.uid === urso)!.donoOriginal).toBe(0);
    L.jogarCarta(m, ator, raio, 'pilha');
    L.resolverPilha(m, ator);
    expect(bielan().zonas.cemiterio.some(x => x.uid === raio)).toBe(true);
    expect(claude().zonas.cemiterio.some(x => x.uid === raio)).toBe(false);
  });
  it('mover_carta exila do cemitério alheio; ao campo, fica com o dono e avisa', () => {
    const uid = doBielan('Grizzly Bears', 'cemiterio');
    L.moverCarta(m, ator, uid, 'exilio');
    expect(bielan().zonas.exilio.some(x => x.uid === uid)).toBe(true);
    expect(L.moverCarta(m, ator, uid, 'campo')).toMatch(/mesa de Bielan; .*enviar_para_mesa/);
    expect(bielan().zonas.campo.some(x => x.uid === uid)).toBe(true);
  });
  it('mão, grimório e comando dos outros continuam fechados, sem dizer o nome da carta', () => {
    const z = bielan().zonas;
    for (const c of [z.mao[0], z.grimorio[0], z.comando[0]].filter(Boolean)) {
      expect(() => L.jogarCarta(m, ator, c.uid, 'campo')).toThrow(/serve para cartas/);
      expect(() => L.moverCarta(m, ator, c.uid, 'exilio')).toThrow(/só pode mover/);
      expect(() => L.enviarParaMesa(m, ator, c.uid, 'eu')).toThrow(/^Essa carta não está no campo/);
    }
  });
});
