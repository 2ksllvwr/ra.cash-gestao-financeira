
const CHAVE = "planilha_financeira_v2";
const CHAVE_ANTIGA = "planilha_outubro_v1"; // versão anterior (não é apagada)
let apiSyncAtiva = false, apiSyncEmAndamento = false;
let apiAtualizadoEm = null, apiTimer = null, apiRetry = 0;
let verificacaoEmailPendente = '', lembrarSessaoPendente = true;
const TIPOS = {
  despesas: { titulo:"Despesas", um:"despesa", feito:"Pago", marcar:"Marcar pago", filtro:"Pagas" },
  receitas: { titulo:"Receitas", um:"receita", feito:"Recebido", marcar:"Marcar recebido", filtro:"Recebidas" },
};

const $ = (s, base=document) => base.querySelector(s);
const fmt = new Intl.NumberFormat('pt-BR', { style:'currency', currency:'BRL' });
const uid = () => Math.random().toString(36).slice(2,9);
const esc = s => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
async function requisicaoApi(path,{method='GET',body}={}){
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000);
  const options={method,credentials:'same-origin',headers:{},signal:controller.signal};
  if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  let response;
  try{ response=await fetch(path,options); }
  catch(error){
    if(error.name==='AbortError') throw new Error('O serviço demorou demais para responder. Tente novamente.');
    if(error instanceof TypeError) throw new Error('Não foi possível conectar ao serviço de contas. Verifique a conexão e tente novamente.');
    throw error;
  }finally{ clearTimeout(timeout); }
  let payload={};
  try{payload=await response.json();}catch(e){if(response.status!==204) console.warn('A API retornou uma resposta sem JSON válido.',e);}
  if(!response.ok){
    const error=new Error(payload.message||'Não foi possível concluir a solicitação. Tente novamente.');
    error.status=response.status;
    throw error;
  }
  return payload;
}

/* Dinheiro é somado em centavos para não dar erro de arredondamento */
const soma = lista => lista.reduce((t,x) => t + Math.round(x.valor*100), 0) / 100;

/* Aceita 1.200,50 · 1200,50 · 1200.50 · R$ 80. Devolve null se for inválido. */
function lerValor(txt){
  let s = String(txt).replace(/R\$|\s/g,'');
  if (s.includes(',')) s = s.replace(/\./g,'').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g,'');
  return /^\d+(\.\d+)?$/.test(s) ? Math.round(Number(s)*100)/100 : null;
}
/* Datas no formato AAAA-MM-DD, sempre no horário do aparelho */
const DIAS_ALERTA = 7; // quantos dias antes a conta entra na fila
const diasAte = venc => {
  const [a,m,d] = venc.split('-').map(Number), h = new Date();
  return Math.round((Date.UTC(a,m-1,d) - Date.UTC(h.getFullYear(), h.getMonth(), h.getDate())) / 864e5);
};
const dataNoMes = (chave, dia) => {
  const [a,m] = chave.split('-').map(Number);
  return `${chave}-${String(Math.min(dia, new Date(a,m,0).getDate())).padStart(2,'0')}`;
};
/* Quem já tinha só o "dia" preenchido ganha a data completa */
function converterDias(d){
  for (const [chave,m] of Object.entries(d.meses))
    for (const x of [...m.receitas, ...m.despesas]){
      if (x.dia && !x.venc) x.venc = dataNoMes(chave, x.dia);
      delete x.dia;
    }
  return d;
}


let dados;
function carregar(){
  try{
    const arquivo = lerDoArquivo(), salvo = JSON.parse(localStorage.getItem(CHAVE));
    /* vale o que for mais novo: o do arquivo ou o do navegador */
    if (arquivo && (!salvo || (arquivo.atualizado || 0) >= (salvo.atualizado || 0))) return arquivo;
    if (salvo) return salvo;
    const antigo = JSON.parse(localStorage.getItem(CHAVE_ANTIGA));
    if (antigo) return { meses:{ "2026-10":{ receitas:antigo.receitas, despesas:antigo.despesas } } };
  }catch(e){ console.warn("Não foi possível ler os dados salvos.", e); }
  return { meses:{} }; // primeira vez: começa vazio
}
/* Os dados vivem em dois lugares: no navegador (automático) e dentro deste arquivo (botão Salvar) */
let ultimoConteudo = "", noArquivo = null;
const conteudo = () => JSON.stringify({ ...dados, atualizado:undefined });
function lerDoArquivo(){
  try{ return JSON.parse($('#dados-salvos').textContent); }catch(e){ return null; }
}
function salvar(){
  const atual = conteudo();
  if (atual !== ultimoConteudo){ dados.atualizado = Date.now(); ultimoConteudo = atual; }
  try{ if (CONTA) localStorage.setItem(chaveDados(CONTA.id), JSON.stringify(dados)); }
  catch(e){ console.warn("O navegador não deixou salvar.", e); }
  mostrarEstado();
  agendarSalvamentoServidor();
}
/* ===== Fixas e parceladas =====
   Cada uma é um "modelo" em dados.recorrentes; todo mês recebe o seu lançamento. */
const chaveDe = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
const somarMes = (chave, n) => { const [a,m] = chave.split('-').map(Number); return chaveDe(new Date(a, m-1+n, 1)); };
const difMes = (de, ate) => { const [a,m] = de.split('-').map(Number), [b,n] = ate.split('-').map(Number); return (b-a)*12 + n - m; };
const recDe = x => x.recId && dados.recorrentes.find(r => r.id === x.recId);
const pagas = r => r.primeira - 1 + Object.values(dados.meses)
  .reduce((t,m) => t + m.despesas.filter(x => x.recId === r.id && x.status === 'pago').length, 0);

function gerar(chave){
  for (const r of dados.recorrentes){
    const passo = difMes(r.inicio, chave);
    if (passo < 0 || r.pulados.includes(chave)) continue;
    const n = r.primeira + passo;
    if (r.total && n > r.total) continue;
    const lista = (dados.meses[chave] ||= { receitas:[], despesas:[] })[r.tipo || 'despesas'];
    if (lista.some(x => x.recId === r.id)) continue;
    const igual = lista.find(x => !x.recId && x.nome === r.nome); // evita duplicar conta já copiada
    const item = igual || { id:uid(), nome:r.nome, valor:r.valor, status:"pendente",
      venc: r.dia ? dataNoMes(chave, r.dia) : "", ...(r.cat && { cat:r.cat }) };
    item.recId = r.id;
    if (r.total) item.n = n;
    if (!igual) lista.push(item);
  }
}
/* Gera até o mês que vem (para a fila) e também o mês que está na tela */
function gerarTudo(){
  const limite = somarMes(chaveDe(new Date()), 1);
  for (const r of dados.recorrentes)
    for (let k = r.inicio; k <= limite; k = somarMes(k, 1)) gerar(k);
  gerar(mes);
}
function criarRecorrente(item, total, primeira, inicio = mes, tipo = 'despesas'){
  const r = { id:uid(), nome:item.nome, valor:item.valor, dia: item.venc ? Number(item.venc.slice(8)) : "",
    inicio, tipo, total, primeira, pulados:[], ...(item.cat && { cat:item.cat }) };
  dados.recorrentes.push(r);
  item.recId = r.id;
  if (total) item.n = primeira;
}
/* Desfixar / cancelar parcelamento: o que já foi pago fica no histórico */
function encerrar(r){
  for (const [chave,m] of Object.entries(dados.meses)){
    const t = r.tipo || 'despesas';
    m[t] = m[t].filter(x => !(x.recId === r.id && chave > mes && x.status !== 'pago'));
    for (const x of m[t]) if (x.recId === r.id){ delete x.recId; delete x.n; }
  }
  dados.recorrentes = dados.recorrentes.filter(x => x !== r);
}
/* Editar uma fixa/parcelada vale para este mês e os próximos ainda não pagos */
function propagar(item, campo){
  const r = recDe(item);
  if (!r) return;
  if (campo === 'venc') r.dia = item.venc ? Number(item.venc.slice(8)) : "";
  else r[campo] = item[campo];
  for (const [chave,m] of Object.entries(dados.meses))
    for (const x of m[r.tipo || 'despesas'])
      if (chave > mes && x.recId === r.id && x.status !== 'pago')
        x[campo] = campo === 'venc' ? (r.dia ? dataNoMes(chave, r.dia) : "") : item[campo];
}
const avulsas = m => m ? [...m.receitas, ...m.despesas].filter(x => !x.recId) : [];

let mes; // formato AAAA-MM
const mesAtual = () => dados.meses[mes] || { receitas:[], despesas:[] };
const garantirMes = () => dados.meses[mes] ||= { receitas:[], despesas:[] };
const temItens = m => m && (m.receitas.length || m.despesas.length);
const nomeMes = chave => {
  const [a,m] = chave.split('-').map(Number);
  const t = new Date(a, m-1, 1).toLocaleDateString('pt-BR', { month:'long', year:'numeric' });
  return t[0].toUpperCase() + t.slice(1);
};
const tiposDaTela = () => tela === 'contas' ? ['despesas'] : tela === 'receitas' ? ['receitas'] : ['despesas','receitas'];
const temAvulsas = m => !!m && tiposDaTela().some(t => m[t].some(x => !x.recId));
const mesAnterior = () => Object.keys(dados.meses).filter(k => k < mes && temAvulsas(dados.meses[k])).sort().pop();
function mudarMes(passo){
  const [a,m] = mes.split('-').map(Number);
  const d = new Date(a, m-1+passo, 1);
  mes = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
  esconderAviso();
  render();
}

const atrasado = x => x.status !== 'pago' && !!x.venc && diasAte(x.venc) < 0;

/* Janela com as perguntas do parcelamento */
function perguntarParcelas(nome, valor, diaSugerido, aoSalvar){
  const dlg = $('#dlg'), f = $('#dlg-form'), campos = f.elements;
  f.reset();
  $('#dlg-info').textContent = `${nome} · ${fmt.format(valor)} por parcela`;
  campos.dia.value = diaSugerido || '';
  campos.pagas.value = 0;
  const hoje = chaveDe(new Date()), base = mes < hoje ? hoje : mes; // nunca sugere mês que já passou
  const meses = [base, somarMes(base, 1)];
  campos.quando.innerHTML = meses.map(k => `<option value="${k}">${nomeMes(k)}</option>`).join('');
  /* se o dia já passou neste mês, sugere começar no próximo */
  campos.dia.oninput = () => {
    const d = Number(campos.dia.value);
    campos.quando.value = d >= 1 && diasAte(dataNoMes(base, d)) < 0 ? meses[1] : meses[0];
  };
  campos.dia.oninput();
  campos.total.oninput = () => campos.total.setCustomValidity('');
  campos.pagas.oninput = campos.total.oninput;
  f.onsubmit = e => {
    const total = Number(campos.total.value), jaPagas = Number(campos.pagas.value);
    if (jaPagas >= total){
      e.preventDefault();
      campos.total.setCustomValidity('O total precisa ser maior que a quantidade já paga.');
      campos.total.reportValidity();
      return;
    }
    aoSalvar({ dia:Number(campos.dia.value), total, primeira:jaPagas+1, inicio:campos.quando.value });
  };
  dlg.showModal();
}

/* Coloca a conta no mês escolhido, com o vencimento no dia informado */
function parcelar(item, p){
  const lista = garantirMes().despesas, i = lista.indexOf(item);
  if (i >= 0 && item.status === 'pago' && p.inicio !== mes) item = { ...item, id:uid(), status:"pendente" }; // mantém o pago no histórico
  else if (i >= 0) lista.splice(i, 1);
  (dados.meses[p.inicio] ||= { receitas:[], despesas:[] }).despesas.push(item);
  item.venc = dataNoMes(p.inicio, p.dia);
  criarRecorrente(item, p.total, p.primeira, p.inicio);
  if (p.inicio !== mes) mes = p.inicio; // mostra onde a parcela foi parar
}

