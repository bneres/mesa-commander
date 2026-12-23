// Votação pública e secreta (will of the council, secret council): ordem, segredo, votos a mais e resultado.
import { beforeEach, describe, expect, it } from 'vitest';
import * as L from '../src/logica';
import type { Ator, Mesa } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo, segredoDeExemplo } from './fixtures';
import { conectar, criarPartida, lerEstado } from './ajuda';

let m: Mesa;
const de = (ji: number): Ator => ({ ji, autor: m.estado.jogadores[ji].nome + ' (conector)' });
const j = (i: number) => m.estado.jogadores[i];
function mesa4() {
  const a = estadoEmJogo(), b = structuredClone(a);
  b.jogadores.forEach((x, i) => { x.nome = ['Ana', 'Gemini'][i]; x.id = 'k' + i;
    for (const z of Object.values(x.zonas)) z.forEach(c => { c.uid = 'k' + c.uid; }); });
  a.jogadores = [...a.jogadores, ...b.jogadores]; // Bielan, Claude, Ana, Gemini
  return a;
}
beforeEach(() => { m = { estado: mesa4(), cartas: structuredClone(cartasDeExemplo) }; });

describe('votação pública', () => {
  it('vota na ordem dos turnos a partir de quem pediu, e cada voto vai ao histórico', () => {
    const r = L.iniciarVotacao(m, de(1), 'Galadriel, Elven-Queen', ['fellowship', 'temptation']);
    expect(r).toMatch(/Claude, Ana, Gemini, Bielan/);
    expect(L.pendencias(m, 1)).toMatch(/vote agora com votar/);
    expect(L.pendencias(m, 2)).toMatch(/espere a sua vez de votar \(agora vota Claude\)/);
    expect(() => L.votar(m, de(2), 'fellowship')).toThrow(/agora vota Claude/);
    L.votar(m, de(1), 'Fellowship');
    expect(m.estado.log[0]).toMatch(/Claude \(conector\): votou em fellowship \(Galadriel/);
    L.votar(m, de(2), '2'); L.votar(m, de(3), 'tempt');
    expect(L.visaoVotacao(m, 0)).toMatchObject({ suaVezDeVotar: true, votos: [{ jogador: 'Claude', opcao: 'fellowship' }, { jogador: 'Ana', opcao: 'temptation' }, { jogador: 'Gemini', opcao: 'temptation' }] });
    const fim = L.votar(m, de(0), 'fellowship');
    expect(fim).toMatch(/terminou: fellowship 2, temptation 2 \(empate: fellowship, temptation\)/);
    expect(m.estado.log[0]).toMatch(/Votação: resultado de Galadriel/);
    expect(L.visaoVotacao(m, 1)).toMatchObject({ terminou: true, maisVotadas: ['fellowship', 'temptation'] });
    expect(() => L.votar(m, de(1), 'fellowship')).toThrow(/Não há votação aberta/);
    expect(L.pendencias(m, 1)).not.toMatch(/votação/);
  });
  it('pula derrotados, aceita votos a mais e recusa opção que não existe', () => {
    j(2).vida = 0;
    L.iniciarVotacao(m, de(1), 'Council', ['A', 'B'], false, [{ quem: 'j4', quantidade: 1 }]);
    const v = m.estado.votacao!;
    expect(v.ordem).toEqual([1, 3, 0]);
    expect(() => L.votar(m, de(1), 'C')).toThrow(/não encontrada.*1\. A; 2\. B/);
    L.votar(m, de(1), 'A');
    expect(L.votar(m, de(3), 'B')).toMatch(/ainda tem 1 voto/);
    L.votar(m, de(3), 'B');
    expect(() => L.votar(m, de(2), 'A')).toThrow(/não participa/);
    expect(L.votar(m, de(0), 'B')).toMatch(/A 1, B 3 \(mais votada: B\)/);
  });
  it('não abre outra com uma em andamento; uma terminada é trocada', () => {
    L.iniciarVotacao(m, de(1), 'X', ['a', 'b']);
    expect(() => L.iniciarVotacao(m, de(1), 'Y', ['a', 'b'])).toThrow(/Já há uma votação aberta/);
    expect(() => L.iniciarVotacao(m, de(1), 'Y', ['a', 'a'])).toThrow();
    for (const i of [1, 2, 3, 0]) L.votar(m, de(i), 'a');
    L.iniciarVotacao(m, de(1), 'Y', ['c', 'd']);
    expect(m.estado.votacao!.titulo).toBe('Y');
  });
});

describe('votação secreta', () => {
  it('vota em qualquer ordem, esconde os votos dos outros e revela no fim', () => {
    L.iniciarVotacao(m, de(1), 'Elrond', ['fellowship', 'aid'], true);
    L.votar(m, de(3), 'aid');
    expect(m.estado.log[0]).toMatch(/Gemini \(conector\): votou \(votação secreta: Elrond\)/);
    expect(m.estado.log[0]).not.toMatch(/aid/);
    expect(L.visaoVotacao(m, 1)).toMatchObject({ suaVezDeVotar: true, votos: [{ jogador: 'Gemini', opcao: '(secreto)' }], faltam: ['Claude', 'Ana', 'Bielan'] });
    expect(L.visaoVotacao(m, 3)!.votos).toEqual([{ jogador: 'Gemini', opcao: 'aid' }]);
    expect(L.pendencias(m, 2)).toMatch(/votação secreta "Elrond": vote agora/);
    expect(() => L.votar(m, de(3), 'aid')).toThrow(/já deu todos/);
    L.votar(m, de(0), 'fellowship'); L.votar(m, de(2), 'aid');
    expect(L.visaoVotacao(m, 1)!.votos.map(v => v.opcao)).not.toContain('aid');
    const fim = L.votar(m, de(1), 'fellowship');
    expect(fim).toMatch(/Votos: Gemini: aid; Bielan: fellowship; Ana: aid; Claude: fellowship/);
    expect(m.estado.log[0]).toMatch(/votos revelados: Gemini: aid/);
    expect(L.visaoVotacao(m, 0)!.votos.map(v => v.opcao)).toEqual(['aid', 'fellowship', 'aid', 'fellowship']);
  });
});

describe('estado e conector', () => {
  it('validarEstado recusa votação malformada e aceita a boa', () => {
    L.iniciarVotacao(m, de(1), 'X', ['a', 'b']);
    expect(L.validarEstado(m.estado)).toBe('');
    m.estado.votacao!.votos.push({ ji: 9, opcao: 0 });
    expect(L.validarEstado(m.estado)).toBe('votacao inválida');
  });
  it('pelo conector: abrir, votar fora da vez, votar e ver o resultado na mesa', async () => {
    const s = segredoDeExemplo('votacao');
    await criarPartida(s, m.estado);
    const c = await conectar(s, '/j2');
    const chama = async (name: string, args = {}) => { const r: any = await c.callTool({ name, arguments: args }); return { erro: !!r.isError, txt: r.content[0].text as string }; };
    const r = await chama('iniciar_votacao', { titulo: 'Galadriel', opcoes: ['fellowship', 'temptation'], secreta: true });
    expect(r.erro).toBe(false);
    expect(r.txt).toMatch(/\[pendente\].*votação secreta "Galadriel": vote agora/);
    expect((await chama('votar', { opcao: '3' })).erro).toBe(true);
    expect((await chama('executar_acoes', { acoes: [{ ferramenta: 'votar', opcao: 'temptation' }] })).erro).toBe(false);
    const mesa = JSON.parse((await chama('ver_mesa')).txt);
    expect(mesa.votacao).toMatchObject({ tipo: 'secreta', votos: [{ jogador: 'Claude', opcao: 'temptation' }], suaVezDeVotar: false });
    const { corpo } = await lerEstado(s);
    expect(corpo.estado.votacao.votos).toEqual([{ ji: 1, opcao: 1 }]);
  });
});
