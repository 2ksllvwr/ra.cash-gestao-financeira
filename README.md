<div align="center">
  <img src="public/assets/mascote-4.webp" alt="" width="190">
  <h1><img src="public/assets/logo-wordmark.webp" alt="Ra.cash — Gestão Financeira" width="340"></h1>
  <p>Organize o mês, acompanhe suas contas e planeje os próximos passos.</p>
</div>

## Sobre o projeto

O Ra.cash é um aplicativo de gestão financeira pessoal. Reúne contas a pagar, receitas, recorrências, parcelas, metas e previsões em uma interface responsiva, com navegação adaptada a computadores e celulares.

O mascote e o wordmark no cabeçalho são os mesmos arquivos de marca usados pelo aplicativo. Não são capturas de dados de usuários.

## Funcionalidades

- Visão mensal de receitas, despesas e saldo.
- Organização de contas recorrentes, categorias e objetivos financeiros.
- Navegação por diferentes áreas do painel, incluindo histórico e relatórios.
- Preferências de apresentação, como tema e ocultação de valores.
- Criação de conta, confirmação por e-mail, login e recuperação de senha.
- Persistência de dados por usuário por meio da API da aplicação.
- Migração dos dados locais existentes ao entrar com a conta correspondente.
- Layout responsivo para dispositivos móveis e computadores.

## Como o aplicativo funciona

### Organizar o mês

Na **Visão geral**, escolha o mês para consultar o saldo, o que já foi pago, as receitas e o que ainda falta pagar. A tela destaca contas vencidas ou próximas do vencimento, apresenta gastos por categoria e mostra uma previsão dos seis meses seguintes com base nas receitas e despesas recorrentes cadastradas.

Em **Contas a pagar** e **Receitas**, adicione lançamentos, informe valores e datas, marque pagamentos ou recebimentos e use filtros e busca para localizar itens. As contas podem ser definidas como fixas ou parceladas; o aplicativo gera os lançamentos futuros correspondentes e permite acompanhar parcelas restantes. Também é possível exportar contas e receitas em CSV.

O **Simulador de compra** estima como uma compra parcelada afetaria a sobra prevista dos próximos meses. É apenas uma simulação: os valores informados não são salvos como lançamentos.

### Metas, histórico e perfil

Em **Metas e histórico**, acompanhe os valores que entraram e saíram ao longo do ano, compare-os com as metas mensais e abra o resumo de cada mês. No **Perfil**, personalize nome, imagem, cor de destaque e tema; acompanhe sequência e conquistas; e crie cofrinhos para objetivos. Os cofrinhos são um acompanhamento separado e não alteram o saldo disponível calculado pelo app.

### Salvamento, conta e sincronização

Sem entrar em uma conta, os dados são mantidos localmente no navegador. Também é possível baixar e restaurar um backup JSON pelo Perfil. Ao criar ou acessar uma conta, os dados passam a ser associados ao usuário e sincronizados com a API do Ra.cash; uma cópia local permite continuar usando o aplicativo no aparelho.

Se houver dados tanto no aparelho quanto na conta, o aplicativo pergunta qual versão preservar e guarda uma cópia local da outra antes de concluir a migração. Se duas sessões alterarem a conta ao mesmo tempo, o conflito é informado para que a pessoa escolha qual versão manter. Falhas temporárias de conexão não descartam as alterações locais: a sincronização é tentada novamente.

O cadastro usa confirmação de e-mail; a tela de acesso também permite entrar, recuperar senha, alterar senha e excluir a conta. A sessão usa cookie `HttpOnly`, e a API server-side valida as operações e separa os dados por usuário.

## Tecnologias

- JavaScript, HTML e CSS.
- Vite para desenvolvimento e build.
- Node.js para handlers da API.
- Vercel Functions para hospedagem da API.
- Supabase Auth e Postgres como serviços server-side de autenticação e persistência.

O navegador comunica-se com `/api/*`; as credenciais do serviço ficam no ambiente do servidor. O arquivo `.env` contém configuração e não é o banco de dados. Dados usados sem uma conta permanecem no armazenamento local do navegador; os dados sincronizados de uma conta ficam no Postgres com políticas de acesso por usuário.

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

Em **Authentication → Providers → Email**, mantenha o provedor habilitado e ative a confirmação por e-mail. Em **Authentication → URL Configuration**, permita `http://localhost:5173` durante o desenvolvimento e a URL publicada em produção.

#### SMTP personalizado

O Supabase Auth continua gerenciando cadastro, confirmação e recuperação. SMTP é apenas o serviço que entrega os e-mails; escolha qualquer provedor compatível com SMTP e verifique o domínio remetente conforme as instruções dele. No Supabase, abra **Authentication → Email → SMTP Settings**, habilite o SMTP personalizado e preencha os dados fornecidos pelo seu provedor:

| Campo | Valor |
| --- | --- |
| Host e porta | Os informados pelo provedor SMTP |
| Usuário e senha | As credenciais SMTP do provedor |
| Sender email | Um endereço permitido/verificado, como `no-reply@seudominio.com` |
| Sender name | `Ra.cash` |

As credenciais SMTP ficam nas configurações do Supabase, não no `.env` do Ra.cash nem no frontend. Nenhum provedor SMTP específico está integrado ou escolhido pelo aplicativo.

Para usar uma conta Gmail dedicada, os parâmetros normalmente são:

| Campo | Valor |
| --- | --- |
| Host | `smtp.gmail.com` |
| Porta | `465` com SSL ou `587` com TLS |
| Usuário | Endereço Gmail completo |
| Senha | Senha de app do Google |
| Sender email | O mesmo endereço Gmail usado como usuário |
| Sender name | `Ra.cash - Gestão Financeira` |

Ative a verificação em duas etapas na conta Google e gere uma senha de app para o SMTP; não use a senha normal da conta. Guarde-a somente nas configurações SMTP do Supabase. O remetente continuará sendo `@gmail.com`, e o Gmail pode limitar ou bloquear envios automatizados; use essa opção para começar/baixo volume, não como garantia de entrega em produção.

Em **Authentication → Email Templates**, personalize o assunto e o HTML de confirmação e recuperação. O fluxo de cadastro do Ra.cash usa um código de oito dígitos, então mantenha `{{ .Token }}` no modelo de confirmação. Para recuperação, mantenha o link de confirmação/redirecionamento do Supabase (`{{ .ConfirmationURL }}`), que retorna ao app.

É possível incluir o logo no corpo do e-mail com uma imagem hospedada publicamente, por exemplo `https://seu-dominio.com/assets/logo-mascot.webp`. A imagem de avatar exibida ao lado do remetente na caixa de entrada é diferente: SMTP não a controla diretamente; sua exibição depende de recursos como BIMI e do suporte do provedor de e-mail.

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

O frontend é gerado em `dist/` com `npm run build`. Para deploy na Vercel, configure `SUPABASE_URL`, `SUPABASE_ANON_KEY` (ou `SUPABASE_PUBLISHABLE_KEY`) e `APP_URL` com a URL HTTPS publicada nas variáveis do projeto. Configure o SMTP e os templates no painel do Supabase, não nas variáveis da Vercel. Faça um novo deploy após alterar variáveis do app.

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