function baixar(nome, texto, tipo){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([texto], { type:tipo }));
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportarCSV(tipo){
  const aspas = s => {
    s = String(s);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // evita que o Excel leia como fórmula
    return '"' + s.replace(/"/g,'""') + '"';
  };
  const linhas = mesAtual()[tipo].map(x => [aspas(x.nome), x.valor.toFixed(2).replace('.',','), x.venc ? x.venc.split('-').reverse().join('/') : '',
    x.status === 'pago' ? TIPOS[tipo].feito : 'Pendente'].join(';'));
  baixar(`${tipo}_${mes}.csv`, '\ufeff' + ['Nome;Valor;Data;Status', ...linhas].join('\n'), 'text/csv;charset=utf-8');
}

function formatoSeguro(d){
  const id = v => v === undefined || /^[\w-]{1,40}$/.test(v);
  const num = v => v === undefined || Number.isFinite(v);
  const itens = Object.values(d.meses).flatMap(m => [...m.receitas, ...m.despesas]);
  return itens.every(x => id(x.id) && id(x.recId) && (!x.venc || /^\d{4}-\d{2}-\d{2}$/.test(x.venc)))
    && (d.recorrentes || []).every(r => id(r.id) && typeof r.nome === 'string' && num(r.valor) && num(r.total) && num(r.primeira))
    && (d.cofres || []).every(c => id(c.id) && num(c.alvo) && num(c.guardado))
    && (!d.perfil?.foto || /^data:image\/[a-z+]+;base64,[A-Za-z0-9+\/=]+$/.test(d.perfil.foto));
}
function backupValido(d){
  return d && d.meses && (d.recorrentes === undefined || Array.isArray(d.recorrentes)) && Object.entries(d.meses).every(([k,m]) => /^\d{4}-\d{2}$/.test(k) &&
    ['receitas','despesas'].every(t => Array.isArray(m[t]) && m[t].every(x => typeof x.nome === 'string' && Number.isFinite(x.valor))));
}

/* ===== Salvar dentro do próprio arquivo (Chrome e Edge no computador) ===== */
const naInternet = location.protocol.startsWith('http');
const podeGravar = !naInternet && 'showOpenFilePicker' in window;
const hora = d => d.toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' });
function mostrarEstado(){
  const e = $('#salvar');
  if (!podeGravar){ e.className = 'ok'; e.textContent = '✓ Salvo'; e.title = 'Salvo neste navegador'; return; }
  const ok = noArquivo === dados.atualizado;
  e.className = ok ? 'ok' : 'pendente';
  e.textContent = ok ? '✓ Salvo' : 'Salvar';
  e.title = ok ? `Salvo no arquivo às ${hora(new Date(noArquivo))}` : 'Há mudanças que ainda não foram salvas no arquivo';
}

/* Lembra qual é o arquivo, para não precisar escolher toda vez */
function guardado(valor){
  return new Promise(resolve => {
    try{
      const req = indexedDB.open('planilha_financeira', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('arquivo');
      req.onerror = () => resolve(null);
      req.onsuccess = () => { try{
        const loja = req.result.transaction('arquivo', 'readwrite').objectStore('arquivo');
        const op = valor ? loja.put(valor, location.pathname) : loja.get(location.pathname);
        op.onsuccess = () => resolve(op.result);
        op.onerror = () => resolve(null);
      }catch(e){ resolve(null); } };
    }catch(e){ resolve(null); }
  });
}
let arquivo = null, gravando = false;
async function salvarNoArquivo(){
  salvar();
  if (naInternet)
    return alert("Tudo certo! Suas alterações são guardadas sozinhas neste navegador, neste aparelho.\n\nPara ter uma cópia ou levar para outro aparelho, use Perfil → Salvar backup.");
  if (!podeGravar)
    return alert("Suas alterações já estão guardadas neste navegador.\n\nPara gravar dentro do arquivo, abra a planilha no Chrome ou no Edge do computador.");
  if (gravando) return;
  gravando = true;
  try{
    if (!arquivo){
      alert("Só na primeira vez: na próxima janela, escolha ESTE mesmo arquivo da planilha e permita a alteração.");
      [arquivo] = await window.showOpenFilePicker({ types:[{ description:"Planilha", accept:{ 'text/html':['.html','.htm'] } }] });
    }
    if (await arquivo.requestPermission({ mode:'readwrite' }) !== 'granted') return;
    const texto = await (await arquivo.getFile()).text();
    const bloco = /(<script type="application\/json" id="dados-salvos">)[\s\S]*?(<\/script>)/;
    if (!bloco.test(texto)){ arquivo = null; return alert("Esse não é o arquivo da planilha. Clique em Salvar e escolha o arquivo certo."); }
    const carimbo = dados.atualizado;
    const json = JSON.stringify(dados).replace(/</g, '\\u003c');
    const escrita = await arquivo.createWritable();
    await escrita.write(texto.replace(bloco, (_, abre, fecha) => abre + json + fecha));
    await escrita.close();
    noArquivo = carimbo;
    await guardado(arquivo);
    renderEspaco();
  }catch(e){
    if (e.name !== 'AbortError'){
      console.warn(e); arquivo = null;
      alert("Não consegui gravar no arquivo. Suas alterações continuam guardadas no navegador. Tente salvar de novo.");
    }
  }finally{ gravando = false; mostrarEstado(); }
}

/* ===== Perfil e saudação ===== */
function renderPerfil(){
  const d = new Date(), h = d.getHours();
  const [ola, icone] = h >= 5 && h < 12 ? ['Bom dia','☀️'] : h >= 12 && h < 18 ? ['Boa tarde','🌤️'] : ['Boa noite','🌙'];
  const nome = dados.perfil?.nome || '';
  document.querySelectorAll('.saudacao').forEach(e => e.textContent = `${ola}${nome ? ', ' + nome : ''} ${icone}`);
  const dia = d.toLocaleDateString('pt-BR', { weekday:'long', day:'numeric', month:'long' });
  $('.agora').textContent = `${hora(d)} · ${d.toLocaleDateString('pt-BR', { day:'numeric', month:'short' })}`;
  $('#relogio').textContent = hora(d);
  $('#data-hoje').textContent = dia;
  mostrarFoto(nome);
  renderConta();
}
/* A foto é cortada em quadrado e reduzida, para a planilha continuar leve */
let fotoNaTela = null;
function mostrarFoto(nome){
  const propria = String(dados.perfil?.foto || '').startsWith('data:image/') ? dados.perfil.foto : '';
  const foto = GUAXINIM[dados.perfil?.avatar] || propria;
  const marca = foto + '|' + nome;
  if (marca === fotoNaTela) return; // evita redesenhar a cada segundo
  fotoNaTela = marca;
  for (const id of ['#avatar', '#mini-foto']){
    const alvo = $(id);
    if (foto){
      const img = new Image();
      img.src = foto; img.alt = '';
      alvo.replaceChildren(img);
    } else alvo.textContent = nome ? [...nome][0].toUpperCase() : '👤';
  }
  $('#remover-foto').hidden = !foto;
}
async function guardarFoto(file){
  const url = URL.createObjectURL(file);
  try{
    const img = new Image();
    img.src = url;
    await img.decode();
    const lado = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d').drawImage(img, (img.naturalWidth-lado)/2, (img.naturalHeight-lado)/2, lado, lado, 0, 0, 256, 256);
    dados.perfil = { ...dados.perfil, foto:c.toDataURL('image/jpeg', .85) };
    delete dados.perfil.avatar;
    salvar(); renderPerfil(); renderEspaco();
  }catch(e){
    alert("Não consegui abrir essa imagem. Tente uma foto JPG ou PNG.");
  }finally{ URL.revokeObjectURL(url); }
}

/* ===== Categorias ===== */
const CATEGORIAS = ["Casa","Cartão","Empréstimo","Alimentação","Transporte","Saúde","Assinaturas","Impostos","Outros"];
/* Contas antigas não têm categoria: o nome dá a pista (e dá para trocar ao editar) */
function adivinharCat(nome){
  const n = nome.normalize('NFD').replace(/[̀-ͯ]/g,'').toUpperCase();
  const regras = [[/CARTAO/,"Cartão"],[/EMPRESTIMO|CRED|FINANCIAMENTO/,"Empréstimo"],[/CONDOMINIO|TERRENO|INTERNET|ALUGUEL|\bLUZ\b|ENERGIA|\bAGUA\b|\bGAS\b/,"Casa"],
    [/PRIME|NETFLIX|SPOTIFY/,"Assinaturas"],[/OCULOS|FARMACIA|MEDICO|DENTISTA/,"Saúde"],[/\bMEI\b|IMPOSTO|IPTU|IPVA/,"Impostos"],
    [/MERCADO|COMIDA|FEIRA|IFOOD/,"Alimentação"],[/UBER|GASOLINA|ONIBUS|MOTO|CARRO/,"Transporte"]];
  return regras.find(([re]) => re.test(n))?.[1] || "Outros";
}
const catDe = x => x.cat || adivinharCat(x.nome);

/* ===== Meta de recebimentos ===== */
const ESTAGIOS = [
  { min:0,   nome:"Triste",      frase:"Mês começando magro. Bora correr atrás!", cor:"#8fa8c8" },
  { min:26,  nome:"Desconfiado", frase:"Hmm... já saiu do lugar. Continua!",      cor:"#f0a868" },
  { min:51,  nome:"Confiante",   frase:"Passou da metade. Bom ritmo!",           cor:"#a78bfa" },
  { min:76,  nome:"Empolgado",   frase:"Quase lá! Falta pouco.",                 cor:"#9fdc7a" },
  { min:100, nome:"Rei",         frase:"Meta batida! A coroa é sua.",            cor:"#ffcf3f" },
];
const nivel = pct => ESTAGIOS.reduce((n,e,i) => pct >= e.min ? i : n, 0);

/* Mascote oficial: o guaxinim, uma imagem para cada estágio (guardadas dentro do arquivo) */
const GUAXINIM = [
"/assets/mascote-0.webp",
"/assets/mascote-1.webp",
"/assets/mascote-2.webp",
"/assets/mascote-3.webp",
"/assets/mascote-4.webp"
];
const carinha = (i, rotulo) => `<img class="cara" src="${GUAXINIM[i]}" alt="${rotulo || 'Guaxinim ' + ESTAGIOS[i].nome.toLowerCase()}" />`;

/* A meta de um mês vale para os seguintes até você mudar */
function metaDe(chave){
  const k = Object.keys(dados.metas || {}).filter(k => k <= chave).sort().pop();
  return k ? dados.metas[k] : 0;
}
/* Grava a meta em cada mês que já começou, para o histórico não mudar depois */
function congelarMetas(){
  const hoje = chaveDe(new Date());
  for (const k of Object.keys(dados.meses).sort())
    if (k <= hoje && temItens(dados.meses[k]) && dados.metas && dados.metas[k] === undefined && metaDe(k)) dados.metas[k] = metaDe(k);
}
/* Tudo é calculado dos lançamentos; nada é digitado em Metas */
function resumoDe(chave){
  const m = dados.meses[chave] || { receitas:[], despesas:[] };
  const entrou = soma(m.receitas.filter(x => x.status === 'pago')), saiu = soma(m.despesas), meta = metaDe(chave);
  const pct = meta ? Math.floor(cent(entrou)/cent(meta)*100) : 0;
  return { chave, entrou, saiu, meta, pct, saldo:(cent(entrou)-cent(saiu))/100, nivel: meta ? nivel(pct) : null, tem: temItens(m) };
}

let nivelNaTela = null;
function renderReceitas(){
  const r = resumoDe(mes), e = ESTAGIOS[r.nivel ?? 0], falta = Math.max(0, cent(r.meta)-cent(r.entrou))/100;
  const receitas = mesAtual().receitas;
  const aReceber = soma(receitas.filter(x => x.status !== 'pago'));
  const marca = mes + ':' + r.nivel;
  $('#meta-card').innerHTML = r.meta ? `
    <div class="personagem ${marca !== nivelNaTela ? 'pula' : ''}">${carinha(r.nivel)}</div>
    <strong class="nivel">${e.nome}</strong><div class="sub">${e.frase}</div>
    <div class="pct">${r.pct}%</div>
    <div class="barra meta-barra"><div style="width:${Math.min(100,r.pct)}%;background:${e.cor}"></div></div>
    <div class="linha"><span>Recebido <b>${fmt.format(r.entrou)}</b></span><span class="sub">Meta ${fmt.format(r.meta)}</span></div>
    <div class="sub">${falta ? `Faltam ${fmt.format(falta)}` : r.entrou > r.meta ? `Passou ${fmt.format((cent(r.entrou)-cent(r.meta))/100)} da meta` : 'Na medida!'}${aReceber ? ` · a receber ${fmt.format(aReceber)}` : ''}</div>
    <div class="trilha">${ESTAGIOS.map((s,i) => `<div class="${i === r.nivel ? 'atual' : ''}">${carinha(i)}<span>${s.min}%</span></div>`).join('')}</div>
    <button class="btn cheio" id="definir-meta">Alterar meta</button>`
  : `<div class="personagem">${carinha(2, 'Esperando a meta')}</div>
    <strong class="nivel">Qual é a sua meta?</strong>
    <p class="sub">Diga quanto quer receber em ${nomeMes(mes).split(' ')[0].toLowerCase()} e acompanhe o personagem evoluir.</p>
    <button class="btn primary cheio" id="definir-meta">Definir meta</button>`;
  if (r.nivel === 4 && nivelNaTela && nivelNaTela.startsWith(mes + ':') && nivelNaTela !== marca) confete();
  nivelNaTela = marca;
  $('#lista-rec').innerHTML = [['A receber','pendente','Nada previsto. Use "Vou receber" para anotar o que vai entrar.'],
    ['Recebidas','pago','Nada recebido ainda neste mês.']].map(([titulo, status, vazio]) => {
    const itens = receitas.filter(x => x.status === status).sort((a,b) => (a.venc || '9999').localeCompare(b.venc || '9999'));
    return `<div class="grupo"><h2>${titulo}</h2><b>${fmt.format(soma(itens))}</b></div>
      <ul class="lista">${itens.map(x => cartao(x, mes, 'receitas')).join('') || `<li class="vazio">${mascoteVazio(1)}<span>${vazio}</span></li>`}</ul>`;
  }).join('');
  $('#total-rec').textContent = fmt.format(soma(receitas));
}

/* ===== Painel de Metas (só leitura) ===== */
let ano = new Date().getFullYear();
function renderMetas(){
  const hoje = chaveDe(new Date());
  const meses = Array.from({ length:12 }, (_,i) => resumoDe(`${ano}-${String(i+1).padStart(2,'0')}`));
  /* meses futuros (parcelas já lançadas) não entram no histórico */
  const vividos = meses.filter(r => r.chave <= hoje && r.tem);
  const total = campo => vividos.reduce((t,r) => t + cent(r[campo]), 0)/100;
  const entrou = total('entrou'), saiu = total('saiu'), saldo = (cent(entrou)-cent(saiu))/100;
  const comMeta = vividos.filter(r => r.meta), batidas = comMeta.filter(r => r.pct >= 100).length;
  const maior = Math.max(1, ...vividos.flatMap(r => [r.entrou, r.saiu, r.meta])), teto = maior * 1.08; // folga para a linha da meta
  const curto = k => new Date(ano, Number(k.slice(5))-1, 1).toLocaleDateString('pt-BR', { month:'short' }).replace('.','');

  $('#ano').textContent = ano;
  $('#anual').innerHTML = `
    <div><p class="rotulo">Recebido no ano</p><strong>${fmt.format(entrou)}</strong></div>
    <div><p class="rotulo">Gasto no ano</p><strong>${fmt.format(saiu)}</strong></div>
    <div><p class="rotulo">Saldo</p><strong class="${saldo < 0 ? 'negativo' : ''}">${fmt.format(saldo)}</strong></div>
    <div><p class="rotulo">Metas batidas</p><strong>${comMeta.length ? `${batidas} de ${comMeta.length}` : '—'}</strong></div>`;

  $('#grafico').innerHTML = meses.map(r => {
    const vale = r.chave <= hoje && r.tem;
    const dica = vale ? `${nomeMes(r.chave)}: entrou ${fmt.format(r.entrou)}, saiu ${fmt.format(r.saiu)}${r.meta ? `, meta ${fmt.format(r.meta)} (${r.pct}%)` : ''}` : nomeMes(r.chave);
    return `<div class="col" title="${dica}">
      <div class="barras">${vale ? `<i class="in" style="height:${r.entrou/teto*100}%"></i><i class="out" style="height:${r.saiu/teto*100}%"></i>
        ${r.meta ? `<u style="bottom:${r.meta/teto*100}%"></u>` : ''}` : ''}</div>
      <div class="face">${vale && r.nivel !== null ? carinha(r.nivel) : ''}</div>
      <span class="${r.chave === hoje ? 'agora-mes' : ''}">${curto(r.chave)}</span></div>`;
  }).join('');
  $('#escala').textContent = vividos.length ? `Maior valor no gráfico: ${fmt.format(maior)}` : 'Sem lançamentos neste ano.';

  $('#historico').innerHTML = [...vividos].reverse().map(r => {
    const ant = resumoDe(somarMes(r.chave, -1));
    const dif = ant.tem ? (cent(r.entrou)-cent(ant.entrou))/100 : null;
    return `<div class="card mes-hist">
      <div class="face">${r.nivel !== null ? carinha(r.nivel) : '<span class="sub">sem meta</span>'}</div>
      <div><strong>${nomeMes(r.chave)}</strong><div class="sub">${r.chave === hoje ? 'Em andamento · ' : ''}${r.nivel !== null ? `${ESTAGIOS[r.nivel].nome} · ${r.pct}% da meta de ${fmt.format(r.meta)}` : 'Sem meta definida'}</div></div>
      <div><p class="rotulo">Entrou</p><b>${fmt.format(r.entrou)}</b>${dif ? `<div class="sub">${dif > 0 ? '↑' : '↓'} ${fmt.format(Math.abs(dif))}</div>` : ''}</div>
      <div><p class="rotulo">Saiu</p><b>${fmt.format(r.saiu)}</b></div>
      <div><p class="rotulo">Saldo</p><b class="${r.saldo < 0 ? 'negativo' : ''}">${fmt.format(r.saldo)}</b></div>
      <button class="btn ver-resumo" data-resumo="${r.chave}">Ver resumo</button></div>`;
  }).join('') || `<div class="card vazio">${mascoteVazio(2)}<span>Os meses aparecem aqui sozinhos conforme você registra receitas e despesas.</span></div>`;
}

/* ===== Perfil: cartão, conquistas, sequência, cofrinhos e personalização ===== */
const CORES = [["Roxo","#8b5cf6"],["Azul","#2563eb"],["Verde","#059669"],["Rosa","#db2777"],["Laranja","#ea580c"]];
const NIVEIS = [[0,"Filhote"],[2,"Esperto"],[4,"Ninja"],[6,"Mestre"],[8,"Lenda"]];
const tudoPago = m => !!m && m.despesas.length > 0 && m.despesas.every(x => x.status === 'pago');
const cofres = () => dados.cofres || [];

/* Tudo é calculado dos lançamentos */
function conquistas(){
  const hoje = chaveDe(new Date());
  const chaves = Object.keys(dados.meses).filter(k => k <= hoje && temItens(dados.meses[k])).sort();
  const batidas = chaves.map(resumoDe).filter(r => r.meta && r.pct >= 100).length;
  let azul = 0, maiorAzul = 0, anterior = null;
  for (const k of chaves.filter(k => k < hoje)){
    const r = resumoDe(k);
    azul = r.entrou > r.saiu ? (anterior === somarMes(k,-1) ? azul + 1 : 1) : 0;
    anterior = k; maiorAzul = Math.max(maiorAzul, azul);
  }
  return [
    ["👣","Primeiro passo","Pague sua primeira conta", chaves.some(k => dados.meses[k].despesas.some(x => x.status === 'pago'))],
    ["✅","Mês zerado","Pague todas as contas de um mês", chaves.some(k => tudoPago(dados.meses[k]))],
    ["🎯","Meta batida","Alcance 100% da meta", batidas >= 1],
    ["👑","Tricampeão","Bata a meta em 3 meses", batidas >= 3],
    ["💙","No azul","3 meses seguidos entrando mais do que sai", maiorAzul >= 3],
    ["💳","Quitado","Termine um parcelamento", dados.recorrentes.some(r => r.total && pagas(r) >= r.total)],
    ["🐷","Cofre aberto","Guarde dinheiro em um cofrinho", cofres().some(c => c.guardado > 0)],
    ["🏆","Sonho realizado","Encha um cofrinho", cofres().some(c => c.alvo > 0 && c.guardado >= c.alvo)],
  ];
}
/* Meses seguidos, até agora, com todas as contas pagas */
function sequencia(){
  const hoje = chaveDe(new Date());
  let k = tudoPago(dados.meses[hoje]) ? hoje : somarMes(hoje,-1), n = 0;
  while (tudoPago(dados.meses[k])){ n++; k = somarMes(k,-1); }
  return n;
}

function renderEspaco(){
  const lista = conquistas(), feitas = lista.filter(c => c[3]).length;
  const nivel = [...NIVEIS].reverse().find(n => feitas >= n[0]), prox = NIVEIS.find(n => n[0] > feitas);
  const primeiro = Object.keys(dados.meses).filter(k => temItens(dados.meses[k])).sort()[0] || chaveDe(new Date());
  const seq = sequencia();
  $('#cartao-nome').textContent = dados.perfil?.nome || 'Seu nome';
  $('#cartao-desde').textContent = `Na Ra.cash desde ${nomeMes(primeiro).toLowerCase()}`;
  $('#cartao-nivel').textContent = `Nível ${nivel[1]}`;
  $('#cartao-prox').textContent = prox ? `${prox[0]-feitas} conquista(s) para ${prox[1]}` : 'Nível máximo';
  $('#sequencia').innerHTML = `<div class="seq-num">${seq ? '🔥' : '💤'} ${seq}</div>
    <div><strong>${seq === 1 ? 'mês seguido' : 'meses seguidos'} com tudo pago</strong>
    <div class="sub">${seq ? 'Não deixa a sequência cair!' : 'Pague todas as contas do mês para começar.'}</div></div>`;
  $('#conquistas-titulo').textContent = `Conquistas · ${feitas} de ${lista.length}`;
  $('#conquistas').innerHTML = lista.map(([icone,nome,como,ok]) =>
    `<div class="medalha ${ok ? 'ok' : ''}"><i>${ok ? icone : '🔒'}</i><strong>${nome}</strong><span class="sub">${como}</span></div>`).join('');

  $('#cofres').innerHTML = cofres().map(c => {
    const pct = c.alvo ? Math.min(100, Math.floor(c.guardado/c.alvo*100)) : 0;
    return `<div class="card cofre" data-id="${esc(c.id)}"><div class="linha"><strong>${esc(c.nome)}</strong><span>${pct >= 100 ? '🏆 Completo' : pct + '%'}</span></div>
      <div class="barra"><div style="width:${pct}%"></div></div>
      <div class="sub"><span class="v">${fmt.format(c.guardado)} de ${fmt.format(c.alvo)}</span></div>
      <div class="cofre-acoes"><button class="btn" data-cofre="guardar">+ Guardar</button><button class="btn" data-cofre="retirar">Retirar</button>
      <button class="btn perigo" data-cofre="excluir" aria-label="Excluir cofrinho">✕</button></div></div>`;
  }).join('') || `<div class="card vazio">${mascoteVazio(2)}<span>Nenhum cofrinho ainda. Crie um para juntar para uma viagem, uma moto ou uma reserva.</span></div>`;

  $('#cores').innerHTML = CORES.map(([n,c]) => `<button style="background:${c}" data-cor="${c}" title="${n}" aria-label="${n}" aria-pressed="${(dados.perfil?.cor || CORES[0][1]) === c}"></button>`).join('');
  $('#avatares').innerHTML = (dados.perfil?.foto ? `<button data-avatar="foto" title="Minha foto" aria-pressed="${dados.perfil.avatar === undefined}">📷</button>` : '')
    + GUAXINIM.map((src,i) => `<button data-avatar="${i}" title="Guaxinim ${ESTAGIOS[i].nome.toLowerCase()}" aria-pressed="${dados.perfil?.avatar === i}"><img src="${src}" alt="" /></button>`).join('');

  let backup = '';
  try{ backup = localStorage.getItem(kc('racash_backup')) || ''; }catch(e){}
  const quando = t => new Date(Number(t)).toLocaleString('pt-BR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' });
  $('#info-dados').textContent = `Arquivo salvo: ${noArquivo ? quando(noArquivo) : 'ainda não'} · Último backup: ${backup ? quando(backup) : 'nunca'}`;
}

function aplicarCor(){
  const cor = CORES.find(c => c[1] === dados.perfil?.cor)?.[1];
  if (cor && cor !== CORES[0][1]) document.documentElement.style.setProperty('--accent', cor);
  else document.documentElement.style.removeProperty('--accent');
}

/* Janela dos cofrinhos */
let cofreAcao = null;
function abrirCofre(acao, cofre){
  cofreAcao = { acao, cofre };
  const f = $('#cofre-form');
  f.reset();
  const novo = acao === 'novo';
  $('#cofre-titulo').textContent = novo ? 'Novo cofrinho' : `${acao === 'guardar' ? 'Guardar em' : 'Retirar de'} ${cofre.nome}`;
  $('#cofre-nome').hidden = !novo;
  $('#cofre-valor-txt').textContent = novo ? 'Quanto quer juntar?' : 'Valor';
  $('#cofre-erro').textContent = '';
  $('#cofre-dlg').showModal();
}

function iniciarPerfil(){
  $('#novo-cofre').addEventListener('click', () => abrirCofre('novo'));
  $('#cofres').addEventListener('click', e => {
    const acao = e.target.dataset.cofre;
    if (!acao) return;
    const c = cofres().find(x => x.id === e.target.closest('[data-id]').dataset.id);
    if (!c) return;
    if (acao !== 'excluir') return abrirCofre(acao, c);
    if (confirm(`Excluir o cofrinho "${c.nome}"?`)){ dados.cofres = cofres().filter(x => x !== c); render(); }
  });
  $('#cofre-form').addEventListener('submit', e => {
    e.preventDefault();
    const { acao, cofre } = cofreAcao, c = e.target.elements;
    const v = lerValor(c.valor.value), nome = c.nome.value.trim();
    const erro = t => $('#cofre-erro').textContent = t;
    if (!v) return erro('Digite um valor maior que zero.');
    if (acao === 'novo'){
      if (!nome) return erro('Dê um nome ao cofrinho.');
      (dados.cofres ||= []).push({ id:uid(), nome, alvo:v, guardado:0 });
    } else {
      if (acao === 'retirar' && cent(v) > cent(cofre.guardado)) return erro(`Este cofrinho tem ${fmt.format(cofre.guardado)}.`);
      cofre.guardado = (cent(cofre.guardado) + (acao === 'guardar' ? cent(v) : -cent(v)))/100;
    }
    $('#cofre-dlg').close(); render();
  });
  $('#cores').addEventListener('click', e => {
    if (!e.target.dataset.cor) return;
    dados.perfil = { ...dados.perfil, cor:e.target.dataset.cor };
    aplicarCor(); salvar(); renderEspaco();
  });
  $('#avatares').addEventListener('click', e => {
    const b = e.target.closest('[data-avatar]');
    if (!b) return;
    dados.perfil = { ...dados.perfil };
    if (b.dataset.avatar === 'foto') delete dados.perfil.avatar;
    else dados.perfil.avatar = Number(b.dataset.avatar);
    salvar(); renderPerfil(); renderEspaco();
  });
}

/* ===== Abertura: animação da logo e tela de entrada ===== */
function iniciarAbertura(){
  const tela = $('#abertura'), video = $('#intro'), som = $('#som');
  const atras = ['#barra-fixa','.wrap','nav','#painel','#borda','#fab'].map(s => $(s));
  atras.forEach(el => el.inert = true); // nada por trás responde antes de entrar
  let fim = false, vigia;
  async function boasVindas(){
    if (fim) return;
    fim = true;
    clearTimeout(vigia);
    video.pause();
    $('#fase-video').hidden = true;
    $('#fase-entrar').hidden = false;
    await prepararEntrada();
    const nome = dados.perfil?.nome || CONTA?.nome || '';
    $('#entrar-nome').textContent = nome || 'Meu perfil';
    $('#entrar-foto').innerHTML = $('#avatar').querySelector('img') ? $('#avatar').innerHTML : carinha(2, 'Guaxinim');
    $('#entrar-ola').textContent = $('.saudacao').textContent;
    particulasEntrada();
    if (CONTA) $('#entrar').focus();
  }
  entrarNoApp = () => {
    atras.forEach(el => el.inert = false);
    tela.classList.add('saindo');
    setTimeout(() => {
      tela.remove();
      let visto = false;
      try{ visto = !!localStorage.getItem(kc('racash_tutorial')); }catch(e){}
      if (!visto) abrirTutorial();
    }, 450);
  };
  $('#entrar').addEventListener('click', () => entrarNoApp());
  let pular = false;
  try{ pular = !!sessionStorage.getItem('racash_pular_video'); sessionStorage.removeItem('racash_pular_video'); }catch(e){}
  if (pular || matchMedia('(prefers-reduced-motion: reduce)').matches) return boasVindas();
  video.addEventListener('ended', () => setTimeout(boasVindas, 350));
  video.addEventListener('error', boasVindas);
  $('#pular').addEventListener('click', boasVindas);
  som.addEventListener('click', () => { video.muted = false; video.currentTime = 0; video.play(); som.hidden = true; });
  /* tenta com som; se o navegador não deixar, toca sem som e oferece ativar */
  video.play().catch(() => { video.muted = true; som.hidden = false; return video.play(); }).catch(boasVindas);
  vigia = setTimeout(boasVindas, 9000); // nunca deixa a pessoa presa na abertura
}

/* ===== Tutorial ===== */
/* tela: aba que abre no passo; alvo: parte destacada (sem alvo, o cartão fica no centro) */
const TUTORIAL = [
  { tela:'inicio', titulo:'Bem-vindo ao Ra.cash!', mascote:2, texto:`<p>Em poucos passos eu te mostro cada parte e como usar.</p><p>Use <b>Próximo</b> e <b>Voltar</b>, ou as setas do teclado. Se preferir, clique em <b>Pular tutorial</b>. Dá para rever depois em <b>Perfil → Ajuda</b>.</p>` },
  { tela:'inicio', alvo:['.menu-topo','nav'], titulo:'Menu principal', texto:`<ul><li><b>Início:</b> o resumo do mês</li><li><b>Contas:</b> o que você tem para pagar</li><li><b>Receitas:</b> o dinheiro que entra</li><li><b>Metas:</b> objetivo e histórico</li><li><b>Parcelas:</b> compras parceladas</li><li><b>Perfil:</b> seu nome, visual e dados</li></ul>` },
  { tela:'inicio', alvo:['#barra-mes'], titulo:'Escolha o mês', texto:`<p>Use <b>‹</b> e <b>›</b> para ver meses passados ou futuros. O que você lança entra no mês que está na tela, a não ser que escolha outra data.</p>` },
  { tela:'inicio', alvo:['#novo-topo','#fab'], titulo:'Como lançar uma conta', texto:`<ol><li>Clique em <b>+ Nova conta</b> (ou aperte a tecla <b>N</b>)</li><li>Digite o <b>valor</b> e o <b>nome</b></li><li>Coloque a <b>data</b> de vencimento</li><li>Escolha a <b>categoria</b></li><li>Em repetição: <b>Só este mês</b>, <b>Todo mês</b> ou <b>Parcelada</b></li><li>Clique em <b>Adicionar</b></li></ol>` },
  { tela:'inicio', alvo:['#hero'], titulo:'Em foco agora', mascote:0, texto:`<p>O guaxinim te diz o que merece atenção hoje: contas vencidas, a próxima a vencer ou se o mês já está em dia. O humor dele muda conforme o mês vai.</p><p>Os botões ao lado lançam uma conta ou uma receita na hora.</p>` },
  { tela:'inicio', alvo:['.resumo'], titulo:'Resumo do mês', texto:`<ul><li><b>Falta pagar:</b> diminui a cada conta paga</li><li><b>Já pago:</b> o que você já quitou</li><li><b>Receitas:</b> o que entra no mês</li><li><b>Em caixa agora:</b> o dinheiro que você tem, pelo que foi lançado</li><li><b>Sobra no mês:</b> quanto resta depois de todas as contas</li></ul>` },
  { tela:'inicio', alvo:['#tela-inicio .colunas > section'], titulo:'Fila de prioridade', texto:`<p>As contas vencidas ou perto de vencer aparecem aqui sozinhas, na ordem de urgência.</p><ul><li>Clique no <b>círculo</b> para marcar como paga</li><li>Clique no <b>nome</b> para editar</li><li>Errou? Use o <b>Desfazer</b> que aparece embaixo</li></ul>` },
  { tela:'inicio', alvo:['#tela-inicio .colunas > section:last-child'], titulo:'Para onde vai o dinheiro', texto:`<p>Mostra quanto você gasta em cada categoria no mês, para ver o que pesa mais.</p>` },
  { tela:'inicio', alvo:['#previsao'], titulo:'Próximos 6 meses e "Posso comprar?"', texto:`<p>A previsão mostra o que vai entrar, o que já está comprometido e quanto sobra.</p><p>No botão <b>🤔 Posso comprar?</b>, digite o valor e o número de parcelas. É só uma simulação, nada é salvo.</p>` },
  { tela:'contas', alvo:['.barra-contas'], titulo:'Contas: filtrar e buscar', texto:`<p>Use os botões para filtrar e a busca para achar uma conta pelo nome. No fim da lista ficam o <b>total</b> e o <b>Exportar CSV</b>, que abre no Excel.</p>` },
  { tela:'contas', alvo:['#lista'], titulo:'Pagar, editar e excluir', texto:`<ul><li><b>Pagar:</b> clique no círculo. Clique de novo para voltar a pendente</li><li><b>Editar:</b> clique na conta, mude e clique em <b>Pronto</b></li><li><b>Excluir:</b> abra a conta e clique em <b>Excluir</b></li><li><b>Fixar:</b> abra e marque <b>Repetir todo mês</b>. Para parar, desmarque</li></ul>` },
  { tela:'parcelas', alvo:['#planos'], titulo:'Compras parceladas', texto:`<ol><li>Em <b>Nova conta</b>, informe o valor <b>de cada parcela</b> e escolha <b>Parcelada</b></li><li>Responda o dia do mês, o total de parcelas, quantas já pagou e quando é a próxima</li></ol><p>Aqui você acompanha quantas faltam e quando termina. Conta já lançada também pode virar parcela em <b>Parcelar esta conta</b>.</p>` },
  { tela:'receitas', alvo:['#novas-receitas'], titulo:'Como lançar uma receita', texto:`<ul><li><b>+ Vou receber:</b> dinheiro que ainda vai entrar</li><li><b>+ Já recebi:</b> dinheiro que já está com você</li></ul><p>Para o salário, marque <b>Todo mês</b>. Quando o dinheiro cair, clique no círculo para marcar como recebido.</p>` },
  { tela:'receitas', alvo:['#meta-card'], titulo:'Sua meta do mês', mascote:4, texto:`<p>Defina quanto quer receber no mês. O guaxinim muda de humor conforme você chega perto, de triste até rei ao bater 100%.</p><p>A meta vale para os meses seguintes até você alterar.</p>` },
  { tela:'metas', alvo:['#grafico'], titulo:'Metas e histórico', texto:`<p>Tudo aqui é preenchido sozinho: o que entrou, o que saiu e a meta de cada mês do ano.</p><p>Mais abaixo, em <b>Histórico mês a mês</b>, clique em <b>Ver resumo</b> para o balanço de um mês.</p>` },
  { tela:'perfil', alvo:['#form-perfil'], titulo:'Seu perfil', texto:`<p>Escreva seu nome e clique em <b>Guardar nome</b>. Em <b>Personalização</b> você envia uma foto ou escolhe um guaxinim, a cor de destaque e o tema claro ou escuro.</p>` },
  { tela:'perfil', alvo:['#conta-card'], titulo:'Sua conta', texto:`<p>Aqui ficam o seu e-mail e as opções de segurança: <b>Alterar senha</b>, <b>Novo código de recuperação</b> e <b>Sair</b>.</p><p>Guarde o <b>código de recuperação</b> em um lugar seguro. Se você esquecer a senha, é ele que deixa você entrar de novo.</p>` },
  { tela:'perfil', alvo:['#cofres','#novo-cofre'], titulo:'Cofrinhos e conquistas', texto:`<p>Em <b>+ Novo cofrinho</b>, dê um nome e um alvo para juntar dinheiro e vá registrando o que guardar. Ele não mexe no "Em caixa agora".</p><p>As conquistas e a sequência aparecem sozinhas conforme você usa.</p>` },
  { tela:'inicio', alvo:['#painel'], lateral:true, soLargo:true, titulo:'Barra lateral', texto:`<p>Leve o mouse até a <b>borda esquerda</b> da tela para abrir. Lá você lança contas e receitas, paga as próximas contas, vê o calendário e a meta.</p><p>O <b>olhinho</b> esconde os valores.</p>` },
  { tela:'inicio', alvo:['#salvar'], titulo:'Seus dados são salvos', web:`<p>No site, tudo é guardado <b>sozinho</b>, neste navegador e neste aparelho. Ninguém mais vê os seus dados.</p><p>Se limpar os dados do navegador ou usar aba anônima, eles se perdem. Por isso, faça o backup.</p>`, texto:`<p>Clique em <b>Salvar</b> (ou <b>Ctrl+S</b>) antes de fechar. Na primeira vez, escolha este mesmo arquivo e permita a alteração. Funciona no Chrome ou Edge do computador.</p><p>Fica amarelo quando há algo por salvar.</p>` },
  { tela:'perfil', alvo:['#backup'], titulo:'Backup', texto:`<p><b>Salvar backup</b> baixa uma cópia dos seus dados. Faça isso toda semana e antes de trocar de arquivo. <b>Restaurar backup</b> traz tudo de volta.</p>` },
  { tela:'inicio', titulo:'Pronto, é com você!', mascote:4, texto:`<p>Para começar:</p><ol><li>Cadastre seu salário em <b>Receitas</b></li><li>Lance suas contas com as datas</li><li>De vez em quando, faça um <b>backup</b></li></ol>` }
];
let passosTut = [], passoTut = 0, esperaTut;
const visivel = el => el && el.getClientRects().length > 0;

function abrirTutorial(){
  const largo = matchMedia('(min-width:900px)').matches;
  passosTut = TUTORIAL.filter(p => largo || !p.soLargo);
  passoTut = 0;
  $('#tutorial').showModal();
  mostrarPasso();
}
function mostrarPasso(){
  const p = passosTut[passoTut], ultimo = passoTut === passosTut.length - 1;
  abrirTela(p.tela);
  document.body.classList.toggle('lateral', !!p.lateral);
  $('#tut-passo').textContent = `Passo ${passoTut+1} de ${passosTut.length}`;
  $('#tut-titulo').textContent = p.titulo;
  $('#tut-texto').innerHTML = (p.mascote === undefined ? '' : carinha(p.mascote, 'Guaxinim')) + (naInternet && p.web || p.texto);
  $('#tut-progresso i').style.width = (passoTut+1) / passosTut.length * 100 + '%';
  $('#tut-voltar').hidden = !passoTut;
  $('#tut-avancar').textContent = ultimo ? 'Finalizar' : 'Próximo';
  $('#tut-pular').hidden = ultimo;
  const alvo = alvoDoPasso();
  if (alvo && !p.lateral){
    alvo.scrollIntoView({ block: alvo.offsetHeight > innerHeight/2 ? 'start' : 'center', behavior:'instant' });
    if (alvo.getBoundingClientRect().top < 76 && scrollY) scrollBy({ top: alvo.getBoundingClientRect().top - 76, behavior:'instant' });
  }
  posicionarTutorial();
  clearTimeout(esperaTut);
  esperaTut = setTimeout(posicionarTutorial, 300); // depois das animações de abertura
  $('#tut-avancar').focus({ preventScroll:true });
}
function alvoDoPasso(){
  return (passosTut[passoTut].alvo || []).map(s => $(s)).find(visivel);
}
function posicionarTutorial(){
  if (!$('#tutorial').open) return;
  const foco = $('#tut-foco'), caixa = $('#tut-cartao'), alvo = alvoDoPasso();
  const w = caixa.offsetWidth, h = caixa.offsetHeight, m = 12;
  const limite = (v, max) => Math.max(m, Math.min(v, max - m));
  foco.classList.toggle('nenhum', !alvo);
  let x = (innerWidth - w)/2, y = (innerHeight - h)/2;
  if (alvo){
    const r = alvo.getBoundingClientRect(), f = 6;
    const t = Math.max(2, r.top - f), l = Math.max(2, r.left - f);
    const b = Math.min(innerHeight - 2, r.bottom + f), d = Math.min(innerWidth - 2, r.right + f);
    Object.assign(foco.style, { top:t+'px', left:l+'px', width:(d-l)+'px', height:(b-t)+'px' });
    const centroX = limite(r.left + r.width/2 - w/2, innerWidth - w), ladoY = limite(t, innerHeight - h);
    if (b + m + h <= innerHeight){ x = centroX; y = b + m; }
    else if (t - m - h >= 0){ x = centroX; y = t - m - h; }
    else if (d + m + w <= innerWidth){ x = d + m; y = ladoY; }
    else if (l - m - w >= 0){ x = l - m - w; y = ladoY; }
    else { x = innerWidth - w - m; y = innerHeight - h - m; }
  } else Object.assign(foco.style, { top:'', left:'', width:'', height:'' });
  caixa.style.left = limite(x, innerWidth - w) + 'px';
  caixa.style.top = limite(y, innerHeight - h) + 'px';
}
function fecharTutorial(){
  try{ localStorage.setItem(kc('racash_tutorial'), '1'); }catch(e){}
  clearTimeout(esperaTut);
  document.body.classList.remove('lateral');
  $('#tutorial').close();
  abrirTela('inicio');
}
function andarTutorial(n){
  if (passoTut + n >= passosTut.length) return fecharTutorial();
  passoTut = Math.max(0, passoTut + n);
  mostrarPasso();
}
function iniciarTutorial(){
  $('#tut-avancar').addEventListener('click', () => andarTutorial(1));
  $('#tut-voltar').addEventListener('click', () => andarTutorial(-1));
  $('#tut-pular').addEventListener('click', fecharTutorial);
  $('#ver-tutorial').addEventListener('click', abrirTutorial);
  $('#tutorial').addEventListener('cancel', e => { e.preventDefault(); fecharTutorial(); });
  $('#tutorial').addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') andarTutorial(1);
    if (e.key === 'ArrowLeft') andarTutorial(-1);
    if (e.key === 'Escape'){ e.preventDefault(); fecharTutorial(); }
  });
  addEventListener('resize', posicionarTutorial);
}

