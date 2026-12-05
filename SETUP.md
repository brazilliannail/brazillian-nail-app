# Configuração do projeto Brazillian Nail

Este documento reúne as informações básicas para trabalhar com segurança no repositório do aplicativo Brazillian Nail e para configurar outro Mac quando necessário.

## Informações do repositório

- **Conta do GitHub:** `brazilliannail`
- **Repositório:** `brazillian-nail-app`
- **Remote principal:** `origin`
- **Branch principal:** `main`
- **GitHub CLI (`gh`):** configurado e autenticado
- **Homebrew:** instalado

## Verificações importantes

Execute estes comandos dentro da pasta do projeto:

```bash
git status
gh auth status
git remote -v
```

Eles servem para:

- `git status`: mostrar a branch atual e os arquivos alterados, novos ou preparados para commit.
- `gh auth status`: confirmar qual conta do GitHub está autenticada. A conta esperada é `brazilliannail`.
- `git remote -v`: confirmar o endereço usado para baixar e enviar alterações. O `origin` esperado é `https://github.com/brazilliannail/brazillian-nail-app.git`.

## Fluxo seguro de commit e push

Antes de preparar qualquer alteração, confira o estado do projeto:

```bash
git status
```

Revise os arquivos alterados e adicione somente os que devem entrar no commit. Para adicionar arquivos específicos:

```bash
git add caminho/do/arquivo
```

Confira novamente o que será incluído:

```bash
git status
git diff --staged
```

Crie o commit com uma mensagem clara:

```bash
git commit -m "Descreva claramente a alteração"
```

Antes de enviar, confirme a autenticação, o remote e a branch:

```bash
gh auth status
git remote -v
git branch --show-current
```

O envio para o GitHub, quando autorizado, é feito com:

```bash
git push origin main
```

> **Atenção:** nunca execute `git push` sem autorização expressa do usuário. O push altera o repositório remoto e deve acontecer somente depois que o usuário revisar e aprovar o envio.

## Configuração básica em outro Mac

1. Instale as ferramentas de linha de comando do macOS:

   ```bash
   xcode-select --install
   ```

2. Instale o Homebrew seguindo as instruções oficiais em <https://brew.sh/>.

3. Instale o GitHub CLI:

   ```bash
   brew install gh
   ```

4. Autentique a conta correta do GitHub:

   ```bash
   gh auth login
   ```

   Selecione `GitHub.com`, use HTTPS e confirme ao final que a conta autenticada é `brazilliannail`:

   ```bash
   gh auth status
   ```

5. Configure a identidade do Git caso ela ainda não esteja definida:

   ```bash
   git config --global user.name "Seu nome"
   git config --global user.email "seu-email-do-github@exemplo.com"
   ```

6. Clone o repositório e entre na pasta:

   ```bash
   git clone https://github.com/brazilliannail/brazillian-nail-app.git
   cd brazillian-nail-app
   ```

7. Confirme que tudo está correto:

   ```bash
   git status
   gh auth status
   git remote -v
   git branch --show-current
   ```

O resultado esperado é a conta `brazilliannail`, o remote `origin` apontando para `brazillian-nail-app` e a branch `main`.

## Serviços atuais

- **Vercel:** hospeda o aplicativo em produção no plano Hobby.
- **Neon PostgreSQL:** armazena os dados no plano Free e fornece a autenticação por código de e-mail.
- **GitHub Actions:** executa tipos, lint e testes a cada push para `main`; uma certificação noturna também confirma o build.

As variáveis privadas de Vercel, Neon e autenticação não devem ser copiadas para documentação, commits, mensagens ou screenshots. Em outro Mac, solicite acesso autorizado e crie um `.env.local`; nunca reutilize valores publicados ou salve esse arquivo no Git.

## Backup

A exportação manual fica em **Configurações → Backup e dados**. Os arquivos baixados contêm dados pessoais e devem ser guardados em pasta privada. Para a rotina e recuperação, consulte `BACKUP_RESTORE.md`.

## MCP (Claude e ChatGPT)

O endpoint `/api/mcp` deixa a Rosangela consultar e lançar dados por conversa (inclusive por
voz) no Claude ou no ChatGPT. Ele tem o próprio servidor OAuth, sem provedor externo e sem
tabelas novas: tudo é assinado com a chave abaixo.

1. Na Vercel, em **Settings → Environment Variables**, crie `MCP_CHAVE_ACESSO` (Production) com
   uma senha longa e aleatória (mínimo 24 caracteres; ex.: `openssl rand -base64 32`). Faça um
   novo deploy. Sem ela o endpoint responde 503.
