// Partida de Standard: 20 de vida, sem comandante, e o primeiro mulligan do 1x1 não é grátis.
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import type { Ator, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';

let m: Mesa, ator: Ator;
beforeEach(() => {
  m = { estado: estadoEmJogo(), cartas: structuredClone(cartasDeExemplo) };
  m.estado.formato = 'standard';
  m.estado.jogadores.forEach(j => { j.vida = 20; j.comandantes = []; j.zonas.comando = []; });
  ator = L.criarAtor(m.estado);
});

describe('Standard', () => {
  it('ver_mesa diz o formato e não fala de comandante', () => {
    const v = L.visaoParaIA(m, 1);
    expect(v.formato).toMatch(/^Standard/);
    expect(v.voce).not.toHaveProperty('zonaDeComando');
    expect(v.oponente).not.toHaveProperty('danoDeComandanteRecebido');
  });
  it('sem o campo, o formato é Commander e nada some', () => {
    delete m.estado.formato;
    const v = L.visaoParaIA(m, 1);
    expect(v.formato).toBe('Commander');
    expect(v.voce).toHaveProperty('zonaDeComando');
  });
  it('no 1x1, o primeiro mulligan já manda uma carta ao fundo', () => {
    expect(L.mulligan(m, ator)).toMatchObject({ mulligans: 1, cartasParaOFundo: 1 });
    expect(L.mulligan(m, ator)).toMatchObject({ mulligans: 2, cartasParaOFundo: 2 });
    expect(L.ficarComAMao(m, ator)).toContain('2 carta(s) ao fundo');
  });
  it('na mesa de 3, o primeiro é grátis', () => {
    m.estado.jogadores.push({ ...structuredClone(m.estado.jogadores[0]), id: 'j3', nome: 'Ana' });
    expect(L.mulligan(m, ator)).toMatchObject({ mulligans: 1, cartasParaOFundo: 0 });
  });
  it('valida o formato que chega da mesa', () => {
    expect(L.validarEstado(m.estado)).toBe('');
    expect(L.validarEstado({ ...m.estado, formato: 'pauper' })).toBe('formato inválido');
  });
});