/* ===== Destaque do dia, confete e partículas ===== */
const mascoteVazio = i => carinha(i).replace(/alt="[^"]*"/, 'alt=""');
const reduzido = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function confete(){
  if (reduzido()) return;
  const c = document.createElement('canvas'), g = c.getContext('2d');
  c.className = 'confete'; c.setAttribute('aria-hidden', 'true');
  c.width = innerWidth; c.height = innerHeight;
  document.body.append(c);
  const cores = ['#8b5cf6','#a78bfa','#34d399','#fbbf24','#f87171','#60a5fa','#ffffff'];
  const peca = Array.from({ length:150 }, () => ({ x:innerWidth/2 + (Math.random()-.5)*160, y:innerHeight*.55, vx:(Math.random()-.5)*16, vy:-8-Math.random()*13,
    w:5+Math.random()*6, h:3+Math.random()*5, a:Math.random()*6, va:(Math.random()-.5)*.4, cor:cores[Math.random()*cores.length|0] }));
  const inicio = performance.now();
  (function quadro(t){
    const dt = t - inicio;
    g.clearRect(0, 0, c.width, c.height);
    for (const q of peca){
      q.vy += .35; q.vx *= .99; q.x += q.vx; q.y += q.vy; q.a += q.va;
      g.save(); g.translate(q.x, q.y); g.rotate(q.a); g.globalAlpha = Math.max(0, 1 - dt/2600); g.fillStyle = q.cor; g.fillRect(-q.w/2, -q.h/2, q.w, q.h); g.restore();
    }
    dt < 2600 ? requestAnimationFrame(quadro) : c.remove();
  })(inicio);
}
let emDiaVisto = {};
function renderHero(){
  const { receitas, despesas } = mesAtual();
  const pend = despesas.filter(x => x.status !== 'pago' && x.valor > 0);
  const vencidas = pend.filter(x => x.venc && diasAte(x.venc) < 0).sort((a,b) => a.venc.localeCompare(b.venc));
  const prox = pend.filter(x => x.venc && diasAte(x.venc) >= 0).sort((a,b) => a.venc.localeCompare(b.venc))[0];
  const r = resumoDe(mes), emDia = despesas.some(x => x.valor > 0) && !pend.length;
  const quando = n => n === 0 ? 'hoje' : n === 1 ? 'amanhã' : n <= DIAS_ALERTA ? `em ${n} dias` : `dia ${Number(prox.venc.slice(8))}`;
  let cara = r.nivel ?? 2, titulo, sub;
  if (!despesas.length && !receitas.length){
    cara = 2; titulo = 'Vamos começar o mês?'; sub = 'Lance sua primeira conta ou receita e acompanhe tudo ganhar vida por aqui.';
  } else if (emDia){
    cara = 3; titulo = 'Mês em dia! 🎉'; sub = `Todas as contas de ${nomeMes(mes).toLowerCase()} estão pagas.`;
  } else if (vencidas.length){
    cara = 0; titulo = vencidas.length === 1 ? '1 conta vencida' : `${vencidas.length} contas vencidas`;
    sub = `${vencidas[0].nome} (${fmt.format(vencidas[0].valor)}) é a mais antiga. Pague para limpar a fila.`;
  } else if (prox){
    titulo = `Próxima: ${prox.nome}`; sub = `Vence ${quando(diasAte(prox.venc))} · ${fmt.format(prox.valor)} · ${pend.length === 1 ? 'é a última do mês' : `faltam ${pend.length} contas no mês`}`;
  } else {
    titulo = pend.length ? `${pend.length} conta(s) sem data` : 'Tudo certo por aqui'; sub = pend.length ? 'Coloque a data de vencimento para eu avisar na hora certa.' : 'Cadastre receitas e contas para acompanhar o mês.';
  }
  const marca = cara + '|' + titulo;
  if (marca !== $('#hero').dataset.marca){ $('#hero').dataset.marca = marca; $('#hero-cara').innerHTML = mascoteVazio(cara); }
  $('#hero-titulo').textContent = titulo; $('#hero-sub').textContent = sub;
  const falta = pend.length ? 0 : 1, total = despesas.reduce((t,x) => t + cent(x.valor), 0), pago = despesas.filter(x => x.status === 'pago').reduce((t,x) => t + cent(x.valor), 0);
  const pct = total ? Math.floor(pago/total*100) : 0;
  $('#anel-v').style.strokeDashoffset = 100 - pct; $('#anel-pct').textContent = pct + '%';
  if (mes in emDiaVisto && !emDiaVisto[mes] && emDia) confete();
  emDiaVisto[mes] = emDia;
}
function particulasEntrada(){
  const a = $('.aurora');
  if (!a || reduzido() || a.querySelector('i')) return;
  for (let i = 0; i < 16; i++){
    const e = document.createElement('i');
    e.style.cssText = `--x:${Math.random()*100}%;--t:${2+Math.random()*3}px;--d:${9+Math.random()*10}s;--a:${-Math.random()*14}s`;
    a.append(e);
  }
}

