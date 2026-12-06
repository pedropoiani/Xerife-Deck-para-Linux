# Xerife Deck para Linux

Transforme um celular ou tablet Android em um **painel de atalhos estilo Stream Deck** para o seu PC Linux, usando só um cabo USB e o `adb`. Sem nuvem, sem conta, sem app para instalar no Android: o painel é uma página web servida pelo próprio PC.

> Port para Linux (testado no **Linux Mint Cinnamon / X11**) do *Xerife Deck* 1.11.5, que originalmente só existe para Windows.

## Aviso importante sobre autoria e licença

O *Xerife Deck* original é de **Xerife Tech** e foi distribuído com a licença `UNLICENSED` (uso pessoal, sem permissão de redistribuição). Este repositório é um port feito a partir do código desse app.

- Se você é o autor original ou tem a permissão dele, **abra uma issue**: o objetivo é ficar em conformidade com o que ele decidir (créditos, licença ou remoção).
- Enquanto não houver uma licença explícita, **nenhum direito de uso, cópia ou redistribuição é concedido** por este repositório além do que a lei e o autor original permitirem.

## O que ele faz

- **Botões configuráveis** no celular: atalhos de teclado, abrir programas e sites, comandos de shell, controle de mídia, volume, bloquear/suspender/desligar o PC.
- **Painéis de informação**: relógio, clima, hardware do PC (CPU, GPU, RAM, disco, rede, temperaturas), redes sociais, citações.
- **Mídia "tocando agora"** com capa do álbum (navegadores, Spotify, VLC, mpv via MPRIS).
- **Celular como caixa de som**: captura o áudio do PC e toca no Android.
- **Integrações**: Discord (mudo/surdo), Spotify, OBS Studio.
- Interface de configuração no PC (Electron) e painel no celular (web, sem instalar nada).

## Como funciona

```
┌────────────────────────┐   USB / adb reverse    ┌─────────────────────────┐
│ PC Linux               │ ─────────────────────► │ Android (navegador)     │
│  Electron (main.js)    │   http://localhost:8765│  página do painel       │
│  └ servidor local HTTP │ ◄───────────────────── │  toques viram ações     │
│  └ ações / mídia / áudio   (token na requisição)│                         │
└────────────────────────┘                        └─────────────────────────┘
```

1. O app Electron sobe um servidor HTTP em `127.0.0.1` protegido por token.
2. O `adb reverse` expõe essa porta no celular e abre o navegador nela.
3. Um toque no botão envia a ação ao PC, que a executa (teclas via `xdotool`, comandos, mídia, etc.).

## Estrutura do repositório

| Pasta / arquivo | Para que serve |
|---|---|
| `main.js`, `preload*.js` | Processo principal do Electron: janelas, bandeja, IPC |
| `src/` | Serviços: `adb`, `deck-server`, `actions`, `media`, `audio`, `pcmute`, `hwmon`, `icon-extract`, `discord`, `spotify`, `obs`, `store`, `secrets` |
| `src/platform/` | O que muda entre Windows e Linux: envio de teclas, comandos do sistema, execução de comandos |
| `renderer/` | Interface de configuração no PC |
| `deck-client/` | Painel exibido no celular (inclui `compat.js` para WebViews antigos) |
| `shared/` | Código e estilos comuns ao PC e ao celular |
| `scripts/start.js` | Inicia o Electron e tenta de novo com `--no-sandbox` se o sandbox falhar |

## O que foi portado do Windows

| Recurso | Windows (original) | Linux (este port) |
|---|---|---|
| Teclas | worker PowerShell (`keybd_event`) | `xdotool key` |
| Mídia | SMTC | MPRIS via `playerctl` |
| Mudo do PC | WASAPI | `pactl` |
| Áudio para o celular | loopback do Chromium | `parec` + FFT própria |
| Hardware | PowerShell | `/proc`, `/sys/class/hwmon`, `nvidia-smi` |
| Ícones de programas | `PrivateExtractIcons` | `.desktop` + tema de ícones |
| Comandos do sistema | `rundll32`, `cmd` | `loginctl`, `systemctl`, `nemo`, `xed`… |
| Iniciar com o sistema | Registro | `~/.config/autostart` |

Também há uma **camada de compatibilidade para tablets antigos** (`deck-client/compat.js`): o CSS usa `color-mix()` e unidades `cqw`, que só existem a partir do Chrome 105/111. Em Android 7/8 com WebView antigo, o script reescreve o CSS em tempo de execução. Em navegador novo ele não faz nada.

## Requisitos

- Linux com **X11** (Mint Cinnamon é o alvo). Em Wayland o envio de teclas não funciona (`xdotool`).
- Node.js 18+ e npm.
- Pacotes do sistema:

```bash
sudo apt install adb xdotool playerctl pulseaudio-utils wmctrl unzip libnotify-bin
```

- `gnome-keyring` / libsecret para guardar chaves de API (já vem no Mint). Sem ele, o app **recusa** gravar chaves em vez de gravar em texto puro.
- No Android: ativar **Depuração USB** e aceitar a chave RSA ao conectar o cabo.

## Instalação e uso

```bash
git clone https://github.com/pedropoiani/Xerife-Deck-para-Linux.git
cd Xerife-Deck-para-Linux
npm install
npm start          # se der erro de sandbox do Chromium: npm run start:dev
```

1. Abra o app (o ícone fica na bandeja; use o menu **Abrir Xerife Deck**).
2. Conecte o celular por USB e aceite a depuração.
3. Monte as páginas e botões, e o painel aparece no celular.

## Segurança

- O servidor escuta em `127.0.0.1` e exige token.
- O **modo LAN** abre `0.0.0.0`: não use em rede que você não controla.
- A ação **comando** executa comandos arbitrários por design. Mantenha o token privado.
- Chaves de API (Spotify, OBS etc.) ficam no `safeStorage` do Electron, nunca em texto puro.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| Clicar no ícone da bandeja não abre nada | No Cinnamon o clique esquerdo pode não disparar; use o menu e escolha **Abrir Xerife Deck** |
| `Abrindo em uma sessão de navegador existente` e nada abre | Trava de instância única órfã: apague `~/.config/Xerife Deck/Singleton*` |
| Teclas não fazem nada | Falta `xdotool` ou a sessão é Wayland |
| "Tocando agora" vazio | Falta `playerctl`, ou o player não expõe MPRIS |
| `adb devices` vazio | Depuração USB desligada ou chave RSA não aceita |
| Botões gigantes / sem cor no tablet | WebView antigo; o `compat.js` já trata isso |

## Contribuindo

Issues e PRs são bem-vindos, principalmente: suporte a Wayland, outras distros, empacotamento (AppImage/.deb) e testes em mais aparelhos. Ao reportar um problema, informe a distro, a sessão (X11/Wayland), o modelo e a versão do Android.
