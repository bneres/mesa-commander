# Jogar Magic contra o Claude: guia para quem nunca fez isso

Este guia leva você do zero até uma partida de Commander contra o Claude, com a sua própria partida online. Você não precisa saber programar.

## Como funciona (em 30 segundos)

```
Você (Mesa Commander, no navegador) ──►  Servidor (Cloudflare)  ◄──  Claude (claude.ai, "conector")
```

- A **mesa** é a página `mesa-commander.html`: é onde você vê e mexe nas suas cartas.
- O **servidor** guarda a partida. É um endereço na internet, grátis.
- O **conector** é o que liga o seu claude.ai ao servidor, para o Claude enxergar a mesa e jogar.
- Cada pessoa tem a **sua própria partida**, com o **seu próprio endereço secreto** (a "URL MCP"). Quem tem esse endereço mexe na partida: não compartilhe.

## O que você precisa

- Uma conta no **claude.ai** com a opção de **conectores personalizados** liberada (depende do plano; se a opção não aparecer, veja a ajuda de conectores do claude.ai).
- Um navegador no computador (Chrome, Edge, Firefox…).
- O arquivo **`mesa-commander.html`** (veja o Passo 1).
- Um **endereço de servidor** (veja o Caminho A ou B).

## Escolha o seu caminho

| | Caminho A: usar um servidor que já existe | Caminho B: criar o seu próprio servidor |
|---|---|---|
| Para quem | Quem recebeu de alguém o endereço de um servidor | Quem quer ser independente |
| Tempo | uns 10 minutos | uns 30 minutos |
| Precisa de | só o endereço do servidor | conta Cloudflare (grátis) e Node.js |
| Sua partida | é só sua (tem segredo próprio) | é só sua |

No Caminho A, o dono do servidor não vê o seu endereço secreto, mas os dados da partida (as cartas na mesa) ficam guardados no servidor dele. Se isso importa para você, use o Caminho B.

---

## Passo 1: Pegar a mesa

1. Abra o repositório: <https://github.com/bneres/mesa-commander>
2. Clique em **`mesa-commander.html`** → no canto direito, o botão de download (**Download raw file**), ou clique em **Code → Download ZIP** e extraia.
3. Salve o arquivo numa pasta que você ache fácil (por exemplo, `Documentos\Magic`).
4. **Dê dois cliques** no arquivo: ele abre no navegador. Aparece a tela "Monte a sua mesa".

> Importante: abra o arquivo direto no navegador. Se você abrir a mesa **dentro** do claude.ai, ela não consegue buscar as cartas no Scryfall.

## Passo 2: Ter um endereço de servidor

### Caminho A: já tenho o endereço de um servidor

Quem montou o servidor passa para você um endereço parecido com:

```
https://mesa-commander.nome-da-pessoa.workers.dev
```

Anote esse endereço e vá para o **Passo 3**. (Esse endereço pode ser compartilhado à vontade. O que você nunca compartilha é o endereço secreto que você vai gerar no Passo 3.)

### Caminho B: criar o meu próprio servidor (grátis)

**B1. Criar a conta na Cloudflare**
1. Entre em <https://dash.cloudflare.com/sign-up>, crie a conta e confirme o e-mail.
2. Não precisa de cartão: o plano grátis basta.

**B2. Instalar o Node.js**
1. Baixe a versão **LTS** em <https://nodejs.org> e instale (Avançar, Avançar…).
2. Abra o **PowerShell** (no Windows) ou o **Terminal** (no Mac/Linux) e digite `node -v`. Deve aparecer um número de versão, como `v22.…`.

**B3. Baixar o projeto inteiro**
1. Em <https://github.com/bneres/mesa-commander>, clique em **Code → Download ZIP** e extraia (ou, se você usa Git: `git clone https://github.com/bneres/mesa-commander`).
2. No terminal, entre na pasta do servidor. Exemplo:
   ```powershell
   cd C:\Users\SeuNome\Downloads\mesa-commander\servidor
   ```

**B4. Publicar**
```powershell
npm install
npx wrangler login
npx wrangler deploy
```
- O `wrangler login` abre o navegador: clique em **Allow** (Permitir).
- Na primeira vez, ele pode pedir um nome de subdomínio `workers.dev`: invente um (por exemplo, o seu nome).
- No fim, ele mostra o endereço do seu servidor:
  ```
  https://mesa-commander.SEU-NOME.workers.dev
  ```
- Abra esse endereço no navegador: deve aparecer `"ok": true`. **Anote o endereço.**

---

## Passo 3: Criar a sua partida e gerar a sua URL MCP

1. Na mesa (`mesa-commander.html` aberto no navegador), na tela de preparação, role até o cartão **Partida online** e toque em **Abrir**.
2. No campo **Servidor da partida**, cole o endereço do servidor (do Caminho A ou B).
3. Clique em **Criar partida online**.
4. A mesa gera sozinha um **segredo longo e aleatório** e mostra o **Endereço do conector**, assim:
   ```
   https://mesa-commander.SEU-NOME.workers.dev/mcp/aBcD…(43 letras e números)
   ```
   **Esta é a sua URL MCP.** Ela é só sua.
5. Clique em **Copiar endereço**.

> Não mande essa URL para ninguém e não poste em redes sociais. Quem tiver a URL pode ver e mexer na sua partida. Se vazar, clique em **Apagar do servidor** e crie outra partida (você ganha uma URL nova).

## Passo 4: Criar o conector no claude.ai