/* ===== Previsão dos próximos meses ===== */
/* Só calcula: não cria lançamentos */
function totalPrevisto(chave, tipo){
  const itens = dados.meses[chave]?.[tipo] || [];
  let total = itens.reduce((t,x) => t + cent(x.valor), 0);
  for (const r of dados.recorrentes){
    const passo = difMes(r.inicio, chave);
    if ((r.tipo || 'despesas') !== tipo || passo < 0 || r.pulados.includes(chave)) continue;
    if (r.total && r.primeira + passo > r.total) continue;
    if (!itens.some(x => x.recId === r.id)) total += cent(r.valor);
  }
  return total/100;
}
function previsao(){
  const hoje = chaveDe(new Date());
  return Array.from({ length:6 }, (_,i) => {
    const chave = somarMes(hoje, i+1), entra = totalPrevisto(chave,'receitas'), sai = totalPrevisto(chave,'despesas');
    return { chave, entra, sai, sobra:(cent(entra)-cent(sai))/100 };
  });
}
const mesCurto = k => nomeMes(k).split(' ')[0];

function renderPrevisao(){
  const lista = previsao(), teto = Math.max(1, ...lista.flatMap(p => [p.entra, p.sai]));
  if (lista.every(p => !p.entra && !p.sai))
    return $('#previsao').innerHTML = `<div class="vazio">${mascoteVazio(2)}<span>Ainda não há o que prever.<br>Cadastre seu salário em Receitas como "Todo mês" e marque as contas fixas com "Repetir todo mês". Aí os próximos 6 meses aparecem aqui.</span></div>`;
  $('#previsao').innerHTML = lista.map(p => `<div class="prev">
      <span>${mesCurto(p.chave)}</span>
      <div class="prev-barras"><i class="in" style="width:${p.entra/teto*100}%"></i><i class="out" style="width:${p.sai/teto*100}%"></i></div>
      <b class="v ${p.sobra < 0 ? 'negativo' : ''}">${fmt.format(p.sobra)}</b></div>`).join('')
    + `<div class="legenda" style="margin-top:8px"><span><i class="in"></i>Vai entrar</span><span><i class="out"></i>Já comprometido</span><span>Valor: o que sobra</span></div>`
    + (lista.every(p => !p.entra) ? '<p class="sub">Dica: cadastre seu salário em Receitas como "Todo mês" para a previsão ficar certa.</p>' : '')
    + (lista.every(p => !p.sai) ? '<p class="sub">Dica: marque como fixas (📌) as contas de todo mês. Só elas e as parcelas entram na previsão.</p>' : '');
}

/* Simulador: nada é salvo */
function simular(){
  const c = $('#posso-form').elements, total = lerValor(c.valor.value), n = Math.floor(Number(c.parcelas.value));
  const saida = $('#posso-resultado');
  if (!total || !(n >= 1 && n <= 60)) return saida.innerHTML = '<p class="sub centro">Digite o valor e em quantas vezes.</p>';
  const parcela = Math.round(cent(total)/n)/100;
  const meses = previsao().map((p,i) => ({ ...p, depois: (cent(p.sobra) - (i < n ? cent(parcela) : 0))/100 }));
  const afetados = meses.slice(0, Math.min(n,6)), ruins = afetados.filter(p => p.depois < 0);
  const semRenda = afetados.every(p => !p.entra);
  const [nivelCara, titulo, texto] = semRenda ? [1, 'Renda não cadastrada', 'Cadastre em Receitas o que entra todo mês para calcular esta estimativa.']
    : !ruins.length ? [3, 'Saldo projetado positivo', 'A projeção mostra saldo positivo em todos os meses simulados.']
    : ruins.length < afetados.length ? [1, 'Saldo negativo em alguns meses', `A projeção fica negativa em ${ruins.map(p => mesCurto(p.chave).toLowerCase()).join(', ')}.`]
    : [0, 'Saldo negativo na projeção', 'A projeção fica negativa em todos os meses simulados.'];
  saida.innerHTML = `<div class="veredito">${carinha(nivelCara)}<div><strong>${titulo}</strong><div class="sub">${texto}</div></div></div>
    <div class="sub">${n}x de <b>${fmt.format(parcela)}</b>${n > 6 ? ` · continua por mais ${n-6} meses depois destes` : ''}</div>
    <table class="simu"><tr><th>Mês</th><th>Sobraria</th><th>Com a compra</th></tr>${meses.map(p =>
      `<tr><td>${mesCurto(p.chave)}</td><td>${fmt.format(p.sobra)}</td><td class="${p.depois < 0 ? 'negativo' : ''}">${fmt.format(p.depois)}</td></tr>`).join('')}</table>
    <p class="sub">Começando no mês que vem. Considera só o que já está cadastrado e não inclui gastos variáveis ou informações ausentes.</p>`;
}

/* ===== Resumo do mês ===== */
const temMovimento = k => !!temItens(dados.meses[k]);
function abrirResumo(chave){
  const r = resumoDe(chave), m = dados.meses[chave], ant = somarMes(chave,-1);
  const maior = [...m.despesas].sort((a,b) => b.valor - a.valor)[0];
  const pagasN = m.despesas.filter(x => x.status === 'pago').length;
  const dif = temMovimento(ant) ? (cent(r.saiu) - cent(resumoDe(ant).saiu))/100 : null;
  const linha = (t,v) => `<div class="linha resumo-linha"><span class="sub">${t}</span><b>${v}</b></div>`;
  $('#resumo-corpo').innerHTML = `<div class="centro"><div class="personagem pula">${carinha(r.nivel ?? (r.saldo >= 0 ? 2 : 0))}</div>
      <h3>${nomeMes(chave)}</h3><p class="sub">${r.meta ? `${r.pct}% da meta · ${ESTAGIOS[r.nivel].frase}` : r.saldo >= 0 ? 'Você fechou no azul.' : 'Saiu mais do que entrou.'}</p></div>
    ${linha('Entrou', `<span class="v">${fmt.format(r.entrou)}</span>`)}
    ${linha('Saiu', `<span class="v">${fmt.format(r.saiu)}</span>`)}
    ${linha('Saldo', `<span class="v ${r.saldo < 0 ? 'negativo' : ''}">${fmt.format(r.saldo)}</span>`)}
    ${m.despesas.length ? linha('Contas pagas', `${pagasN} de ${m.despesas.length}`) : ''}
    ${maior ? linha('Maior despesa', `${esc(maior.nome)} · <span class="v">${fmt.format(maior.valor)}</span>`) : ''}
    ${dif ? linha(`Comparado a ${mesCurto(ant).toLowerCase()}`, `gastou <span class="v">${fmt.format(Math.abs(dif))}</span> ${dif > 0 ? 'a mais' : 'a menos'}`) : ''}`;
  $('#resumo-dlg').showModal();
}

