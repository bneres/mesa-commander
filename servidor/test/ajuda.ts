// Ajudantes dos testes que falam com o Worker de verdade (via SELF) dentro do workerd.
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Estado } from '../src/tipos';
import { cartasDeExemplo, estadoEmJogo } from './fixtures';

export const BASE = 'https://mesa.teste';

export const api = (segredo: string, caminho = 'estado') => `${BASE}/api/${segredo}/${caminho}`;

export async function lerEstado(segredo: string, consulta = '') {
  const r = await SELF.fetch(api(segredo) + consulta);
  return { status: r.status, corpo: await r.json() as any };
}

export async function gravarEstado(segredo: string, base: number, estado: Estado = estadoEmJogo(), extra: Record<string, unknown> = {}) {
  const r = await SELF.fetch(api(segredo), {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ base, estado, ...extra })
  });
  return { status: r.status, corpo: await r.json() as any };
}

// Cria a partida como a mesa faz: primeiro PUT com base 0, mandando o cache de cartas.
export async function criarPartida(segredo: string, estado: Estado = estadoEmJogo()) {
  const r = await gravarEstado(segredo, 0, estado, { cartas: cartasDeExemplo });
  if (r.status !== 200) throw new Error('Não criou a partida: ' + JSON.stringify(r.corpo));
  return r.corpo.revisao as number;
}

// Conecta um cliente MCP de verdade (o mesmo SDK que o claude.ai usa) ao Worker.
export async function conectar(segredo: string, sufixo = '') {
  const transporte = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp/${segredo}${sufixo}`), {
    fetch: ((u: any, i: any) => SELF.fetch(u, i)) as typeof fetch
  });
  const cliente = new Client({ name: 'teste', version: '1.0.0' });
  await cliente.connect(transporte);
  return cliente;
}

export interface Resposta { texto: string; erro: boolean; json: any }
export async function chamar(cliente: Client, nome: string, args: Record<string, unknown> = {}): Promise<Resposta> {
  const r = await cliente.callTool({ name: nome, arguments: args }) as { content: { type: string; text: string }[]; isError?: boolean };
  const texto = r.content.map(c => c.text).join('\n');
  let json: any = null;
  try { json = JSON.parse(texto); } catch { /* resposta em texto simples */ }
  return { texto, erro: !!r.isError, json };
}

// Lê eventos SSE de uma Response aberta. proximo() espera o próximo evento "estado".
export function lerEventos(resp: Response) {
  const leitor = resp.body!.getReader();
  const decodificador = new TextDecoder();
  let pendente = '';
  return {
    async proximo(ms = 3000): Promise<{ revisao: number; autor: string }> {
      const limite = Date.now() + ms;
      for (;;) {
        const fim = pendente.indexOf('\n\n');
        if (fim >= 0) {
          const bloco = pendente.slice(0, fim); pendente = pendente.slice(fim + 2);
          const dados = bloco.split('\n').find(l => l.startsWith('data: '));
          if (bloco.includes('event: estado') && dados) return JSON.parse(dados.slice(6));
          continue;
        }
        const resto = limite - Date.now();
        if (resto <= 0) throw new Error('Nenhum evento chegou a tempo.');
        const r = await Promise.race([
          leitor.read(),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Nenhum evento chegou a tempo.')), resto))
        ]);
        if (r.done) throw new Error('A conexão de eventos foi fechada.');
        pendente += decodificador.decode(r.value, { stream: true });
      }
    },
    async fechar() { await leitor.cancel().catch(() => {}); }
  };
}

// Conecta no /ws como a mesa. proximo() espera a próxima mensagem; fechou resolve quando a conexão termina.
export async function ouvirWs(segredo: string, cabecalhos: Record<string, string> = {}) {
  const resp = await SELF.fetch(api(segredo, 'ws'), { headers: { upgrade: 'websocket', ...cabecalhos } });
  const ws = resp.webSocket;
  if (!ws) throw new Error('Não abriu o WebSocket: ' + resp.status);
  const fila: string[] = [];
  const esperando: ((m: string) => void)[] = [];
  ws.addEventListener('message', ev => { const m = String(ev.data); const p = esperando.shift(); if (p) p(m); else fila.push(m); });
  const fechou = new Promise<number>(ok => ws.addEventListener('close', ev => ok(ev.code)));
  ws.accept();
  const bruta = (ms = 3000) => fila.length ? Promise.resolve(fila.shift()!) : new Promise<string>((ok, erro) => {
    const t = setTimeout(() => { esperando.splice(esperando.indexOf(pronto), 1); erro(new Error('Nenhum aviso chegou a tempo.')); }, ms);
    const pronto = (m: string) => { clearTimeout(t); ok(m); };
    esperando.push(pronto);
  });
  return { ws, fechou, bruta, proximo: async (ms?: number) => JSON.parse(await bruta(ms)) as { revisao: number; autor: string }, fechar: () => ws.close(1000) };
}

// O Durable Object da partida (o nome dele é o hash do segredo, como no Worker).
export async function stubDaPartida(segredo: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(segredo));
  const nome = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  return env.PARTIDA.get(env.PARTIDA.idFromName(nome));
}
export { runInDurableObject };
