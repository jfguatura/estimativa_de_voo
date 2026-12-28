'use strict';

/* =========================================================================
   Estimativa de Tempo de Voo
   - Dados: Aeródromos públicos (ANAC), atualizados mensalmente via GitHub Actions
   - Modo Avião: origem/destino em aeródromos (campos ou clique no mapa)
   - Modo Helicóptero: origem/destino em aeródromo, ponto no mapa ou coordenadas
   - Exportação do trajeto calculado em PDF (mapa + dados + parâmetros)
   AVISO: ferramenta de estimativa para planejamento. Não substitui o plano de
   voo oficial nem o planejamento feito pelo operador da aeronave.
   ========================================================================= */

/* ------------------------------ Parâmetros ------------------------------
   Todos os parâmetros de cálculo ficam aqui e são exibidos ao usuário.
   Para atualizar com dados oficiais do operador, basta alterar estes valores. */

// Aviões: perfil de voo em 3 fases (os mesmos parâmetros são usados no app Guaereo).
//   subida  : altitude de cruzeiro ÷ razão média de subida, a velocidade média de subida
//   cruzeiro: distância restante ÷ velocidade de cruzeiro
//   descida : altitude de cruzeiro ÷ razão média de descida, a velocidade média de descida
// A distância é a ortodrômica (linha reta) acrescida do fator de rota.
const AVIOES = {
  vc1: {
    nome: 'VC-1 (Airbus A319)', altitudeFt: 35000, alcance: 8500,
    razaoSubidaFpm: 1500, velSubida: 500, velCruzeiro: 830, razaoDescidaFpm: 1800, velDescida: 600,
    pista: { decolagem: 1850, pouso: 1360, largura: 30,
      fonte: 'ACJ319: ~1.850 m para decolar no MTOW e ~1.360 m para pousar no MLW (ISA, nível do mar); largura mínima de 30 m.' },
    fonte: 'Cruzeiro: Mach 0,78 (~830 km/h), típico da família A320. Subida: média de 1.500 ft/min até 35.000 ft (~23 min), '
      + 'conforme perfil de referência do A319 (SKYbrary). Velocidades médias de subida e descida e razão de descida: estimativas da ferramenta.'
  },
  vc2: {
    nome: 'VC-2 (Embraer E-190)', altitudeFt: 37000, alcance: 4500,
    razaoSubidaFpm: 2200, velSubida: 480, velCruzeiro: 829, razaoDescidaFpm: 1800, velDescida: 580,
    pista: { decolagem: 1830, pouso: 1226, largura: 30,
      fonte: 'E190 LR (ficha técnica Embraer): 1.830 m para decolar no MTOW e 1.226 m para pousar no MLW (ISA, nível do mar); largura mínima de 30 m.' },
    fonte: 'Cruzeiro: Mach 0,78 (~829 km/h), cruzeiro normal do E190. Subida: 2.200 ft/min até 37.000 ft (~17 min), '
      + 'compatível com os 16 min até o FL350 da ficha técnica da Embraer. Velocidades médias de subida e descida e razão de descida: estimativas da ferramenta.'
  },
  kc30: {
    nome: 'KC-30 (Airbus A330)', altitudeFt: 41000, alcance: 14500,
    razaoSubidaFpm: 2000, velSubida: 550, velCruzeiro: 870, razaoDescidaFpm: 2000, velDescida: 650,
    pista: { decolagem: 2300, pouso: 1800, largura: 45,
      fonte: 'A330-200 (SKYbrary): ~2.300 m para decolar e ~1.800 m na aproximação/pouso; código de aeródromo 4E, largura de 45 m.' },
    fonte: 'Cruzeiro: Mach 0,82 (~870 km/h), cruzeiro do A330-200 (Airbus). Altitude, razões e velocidades de subida e descida: '
      + 'estimativas da ferramenta, a confirmar.'
  }
};
const AVIAO_FATOR_ROTA = 1.05;   // +5% na distância: rotas aéreas, vento e controle de tráfego

// Adequação da pista à aeronave (cor dos aeródromos no mapa, só no modo avião). Vale a melhor pista.
//   verde   : comprimento ≥ o maior entre decolagem no peso máximo (MTOW) e pouso no MLW, e largura mínima
//   amarelo : opera com restrição de peso: comprimento ≥ pouso no MLW × PISTA_FRACAO_POUSO
//             e largura ≥ mínima × PISTA_FRACAO_LARGURA (decola mais leve, com menos combustível)
//   vermelho: abaixo disso
const PISTA_FRACAO_POUSO = 1.0;
const PISTA_FRACAO_LARGURA = 0.85;
const CORES_ADEQUACAO = {
  apto: { cor: '#2da44e', rotulo: 'Adequada (inclusive com peso máximo)' },
  quase: { cor: '#e3b341', rotulo: 'Opera com restrição de peso' },
  inapto: { cor: '#cf222e', rotulo: 'Abaixo do mínimo de pouso' },
  semdados: { cor: '#3d444d', rotulo: 'Sem dados de pista' }
};

// Classe de uma pista para a aeronave (largura desconhecida conta só pelo comprimento)
function classificarPista(comp, larg, a) {
  if (!comp) return 'semdados';
  const largMin = a.pista.largura;
  if (comp >= Math.max(a.pista.decolagem, a.pista.pouso) && (!larg || larg >= largMin)) return 'apto';
  if (comp >= a.pista.pouso * PISTA_FRACAO_POUSO && (!larg || larg >= largMin * PISTA_FRACAO_LARGURA)) return 'quase';
  return 'inapto';
}
const ORDEM_CLASSE = { apto: 3, quase: 2, inapto: 1, semdados: 0 };

// Alcance de referência dos aviões (círculo vermelho no mapa), em km:
//   VC-1: ~8.500 km "dentro das especificações de segurança" (Folha de S.Paulo, sobre o A319 presidencial)
//   VC-2: ~4.500 km, alcance do E190 com passageiros (ficha técnica Embraer: 2.450 nm)
//   KC-30: ~14.500 km (FAB)
const FONTE_ALCANCE_AVIOES = 'Alcance de referência: VC-1 ~8.500 km (dentro das especificações de segurança, Folha de S.Paulo); '
  + 'VC-2 ~4.500 km (E190, ficha técnica Embraer); KC-30 ~14.500 km (FAB).';

// Helicópteros: limite de aviso de 30 minutos de voo (círculo amarelo e aviso no trajeto)
const HELI_LIMITE_AVISO_MIN = 30;

// Opacidade das linhas de alcance no mapa (0 = invisível, 1 = totalmente opaca)
const OPACIDADE_CIRCULOS = 0.5;
// Intensidade do vermelho na área FORA do alcance da aeronave (0 = sem sombreado)
const OPACIDADE_FORA_ALCANCE = 0.1;

// Helicópteros: acréscimo fixo (partida, decolagem, aproximação e pouso) + cruzeiro.
// Valores de catálogo: peso máximo, nível do mar, atmosfera padrão, sem vento e sem reserva.
const HELICOPTEROS = {
  vh35: {
    nome: 'VH-35 – pequeno (Airbus H135)', velCruzeiro: 252, alcance: 633, autonomia: '3h36',
    fonte: 'Airbus Helicopters, H135: velocidade de cruzeiro rápida 252 km/h; alcance 633 km e autonomia 3h36 com tanque padrão.'
  },
  vh36: {
    nome: 'VH-36 – grande (Airbus H225M Caracal)', velCruzeiro: 262, alcance: 920, autonomia: '4h30',
    fonte: 'Airbus Helicopters, H225M: velocidade de cruzeiro recomendada 262 km/h; alcance 920 km e autonomia 4h30 com tanques padrão.'
  },
  h60: {
    nome: 'H-60L Black Hawk (Sikorsky UH-60L)', velCruzeiro: 278, alcance: 520, autonomia: null,
    fonte: 'Cruzeiro: Exército dos EUA, UH-60L, 150 kt (278 km/h). Alcance: Sikorsky, S-70 Black Hawk, 520 km (alcance básico).'
  }
};
const HELI_ACRESCIMO_MIN = 5;    // minutos somados ao tempo de cruzeiro (partida, decolagem, aproximação e pouso)
const HELI_RESERVA_MIN = 30;     // reserva de combustível usada apenas no aviso de alcance

const AVISO_OFICIAL = 'Estimativa para planejamento. Não substitui o plano de voo oficial.';

const SIGLAS_UF = {
  'Acre': 'AC', 'Alagoas': 'AL', 'Amapá': 'AP', 'Amazonas': 'AM', 'Bahia': 'BA', 'Ceará': 'CE',
  'Distrito Federal': 'DF', 'Espírito Santo': 'ES', 'Goiás': 'GO', 'Maranhão': 'MA',
  'Mato Grosso': 'MT', 'Mato Grosso do Sul': 'MS', 'Minas Gerais': 'MG', 'Pará': 'PA',
  'Paraíba': 'PB', 'Paraná': 'PR', 'Pernambuco': 'PE', 'Piauí': 'PI', 'Rio de Janeiro': 'RJ',
  'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS', 'Rondônia': 'RO', 'Roraima': 'RR',
  'Santa Catarina': 'SC', 'São Paulo': 'SP', 'Sergipe': 'SE', 'Tocantins': 'TO'
};

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';   // usado também no PDF

const ATRIB_OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const ATRIB_ESRI = 'Tiles &copy; Esri';
// Mapas base disponíveis no seletor de camadas (canto superior direito do mapa)
const MAPAS_BASE = {
  'Padrão (OpenStreetMap)': () => L.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATRIB_OSM }),
  'Ruas': () => L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: `${ATRIB_ESRI} — Esri, HERE, Garmin, OpenStreetMap` }),
  'Relevo (topográfico)': () => L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    { maxZoom: 17, attribution: `${ATRIB_OSM}, SRTM | Estilo: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)` }),
  'Relevo sombreado': () => L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 13, attribution: `${ATRIB_ESRI} — Esri` }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 })
  ]),
  'Satélite': () => L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: `${ATRIB_ESRI} — Esri, Maxar, Earthstar Geographics` }),
  'Satélite com nomes': () => L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: `${ATRIB_ESRI} — Esri, Maxar, Earthstar Geographics` }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 })
  ]),
  'Claro': () => L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 16, attribution: `${ATRIB_ESRI} — Esri, HERE, Garmin, OpenStreetMap` }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 16 })
  ]),
  'Escuro': () => L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 16, attribution: `${ATRIB_ESRI} — Esri, HERE, Garmin, OpenStreetMap` }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 16 })
  ]),
  'Humanitário (OSM)': () => L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    { maxZoom: 19, attribution: `${ATRIB_OSM} | Estilo: Humanitarian OSM Team` })
};
const MAPA_PADRAO_TEMA = { light: 'Padrão (OpenStreetMap)', dark: 'Escuro' };
const COR_ROTA = '#d9480f';
const COR_ORIGEM = '#1a7f37';
const COR_DESTINO = '#c62828';
const LADOS = ['origem', 'destino'];

