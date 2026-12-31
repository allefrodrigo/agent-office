# 0026 — Ordens entre dois escritórios

- **Status:** aceito (2026-12-31). Fase 2 do [plano](../prd/escritorios-pareados-plano.md) e os bonecos (EP-12).
- **Código:** `src/shared/remote-calls.ts` (a lista de ordens), `src/main/remote/commands.ts` (quem confere), `src/main/remote/host.ts`, `src/renderer/src/ui/computers/`.
- **Antes deste:** [ADR 0025](0025-a-linha-entre-dois-escritorios.md), a linha cifrada.

## Contexto

Na fase 1, um computador só via o outro. Agora ele conversa, contrata, responde a pedidos e commita. Isso é execução remota de código, com o usuário do outro computador.

## Decisão

1. **O nível sobe só na tela de quem é visto.** Todo pareamento nasce em "Ver". Nenhuma ordem pela rede muda um nível.
2. **Lista fechada de 11 ordens, cada uma com o seu nível.** Um teste trava a lista, então uma função nova do app não vira remota por acidente.
3. **O anfitrião confere tudo de novo, a cada ordem:** nível, andar, se é bot, se roda sem pedir nada. Agente de um andar escondido responde como se não existisse.
4. **Texto é só texto.** Uma mensagem de longe não pode:
   - começar com `!` (roda no terminal);
   - começar com `/` (`/config`, `/mcp` e `/add-dir` mudam o computador).

   E um `@` só continua `@` diante de um caminho simples, de dentro da pasta do agente. Os outros ganham um espaço e viram texto comum, porque o Claude Code abre sozinho, sem pedir permissão, o que vem depois do `@`. A primeira versão recusava os caminhos de fora, e a revisão achou quatro jeitos de enganá-la: não dá para adivinhar o leitor de outro programa.
5. **Quem aprova lê tudo.** O cartão mostra o pedido inteiro como texto, até o campo que ninguém desenhou. Caractere invisível vira marca. O que não cabe só pode ser negado. "Sempre permitir" não existe à distância.
6. **A conversa que ouviu outro computador fica marcada** (`AgentSummary.afar`) até ser limpa, mesmo dispensada e chamada de volta. Nela, as ferramentas do escritório param no quadro do próprio andar: nada de bots, reuniões ou outros andares. E pedido de bot só se responde no computador dele.
7. **A mesma ordem acontece uma vez.** Cada ordem leva um id. Se a linha cai e ela é reenviada, volta a mesma resposta.
8. **Um repositório maior que o andar não vaza.** Arquivo de andar escondido fica fora da lista e do diff, e o commit é recusado.
9. **Erro e aviso não contam segredo.** O motivo de uma falha fica no computador dela, e um aviso do escritório que cite conta, pasta ou branch também. A exceção é mensagem e commit, em que o motivo é do próprio pedido.

## Limites

| O quê | Quanto |
|---|---|
| Mensagem ou tarefa | 100 mil caracteres |
| Anexos | 10 arquivos, 8 MB somados; só imagem, PDF e texto |
| Contratações | 3 por minuto, por computador |
| Ordens ao mesmo tempo | 8 por computador |
| Pedido que dá para aprovar | 20 mil caracteres e 2 mil linhas; um plano, 40 mil caracteres |
| Convidado que pede e não lê | cai com 8 MB na fila |
| Boneco | 5 posições por segundo, só nos andares que o outro vê |

## Consequências

- **WARNING:** no nível "Comandar", quem tomar um computador toma o outro. Um agente aprovado de longe roda qualquer comando com o usuário de lá.
- **WARNING:** no nível "Conversar", uma mensagem a um agente em "Aceitar edições" ou "Automático" já muda arquivos. A tela avisa antes de subir o nível.
- **WARNING:** em "Conversar", a conversa inteira do agente aparece no outro computador, com o que ele leu antes. Se você pediu a ele, aqui, o resumo de uma reunião, esse resumo vai junto.
- Um ticket criado por um agente comandado de longe pode acordar um bot que o dono ligou a "ticket criado". O bot segue as próprias regras.
- Versão antiga do outro lado continua só vendo. Uma ordem para ela pede a atualização.
- O defeito do `@` também existia no uso local: um arquivo de texto enviado sem mensagem tinha os `@` lidos. `buildMessage` agora fecha a mensagem com um texto próprio.
