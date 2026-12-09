// Fichas (tokens) buscadas no Scryfall durante a partida: busca, escolha do melhor resultado e leitura pela IA.
import { beforeEach, describe, expect, it } from 'vitest';
import { buscarFicha, consultaFicha, dadosDaFicha, limparMemoriaFichas, melhorFicha, nomeOficialFicha } from '../src/scryfall';
import * as L from '../src/logica';
import { estadoEmJogo, cartasDeExemplo } from './fixtures';

const img = (n: string) => ({ small: `https://img/${n}-p.jpg`, normal: `https://img/${n}.jpg` });
const tesouro = { name: 'Treasure', type_line: 'Token Artifact — Treasure', oracle_text: '{T}, Sacrifice this artifact: Add one mana of any color.', colors: [], image_uris: img('tesouro'), scryfall_uri: 'https://scryfall.com/card/tesouro' };
const soldadoBranco = { name: 'Soldier', type_line: 'Token Creature — Soldier', oracle_text: '', power: '1', toughness: '1', colors: ['W'], image_uris: img('soldado') };
const soldadoVermelho = { name: 'Soldier', type_line: 'Token Creature — Soldier', power: '1', toughness: '1', colors: ['R'], image_uris: img('soldado-r') };
const semImagem = { name: 'Soldier', type_line: 'Token Creature — Soldier', power: '4', toughness: '4', colors: ['W'] };
const duasFaces = { name: 'Powerstone // Clue', type_line: 'Token Artifact', colors: [], card_faces: [{ oracle_text: 'A', image_uris: img('f0') }, { oracle_text: 'B', image_uris: img('f1') }] };

// Scryfall de mentira: devolve os dados por consulta e conta os pedidos
function falso(respostas: (url: string) => unknown[] | null) {
  const pedidos: string[] = [];
  const buscar = async (url: string) => {
    pedidos.push(decodeURIComponent(url));
    const d = respostas(url);
    return d ? new Response(JSON.stringify({ data: d }), { status: 200 }) : new Response('{}', { status: 404 });
  };
  return { buscar, pedidos };
}

beforeEach(() => limparMemoriaFichas());

describe('busca de fichas no Scryfall', () => {
  it('traduz nomes comuns em portugues e monta a consulta so de tokens', () => {
    expect(nomeOficialFicha('Tesouro')).toBe('Treasure');
    expect(nomeOficialFicha('Espírito')).toBe('Spirit');
    expect(nomeOficialFicha('Treasure')).toBe('Treasure');
    expect(decodeURIComponent(consultaFicha('Soldier', '1/1', 'W', true))).toContain('t:token !"Soldier" pow=1 tou=1 c=w');
    expect(decodeURIComponent(consultaFicha('Soldier', '1/1', 'W', false))).not.toContain('pow=');
    expect(decodeURIComponent(consultaFicha('Gold', '', 'M', true))).toContain('c>=2');
    expect(decodeURIComponent(consultaFicha('A"B', '', '', true))).toContain('!"AB"'); // aspas não quebram a consulta
  });

  it('acha o tesouro e guarda tipo, texto, imagem e link', async () => {
    const f = falso(() => [tesouro]);
    const d = await buscarFicha('Tesouro', '', '', f.buscar);
    expect(d).toMatchObject({ nome: 'Treasure', tipo: 'Token Artifact — Treasure', pt: '', cor: 'C', img: 'https://img/tesouro.jpg', imgP: 'https://img/tesouro-p.jpg' });
    expect(d!.texto).toContain('Add one mana');
    expect(f.pedidos[0]).toContain('!"Treasure"');
  });

  it('prefere o resultado que bate em P/R e cor e ignora os sem imagem', () => {
    expect(melhorFicha([semImagem, soldadoVermelho, soldadoBranco], '1/1', 'W')!.colors).toEqual(['W']);
    expect(melhorFicha([semImagem], '', '')).toBeNull();
    expect(dadosDaFicha(soldadoVermelho).cor).toBe('R');
  });

  it('se P/R e cor nao existem, repete so pelo nome', async () => {
    const f = falso(url => (decodeURIComponent(url).includes('pow=') ? [] : [soldadoBranco]));
    const d = await buscarFicha('Soldier', '9/9', 'U', f.buscar);
    expect(d!.nome).toBe('Soldier');
    expect(f.pedidos).toHaveLength(2);
  });

  it('ficha de duas faces usa a primeira imagem', async () => {
    const d = await buscarFicha('Powerstone', '', '', falso(() => [duasFaces]).buscar);
    expect(d).toMatchObject({ img: 'https://img/f0.jpg', texto: 'A\n// \nB' });
  });

  it('guarda na memoria: o mesmo token nao vai duas vezes ao Scryfall', async () => {
    const f = falso(() => [tesouro]);
    await buscarFicha('Treasure', '', '', f.buscar);
    await buscarFicha('tesouro', '', '', f.buscar);
    expect(f.pedidos).toHaveLength(1);
  });

  it('sem rede ou ficha inexistente: devolve null sem quebrar', async () => {
    expect(await buscarFicha('Treasure', '', '', async () => { throw new TypeError('sem rede'); })).toBeNull();
    expect(await buscarFicha('Nada', '', '', falso(() => null).buscar)).toBeNull();
  });
});

describe('ficha na mesa e na leitura da IA', () => {
  const montar = () => {
    const estado = estadoEmJogo();
    return { estado, cartas: { ...cartasDeExemplo } };
  };

  it('criarFicha com dados do Scryfall deixa a ficha identificavel', () => {
    const m = montar();
    const ator = L.criarAtor(m.estado);
    const dados = dadosDaFicha(tesouro);
    const r = L.criarFicha(m, ator, 'Tesouro', '', '', 2, dados);
    expect(r).toContain('Treasure (Token Artifact — Treasure)');
    const f = m.estado.jogadores[ator.ji].zonas.campo.at(-1)!;
    expect(f.ficha).toMatchObject({ nome: 'Treasure', tipo: 'Token Artifact — Treasure', cor: 'C', img: 'https://img/tesouro.jpg' });
    // a IA enxerga o tipo na mesa e o texto ao ler a carta
    const visao = L.visaoParaIA(m, ator.ji) as any;
    const naMesa = visao.voce.campo.find((x: any) => x.uid === f.uid);
    expect(naMesa).toMatchObject({ ficha: true, nome: 'Treasure', tipo: 'Token Artifact — Treasure' });
    expect(naMesa.texto).toBeUndefined();
    expect((L.lerCarta(m, ator.ji, f.uid) as any).texto).toContain('Add one mana');
  });

  it('P/R informado diferente do achado tira a imagem (ela mostraria o P/R errado)', () => {
    const m = montar();
    const ator = L.criarAtor(m.estado);
    L.criarFicha(m, ator, 'Soldier', '3/3', 'W', 1, dadosDaFicha(soldadoBranco));
    const f = m.estado.jogadores[ator.ji].zonas.campo.at(-1)!.ficha!;
    expect(f.pt).toBe('3/3');
    expect(f.img).toBeUndefined();
    expect(f.tipo).toBe('Token Creature — Soldier');
  });

  it('sem dados do Scryfall, avisa e cria a ficha simples', () => {
    const m = montar();
    const ator = L.criarAtor(m.estado);
    const r = L.criarFicha(m, ator, 'Zumbi', '2/2', 'B', 1, null);
    expect(r).toMatch(/não achei essa ficha no Scryfall/);
    expect(m.estado.jogadores[ator.ji].zonas.campo.at(-1)!.ficha).toEqual({ nome: 'Zumbi', pt: '2/2', cor: 'B' });
  });
});
