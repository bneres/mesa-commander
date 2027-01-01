// Testa o JavaScript da mesa (mesa-commander.html) sem navegador: lê a decklist, importa do Scryfall
// e busca fichas, com um Scryfall de mentira (o sandbox não alcança api.scryfall.com).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

const html = readFileSync(new URL('../../mesa-commander.html', import.meta.url), 'utf8');
const trecho = (de: string, ate: string) => { const a = html.indexOf(de), b = html.indexOf(ate); if (a < 0 || b < 0) throw new Error('trecho não achado: ' + de); return html.slice(a, b); };
const codigo = trecho('/* ---------- 1. Utilitários', '/* ---------- 2. Estado') + 'let cache = { cartas: {}, nomes: {} };\n' + trecho('/* ---------- 3. Scryfall', '/* ---------- 5. Ações');

const img = (n: string) => ({ small: `https://img/${n}-p.jpg`, normal: `https://img/${n}.jpg` });
const carta = (id: string, name: string, extra: Record<string, any> = {}): any => ({ id, name, type_line: 'Artifact', mana_cost: '{1}', oracle_text: 'x', set: 'tst', collector_number: id.replace(/\D/g, ''), image_uris: img(id), scryfall_uri: 'https://scryfall.com/' + id, ...extra });
const CATALOGO = [
  carta('c1', 'Sol Ring'),
  carta('c2', 'Lightning Bolt', { type_line: 'Instant' }),
  carta('c3', 'Delver of Secrets // Insectile Aberration', { type_line: 'Creature — Human Wizard // Creature — Human Insect', image_uris: undefined, oracle_text: undefined, set: 'isd', collector_number: '51',
    card_faces: [{ name: 'Delver of Secrets', type_line: 'Creature — Human Wizard', oracle_text: 'A', mana_cost: '{U}', power: '1', toughness: '1', image_uris: img('c3a') }, { name: 'Insectile Aberration', type_line: 'Creature — Human Insect', oracle_text: 'B', power: '3', toughness: '2', image_uris: img('c3b') }] }),
  // "prepare": duas faces, mas uma imagem só (como as aventuras)
  carta('c4', 'Studious Scholar // Quick Study', { type_line: 'Creature — Human Wizard // Sorcery', oracle_text: undefined, set: 'sos', collector_number: '12',
    card_faces: [{ name: 'Studious Scholar', type_line: 'Creature — Human Wizard', oracle_text: 'Prepare.', power: '2', toughness: '2' }, { name: 'Quick Study', type_line: 'Sorcery', oracle_text: 'Draw two cards.' }] }),
  // Universes Beyond: o nome que aparece na lista é o "de sabor", o oficial é outro
  carta('c5', 'Sephiroth, Fabled Soldier', { type_line: 'Legendary Creature — Human', flavor_name: 'Sephiroth, One-Winged Angel', set: 'fic', collector_number: '99' }),
  carta('c6', 'Fire // Ice', { type_line: 'Instant // Instant', image_uris: undefined, oracle_text: undefined, card_faces: [{ name: 'Fire', type_line: 'Instant', oracle_text: 'F', image_uris: img('c6a') }, { name: 'Ice', type_line: 'Instant', oracle_text: 'I', image_uris: img('c6b') }] }),
  carta('c7', 'Treasure', { type_line: 'Token Artifact — Treasure' }),
  carta('c8', 'Atraxa, Praetors’ Voice', { type_line: 'Legendary Creature — Phyrexian Angel Horror' })
];
const norm = (s: string) => s.toLowerCase().replace(/[’‘`]/g, "'").trim();

interface Registro { colecoes: any[][]; fuzzy: string[]; buscas: string[] }
function ambiente(opc: { semRede?: boolean; semFlavor?: boolean; semFuzzy?: boolean } = {}) {
  const reg: Registro = { colecoes: [], fuzzy: [], buscas: [] };
  const lista = [...CATALOGO];
  const porNome = (n: string) => lista.find(c => norm(c.name) === norm(n) || (c.card_faces || []).some((f: any) => norm(f.name) === norm(n)));
  const resp = (corpo: unknown, status = 200) => ({ ok: status < 400, status, json: async () => corpo });
  const fetch = async (url: string, init?: any) => {
    if (opc.semRede) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    if (u.pathname === '/cards/collection') {
      const ids = JSON.parse(init.body).identifiers; reg.colecoes.push(ids);
      const data: any[] = [], not_found: any[] = [];
      for (const i of ids) {
        const c = i.set ? lista.find(x => x.set === i.set && x.collector_number === i.collector_number) : porNome(i.name);
        if (c) data.push(c); else not_found.push(i);
      }
      return resp({ data, not_found });
    }
    if (u.pathname === '/cards/named') {
      const n = u.searchParams.get('fuzzy')!; reg.fuzzy.push(n);
      const c = opc.semFuzzy ? null : porNome(n);
      return c ? resp(c) : resp({ object: 'error' }, 404);
    }
    if (u.pathname === '/cards/search') {
      const q = u.searchParams.get('q')!; reg.buscas.push(q);
      if (q.includes('is:flavorname')) {
        const n = /"([^"]+)"/.exec(q)![1];
        const c = opc.semFlavor ? null : lista.find(x => x.flavor_name && norm(x.flavor_name) === norm(n));
        return c ? resp({ data: [c] }) : resp({ object: 'error' }, 404);
      }
      if (q.includes('t:token')) {
        const n = /!"([^"]+)"/.exec(q)![1];
        const achadas = lista.filter(x => /Token/.test(x.type_line) && norm(x.name) === norm(n));
        return achadas.length ? resp({ data: achadas }) : resp({ object: 'error' }, 404);
      }
    }
    return resp({}, 404);
  };
  const ctx: any = { fetch, crypto: (globalThis as any).crypto, setTimeout: (f: () => void) => { f(); return 0; }, String, Map, Set, URL, console };
  vm.createContext(ctx);
  vm.runInContext(codigo + '\nthis.__api = { lerLista, buscarNoScryfall, buscarFicha, montarFicha, idPorNome, faceFrontal, guardarCarta, getCache: () => cache };', ctx);
  return { api: ctx.__api, reg };
}

describe('leitura da decklist (Moxfield, Archidekt, Arena)', () => {
  const { api } = ambiente();
  const ler = (t: string) => JSON.parse(JSON.stringify(api.lerLista(t)));

  it('Moxfield: carta de dois nomes, set, numero e foil ficam separados do nome', () => {
    const [d, p, fi] = ler(['1 Delver of Secrets // Insectile Aberration (ISD) 51 *F*', '1 Studious Scholar // Quick Study (SOS) 12', '1 Sephiroth, One-Winged Angel (FIC) 99 *Foil*'].join('\n'));
    expect(d).toEqual({ nome: 'Delver of Secrets // Insectile Aberration', qtd: 1, cmd: false, set: 'isd', num: '51' });
    expect(p).toMatchObject({ nome: 'Studious Scholar // Quick Study', set: 'sos', num: '12' });
    expect(fi).toMatchObject({ nome: 'Sephiroth, One-Winged Angel', set: 'fic', num: '99' });
  });
  it('varios marcadores de foil, numeros com letra e colchetes do Archidekt', () => {
    const r = ler(['1 Path to Exile (MM3) 25 *F* *Foil*', '1 Forest (UNF) 123a', '1x Lightning Bolt [M11] 234', '2x Sol Ring [Ramp]'].join('\n'));
    expect(r.map((x: any) => [x.nome, x.qtd, x.set, x.num])).toEqual([
      ['Path to Exile', 1, 'mm3', '25'], ['Forest', 1, 'unf', '123a'], ['Lightning Bolt', 1, 'm11', '234'], ['Sol Ring', 2, '', '']]);
  });
  it('sem set nem numero: nome puro, inclusive "Fire // Ice" e nome com parenteses', () => {
    const r = ler(['Fire // Ice', '1 B.F.M. (Big Furry Monster)', '4 Lightning Bolt'].join('\n'));
    expect(r.map((x: any) => [x.nome, x.qtd, x.set])).toEqual([['Fire // Ice', 1, ''], ['B.F.M. (Big Furry Monster)', 1, ''], ['Lightning Bolt', 4, '']]);
  });
  it('comandante por secao ou marca; SB: e fora, MB: e do baralho; ignora comentarios', () => {
    const r = ler(['Commander', "1 Atraxa, Praetors' Voice (C16) 28", '', 'Deck', 'MB: 1 Sol Ring', 'SB: 1 Damping Sphere', '// comentario', '1 Forest *CMDR*', 'Sideboard', '1 Swamp'].join('\n'));
    expect(r.map((x: any) => [x.nome, x.cmd])).toEqual([["Atraxa, Praetors' Voice", true], ['Sol Ring', false], ['Forest', true]]);
  });
  it('a mesma carta em duas linhas soma e mantem o set da primeira que tinha', () => {
    const r = ler('1 Forest\n3 Forest (UNF) 5');
    expect(r).toEqual([{ nome: 'Forest', qtd: 4, cmd: false, set: 'unf', num: '5' }]);
  });
});

describe('importacao do Scryfall', () => {
  it('lote com impressao exata acha cartas de duas faces, prepare e nome de sabor sem apagar nada', async () => {
    const { api, reg } = ambiente();
    const itens = api.lerLista(['1 Delver of Secrets // Insectile Aberration (ISD) 51 *F*', '1 Studious Scholar // Quick Study (SOS) 12', '1 Sephiroth, One-Winged Angel (FIC) 99', '1 Sol Ring'].join('\n'));
    const r = await api.buscarNoScryfall(itens);
    expect(r).toEqual({ naoAchou: [], tokens: [] });
    expect(reg.colecoes).toHaveLength(1);
    expect(reg.colecoes[0][0]).toEqual({ set: 'isd', collector_number: '51' });
    expect(reg.colecoes[0][3]).toEqual({ name: 'Sol Ring' });
    expect(reg.fuzzy).toHaveLength(0);
    for (const n of ['Delver of Secrets // Insectile Aberration', 'Delver of Secrets', 'Studious Scholar // Quick Study', 'Studious Scholar', 'Sephiroth, One-Winged Angel']) expect(api.idPorNome(n), n).toBeTruthy();
    const c = api.getCache().cartas;
    expect(c[api.idPorNome('Delver of Secrets')].imgVerso).toBe('https://img/c3b.jpg'); // virar: tem verso
    expect(c[api.idPorNome('Studious Scholar')].imgVerso).toBe('');                       // prepare: imagem única
    expect(c[api.idPorNome('Studious Scholar')].texto).toContain('Draw two cards');
  });

  it('sem set: nome inteiro, so a face da frente ou so a de tras acham a mesma carta', async () => {
    const { api } = ambiente();
    const r = await api.buscarNoScryfall(api.lerLista('1 Delver of Secrets\n1 Fire // Ice\n1 Quick Study'));
    expect(r.naoAchou).toEqual([]);
    expect(api.idPorNome('Fire')).toBe(api.idPorNome('Fire // Ice'));
  });

  it('o lote nao achou: cai no fuzzy (nome inteiro, depois face da frente)', async () => {
    const { api, reg } = ambiente();
    const r = await api.buscarNoScryfall(api.lerLista('1 Delver of Secrts // Insectile Aberration'.replace('Secrts', 'Secrets') + ' (XXX) 7'));
    expect(r.naoAchou).toEqual([]);              // set/numero errados: acha pelo nome
    expect(reg.colecoes).toHaveLength(1);
    expect(reg.fuzzy.length).toBeGreaterThan(0);
  });

  it('nome de sabor (Universes Beyond) sem set: ultimo recurso is:flavorname', async () => {
    const { api, reg } = ambiente();
    const r = await api.buscarNoScryfall(api.lerLista('1 Sephiroth, One-Winged Angel'));
    expect(r.naoAchou).toEqual([]);
    expect(reg.buscas.some(q => q.includes('is:flavorname'))).toBe(true);
    expect(api.idPorNome('Sephiroth, One-Winged Angel')).toBeTruthy();
  });

  it('carta que nao existe vai para naoAchou; token e emblema saem do baralho', async () => {
    const { api } = ambiente();
    const r = await api.buscarNoScryfall(api.lerLista('1 Sol Ring\n1 Carta Que Nao Existe\n1 Treasure'));
    expect(r.naoAchou).toEqual(['Carta Que Nao Existe']);
    expect(r.tokens).toEqual(['Treasure']);
  });

  it('deck grande vai em lotes de 75 (nunca uma busca por carta)', async () => {
    const { api, reg } = ambiente();
    const nomes = Array.from({ length: 160 }, (_, i) => `1 Carta ${i}`).join('\n');
    const r = await api.buscarNoScryfall(api.lerLista(nomes));
    expect(reg.colecoes.map(l => l.length)).toEqual([75, 75, 10]);
    expect(r.naoAchou).toHaveLength(160);
  });

  it('sem internet: erro claro em vez de dizer que as cartas nao existem', async () => {
    const { api } = ambiente({ semRede: true });
    await expect(api.buscarNoScryfall(api.lerLista('1 Sol Ring'))).rejects.toThrow('sem-acesso');
  });

  it('cartas ja importadas nao vao de novo ao Scryfall', async () => {
    const { api, reg } = ambiente();
    await api.buscarNoScryfall(api.lerLista('1 Sol Ring'));
    await api.buscarNoScryfall(api.lerLista('1 Sol Ring'));
    expect(reg.colecoes).toHaveLength(1);
  });
});

describe('fichas durante a partida', () => {
  it('Tesouro (em portugues) vira a ficha real com tipo, texto e imagem; repetir usa a memoria', async () => {
    const { api, reg } = ambiente();
    const d = await api.buscarFicha('Tesouro');
    expect(d).toMatchObject({ nome: 'Treasure', tipo: 'Token Artifact — Treasure', img: 'https://img/c7.jpg' });
    await api.buscarFicha('Treasure');
    expect(reg.buscas).toHaveLength(1);
    const f = JSON.parse(JSON.stringify(api.montarFicha('Tesouro', '', '', d)));
    expect(f).toMatchObject({ nome: 'Treasure', pt: '', cor: 'C', tipo: 'Token Artifact — Treasure', img: 'https://img/c7.jpg' });
  });
  it('sem internet ou ficha desconhecida: devolve null e a mesa cria a ficha simples', async () => {
    expect(await ambiente({ semRede: true }).api.buscarFicha('Treasure')).toBeNull();
    const { api } = ambiente();
    expect(await api.buscarFicha('Nada')).toBeNull();
    expect(JSON.parse(JSON.stringify(api.montarFicha('Zumbi', '2/2', 'B', null)))).toEqual({ nome: 'Zumbi', pt: '2/2', cor: 'B' });
  });
  it('P/R pedido diferente do achado: sem imagem', () => {
    const { api } = ambiente();
    const dados = { nome: 'Soldier', tipo: 'Token Creature — Soldier', texto: '', pt: '1/1', cor: 'W', img: 'x', imgP: 'y', link: 'z' };
    const f = JSON.parse(JSON.stringify(api.montarFicha('Soldier', '3/3', 'W', dados)));
    expect(f.pt).toBe('3/3'); expect(f.img).toBeUndefined();
  });
});

describe('convite por vaga e preparacao a dois', () => {
  const PADRAO = 'https://padrao.exemplo';
  const abrir = (estado: any, sync: any = {}) => {
    const ctx: any = { URL, URLSearchParams, estado, sync, ui: {}, SERVIDOR_PADRAO: PADRAO, SEGREDO_OK: /^[A-Za-z0-9_-]{32,128}$/ };
    vm.createContext(ctx);
    vm.runInContext(trecho('function normalizarUrl', '// Segredo da partida') + trecho('function guardarBase', '// Cartas que a partida usa') + trecho('function lerConvite', '// Este aparelho entrou') + '\nthis.api = { guardarBase, juntarPreparacao, lerConvite };', ctx);
    return ctx.api;
  };
  const mesa = (a: any = {}, b: any = {}) => ({ fase: 'preparacao', jogadores: [{ id: 'a', nome: 'A', itens: [], ...a }, { id: 'b', nome: 'B', itens: [], ...b }] });
  const seg = 'x'.repeat(43);

  it('le o link: partida, vaga e servidor; recusa segredo curto e servidor sem https', () => {
    const { lerConvite } = abrir(mesa());
    expect(lerConvite(`#convite=${seg}&vaga=b`)).toEqual({ segredo: seg, vaga: 'b', url: PADRAO });
    expect(lerConvite(`#convite=${seg}&vaga=b&servidor=https%3A%2F%2Foutro.dev%2Fx`).url).toBe('https://outro.dev');
    expect(lerConvite(`#convite=${seg}&vaga=b&servidor=http%3A%2F%2Foutro.dev`).url).toBe('');
    expect(lerConvite('#convite=curto&vaga=b').segredo).toBe('');
    expect(lerConvite('#outra')).toBeNull();
  });
  it('cada um mexeu na sua vaga: ficam as duas mudancas, inclusive campo apagado', () => {
    const api = abrir(mesa({ itens: ['meu'] }), {});
    api.guardarBase(mesa({ capa: 'c' }));
    const { junto, mudou } = api.juntarPreparacao(mesa({ capa: 'c' }, { itens: ['dele'], entrou: 'agora' }));
    expect(mudou).toBe(true);
    expect(JSON.parse(JSON.stringify(junto.jogadores))).toEqual([{ id: 'a', nome: 'A', itens: ['meu'] }, { id: 'b', nome: 'B', itens: ['dele'], entrou: 'agora' }]);
  });
  it('partida ja comecou ou vagas mudaram: nao junta', () => {
    const api = abrir(mesa()); api.guardarBase(mesa());
    expect(api.juntarPreparacao({ ...mesa(), fase: 'jogo' })).toBeNull();
    expect(api.juntarPreparacao({ ...mesa(), jogadores: mesa().jogadores.slice(1) })).toBeNull();
  });
});
