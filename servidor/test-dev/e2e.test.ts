// Ponta a ponta com "wrangler dev": a mesa (HTTP) e o Claude (cliente MCP oficial) falando com o
// mesmo Durable Object local, inclusive depois de reiniciar o servidor.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cartasDeExemplo, estadoEmJogo } from '../test/fixtures';
import { iniciarWrangler, type Servidor } from './wrangler';

const segredo = 'e2e-' + crypto.randomUUID().replace(/-/g, '') + 'abcdef';
const persistencia = mkdtempSync(join(tmpdir(), 'mesa-e2e-'));
let srv: Servidor;

const mesa = async (caminho: string, init?: RequestInit) => {
  const r = await fetch(`${srv.url}/api/${segredo}/${caminho}`, init);
  return { status: r.status, corpo: await r.json() as any };
};
const gravar = (base: number, estado: unknown, extra = {}) =>
  mesa('estado', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base, estado, ...extra }) });

async function conectarClaude() {
  const c = new Client({ name: 'e2e', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp/${segredo}`)));
  return c;
}
const chamar = async (c: Client, nome: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name: nome, arguments: args }) as any;
  return { erro: !!r.isError, texto: r.content.map((x: any) => x.text).join('\n') as string };
};

beforeAll(async () => { srv = await iniciarWrangler(persistencia); });
afterAll(async () => { await srv?.parar(); rmSync(persistencia, { recursive: true, force: true }); });

describe('wrangler dev: mesa e Claude na mesma partida', () => {
  it('a mesa cria a partida e o Claude joga pelo conector', async () => {
    expect((await mesa('estado')).status).toBe(404);
    expect((await gravar(0, estadoEmJogo(), { cartas: cartasDeExemplo })).corpo.revisao).toBe(1);

    const claude = await conectarClaude();
    const { tools } = await claude.listTools();
    expect(tools.map(t => t.name)).toEqual(expect.arrayContaining(['ver_mesa', 'jogar_carta', 'passar_vez', 'mensagem']));

    const vista = JSON.parse((await chamar(claude, 'ver_mesa')).texto);
    expect(vista.voce.mao).toHaveLength(5);
    const bolt = vista.voce.mao.find((c: any) => c.nome === 'Lightning Bolt').uid;
    expect((await chamar(claude, 'jogar_carta', { uid: bolt, destino: 'pilha', alvo: 'o jogador Bielan' })).erro).toBe(false);
    await chamar(claude, 'mensagem', { texto: 'Lançando um raio em você.' });

    const { corpo } = await mesa('estado');
    expect(corpo.revisao).toBe(3);
    expect(corpo.estado.pilha[0]).toMatchObject({ uid: bolt, alvo: 'o jogador Bielan' });
    expect(corpo.estado.mensagens[0].texto).toBe('Lançando um raio em você.');
    expect(corpo.estado.log[1]).toMatch(/^\d\d:\d\d · T1 · Claude \(conector\): jogou Lightning Bolt/);
    await claude.close();
  });

  it('a mesa recebe o aviso (SSE) quando o Claude joga e nao sobrescreve a jogada dele', async () => {
    const ctl = new AbortController();
    const resp = await fetch(`${srv.url}/api/${segredo}/eventos`, { signal: ctl.signal });
    const leitor = resp.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const proximo = async (): Promise<any> => {
      for (;;) {
        const i = buf.indexOf('\n\n');
        if (i >= 0) { const bloco = buf.slice(0, i); buf = buf.slice(i + 2); const d = bloco.split('\n').find(l => l.startsWith('data: ')); if (d && bloco.includes('event: estado')) return JSON.parse(d.slice(6)); continue; }
        const r = await Promise.race([leitor.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('sem evento')), 5000))]);
        if (r.done) throw new Error('fechou');
        buf += dec.decode(r.value, { stream: true });
      }
    };
    try {
      const atual = await mesa('estado');
      expect(await proximo()).toEqual({ revisao: atual.corpo.revisao, autor: 'servidor' });
      const claude = await conectarClaude();
      await chamar(claude, 'ajustar_vida', { jogador: 'oponente', delta: -3, motivo: 'Lightning Bolt' });
      const ev = await proximo();
      expect(ev).toEqual({ revisao: atual.corpo.revisao + 1, autor: 'claude' });
      // a mesa ainda estava na revisao anterior: seu PUT e recusado e ela recebe a jogada do Claude
      const velho = estadoEmJogo(); velho.jogadores[0].vida = 99;
      const conflito = await gravar(atual.corpo.revisao, velho);
      expect(conflito.status).toBe(409);
      expect(conflito.corpo.estado.jogadores[0].vida).toBe(37);
      await claude.close();
    } finally { ctl.abort(); }
  });

  it('a partida sobrevive a uma reinicializacao do servidor (Durable Object em disco)', async () => {
    const antes = await mesa('estado', {});
    await srv.parar();
    srv = await iniciarWrangler(persistencia);
    const depois = await mesa('estado?cache=1');
    expect(depois.status).toBe(200);
    expect(depois.corpo.revisao).toBe(antes.corpo.revisao);
    expect(depois.corpo.estado).toEqual(antes.corpo.estado);
    expect(Object.keys(depois.corpo.cartas)).toEqual(expect.arrayContaining(['c-raio', 'c-dina']));
    // e o Claude continua jogando de onde parou
    const claude = await conectarClaude();
    const vista = JSON.parse((await chamar(claude, 'ver_mesa')).texto);
    expect(vista.oponente.vida).toBe(37);
    expect(vista.pilha).toHaveLength(1);
    await claude.close();
  });

  it('sem segredo valido o servidor recusa', async () => {
    expect((await fetch(`${srv.url}/mcp`, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`${srv.url}/mcp/curto`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${srv.url}/api/${'z'.repeat(43)}/estado`)).status).toBe(404);
  });
});
