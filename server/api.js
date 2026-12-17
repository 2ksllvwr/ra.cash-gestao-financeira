import { createClient } from '@supabase/supabase-js';

const ACCESS_COOKIE = 'racash_access';
const REFRESH_COOKIE = 'racash_refresh';
const REMEMBER_COOKIE = 'racash_remember';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function configuration() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new ApiError(503, 'O serviço de contas está indisponível. Tente novamente mais tarde.');
  }
  return { url, anonKey };
}

function authClient() {
  const { url, anonKey } = configuration();
  return createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: 'implicit' } });
}

function userClient(accessToken) {
  const { url, anonKey } = configuration();
  return createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function setClientSession(client, req, res) {
  const cookies = parseCookies(req);
  const accessToken = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];
  if (!accessToken || !refreshToken) throw new ApiError(401, 'Sua sessão expirou. Entre novamente.');
  const { data, error } = await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (error || !data.session) throw new ApiError(401, 'Sua sessão expirou. Entre novamente.');
  return data.session;
}

function respond(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (payload === null) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function parseCookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    try { result[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch {}
  }
  return result;
}

function cookieHeader(req, name, value, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${maxAge === null ? '' : `; Max-Age=${maxAge}`}`;
}

function setSessionCookies(req, res, session, remember) {
  const maxAge = remember ? SESSION_MAX_AGE : null;
  res.setHeader('Set-Cookie', [
    cookieHeader(req, ACCESS_COOKIE, session.access_token, maxAge),
    cookieHeader(req, REFRESH_COOKIE, session.refresh_token, maxAge),
    cookieHeader(req, REMEMBER_COOKIE, remember ? '1' : '0', maxAge),
  ]);
}

function clearSessionCookies(req, res) {
  res.setHeader('Set-Cookie', [
    cookieHeader(req, ACCESS_COOKIE, '', 0),
    cookieHeader(req, REFRESH_COOKIE, '', 0),
    cookieHeader(req, REMEMBER_COOKIE, '', 0),
  ]);
}

function checkOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const protocol = String(req.headers['x-forwarded-proto'] || (process.env.NODE_ENV === 'production' ? 'https' : 'http')).split(',')[0];
  const sameOriginFetch = req.headers['sec-fetch-site'] === 'same-origin';
  if (!host || (origin ? origin !== `${protocol}://${host}` : !sameOriginFetch)) {
    throw new ApiError(403, 'A solicitação não foi aceita. Atualize a página e tente novamente.');
  }
}

async function readJson(req) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch { throw new ApiError(400, 'Os dados enviados são inválidos.'); }
    }
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) return req.body;
    throw new ApiError(400, 'Os dados enviados são inválidos.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) throw new ApiError(413, 'O arquivo enviado é grande demais.');
    chunks.push(chunk);
  }
  if (!length) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid body');
    return body;
  } catch {
    throw new ApiError(400, 'Os dados enviados são inválidos.');
  }
}

function validateCredentials(email, password) {
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new ApiError(400, 'Digite um e-mail válido.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 120) {
    throw new ApiError(400, 'A senha deve ter entre 8 e 120 caracteres.');
  }
}

function appUrl(req) {
  const configured = process.env.APP_URL;
  if (configured) return configured.replace(/\/+$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const protocol = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0];
  if (!host) throw new ApiError(503, 'O endereço do aplicativo não está configurado.');
  return `${protocol}://${host}`;
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.user_metadata?.name || user.user_metadata?.full_name || '',
    createdAt: user.created_at,
  };
}

async function requestUser(req, res) {
  const cookies = parseCookies(req);
  let accessToken = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];
  const remember = cookies[REMEMBER_COOKIE] === '1';
  if (!accessToken && !refreshToken) return null;

  const client = authClient();
  if (accessToken) {
    const { data, error } = await client.auth.getUser(accessToken);
    if (!error && data.user) return { user: data.user, accessToken };
  }
  if (refreshToken) {
    const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
    if (!error && data.session) {
      setSessionCookies(req, res, data.session, remember);
      return { user: data.session.user, accessToken: data.session.access_token };
    }
  }
  clearSessionCookies(req, res);
  return null;
}

async function requireUser(req, res) {
  const session = await requestUser(req, res);
  if (!session) throw new ApiError(401, 'Sua sessão expirou. Entre novamente.');
  return session;
}

const validMonth = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const validMoney = value => Number.isFinite(value) && value >= 0 &&
  value <= 1_000_000_000 && Number.isSafeInteger(Math.round(value * 100));
const validId = value => typeof value === 'string' && /^[\w-]{1,40}$/.test(value);

