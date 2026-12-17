<div align="center">
  <img src="public/assets/logo-wordmark.webp" alt="Ra.cash — Gestão Financeira" width="360">
  <h1>Ra.cash — Gestão Financeira</h1>
  <p>Uma aplicação web para organizar receitas, despesas e compromissos financeiros.</p>
  <img src="public/assets/mascote-4.webp" alt="Mascote do Ra.cash" width="180">
</div>

## Sobre o projeto

O Ra.cash ajuda a acompanhar o orçamento pessoal em uma interface responsiva. Os dados financeiros pertencem à conta autenticada e podem ser sincronizados entre dispositivos. A aplicação também oferece uma experiência local para quem ainda não conectou uma conta.

As imagens acima são elementos de marca do aplicativo. Não são capturas de dados de usuários.

## Funcionalidades

- Visão mensal de receitas, despesas e saldo.
- Organização de contas recorrentes, categorias e objetivos financeiros.
- Navegação por diferentes áreas do painel, incluindo histórico e relatórios.
- Preferências de apresentação, como tema e ocultação de valores.
- Criação de conta, confirmação por e-mail, login e recuperação de senha.
- Persistência de dados por usuário por meio da API da aplicação.
- Migração dos dados locais existentes ao entrar com a conta correspondente.
- Layout responsivo para dispositivos móveis e computadores.

## Tecnologias

- JavaScript, HTML e CSS.
- Vite para desenvolvimento e build.
- Node.js para handlers da API.
- Vercel Functions para hospedagem da API.
- Supabase Auth e Postgres como serviços server-side de autenticação e persistência.

O navegador comunica-se com `/api/*`; as credenciais do serviço ficam no ambiente do servidor. O arquivo `.env` contém configuração e não é o banco de dados.

## Executar localmente

Requisitos: Node.js `20.19` ou superior e npm.

```sh
npm install
```

Crie o arquivo `.env` a partir de `.env.example` e configure:

```dotenv
SUPABASE_URL=https://seu-projeto.supabase.co
SUPABASE_ANON_KEY=sua-chave-publishable-ou-anon
APP_URL=http://localhost:5173
```

Use somente a chave `Publishable` ou `anon`; nunca configure `service_role` ou `sb_secret_*` no cliente.

Em seguida:

```sh
npm run dev
```

Para instruções de criação da tabela, políticas de acesso, configuração de e-mail e deploy, consulte [SUPABASE-SETUP.md](SUPABASE-SETUP.md).

## Verificações

Executar os testes da API:

```sh
npm test
```

Gerar o build de produção:

```sh
npm run build
```

## Deploy

O frontend é gerado em `dist/` com `npm run build`. Para deploy na Vercel, configure `SUPABASE_URL`, `SUPABASE_ANON_KEY` (ou `SUPABASE_PUBLISHABLE_KEY`) e `APP_URL` nas variáveis do projeto. Consulte o guia de configuração antes de publicar.

## Estrutura do projeto

```text
api/                 Entry points das Vercel Functions
public/assets/       Marca, mascotes e mídia do aplicativo
server/api.js        Lógica compartilhada dos endpoints
tests/               Testes automatizados da API
app.js               Interface e comportamento do cliente
index.html           Estrutura da aplicação
styles.css           Estilos responsivos
vite.config.js       Configuração Vite e API local
```

## Segurança e configuração

- Não publique `.env` nem inclua credenciais em commits.
- `.env.example` contém apenas nomes e valores ilustrativos.
- A API valida sessão, origem das operações de escrita e formato dos dados.
- A tabela de dados deve usar as políticas RLS documentadas no guia de configuração.
- Antes de um deploy público, configure o provedor de autenticação e valide os redirecionamentos de e-mail.
