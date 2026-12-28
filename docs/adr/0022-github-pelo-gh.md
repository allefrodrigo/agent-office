# 0022 — Issues e PRs pelo `gh` do usuário

- **Status:** proposto (2026-12-26).
- **Código:** `src/main/github.ts`, `src/main/ipc/machine.ts`, `src/renderer/src/ui/github.ts`, `test/machine.test.ts`.
- **Guia:** [Ver issues e PRs do GitHub](../guias/agentes-maquina-e-github.md#ver-issues-e-prs-do-github).

## Contexto

Os agentes abrem PRs, mas para acompanhá-los era preciso sair do escritório. Falar com a API do GitHub direto exigiria guardar um token no app.

## Decisão

1. **Usar o `gh` que o usuário já tem.** O login fica com ele, e o app não vê nem guarda token. "Abrir PR" já funciona assim.
2. **Só ler.** A janela lista e abre o item no navegador. Comentar, fechar e fazer merge ficam no GitHub.
3. **Só repositórios do escritório.** A lista sai do remoto (`origin`, ou o primeiro) das pastas dos andares e dos agentes. O processo principal confere o repositório pedido contra essa lista.
4. **Sem consulta em segundo plano.** A leitura acontece com a janela aberta e vale por um minuto.
5. **Issues e PRs falham em separado.** Um repositório com issues desligadas ainda mostra os PRs.

## Consequências

- Sem `gh` instalado e conectado, a janela explica o que fazer.
- Só github.com: GitHub Enterprise e outros serviços ficam de fora.
- Cada lista mostra até 100 itens.
- `findOnPath` procura `gh.cmd` no Windows, e o instalador oficial traz `gh.exe`. A janela fica sem o `gh` nesse caso, como "Abrir PR" já ficava.
