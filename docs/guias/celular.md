# O escritório no celular

Abra o Agent Office no navegador do celular e faça o que você faria no computador: veja os agentes, responda aos pedidos, mande tarefas, use o Chat, o Quadro, a Reunião e o CRM.

## Antes

- O [Tailscale](https://tailscale.com/download) instalado e conectado no computador e no celular, **com a mesma conta**.
- O computador ligado, acordado e com o Agent Office aberto. Os agentes rodam nele; o celular só mostra e manda.

Nenhuma porta fica aberta na internet nem na sua rede Wi-Fi. O endereço só existe enquanto o Agent Office está aberto.

## Ativar

1. No computador: Configurações → **Celular** → **Ativar mobile**. O botão de celular ao lado da lua leva para lá.
2. Aponte a câmera do celular para o QR code. Ele vale 5 minutos e serve para um celular só.
3. O escritório abre. Nas próximas vezes, esse celular entra direto.

Sem câmera, abra o endereço que aparece na tela e digite o código.

**Não mande o QR code nem o código por mensagem.** Quem entra com ele roda comandos neste computador.

Na primeira vez, o Tailscale cria um certificado HTTPS com o nome deste computador. Esse nome passa a constar num registro público de certificados. Ele não dá acesso a nada, mas, se diz algo que você não quer público, troque o nome do computador no Tailscale antes de ativar.

## Deixar com cara de app

- **iPhone:** no Safari, Compartilhar → **Adicionar à Tela de Início**.
- **Android:** no Chrome, menu → **Instalar app**.

No iPhone, o ícone novo pode pedir um código: para o sistema, ele é outro navegador. Gere um em **Conectar outro celular** e digite.

## Receber avisos

No celular: Mais → **Avisos neste celular**. Você é avisado quando um agente espera uma resposta ou termina, mesmo com a página fechada. No iPhone, só funciona depois de adicionar à Tela de Início.

O texto do aviso vai cifrado até o celular. A Apple e o Google só o entregam.

## Usar

| Onde | O que tem |
|---|---|
| Escritório | O andar. Arraste para andar por ele, abra dois dedos para aproximar |
| Agentes | A lista. Toque num agente para conversar |
| + | Chamar ou contratar um agente |
| Caixa | O que espera por você |
| Mais | Chat, Quadro, Reunião, CRM, Rotinas, Relatórios, Ajustes e o resto |

- O nome do andar, no topo, abre o elevador. O medidor ao lado mostra os limites do plano.
- **Arquivos:** anexos e planilhas saem do celular. O que o computador exporta é baixado nele.
- **Pastas:** para escolher a pasta de um projeto, você anda pelas pastas do computador.
- **Sem sinal?** O que você mandar sai quando a conexão voltar, uma vez só.
- **Tablet:** deitado, mostra o mesmo layout do computador.

## O que só se faz no computador

- Ativar e desativar o mobile, conectar e esquecer celulares.
- Parear computadores e mudar o que eles podem fazer. Se você trocar a pasta de um andar pelo celular, ele some dos computadores pareados até você marcá-lo de novo no computador.
- Terminar um login: a página de entrada abre na tela do computador.

"Abrir no terminal", "Abrir no editor" e "Mostrar na pasta" também abrem na tela do computador. O celular avisa.

## Parar

- **Perdeu o celular?** Configurações → Celular → **Esquecer**. A conexão cai na hora.
- **Sair pelo celular:** Mais → **Desconectar este celular**.
- **Desativar mobile** tira o endereço do ar. Os celulares voltam a entrar quando você ativar de novo.
- Um celular que passa 30 dias sem entrar precisa de outro QR code.

Quando um celular entra, o computador avisa. Se não foi você, esqueça-o.

## Não abriu?

| O que aparece | O que fazer |
|---|---|
| A página nem carrega | Abra o Tailscale no celular e conecte |
| "O computador não respondeu" | Acorde o computador e abra o Agent Office. O Café mantém a máquina acordada |
| O computador pede para abrir uma página do Tailscale | Sua rede ainda não libera o HTTPS. Clique no botão, ative e tente de novo |
| "A porta já é usada por outro programa" | Outro programa publicou a porta 47611 no Tailscale. Desligue-o lá |
| "Este código venceu ou já foi usado" | Gere outro em Configurações → Celular |
| "Este aparelho está no Tailscale com outra conta" | Entre no celular com a mesma conta do computador |
