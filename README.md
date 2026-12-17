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

### Preparar o Supabase

No Supabase, abra **SQL Editor → New query** e execute para criar a tabela de dados por usuário e as políticas RLS:

```sql
create table if not exists public.user_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;
revoke all on public.user_data from public, anon;
grant select, insert, update on public.user_data to authenticated;

drop policy if exists "Users can read their own data" on public.user_data;
create policy "Users can read their own data"
on public.user_data for select
to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can insert their own data" on public.user_data;
create policy "Users can insert their own data"
on public.user_data for insert
to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update their own data" on public.user_data;
create policy "Users can update their own data"
on public.user_data for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);
```

Para permitir que a API exclua uma conta e seus dados, crie também esta função:

```sql
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  delete from public.user_data where user_id = current_user_id;
  delete from auth.users where id = current_user_id;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
```

Em **Authentication → Providers → Email**, mantenha o provedor habilitado e ative a confirmação por e-mail. Configure o template para apresentar o código `{{ .Token }}`. Em **Authentication → URL Configuration**, permita `http://localhost:5173` durante o desenvolvimento e a URL publicada em produção. Para envio confiável de e-mails em produção, configure SMTP.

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

O frontend é gerado em `dist/` com `npm run build`. Para deploy na Vercel, configure `SUPABASE_URL`, `SUPABASE_ANON_KEY` (ou `SUPABASE_PUBLISHABLE_KEY`) e `APP_URL` com a URL HTTPS publicada nas variáveis do projeto. Faça um novo deploy após alterar variáveis.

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
- Os dados são protegidos por RLS; cada conta só pode consultar e alterar os próprios dados.
- Antes de um deploy público, configure o provedor de autenticação e valide os redirecionamentos de e-mail.
- Não use chaves `service_role` ou `sb_secret_*`; o backend usa a chave pública com a sessão autenticada.
