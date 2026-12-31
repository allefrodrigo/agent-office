# Dois computadores, um escritório

Do seu Mac, veja e comande os agentes do Agent Office que roda no seu PC (ou o contrário). Todo pareamento começa só vendo. Comandar, você libera na tela do outro computador.

## Antes

- O mesmo Agent Office, na mesma versão, nos dois computadores.
- O [Tailscale](https://tailscale.com/download) instalado e conectado nos dois, **com a mesma conta**.

Nenhuma porta fica aberta na internet nem na sua rede. Não é preciso mexer no firewall.

## Parear

1. No computador que vai **ser visto**: Configurações → Computadores → **Aceitar um computador**. Aparece um código, que vale 5 minutos.
2. No computador que vai **ver**: Configurações → Computadores → **Conectar a um computador**. Escolha o outro na lista e digite o código.
3. De volta ao primeiro: marque os andares que ele pode ver e clique em **Deixar ver**. O que você não marcar fica escondido, e um andar novo também nasce escondido.

Leia o código na tela. Não o mande por mensagem.

Para ver nos dois sentidos, abra "Mostrar também este escritório para ele" antes de conectar. O outro computador pergunta se quer mostrar os seus andares lá. Dá também para ligar depois, em **Deixar … ver este escritório**.

## Liberar o comando

No computador que vai **receber ordens**: Configurações → Computadores → no cartão do outro, em **O que … pode fazer neste escritório**:

| Nível | O outro computador pode |
|---|---|
| Ver | Ver os andares marcados e andar por eles |
| Conversar | Mandar mensagem e arquivo, ler a conversa, interromper |
| Comandar | Chamar e dispensar agentes, permitir ou negar pedidos, ver o diff e commitar |

**Atenção:** em "Comandar", quem usar aquele computador roda comandos neste, com o seu usuário. Só libere para um computador seu. Para cortar, volte para "Ver": vale na hora.

## Usar

- **Chamar um agente lá:** tecle `N` e escolha o computador em **Onde**.
- **Conversar, permitir, negar, commitar:** clique no agente. O que espera por você também aparece na caixa de entrada (`I`), com o nome do computador.
- **Seu boneco** anda no andar de lá, com o seu nome e o do computador. O de lá aparece aqui.
- **Terminou com este computador fechado?** O resultado espera e aparece quando você volta.

- **Elevador:** os andares do outro computador ficam num grupo com o nome dele. O ponto verde diz que está conectado.
- **No andar de lá:** uma faixa colorida no topo lembra onde você está.
- **Avisos:** você recebe a notificação quando um agente de lá termina ou espera uma resposta.
- **Seus agentes não sobem para lá.** Quem precisa de você espera na própria mesa até você voltar.

## O que o outro computador vê

| Vê | Não vê |
|---|---|
| Nome, logo e cor dos andares marcados | Andares que você não marcou |
| Agentes desses andares, com aparência e status | Contas do Claude e gastos |
| O que cada um faz agora: "Lendo app.ts", "Rodando um comando" | O comando, a busca e o endereço da página |
| O título do pedido, o texto do resultado e o nome da tarefa de cada ajudante | A pasta do projeto, a branch e a conversa |
| Que um agente parou com um problema | O texto do erro |

O resultado e o nome da tarefa vão como o agente escreveu. Se puderem citar uma senha, não marque aquele andar.

Com "Conversar" ou "Comandar", ele lê também a conversa inteira dos agentes desses andares, com o que eles leram antes. Com "Comandar", lê os pedidos inteiros e os diffs.

## O que só se faz no computador do agente

- Comandos com `!` ou `/`. Um `@` que aponte para fora da pasta do projeto vira texto comum.
- "Sempre permitir", "Sem pedir nada" e "Descartar".
- Contas, configurações, backups, CRM, reuniões e bots do Chat.

Um agente que recebeu ordens de outro computador não mexe nos bots nem lê reuniões até você limpar a conversa dele.

## Parar

- **Pausar:** enquanto alguém vê o seu escritório, uma faixa no topo diz quem é, com o botão **Pausar**. Os pareamentos ficam.
- **Esquecer:** em Configurações → Computadores. A conexão cai na hora, e voltar exige um código novo.

## Não conectou?

| O que aparece | O que fazer |
|---|---|
| Fora do ar | O computador está desligado, dormindo ou fora do Tailscale |
| App fechado | Abra o Agent Office de lá, ou tire a pausa do acesso |
| Sem permissão | O outro lado desligou o seu acesso ou esqueceu este computador |
| Versões diferentes | Atualize o Agent Office nos dois |
| Andares escondidos aqui, sem você pedir | A janela caiu com eles na tela. Clique em **Tentar agora** |
| A lista de computadores está vazia | Entre no Tailscale com a mesma conta nos dois |
| O Tailscale pede para ligar o Serve | Clique em "Abrir a página do Tailscale que resolve" e autorize |

O escritório tenta reconectar sozinho. **Tentar agora** apressa.
