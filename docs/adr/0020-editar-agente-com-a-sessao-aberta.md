# 0020 — Mudar um agente com a sessão aberta

- **Status:** proposto (2026-12-26).
- **Código:** `edit` em `src/main/agents/office.ts`, `configure` em `src/main/bots/runner.ts`, `src/renderer/src/ui/panel/head.ts`, `test/agents-edit.test.ts`.
- **Guia:** [Mudar um agente que já existe](../guias/agentes-maquina-e-github.md#mudar-um-agente-que-já-existe).

## Contexto

Nome, modelo e permissões de um agente do escritório eram escolhidos na contratação e não mudavam mais. Para trocar, era preciso dispensar o agente e perder o lugar da conversa. Também não havia como limitar o tamanho da conversa de um agente só.

## Decisão

1. **A mudança vai para o CLI aberto.** `edit` usa `setPermissionMode`, `setModel` e `applyFlagSettings` do SDK, sem reiniciar. Sem CLI aberto, vale na próxima mensagem.
2. **Só fica salvo o que o CLI aceitou.** Cada campo é aplicado e depois gravado. Uma recusa vira erro na tela.
3. **"Sem pedir nada" reabre a sessão.** O CLI só aceita esse modo ao iniciar. Com o agente parado e sem nada em segundo plano, o processo fecha e a próxima mensagem retoma a conversa; caso contrário, a mudança é recusada. Bots e orquestradores continuam sem esse modo.
4. **O tamanho da sessão é o `autoCompactWindow`.** É o ajuste do próprio Claude Code (100 mil a 1 milhão de tokens), passado só para aquele agente. O medidor de memória usa o menor valor entre ele e a janela do modelo.
5. **Num bot, a mudança vai para dois lugares:** o agente aberto e o registro do bot. Sem o segundo, a próxima rodada desfaria a mudança.
6. **A edição fica no cartão.** Os menus ficam fora dele, porque o cartão se redesenha a cada evento do agente. Enquanto o nome é digitado, o cartão não se redesenha, para não quebrar acentos.

## Consequências

- O CLI aberto tem o nome antigo no prompt de sistema. A próxima mensagem avisa o nome novo, uma vez.
- Os tickets do agente mostram o nome novo na hora, e o livro de custos, a partir do próximo gasto. O histórico das rotinas guarda o nome da época.
- O modelo e as permissões do agente de uma rotina voltam ao que a rotina diz a cada rodada.
- Os testes usam um SDK simulado. Falta conferir com uma sessão real do Claude Code.