/* ===== Avisos do Início: backup e resumo pronto ===== */
const ler = k => { try{ return localStorage.getItem(k) || ''; }catch(e){ return ''; } };
const gravar = (k,v) => { try{ localStorage.setItem(k, v); }catch(e){} };
function renderAvisos(){
  const hoje = chaveDe(new Date()), ant = somarMes(hoje,-1), agora = Date.now(), dia = 864e5;
  const avisos = [];
  if (temMovimento(ant) && ler(kc('racash_resumo')) !== ant)
    avisos.push(`<div class="alerta"><span>📊 Seu resumo de ${mesCurto(ant).toLowerCase()} está pronto.</span>
      <span><button class="btn primary" data-aviso="resumo">Ver resumo</button> <button class="btn" data-aviso="resumo-nao">Dispensar</button></span></div>`);
  if (Object.keys(dados.meses).some(temMovimento) && agora - Number(ler(kc('racash_backup'))) > 7*dia && agora > Number(ler(kc('racash_adiar'))))
    avisos.push(`<div class="alerta"><span>🛟 ${ler(kc('racash_backup')) ? 'Faz mais de uma semana do último backup.' : 'Você ainda não fez um backup dos seus dados.'}</span>
      <span><button class="btn primary" data-aviso="backup">Fazer backup</button> <button class="btn" data-aviso="depois">Depois</button></span></div>`);
  $('#avisos').innerHTML = avisos.join('');
}

function iniciarPlano(){
  $('#avisos').addEventListener('click', e => {
    const a = e.target.dataset.aviso, ant = somarMes(chaveDe(new Date()), -1);
    if (!a) return;
    if (a === 'resumo') abrirResumo(ant);
    if (a === 'resumo' || a === 'resumo-nao') gravar(kc('racash_resumo'), ant);
    if (a === 'backup') return $('#backup').click();
    if (a === 'depois') gravar(kc('racash_adiar'), Date.now() + 3*864e5);
    renderAvisos();
  });
  $('#abrir-posso').addEventListener('click', () => { $('#posso-form').reset(); simular(); $('#posso-dlg').showModal(); });
  $('#posso-form').addEventListener('input', simular);
  $('#posso-form').addEventListener('submit', e => e.preventDefault());
  $('#historico').addEventListener('click', e => { if (e.target.dataset.resumo) abrirResumo(e.target.dataset.resumo); });
}

/* ===== Telas ===== */
let tela = 'inicio', tipo = 'despesas', filtro = 'todas', pop = null, editando = null;
const br = venc => venc.split('-').reverse().slice(0,2).join('/');
const cent = v => Math.round(v*100);

function abrirTela(nova){
  tela = nova;
  for (const t of ['inicio','contas','receitas','metas','parcelas','perfil']) $('#tela-'+t).hidden = t !== tela;
  document.querySelectorAll('nav [data-ir], .menu-topo [data-ir]').forEach(b => b.dataset.ir === tela ? b.setAttribute('aria-current','page') : b.removeAttribute('aria-current'));
  $('#titulo-tela').textContent = { inicio:'Visão geral', contas:'Contas a pagar', receitas:'Receitas', metas:'Metas e histórico', parcelas:'Parcelas', perfil:'Perfil' }[tela];
  $('#barra-mes').hidden = ['parcelas','metas','perfil'].includes(tela);
  $('#fab').hidden = tela === 'perfil' || tela === 'metas'; // Metas é só para acompanhar
  const rotulo = tela === 'receitas' ? 'Nova receita' : 'Nova conta';
  document.querySelectorAll('.fab-txt').forEach(e => e.textContent = rotulo);
  $('#fab').setAttribute('aria-label', rotulo);
  $('#novo-topo').hidden = $('#fab').hidden;
  renderCopiar();
  scrollTo(0,0);
}

/* Uma conta em formato de cartão: círculo para pagar, toque no resto para editar */
function cartao(x, chave, t){
  const paga = x.status === 'pago', despesa = t === 'despesas';
  const n = x.venc ? diasAte(x.venc) : null;
  const classe = paga ? 'paga' : !despesa || n === null ? '' : n < 0 ? 'vencida' : n <= DIAS_ALERTA ? 'perto' : '';
  const prazo = paga ? (despesa ? 'Paga' : x.venc ? `Recebido em ${br(x.venc)}` : 'Recebido') : n === null ? (despesa ? 'Sem data' : 'A receber')
    : !despesa ? (n < 0 ? `Era para entrar em ${br(x.venc)}` : n === 0 ? 'Entra hoje' : `Entra em ${br(x.venc)}`) : n < -1 ? `Venceu há ${-n} dias` : n === -1 ? 'Venceu ontem' : n === 0 ? 'Vence hoje'
    : n === 1 ? 'Vence amanhã' : n <= DIAS_ALERTA ? `Vence em ${n} dias` : `Vence ${br(x.venc)}`;
  const r = recDe(x);
  const extras = [despesa && catDe(x), r && (r.total ? `${x.n}/${r.total}` : 'Fixa')].filter(Boolean);
  const acao = paga ? 'Desmarcar' : despesa ? 'Marcar como paga' : 'Marcar como recebido';
  return `<li class="item ${classe} ${pop === x.id ? 'pop' : ''}" data-id="${esc(x.id)}" data-mes="${chave}" data-tipo="${t}">
    <button class="marca" data-acao="status" aria-label="${acao}: ${esc(x.nome)}" aria-pressed="${paga}"><i>✓</i></button>
    <button class="abre" data-acao="editar">
      <span class="info"><span class="nome">${esc(x.nome)}</span>
        <span class="sub"><span class="prazo">${prazo}</span>${extras.map(e => ' · ' + esc(e)).join('')}</span></span>
      <b>${fmt.format(x.valor)}</b></button></li>`;
}

/* O valor "Falta pagar" conta até o novo número */
let faltaNaTela = null, quadro;
function animarFalta(valor){
  cancelAnimationFrame(quadro);
  const de = faltaNaTela ?? valor, inicio = performance.now();
  faltaNaTela = valor;
  const parado = de === valor || matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('#k-falta').textContent = fmt.format(parado ? valor : de);
  if (parado) return;
  const passo = agora => {
    const p = Math.min(1, Math.max(0, (agora - inicio)/500));
    $('#k-falta').textContent = fmt.format(de + (valor - de) * (1 - (1-p)**3));
    if (p < 1) quadro = requestAnimationFrame(passo);
  };
  quadro = requestAnimationFrame(passo);
}

function renderInicio(){
  const { receitas, despesas } = mesAtual();
  const total = soma(despesas), pago = soma(despesas.filter(x => x.status === 'pago'));
  const rec = soma(receitas), recebido = soma(receitas.filter(x => x.status === 'pago'));
  const pct = total ? Math.floor(pago/total*100) : 0;
  animarFalta((cent(total) - cent(pago))/100);
  $('#barra').style.width = pct + '%';
  $('#progresso').textContent = total && pago === total ? 'Tudo pago neste mês 🎉' : `${pct}% pago de ${fmt.format(total)}`;
  $('#k-pago').textContent = fmt.format(pago);
  $('#k-receitas').textContent = fmt.format(rec);
  $('#k-areceber').textContent = cent(rec) > cent(recebido) ? `A receber ${fmt.format((cent(rec)-cent(recebido))/100)}` : '';
  for (const [id, v] of [['#k-caixa', cent(recebido)-cent(pago)], ['#k-saldo', cent(rec)-cent(total)]]){
    $(id).textContent = fmt.format(v/100);
    $(id).className = v < 0 ? 'negativo' : '';
  }

  const ant = Object.keys(dados.meses).filter(k => k < mes && dados.meses[k].despesas.length).sort().pop();
  let texto = '';
  if (ant && despesas.length){
    const dif = (cent(total) - cent(soma(dados.meses[ant].despesas)))/100;
    const nome = nomeMes(ant).split(' ')[0].toLowerCase();
    texto = dif === 0 ? `Mesmo total de despesas de ${nome}` : `${dif > 0 ? '↑' : '↓'} ${fmt.format(Math.abs(dif))} ${dif > 0 ? 'a mais' : 'a menos'} que em ${nome}`;
  }
  $('#comparacao').textContent = texto;

  const fila = Object.entries(dados.meses).flatMap(([chave,m]) => m.despesas.map(x => ({ chave, x })))
    .filter(({x}) => x.status !== 'pago' && x.venc && diasAte(x.venc) <= DIAS_ALERTA)
    .sort((p,q) => p.x.venc.localeCompare(q.x.venc) || q.x.valor - p.x.valor);
  const semData = despesas.filter(x => x.status !== 'pago' && !x.venc && x.valor > 0).length;
  $('#fila').innerHTML = fila.map(({chave,x}) => cartao(x, chave, 'despesas')).join('');
  $('#fila-info').textContent = (fila.length ? `${fila.length} conta(s) · ${fmt.format(soma(fila.map(f => f.x)))}.` : `Nada vencendo nos próximos ${DIAS_ALERTA} dias.`)
    + (semData ? ` ${semData} conta(s) sem data: clique nelas em Contas para colocar.` : '');

  const porCat = {};
  for (const x of despesas) porCat[catDe(x)] = (porCat[catDe(x)] || 0) + cent(x.valor);
  $('#categorias').innerHTML = Object.entries(porCat).filter(([,v]) => v > 0).sort((a,b) => b[1]-a[1]).map(([nome,v]) =>
    `<div class="cat"><p><span>${esc(nome)}</span><span>${fmt.format(v/100)} <span class="sub">${Math.round(v/cent(total)*100)}%</span></span></p>
     <div class="barra"><div style="width:${v/cent(total)*100}%"></div></div></div>`).join('') || '<div class="sub">Sem despesas neste mês.</div>';
}

function renderContas(){
  const lista = mesAtual()[tipo], despesa = tipo === 'despesas';
  const opcoes = [['todas','Todas'],['pendente','Pendentes'],['pago', despesa ? 'Pagas' : 'Recebidas'], ...(despesa ? [['fixas','Fixas']] : [])];
  $('#filtros').innerHTML = opcoes.map(([v,t]) => `<button data-filtro="${v}" aria-pressed="${v === filtro}">${t}</button>`).join('');
  const doFiltro = lista.filter(x => filtro === 'todas' || (filtro === 'fixas' ? recDe(x) && !recDe(x).total : x.status === filtro));
  const q = $('#busca').value.trim().toLowerCase();
  /* pendentes primeiro, pela data; pagas no fim */
  const ordem = x => (x.status === 'pago' ? '2' : '1') + (x.venc || '9999');
  const visiveis = doFiltro.filter(x => x.nome.toLowerCase().includes(q)).sort((a,b) => ordem(a).localeCompare(ordem(b)));
  $('#lista').innerHTML = visiveis.map(x => cartao(x, mes, tipo)).join('') || `<li class="vazio">${mascoteVazio(1)}<span>Nada por aqui. Clique em "Nova conta" para adicionar.</span></li>`;
  $('#total').textContent = fmt.format(soma(doFiltro));
}

function renderParcelas(){
  $('#planos').innerHTML = dados.recorrentes.filter(r => r.total).map(r => {
    const p = Math.min(pagas(r), r.total), faltam = r.total - p;
    const fim = nomeMes(somarMes(r.inicio, r.total - r.primeira)).toLowerCase();
    return `<div class="card"><div class="linha"><strong>${esc(r.nome)}</strong><span>${faltam ? `${p} de ${r.total} pagas` : '🎉 Quitada'}</span></div>
      <div class="barra"><div style="width:${p/r.total*100}%"></div></div>
      <div class="linha sub"><span>${faltam ? `${faltam === 1 ? 'Falta' : 'Faltam'} ${faltam} × ${fmt.format(r.valor)} = ${fmt.format(cent(r.valor)*faltam/100)}` : 'Nada mais a pagar'}</span></div>
      <div class="linha sub"><span>${r.dia ? `Todo dia ${r.dia}` : 'Sem dia definido'} · última em ${fim}</span>
      <button class="sub" data-cancelar="${r.id}" style="text-decoration:underline">${faltam ? 'Encerrar' : 'Remover'}</button></div></div>`;
  }).join('') || `<div class="card vazio">${mascoteVazio(2)}<span>Nenhum parcelamento ainda.<br>Clique em "Nova conta" e escolha "Parcelada".</span></div>`;
}

function renderCopiar(){
  const ant = mesAnterior();
  $('#vazio-mes').hidden = !(ant && !temAvulsas(dados.meses[mes]) && ['inicio','contas','receitas'].includes(tela));
  const oque = tela === 'receitas' ? 'receitas' : tela === 'contas' ? 'contas' : 'contas e receitas';
  if (ant) $('#copiar').textContent = `Copiar ${oque} de ${nomeMes(ant)}`;
  $('#vazio-mes p').textContent = tela === 'receitas' ? 'Quer trazer as receitas do mês anterior? Elas entram como "a receber".'
    : 'Quer trazer as contas avulsas para este mês? As fixas e parceladas já vêm sozinhas.';
}

function render(){
  gerarTudo();
  congelarMetas();
  salvar();
  $('#mes-nome').textContent = nomeMes(mes);
  renderInicio(); renderHero(); renderAvisos(); renderPrevisao(); renderEspaco(); renderPainel(); renderContas(); renderReceitas(); renderMetas(); renderParcelas(); renderCopiar();
  pop = null;
}

/* ===== Aviso com Desfazer ===== */
let desfazer = null, timer;
function esconderAviso(){ $('#aviso').hidden = true; desfazer = null; clearTimeout(timer); }
function avisar(texto, voltar){
  esconderAviso();
  desfazer = voltar;
  $('#desfazer').hidden = !voltar;
  $('#aviso-txt').textContent = texto;
  $('#aviso').hidden = false;
  timer = setTimeout(esconderAviso, 6000);
}

/* ===== Ações nas contas ===== */
function acaoNoCartao(e){
  const botao = e.target.closest('[data-acao]');
  if (!botao) return;
  const li = botao.closest('li'), chave = li.dataset.mes, t = li.dataset.tipo;
  const item = dados.meses[chave]?.[t].find(x => x.id === li.dataset.id);
  if (!item) return;
  if (botao.dataset.acao === 'editar') return abrirEdicao(item, chave, t);
  const antes = item.status;
  item.status = antes === 'pago' ? 'pendente' : 'pago';
  /* recebeu antes do previsto: a data passa a ser a de hoje */
  const dataAntes = item.venc;
  if (t === 'receitas' && item.status === 'pago' && item.venc > hojeISO() && chave === chaveDe(new Date())) item.venc = hojeISO();
  pop = item.id;
  render();
  if (item.status === 'pago') avisar(`${item.nome}: ${t === 'despesas' ? 'paga' : 'recebido'}`, () => { item.status = antes; item.venc = dataAntes; });
  else esconderAviso();
}

function opcoesCat(select, automatica){
  select.innerHTML = (automatica ? '<option value="">Automática</option>' : '') + CATEGORIAS.map(c => `<option>${c}</option>`).join('');
}

const hojeISO = () => dataNoMes(chaveDe(new Date()), new Date().getDate());
function abrirNovo(situacao = 'pago', qual){
  const f = $('#novo-form'), c = f.elements;
  f.reset();
  delete c.venc.dataset.auto;
  c.tipo.value = qual || (tela === 'receitas' ? 'receitas' : 'despesas');
  c.situacao.value = situacao;
  /* em cada tela só aparece o que é dela; no Início dá para escolher */
  $('#novo-tipo').hidden = !!qual || tela !== 'inicio';
  if (tela === 'parcelas') c.rec.value = 'parcela';
  $('#novo-erro').textContent = '';
  ajustarNovo();
  $('#novo').showModal();
  c.valor.focus();
}
function ajustarNovo(){
  const c = $('#novo-form').elements, despesa = c.tipo.value === 'despesas';
  $('#so-despesa').hidden = !despesa;
  $('#rec-receita').hidden = despesa;
  $('#novo-situacao').hidden = despesa;
  $('#novo-titulo').textContent = despesa ? 'Nova conta' : 'Nova receita';
  $('#novo-data-txt').textContent = despesa ? 'Vencimento' : c.situacao.value === 'pago' ? 'Quando entrou?' : 'Quando vai entrar?';
  /* receita nova: sugere hoje e já recebida */
  if (!despesa && !c.venc.value){ c.venc.value = hojeISO(); c.venc.dataset.auto = '1'; }
  else if (despesa && c.venc.dataset.auto){ c.venc.value = ''; delete c.venc.dataset.auto; }
  $('#novo-data').hidden = despesa && c.rec.value === 'parcela'; // o dia é perguntado na próxima janela
}
function adicionar(e){
  e.preventDefault();
  const c = e.target.elements, t = c.tipo.value;
  const nome = c.nome.value.trim(), valor = lerValor(c.valor.value);
  if (!nome || valor === null) return $('#novo-erro').textContent = 'Preencha o nome e o valor (ex.: 1.200,50).';
  const rec = t === 'despesas' ? c.rec.value : c.recR.value;
  const item = { id:uid(), nome, valor, venc:c.venc.value, status:"pendente" };
  if (t === 'despesas' && c.cat.value) item.cat = c.cat.value;
  if (t === 'receitas'){
    item.status = c.situacao.value;
    if (item.venc) mes = item.venc.slice(0,7); // a receita conta no mês da data dela
  }
  const concluir = () => {
    filtro = 'todas';
    render();
    avisar(`${nome} adicionada`, null);
  };
  $('#novo').close();
  if (rec === 'parcela') return perguntarParcelas(nome, valor, "", p => { parcelar(item, p); concluir(); });
  garantirMes()[t].push(item);
  if (rec) criarRecorrente(item, 0, 1, mes, t);
  concluir();
}