const estado = {
  modo: 'aviao',             // 'aviao' | 'heli'
  aeroportos: [],
  porCiad: new Map(),
  porMunicipio: new Map(),   // chave "MUNICÍPIO|UF" -> [aeroportos]
  municipios: [],            // [{value, label}]
  dataAtualizacao: null,     // texto dd/mm/aaaa
  pistas: {},                // CIAD -> [pistas] (cadastro ANAC de mai/2025)
  origem: null,              // aeródromo (objeto da ANAC) ou ponto {tipo:'ponto', ...}
  destino: null,
  trajeto: null
};

let mapa, cluster, camadaSelecao, linhaVoo, camadaAlcance, legendaAlcance;
const camadasBase = {};
let camadaBaseAtual = null;
let trocandoBase = false;
const seletores = {};        // instâncias Choices.js
let sincronizando = false;   // evita laços ao atualizar os campos via código

/* ----------------------------- Utilidades ------------------------------ */

function esc(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function siglaUF(uf) {
  return SIGLAS_UF[uf] || uf || '';
}

function chaveMunicipio(aero) {
  return `${aero.municipio}|${aero.uf}`;
}

function rotuloAeroporto(aero) {
  return `${aero.codigo_oaci} – ${aero.nome} (${aero.municipio}/${aero.uf_sigla})`;
}

function formatarTempo(horas) {
  const totalMin = Math.round(horas * 60);
  return `${Math.floor(totalMin / 60)}h ${String(totalMin % 60).padStart(2, '0')}min`;
}

function km(valor) {
  return `${Math.round(valor).toLocaleString('pt-BR')} km`;
}

function ehPonto(p) {
  return p && p.tipo === 'ponto';
}

function idLocal(p) {
  return ehPonto(p) ? p.id : p.ciad;
}

// Graus decimais -> graus, minutos e segundos (ex.: 15°47'38"S)
function formatarGMS(valor, eixo) {
  const hemisferio = eixo === 'lat' ? (valor < 0 ? 'S' : 'N') : (valor < 0 ? 'W' : 'E');
  let total = Math.round(Math.abs(valor) * 3600);
  const g = Math.floor(total / 3600); total -= g * 3600;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  const gTxt = eixo === 'lon' ? String(g).padStart(3, '0') : String(g).padStart(2, '0');
  return `${gTxt}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"${hemisferio}`;
}

function coordenadasTexto(p) {
  if (!ehPonto(p) && p.latitude_gms) return `${p.latitude_gms} ${p.longitude_gms}`;
  return `${formatarGMS(p.latitude, 'lat')} ${formatarGMS(p.longitude, 'lon')}`;
}

function coordenadasDecimais(p) {
  return `${p.latitude.toFixed(5).replace('.', ',')}; ${p.longitude.toFixed(5).replace('.', ',')}`;
}

// Rótulo curto usado no resultado, no mapa e no PDF
function rotuloCurto(p) {
  return ehPonto(p) ? `${formatarGMS(p.latitude, 'lat')} ${formatarGMS(p.longitude, 'lon')}` : p.codigo_oaci;
}

function codigoArquivo(p) {
  return ehPonto(p) ? `${p.latitude.toFixed(3)}_${p.longitude.toFixed(3)}` : p.codigo_oaci;
}

function showLoading(mensagem = 'Carregando...') {
  document.getElementById('loading-message').textContent = mensagem;
  document.getElementById('loading-spinner').style.display = 'flex';
}

function hideLoading() {
  document.getElementById('loading-spinner').style.display = 'none';
}

let timerAlerta;
function showMessage(mensagem, tipo = 'success') {
  const alerta = document.getElementById('alert-message');
  alerta.textContent = mensagem;
  alerta.className = `alert alert-${tipo}`;
  alerta.style.display = 'block';
  clearTimeout(timerAlerta);
  timerAlerta = setTimeout(() => { alerta.style.display = 'none'; }, 5000);
}

function showError(mensagem) {
  showMessage(mensagem, 'error');
  console.error(mensagem);
}

/* ------------------------- Coordenadas e pontos ------------------------ */

/* Aceita:
   - decimal: -15.7939 | -15,7939 | 15.7939 S
   - graus e minutos: 15°47.6'S | 15 47,6 S
   - graus, minutos e segundos: 15°47'38"S | 15 47 38 S | -15 47 38
   Hemisfério: N/S para latitude; E/L (leste) ou W/O (oeste) para longitude. */
function interpretarCoordenada(texto, eixo) {
  const bruto = String(texto || '').trim().toUpperCase();
  if (!bruto) return { erro: 'vazio' };

  const letras = bruto.replace(/[^A-Z]/g, '');
  if (letras.length > 1) return { erro: 'formato' };
  const validas = eixo === 'lat' ? 'NS' : 'EWLO';
  if (letras && !validas.includes(letras)) {
    return { erro: eixo === 'lat' ? 'Use N ou S na latitude.' : 'Use E/L ou W/O na longitude.' };
  }

  const numeros = (bruto.match(/\d+(?:[.,]\d+)?/g) || []).map(n => parseFloat(n.replace(',', '.')));
  if (numeros.length < 1 || numeros.length > 3) return { erro: 'formato' };
  const [g, m = 0, s = 0] = numeros;
  if (m >= 60 || s >= 60) return { erro: 'Minutos e segundos devem ser menores que 60.' };
  if (numeros.length > 1 && !Number.isInteger(g)) return { erro: 'formato' };

  let valor = g + m / 60 + s / 3600;
  const negativo = /^\s*-/.test(bruto) || ['S', 'W', 'O'].includes(letras);
  if (negativo) valor = -valor;

  const limite = eixo === 'lat' ? 90 : 180;
  if (Math.abs(valor) > limite) {
    return { erro: eixo === 'lat' ? 'A latitude deve estar entre -90 e 90.' : 'A longitude deve estar entre -180 e 180.' };
  }
  return { valor };
}

function aeroportoMaisProximo(lat, lon) {
  let melhor = null;
  let menor = Infinity;
  for (const a of estado.aeroportos) {
    const d = calcularDistancia(lat, lon, a.latitude, a.longitude);
    if (d < menor) { menor = d; melhor = a; }
  }
  return melhor ? { aero: melhor, distancia: menor } : null;
}

function criarPonto(lat, lon, origemDoDado) {
  return {
    tipo: 'ponto',
    id: `ponto:${lat.toFixed(6)},${lon.toFixed(6)}`,
    latitude: lat,
    longitude: lon,
    nome: origemDoDado === 'coord' ? 'Coordenadas informadas' : 'Ponto escolhido no mapa',
    entrada: origemDoDado,          // 'mapa' | 'coord'
    referencia: aeroportoMaisProximo(lat, lon)
  };
}

function textoReferencia(p) {
  if (!p.referencia) return '';
  const { aero, distancia } = p.referencia;
  return `a ${km(distancia)} de ${aero.codigo_oaci} (${aero.municipio}/${aero.uf_sigla})`;
}

/* ---------------------------- Carga de dados --------------------------- */

async function carregarDataAtualizacao(responseDados) {
  // 1º: data gravada pelo workflow em metadados.json (data real da última alteração dos dados)
  try {
    const r = await fetch('metadados.json', { cache: 'no-cache' });
    if (r.ok) {
      const meta = await r.json();
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(meta.data_atualizacao || '');
      if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    }
  } catch (e) { /* segue para o plano B */ }

  // 2º: cabeçalho Last-Modified do servidor (data da última publicação do site)
  const lm = responseDados.headers.get('Last-Modified');
  if (lm) {
    return new Date(lm).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  return null;
}

// Confere se as bibliotecas (servidas pelo próprio site, pasta vendor/) carregaram
function bibliotecasFaltando() {
  const faltam = [['Leaflet', window.L], ['Leaflet.markercluster', window.L && L.markerClusterGroup],
    ['Choices.js', window.Choices], ['jsPDF', window.jspdf]].filter(([, ok]) => !ok).map(([n]) => n);
  if (faltam.length) console.error('[inicialização] bibliotecas que não carregaram:', faltam);
  else console.info('[inicialização] bibliotecas carregadas: Leaflet, markercluster, Choices.js, jsPDF');
  return faltam;
}

async function carregarDadosAeroportos() {
  const faltam = bibliotecasFaltando().filter(n => n !== 'jsPDF');   // sem jsPDF, só o PDF deixa de funcionar
  if (faltam.length) {
    showError(`Não foi possível carregar parte do site (${faltam.join(', ')}). Recarregue a página com Ctrl+Shift+R.`);
    return;
  }
  showLoading('Carregando dados de aeroportos...');
  try {
    const response = await fetch('AerodromosPublicos.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('Falha ao carregar os dados dos aeródromos.');
    const dados = await response.json();

    estado.aeroportos = dados.map(a => ({
      ciad: a['CIAD'],
      codigo_oaci: a['CódigoOACI'] || '',
      nome: a['Nome'] || '',
      municipio: a['Município'] || '',
      uf: a['UF'] || '',
      uf_sigla: siglaUF(a['UF']),
      municipio_servido: a['MunicípioServido'] || '',
      uf_servido: a['UFSERVIDO'] || '',
      latitude: parseFloat(a['LatGeoPoint']),
      longitude: parseFloat(a['LonGeoPoint']),
      latitude_gms: a['Latitude'] || '',
      longitude_gms: a['Longitude'] || '',
      altitude: a['Altitude'],
      operacao_diurna: a['OperaçãoDiurna'] || '',
      operacao_noturna: a['OperaçãoNoturna'] || '',
      situacao: a['SITUAÇÃO'] || '',
      validade_registro: a['ValidadedoRegistro'] || '',
      portaria_registro: a['PortariadeRegistro'] || '',
      link_portaria: a['LinkPortaria'] || ''
    }))
      .filter(a => a.ciad && Number.isFinite(a.latitude) && Number.isFinite(a.longitude))
      .sort((a, b) => a.codigo_oaci.localeCompare(b.codigo_oaci));

    for (const aero of estado.aeroportos) {
      estado.porCiad.set(aero.ciad, aero);
      const chave = chaveMunicipio(aero);
      if (!estado.porMunicipio.has(chave)) estado.porMunicipio.set(chave, []);
      estado.porMunicipio.get(chave).push(aero);
    }
    estado.municipios = [...estado.porMunicipio.entries()]
      .map(([chave, lista]) => ({ value: chave, label: `${lista[0].municipio} - ${lista[0].uf_sigla}` }))
      .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

    estado.dataAtualizacao = await carregarDataAtualizacao(response);
    estado.pistas = await carregarPistas();
    document.getElementById('data-atualizacao').innerHTML =
      `<i class="fas fa-calendar-alt"></i> Dados atualizados em: ${esc(estado.dataAtualizacao || 'não disponível')}`;

    inicializarMapa();
    inicializarSeletores();
    document.dispatchEvent(new Event('dados-carregados'));
  } catch (erro) {
    showError(erro.message);
  } finally {
    hideLoading();
  }
}


/* ------------------------------- Pistas -------------------------------- */

// Converte '1200,0000', '1.200,5' ou 1200 em número
function numeroPista(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const s = String(v).includes(',') ? String(v).replace(/\./g, '').replace(',', '.') : String(v);
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

const NOMES_FONTE_PISTA = {
  ROTAER: 'ROTAER/AISWEB (DECEA)',
  ANAC: 'cadastro ANAC de mai/2025',
  OurAirports: 'OurAirports (base colaborativa)'
};

// pistas.json (ROTAER → ANAC 2025 → OurAirports, gerado pelo workflow mensal);
// se faltar, usa o pistas_2025.json antigo. Resultado: CIAD → { fonte, data, pistas: [...] }
async function carregarPistas() {
  try {
    const r = await fetch('pistas.json');
    if (r.ok) {
      const dados = await r.json();
      if (dados && dados.aeroportos) {
        console.info(`[pistas] pistas.json de ${dados.gerado_em}:`, dados.contagem);
        return dados.aeroportos;
      }
    }
  } catch (e) { console.warn('[pistas] pistas.json indisponível, usando o arquivo de 2025.', e); }
  try {
    const r = await fetch('pistas_2025.json');
    if (r.ok) {
      const antigos = (await r.json()).pistas || {};
      return Object.fromEntries(Object.entries(antigos).map(([ciad, lista]) => [ciad, {
        fonte: 'ANAC', data: '2025-05',
        pistas: lista.map(p => ({ ...p, comprimento: numeroPista(p.comprimento), largura: numeroPista(p.largura) }))
      }]));
    }
  } catch (e) { console.warn('[pistas] sem dados de pista.', e); }
  return {};
}

function pistasDe(aero) {
  return (estado.pistas && estado.pistas[aero.ciad]) || null;
}

// Classifica o aeródromo para a aeronave: 'apto', 'quase', 'inapto', 'semdados' ou null (não se aplica)
function adequacaoPista(aero, a = aeronaveSelecionada()) {
  if (!a || !a.pista || estado.modo !== 'aviao') return null;
  const reg = pistasDe(aero);
  const pistas = (reg ? reg.pistas : []).filter(p => numeroPista(p.comprimento));
  if (!pistas.length) return { classe: 'semdados' };
  const compMin = Math.max(a.pista.decolagem, a.pista.pouso);
  const largMin = a.pista.largura;
  const notas = pistas.map(p => {
    const comp = numeroPista(p.comprimento);
    const larg = numeroPista(p.largura);
    return { p, comp, classe: classificarPista(comp, larg, a), semLargura: !larg };
  });
  const melhor = notas.reduce((m, x) => (ORDEM_CLASSE[x.classe] > ORDEM_CLASSE[m.classe]
    || (x.classe === m.classe && x.comp > m.comp) ? x : m));
  return { classe: melhor.classe, pista: melhor.p, compMin, largMin, semLargura: melhor.semLargura };
}

function textoAdequacao(ad, a) {
  if (!ad) return '';
  const rotulo = CORES_ADEQUACAO[ad.classe].rotulo;
  if (ad.classe === 'semdados') return `${rotulo} para avaliar o ${a.nome}.`;
  const p = ad.pista;
  return `${rotulo} para o ${a.nome}: melhor pista ${p.designacao || ''} com `
    + `${numeroBR(numeroPista(p.comprimento))} × ${p.largura ? numeroBR(numeroPista(p.largura)) : '?'} m; `
    + `peso máximo pede ${numeroBR(ad.compMin)} × ${numeroBR(ad.largMin)} m; pouso no MLW, ${numeroBR(a.pista.pouso)} m.`
    + (ad.semLargura ? ' Largura não informada.' : '');
}

// Recolore os marcadores quando muda a aeronave ou o modo
let assinaturaCores = '';
function atualizarCoresAeroportos() {
  if (!cluster || !estado.marcadores) return;
  const a = aeronaveSelecionada();
  const ass = `${estado.modo}|${a && a.pista ? a.nome : '-'}`;
  if (ass === assinaturaCores) return;
  assinaturaCores = ass;
  let cont = {};
  for (const [aero, marcador] of estado.marcadores) {
    const ad = adequacaoPista(aero, a);
    marcador._adequacao = ad ? ad.classe : null;
    if (ad) cont[ad.classe] = (cont[ad.classe] || 0) + 1;
    marcador.setIcon(iconeAeroporto(aero, ad));
  }
  cluster.refreshClusters();
  console.info('[pistas] adequação', a && a.pista ? a.nome : '(não se aplica)', cont);
  atualizarLegendaPistas(a, cont);
}

function atualizarLegendaPistas(a, cont) {
  const caixa = document.querySelector('.legenda-pistas');
  if (!caixa) return;
  if (!a || !a.pista || estado.modo !== 'aviao') { caixa.hidden = true; caixa.innerHTML = ''; return; }
  caixa.innerHTML = `<div class="leg-titulo">Pistas para o ${esc(a.nome.split(' (')[0])}</div>`
    + Object.entries(CORES_ADEQUACAO).map(([k, v]) =>
      `<div><span class="leg-ponto" style="background:${v.cor}"></span> ${esc(v.rotulo)} <span class="leg-num">${cont[k] || 0}</span></div>`).join('')
    + `<div class="leg-nota">Verde: ${numeroBR(Math.max(a.pista.decolagem, a.pista.pouso))} × ${numeroBR(a.pista.largura)} m (peso máximo). `
    + `Amarelo: a partir de ${numeroBR(a.pista.pouso * PISTA_FRACAO_POUSO)} m (pouso no MLW). Nível do mar, ISA.</div>`;
  caixa.hidden = false;
}

// Ícone do agrupamento: anel com a proporção de cada cor
function iconeCluster(grupo) {
  const filhos = grupo.getAllChildMarkers();
  const n = filhos.length;
  const tamanho = n < 10 ? 30 : n < 50 ? 36 : 42;
  const cont = {};
  for (const m of filhos) if (m._adequacao) cont[m._adequacao] = (cont[m._adequacao] || 0) + 1;
  let anel = '';
  const total = Object.values(cont).reduce((x, y) => x + y, 0);
  if (total) {
    let acum = 0;
    const partes = Object.keys(CORES_ADEQUACAO).filter(k => cont[k]).map(k => {
      const ini = acum; acum += cont[k] / total * 360;
      return `${CORES_ADEQUACAO[k].cor} ${ini}deg ${acum}deg`;
    });
    anel = `background: conic-gradient(${partes.join(', ')});`;
  }
  return L.divIcon({
    html: `<div class="cluster-aero${total ? ' com-adequacao' : ''}" style="width:${tamanho}px;height:${tamanho}px;${anel}"><span>${n}</span></div>`,
    className: '', iconSize: [tamanho, tamanho]
  });
}


/* --------------------------------- Mapa -------------------------------- */

function numeroBR(valor, casas = 0) {
  if (valor === null || valor === undefined || valor === '') return '';
  const n = typeof valor === 'number' ? valor : parseFloat(String(valor).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }) : String(valor);
}

function linhaInfo(rotulo, valor) {
  return valor ? `<tr><th>${esc(rotulo)}</th><td>${valor}</td></tr>` : '';
}

function secaoInfo(icone, titulo, conteudo) {
  return conteudo.trim()
    ? `<div class="secao"><div class="secao-titulo"><i class="fas ${icone}"></i> ${esc(titulo)}</div>${conteudo}</div>`
    : '';
}

function gerarPopup(aero) {
  const situacao = aero.situacao
    ? `<span class="selo ${aero.situacao === 'Interditado' ? 'selo-alerta' : 'selo-ok'}">${esc(aero.situacao)}</span>`
    : '';

  const localizacao = '<table>'
    + linhaInfo('Município', esc(`${aero.municipio}/${aero.uf_sigla}`))
    + linhaInfo('Município servido', aero.municipio_servido && esc(`${aero.municipio_servido}/${siglaUF(aero.uf_servido)}`))
    + linhaInfo('Latitude', aero.latitude_gms && `${esc(aero.latitude_gms)} <span class="dec">(${numeroBR(aero.latitude, 5)})</span>`)
    + linhaInfo('Longitude', aero.longitude_gms && `${esc(aero.longitude_gms)} <span class="dec">(${numeroBR(aero.longitude, 5)})</span>`)
    + linhaInfo('Altitude', aero.altitude !== null && aero.altitude !== '' && aero.altitude !== undefined ? `${numeroBR(aero.altitude)} m` : '')
    + '</table>';

  const operacao = '<table>'
    + linhaInfo('Diurna', esc(aero.operacao_diurna))
    + linhaInfo('Noturna', esc(aero.operacao_noturna))
    + '</table>';

  const regPistas = pistasDe(aero);
  const pistas = regPistas ? regPistas.pistas : [];
  const dataPistas = regPistas && regPistas.data
    ? (regPistas.data.length === 7 ? regPistas.data.split('-').reverse().join('/') : new Date(`${regPistas.data}T12:00:00`).toLocaleDateString('pt-BR'))
    : '';
  const aeronave = aeronaveSelecionada();
  const ad = adequacaoPista(aero, aeronave);
  const seloAdequacao = ad
    ? `<div class="adequacao adequacao-${ad.classe}"><span class="leg-ponto" style="background:${CORES_ADEQUACAO[ad.classe].cor}"></span> ${esc(textoAdequacao(ad, aeronave))}</div>`
    : '';
  const tabelaPistas = pistas.length
    ? `<table class="tabela-pistas">
         <thead><tr><th>Pista</th><th>Compr.</th><th>Larg.</th><th>Piso</th></tr></thead>
         <tbody>${pistas.map(p => `
           <tr>
             <td><strong>${esc(p.designacao || '–')}</strong></td>
             <td>${p.comprimento ? `${numeroBR(numeroPista(p.comprimento))} m` : '–'}</td>
             <td>${p.largura ? `${numeroBR(numeroPista(p.largura))} m` : '–'}</td>
             <td>${esc(p.superficie || '–')}</td>
           </tr>
           ${p.resistencia ? `<tr class="resist"><td colspan="4">Resistência: ${esc(String(p.resistencia).replace(/\s+/g, ' '))}</td></tr>` : ''}`).join('')}
         </tbody>
       </table>
       <div class="nota">Fonte: ${esc(NOMES_FONTE_PISTA[regPistas.fonte] || regPistas.fonte)}${dataPistas ? `, consulta de ${esc(dataPistas)}` : ''}.</div>`
    : '';

  const portaria = aero.link_portaria
    ? `<a href="${esc(aero.link_portaria)}" target="_blank" rel="noopener">${esc(aero.portaria_registro || 'abrir')} <i class="fas fa-up-right-from-square"></i></a>`
    : esc(aero.portaria_registro);
  const registro = '<table>'
    + linhaInfo('CIAD', esc(aero.ciad))
    + linhaInfo('Situação', esc(aero.situacao))
    + linhaInfo('Validade', esc(aero.validade_registro))
    + linhaInfo('Portaria', portaria)
    + '</table>';

  return `
    <div class="popup-aero">
      <div class="cabecalho">
        <div class="titulo">${esc(aero.nome)}</div>
        <div class="sub"><span class="oaci">${esc(aero.codigo_oaci)}</span> ${esc(aero.municipio)}/${esc(aero.uf_sigla)} ${situacao}</div>
      </div>
      ${seloAdequacao}
      <details>
        <summary>Mais informações</summary>
        <div class="detalhes">
          ${secaoInfo('fa-location-dot', 'Localização', localizacao)}
          ${secaoInfo('fa-road', 'Pistas', tabelaPistas)}
          ${secaoInfo('fa-sun', 'Operação', operacao.replace(/<\/?table>/g, '') ? operacao : '')}
          ${secaoInfo('fa-file-lines', 'Registro', registro)}
        </div>
      </details>
      <div class="popup-botoes">
        <button type="button" class="b-origem" data-definir="origem" data-ciad="${esc(aero.ciad)}">Definir como origem</button>
        <button type="button" class="b-destino" data-definir="destino" data-ciad="${esc(aero.ciad)}">Definir como destino</button>
      </div>
    </div>`;
}


function iconeAeroporto(aero, ad = null) {
  const classes = ['marcador-aero'];
  if (aero.situacao === 'Interditado') classes.push('interditado');
  const cor = ad ? `style="background:${CORES_ADEQUACAO[ad.classe].cor}"` : '';
  return L.divIcon({ className: '', html: `<div class="${classes.join(' ')}" ${cor}></div>`, iconSize: [14, 14], iconAnchor: [7, 7], popupAnchor: [0, -6] });
}

function iconeSelecao(lado) {
  const icone = estado.modo === 'heli' ? 'fa-helicopter' : (lado === 'origem' ? 'fa-plane-departure' : 'fa-plane-arrival');
  return L.divIcon({
    className: '',
    html: `<div class="marcador-selecao ${lado}"><i class="fas ${icone}"></i></div>`,
    iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14]
  });
}

// Popup de um ponto livre (clique no mapa ou coordenadas)
function gerarPopupPonto(p, comBotoes) {
  const botoes = comBotoes ? `
      <div class="popup-botoes">
        <button type="button" class="b-origem" data-definir-ponto="origem" data-lat="${p.latitude}" data-lon="${p.longitude}">Definir como origem</button>
        <button type="button" class="b-destino" data-definir-ponto="destino" data-lat="${p.latitude}" data-lon="${p.longitude}">Definir como destino</button>
      </div>` : '';
  return `
    <div class="popup-aero">
      <div class="cabecalho">
        <div class="titulo">${esc(p.nome)}</div>
        <div class="sub"><i class="fas fa-location-crosshairs"></i> ${esc(coordenadasTexto(p))}</div>
      </div>
      <table>
        ${linhaInfo('Decimal', esc(coordenadasDecimais(p)))}
        ${linhaInfo('Referência', esc(textoReferencia(p)))}
      </table>
      ${botoes}
    </div>`;
}

function inicializarMapa() {
  mapa = L.map('map', { zoomControl: true }).setView([-15.78, -47.93], 4);
  for (const [nome, criar] of Object.entries(MAPAS_BASE)) camadasBase[nome] = criar();
  L.control.layers(camadasBase, null, { position: 'topright', collapsed: true }).addTo(mapa);
  L.control.scale({ imperial: false, position: 'bottomright' }).addTo(mapa);
  mapa.on('baselayerchange', e => {
    camadaBaseAtual = e.name;
    if (trocandoBase) return;
    // Guarda a escolha do usuário para o tema atual (claro ou escuro)
    try { localStorage.setItem(`mapa-${temaAtual()}`, e.name); } catch (err) { /* sem localStorage */ }
  });
  aplicarMapaDoTema();

  cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45, iconCreateFunction: iconeCluster });
  estado.marcadores = new Map();
  for (const aero of estado.aeroportos) {
    const marcador = L.marker([aero.latitude, aero.longitude], { icon: iconeAeroporto(aero), title: `${aero.codigo_oaci} – ${aero.nome}` })
      .bindPopup(() => gerarPopup(aero), { maxWidth: 340, minWidth: 280 })
      .addTo(cluster);
    estado.marcadores.set(aero, marcador);
  }
  mapa.addLayer(cluster);
  camadaSelecao = L.layerGroup().addTo(mapa);
  camadaAlcance = L.layerGroup().addTo(mapa);
  legendaAlcance = L.control({ position: 'bottomleft' });
  legendaAlcance.onAdd = () => {
    const div = L.DomUtil.create('div', 'legenda-alcance');
    div.hidden = true;
    return div;
  };
  legendaAlcance.addTo(mapa);
  const legendaPistas = L.control({ position: 'bottomleft' });
  legendaPistas.onAdd = () => {
    const div = L.DomUtil.create('div', 'legenda-alcance legenda-pistas');
    div.hidden = true;
    return div;
  };
  legendaPistas.addTo(mapa);
  mapa.fitBounds(cluster.getBounds(), { padding: [20, 20] });

  // Modo helicóptero: clique em qualquer lugar do mapa abre a opção de usar o ponto
  mapa.on('click', e => {
    if (estado.modo !== 'heli' || document.body.dataset.escopo === 'internacional') return;
    const p = criarPonto(e.latlng.lat, e.latlng.lng, 'mapa');
    L.popup({ maxWidth: 320, minWidth: 260 }).setLatLng(e.latlng).setContent(gerarPopupPonto(p, true)).openOn(mapa);
  });

  // Botões "Definir como origem/destino" dentro dos popups
  mapa.on('popupopen', e => {
    const el = e.popup.getElement();
    el.querySelectorAll('[data-definir]').forEach(botao => {
      botao.addEventListener('click', () => {
        const aero = estado.porCiad.get(botao.dataset.ciad);
        if (!aero) return;
        mapa.closePopup();
        definirLocal(botao.dataset.definir, aero);
        const rotulo = botao.dataset.definir === 'origem' ? 'Origem' : 'Destino';
        if (!estado.trajeto) showMessage(`${rotulo} definid${botao.dataset.definir === 'origem' ? 'a' : 'o'}: ${aero.codigo_oaci} – ${aero.nome}`, 'info');
      });
    });
    el.querySelectorAll('[data-definir-ponto]').forEach(botao => {
      botao.addEventListener('click', () => {
        const lado = botao.dataset.definirPonto;
        const p = criarPonto(parseFloat(botao.dataset.lat), parseFloat(botao.dataset.lon), 'mapa');
        mapa.closePopup();
        definirLocal(lado, p);
        const rotulo = lado === 'origem' ? 'Origem' : 'Destino';
        if (!estado.trajeto) showMessage(`${rotulo} definid${lado === 'origem' ? 'a' : 'o'} no mapa: ${rotuloCurto(p)}`, 'info');
      });
    });
  });
}

