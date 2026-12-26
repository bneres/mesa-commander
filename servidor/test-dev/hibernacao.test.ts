// A partida dorme com a mesa conectada e, ao acordar, avisa a mesma conexão. Roda num "wrangler dev"
// porque o simulador do "npm test" impede a hibernação de propósito.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cartasDeExemplo, estadoEmJogo } from '../test/fixtures';
import { iniciarWrangler, limpar, type Servidor } from './wrangler';

const persistencia = mkdtempSync(join(tmpdir(), 'mesa-hiberna-'));
const dormir = (ms: number) => new Promise(r => setTimeout(r, ms));
const DORME_APOS = 14_000; // a hibernação vem depois de 10 s sem atividade
let srv: Servidor;

beforeAll(async () => { srv = await iniciarWrangler(persistencia, 'test-dev/wrangler.observada.toml'); });
afterAll(async () => { await srv?.parar(); limpar(persistencia); });

async function partida() {
  const segredo = 'hib-' + crypto.randomUUID().replace(/-/g, '') + 'abcdef';
  const pedir = async (init?: RequestInit, consulta = '') => {
    const r = await fetch(`${srv.url}/api/${segredo}/estado${consulta}`, init);
    return { instancia: r.headers.get('x-instancia'), corpo: await r.json() as any };
  };
  const gravar = (base: number, estado: unknown, extra = {}) =>
    pedir({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base, estado, ...extra }) });
  const criada = await gravar(0, estadoEmJogo(), { cartas: cartasDeExemplo });
  return { segredo, pedir, gravar, instancia: criada.instancia };
}
async function mesaConectada(segredo: string) {
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}/api/${segredo}/ws`);
  const recebidas: string[] = []; let fechada = false;
  ws.onmessage = ev => { recebidas.push(String(ev.data)); };
  ws.onclose = () => { fechada = true; };
  const ate = async (n: number) => { for (let i = 0; i < 50 && recebidas.length < n; i++) await dormir(100); return recebidas.slice(); };
  await ate(1);
  return { ws, ate, fechada: () => fechada };
}

describe('hibernação com a mesa aberta e parada', () => {
  it('dorme com 2 mesas conectadas (mesmo com ping) e avisa as duas quando a IA joga', async () => {
    const p = await partida();
    const a = await mesaConectada(p.segredo), b = await mesaConectada(p.segredo);
    await dormir(5000); a.ws.send('ping'); // não pode acordar nem adiar o sono
    expect((await a.ate(2))[1]).toBe('pong');
    await dormir(DORME_APOS - 5000);
    const claude = new Client({ name: 'hibernacao', version: '1.0.0' });
    await claude.connect(new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp/${p.segredo}`)));
    const r = await claude.callTool({ name: 'ajustar_vida', arguments: { jogador: 'oponente', delta: -3 } }) as any;
    expect(!!r.isError).toBe(false);
    expect(JSON.parse((await a.ate(3))[2])).toEqual({ revisao: 2, autor: 'claude' });
    expect(JSON.parse((await b.ate(2))[1])).toEqual({ revisao: 2, autor: 'claude' });
    const depois = await p.pedir(undefined, '?cache=1');
    expect(depois.instancia).not.toBe(p.instancia); // dormiu de verdade
    expect(depois.corpo.estado.jogadores[0].vida).toBe(37);
    expect(Object.keys(depois.corpo.cartas).sort()).toEqual(Object.keys(cartasDeExemplo).sort());
    // o desfazer também atravessa o sono
    await dormir(DORME_APOS);
    const d = await claude.callTool({ name: 'desfazer', arguments: {} }) as any;
    expect(!!d.isError).toBe(false);
    const fim = await p.pedir();
    expect(fim.instancia).not.toBe(depois.instancia);
    expect(fim.corpo.estado.jogadores[0].vida).toBe(40);
    // conexões abertas antes do sono também são encerradas ao apagar
    await fetch(`${srv.url}/api/${p.segredo}`, { method: 'DELETE' });
    // (no servidor local o fechamento leva uns 10 s para chegar ao cliente, dormindo ou não)
    for (let i = 0; i < 200 && !(a.fechada() && b.fechada()); i++) await dormir(100);
    expect([a.fechada(), b.fechada()]).toEqual([true, true]);
    await claude.close();
  });

  it('comparação: a conexão antiga (SSE) não deixa dormir', async () => {
    const p = await partida();
    const ctl = new AbortController();
    const resp = await fetch(`${srv.url}/api/${p.segredo}/eventos`, { signal: ctl.signal });
    await resp.body!.getReader().read();
    await dormir(DORME_APOS);
    expect((await p.pedir()).instancia).toBe(p.instancia);
    ctl.abort();
  });
});