/* A edição muda o mês da conta, que pode não ser o que está na tela (fila) */
function noMesDe(chave, fn){
  const antes = mes; mes = chave;
  try{ fn(); } finally{ mes = antes; }
}
function abrirEdicao(item, chave, t){
  editando = { item, chave, t };
  const c = $('#editar-form').elements, r = recDe(item), parcela = r && r.total;
  c.nome.value = item.nome;
  c.valor.value = fmt.format(item.valor);
  c.venc.value = item.venc || '';
  c.cat.value = catDe(item);
  c.fixa.checked = !!r && !parcela;
  $('#ed-despesa').hidden = t !== 'despesas';
  $('#ed-fixa').hidden = !!parcela;
  $('#ed-parcelar').hidden = !!r;
  $('#ed-parcela').textContent = parcela ? `Parcela ${item.n} de ${r.total}. Excluir encerra o parcelamento.` : '';
  $('#ed-erro').textContent = '';
  $('#editar').showModal();
}
/* Lê os campos da janela; devolve false se algo estiver errado */
function aplicarEdicao(){
  const { item, chave, t } = editando, c = $('#editar-form').elements;
  const nome = c.nome.value.trim(), valor = lerValor(c.valor.value);
  if (!nome || valor === null){ $('#ed-erro').textContent = 'Confira o nome e o valor (ex.: 1.200,50).'; return false; }
  const novos = { nome, valor, venc:c.venc.value };
  if (t === 'despesas' && c.cat.value !== catDe(item)) novos.cat = c.cat.value;
  const dataMudou = c.venc.value !== (item.venc || '');
  noMesDe(chave, () => {
    for (const [campo,v] of Object.entries(novos))
      if (item[campo] !== v){ item[campo] = v; propagar(item, campo); }
    const r = recDe(item);
    if (!r || !r.total){
      if (c.fixa.checked && !r) criarRecorrente(item, 0, 1, mes, t);
      if (!c.fixa.checked && r) encerrar(r);
    }
  });
  const destino = c.venc.value.slice(0,7);
  if (t === 'receitas' && dataMudou && destino && destino !== chave){
    dados.meses[chave][t].splice(dados.meses[chave][t].indexOf(item), 1);
    (dados.meses[destino] ||= { receitas:[], despesas:[] })[t].push(item);
    recDe(item)?.pulados.push(chave); // não recriar no mês de onde saiu
    editando.chave = destino;
  }
  return true;
}
function excluir(){
  const { item, chave, t } = editando, r = recDe(item);
  if (r && r.total){
    if (!confirm(`"${r.nome}" é parcelada. Encerrar o parcelamento inteiro?`)) return;
    noMesDe(chave, () => encerrar(r));
    $('#editar').close(); return render();
  }
  const lista = dados.meses[chave][t], i = lista.indexOf(item);
  lista.splice(i, 1);
  r?.pulados.push(chave);
  $('#editar').close();
  render();
  avisar(r ? `${item.nome}: tirada só deste mês` : `${item.nome} excluída`,
    () => { lista.splice(i, 0, item); if (r) r.pulados = r.pulados.filter(k => k !== chave); });
}

function aplicarTema(){
  const tema = dados.perfil?.tema === 'claro' ? 'claro' : 'escuro';
  document.documentElement.dataset.tema = tema;
  document.querySelectorAll('#temas button').forEach(b => b.setAttribute('aria-pressed', b.dataset.tema === tema));
}

/* ===== Menus do computador: barra no topo e lateral que aparece com o mouse ===== */
/* ===== Painel rápido (lateral): sempre mostra o mês de hoje ===== */
let diaEscolhido = null;
function renderPainel(){
  const hoje = chaveDe(new Date()), r = resumoDe(hoje);
  const falta = Math.max(0, cent(r.meta)-cent(r.entrou))/100;
  $('#p-meta').innerHTML = `<button class="p-meta" data-tela-ir="receitas">
    <span class="p-cara">${carinha(r.nivel ?? 2)}</span>
    <span>${r.meta ? `<strong>${r.pct}% da meta</strong><span class="sub v">${falta ? `Faltam ${fmt.format(falta)}` : 'Meta batida!'}</span>`
      : '<strong>Sem meta</strong><span class="sub">Clique para definir</span>'}</span></button>
    ${r.meta ? `<div class="barra"><div style="width:${Math.min(100,r.pct)}%;background:${ESTAGIOS[r.nivel].cor}"></div></div>` : ''}`;

  const proximas = Object.entries(dados.meses).flatMap(([chave,m]) => m.despesas.map(x => ({ chave, x })))
    .filter(({x}) => x.status !== 'pago' && x.venc).sort((a,b) => a.x.venc.localeCompare(b.x.venc)).slice(0,3);
  $('#p-contas').innerHTML = proximas.map(({chave,x}) => {
    const n = diasAte(x.venc);
    const prazo = n < 0 ? 'Vencida' : n === 0 ? 'Hoje' : n === 1 ? 'Amanhã' : br(x.venc);
    return `<div class="p-conta ${n < 0 ? 'vencida' : n <= DIAS_ALERTA ? 'perto' : ''}">
      <div><span>${esc(x.nome)}</span><span class="sub"><span class="prazo">${prazo}</span> · <span class="v">${fmt.format(x.valor)}</span></span></div>
      <button data-pagar="${esc(x.id)}" data-mes="${chave}" aria-label="Marcar como paga: ${esc(x.nome)}">Pagar</button></div>`;
  }).join('') || '<p class="sub">Nenhuma conta com data em aberto.</p>';

  renderCalendario(hoje);
}
function renderCalendario(hoje){
  const [a,m] = hoje.split('-').map(Number);
  const inicio = new Date(a, m-1, 1).getDay(), dias = new Date(a, m, 0).getDate();
  const mesDados = dados.meses[hoje] || { receitas:[], despesas:[] };
  /* contas e entradas com data neste mês, venham de onde vierem */
  const todos = tipo => Object.values(dados.meses).flatMap(x => x[tipo]).filter(x => x.venc?.startsWith(hoje));
  const contas = todos('despesas'), entradas = todos('receitas');
  let html = ['D','S','T','Q','Q','S','S'].map(d => `<b>${d}</b>`).join('') + '<span></span>'.repeat(inicio);
  for (let d = 1; d <= dias; d++){
    const iso = dataNoMes(hoje, d);
    const c = contas.filter(x => x.venc === iso), e = entradas.filter(x => x.venc === iso);
    const abertas = c.filter(x => x.status !== 'pago');
    const marca = abertas.length ? (diasAte(iso) < 0 ? 'bad' : 'warn') : c.length ? 'ok' : '';
    html += `<button data-dia="${iso}" class="${iso === hojeISO() ? 'hoje' : ''} ${iso === diaEscolhido ? 'sel' : ''}" aria-label="Dia ${d}: ${c.length} conta(s), ${e.length} entrada(s)">
      ${d}<i>${marca ? `<u class="${marca}"></u>` : ''}${e.length ? '<u class="in"></u>' : ''}</i></button>`;
  }
  const escolhidos = diaEscolhido?.startsWith(hoje)
    ? [...contas.filter(x => x.venc === diaEscolhido).map(x => ['−', x]), ...entradas.filter(x => x.venc === diaEscolhido).map(x => ['+', x])] : null;
  $('#p-mes').textContent = nomeMes(hoje);
  $('#p-cal').innerHTML = `<div class="cal">${html}</div>` + (escolhidos
    ? `<div class="p-dia"><strong>Dia ${br(diaEscolhido)}</strong>${escolhidos.map(([sinal,x]) =>
        `<div><span>${sinal} ${esc(x.nome)}</span><span class="v">${fmt.format(x.valor)}</span></div>`).join('') || '<span class="sub">Nada neste dia.</span>'}</div>`
    : '<div class="p-legenda"><span><u class="warn"></u>A pagar</span><span><u class="bad"></u>Vencida</span><span><u class="ok"></u>Paga</span><span><u class="in"></u>Entrada</span></div>');
}

/* Olhinho: embaça os valores (preferência só deste navegador) */
function esconderValores(sim){
  document.body.classList.toggle('oculto', sim);
  const olho = '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
  $('#olho').innerHTML = `<svg viewBox="0 0 24 24">${olho}${sim ? '<path d="M4 4l16 16"/>' : ''}</svg>`;
  $('#olho').title = sim ? 'Mostrar valores' : 'Esconder valores';
  $('#olho').setAttribute('aria-label', $('#olho').title);
  $('#olho').setAttribute('aria-pressed', sim);
  try{ localStorage.setItem('racash_ocultar', sim ? '1' : ''); }catch(e){}
}

function iniciarPainel(fechar){
  let guardado = false;
  try{ guardado = !!localStorage.getItem('racash_ocultar'); }catch(e){}
  esconderValores(guardado);
  $('#painel').addEventListener('click', e => {
    const alvo = e.target.closest('button');
    if (!alvo) return;
    const hoje = chaveDe(new Date());
    if (alvo.id === 'olho') return esconderValores(!document.body.classList.contains('oculto'));
    if (alvo.dataset.dia){ diaEscolhido = diaEscolhido === alvo.dataset.dia ? null : alvo.dataset.dia; return renderCalendario(hoje); }
    if (alvo.dataset.pagar){
      const item = dados.meses[alvo.dataset.mes].despesas.find(x => x.id === alvo.dataset.pagar);
      if (!item) return;
      item.status = 'pago'; render();
      return avisar(`${item.nome}: paga`, () => item.status = 'pendente');
    }
    fechar();
    if (alvo.dataset.telaIr){ mes = hoje; render(); return abrirTela(alvo.dataset.telaIr); }
    mes = hoje; render(); // o que é lançado pelo painel vai para o mês de hoje
    const q = alvo.dataset.rapido;
    abrirNovo(q === 'vou' ? 'pendente' : 'pago', q === 'conta' ? 'despesas' : 'receitas');
  });
}