export function validFinancialData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.meses || typeof data.meses !== 'object' || Array.isArray(data.meses)) return false;
  const months = Object.entries(data.meses);
  if (months.length > 240) return false;
  let itemCount = 0;
  for (const [key, month] of months) {
    if (!validMonth(key) || !month || typeof month !== 'object' || Array.isArray(month) ||
      !Array.isArray(month.receitas) || !Array.isArray(month.despesas) ||
      month.receitas.length > 2000 || month.despesas.length > 2000) return false;
    itemCount += month.receitas.length + month.despesas.length;
    if (itemCount > 20000) return false;
    for (const item of [...month.receitas, ...month.despesas]) {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.nome !== 'string' || !item.nome.trim() || item.nome.length > 200 ||
        !validMoney(item.valor) ||
        (item.id !== undefined && !validId(item.id)) ||
        (item.recId !== undefined && !validId(item.recId)) ||
        (item.status !== undefined && !['pendente', 'pago'].includes(item.status)) ||
        (item.venc !== undefined && item.venc !== '' && !validDate(item.venc)) ||
        (item.cat !== undefined && (typeof item.cat !== 'string' || item.cat.length > 100)) ||
        (item.n !== undefined && (!Number.isSafeInteger(item.n) || item.n < 1 || item.n > 600))) return false;
    }
  }
  if (data.recorrentes !== undefined && (!Array.isArray(data.recorrentes) || data.recorrentes.length > 2000)) return false;
  for (const recurring of data.recorrentes || []) {
    if (!recurring || typeof recurring !== 'object' || Array.isArray(recurring) ||
      !validId(recurring.id) || typeof recurring.nome !== 'string' || !recurring.nome.trim() || recurring.nome.length > 200 ||
      !validMoney(recurring.valor) || !validMonth(recurring.inicio) ||
      (recurring.tipo !== undefined && !['despesas', 'receitas'].includes(recurring.tipo)) ||
      (recurring.dia !== undefined && recurring.dia !== '' && (!Number.isSafeInteger(recurring.dia) || recurring.dia < 1 || recurring.dia > 31)) ||
      (recurring.total !== undefined && (!Number.isSafeInteger(recurring.total) || recurring.total < 0 || recurring.total > 600)) ||
      !Number.isSafeInteger(recurring.primeira) || recurring.primeira < 1 || recurring.primeira > 600 ||
      (recurring.pulados !== undefined && (!Array.isArray(recurring.pulados) || recurring.pulados.length > 240 || !recurring.pulados.every(validMonth))) ||
      (recurring.cat !== undefined && (typeof recurring.cat !== 'string' || recurring.cat.length > 100))) return false;
  }
  if (data.cofres !== undefined && (!Array.isArray(data.cofres) || data.cofres.length > 500)) return false;
  for (const cofre of data.cofres || []) {
    if (!cofre || typeof cofre !== 'object' || Array.isArray(cofre) ||
      !validId(cofre.id) || typeof cofre.nome !== 'string' || !cofre.nome.trim() || cofre.nome.length > 40 ||
      !validMoney(cofre.alvo) || !validMoney(cofre.guardado)) return false;
  }
  if (data.metas !== undefined) {
    if (!data.metas || typeof data.metas !== 'object' || Array.isArray(data.metas)) return false;
    for (const [month, target] of Object.entries(data.metas)) if (!validMonth(month) || !validMoney(target)) return false;
  }
  if (data.perfil !== undefined && data.perfil !== null) {
    const profile = data.perfil;
    if (typeof profile !== 'object' || Array.isArray(profile) ||
      (profile.nome !== undefined && (typeof profile.nome !== 'string' || profile.nome.length > 120)) ||
      (profile.tema !== undefined && !['claro', 'escuro'].includes(profile.tema)) ||
      (profile.cor !== undefined && (typeof profile.cor !== 'string' || !/^#[\da-fA-F]{6}$/.test(profile.cor))) ||
      (profile.avatar !== undefined && (!Number.isSafeInteger(profile.avatar) || profile.avatar < 0 || profile.avatar > 4)) ||
      (profile.foto !== undefined && (typeof profile.foto !== 'string' ||
        !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(profile.foto)))) return false;
  }
  if (data.atualizado !== undefined && !Number.isFinite(data.atualizado)) return false;
  try { return Buffer.byteLength(JSON.stringify(data), 'utf8') <= MAX_BODY_BYTES - 1024; } catch { return false; }
}

function invalidMethod(req, res, allowed) {
  if (allowed.includes(req.method)) return false;
  res.setHeader('Allow', allowed.join(', '));
  respond(res, 405, { message: 'Método não permitido.' });
  return true;
}

async function endpoint(req, res, allowed, action) {
  if (invalidMethod(req, res, allowed)) return;
  try {
    if (req.method !== 'GET') checkOrigin(req);
    const result = await action();
    respond(res, result?.status || 200, result?.body ?? null);
  } catch (error) {
    if (error instanceof ApiError) {
      respond(res, error.status, { message: error.message });
      return;
    }
    console.error('Falha em uma API do Ra.cash:', error);
    respond(res, 500, { message: 'Não foi possível concluir a solicitação. Tente novamente.' });
  }
}

export function health(req, res) {
  return endpoint(req, res, ['GET'], async () => ({ body: { status: 'ok' } }));
}

export function authSignup(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const body = await readJson(req);
    validateCredentials(body.email, body.password);
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120) throw new ApiError(400, 'Digite seu nome.');
    const client = authClient();
    const { data, error } = await client.auth.signUp({
      email: body.email.trim().toLowerCase(),
      password: body.password,
      options: {
        data: { name: body.name.trim() },
        emailRedirectTo: `${appUrl(req)}/?auth=verify`,
      },
    });
    if (error) throw new ApiError(400, 'Não foi possível criar a conta. Se você já tem acesso, entre ou recupere a senha.');
    if (data.session) setSessionCookies(req, res, data.session, body.remember !== false);
    return { body: { user: data.user ? publicUser(data.user) : null, requiresConfirmation: !data.session } };
  });
}

