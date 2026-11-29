// CRAVE · coletor: busca os dados oficiais e grava dados.json (roda no GitHub Actions).
// Nível e chuva: telemetria da ANA. Avisos: INMET. Sem IA no caminho.

// ===== ESTAÇÕES E COTAS (cm), conforme SAH Taquari / SGB =====
const ESTACOES = [
  { codigo: '86879300', nome: 'Estrela / Lajeado', papel: 'principal', cotas: { atencao: 1500, alerta: 1700, inundacao: 1900 } },
  { codigo: '86720000', nome: 'Encantado', papel: 'montante', cotas: { atencao: 500, alerta: 900, inundacao: 1200 } },
  { codigo: '86510000', nome: 'Muçum', papel: 'montante', cotas: { atencao: 500, alerta: 900, inundacao: 1800 },
    nota: 'Cota de atenção de Muçum ainda a confirmar com o SGB: o gráfico do boletim usa 500 cm, e o texto já citou 600 cm.' },
  { codigo: '86472600', nome: 'Santa Tereza', papel: 'montante', cotas: { atencao: 600, alerta: 900, inundacao: 1500 } },
];
// Municípios para os avisos do INMET (código IBGE). 4311403 = Lajeado.
const MUNICIPIOS_IBGE = { '4311403': 'Lajeado' };

const ANA_URL = 'https://telemetriaws1.ana.gov.br/ServiceANA.asmx/DadosHidrometeorologicos';
const INMET_URL = 'https://apiprevmet3.inmet.gov.br/avisos/ativos';
// Câmera ao vivo: o Vale Vivo mostra a transmissão do Documento A Hora. Quando a live
// reinicia, o YouTube troca o código do vídeo; por isso o coletor lê o código atual na página.
const CAMERA_PAGINA = 'https://valevivo.app/camera-ao-vivo/av-decio-martins-costa-em-lajeado-2/';
const CAMERA_PADRAO = '8k8z5khJ46A'; // conferido em 29/11/2026

function dataBR(d) {
  const p = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('day')}/${g('month')}/${g('year')}`;
}
function anaUrl(codigo, agora) {
  // Mesmo formato testado em 10/10/2026: de ontem até amanhã
  const ini = new Date(agora.getTime() - 864e5), fim = new Date(agora.getTime() + 864e5);
  return `${ANA_URL}?codEstacao=${codigo}&dataInicio=${dataBR(ini)}&dataFim=${dataBR(fim)}`;
}
function campo(b, nome) {
  const m = b.match(new RegExp(`<${nome}>([\\s\\S]*?)</${nome}>`));
  const v = m ? m[1].trim() : '';
  return v === '' ? null : v;
}
function num(v) { if (v == null) return null; const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : null; }
function data(v) {
  // Horário da ANA = Brasília (UTC-3)
  const m = v && v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}-03:00`);
  return isNaN(d) ? null : d;
}
function lerXml(xml) {
  const porId = /<(\w+)\b[^>]*diffgr:id="[^"]*"[^>]*>([\s\S]*?)<\/\1>/g;
  const porNome = /<(DadosHidrometere?ologicos)\b[^>]*>([\s\S]*?)<\/\1>/g;
  const re = porId.test(xml) ? (porId.lastIndex = 0, porId) : porNome;
  const out = []; let m;
  while ((m = re.exec(xml)) !== null) {
    const b = m[2];
    if (!b.includes('<CodEstacao>') || !b.includes('<DataHora>')) continue;
    const r = { cod: campo(b, 'CodEstacao'), quando: data(campo(b, 'DataHora')), nivel: num(campo(b, 'Nivel')), chuva: num(campo(b, 'Chuva')) };
    if (r.quando) out.push(r);
  }
  return out;
}
function resumir(regs, codigo) {
  const daEst = regs.filter((r) => r.cod === String(codigo));
  const comNivel = daEst.filter((r) => r.nivel != null).sort((a, b) => b.quando - a.quando);
  if (!comNivel.length) return { ok: false, motivo: !daEst.length && regs.length ? 'codigo_divergente' : 'sem_leitura' };
  const u = comNivel[0];
  const alvo = u.quando.getTime() - 36e5;
  const h1 = comNivel.find((r) => Math.abs(r.quando.getTime() - alvo) <= 8 * 6e4);
  const chuvas = daEst.filter((r) => r.chuva != null && r.quando.getTime() > u.quando.getTime() - 864e5);
  return {
    ok: true, nivelCm: u.nivel, leituraEm: u.quando.toISOString(),
    variacao1hCm: h1 ? +(u.nivel - h1.nivel).toFixed(1) : null,
    chuva24hMm: chuvas.length ? +chuvas.reduce((s, r) => s + r.chuva, 0).toFixed(1) : null,
  };
}
async function buscar(url, comoJson, limiteMs = 8000) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), limiteMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'CRAVE/1.0 (projeto academico IFSul Lajeado)' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return comoJson ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}
const fs = require('fs');
const erroTxt = (e) => String((e && e.cause && e.cause.code) || (e && e.message) || e);