function iniciarMenus(){
  const largo = matchMedia('(min-width:900px)'), salvarBtn = $('#salvar'), casa = salvarBtn.parentElement;
  /* no computador o botão Salvar fica na barra fixa; no celular, no cabeçalho */
  const posicionar = () => (largo.matches ? $('#lado-barra') : casa).append(salvarBtn);
  largo.addEventListener('change', () => { posicionar(); lateral(false); });
  posicionar();

  let espera;
  function lateral(abrir, demora = 0){
    clearTimeout(espera);
    espera = setTimeout(() => {
      document.body.classList.toggle('lateral', abrir);
      $('#borda').setAttribute('aria-expanded', abrir);
    }, demora);
  }
  const partes = [$('#painel'), $('#borda')];
  for (const el of partes){
    el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') lateral(true, 60); });
    el.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') lateral(false, 280); });
  }
  /* clique ou toque na borda também abre; clicar fora ou Esc fecha */
  $('#borda').addEventListener('click', () => lateral(true));
  document.addEventListener('pointerdown', e => { if (!partes.some(el => el.contains(e.target))) lateral(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lateral(false); });
  $('#novo-topo').addEventListener('click', () => abrirNovo());
  iniciarPainel(() => lateral(false));
}

/* ===== Conta autenticada pelo servidor ===== */
/* Metadados locais antigos servem apenas para migrar dados associados ao e-mail. */
let CONTA = null;
let entrarNoApp = () => {};
const CONTAS_CH = 'racash_contas', SESSAO_CH = 'racash_sessao', ULTIMO_CH = 'racash_ultimo_email';
const chaveDados = id => CHAVE + ':' + id;
const kc = key => key + ':' + (CONTA ? CONTA.id : '-');
const contas = () => { try{ const list = JSON.parse(localStorage.getItem(CONTAS_CH)); return Array.isArray(list) ? list : []; }catch(error){ console.warn('Não foi possível ler as contas locais antigas.', error); return []; } };
const gravarContas = list => localStorage.setItem(CONTAS_CH, JSON.stringify(list));
const emailOk = email => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
const normEmail = email => String(email).trim().toLowerCase();
function erroSenha(password, email){
  if (password.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use letras e números na senha.';
  if (email && password.toLowerCase() === email.toLowerCase()) return 'A senha não pode ser igual ao e-mail.';
  return '';
}
function forcaSenha(password){
  let strength = 0;
  if (password.length >= 8) strength++; if (password.length >= 12) strength++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) strength++;
  if (/\d/.test(password)) strength++; if (/[^A-Za-z0-9]/.test(password)) strength++;
  return strength;
}
const temConteudo = data => !!data && (Object.values(data.meses || {}).some(temItens) || data.perfil?.nome || (data.cofres || []).length || (data.recorrentes || []).length);
function apagarConta(id){
  gravarContas(contas().filter(account => account.id !== id));
  for (const key of Object.keys(localStorage)){
    if ((key.startsWith('racash_') && key.endsWith(':' + id)) || key === chaveDados(id)) localStorage.removeItem(key);
  }
}
function abrirSessao(account){
  CONTA = account;
  try{ localStorage.setItem(ULTIMO_CH, account.email); }
  catch(error){ console.warn('Nao foi possivel guardar o ultimo e-mail usado.', error); }
}
function encerrarSessao(){
  try{ sessionStorage.removeItem(SESSAO_CH); localStorage.removeItem(SESSAO_CH); }
  catch(error){ console.warn('Não foi possível limpar a sessão local antiga.', error); }
}
function recomecar(){ try{ sessionStorage.setItem('racash_pular_video', '1'); }catch(error){ console.warn('Não foi possível pular a animação de abertura.', error); } location.reload(); }

/* Prepara tudo o que depende dos dados da conta que acabou de entrar */
function abrirDados(d){
  dados = converterDias(d); dados.recorrentes ||= [];
  const gravado = lerDoArquivo();
  noArquivo = gravado ? gravado.atualizado : null;
  ultimoConteudo = dados.atualizado ? conteudo() : "";
  salvar();
  const hoje = chaveDe(new Date());
  mes = temItens(dados.meses[hoje]) ? hoje
    : Object.keys(dados.meses).filter(k => temItens(dados.meses[k])).sort().pop() || hoje;
  fotoNaTela = null; nivelNaTela = null; emDiaVisto = {};
  const h = $('#hero'); if (h) h.dataset.marca = '';
  opcoesCat($('#novo-form').elements.cat, true);
  opcoesCat($('#editar-form').elements.cat);
  aplicarTema(); aplicarCor();
}
function aoEntrarNaConta(){
  $('#form-perfil').elements.nome.value = dados.perfil?.nome || '';
  render(); renderPerfil(); abrirTela('inicio');
}
let contaMarca = '';
function renderConta(){
  if (!CONTA) return;
  const marker = CONTA.id + '|' + CONTA.email + '|' + (dados.perfil?.nome || '');
  if (marker === contaMarca) return;
  contaMarca = marker;
  $('#conta-nome').textContent = dados.perfil?.nome || CONTA.nome || 'Minha conta';
  $('#conta-email').textContent = CONTA.email;
  $('#conta-info').textContent = 'Conta criada em ' + new Date(CONTA.criada).toLocaleDateString('pt-BR') + '. Seus dados são salvos na sua conta.';
}

function dadosSegurosServidor(value){
  const candidate = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0 ? { meses:{} } : value;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || !candidate.meses || typeof candidate.meses !== 'object' || Array.isArray(candidate.meses)) throw new Error('Os dados da conta não passaram na validação. Nenhum dado local foi alterado.');
  if (Object.values(candidate.meses).some(month => !month || typeof month !== 'object' || Array.isArray(month))) throw new Error('Os dados da conta não passaram na validação. Nenhum dado local foi alterado.');
  if (candidate.cofres !== undefined && candidate.cofres !== null && !Array.isArray(candidate.cofres)) throw new Error('Os dados da conta não passaram na validação. Nenhum dado local foi alterado.');
  if (candidate.perfil !== undefined && candidate.perfil !== null && (typeof candidate.perfil !== 'object' || Array.isArray(candidate.perfil))) throw new Error('Os dados da conta não passaram na validação. Nenhum dado local foi alterado.');
  if (!backupValido(candidate) || !formatoSeguro(candidate)) throw new Error('Os dados da conta não passaram na validação. Nenhum dado local foi alterado.');
  const normalized = converterDias(JSON.parse(JSON.stringify(candidate)));
  normalized.recorrentes ||= [];
  return normalized;
}
function dadosTemMovimentos(value){
  return Object.values(value?.meses || {}).some(temItens) || (value?.cofres || []).length > 0 || (value?.recorrentes || []).length > 0 || Object.keys(value?.metas || {}).length > 0;
}
function mesclarPerfil(local, remote){
  const merged = JSON.parse(JSON.stringify(remote));
  merged.perfil = { ...(remote.perfil || {}), ...(local?.perfil || {}) };
  return merged;
}
function chaveBaseServidor(userId){ return 'racash_server_base:' + userId; }
function lerBaseServidor(userId){
  try{
    const base = JSON.parse(localStorage.getItem(chaveBaseServidor(userId)));
    return base && base.userId === userId ? base : null;
  }catch(error){ console.warn('Não foi possível ler a versão local da conta.', error); return null; }
}
function gravarBaseServidor(userId, updatedAt, localUpdatedAt){
  try{ localStorage.setItem(chaveBaseServidor(userId), JSON.stringify({ userId, updatedAt, localUpdatedAt })); }
  catch(error){ throw new Error('Não foi possível guardar a versão local dos dados. Libere espaço e tente novamente.'); }
}
function guardarCopiaMigracao(userId, kind, snapshot){
  try{ localStorage.setItem('racash_migration_backup:' + userId + ':' + kind, JSON.stringify({ savedAt:new Date().toISOString(), data:snapshot })); }
  catch(error){ throw new Error('Não foi possível preservar uma cópia local antes da migração. Libere espaço e tente novamente.'); }
}
function dadosLegadosUsuario(user){
  try{
    const cached = localStorage.getItem(chaveDados(user.id));
    if (cached) return { account:null, data:JSON.parse(cached) };
  }catch(error){ throw new Error('Os dados locais desta conta não puderam ser lidos. Nenhum dado foi alterado.'); }
  if (lerBaseServidor(user.id)) return { account:null, data:null };
  const oldAccount = contas().find(account => normEmail(account.email) === normEmail(user.email));
  if (oldAccount){
    try{ return { account:oldAccount, data:JSON.parse(localStorage.getItem(chaveDados(oldAccount.id))) || null }; }
    catch(error){ throw new Error('Os dados locais desta conta não puderam ser lidos. Nenhum dado foi alterado.'); }
  }
  if (!contas().length){
    const legacy = carregar();
    if (temConteudo(legacy)) return { account:null, data:legacy };
  }
  return { account:null, data:null };
}
function removerCredenciaisLegadas(account){
  if (!account) return;
  try{
    const cleaned = contas().map(item => item.id === account.id
      ? { id:item.id, email:item.email, nome:item.nome, criada:item.criada, migrada:true }
      : item);
    gravarContas(cleaned);
  }catch(error){ console.warn('Não foi possível limpar as credenciais locais antigas.', error); }
}
async function gravarDadosServidor(snapshot, expectedUpdatedAt){
  if (!backupValido(snapshot) || !formatoSeguro(snapshot)) throw new Error('Os dados locais não passaram na validação e não serão enviados.');
  const result = await requisicaoApi('/api/data', { method:'PUT', body:{ data:snapshot, expectedUpdatedAt:expectedUpdatedAt ?? null } });
  return result.updatedAt;
}
function importarDadosServidor(snapshot, updatedAt){
  if (!CONTA) throw new Error('A conta não está aberta.');
  const safe = dadosSegurosServidor(snapshot);
  safe.atualizado = Date.parse(updatedAt) || Date.now();
  apiSyncAtiva = false;
  localStorage.setItem(chaveDados(CONTA.id), JSON.stringify(safe));
  abrirDados(safe);
}
async function reconciliarDadosServidor(user, localSnapshot, remoteResult){
  const remoteUpdatedAt = remoteResult.updatedAt;
  if (!remoteResult.data){
    const savedAt = await gravarDadosServidor(localSnapshot, null);
    return { data:localSnapshot, updatedAt:savedAt };
  }
  const remoteSnapshot = dadosSegurosServidor(remoteResult.data);
  const baseline = lerBaseServidor(user.id);
  const localUpdatedAt = Number(localSnapshot.atualizado) || null;
  const baselineMatches = baseline && baseline.userId === user.id && baseline.updatedAt && baseline.localUpdatedAt !== undefined;
  let keepLocal;
  if (baselineMatches){
    const localChanged = localUpdatedAt !== baseline.localUpdatedAt;
    const remoteChanged = remoteUpdatedAt !== baseline.updatedAt;
    if (localChanged && remoteChanged){
      keepLocal = confirm('Esta conta foi alterada neste aparelho e em outro. OK: manter os dados deste aparelho. Cancelar: carregar os dados atualizados da conta. A outra versão será guardada neste aparelho.');
    }else if (localChanged){
      const savedAt = await gravarDadosServidor(localSnapshot, remoteUpdatedAt);
      return { data:localSnapshot, updatedAt:savedAt };
    }else{
      const merged = mesclarPerfil(localSnapshot, remoteSnapshot);
      if (JSON.stringify(merged.perfil) !== JSON.stringify(remoteSnapshot.perfil)){
        const savedAt = await gravarDadosServidor(merged, remoteUpdatedAt);
        return { data:merged, updatedAt:savedAt };
      }
      return { data:remoteSnapshot, updatedAt:remoteUpdatedAt };
    }
  }else{
    const localHas = dadosTemMovimentos(localSnapshot);
    const remoteHas = dadosTemMovimentos(remoteSnapshot);
    if (localHas && remoteHas){
      keepLocal = confirm('Encontramos dados neste aparelho e na sua conta. OK: manter os dados deste aparelho. Cancelar: carregar os dados da sua conta. Uma cópia da outra versão será guardada neste aparelho.');
    }else keepLocal = localHas || !remoteHas;
  }
  if (keepLocal){
    guardarCopiaMigracao(user.id, 'conta', remoteSnapshot);
    const savedAt = await gravarDadosServidor(localSnapshot, remoteUpdatedAt);
    return { data:localSnapshot, updatedAt:savedAt };
  }
  guardarCopiaMigracao(user.id, 'aparelho', localSnapshot);
  const merged = mesclarPerfil(localSnapshot, remoteSnapshot);
  if (JSON.stringify(merged.perfil) !== JSON.stringify(remoteSnapshot.perfil)){
    const savedAt = await gravarDadosServidor(merged, remoteUpdatedAt);
    return { data:merged, updatedAt:savedAt };
  }
  return { data:remoteSnapshot, updatedAt:remoteUpdatedAt };
}
async function carregarDadosServidor(user){
  apiSyncAtiva = false;
  const legacy = dadosLegadosUsuario(user);
  const localSnapshot = dadosSegurosServidor(legacy.data || { meses:{}, recorrentes:[], perfil:{ nome:user.name || '' } });
  const remoteResult = await requisicaoApi('/api/data');
  const reconciled = await reconciliarDadosServidor(user, localSnapshot, remoteResult);
  reconciled.data.atualizado = Date.parse(reconciled.updatedAt) || reconciled.data.atualizado || Date.now();
  localStorage.setItem(chaveDados(user.id), JSON.stringify(reconciled.data));
  importarDadosServidor(reconciled.data, reconciled.updatedAt);
  apiAtualizadoEm = reconciled.updatedAt;
  apiSyncAtiva = true;
  gravarBaseServidor(user.id, apiAtualizadoEm, dados.atualizado || null);
  removerCredenciaisLegadas(legacy.account);
  apiRetry = 0;
}
function contaDoServidor(user){
  return { id:user.id, email:user.email, nome:user.name || '', criada:Date.parse(user.createdAt) || Date.now() };
}
async function concluirLoginServidor(user, lembrar){
  CONTA = contaDoServidor(user);
  contaMarca = '';
  abrirSessao(CONTA);
  try{ await carregarDadosServidor(user); }
  catch(error){
    apiSyncAtiva = false;
    CONTA = null; encerrarSessao();
    throw error;
  }
  aoEntrarNaConta();
  entrarNoApp();
}
async function restaurarSessaoServidor(){
  const { user } = await requisicaoApi('/api/auth/session');
  if (!user) return null;
  CONTA = contaDoServidor(user);
  contaMarca = '';
  abrirSessao(CONTA);
  await carregarDadosServidor(user);
  return user;
}
function agendarSalvamentoServidor(){
  if (!apiSyncAtiva || !CONTA) return;
  clearTimeout(apiTimer);
  apiTimer = setTimeout(() => { apiTimer = null; void sincronizarDadosServidor(); }, 700);
}
async function resolverConflitoServidor(snapshot){
  const remote = await requisicaoApi('/api/data');
  if (!remote.data) throw new Error('Os dados da conta foram removidos em outro aparelho. Entre novamente para sincronizar.');
  const remoteSnapshot = dadosSegurosServidor(remote.data);
  const keepLocal = confirm('Os dados da conta foram alterados em outro aparelho. OK: manter os dados deste aparelho. Cancelar: carregar os dados atualizados da conta.');
  if (keepLocal){
    guardarCopiaMigracao(CONTA.id, 'conflito', remoteSnapshot);
    apiAtualizadoEm = await gravarDadosServidor(snapshot, remote.updatedAt);
    avisar('Dados atualizados na sua conta.');
  }else{
    guardarCopiaMigracao(CONTA.id, 'conflito', snapshot);
    apiSyncAtiva = false;
    importarDadosServidor(remoteSnapshot, remote.updatedAt);
    apiAtualizadoEm = remote.updatedAt;
    apiSyncAtiva = true;
    avisar('Os dados atualizados da sua conta foram carregados.');
  }
  gravarBaseServidor(CONTA.id, apiAtualizadoEm, dados.atualizado || null);
}
async function sincronizarDadosServidor(){
  if (!apiSyncAtiva || !CONTA || apiSyncEmAndamento) return;
  const userId = CONTA.id;
  const snapshot = JSON.parse(JSON.stringify(dados));
  apiSyncEmAndamento = true;
  try{
    apiAtualizadoEm = await gravarDadosServidor(snapshot, apiAtualizadoEm);
    apiRetry = 0;
    gravarBaseServidor(userId, apiAtualizadoEm, snapshot.atualizado || null);
  }catch(error){
    if (error.status === 409){
      try{ await resolverConflitoServidor(snapshot); }
      catch(conflictError){
        apiRetry++;
        if (apiRetry === 1) avisar('Não foi possível resolver a sincronização. Seus dados continuam salvos neste aparelho; vamos tentar novamente. ' + conflictError.message);
        console.error('Falha ao reconciliar os dados da conta:', conflictError);
        clearTimeout(apiTimer);
        apiTimer = setTimeout(() => { apiTimer = null; void sincronizarDadosServidor(); }, Math.min(60000, 1000 * 2 ** Math.min(apiRetry, 6)));
      }
    }else{
      apiRetry++;
      console.error('Falha ao salvar os dados da conta:', error);
      if (apiRetry === 1) avisar('Não foi possível salvar na sua conta agora. Seus dados continuam neste aparelho; vamos tentar novamente.');
      clearTimeout(apiTimer);
      apiTimer = setTimeout(() => { apiTimer = null; void sincronizarDadosServidor(); }, Math.min(60000, 1000 * 2 ** Math.min(apiRetry, 6)));
    }
  }finally{
    apiSyncEmAndamento = false;
    if (apiSyncAtiva && snapshot.atualizado !== dados.atualizado) agendarSalvamentoServidor();
  }
}