function atualizarMarcadoresSelecao() {
  camadaSelecao.clearLayers();
  for (const lado of LADOS) {
    const p = estado[lado];
    if (!p) continue;
    L.marker([p.latitude, p.longitude], { icon: iconeSelecao(lado), zIndexOffset: 1000, title: `${lado === 'origem' ? 'Origem' : 'Destino'}: ${p.nome}` })
      .bindPopup(() => (ehPonto(p) ? gerarPopupPonto(p, false) : gerarPopup(p)), { maxWidth: 340, minWidth: 260 })
      .addTo(camadaSelecao);
  }
}

/* --------------------------- Campos de seleção ------------------------- */

const PLACEHOLDER_MUNICIPIO = 'Digite ou selecione o município...';
const PLACEHOLDER_AEROPORTO = 'Digite nome, código OACI ou cidade...';

function criarChoices(id, placeholder) {
  return new Choices(document.getElementById(id), {
    allowHTML: false,
    searchEnabled: true,
    shouldSort: false,
    searchResultLimit: 30,
    itemSelectText: '',
    noResultsText: 'Nenhum resultado',
    noChoicesText: 'Sem opções',
    placeholder: true,
    placeholderValue: placeholder,
    searchPlaceholderValue: 'Buscar...',
    fuseOptions: { threshold: 0.3, ignoreLocation: true }
  });
}

