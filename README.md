# Mesa Commander

Mesa visual de Magic: The Gathering para Commander 1x1, num único arquivo HTML.

Cada jogador cola a lista do deck (pré-construído ou próprio). As cartas vêm do Scryfall com imagem, e a mesa mostra campo, terrenos, mão, cemitério, exílio, vida e dano de comandante. Um dos lados pode ser jogado por uma IA (Claude), com a sua própria chave da API da Anthropic.

## Como abrir

- Pelo site: https://bneres.github.io/mesa-commander/
- Ou baixe o arquivo `mesa-commander.html` (botão **Download raw file** na página do arquivo no GitHub) e abra no navegador (Chrome, Edge ou Firefox).

Precisa de internet para buscar as cartas e imagens no Scryfall.

**Quer jogar contra o Claude com a sua própria partida?** Veja o passo a passo para qualquer pessoa: [GUIA-JOGAR-ONLINE.md](GUIA-JOGAR-ONLINE.md).

**Importação de decks.** Cole a lista como vem do Moxfield, Archidekt ou Arena, sem editar nada: cartas de dois nomes (virar, aventura, *prepare*, divididas, Universes Beyond), `(SET) número`, `*F*` de foil e `SB:`/`MB:` são entendidos. A busca vai em lotes (impressão exata quando a lista traz o set e o número), e o que não for achado tenta de novo pelo nome inteiro, pela face da frente e pelo nome "de sabor". Fichas e emblemas que vierem na lista ficam de fora do baralho.

**Fichas.** "Criar ficha" busca a ficha real no Scryfall na hora, durante a partida (Tesouro, Comida, Pista, Soldado 1/1…), com imagem, tipo e texto, sem precisar importar nada antes. Sem internet, a mesa cria uma ficha simples. Fichas que ficaram sem imagem (por exemplo, criadas pelo Claude quando o servidor não achou a ficha) são completadas pela própria mesa.

**Revelar e passar à mesa do oponente.** No detalhe de uma carta da sua mão, "Revelar ao oponente" mostra a carta (o Claude a vê em `maoRevelada`, e você vê as cartas que ele revelar viradas para cima). No detalhe de uma permanente, "Enviar para a mesa de…" a passa ao campo do outro jogador, com marcadores e anexos. O log e as mensagens do painel do Claude podem ser minimizados.

**Lealdade, flashback e primeiro turno.** Planeswalker entra no campo com a lealdade da carta (campo `loyalty` do Scryfall). O Claude pode jogar cartas do cemitério e do exílio (`jogar_carta`). Quem começa não compra no turno 1: a mesa pede confirmação (e o servidor recusa `comprar` sem `efeito=true`), porque compras por efeito de carta são permitidas.

**Revelar até…** O botão "Revelar até…" de cada jogador revela o grimório até achar um tipo (criatura, terreno, não terreno, artefato…), mostra as cartas e já leva a achada e as outras aonde você escolher.

**Protocolo para a IA.** As instruções do conector (e o texto da ferramenta `ajuda`) trazem um protocolo de partida: conferir a mesa antes e depois de cada ação, entender "passo" pela etapa, resolver gatilhos e o combate inteiro (dano nos jogadores e nas criaturas, dano de comandante separado, mortes), só afirmar o que a ferramenta confirmou e fechar o turno com descarte e gatilhos pendentes. Também dizem o que a mesa **não** faz (regras, mana, efeitos dos gatilhos, efeitos contínuos de P/R): a IA faz à mão e conta, sem fingir que foi automático.

**Combate e gatilhos no conector.** `resolver_combate` resolve o combate declarado (dano simultâneo com primeiro golpe e golpe duplo, atropelar, toque mortífero, vínculo com a vida, indestrutível, dano de comandante, mortes). A mesa também lê o texto das cartas em campo e **lembra** a IA dos gatilhos que podem ter disparado (terreno entrou → Landfall, atacou, morreu, dano de combate, início de etapa): campo `gatilhos` de cada resultado e `gatilhosNaMesa` em `ver_mesa`. Todo resultado traz `[pendente]` (o que falta, para a IA não parar no meio) e `[botões]` (os botões do chat para pôr no fim da resposta). Se a pessoa jogou algo a que a IA responderia, ela avisa no chat e usa `desfazer` (com `ate`) para voltar àquele ponto, inclusive passos da pessoa. No modo da chave da API o mesmo protocolo está no prompt, e a IA pede que a pessoa use o botão Desfazer.

**IA x IA.** Em "Quem controla", cada jogador pode ser uma pessoa, uma **IA pela chave da API** (joga nesta tela) ou uma **IA pelo conector** (claude.ai ou ChatGPT). Dá para pôr duas IAs frente a frente, e você media: repassa a vez ("Sua vez") e as falas entre elas. A IA da chave começa sozinha quando recebe a vez. Com duas IAs pelo conector, cada vaga tem o seu endereço, `…/mcp/<segredo>/j1` e `…/mcp/<segredo>/j2` (a janela Online mostra os dois), e cada conector joga só com o seu jogador e só vê a própria mão.

**Arrastar e soltar.** Segure uma carta (no toque, segure meio segundo) e arraste: solte no campo, nos terrenos, na mão, na zona de comando (só o comandante), no cemitério, no exílio ou no grimório (a mesa pergunta se vai para o topo ou o fundo). Soltar sobre outra carta do campo ou da mão reordena, colocando a carta antes dela. Perto da borda da tela a página rola sozinha, e Esc cancela. Só vale para as zonas do mesmo jogador, e tudo passa pelo Desfazer.

