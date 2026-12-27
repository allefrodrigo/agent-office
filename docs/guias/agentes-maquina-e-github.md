# Ajustar agentes, liberar a máquina e acompanhar o GitHub

Este guia mostra como:

- [mudar um agente que já existe](#mudar-um-agente-que-já-existe): nome, modelo, permissões e tamanho da memória;
- [duplicar um agente](#duplicar-um-agente) e [chamar de volta quem já trabalhou](#chamar-de-volta-quem-já-trabalhou);
- [recolher os botões do topo](#recolher-os-botões-do-topo);
- [liberar RAM](#liberar-ram) e [liberar CPU](#liberar-cpu) do computador;
- [ver issues e PRs abertos](#ver-issues-e-prs-do-github) sem sair do escritório.

As imagens usam dados de exemplo. Os motivos técnicos estão nas decisões [0020](../adr/0020-editar-agente-com-a-sessao-aberta.md), [0021](../adr/0021-liberar-ram-e-cpu.md), [0022](../adr/0022-github-pelo-gh.md) e [0023](../adr/0023-duplicar-e-chamar-de-volta.md).

## Mudar um agente que já existe

Clique no agente e abra os detalhes do cartão pela seta no canto direito.

![Cartão do agente com o nome, as etiquetas de modelo e permissões e a linha da Memória](../img/cartao-agente.jpg)

| Para mudar | Faça assim |
| --- | --- |
| Nome | Clique no nome e digite (até 40 letras). Enter ou um clique fora salva; Esc cancela. Funciona também com o cartão recolhido. |
| Modelo | Clique na etiqueta do modelo e escolha. |
| Permissões | Clique na etiqueta das permissões e escolha. |
| Tamanho da memória | Clique na etiqueta da linha **Memória** e escolha. |

A conversa continua de onde está, e dá para mudar com o agente trabalhando. Se o Claude Code recusar uma mudança, um aviso explica o motivo e ela não fica salva.

Os bots do Chat mudam do mesmo jeito. A mudança fica gravada no bot e vale para as próximas rodadas. Os mesmos ajustes estão no perfil dele, no Chat.

### Permissões

![Menu de permissões aberto na etiqueta do cartão](../img/cartao-permissoes.jpg)

**Sem pedir nada** roda qualquer comando sem perguntar, então tem regras próprias:

- pede confirmação antes de ligar;
- só liga com o agente parado e sem nada em segundo plano, porque a sessão precisa ser reaberta;
- não existe para bots nem para orquestradores.

### Tamanho da memória

![Menu de tamanho da memória, com 200 mil tokens escolhido](../img/cartao-memoria.jpg)

O tamanho é até onde a conversa cresce antes de o Claude Code compactá-la sozinho. Um tamanho menor gasta menos por mensagem; um maior lembra mais, até o limite do modelo. A porcentagem da linha **Memória** é calculada sobre o tamanho escolhido.

> [!WARNING]
> Se você escolher um tamanho menor do que a conversa já ocupa, o Claude Code pode compactá-la em seguida, e detalhes podem se perder.

### Agentes de rotinas

O modelo e as permissões do agente de uma rotina vêm da rotina e voltam a valer a cada rodada. Para mudar de vez, edite a rotina.

## Duplicar um agente

Abra os detalhes do cartão e clique em **Duplicar**. O original continua trabalhando, e a cópia chega esperando a primeira instrução.

![Menu Duplicar com as opções conversa nova e conversa até aqui](../img/duplicar.jpg)

| Opção | O que a cópia recebe |
| --- | --- |
| **Com uma conversa nova** | Pasta, modelo, esforço, contas, permissões e tamanho da memória. Se o original trabalha numa cópia isolada (worktree), a cópia ganha uma só dela. |
| **Com a conversa até aqui** | O mesmo, mais o que já foi conversado até agora. Trabalha na mesma pasta do original. |

> [!WARNING]
> Com a conversa até aqui, os dois mexem nos mesmos arquivos. Dê a eles tarefas que não se cruzem.

- **Bots do Chat:** a cópia é um bot novo, com a função, os ajustes e a memória do original. A conversa e as automações não vão junto.
- **"Sem pedir nada" não é copiado:** a cópia começa em "Pedir permissão".
- **Orquestradores de squad** não podem ser duplicados.

## Chamar de volta quem já trabalhou

Clique no relógio na barra de baixo e abra a aba **Agentes e bots**.

<img src="../img/historico-agentes.jpg" alt="Aba Agentes e bots da Central de resume, com Ver para quem está no escritório e Chamar para quem saiu" width="640">

A lista traz os agentes que já trabalharam, mesmo os dispensados, e todos os bots do Chat. **Ver** abre quem está no escritório; **Chamar** traz de volta quem saiu, com o mesmo nome e aparência.

Se a última conversa ainda estiver no disco, ela volta junto. O Claude Code apaga conversas antigas; nesse caso, o agente volta com uma conversa nova, no modelo e nas permissões padrão. Um agente que saiu sem nunca ter recebido uma tarefa não aparece.

## Recolher os botões do topo

Os botões **Reunião**, **Chat** e os outros do topo ficam na frente do que estiver aberto. Clique no **×** ao lado deles para recolhê-los numa alça na borda da janela, e na alça para trazê-los de volta. O app lembra a escolha.

As teclas continuam valendo (`G` para Reunião, `C` para Chat). Um ponto na alça avisa que há algo esperando você.

## Liberar RAM

Abra o painel no canto de cima, à esquerda. Os botões ficam na seção **Sistema**.

<img src="../img/sistema.jpg" alt="Painel com o uso de CPU e RAM e os botões Liberar RAM e Liberar CPU" width="360">

Clique em **Liberar RAM**.

<img src="../img/liberar-ram.jpg" alt="Janela Liberar RAM com agentes parados, processos sem dono e apps, cada um com a sua barra" width="560">

| Seção | O que o botão faz |
| --- | --- |
| **Agentes parados** | **Pôr para dormir** fecha a sessão do Claude Code. O agente fica no escritório, e a próxima mensagem retoma a conversa. |
| **Processos sem dono** | **Parar** encerra o que sobrou de agentes que já saíram. Confira antes: pode ser um servidor que você ainda usa. |
| **Apps que mais usam memória** (só no Mac) | **Fechar** pede confirmação e faz o mesmo que ⌘Q. O app pergunta se houver algo sem salvar. |

Agentes que trabalham, têm ajudantes ou deixaram algo em segundo plano não aparecem entre os parados. Um "Sempre permitir" dado na sessão pode ser pedido de novo depois que o agente acorda.

### Como ler as barras

- A barra do topo é o total em uso no computador.
- As barras dos itens comparam um item com o outro: a cheia é a do mais pesado, não 100% do computador.
- A porcentagem ao lado de cada item é do computador inteiro.
- Um item sem barra é um que o app não conseguiu medir.

## Liberar CPU

Clique em **Liberar CPU**, ao lado de **Liberar RAM**.

<img src="../img/liberar-cpu.jpg" alt="Janela Liberar CPU com o modo Economia, agentes trabalhando, processos e apps" width="560">

| Seção | O que o botão faz |
| --- | --- |
| **Este escritório** | **Ligar Economia** desenha a cena a 30 quadros por segundo e com menos efeitos. Os agentes não mudam. Para voltar, use Configurações › Vídeo. |
| **Agentes trabalhando** | **Interromper** pede confirmação e para a tarefa. A conversa fica salva. O número inclui o que o agente está rodando, como testes e builds. |
| **Processos em segundo plano** | **Parar** encerra o processo. Aparecem os que usam pelo menos 1% da CPU. |
| **Apps que mais usam a CPU** (só no Mac) | **Fechar** funciona como em Liberar RAM. |

> [!CAUTION]
> Fechar um terminal ou editor também encerra os agentes e servidores abertos dentro dele.

## Ver issues e PRs do GitHub

**Antes de começar:** instale o [GitHub CLI](https://cli.github.com) e entre na sua conta.

```bash
gh auth login
```

Tecle `H` ou clique no ícone de branch na barra de baixo.

![Janela do GitHub com quatro PRs abertos e as etiquetas de revisão e checks](../img/github.jpg)

1. Escolha o repositório. A lista traz os dos seus andares e os das pastas onde há agentes, começando pelo andar em que você está.
2. Alterne entre **Issues abertas** e **PRs abertos**.
3. Filtre por título, número, autor ou label.
4. Clique num item para abri-lo no GitHub.

A janela só lê: ela não comenta, não fecha e não faz merge. Cada aba mostra até 100 itens. Os dados ficam guardados por um minuto; o botão ao lado do repositório lê de novo na hora.

## Diferenças entre sistemas

| Recurso | macOS | Linux | Windows |
| --- | --- | --- | --- |
| Mudar agentes, pôr para dormir, GitHub | Sim | Sim | Sim, menos o GitHub quando o `gh` não é encontrado (veja abaixo) |
| Memória e CPU de cada agente | Sim | Sim; a CPU é a média desde que cada processo começou | Não |
| Processos sem dono | Sim | Sim | Não |
| Fechar apps | Sim | Não | Não |

## Problemas comuns

| Problema | Solução |
| --- | --- |
| "Para ligar 'Sem pedir nada', espere … terminar" | Espere o agente parar, ou interrompa a tarefa, e tente de novo. |
| "O macOS não deixou o Agent Office fechar outros apps" | Libere em Ajustes › Privacidade e Segurança › Automação. |
| "Não achei o GitHub CLI (gh)" | Instale o `gh`, rode `gh auth login` e reabra o app. No Windows, o app procura só por `gh.cmd` no PATH e não encontra o `gh.exe` do instalador oficial. |
| "Sua conta do gh não enxerga este repositório" | Entre com uma conta que tenha acesso, usando `gh auth login`. |
| Nenhum repositório na lista | Crie um andar com a pasta de um projeto que tenha remoto no github.com. |
| "Não consegui copiar a conversa" | O agente ainda não começou a conversar, ou a conversa saiu do disco. Duplique com uma conversa nova. |
| A memória mostra "–" | O agente ainda não terminou a primeira resposta. |