function preencherChoices(instancia, opcoes, selecionado, placeholder) {
  const lista = [{ value: '', label: placeholder, placeholder: true, selected: !selecionado }]
    .concat(opcoes.map(o => ({ value: o.value, label: o.label, selected: o.value === selecionado })));
  instancia.clearStore();
  instancia.setChoices(lista, 'value', 'label', true);
}

function opcoesAeroportos(lista) {
  return lista.map(a => ({ value: a.ciad, label: rotuloAeroporto(a) }));
}

function mostrarAba(lado, aba) {
  document.querySelectorAll(`.abas[data-lado="${lado}"] button`).forEach(b => {
    const ativa = b.dataset.aba === aba;
    b.classList.toggle('ativa', ativa);
    b.setAttribute('aria-selected', ativa ? 'true' : 'false');
  });
  document.querySelectorAll(`.painel-aba[data-lado="${lado}"]`).forEach(p => {
    p.hidden = p.dataset.aba !== aba;
  });
}

// Atualiza campos, aba ativa e quadro de informação de um lado (origem ou destino)
function sincronizarCampos(lado) {
  const p = estado[lado];
  sincronizando = true;
  try {
    const aero = p && !ehPonto(p) ? p : null;
    const chave = aero ? chaveMunicipio(aero) : '';
    preencherChoices(seletores[`municipio-${lado}`], estado.municipios, chave, PLACEHOLDER_MUNICIPIO);
    const lista = aero ? estado.porMunicipio.get(chave) : estado.aeroportos;
    preencherChoices(seletores[`aeroporto-${lado}`], opcoesAeroportos(lista), aero ? aero.ciad : '', PLACEHOLDER_AEROPORTO);
  } finally {
    sincronizando = false;
  }

  if (ehPonto(p)) {
    mostrarAba(lado, p.entrada === 'coord' ? 'coord' : 'mapa');
    if (p.entrada === 'coord') {
      document.getElementById(`lat-${lado}`).value = formatarGMS(p.latitude, 'lat');
      document.getElementById(`lon-${lado}`).value = formatarGMS(p.longitude, 'lon');
    }
  } else if (p) {
    mostrarAba(lado, 'aeroporto');
  }

  const info = document.getElementById(`ponto-info-${lado}`);
  if (ehPonto(p)) {
    info.innerHTML = `
      <div><i class="fas fa-location-crosshairs"></i> <strong>${esc(coordenadasTexto(p))}</strong></div>
      <div class="sec">Decimal: ${esc(coordenadasDecimais(p))}</div>
      ${p.referencia ? `<div class="sec">Referência: ${esc(textoReferencia(p))}</div>` : ''}`;
    info.hidden = false;
  } else {
    info.innerHTML = '';
    info.hidden = true;
  }
}