export function authLogin(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const body = await readJson(req);
    validateCredentials(body.email, body.password);
    const { data, error } = await authClient().auth.signInWithPassword({ email: body.email.trim().toLowerCase(), password: body.password });
    if (error || !data.session) throw new ApiError(401, 'E-mail ou senha incorretos.');
    setSessionCookies(req, res, data.session, body.remember !== false);
    return { body: { user: publicUser(data.user) } };
  });
}

export function authVerify(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const body = await readJson(req);
    if (typeof body.email !== 'string' || typeof body.token !== 'string' || !/^\d{8}$/.test(body.token.trim())) {
      throw new ApiError(400, 'Digite o código de oito dígitos enviado por e-mail.');
    }
    const { data, error } = await authClient().auth.verifyOtp({
      email: body.email.trim().toLowerCase(),
      token: body.token.trim(),
      type: 'signup',
    });
    if (error || !data.session) throw new ApiError(400, 'O código está incorreto ou expirou. Solicite outro e tente novamente.');
    setSessionCookies(req, res, data.session, body.remember !== false);
    return { body: { user: publicUser(data.user) } };
  });
}

export function authRecovery(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const body = await readJson(req);
    if (typeof body.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())) throw new ApiError(400, 'Digite um e-mail válido.');
    const { error } = await authClient().auth.resetPasswordForEmail(body.email.trim().toLowerCase(), {
      redirectTo: `${appUrl(req)}/?auth=recovery`,
    });
    if (error) throw new ApiError(400, 'Não foi possível enviar a recuperação agora. Tente novamente mais tarde.');
    return { body: { ok: true } };
  });
}

export function authSession(req, res) {
  return endpoint(req, res, ['GET', 'POST'], async () => {
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.code === 'string' && body.code) {
        const { data, error } = await authClient().auth.exchangeCodeForSession(body.code);
        if (error || !data.session) throw new ApiError(401, 'O link de autenticação expirou. Solicite outro.');
        setSessionCookies(req, res, data.session, true);
        return { body: { user: publicUser(data.session.user) } };
      }
      if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') throw new ApiError(400, 'O link de autenticação expirou. Solicite outro.');
      const { data, error } = await authClient().auth.getUser(body.access_token);
      if (error || !data.user) throw new ApiError(401, 'O link de autenticação expirou. Solicite outro.');
      setSessionCookies(req, res, { access_token: body.access_token, refresh_token: body.refresh_token }, true);
      return { body: { user: publicUser(data.user) } };
    }
    const session = await requestUser(req, res);
    return { body: { user: session ? publicUser(session.user) : null } };
  });
}

export function authLogout(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const cookies = parseCookies(req);
    if (cookies[ACCESS_COOKIE]) {
      try {
        const client = authClient();
        await setClientSession(client, req, res);
        await client.auth.signOut({ scope: 'local' });
      } catch (error) { console.warn('A sessão foi removida do navegador, mas não pôde ser encerrada remotamente.', error); }
    }
    clearSessionCookies(req, res);
    return { body: { ok: true } };
  });
}

