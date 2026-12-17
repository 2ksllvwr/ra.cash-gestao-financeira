import test from 'node:test';
import assert from 'node:assert/strict';
import { authSession, authSignup, authVerify, health, userData, validFinancialData } from '../server/api.js';

function createRequest(method, { headers = {}, body } = {}) {
  return { method, headers, body };
}

const sameOriginHeaders = {
  origin: 'http://racash.example',
  host: 'racash.example',
  'x-forwarded-proto': 'http',
};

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
    headers: sameOriginHeaders,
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
      headers: sameOriginHeaders,
      body: { email: 'teste@example.com', token: '123456' },
    }));
    assert.equal(shortCode.status, 400);
    assert.equal(shortCode.body.message, 'Digite o código de oito dígitos enviado por e-mail.');

    const eightDigitCode = await invoke(authVerify, createRequest('POST', {
      headers: sameOriginHeaders,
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

test('state-changing requests reject a missing origin and fetch-site context', async () => {
  const response = await invoke(authSignup, createRequest('POST', {
    headers: { host: 'racash.example' },
    body: { name: 'Teste', email: 'email-invalido', password: 'senha-segura' },
  }));

  assert.equal(response.status, 403);
  assert.equal(response.body.message, 'A solicitação não foi aceita. Atualize a página e tente novamente.');
});

test('same-origin fetch metadata is accepted when Origin is absent', async () => {
  const response = await invoke(authSignup, createRequest('POST', {
    headers: { host: 'racash.example', 'x-forwarded-proto': 'http', 'sec-fetch-site': 'same-origin' },
    body: { name: 'Teste', email: 'email-invalido', password: 'senha-segura' },
  }));

  assert.equal(response.status, 400);
  assert.equal(response.body.message, 'Digite um e-mail válido.');
});

test('financial data validation accepts the application data shape', () => {
  assert.equal(validFinancialData({
    meses: {
      '2026-12': {
        receitas: [{ id: 'abc1234', nome: 'Salário', valor: 2500, venc: '2026-12-05', status: 'pago' }],
        despesas: [{ id: 'xyz9876', nome: 'Aluguel', valor: 1200, venc: '2026-12-10', status: 'pendente', cat: 'Casa' }],
      },
    },
    recorrentes: [{
      id: 'rec1234', nome: 'Aluguel', valor: 1200, dia: 10, inicio: '2026-12',
      tipo: 'despesas', total: 0, primeira: 1, pulados: [], cat: 'Casa',
    }],
    cofres: [{ id: 'cof1234', nome: 'Viagem', alvo: 1000, guardado: 50 }],
    metas: { '2026-12': 3000 },
    perfil: { nome: 'Teste', tema: 'escuro', cor: '#8b5cf6', avatar: 2 },
    atualizado: 1797530400000,
  }), true);
});

test('financial data validation rejects invalid nested records and dates', () => {
  const base = { meses: { '2026-12': { receitas: [], despesas: [] } } };

  assert.equal(validFinancialData({
    ...base,
    meses: { '2026-13': { receitas: [], despesas: [] } },
  }), false);
  assert.equal(validFinancialData({
    ...base,
    meses: { '2026-12': { receitas: [{ nome: 'Item', valor: 1, venc: '2026-02-30' }], despesas: [] } },
  }), false);
  assert.equal(validFinancialData({
    ...base,
    recorrentes: [{ id: 'rec1234', nome: 'Fixa', valor: 10, inicio: '2026-12', primeira: 1, pulados: {} }],
  }), false);
  assert.equal(validFinancialData({
    ...base,
    cofres: [{ id: 'cof1234', nome: 'Meta', alvo: 100, guardado: -1 }],
  }), false);
  assert.equal(validFinancialData({
    ...base,
    perfil: { avatar: 8 },
  }), false);
});

test('unsupported methods return an explicit Allow header', async () => {
  const response = await invoke(userData, createRequest('POST'));

  assert.equal(response.status, 405);
  assert.equal(response.headers.Allow, 'GET, PUT');
  assert.equal(response.body.message, 'Método não permitido.');
});