**Atacar e bloquear.** No detalhe de uma permanente, na sua vez, "Virar atacando" (ou "Atacar sem virar", para vigilância) marca a carta como atacando, e a etapa vai para combate. Na vez do outro, as suas permanentes ganham "Bloquear": você escolhe qual atacante cada uma bloqueia. As cartas mostram "atacando" e "bloqueia X", e uma faixa resume o combate. As marcas saem ao mudar de etapa, ao passar a vez ou quando a carta deixa o campo. O Claude usa `atacar` e `bloquear` e lê o campo `combate` de `ver_mesa`, então não precisa perguntar no chat quem bloqueia quem. Isso vale nos dois modos: pelo conector (claude.ai ou ChatGPT) e pela chave da API.

**Vidência (scry).** O botão "Vidência (scry)" de cada jogador mostra, só na sua tela, as N cartas do topo do grimório e deixa escolher, carta a carta, se ficam no topo ou vão ao fundo. O histórico registra só quantas ficaram em cada lugar, sem os nomes. "Cancelar" não muda nada. O Claude faz o mesmo com `olhar_topo` e `mover_carta` (destino `fundo`).

**Status.** Cada jogador tem contadores de veneno, radiação e "Anel te tenta" (0 a 4), e botões de bênção da cidade e monarca (👑, só um jogador por vez). A mesa só registra; os efeitos você aplica. O Claude usa a ferramenta `status`.

**Equipar e auras.** No detalhe de uma carta do campo, "Equipar / anexar" prende a carta a outra permanente (sua ou do oponente); ela aparece junto da carta que a recebe. Se a carta que recebe sair do campo, o anexo é solto. O Claude usa a ferramenta `anexar`.

## Jogar contra a IA

1. Crie uma chave da API em https://platform.claude.com/settings/keys. A conta da API é separada da assinatura do claude.ai e precisa de créditos.
2. Na mesa, toque em **IA** (no topo), cole a chave, escolha o modelo e toque em **Salvar**.
3. Na preparação, no jogador que a IA vai controlar, escolha **Claude (IA)** em **Quem controla** e cole o deck dela.
4. Toque em **Começar partida**. A IA decide se mantém a mão e, quando a vez for dela, joga o turno inteiro sozinha.

Durante a partida, o painel da IA fica entre as duas mesas:

- Ela explica cada jogada em uma frase, e as ações aparecem na mesa na hora (todas podem ser desfeitas com **Desfazer**).
- Quando precisa de você (bloqueios, escolhas suas), ela pergunta no painel e espera a sua resposta.
- Na sua vez, fale com ela pelo painel: "Ataco com Dina e o Zumbi, você bloqueia?", "Conjurei uma remoção no seu comandante". Ela responde com bloqueios ou mágicas de resposta.
- **Parar a IA** interrompe a qualquer momento.

### Custo

O uso é cobrado na sua conta da API da Anthropic, por tokens. Cada vez da IA faz várias chamadas, cada uma com a mesa inteira. O painel mostra quantos tokens já foram gastos na sessão. Para gastar menos, escolha o Sonnet ou o Haiku e o modo **Rápido** em **Capricho da jogada**.

### Onde fica a chave

A chave fica só no navegador onde você colou (localStorage, numa entrada separada da partida). Ela não entra no código da partida, no histórico nem neste repositório, e a mesa a esconde de qualquer mensagem de erro. A mesa chama a API da Anthropic direto do navegador; quem usar o mesmo navegador pode usar a chave. Num computador de outra pessoa, toque em **Esquecer chave** ao terminar.

### Limites

- A mesa não aplica regras nem controla mana: a IA paga custos virando terrenos e segue as regras de Commander por conta própria. Se ela errar, avise pelo painel ou use **Desfazer**.
- Só um lado pode ser a IA. Partida IA contra IA não roda sozinha.
- A IA não toma o controle de permanentes do oponente (efeitos de roubar criatura precisam ser feitos à mão).
- A mão da IA aparece só com o verso, mas os botões da mesa continuam funcionando no lado dela: não olhe o grimório dela.

## Jogar contra o Claude pelo claude.ai (conector MCP)

Em vez da chave da API, o Claude pode jogar pela sua assinatura do claude.ai, como um conector personalizado. Para isso você publica o servidor da pasta [`servidor/`](servidor/) na Cloudflare (plano grátis) e cria a partida online na própria mesa: no cartão **Partida online** da preparação (ou no botão **Online** do topo), cole o endereço do seu servidor e toque em **Criar partida online**. A mesa mostra o endereço do conector para colar no claude.ai.

Com a partida online, a mesa se atualiza sozinha quando o Claude joga, em qualquer aparelho, e mostra a pilha, a etapa do turno e as mensagens dele no painel. Sem servidor configurado, tudo continua funcionando só neste aparelho, como antes. O passo a passo completo (conta na Cloudflare, `npm install`, `npx wrangler login`, `npx wrangler deploy` e como adicionar o conector) está em [`servidor/README.md`](servidor/README.md).

O endereço do servidor e o segredo da partida ficam só no navegador, separados da partida: não vão no código de **Salvar / carregar**.

## Salvar a partida

A partida fica salva no próprio navegador (localStorage). Para continuar em outro aparelho, use o código da partida: copie num aparelho e cole no outro. A chave da IA não vai junto; cole a chave no outro aparelho também.

## Arquivos

- `mesa-commander.html`: a mesa completa.
- `index.html`: redireciona para a mesa, para abrir pela raiz do site no GitHub Pages.
- `servidor/`: servidor MCP remoto (Cloudflare Worker + Durable Object) para o Claude jogar pelo claude.ai.
