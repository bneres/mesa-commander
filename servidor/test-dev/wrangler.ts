// Sobe e derruba um "wrangler dev" para os testes de ponta a ponta.
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';

export interface Servidor { url: string; parar(): Promise<void>; log(): string }

function portaLivre(): Promise<number> {
  return new Promise((ok, erro) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
    s.on('error', erro);
  });
}

// config: outro arquivo de configuração (usado para subir a versão de teste da partida)
// persistDir: pasta onde o Durable Object local grava (mesma pasta = mesma partida depois de reiniciar)
export async function iniciarWrangler(persistDir: string, config = 'wrangler.toml'): Promise<Servidor> {
  const porta = await portaLivre();
  let saida = '';
  const proc: ChildProcess = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--config', config, '--port', String(porta), '--ip', '127.0.0.1', '--persist-to', persistDir, '--log-level', 'info'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    detached: !windows, stdio: ['ignore', 'pipe', 'pipe']
  });
  proc.stdout!.on('data', d => { saida += d; });
  proc.stderr!.on('data', d => { saida += d; });
  const url = `http://127.0.0.1:${porta}`;
  const limite = Date.now() + 90_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error('O wrangler dev fechou ao iniciar:\n' + saida);
    try { if ((await fetch(url + '/saude')).ok) break; } catch { /* ainda subindo */ }
    if (Date.now() > limite) { matar(proc); throw new Error('O wrangler dev não ficou pronto a tempo:\n' + saida); }
    await new Promise(r => setTimeout(r, 400));
  }
  return {
    url, log: () => saida,
    parar: () => new Promise(ok => { proc.once('exit', () => ok()); matar(proc); setTimeout(ok, 5000); })
  };
}

// Apaga a pasta temporária. No Windows ela pode seguir presa por um instante depois de o servidor sair:
// sobrar uma pasta temporária não é motivo para o teste falhar.
export function limpar(pasta: string) {
  try { rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* fica para o sistema limpar */ }
}

function matar(proc: ChildProcess) {
  // no Windows não há grupo de processos: encerra o wrangler e os filhos dele pelo número
  if (windows) { spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); return; }
  try { process.kill(-proc.pid!, 'SIGTERM'); } catch { /* já tinha terminado */ }
}