function inicializarSeletores() {
  for (const lado of LADOS) {
    seletores[`municipio-${lado}`] = criarChoices(`municipio-${lado}`, PLACEHOLDER_MUNICIPIO);
    seletores[`aeroporto-${lado}`] = criarChoices(`aeroporto-${lado}`, PLACEHOLDER_AEROPORTO);
    sincronizarCampos(lado);

    document.getElementById(`municipio-${lado}`).addEventListener('change', () => {
      if (sincronizando) return;
      const chave = seletores[`municipio-${lado}`].getValue(true);
      const lista = chave ? (estado.porMunicipio.get(chave) || []) : estado.aeroportos;
      if (lista.length === 1 && chave) {
        definirLocal(lado, lista[0]);
        return;
      }
      estado[lado] = null;
      sincronizando = true;
      try {
        preencherChoices(seletores[`aeroporto-${lado}`], opcoesAeroportos(lista), '', PLACEHOLDER_AEROPORTO);
      } finally {
        sincronizando = false;
      }
      document.getElementById(`ponto-info-${lado}`).hidden = true;
      aoMudarSelecao();
      if (chave && lista.length > 1) {
        seletores[`aeroporto-${lado}`].showDropdown();
      }
    });

    document.getElementById(`aeroporto-${lado}`).addEventListener('change', () => {
      if (sincronizando) return;
      const ciad = seletores[`aeroporto-${lado}`].getValue(true);
      const aero = ciad ? estado.porCiad.get(ciad) : null;
      if (aero) {
        definirLocal(lado, aero);
        if (!estado.trajeto) mapa.panTo([aero.latitude, aero.longitude]);
      } else {
        estado[lado] = null;
        aoMudarSelecao();
      }
    });

    // Abas (modo helicóptero)
    document.querySelectorAll(`.abas[data-lado="${lado}"] button`).forEach(botao => {
      botao.addEventListener('click', () => mostrarAba(lado, botao.dataset.aba));
    });

    // Coordenadas digitadas
    const aplicar = () => aplicarCoordenadas(lado);
    document.getElementById(`aplicar-${lado}`).addEventListener('click', aplicar);
    [`lat-${lado}`, `lon-${lado}`].forEach(id => {
      document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') aplicar(); });
    });
  }
}

function aplicarCoordenadas(lado) {
  const lat = interpretarCoordenada(document.getElementById(`lat-${lado}`).value, 'lat');
  const lon = interpretarCoordenada(document.getElementById(`lon-${lado}`).value, 'lon');
  const msgFormato = 'Formato não reconhecido. Exemplos: -15,7939 ou 15°47\'38"S.';
  if (lat.erro) { showError(`Latitude: ${lat.erro === 'formato' || lat.erro === 'vazio' ? msgFormato : lat.erro}`); return; }
  if (lon.erro) { showError(`Longitude: ${lon.erro === 'formato' || lon.erro === 'vazio' ? msgFormato : lon.erro}`); return; }
  const p = criarPonto(lat.valor, lon.valor, 'coord');
  definirLocal(lado, p);
  if (!estado.trajeto) {
    mapa.setView([p.latitude, p.longitude], Math.max(mapa.getZoom(), 8));
    showMessage(`${lado === 'origem' ? 'Origem definida' : 'Destino definido'}: ${rotuloCurto(p)}`, 'info');
  }
}

function definirLocal(lado, local) {
  estado[lado] = local;
  sincronizarCampos(lado);
  aoMudarSelecao();
}

function inverterOrigemDestino() {
  [estado.origem, estado.destino] = [estado.destino, estado.origem];
  sincronizarCampos('origem');
  sincronizarCampos('destino');
  aoMudarSelecao();
}

/* ---------------------------- Modo e aeronave -------------------------- */

function aeronaveSelecionada() {
  const tipo = document.getElementById('aeronave').value;
  if (!tipo) return null;
  if (tipo === 'custom') {
    const vel = parseFloat(document.getElementById('velocidade-personalizada').value);
    if (estado.modo === 'heli') {
      const acr = parseFloat(document.getElementById('acrescimo-personalizado').value);
      const alc = parseFloat(document.getElementById('alcance-personalizado').value);
      return {
        personalizado: true,
        nome: `Helicóptero personalizado (${Number.isFinite(vel) ? vel.toLocaleString('pt-BR') : '?'} km/h)`,
        velCruzeiro: vel,
        acrescimoMin: Number.isFinite(acr) && acr >= 0 ? acr : HELI_ACRESCIMO_MIN,
        alcance: Number.isFinite(alc) && alc > 0 ? alc : null
      };
    }
    return { personalizado: true, nome: `Avião personalizado (${Number.isFinite(vel) ? vel.toLocaleString('pt-BR') : '?'} km/h)`, velCruzeiro: vel };
  }
  const base = estado.modo === 'heli' ? HELICOPTEROS[tipo] : AVIOES[tipo];
  if (!base) return null;
  return estado.modo === 'heli' ? { ...base, acrescimoMin: HELI_ACRESCIMO_MIN } : { ...base };
}

// Lista de parâmetros (rótulo, valor) usada na tela e no PDF
function listaParametros(a) {
  if (!a) return [];
  if (estado.modo === 'heli') {
    const linhas = [
      ['Velocidade de cruzeiro', Number.isFinite(a.velCruzeiro) ? `${a.velCruzeiro.toLocaleString('pt-BR')} km/h` : '—'],
      ['Acréscimo (partida, decolagem e pouso)', `${a.acrescimoMin.toLocaleString('pt-BR')} min`]
    ];
    if (a.alcance) {
      linhas.push(['Alcance de catálogo (sem reserva)', km(a.alcance)]);
      if (Number.isFinite(a.velCruzeiro)) {
        linhas.push([`Alcance com reserva de ${HELI_RESERVA_MIN} min`, km(Math.max(0, a.alcance - a.velCruzeiro * HELI_RESERVA_MIN / 60))]);
      }
    }
    if (a.autonomia) linhas.push(['Autonomia de catálogo', a.autonomia]);
    const raio = raioAvisoHeli(a);
    if (raio) linhas.push([`Raio de ${HELI_LIMITE_AVISO_MIN} min de voo`, km(raio)]);
    return linhas;
  }
  const fator = ['Fator de rota', `+${Math.round((AVIAO_FATOR_ROTA - 1) * 100)}% na distância`];
  if (a.personalizado) {
    return [['Velocidade de cruzeiro', Number.isFinite(a.velCruzeiro) ? `${a.velCruzeiro.toLocaleString('pt-BR')} km/h` : '—'],
      ['Subida e descida', 'não consideradas'], fator];
  }
  const n = v => v.toLocaleString('pt-BR');
  const min = (alt, razao) => `${Math.round(alt / razao)} min`;
  const pista = a.pista
    ? [['Pista mínima', `${n(Math.max(a.pista.decolagem, a.pista.pouso))} × ${n(a.pista.largura)} m`]]
    : [];
  return [
    ...pista,
    ['Altitude de cruzeiro', `${n(a.altitudeFt)} ft`],
    ['Subida', `${n(a.razaoSubidaFpm)} ft/min a ${n(a.velSubida)} km/h (~${min(a.altitudeFt, a.razaoSubidaFpm)})`],
    ['Cruzeiro', `${n(a.velCruzeiro)} km/h`],
    ['Descida', `${n(a.razaoDescidaFpm)} ft/min a ${n(a.velDescida)} km/h (~${min(a.altitudeFt, a.razaoDescidaFpm)})`],
    fator,
    ['Alcance de referência', km(a.alcance)]
  ];
}

function formulaTexto() {
  return estado.modo === 'heli'
    ? 'Tempo = acréscimo fixo + distância ÷ velocidade de cruzeiro.'
    : 'Tempo = subida + cruzeiro + descida, sobre a distância em linha reta acrescida do fator de rota. '
      + 'Em trechos curtos, sem cruzeiro, subida e descida são reduzidas proporcionalmente. Tempo em voo, sem táxi.';
}

function fonteParametros(a) {
  if (!a) return '';
  if (a.personalizado) return 'Parâmetros informados pelo usuário.';
  if (estado.modo === 'heli') {
    return `${a.fonte} Valores de catálogo (peso máximo, nível do mar, atmosfera padrão, sem vento, sem reserva). `
      + `Acréscimo de ${HELI_ACRESCIMO_MIN} min e reserva de ${HELI_RESERVA_MIN} min adotados por esta ferramenta.`;
  }
  return `${a.fonte} Fator de rota de ${Math.round((AVIAO_FATOR_ROTA - 1) * 100)}% adotado pela ferramenta. ${FONTE_ALCANCE_AVIOES}`;
}

function renderizarParametros() {
  const caixa = document.getElementById('parametros');
  const a = aeronaveSelecionada();
  atualizarCoresAeroportos();
  if (!a) { caixa.hidden = true; caixa.innerHTML = ''; return; }
  // Recolhido por padrão; lembra se o usuário deixou aberto
  const aberto = caixa.querySelector('details')?.open || false;
  caixa.innerHTML = `
    <details${aberto ? ' open' : ''}>
      <summary class="parametros-titulo"><i class="fas fa-sliders"></i> Parâmetros usados no cálculo</summary>
      <table>${listaParametros(a).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      <div class="formula">${esc(formulaTexto())}</div>
      <div class="fonte">${esc(fonteParametros(a))}</div>
      ${a.pista && estado.modo === 'aviao' ? `<div class="fonte">Pista mínima = o maior entre decolagem (${a.pista.decolagem.toLocaleString('pt-BR')} m) e pouso (${a.pista.pouso.toLocaleString('pt-BR')} m), mais a largura. ${esc(a.pista.fonte)}</div>` : ''}
    </details>`;
  caixa.hidden = false;
}

function opcoesAeronave() {
  const lista = estado.modo === 'heli' ? HELICOPTEROS : AVIOES;
  return Object.entries(lista).map(([valor, a]) => ({ valor, nome: a.nome }));
}

function preencherAeronaves() {
  const sel = document.getElementById('aeronave');
  sel.innerHTML = '';
  sel.add(new Option(estado.modo === 'heli' ? 'Selecione um helicóptero...' : 'Selecione uma aeronave...', ''));
  sel.options[0].disabled = true;
  opcoesAeronave().forEach(o => sel.add(new Option(o.nome, o.valor)));
  sel.add(new Option('Personalizado', 'custom'));
  sel.value = '';
  atualizarCamposPersonalizados();
}