2. No Claude: **Configurações → Conectores → Adicionar conector personalizado**, URL
   `https://brazillian-nail-app.vercel.app/api/mcp`. No ChatGPT: **Configurações → Apps →
   Modo de desenvolvedor → Criar**, mesma URL, autenticação OAuth.
3. Na tela "Conectar ao Brazillian Nail", digite a `MCP_CHAVE_ACESSO`.

Para revogar todos os acessos, troque o valor de `MCP_CHAVE_ACESSO` e faça novo deploy.

Ferramentas: `consultar_agenda_do_dia`, `listar_horarios_livres`, `relatorio_do_periodo`,
`listar_valores_pendentes`, `buscar_cliente`, `listar_servicos`, `listar_despesas` (leitura) e
`cadastrar_cliente`, `editar_cliente`, `alterar_status_cliente` (desativar/reativar; não existe
exclusão), `criar_agendamento`, `editar_agendamento`, `alterar_status_agendamento` (confirmar,
cancelar, falta), `remarcar_agendamento`, `concluir_atendimento`, `registrar_pagamento_pendente` e
`registrar_despesa` (escrita; Claude e ChatGPT pedem confirmação
antes de executar). As escritas usam as mesmas regras das telas (`agenda-core.ts`,
`clientes-core.ts`, `atendimentos-core.ts`, `despesas-core.ts`): expediente, dias de funcionamento, conflito de horário e
transições de status.

## Mensagens automáticas (WhatsApp e SMS via Telnyx)

Tudo já está no código, mas **desligado**: `configuracoes.mensageria_modo = 'desligado'` e todas as
automações com `ativo = false`. Sem credenciais, nenhum envio sai mesmo que alguém ligue a chave.
Painel: menu **Mensagens** (`/mensagens`).

### O que existe

- **Aniversariantes (MCP):** `listar_aniversariantes`, `preparar_mensagem_aniversario`, `aniversariantes_com_links`.
  O envio de parabéns é sempre manual pelo link `wa.me`: a Meta não entrega mensagens de marketing para números dos EUA.
- **Envio por voz (MCP):** `enviar_lembrete`, `enviar_mensagem_personalizada`, `preparar_link_whatsapp`, `resumo_mensagens`.
- **Automações:** confirmação ao agendar, lembrete no dia anterior (cron diário), aviso de cancelamento e de remarcação.
- **Respostas das clientes** (webhook `/api/mensagens/webhook`): `1`/Sim/Confirmar confirma, `2`/Cancelar cancela,
  STOP/PARAR descadastra, START/VOLTAR reativa. Só agem nos modos teste (números da lista) e produção.
- **Segurança:** histórico em `mensagens_log` (entrega, leitura, falha, custo estimado e real), chave única por envio
  (não duplica), consentimento por canal no contato, limite mensal (padrão US$ 10, alerta em 80%).

### Variáveis de ambiente (Vercel → Production), só na ativação

| Variável | O que é |
|---|---|
| `TELNYX_API_KEY` | Chave da API da Telnyx |
| `TELNYX_WHATSAPP_NUMERO` | Número do WhatsApp em +E.164, depois da coexistência |
| `TELNYX_SMS_NUMERO` | Número de SMS em +E.164, depois do registro 10DLC (opcional) |
| `TELNYX_MESSAGING_PROFILE_ID` | Perfil de mensagens da Telnyx (opcional) |
| `TELNYX_PUBLIC_KEY` | Chave pública (base64) da Telnyx para validar webhooks |
| `APP_URL_PUBLICA` | `https://brazillian-nail-app.vercel.app` (para o webhook de status) |
| `CRON_SECRET` | Segredo aleatório (16+ caracteres) do cron diário |

### Ativação (cada passo só com autorização expressa)

1. Passar o número do salão para o app WhatsApp Business e aguardar 7 a 30 dias.
2. Criar a conta na Telnyx e fazer a coexistência pelo Embedded Signup (Mission Control → Messaging → WhatsApp).
3. Cadastrar os templates de `docs/whatsapp-templates.json` (categoria UTILITY) e aguardar a aprovação.
4. Configurar o webhook da Telnyx para `https://brazillian-nail-app.vercel.app/api/mensagens/webhook`.
5. Preencher as variáveis acima na Vercel e fazer um novo deploy.
6. Em **Mensagens**: modo **Teste**, com o número de teste; marcar consentimento só desse contato; testar lembrete,
   confirmação pelo botão e STOP.
7. Registrar o consentimento das clientes e ligar as automações uma por vez. Só então mudar para **Produção**.

O cron (`vercel.json`) roda uma vez por dia às 23:00 UTC (6 PM no inverno, 7 PM no verão de Nova York).
