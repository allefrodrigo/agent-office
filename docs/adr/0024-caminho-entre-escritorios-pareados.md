# 0024 — O caminho entre dois escritórios pareados

- **Status:** aceito (2026-12-30). Usado na fase 1.
- **Origem:** spikes S-1 e S-2 do [plano](../prd/escritorios-pareados-plano.md). Medidas em [`spikes/pareados`](../../spikes/pareados/README.md).
- **O que passa por ele:** [ADR 0025](0025-a-linha-entre-dois-escritorios.md).
- **Spec:** [Escritórios pareados](../prd/escritorios-pareados.md).

## Contexto

O Agent Office de um computador precisa falar com o de outro sem abrir porta na rede. A documentação do Tailscale não diz se `serve --tcp` leva WebSocket, se pede certificado nem se pede administrador.

## Respostas

| Pergunta | Resposta |
|---|---|
| O WebSocket passa e aguenta 30 minutos parado? | **Sim**, nos dois sentidos. Com `ping` a cada 15 s, 120 de 120 respostas em 30 minutos e nenhuma queda |
| Pede administrador? | **Não.** No Windows, funcionou com um usuário comum, sem elevação. No Mac, sem `sudo` |
| Pede certificado HTTPS ligado na rede? | **Não se sabe.** A rede testada já tinha o recurso ligado. O comando não pediu nem criou certificado |
| Entrega o IP de origem certo? | Sim, nos dois sentidos, com `--proxy-protocol=2`. O `whois` devolve o dono |
| Volta depois de reiniciar? | **Não testado.** A documentação diz que `--bg` volta |
| Onde está o CLI? | Windows: `C:\Program Files\Tailscale\tailscale.exe`, também no PATH. Mac, instalação avulsa: `/usr/local/bin/tailscale`, ou o binário dentro de `Tailscale.app`. A da App Store não foi testada |
| O que aparece com a chave vencida ou outra pessoa no Windows? | **Não testado.** O `status --json` traz `BackendState`, `KeyExpiry` e `Health`, que bastam para a tela explicar |

## Decisão

1. **Usar `tailscale serve --bg --tcp` na frente de uma porta em `127.0.0.1`.** O caminho B da spec, escutar no IP do Tailscale, não é necessário.
2. **O IP de origem só serve para recusar.** Nunca para aceitar.
3. **Não agrupar eventos.** O pior caso calculado é de 160 KB/s, e o caminho levou 10 MB/s.
4. **O app desliga a própria porta** ao pausar, ao desfazer o último pareamento e ao sair. Ele desliga só a porta que ligou, nunca com `serve reset`, que apagaria as de outros programas.

> **WARNING (IP de origem forjado):** quem conecta direto em `127.0.0.1` escreve o cabeçalho PROXY que quiser. No teste, um programa do mesmo computador se passou por outro aparelho. Pela rede isso falhou. **Alternativa segura:** a identidade vem da assinatura Ed25519 do desafio, em toda conexão. O IP e o `whois` são a segunda conferência.

> **WARNING (porta visível na rede Tailscale):** um terceiro aparelho da rede alcançou a porta publicada. **Alternativa segura:** o porteiro não responde nada antes da prova, e a política do Tailscale limita a porta aos aparelhos do dono.

## Consequências

- O `serve --bg` continua publicado se o app travar. Outro programa poderia ocupar a porta local e receber a conexão. Por isso o anfitrião também se prova ao mestre, e o app confere a porta ao abrir.
- Com o app do anfitrião fechado e a porta publicada, a conexão abre e cai logo depois. O mestre mostra "O Agent Office do PC está fechado", e não "PC desligado".
- Um `ping` parado chegou a demorar 445 ms. O limite de 10 s por resposta e duas falhas para derrubar tem folga.
- O app depende do CLI do Tailscale e precisa achá-lo em cada instalação.
- As medidas são de uma rede Wi‑Fi com conexão direta. Pela internet, ou por um relay do Tailscale, a demora será maior e não foi medida.
- Reinício, chave vencida e rede sem HTTPS precisam de teste no EP-03, antes da primeira beta.
