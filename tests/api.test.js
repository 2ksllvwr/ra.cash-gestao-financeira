import test from 'node:test';
import assert from 'node:assert/strict';
import { authSession, authSignup, authVerify, health, userData } from '../server/api.js';

function createRequest(method, { headers = {}, body } = {}) {
  return { method, headers, body };
}

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    payload: '',
    setHeader(name, value) {
      this.headers[name] = value;
    },
    end(payload = '') {
      this.payload = payload;
    },
  };
}

async function invoke(handler, req) {
  const res = createResponse();
  await handler(req, res);
  return {
    status: res.statusCode,
    headers: res.headers,
    body: res.payload ? JSON.parse(res.payload) : null,
  };
}

test('health endpoint reports liveness without exposing service details', async () => {
  const response = await invoke(health, createRequest('GET'));

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'ok' });
  assert.equal(response.headers['Cache-Control'], 'no-store');
});

test('session endpoint returns an anonymous session when no cookies are sent', async () => {
  const response = await invoke(authSession, createRequest('GET'));

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { user: null });
  assert.equal(response.headers['Cache-Control'], 'no-store');
});

test('financial data endpoint rejects requests without an authenticated session', async () => {
  const response = await invoke(userData, createRequest('GET'));

  assert.equal(response.status, 401);
  assert.equal(response.body.message, 'Sua sessão expirou. Entre novamente.');
});

test('signup rejects invalid credentials before contacting the auth provider', async () => {
  const response = await invoke(authSignup, createRequest('POST', {
    body: { name: 'Teste', email: 'email-invalido', password: 'senha-segura' },
  }));

  assert.equal(response.status, 400);
  assert.equal(response.body.message, 'Digite um e-mail válido.');
});

test('email verification accepts eight-digit codes and rejects six-digit codes', async () => {
  const configKeys = [
    'SUPABASE_URL',
    'VITE_SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ];
  const originalConfig = new Map(configKeys.map(key => [key, process.env[key]]));

  for (const key of configKeys) delete process.env[key];
  try {
    const shortCode = await invoke(authVerify, createRequest('POST', {
      body: { email: 'teste@example.com', token: '123456' },
    }));
    assert.equal(shortCode.status, 400);
    assert.equal(shortCode.body.message, 'Digite o código de oito dígitos enviado por e-mail.');

    const eightDigitCode = await invoke(authVerify, createRequest('POST', {
      body: { email: 'teste@example.com', token: '12345678' },
    }));
    assert.equal(eightDigitCode.status, 503);
    assert.equal(eightDigitCode.body.message, 'O serviço de contas está indisponível. Tente novamente mais tarde.');
  } finally {
    for (const [key, value] of originalConfig) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('state-changing requests reject a mismatched origin', async () => {
  const response = await invoke(authSignup, createRequest('POST', {
    headers: { origin: 'https://outro-site.example', host: 'racash.example' },
    body: { name: 'Teste', email: 'teste@example.com', password: 'senha-segura' },
  }));

  assert.equal(response.status, 403);
  assert.equal(response.body.message, 'A solicitação não foi aceita. Atualize a página e tente novamente.');
});

test('unsupported methods return an explicit Allow header', async () => {
  const response = await invoke(userData, createRequest('POST'));

  assert.equal(response.status, 405);
  assert.equal(response.headers.Allow, 'GET, PUT');
  assert.equal(response.body.message, 'Método não permitido.');
});