function atualizarCamposPersonalizados() {
  const custom = document.getElementById('aeronave').value === 'custom';
  document.getElementById('custom-speed-input').style.display = custom ? 'block' : 'none';
  document.querySelectorAll('.so-heli-custom').forEach(el => {
    el.style.display = custom && estado.modo === 'heli' ? 'block' : 'none';
  });
  const vel = document.getElementById('velocidade-personalizada');
  vel.placeholder = estado.modo === 'heli' ? 'Ex.: 250' : 'Ex.: 800';
}

function definirModo(modo) {
  if (modo === estado.modo) return;
  estado.modo = modo;
  document.body.dataset.modo = modo;
  document.querySelectorAll('#seletor-modo button').forEach(b => {
    const ativo = b.dataset.modo === modo;
    b.classList.toggle('ativo', ativo);
    b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
  });

  // Aviões só operam entre aeródromos: pontos livres são descartados ao voltar para o modo avião
  for (const lado of LADOS) {
    if (modo === 'aviao' && ehPonto(estado[lado])) estado[lado] = null;
    mostrarAba(lado, 'aeroporto');
    sincronizarCampos(lado);
  }
  document.getElementById('titulo-icone').className = modo === 'heli' ? 'fas fa-helicopter' : 'fas fa-plane';
  document.getElementById('dica-texto').innerHTML = modo === 'heli'
    ? 'Para cada lado, escolha um <strong>aeródromo</strong>, <strong>clique em qualquer ponto do mapa</strong> ou <strong>digite as coordenadas</strong>.'
    : 'Preencha os campos abaixo <strong>ou</strong> clique num aeroporto no mapa e escolha <span class="tag tag-origem">Origem</span> ou <span class="tag tag-destino">Destino</span>.';
  preencherAeronaves();
  renderizarParametros();
  aoMudarSelecao();
}

// Volta a página ao estado inicial (mantém o modo escolhido)
function limparTudo() {
  estado.origem = null;
  estado.destino = null;
  document.getElementById('aeronave').value = '';
  ['velocidade-personalizada', 'acrescimo-personalizado', 'alcance-personalizado',
    'lat-origem', 'lon-origem', 'lat-destino', 'lon-destino'].forEach(id => { document.getElementById(id).value = ''; });
  atualizarCamposPersonalizados();
  for (const lado of LADOS) {
    mostrarAba(lado, 'aeroporto');
    sincronizarCampos(lado);
  }
  renderizarParametros();
  limparTrajeto();
  atualizarMarcadoresSelecao();
  atualizarCirculosAlcance();
  mapa.closePopup();
  mapa.fitBounds(cluster.getBounds(), { padding: [20, 20] });
  showMessage('Trajeto limpo. Selecione uma nova origem e destino.', 'info');
}

/* -------------------------------- Cálculo ------------------------------ */

function calcularDistancia(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Perfil de voo de avião sobre a distância em linha reta. Devolve horas e km por fase.
function perfilAviao(a, distanciaReta) {
  const dist = distanciaReta * AVIAO_FATOR_ROTA;
  if (a.personalizado) {
    const t = dist / a.velCruzeiro;
    return { distanciaVoo: dist, subida: { km: 0, h: 0 }, cruzeiro: { km: dist, h: t }, descida: { km: 0, h: 0 }, total: t };
  }
  let tSub = a.altitudeFt / a.razaoSubidaFpm / 60;
  let tDes = a.altitudeFt / a.razaoDescidaFpm / 60;
  let dSub = a.velSubida * tSub;
  let dDes = a.velDescida * tDes;
  let dCru = dist - dSub - dDes;
  if (dCru <= 0) {
    // Trecho curto: não atinge a altitude de cruzeiro; subida e descida proporcionais
    const p = dist / (dSub + dDes);
    dSub *= p; dDes *= p; tSub *= p; tDes *= p; dCru = 0;
  }
  const tCru = dCru / a.velCruzeiro;
  return {
    distanciaVoo: dist,
    subida: { km: dSub, h: tSub }, cruzeiro: { km: dCru, h: tCru }, descida: { km: dDes, h: tDes },
    total: tSub + tCru + tDes
  };
}

function calcularTempo(a, distancia) {
  if (estado.modo === 'heli') {
    return a.acrescimoMin / 60 + distancia / a.velCruzeiro;
  }
  return perfilAviao(a, distancia).total;
}

// Avisos de alcance (só helicópteros): devolve [{nivel, texto}]
function avisosAlcance(a, distancia) {
  if (estado.modo !== 'heli' || !a.alcance || !Number.isFinite(a.velCruzeiro)) return [];
  const alcanceUtil = Math.max(1, a.alcance - a.velCruzeiro * HELI_RESERVA_MIN / 60);
  if (distancia <= alcanceUtil) return [];
  const paradas = Math.ceil(distancia / alcanceUtil) - 1;
  if (distancia > a.alcance) {
    return [{
      nivel: 'alerta',
      texto: `Trecho acima do alcance de catálogo (${km(a.alcance)}). Prever reabastecimento: ao menos ${paradas} parada(s), `
        + `considerando ${km(alcanceUtil)} por perna com reserva de ${HELI_RESERVA_MIN} min. O tempo de solo das paradas não está incluído.`
    }];
  }
  return [{
    nivel: 'atencao',
    texto: `Trecho acima do alcance com reserva de ${HELI_RESERVA_MIN} min (${km(alcanceUtil)}). `
      + 'Avaliar a necessidade de reabastecimento.'
  }];
}

// Retorna mensagem de erro (string) ou null se tudo estiver pronto para calcular
function validarEntrada() {
  const a = aeronaveSelecionada();
  if (!a) return estado.modo === 'heli' ? 'Selecione o helicóptero.' : 'Selecione a aeronave.';
  if (a.personalizado && (!Number.isFinite(a.velCruzeiro) || a.velCruzeiro <= 0)) {
    return 'Informe uma velocidade de cruzeiro válida.';
  }
  const comoEscolher = estado.modo === 'heli'
    ? '(aeródromo, ponto no mapa ou coordenadas)'
    : '(nos campos ou clicando no mapa)';
  if (!estado.origem) return `Defina a origem ${comoEscolher}.`;
  if (!estado.destino) return `Defina o destino ${comoEscolher}.`;
  if (idLocal(estado.origem) === idLocal(estado.destino)) return 'Origem e destino são o mesmo local.';
  return null;
}

function limparTrajeto() {
  estado.trajeto = null;
  if (linhaVoo) { mapa.removeLayer(linhaVoo); linhaVoo = null; }
  document.getElementById('resultado').style.display = 'none';
  document.getElementById('exportar-pdf').disabled = true;
}

// Chamado sempre que origem, destino ou aeronave mudam: recalcula sozinho se possível
/* --------------------------- Círculos de alcance ------------------------ */

// Pontos de um círculo geodésico (correto também para raios de milhares de km).
// As longitudes são "desdobradas" para a linha não saltar ao cruzar o antimeridiano.
function circuloGeodesico(lat, lon, raioKm, n = 240) {
  const R = 6371;
  const d = raioKm / R;
  const la1 = lat * Math.PI / 180;
  const lo1 = lon * Math.PI / 180;
  const pontos = [];
  let lonAnterior = null;
  for (let i = 0; i <= n; i++) {
    const brg = (2 * Math.PI * i) / n;
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(brg));
    const lo2 = lo1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
    let lonGraus = lo2 * 180 / Math.PI;
    if (lonAnterior !== null) {
      while (lonGraus - lonAnterior > 180) lonGraus -= 360;
      while (lonGraus - lonAnterior < -180) lonGraus += 360;
    }
    lonAnterior = lonGraus;
    pontos.push([la2 * 180 / Math.PI, lonGraus]);
  }
  return pontos;
}

// Qual polo fica dentro do alcance: 'S', 'N', 'ambos' ou null.
// Com os dois polos dentro, a borda é um laço em volta do ponto oposto do globo, e o que fica
// FORA do alcance é só o interior desse laço.
function poloDentroDoAlcance(lat, raioKm) {
  const kmPorGrau = Math.PI * 6371 / 180;
  const sul = (90 + lat) * kmPorGrau < raioKm;
  const norte = (90 - lat) * kmPorGrau < raioKm;
  if (sul && norte) return 'ambos';
  if (sul) return 'S';
  if (norte) return 'N';
  return null;
}

// Raio (km) correspondente a 30 min de voo de helicóptero, já descontado o acréscimo fixo
function raioAvisoHeli(a) {
  if (!a || !Number.isFinite(a.velCruzeiro) || a.velCruzeiro <= 0) return null;
  const minutosCruzeiro = HELI_LIMITE_AVISO_MIN - a.acrescimoMin;
  return minutosCruzeiro > 0 ? a.velCruzeiro * minutosCruzeiro / 60 : null;
}

