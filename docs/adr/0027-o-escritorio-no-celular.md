# 0027 — O escritório no celular

- **Status:** aceito (2027-01-01).
- **Código:** `src/shared/mobile.ts` (a lista do que o celular pode e o formato da linha), `src/shared/office-calls.ts`, `src/main/mobile/`, `src/main/remote/tailscale.ts` e `hold.ts` (o endereço), `src/main/native.ts`, `src/renderer/mobile.html`, `src/renderer/src/mobile/`, `src/renderer/src/ui/mobile/`.
- **Guia:** [O escritório no celular](../guias/celular.md).

## Contexto

Quem sai da frente do computador deixa agentes parados à espera de um "sim". O celular precisa fazer tudo o que a janela faz. Isso é execução remota de código com o usuário do computador: a porta tem de ser pequena e fechada.

## Decisão

1. **A mesma página, não uma segunda.** O celular abre o renderer da janela. Só `window.office` muda: no lugar do IPC, uma linha WebSocket até o processo principal, que chama os mesmos handlers, com as mesmas conferências. Recurso novo na janela chega ao celular sem código a mais, e o CSS do celular fica à parte.
2. **Uma lista de chamadas.** `officeCalls` monta `window.office` na janela e no celular. Com duas listas, os argumentos já tinham divergido.
3. **Política fechada.** `MOBILE_RULES` dá uma regra a cada função do app, e uma função nova não compila sem a sua. Um teste trava as que são só do computador: **quem entra no escritório se decide onde o computador está**. Um celular roubado não traz outro, não lê o código de parear computadores e não aumenta o que um computador pareado vê: o andar que muda de pasta pelo celular some de lá até alguém liberar de novo no computador.
4. **Nada escuta na rede.** O servidor fica em 127.0.0.1. O `tailscale serve` põe HTTPS na frente, só para a tailnet. Com Funnel ligado na porta, o app se recusa a publicar; ligado depois, todo pedido com endereço de fora do Tailscale para antes de qualquer página. Porta de outro programa não é tocada.
5. **O endereço vive só enquanto o app vive.** O `tailscale serve` roda em primeiro plano, preso ao app (`hold.ts`), nunca com `--bg`. Com `--bg`, o endereço sobreviveria a uma queda do app, apontando para uma porta que qualquer programa do computador poderia ocupar: ele receberia os celulares e as chaves. Ao desligar, a porta local só fica livre depois que o Tailscale confirma que largou o endereço.
6. **Entrar:** código de 12 letras e números, 5 minutos, um uso, cinco erros queimam. No QR, ele vai depois do `#`, que o navegador não manda pela rede. O celular guarda uma chave de 32 bytes num cookie `HttpOnly`, `Secure`, `SameSite=Strict`. No disco fica só o SHA-256 dela.
7. **Quatro conferências a cada pedido:** o endereço é o nosso (DNS rebinding), a origem é a nossa (CSRF, WebSocket de outro site), a chave vale e o aparelho é da mesma conta do Tailscale. A última só serve para recusar: uma chave que vazou não abre nada no aparelho de outra pessoa. A resposta do Tailscale vale 30 segundos, para não rodar um processo por arquivo. Pedido que não veio pelo Tailscale para na entrada.
8. **Antes da chave, quase nada sai:** a página do código, o ícone, o manifesto e o service worker. Nenhum deles diz de quem é o escritório.
9. **A linha aguenta a rede do celular.** As mensagens são numeradas e guardadas até a confirmação. Caiu, volta de onde parou por até 10 minutos: uma tarefa não se perde nem roda duas vezes. Depois disso, a página recomeça com o escritório de agora. Cada linha tem um nome: a página que volta com os números de outra começa do zero, em vez de ficar surda. Mensagem longa vai em pedaços de 32 mil caracteres, e quem recebe avisa que está ali: numa rede lenta, uma foto leva minutos.
10. **A pergunta vai para quem clicou.** Caixas de diálogo, seletores e "salvar como" aparecem no celular quando a chamada veio dele (`native.ts`). O que a chamada deixa rodando pergunta no computador. Sair do app é de quem pede por último no computador: a pergunta esquecida num celular não trava o ⌘Q.
11. **Avisos sem servidor nosso.** Web Push com a chave do próprio escritório e o texto cifrado (RFC 8291). O endereço de envio vem do celular, então só os serviços dos navegadores são aceitos.

## Alternativas

| Alternativa | Por que não |
|---|---|
| App nativo | Loja, duas plataformas e uma segunda interface para manter |
| Uma página mobile própria | Duas interfaces que se afastam a cada versão |
| Transmitir a tela da janela | Botões de mouse num dedo, e o computador preso à mesma tela |
| Abrir a porta no Wi-Fi | Sem HTTPS não há microfone, avisos nem cookie seguro, e qualquer aparelho da rede bate na porta |
| Tailscale Funnel ou servidor nosso | O escritório exposto à internet |
| `tailscale serve --bg`, com uma anotação para desfazer depois | O endereço sobrevive à queda do app e fica à espera de quem ocupar a porta |

## Limites

| O quê | Quanto |
|---|---|
| Celulares | 10; cada um sai depois de 30 dias sem entrar |
| Páginas abertas por celular | 6; a mais antiga dá lugar e volta quando alguém olha para ela |
| Pedidos esperando resposta | 64 por página |
| Mensagens | 600 em 10 s por página |
| Fila de quem não lê | 5 mil mensagens ou 32 MB |
| Arquivo enviado do celular | 512 MB |

## Consequências

- **WARNING:** quem tem um celular conectado e desbloqueado comanda o computador. Por isso existem o aviso na tela quando um celular entra, "Esquecer", que corta na hora, e o prazo de 30 dias.
- **WARNING:** cookies ignoram a porta. Outro servidor HTTPS com o mesmo nome receberia o cookie do escritório. Só quem controla o Tailscale deste computador consegue pôr um ali.
- Se o app cai, o endereço ainda vive por uma fração de segundo (215 ms medidos no macOS), até o sistema encerrar o `tailscale serve`.
- Fechou o Tailscale, caiu o endereço. O app publica de novo sozinho quando ele volta.
- **WARNING:** em `npm run dev`, um celular conectado lê o que o Vite serve, o código do projeto incluído.
- O certificado HTTPS põe o nome do computador no Tailscale num registro público (Certificate Transparency). A tela de ativar avisa.
- O computador precisa estar acordado. O Café resolve.
- Um computador pareado manda o log de um agente por vez. Com a janela e o celular em agentes diferentes dele, anda o último aberto; ao fechar, o outro volta.
- O boneco do celular não anda nos computadores pareados: duas telas puxariam o mesmo boneco para dois lugares.
- Em dev, a porta é a 47612, para não tomar a do app instalado (47611).