/* ---- telas de acesso ---- */
function iniciarAcesso(){
  const caixa = $('#acesso'), fase = $('#fase-entrar');
  const paineis = ['entrar','criar','esqueci','codigo','nova-senha'];
  const erro = (form, message, ok=false) => {
    const element = $('.ac-erro', form);
    if (!element) return;
    element.textContent = message || '';
    element.classList.toggle('ok', ok);
  };
  const ocupar = (form, value) => { $('.ac-botao', form).disabled = value; };
  function painel(name, focus=true){
    for (const item of paineis) $('#p-' + item).hidden = item !== name;
    $('#ac-abas').hidden = ['esqueci','codigo','nova-senha'].includes(name);
    caixa.querySelectorAll('#ac-abas [data-p]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.p === name)));
    for (const form of caixa.querySelectorAll('form')) erro(form, '');
    if (name === 'criar'){
      let legacy = temConteudo(carregar());
      if (!legacy) for (const account of contas()){
        try{ if (temConteudo(JSON.parse(localStorage.getItem(chaveDados(account.id))))){ legacy = true; break; } }
        catch(error){ console.warn('Não foi possível verificar os dados locais antigos.', error); }
      }
      $('#ac-legado').hidden = !legacy;
      const nameField = $('#p-criar').elements.nome;
      if (legacy && !nameField.value) nameField.value = carregar().perfil?.nome || '';
    }
    if (name === 'entrar'){
      const email = $('#p-entrar').elements.email;
      if (!email.value) try{ email.value = localStorage.getItem(ULTIMO_CH) || ''; }catch(error){ console.warn('Não foi possível restaurar o último e-mail usado.', error); }
    }
    if (focus && name !== 'codigo'){
      const form = $('#p-' + name), empty = [...form.querySelectorAll('input:not([type=checkbox])')].find(input => !input.value);
      (empty || form.querySelector('input'))?.focus();
    }
  }
  const marcar = (form, name, message) => {
    const input = form.elements[name];
    input.classList.add('invalido'); input.focus(); erro(form, message);
  };
  const painelInicial = () => {
    try{ if (localStorage.getItem(ULTIMO_CH) || contas().length) return 'entrar'; }
    catch(error){ console.warn('Não foi possível restaurar a conta usada anteriormente.', error); }
    return contas().length ? 'entrar' : 'criar';
  };
  async function processarLinkAutenticacao(){
    const params = new URLSearchParams(location.hash.replace(/^#/, ''));
    const query = new URL(location.href);
    const type = params.get('type') || query.searchParams.get('auth');
    const accessToken = params.get('access_token'), refreshToken = params.get('refresh_token');
    if (params.get('error') || params.get('error_description') || query.searchParams.get('error') || query.searchParams.get('error_description')) throw new Error('Este link expirou ou não é mais válido. Solicite um novo e-mail.');
    const code = query.searchParams.get('code');
    if (!code && (!accessToken || !refreshToken)) return null;
    const body = code ? { code } : { access_token:accessToken, refresh_token:refreshToken };
    const session = await requisicaoApi('/api/auth/session', { method:'POST', body });
    query.searchParams.delete('auth');
    query.searchParams.delete('code');
    history.replaceState(null, '', query.pathname + query.search);
    if (type === 'recovery'){
      CONTA = contaDoServidor(session.user);
      return 'recovery';
    }
    await restaurarSessaoServidor();
    return 'session';
  }
  async function sairDoServidor(){
    try{ await requisicaoApi('/api/auth/logout', { method:'POST', body:{} }); }
    catch(error){ console.error('Não foi possível encerrar a sessão.', error); avisar(error.message); return; }
    apiSyncAtiva = false; clearTimeout(apiTimer); apiTimer = null;
    encerrarSessao(); CONTA = null; recomecar();
  }
  window.mostrarAcesso = painel;
  caixa.addEventListener('click', event => {
    const target = event.target.closest('[data-p]');
    if (target) painel(target.dataset.p);
    const eye = event.target.closest('[data-olho]');
    if (eye){
      const input = eye.parentElement.querySelector('input'), visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      eye.setAttribute('aria-pressed', String(visible));
      eye.setAttribute('aria-label', visible ? 'Esconder senha' : 'Mostrar senha');
    }
  });
  caixa.addEventListener('input', event => {
    event.target.classList.remove('invalido');
    const form = event.target.closest('form');
    if (form && event.target.name === 'senha' && form.querySelector('.ac-forca')){
      const strength = forcaSenha(event.target.value), bar = $('.ac-forca i', form), hint = $('[data-dica]', form);
      bar.style.width = (event.target.value ? Math.max(1, strength) / 5 * 100 : 0) + '%';
      bar.style.background = strength <= 2 ? '#f87171' : strength === 3 ? '#fbbf24' : '#34d399';
      hint.textContent = !event.target.value ? 'Mínimo de 8 caracteres, com letras e números.' : strength <= 2 ? 'Senha fraca. Misture letras, números e símbolos.' : strength === 3 ? 'Senha razoável. Dá para melhorar com um símbolo.' : 'Senha forte 👍';
    }
  });
  $('#p-entrar').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, email = normEmail(form.elements.email.value), password = form.elements.senha.value;
    if (!emailOk(email)) return marcar(form, 'email', 'Digite um e-mail válido.');
    if (!password) return marcar(form, 'senha', 'Digite sua senha.');
    ocupar(form, true); erro(form, 'Entrando…', true);
    try{
      const result = await requisicaoApi('/api/auth/login', { method:'POST', body:{ email, password, remember:form.elements.lembrar.checked } });
      await concluirLoginServidor(result.user, form.elements.lembrar.checked);
    }catch(error){ console.error('Falha ao entrar na conta.', error); erro(form, error.message); form.elements.senha.value = ''; form.elements.senha.focus(); }
    finally{ ocupar(form, false); }
  });
  $('#p-criar').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, name = form.elements.nome.value.trim(), email = normEmail(form.elements.email.value), password = form.elements.senha.value;
    if (!name) return marcar(form, 'nome', 'Diga como posso te chamar.');
    if (!emailOk(email)) return marcar(form, 'email', 'Digite um e-mail válido.');
    const passwordError = erroSenha(password, email);
    if (passwordError) return marcar(form, 'senha', passwordError);
    if (password !== form.elements.senha2.value) return marcar(form, 'senha2', 'As senhas não são iguais.');
    ocupar(form, true); erro(form, 'Criando sua conta…', true);
    try{
      const result = await requisicaoApi('/api/auth/signup', { method:'POST', body:{ name, email, password, remember:form.elements.lembrar.checked } });
      if (result.requiresConfirmation){
        verificacaoEmailPendente = email; lembrarSessaoPendente = form.elements.lembrar.checked;
        try{ sessionStorage.setItem('racash_pending_email', email); localStorage.setItem(ULTIMO_CH, email); }
        catch(error){ console.warn('Não foi possível guardar o e-mail temporariamente.', error); }
        painel('codigo'); erro($('#p-codigo'), 'Enviamos um código de confirmação para seu e-mail.', true);
      }else if (result.user){ await concluirLoginServidor(result.user, form.elements.lembrar.checked); }
      else throw new Error('Não foi possível confirmar a criação da conta. Tente entrar novamente.');
    }catch(error){ console.error('Falha ao criar a conta.', error); erro(form, error.message); }
    finally{ ocupar(form, false); }
  });
  $('#p-codigo').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, token = form.elements.token.value.trim();
    if (!/^\d{8}$/.test(token)) return marcar(form, 'token', 'Digite o código de oito dígitos recebido por e-mail.');
    if (!verificacaoEmailPendente){
      try{ verificacaoEmailPendente = sessionStorage.getItem('racash_pending_email') || ''; }catch(error){ console.warn('Não foi possível recuperar o e-mail temporário.', error); }
    }
    if (!verificacaoEmailPendente) return erro(form, 'Não encontrei o e-mail do cadastro. Volte e crie a conta novamente.');
    ocupar(form, true); erro(form, 'Confirmando seu e-mail…', true);
    try{
      const result = await requisicaoApi('/api/auth/verify', { method:'POST', body:{ email:verificacaoEmailPendente, token, remember:lembrarSessaoPendente } });
      verificacaoEmailPendente = '';
      try{ sessionStorage.removeItem('racash_pending_email'); }catch(error){ console.warn('Não foi possível limpar o e-mail temporário.', error); }
      await concluirLoginServidor(result.user, lembrarSessaoPendente);
    }catch(error){ console.error('Falha ao confirmar o e-mail.', error); erro(form, error.message); }
    finally{ ocupar(form, false); }
  });
  $('#p-esqueci').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, email = normEmail(form.elements.email.value);
    if (!emailOk(email)) return marcar(form, 'email', 'Digite o e-mail da sua conta.');
    ocupar(form, true); erro(form, 'Enviando…', true);
    try{
      await requisicaoApi('/api/auth/recovery', { method:'POST', body:{ email } });
      erro(form, 'Se houver uma conta com este e-mail, enviaremos um link para redefinir a senha.', true);
    }catch(error){ console.error('Falha ao solicitar recuperação de acesso.', error); erro(form, error.message); }
    finally{ ocupar(form, false); }
  });
  $('#p-nova-senha').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, password = form.elements.senha.value;
    const passwordError = erroSenha(password, CONTA?.email);
    if (passwordError) return marcar(form, 'senha', passwordError);
    if (password !== form.elements.senha2.value) return marcar(form, 'senha2', 'As senhas não são iguais.');
    ocupar(form, true); erro(form, 'Salvando…', true);
    try{
      await requisicaoApi('/api/auth/reset', { method:'POST', body:{ password } });
      CONTA = null; encerrarSessao();
      painel('entrar'); erro($('#p-entrar'), 'Senha alterada. Entre com sua nova senha.', true);
    }catch(error){ console.error('Falha ao redefinir a senha.', error); erro(form, error.message); }
    finally{ ocupar(form, false); }
  });
  $('#trocar-conta').addEventListener('click', () => { void sairDoServidor(); });
  window.prepararEntrada = async () => {
    fase.classList.remove('com-form');
    $('#p-sessao').hidden = true; caixa.hidden = true;
    try{
      const link = await processarLinkAutenticacao();
      if (link === 'recovery'){
        $('#ac-abas').hidden = true; caixa.hidden = false; painel('nova-senha');
        erro($('#p-nova-senha'), 'Escolha uma nova senha para sua conta.', true);
        return;
      }
      if (!link) await restaurarSessaoServidor();
      if (CONTA){ caixa.hidden = true; $('#p-sessao').hidden = false; return; }
      fase.classList.add('com-form'); caixa.hidden = false;
      painel(painelInicial());
    }catch(error){
      console.error('Não foi possível restaurar a sessão da conta.', error);
      CONTA = null; apiSyncAtiva = false; encerrarSessao();
      fase.classList.add('com-form'); caixa.hidden = false;
      const startPanel = painelInicial();
      painel(startPanel, false);
      erro($('#p-' + startPanel), error.message);
    }
  };
}

function iniciarConta(){
  $('#conta-sair').addEventListener('click', async () => {
    try{
      await requisicaoApi('/api/auth/logout', { method:'POST', body:{} });
      apiSyncAtiva = false; clearTimeout(apiTimer); apiTimer = null;
      encerrarSessao(); CONTA = null; recomecar();
    }catch(error){ console.error('Não foi possível encerrar a sessão.', error); avisar(error.message); }
  });
  $('#conta-senha').addEventListener('click', () => {
    $('#senha-form').reset(); $('#senha-erro').textContent = ''; $('#senha-dlg').showModal(); $('#senha-form').elements.atual.focus();
  });
  $('#conta-excluir').addEventListener('click', () => {
    const form = $('#confirmar-form');
    $('#confirmar-titulo').textContent = 'Excluir minha conta';
    $('#confirmar-texto').textContent = 'Isso apaga sua conta e todos os dados dela, sem volta. Faça um backup antes, se quiser guardar algo. Confirme com sua senha.';
    $('#confirmar-ok').textContent = 'Excluir para sempre';
    $('#confirmar-erro').textContent = ''; form.reset();
    $('#confirmar-dlg').showModal(); form.elements.senha.focus();
  });
  $('#senha-form').addEventListener('submit', async e => {
    e.preventDefault();
    const c = e.target.elements, erro = t => $('#senha-erro').textContent = t;
    const es = erroSenha(c.nova.value, CONTA.email);
    if (!c.atual.value) return erro('Digite a senha atual.');
    if (es) return erro(es);
    if (c.nova.value !== c.nova2.value) return erro('As senhas novas não são iguais.');
    erro('Salvando…');
    try{
      await requisicaoApi('/api/auth/password', { method:'POST', body:{ currentPassword:c.atual.value, newPassword:c.nova.value } });
      $('#senha-dlg').close(); alert('Senha alterada com sucesso. Entre novamente com a nova senha.');
      encerrarSessao(); recomecar();
    }catch(error){ console.error('Não foi possível alterar a senha.', error); erro(error.message); }
  });
  $('#confirmar-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, erro = t => $('#confirmar-erro').textContent = t;
    if (!f.elements.senha.value) return erro('Digite sua senha.');
    if (!confirm('Última chance: excluir a conta e todos os dados dela?')) return $('#confirmar-dlg').close();
    erro('Excluindo…');
    try{
      const email = CONTA.email, id = CONTA.id;
      await requisicaoApi('/api/account', { method:'DELETE', body:{ password:f.elements.senha.value } });
      const legacy = contas().find(account => normEmail(account.email) === normEmail(email));
      let cleanupError = null;
      try{
        localStorage.removeItem(chaveDados(id));
        localStorage.removeItem(chaveBaseServidor(id));
        for (const key of Object.keys(localStorage)) if (key.startsWith('racash_migration_backup:' + id + ':')) localStorage.removeItem(key);
        if (legacy) apagarConta(legacy.id);
      }catch(error){ cleanupError = error; console.error('A conta foi excluída, mas alguns dados locais não puderam ser removidos.', error); }
      encerrarSessao(); apiSyncAtiva = false; CONTA = null;
      $('#confirmar-dlg').close();
      if (cleanupError) alert('A conta foi excluída, mas alguns dados antigos não puderam ser removidos deste aparelho. Limpe os dados do site nas configurações do navegador.');
      recomecar();
    }catch(error){ console.error('Não foi possível excluir a conta.', error); erro(error.message); }
  });
}

function iniciar(){
  const atualizarCabecalho = () => document.body.classList.toggle('rolou', window.scrollY > 8);
  window.addEventListener('scroll', atualizarCabecalho, { passive:true });
  atualizarCabecalho();
  CONTA = null;
  apiSyncAtiva = false;
  abrirDados({ meses:{} });
  const agora = chaveDe(new Date());
  document.addEventListener('click', e => {
    const ir = e.target.closest('[data-ir]');
    if (ir) abrirTela(ir.dataset.ir);
    if (e.target.closest('[data-fechar]')) e.target.closest('dialog').close();
  });
  $('#fila').addEventListener('click', acaoNoCartao);
  $('#lista').addEventListener('click', acaoNoCartao);
  $('#lista-rec').addEventListener('click', acaoNoCartao);
  $('#meta-card').addEventListener('click', e => {
    if (!e.target.closest('#definir-meta')) return;
    const campo = $('#meta-form').elements.meta;
    campo.value = metaDe(mes) ? fmt.format(metaDe(mes)) : '';
    $('#meta-info').textContent = `Vale a partir de ${nomeMes(mes)}, até você mudar. Deixe em branco para ficar sem meta.`;
    $('#meta-erro').textContent = '';
    $('#meta-dlg').showModal();
  });
  $('#meta-form').addEventListener('submit', e => {
    e.preventDefault();
    const texto = e.target.elements.meta.value.trim(), v = texto ? lerValor(texto) : 0;
    if (v === null) return $('#meta-erro').textContent = 'Digite um valor, ex.: 2.000,00';
    (dados.metas ||= {})[mes] = v;
    $('#meta-dlg').close(); render();
  });
  $('#ano-ant').addEventListener('click', () => { ano--; renderMetas(); });
  $('#ano-prox').addEventListener('click', () => { ano++; renderMetas(); });
  $('#filtros').addEventListener('click', e => { if (e.target.dataset.filtro){ filtro = e.target.dataset.filtro; renderContas(); } });
  $('#busca').addEventListener('input', renderContas);
  $('#csv').addEventListener('click', () => exportarCSV(tipo));

  $('#fab').addEventListener('click', () => abrirNovo());
  $('#hero').addEventListener('click', e => {
    const b = e.target.closest('[data-h]');
    if (!b) return;
    if (b.dataset.h === 'posso') return $('#abrir-posso').click();
    abrirNovo(b.dataset.h === 'recebi' ? 'pago' : undefined, b.dataset.h === 'recebi' ? 'receitas' : 'despesas');
  });
  $('#novas-receitas').addEventListener('click', e => { const b = e.target.closest('[data-situacao]'); if (b) abrirNovo(b.dataset.situacao); });
  $('#csv-rec').addEventListener('click', () => exportarCSV('receitas'));
  $('#novo-form').addEventListener('change', ajustarNovo);
  $('#novo-form').addEventListener('submit', adicionar);
  $('#editar-form').addEventListener('submit', e => {
    e.preventDefault();
    if (aplicarEdicao()){ $('#editar').close(); render(); }
  });
  $('#ed-excluir').addEventListener('click', excluir);
  $('#ed-parcelar').addEventListener('click', () => {
    if (!aplicarEdicao()) return;
    const { item, chave } = editando;
    $('#editar').close();
    mes = chave; render();
    perguntarParcelas(item.nome, item.valor, item.venc ? Number(item.venc.slice(8)) : "", p => { parcelar(item, p); render(); });
  });

  $('#planos').addEventListener('click', e => {
    const r = dados.recorrentes.find(x => x.id === e.target.dataset.cancelar);
    if (r && confirm(`Encerrar o parcelamento "${r.nome}"? O que já foi pago continua no histórico.`)){
      noMesDe(agora, () => encerrar(r)); render();
    }
  });
  $('#desfazer').addEventListener('click', () => { if (desfazer){ desfazer(); render(); } esconderAviso(); });
  $('#mes-ant').addEventListener('click', () => mudarMes(-1));
  $('#mes-prox').addEventListener('click', () => mudarMes(1));
  $('#copiar').addEventListener('click', () => {
    const origem = dados.meses[mesAnterior()];
    const copiar = l => l.filter(x => !x.recId).map(x => ({ ...x, id:uid(), status:"pendente",
      venc: x.venc ? dataNoMes(mes, Number(x.venc.slice(8))) : "" }));
    const destino = garantirMes();
    for (const t of tiposDaTela()) destino[t].push(...copiar(origem[t]));
    render();
  });
  $('#temas').addEventListener('click', e => {
    if (!e.target.dataset.tema) return;
    dados.perfil = { ...dados.perfil, tema:e.target.dataset.tema };
    aplicarTema(); salvar();
  });

  const nome = $('#form-perfil').elements.nome;
  nome.value = dados.perfil?.nome || '';
  $('#form-perfil').addEventListener('submit', e => {
    e.preventDefault();
    dados.perfil = { ...dados.perfil, nome:nome.value.trim() };
    salvar(); renderPerfil(); renderEspaco(); abrirTela('inicio');
  });
  $('#escolher-foto').addEventListener('click', () => $('#arquivo-foto').click());
  $('#arquivo-foto').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) guardarFoto(f);
  });
  $('#remover-foto').addEventListener('click', () => { delete dados.perfil.foto; delete dados.perfil.avatar; salvar(); renderPerfil(); renderEspaco(); });
  $('#backup').addEventListener('click', () => {
    baixar(`backup_financeiro_${agora}.json`, JSON.stringify(dados, null, 2), 'application/json');
    try{ localStorage.setItem(kc('racash_backup'), Date.now()); }catch(e){}
    renderEspaco(); renderAvisos();
  });
  $('#restaurar').addEventListener('click', () => $('#arquivo').click());
  $('#arquivo').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try{
      const d = JSON.parse(await f.text());
      if (!backupValido(d) || !formatoSeguro(d)) throw new Error("formato");
      if (!confirm("Substituir os dados atuais pelos do backup?")) return;
      dados = converterDias(d); dados.recorrentes ||= [];
      esconderAviso(); aplicarTema(); aplicarCor(); render(); nome.value = dados.perfil?.nome || ''; renderPerfil();
    }catch(err){ alert("Esse arquivo não é um backup válido."); }
  });

  $('#salvar').addEventListener('click', salvarNoArquivo);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'){ e.preventDefault(); salvarNoArquivo(); }
  });
  /* atalho no computador: N abre uma conta nova */
  document.addEventListener('keydown', e => {
    if (e.key.toLowerCase() !== 'n' || e.ctrlKey || e.metaKey || e.altKey || $('#abertura')) return;
    if (e.target.closest('input,select,textarea') || document.querySelector('dialog[open]')) return;
    if ($('#fab').hidden) return;
    e.preventDefault(); abrirNovo();
  });
  /* avisa antes de fechar se o arquivo estiver desatualizado */
  window.addEventListener('beforeunload', e => {
    if (CONTA && podeGravar && noArquivo !== dados.atualizado){ e.preventDefault(); e.returnValue = ''; }
  });
  // atualiza a fila quando o dia vira e a página ficou aberta
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
  guardado().then(h => arquivo ||= h || null);

  iniciarMenus();
  render();
  abrirTela('inicio');
  renderPerfil();
  setInterval(renderPerfil, 1000);
  iniciarPerfil();
  iniciarPlano();
  iniciarTutorial();
  iniciarAcesso();
  iniciarConta();
  iniciarAbertura();
}
iniciar();