// Círculo vermelho: alcance da aeronave a partir da origem.
// Círculo amarelo (só helicóptero): até onde se chega em 30 min de voo.
function atualizarCirculosAlcance() {
  if (!camadaAlcance) return;
  camadaAlcance.clearLayers();
  const caixa = legendaAlcance && legendaAlcance.getContainer();
  const a = aeronaveSelecionada();
  const origem = estado.origem;
  const itens = [];
  if (a && origem) {
    // Contorno escuro por baixo para a linha aparecer em qualquer mapa base.
    // A linha é repetida nas cópias do mapa à esquerda e à direita (±360°), para não "acabar" nas bordas.
    // Com sombrearFora, a área que a aeronave NÃO alcança fica avermelhada:
    //   - círculo normal: tudo fora do círculo (retângulo do mundo com o círculo "furado");
    //   - alcance que engloba um polo: a borda atravessa o mundo; avermelha do lado do outro polo;
    //   - alcance que engloba os dois polos: a borda é um laço do outro lado do globo; avermelha o interior dele.
    const LAT_MAX = 85;   // limite da projeção do mapa (~85°)
    const desenhar = (centro, raioKm, cor, texto, sombrearFora = false) => {
      const pontos = circuloGeodesico(centro.latitude, centro.longitude, raioKm);
      const polo = poloDentroDoAlcance(centro.latitude, raioKm);
      const rotulo = texto + (polo === 'ambos'
        ? ' (alcança quase todo o globo: fora do alcance só o interior do laço)'
        : polo ? ` (inclui o Polo ${polo === 'S' ? 'Sul' : 'Norte'})` : '');
      const estiloFora = { stroke: false, fillColor: cor, fillOpacity: OPACIDADE_FORA_ALCANCE, interactive: false };
      let linhas;
      if (polo && polo !== 'ambos') {
        // Junta as 3 cópias numa linha contínua
        const continua = [-360, 0, 360].flatMap((d, k) =>
          pontos.slice(k ? 1 : 0).map(([la, lo]) => [la, lo + d]));
        if (sombrearFora) {
          const latOposto = polo === 'S' ? LAT_MAX : -LAT_MAX;   // lado do polo que NÃO é alcançado
          L.polygon([...continua, [latOposto, continua[continua.length - 1][1]], [latOposto, continua[0][1]]], estiloFora)
            .addTo(camadaAlcance);
        }
        linhas = [continua];
      } else {
        linhas = [-360, 0, 360].map(d => pontos.map(([la, lo]) => [la, lo + d]));
        if (sombrearFora && polo === 'ambos') {
          linhas.forEach(p => L.polygon(p, estiloFora).addTo(camadaAlcance));
        } else if (sombrearFora) {
          const mundo = [[-LAT_MAX, -540], [LAT_MAX, -540], [LAT_MAX, 540], [-LAT_MAX, 540]];
          L.polygon([mundo, ...linhas], estiloFora).addTo(camadaAlcance);
        }
      }
      for (const p of linhas) {
        L.polyline(p, { color: '#000', weight: 6, opacity: 0.35 * OPACIDADE_CIRCULOS, interactive: false }).addTo(camadaAlcance);
        L.polyline(p, { color: cor, weight: 3.5, opacity: OPACIDADE_CIRCULOS, dashArray: '10 6' })
          .bindTooltip(rotulo, { sticky: true })
          .addTo(camadaAlcance);
      }
    };

    if (a.alcance) {
      desenhar(origem, a.alcance, '#e00000', `Alcance: ${km(a.alcance)}`, true);
      itens.push(`<div><span class="leg-linha leg-vermelha" style="opacity:${OPACIDADE_CIRCULOS}"></span> Alcance: ${km(a.alcance)}</div>`);
      if (OPACIDADE_FORA_ALCANCE > 0) {
        itens.push(`<div><span class="leg-area" style="opacity:${Math.min(1, OPACIDADE_FORA_ALCANCE * 3)}"></span> Fora do alcance</div>`);
      }
      if (poloDentroDoAlcance(origem.latitude, a.alcance) === 'ambos') {
        itens.push('<div class="leg-nota">Alcança quase todo o globo; fora do alcance só o interior do laço.</div>');
      }
    }
    if (estado.modo === 'heli') {
      const raio = raioAvisoHeli(a);
      if (raio) {
        desenhar(origem, raio, '#ffd400', `${HELI_LIMITE_AVISO_MIN} min de voo: ${km(raio)}`);
        itens.push(`<div><span class="leg-linha leg-amarela" style="opacity:${OPACIDADE_CIRCULOS}"></span> ${HELI_LIMITE_AVISO_MIN} min de voo: ${km(raio)}</div>`);
      }
    }
  }
  if (caixa) {
    caixa.innerHTML = itens.length ? `<div class="leg-titulo">A partir da origem</div>${itens.join('')}` : '';
    caixa.hidden = !itens.length;
  }
}

function aoMudarSelecao() {
  atualizarMarcadoresSelecao();
  renderizarParametros();
  atualizarCirculosAlcance();
  if (validarEntrada() === null) {
    calcularTrajeto();
  } else {
    limparTrajeto();
  }
}

function calcularTrajeto() {
  const erro = validarEntrada();
  if (erro) {
    limparTrajeto();
    showError(erro);
    return;
  }

  const a = aeronaveSelecionada();
  const { origem, destino } = estado;
  const distancia = calcularDistancia(origem.latitude, origem.longitude, destino.latitude, destino.longitude);
  const tempo = calcularTempo(a, distancia);
  const perfil = estado.modo === 'aviao' ? perfilAviao(a, distancia) : null;
  const avisos = avisosAlcance(a, distancia);
  if (estado.modo === 'heli' && tempo > HELI_LIMITE_AVISO_MIN / 60) {
    avisos.push({
      nivel: 'atencao',
      texto: `Trajeto acima de ${HELI_LIMITE_AVISO_MIN} minutos de voo (${formatarTempo(tempo)}).`
    });
  }
  [origem, destino].filter(p => !ehPonto(p) && p.situacao === 'Interditado')
    .forEach(p => avisos.push({ nivel: 'alerta', texto: `${p.codigo_oaci} consta como interditado na ANAC.` }));

  estado.trajeto = {
    modo: estado.modo, aeronave: a.nome, parametros: listaParametros(a), fonte: fonteParametros(a),
    origem, destino, distancia, tempo, avisos, perfil
  };

  if (linhaVoo) mapa.removeLayer(linhaVoo);
  linhaVoo = L.polyline([[origem.latitude, origem.longitude], [destino.latitude, destino.longitude]],
    { color: COR_ROTA, weight: 4, opacity: 0.9, dashArray: '10 6' }).addTo(mapa);
  linhaVoo.bindPopup(
    `<strong>${esc(a.nome)}</strong><br>
     <strong>Distância:</strong> ${km(distancia)}<br>
     <strong>Tempo estimado:</strong> ${formatarTempo(tempo)}<br>
     <em style="font-size:11px">${esc(AVISO_OFICIAL)}</em>`);
  mapa.fitBounds(linhaVoo.getBounds(), { padding: [60, 60], maxZoom: 11 });

  const resultado = document.getElementById('resultado');
  resultado.innerHTML = `
    <div class="linha"><span>Trecho</span><span class="valor">${esc(rotuloCurto(origem))} → ${esc(rotuloCurto(destino))}</span></div>
    <div class="linha"><span>Aeronave</span><span class="valor">${esc(a.nome)}</span></div>
    <div class="linha"><span>Distância${perfil ? ' (linha reta)' : ''}</span><span class="valor">${km(distancia)}</span></div>
    ${perfil ? `<div class="linha"><span>Distância com fator de rota</span><span class="valor">${km(perfil.distanciaVoo)}</span></div>` : ''}
    <div class="linha"><span>Tempo estimado</span><span class="valor">${formatarTempo(tempo)}</span></div>
    ${perfil && !a.personalizado ? `<div class="perfil-fases">Subida ${Math.round(perfil.subida.h * 60)} min · Cruzeiro ${Math.round(perfil.cruzeiro.h * 60)} min · Descida ${Math.round(perfil.descida.h * 60)} min</div>` : ''}
    ${avisos.map(av => `<div class="aviso-trecho ${av.nivel}"><i class="fas fa-triangle-exclamation"></i> ${esc(av.texto)}</div>`).join('')}
    <div class="aviso-resultado"><i class="fas fa-circle-info"></i> ${esc(AVISO_OFICIAL)}</div>`;
  resultado.style.display = 'block';
  document.getElementById('exportar-pdf').disabled = false;
}

/* ------------------------------ Exportar PDF --------------------------- */


// Projeção Web Mercator (pixels no "mundo" de um nível de zoom)
function projetar(lat, lon, zoom) {
  const escala = 256 * 2 ** zoom;
  const sen = Math.sin(lat * Math.PI / 180);
  return {
    x: (lon + 180) / 360 * escala,
    y: (0.5 - Math.log((1 + sen) / (1 - sen)) / (4 * Math.PI)) * escala
  };
}

function carregarImagem(url, tempoLimite = 10000) {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), tempoLimite);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = url;
  });
}

// Desenha o mapa (tiles OSM + rota + marcadores) num canvas, independente da tela
async function renderizarMapa(origem, destino, largura, altura) {
  const margem = 0.18; // folga ao redor do trajeto
  let zoom = 3;
  for (let z = 15; z >= 3; z--) {
    const a = projetar(origem.latitude, origem.longitude, z);
    const b = projetar(destino.latitude, destino.longitude, z);
    if (Math.abs(a.x - b.x) <= largura * (1 - 2 * margem) && Math.abs(a.y - b.y) <= altura * (1 - 2 * margem)) {
      zoom = z;
      break;
    }
  }

  const pO = projetar(origem.latitude, origem.longitude, zoom);
  const pD = projetar(destino.latitude, destino.longitude, zoom);
  const x0 = (pO.x + pD.x) / 2 - largura / 2;
  const y0 = (pO.y + pD.y) / 2 - altura / 2;
  const nTiles = 2 ** zoom;

  const canvas = document.createElement('canvas');
  canvas.width = largura;
  canvas.height = altura;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e5e3df';
  ctx.fillRect(0, 0, largura, altura);

  const tarefas = [];
  for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + largura) / 256); tx++) {
    for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + altura) / 256); ty++) {
      if (ty < 0 || ty >= nTiles) continue;
      const txNorm = ((tx % nTiles) + nTiles) % nTiles;
      const url = TILE_URL.replace('{z}', zoom).replace('{x}', txNorm).replace('{y}', ty);
      tarefas.push(carregarImagem(url).then(img => ({ img, dx: tx * 256 - x0, dy: ty * 256 - y0 })));
    }
  }
  const tiles = await Promise.all(tarefas);
  const faltando = tiles.filter(t => !t.img).length;
  tiles.forEach(t => { if (t.img) ctx.drawImage(t.img, Math.round(t.dx), Math.round(t.dy)); });

  // Rota
  const o = { x: pO.x - x0, y: pO.y - y0 };
  const d = { x: pD.x - x0, y: pD.y - y0 };
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(d.x, d.y); ctx.stroke();
  ctx.strokeStyle = COR_ROTA;
  ctx.lineWidth = 6;
  ctx.setLineDash([22, 12]);
  ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(d.x, d.y); ctx.stroke();
  ctx.setLineDash([]);

  // Marcadores com rótulos
  const desenharPonto = (p, cor, texto) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 13, 0, 2 * Math.PI);
    ctx.fillStyle = cor; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();

    ctx.font = 'bold 26px Arial, sans-serif';
    const w = ctx.measureText(texto).width + 16;
    let lx = p.x + 20;
    if (lx + w > largura - 4) lx = p.x - 20 - w;
    const ly = Math.min(Math.max(p.y - 18, 4), altura - 40);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillRect(lx, ly, w, 36);
    ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.strokeRect(lx, ly, w, 36);
    ctx.fillStyle = cor; ctx.textBaseline = 'middle';
    ctx.fillText(texto, lx + 8, ly + 19);
  };
  desenharPonto(o, COR_ORIGEM, `${ehPonto(origem) ? 'Origem' : `${origem.codigo_oaci} (origem)`}`);
  desenharPonto(d, COR_DESTINO, `${ehPonto(destino) ? 'Destino' : `${destino.codigo_oaci} (destino)`}`);

  // Atribuição obrigatória do OpenStreetMap
  const credito = '© OpenStreetMap contributors';
  ctx.font = '18px Arial, sans-serif';
  const cw = ctx.measureText(credito).width + 12;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(largura - cw, altura - 26, cw, 26);
  ctx.fillStyle = '#333'; ctx.textBaseline = 'middle';
  ctx.fillText(credito, largura - cw + 6, altura - 13);

  return { canvas, faltando, total: tiles.length };
}