async function buscarComRetentativa(url) {
  try { return await buscar(url, false, 90000); }
  catch (e) { await new Promise((r) => setTimeout(r, 5000)); return buscar(url, false, 90000); }
}

async function lerRio(agora) {
  return Promise.all(ESTACOES.map(async (e) => {
    const url = anaUrl(e.codigo, agora); const t0 = Date.now();
    // A ANA pode ser lenta: espera até 90 s e tenta 2 vezes
    try { const xml = await buscarComRetentativa(url); return { ...e, fonteUrl: url, duracaoMs: Date.now() - t0, ...resumir(lerXml(xml), e.codigo) }; }
    catch (err) { return { ...e, fonteUrl: url, duracaoMs: Date.now() - t0, ok: false, motivo: 'fonte_inacessivel', erro: erroTxt(err) }; }
  }));
}
async function lerAvisos() {
  try {
    const json = await buscar(INMET_URL, true);
    const cods = Object.keys(MUNICIPIOS_IBGE); const avisos = [];
    for (const [grupo, lista] of Object.entries(json || {})) {
      if (!Array.isArray(lista)) continue;
      for (const a of lista) {
        const munis = JSON.stringify(a.municipios ?? '');
        const afet = cods.filter((c) => munis.includes(c)).map((c) => MUNICIPIOS_IBGE[c]);
        if (!afet.length) continue;
        avisos.push({ grupo, descricao: a.descricao ?? a.evento ?? null, severidade: a.severidade ?? null,
          inicio: [a.data_inicio, a.hora_inicio].filter(Boolean).join(' ') || null,
          fim: [a.data_fim, a.hora_fim].filter(Boolean).join(' ') || null, municipios: afet });
      }
    }
    return { ok: true, avisos };
  } catch (err) { return { ok: false, motivo: 'fonte_inacessivel', erro: erroTxt(err) }; }
}

async function lerCamera() {
  try {
    const html = await buscar(CAMERA_PAGINA, false, 15000);
    const m = html.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{11})/);
    if (!m) throw new Error('codigo do video nao encontrado');
    return { ok: true, videoId: m[1], pagina: CAMERA_PAGINA };
  } catch (err) { return { ok: false, motivo: 'fonte_inacessivel', erro: erroTxt(err), pagina: CAMERA_PAGINA }; }
}

async function main() {
  const agora = new Date();
  let anterior = null;
  try { anterior = JSON.parse(fs.readFileSync('dados.json', 'utf8')); } catch {}
  const [estacoes, avisos, camera0] = await Promise.all([lerRio(agora), lerAvisos(), lerCamera()]);
  // Se a página da câmera falhar, mantém o último código bom (ou o padrão).
  const camera = camera0.ok ? camera0
    : { ...camera0, videoId: (anterior && anterior.camera && anterior.camera.videoId) || CAMERA_PADRAO };
  // Se uma estação falhar agora, mantém a última leitura boa (com o horário dela).
  // A página calcula a idade e avisa quando passar de 3 h: nunca vira "dado atual".
  for (let i = 0; i < estacoes.length; i++) {
    const e = estacoes[i];
    if (e.ok || !anterior) continue;
    const velha = (anterior.estacoes || []).find((x) => x.codigo === e.codigo && x.ok);
    if (velha) estacoes[i] = { ...velha, cotas: e.cotas, nota: e.nota, falhaUltimaColeta: e.erro || e.motivo };
  }
  const saida = { consultadoEm: agora.toISOString(), estacoes, avisos: avisos.ok || !anterior ? avisos : anterior.avisos, camera };
  fs.writeFileSync('dados.json', JSON.stringify(saida, null, 1));
  for (const e of estacoes) {
    if (e.falhaUltimaColeta) console.log(e.nome, `FALHOU AGORA (${e.falhaUltimaColeta}); mantida leitura anterior de ${e.leituraEm}`);
    else console.log(e.nome, e.ok ? `${e.nivelCm} cm em ${e.leituraEm}` : `FALHOU: ${e.erro || e.motivo}`, `(${e.duracaoMs} ms)`);
  }
  console.log('Câmera:', camera.ok ? camera.videoId : `FALHOU (${camera.erro}); usando ${camera.videoId}`);
  console.log('INMET:', avisos.ok ? `${avisos.avisos.length} aviso(s) para Lajeado` : 'FALHOU ' + avisos.erro);
}
if (require.main === module) main();
module.exports = { main, lerXml, resumir };

