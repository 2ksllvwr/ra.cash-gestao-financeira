# Ra.cash — contas e dados do usuário

## Arquitetura

- O navegador conversa somente com a API do próprio Ra.cash (`/api/*`).
- O backend Vercel usa o Supabase para autenticação e armazenamento. As credenciais de configuração ficam no ambiente do servidor, não no JavaScript entregue ao navegador.
- A sessão usa cookies `HttpOnly`; os dados financeiros são separados por usuário e protegidos por RLS.
- `.env` guarda configuração, não é um banco de dados. O Supabase continua sendo o armazenamento persistente, oculto do fluxo visual do usuário.
- Ao entrar ou criar uma conta com o mesmo e-mail de uma conta local antiga, o app migra os dados locais. Se houver conteúdo diferente nos dois lados, o usuário escolhe qual preservar; uma cópia local é criada antes da substituição.

## Configuração local

1. Crie um projeto Supabase.
2. Em **Project Settings → API**, copie a **Project URL** e a chave **Publishable** ou a chave `anon` legada.
3. Crie `.env` a partir de `.env.example` e preencha:

   ```dotenv
   SUPABASE_URL=https://seu-projeto.supabase.co
   SUPABASE_ANON_KEY=sua-chave-publishable-ou-anon
   APP_URL=http://localhost:5173
   ```

   O servidor também aceita `SUPABASE_PUBLISHABLE_KEY`. Para compatibilidade com o arquivo `.env` anterior, `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` ainda são aceitos pelo backend, mas não são usados pelo código do navegador.

4. Instale e execute com Node.js 20.19 ou superior:

   ```sh
   npm install
   npm run dev
   ```

O middleware do Vite encaminha `/api/*` aos mesmos handlers usados pelas Vercel Functions. Não use `service_role` nem `sb_secret_*`; a API usa a chave pública do projeto junto com a sessão autenticada e RLS.

## Configuração do Supabase

### Tabela de dados e políticas

No Supabase, abra **SQL Editor → New query** e execute:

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

### Exclusão da própria conta

A API chama uma função SQL autenticada para apagar o usuário atual. Execute também:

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

### E-mail e redirecionamentos

1. Em **Authentication → Providers → Email**, mantenha o provedor habilitado e ative a confirmação de e-mail.
2. Em **Authentication → Email Templates**, configure a confirmação para exibir o código de seis dígitos `{{ .Token }}`.
3. Em **Authentication → URL Configuration**, permita a URL local `http://localhost:5173` e o domínio publicado do Ra.cash. O link de recuperação redireciona para `/?auth=recovery`.
4. Configure SMTP para envio confiável em produção. O envio padrão pode ter limites.

## Deploy Vercel

Configure estas variáveis em **Project Settings → Environment Variables**:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (ou `SUPABASE_PUBLISHABLE_KEY`)
- `APP_URL` com a URL HTTPS publicada do Ra.cash

Faça um novo deploy após alterar as variáveis. Não envie `.env` ao repositório.

## Operações de dados

- As alterações são salvas localmente e sincronizadas automaticamente pela API.
- O backend compara `updated_at` antes de atualizar para evitar sobrescrita concorrente.
- Se dois aparelhos alterarem os mesmos dados, o app solicita uma escolha explícita e preserva uma cópia local da outra versão.
- O cache local permite continuar trabalhando no aparelho, mas a conta e a base persistente dependem do serviço configurado.
- A exclusão da conta exige a senha e apaga a conta autenticada e os dados remotos associados.

## Arquivos principais

- `index.html` e `app.js`: interface e lógica do app.
- `server/api.js`: handlers compartilhados pela Vercel e pelo middleware Vite.
- `api/`: entry points das Vercel Functions.
- `vite.config.js`: API local de desenvolvimento.
- `.env.example`: nomes das variáveis locais esperadas.