export function authPassword(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const session = await requireUser(req, res);
    const body = await readJson(req);
    validateCredentials(session.user.email, body.currentPassword);
    if (typeof body.newPassword !== 'string' || body.newPassword.length < 8 || body.newPassword.length > 120) {
      throw new ApiError(400, 'A nova senha deve ter entre 8 e 120 caracteres.');
    }
    const { data: verified, error: loginError } = await authClient().auth.signInWithPassword({
      email: session.user.email,
      password: body.currentPassword,
    });
    if (loginError || verified.user.id !== session.user.id) throw new ApiError(401, 'A senha atual está incorreta.');
    const client = authClient();
    await setClientSession(client, req, res);
    const { error } = await client.auth.updateUser({ password: body.newPassword });
    if (error) throw new ApiError(400, 'Não foi possível alterar a senha. Tente novamente.');
    try { await client.auth.signOut({ scope: 'global' }); }
    catch (error) { console.warn('A senha foi alterada, mas sessões anteriores não puderam ser revogadas.', error); }
    clearSessionCookies(req, res);
    return { body: { ok: true } };
  });
}

export function authReset(req, res) {
  return endpoint(req, res, ['POST'], async () => {
    const session = await requireUser(req, res);
    const body = await readJson(req);
    if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 120) {
      throw new ApiError(400, 'A senha deve ter entre 8 e 120 caracteres.');
    }
    const client = authClient();
    await setClientSession(client, req, res);
    const { error } = await client.auth.updateUser({ password: body.password });
    if (error) throw new ApiError(400, 'Não foi possível redefinir a senha. Solicite um novo link.');
    try { await client.auth.signOut({ scope: 'global' }); }
    catch (error) { console.warn('A senha foi redefinida, mas sessões anteriores não puderam ser revogadas.', error); }
    clearSessionCookies(req, res);
    return { body: { ok: true } };
  });
}

export function accountDelete(req, res) {
  return endpoint(req, res, ['DELETE'], async () => {
    const session = await requireUser(req, res);
    const body = await readJson(req);
    if (typeof body.password !== 'string') throw new ApiError(400, 'Confirme sua senha para excluir a conta.');
    const { data: verified, error: loginError } = await authClient().auth.signInWithPassword({
      email: session.user.email,
      password: body.password,
    });
    if (loginError || verified.user.id !== session.user.id) throw new ApiError(401, 'A senha está incorreta.');
    const client = authClient();
    await setClientSession(client, req, res);
    const { error } = await client.rpc('delete_my_account');
    if (error) throw new ApiError(500, 'Não foi possível excluir a conta. Tente novamente.');
    clearSessionCookies(req, res);
    return { body: { ok: true } };
  });
}

export function userData(req, res) {
  return endpoint(req, res, ['GET', 'PUT'], async () => {
    const session = await requireUser(req, res);
    const db = userClient(session.accessToken);
    if (req.method === 'GET') {
      const { data, error } = await db.from('user_data').select('data,updated_at').eq('user_id', session.user.id).maybeSingle();
      if (error) throw error;
      return { body: { data: data?.data ?? null, updatedAt: data?.updated_at ?? null } };
    }

    const body = await readJson(req);
    if (!validFinancialData(body.data)) throw new ApiError(400, 'Os dados da conta não passaram na validação.');
    if (body.expectedUpdatedAt !== null && typeof body.expectedUpdatedAt !== 'string') throw new ApiError(400, 'A versão dos dados não é válida.');
    const { data: current, error: readError } = await db.from('user_data')
      .select('updated_at').eq('user_id', session.user.id).maybeSingle();
    if (readError) throw readError;

    if (!current) {
      if (body.expectedUpdatedAt !== null) throw new ApiError(409, 'Os dados da nuvem mudaram. Atualize e tente novamente.');
      const updatedAt = new Date().toISOString();
      const { data, error } = await db.from('user_data')
        .insert({ user_id: session.user.id, data: body.data, updated_at: updatedAt })
        .select('updated_at').single();
      if (error?.code === '23505') throw new ApiError(409, 'Os dados da nuvem mudaram. Atualize e tente novamente.');
      if (error) throw error;
      return { body: { updatedAt: data.updated_at } };
    }

    if (!body.expectedUpdatedAt || current.updated_at !== body.expectedUpdatedAt) {
      throw new ApiError(409, 'Os dados da nuvem mudaram. Atualize e tente novamente.');
    }
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString();
    const { data, error } = await db.from('user_data')
      .update({ data: body.data, updated_at: updatedAt })
      .eq('user_id', session.user.id).eq('updated_at', current.updated_at)
      .select('updated_at').maybeSingle();
    if (error) throw error;
    if (!data) throw new ApiError(409, 'Os dados da nuvem mudaram. Atualize e tente novamente.');
    return { body: { updatedAt: data.updated_at } };
  });
}
