// Testes rodando dentro do workerd (o mesmo motor do "wrangler dev"), com Durable Objects reais.
// O isolamento de armazenamento por teste fica desligado (não funciona com Durable Objects em
// SQLite nesta versão do pool); em troca, cada teste usa uma partida (segredo) só dele.
import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    include: ['test/**/*.test.ts'],
    poolOptions: {
      workers: {
        singleWorker: true,
        isolatedStorage: false,
        wrangler: { configPath: './wrangler.toml' }
      }
    }
  }
});