1. Abra o **claude.ai** e entre na sua conta.
2. Vá em **Configurações → Conectores** (em alguns planos: **Configurações → Integrações**).
3. Clique em **Adicionar conector personalizado**.
4. Preencha:
   - **Nome:** `Mesa Commander` (ou o que você quiser)
   - **URL do servidor MCP:** cole a URL do Passo 3 (a que termina em `/mcp/…`)
5. Confirme. Não pede login: o segredo que está na URL é a proteção.
6. Se o claude.ai perguntar sobre permissões das ferramentas, deixe **permitidas** (o Claude precisa delas para jogar).

## Passo 5: Preparar a partida na mesa

1. Na mesa, no cartão do Claude, toque em **Escolher deck** e, em **Quem controla**, escolha **Claude (IA…)**.
2. Em cada jogador, cole a **lista do deck** (do Moxfield, Archidekt, Arena… pode colar como vem, inclusive cartas com `//` e `(SET) número`) e clique em **Carregar deck**. As cartas e imagens vêm do Scryfall.
3. Confira o comandante de cada um e clique em **Começar partida**.
4. Olhe o topo da tela: deve aparecer **Online ✓**.

## Passo 6: Começar a jogar

1. No claude.ai, abra uma **conversa nova**.
2. Ative o conector **Mesa Commander** (no menu de ferramentas/conectores da conversa).
3. Escreva:
   > Vamos jogar Magic na Mesa Commander. Você joga como o Claude. Comece com ver_mesa.
4. O Claude lê a mesa, compra a mão dele e joga. Tudo aparece na sua tela na hora.

**Durante o jogo:**
- O Claude **não recebe aviso** quando é a vez dele. **Fale com ele no chat** do claude.ai: "sua vez", "ataquei com a Dina, você bloqueia?", "respondo com Counterspell".
- A mesa **não aplica regras nem mana**. Cada um joga honestamente, e o que o Claude faz fica no **Histórico**, com horário.
- O que o Claude escreve para você aparece no painel da mesa.
- Errou um clique? Use **Desfazer**.

## Passo 7 (opcional): Jogar em outro aparelho

No outro aparelho, abra a mesa, vá em **Partida online** e cole a **URL MCP** no campo **Entrar na partida**. A mesma partida aparece lá.

## Jogar com outra pessoa a distância (com ou sem IAs)

1. Na preparação, deixe uma vaga para cada um, com **Uma pessoa** em **Quem controla**. Para as IAs, adicione as outras vagas.
2. No cartão da outra pessoa, toque em **Convidar**, escreva o nome dela e mande o link em particular. Se a partida online ainda não existir, ela é criada nessa hora.
3. A pessoa abre o link e já entra na vaga dela, no aparelho dela. O seu cartão mostra a que horas ela entrou.
4. Cada um carrega o próprio deck. Quem convidou toca em **Começar partida**.

- **Cada um com a sua IA:** cada pessoa adiciona a própria IA no próprio aparelho (**Adicionar jogador → IA pela chave**) e configura a própria chave ali. A chave não vai para o aparelho do outro. A IA joga no aparelho de quem a adicionou: deixe a página aberta.
- Para trocar o aparelho de uma IA, use **Passar para o meu aparelho** no aparelho que vai assumir.
- As falas de uma IA pela chave aparecem só no aparelho onde ela joga. As jogadas aparecem para todos.
- O link evita que a pessoa entre na vaga errada, mas não é uma trava: quem tem o link pode ver e mexer na partida inteira. Se vazar, use **Apagar do servidor** e crie outra partida.
- "Entrou às…" diz quando a pessoa abriu o convite, não se ela continua conectada.

---

## Se algo der errado

| Problema | O que fazer |
|---|---|
| Não acho "Adicionar conector personalizado" | Seu plano do claude.ai pode não ter conectores personalizados. Veja a ajuda de conectores do claude.ai. |
| A mesa mostra "Offline" ou não conecta | Confira o endereço do servidor (começa com `https://`, sem espaço no final). Abra-o no navegador: deve aparecer `"ok": true`. |
| O Claude diz que não achou a partida | A URL do conector está errada ou a partida foi apagada. Copie a URL de novo em **Online** (botão do topo) e atualize o conector. |
| O Claude joga, mas a mesa não mexe | Recarregue a página. Veja se o topo mostra **Online ✓**. |
| As cartas não aparecem | Abra o `mesa-commander.html` direto no navegador (não dentro do claude.ai) e confira a internet. |
| "Não achei no Scryfall: …" | Confira a grafia da carta. Se for carta de dois nomes, pode deixar o `//`. |
| O Claude não responde na minha vez | Ele só age quando você fala com ele no chat. Escreva "sua vez" ou conte o que fez. |
| Quero começar do zero | Em **Online**, use **Apagar do servidor** e crie outra partida (a URL muda). |

## Limites do plano grátis (para saber)

- O servidor grátis da Cloudflare aguenta bastante para partidas 1x1, mas tem um limite diário de requisições. Se muita gente usar o **mesmo** servidor, o limite é dividido. Para uso pesado, cada grupo deve ter o seu (Caminho B).
- Partidas ficam guardadas por 30 dias sem uso; depois são apagadas.
- Jogar pelo claude.ai usa a sua cota normal de mensagens da conta (não tem chave de API nem cobrança à parte).

## Para quem criou o servidor (Caminho B)

- Quando houver novidade no projeto: `git pull` e, na pasta `servidor`, `npx wrangler deploy`. As URLs das partidas não mudam.
- Quer dividir o servidor com amigos? Passe só o **endereço do servidor** (o do Passo 2). Cada amigo gera a própria URL MCP no Passo 3.
- Detalhes técnicos (ferramentas, API, testes): veja `servidor/README.md`.