async function exportarPDF() {
  if (!estado.trajeto) {
    showError('Calcule o trajeto antes de exportar o PDF.');
    return;
  }
  if (!window.jspdf) {
    showError('A biblioteca de PDF não carregou. Verifique a conexão e recarregue a página.');
    return;
  }

  showLoading('Gerando PDF...');
  try {
    const { modo, aeronave, parametros, fonte, origem, destino, distancia, tempo, avisos, perfil } = estado.trajeto;
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = pdf.internal.pageSize.getWidth();   // 297
    const H = pdf.internal.pageSize.getHeight();  // 210

    // Cabeçalho
    pdf.setFillColor(0, 64, 128);
    pdf.rect(0, 0, W, 18, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(15);
    pdf.text(`Estimativa de Tempo de Voo – ${modo === 'heli' ? 'Helicóptero' : 'Avião'}`, 10, 11.5);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    const agora = new Date();
    pdf.text(`Gerado em ${agora.toLocaleDateString('pt-BR')} às ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`,
      W - 10, 11.5, { align: 'right' });

    // Faixa de aviso
    pdf.setFillColor(255, 243, 205);
    pdf.rect(0, 18, W, 7, 'F');
    pdf.setTextColor(133, 77, 14);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text(`ATENÇÃO: ${AVISO_OFICIAL.toUpperCase()}`, W / 2, 22.6, { align: 'center' });

    // Painel de dados (coluna esquerda)
    const xE = 10, larguraE = 80;
    let y = 32;
    const bloco = (titulo, linhas, cor = [0, 64, 128]) => {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      pdf.setTextColor(...cor);
      pdf.text(titulo.toUpperCase(), xE, y);
      y += 4.5;
      pdf.setTextColor(33, 37, 41);
      linhas.forEach(([texto, negrito, tamanho]) => {
        if (!texto) return;
        pdf.setFont('helvetica', negrito ? 'bold' : 'normal');
        pdf.setFontSize(tamanho || 9.5);
        const partes = pdf.splitTextToSize(String(texto), larguraE);
        pdf.text(partes, xE, y);
        y += partes.length * ((tamanho || 9.5) * 0.42) + 0.8;
      });
      y += 3;
    };

    const descrever = p => (ehPonto(p)
      ? [
        [p.nome, true, 10.5],
        [coordenadasTexto(p), false, 9],
        [`Decimal: ${coordenadasDecimais(p)}`, false, 8.5],
        [p.referencia ? `Referência: ${textoReferencia(p)}` : '', false, 8.5]
      ]
      : [
        [`${p.codigo_oaci} – ${p.nome}`, true, 10.5],
        [`${p.municipio}/${p.uf_sigla}`],
        [coordenadasTexto(p), false, 8.5],
        [p.situacao === 'Interditado' ? 'Situação: INTERDITADO' : '', true, 8.5]
      ]);

    bloco('Aeronave', [[aeronave, true, 10.5]]);
    bloco('Origem', descrever(origem), [26, 127, 55]);
    bloco('Destino', descrever(destino), [198, 40, 40]);

    // Destaques
    pdf.setDrawColor(206, 212, 218);
    pdf.setFillColor(244, 244, 244);
    pdf.roundedRect(xE, y - 2, larguraE, 22, 2, 2, 'FD');
    pdf.setTextColor(92, 99, 106);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.text(perfil ? 'Distância (linha reta)' : 'Distância', xE + 4, y + 4);
    pdf.text('Tempo estimado', xE + larguraE / 2 + 2, y + 4);
    pdf.setTextColor(33, 37, 41);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(15);
    pdf.text(km(distancia), xE + 4, y + 13);
    pdf.text(formatarTempo(tempo), xE + larguraE / 2 + 2, y + 13);
    y += 26;

    // Perfil de voo (aviões)
    if (perfil) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(33, 37, 41);
      const fases = perfil.subida.h > 0
        ? ` | Subida ${Math.round(perfil.subida.h * 60)} min, cruzeiro ${Math.round(perfil.cruzeiro.h * 60)} min, descida ${Math.round(perfil.descida.h * 60)} min`
        : '';
      const linhas = pdf.splitTextToSize(`Distância com fator de rota: ${km(perfil.distanciaVoo)}${fases}`, larguraE);
      pdf.text(linhas, xE, y);
      y += linhas.length * 3.6 + 2;
    }

    // Avisos do trecho
    avisos.forEach(av => {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      pdf.setTextColor(av.nivel === 'alerta' ? 176 : 133, av.nivel === 'alerta' ? 0 : 77, av.nivel === 'alerta' ? 32 : 14);
      const partes = pdf.splitTextToSize(`! ${av.texto}`, larguraE);
      pdf.text(partes, xE, y);
      y += partes.length * 3.6 + 2;
    });

    // Parâmetros
    y += 1;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(0, 64, 128);
    pdf.text('PARÂMETROS DO CÁLCULO', xE, y);
    y += 4.5;
    pdf.setFontSize(8.5);
    parametros.forEach(([k, v]) => {
      pdf.setFont('helvetica', 'normal');
      pdf.setTextColor(92, 99, 106);
      pdf.text(k, xE, y);
      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(33, 37, 41);
      pdf.text(String(v), xE + larguraE, y, { align: 'right' });
      y += 4;
    });
    y += 1.5;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(92, 99, 106);
    const nota = `${formulaTexto()} Distância em linha reta calculada pela fórmula de haversine. ${fonte}`;
    pdf.text(pdf.splitTextToSize(nota, larguraE), xE, y);

    // Mapa (coluna direita)
    const xM = 96, yM = 30, wM = W - xM - 10, hM = H - yM - 16;
    const pxPorMm = 8; // ~200 dpi
    let infoMapa = null;
    try {
      infoMapa = await renderizarMapa(origem, destino, Math.round(wM * pxPorMm), Math.round(hM * pxPorMm));
      pdf.addImage(infoMapa.canvas.toDataURL('image/jpeg', 0.9), 'JPEG', xM, yM, wM, hM);
    } catch (e) {
      console.error(e);
      infoMapa = null;
      pdf.setFillColor(240, 240, 240);
      pdf.rect(xM, yM, wM, hM, 'F');
      pdf.setTextColor(120, 120, 120);
      pdf.setFontSize(11);
      pdf.text('Não foi possível gerar a imagem do mapa.', xM + wM / 2, yM + hM / 2, { align: 'center' });
    }
    pdf.setDrawColor(150, 150, 150);
    pdf.rect(xM, yM, wM, hM);

    // Rodapé
    pdf.setFontSize(7.5);
    pdf.setTextColor(92, 99, 106);
    pdf.setFont('helvetica', 'normal');
    const rodape = 'Elaborado pelo Gabinete Pessoal do Presidente da República (GPPR). '
      + `Fonte: ANAC – Dados cadastrais de aeródromos públicos${estado.dataAtualizacao ? ` (dados de ${estado.dataAtualizacao})` : ''}. `
      + `Mapa: © OpenStreetMap contributors. ${AVISO_OFICIAL}`;
    const linhasRodape = pdf.splitTextToSize(rodape, W - 20);
    pdf.text(linhasRodape, 10, H - 9.5 + (linhasRodape.length > 1 ? 0 : 2.5));

    pdf.save(`plano_voo_${codigoArquivo(origem)}_${codigoArquivo(destino)}.pdf`);

    if (!infoMapa) {
      showError('PDF gerado, mas sem a imagem do mapa (falha ao baixar o mapa de fundo).');
    } else if (infoMapa.faltando > 0) {
      showMessage(`PDF gerado. Atenção: ${infoMapa.faltando} de ${infoMapa.total} partes do mapa de fundo não carregaram.`, 'info');
    } else {
      showMessage('PDF gerado com sucesso!', 'success');
    }
  } catch (erro) {
    showError(`Erro ao gerar o PDF: ${erro.message}`);
  } finally {
    hideLoading();
  }
}

/* ------------------------------ Inicialização -------------------------- */

function temaAtual() {
  return document.body.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

// Usa o mapa base escolhido para o tema (ou o padrão: OpenStreetMap no claro, Escuro no escuro)
function aplicarMapaDoTema() {
  if (!mapa) return;
  let nome = MAPA_PADRAO_TEMA[temaAtual()];
  try { nome = localStorage.getItem(`mapa-${temaAtual()}`) || nome; } catch (e) { /* sem localStorage */ }
  if (!camadasBase[nome]) nome = MAPA_PADRAO_TEMA[temaAtual()];
  if (nome === camadaBaseAtual) return;
  trocandoBase = true;
  try {
    Object.values(camadasBase).forEach(c => { if (mapa.hasLayer(c)) mapa.removeLayer(c); });
    camadasBase[nome].addTo(mapa);          // dispara baselayerchange e atualiza o seletor
    camadaBaseAtual = nome;
  } finally {
    trocandoBase = false;
  }
}

function aplicarTema(tema) {
  const icone = document.querySelector('#theme-toggle i');
  if (tema === 'dark') {
    document.body.setAttribute('data-theme', 'dark');
    icone.classList.replace('fa-moon', 'fa-sun');
  } else {
    document.body.removeAttribute('data-theme');
    icone.classList.replace('fa-sun', 'fa-moon');
  }
  aplicarMapaDoTema();
}

document.addEventListener('DOMContentLoaded', () => {
  try { aplicarTema(localStorage.getItem('tema')); } catch (e) { /* sem localStorage */ }
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const novo = document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    aplicarTema(novo);
    try { localStorage.setItem('tema', novo); } catch (e) { /* ignora */ }
  });

  document.body.dataset.modo = estado.modo;
  document.querySelectorAll('#seletor-modo button').forEach(b => {
    b.addEventListener('click', () => definirModo(b.dataset.modo));
  });
  preencherAeronaves();

  document.getElementById('aeronave').addEventListener('change', () => {
    atualizarCamposPersonalizados();
    aoMudarSelecao();
  });
  ['velocidade-personalizada', 'acrescimo-personalizado', 'alcance-personalizado'].forEach(id => {
    document.getElementById(id).addEventListener('input', aoMudarSelecao);
  });
  document.getElementById('calcular').addEventListener('click', () => {
    calcularTrajeto();
    // No celular o mapa fica abaixo do formulário: rola até ele para mostrar a rota
    if (estado.trajeto && window.matchMedia('(max-width: 767px)').matches) {
      document.getElementById('map').scrollIntoView({ block: 'start' });
    }
  });
  document.getElementById('inverter').addEventListener('click', inverterOrigemDestino);
  document.getElementById('exportar-pdf').addEventListener('click', exportarPDF);
  document.getElementById('limpar').addEventListener('click', limparTudo);

  carregarDadosAeroportos();
});
