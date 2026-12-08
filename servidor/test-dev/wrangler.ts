// Sobe e derruba um "wrangler dev" para os testes de ponta a ponta.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

export interface Servidor { url: string; parar(): Promise<void>; log(): string }

function portaLivre(): Promise<number> {
  return new Promise((ok, erro) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
    s.on('error', erro);
  });
}

// persistDir: pasta onde o Durable Object local grava (mesma pasta = mesma partida depois de reiniciar)
export async function iniciarWrangler(persistDir: string): Promise<Servidor> {
  const porta = await portaLivre();
  let saida = '';
  const proc: ChildProcess = spawn('npx', ['wrangler', 'dev', '--port', String(porta), '--ip', '127.0.0.1', '--persist-to', persistDir, '--log-level', 'info'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    detached: true, stdio: ['ignore', 'pipe', 'pipe']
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

function matar(proc: ChildProcess) {
  try { process.kill(-proc.pid!, 'SIGTERM'); } catch { /* já tinha terminado */ }
}
