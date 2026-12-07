'use strict';

/* =========================================================================
   Estimativa de Tempo de Voo
   - Dados: Aeródromos públicos (ANAC), atualizados mensalmente via GitHub Actions
   - Seleção de origem/destino pelos campos OU clicando no aeroporto no mapa
   - Exportação do trajeto calculado em PDF (mapa + dados)
   ========================================================================= */

const AERONAVES = {
  vc1: { nome: 'VC-1 (Airbus A319)', subidaDescida: 314, velSubidaDescida: 537, velCruzeiro: 833 },
  vc2: { nome: 'VC-2 (Embraer E-190)', subidaDescida: 268, velSubidaDescida: 537, velCruzeiro: 852 },
  kc30: { nome: 'KC-30 (Airbus A330)', subidaDescida: 362, velSubidaDescida: 546, velCruzeiro: 870 }
};

const SIGLAS_UF = {
  'Acre': 'AC', 'Alagoas': 'AL', 'Amapá': 'AP', 'Amazonas': 'AM', 'Bahia': 'BA', 'Ceará': 'CE',
  'Distrito Federal': 'DF', 'Espírito Santo': 'ES', 'Goiás': 'GO', 'Maranhão': 'MA',
  'Mato Grosso': 'MT', 'Mato Grosso do Sul': 'MS', 'Minas Gerais': 'MG', 'Pará': 'PA',
  'Paraíba': 'PB', 'Paraná': 'PR', 'Pernambuco': 'PE', 'Piauí': 'PI', 'Rio de Janeiro': 'RJ',
  'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS', 'Rondônia': 'RO', 'Roraima': 'RR',
  'Santa Catarina': 'SC', 'São Paulo': 'SP', 'Sergipe': 'SE', 'Tocantins': 'TO'
};

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const COR_ROTA = '#d9480f';
const COR_ORIGEM = '#1a7f37';
const COR_DESTINO = '#c62828';

const estado = {
  aeroportos: [],
  porCiad: new Map(),
  porMunicipio: new Map(),   // chave "MUNICÍPIO|UF" -> [aeroportos]
  municipios: [],            // [{value, label}]
  dataAtualizacao: null,     // texto dd/mm/aaaa
  pistas: {},                // CIAD -> [pistas] (cadastro ANAC de mai/2025)
  origem: null,
  destino: null,
  trajeto: null
};

let mapa, cluster, camadaSelecao, linhaVoo;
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

async function carregarDadosAeroportos() {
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
    try {
      const rp = await fetch('pistas_2025.json');
      if (rp.ok) estado.pistas = (await rp.json()).pistas || {};
    } catch (e) { /* sem dados de pista: o popup apenas omite a seção */ }
    document.getElementById('data-atualizacao').innerHTML =
      `<i class="fas fa-calendar-alt"></i> Dados atualizados em: ${esc(estado.dataAtualizacao || 'não disponível')}`;

    inicializarMapa();
    inicializarSeletores();
  } catch (erro) {
    showError(erro.message);
  } finally {
    hideLoading();
  }
}

/* --------------------------------- Mapa -------------------------------- */

function iconeAeroporto(aero) {
  const classe = aero.situacao === 'Interditado' ? 'marcador-aero interditado' : 'marcador-aero';
  return L.divIcon({ className: '', html: `<div class="${classe}"></div>`, iconSize: [14, 14], iconAnchor: [7, 7], popupAnchor: [0, -6] });
}

function iconeSelecao(tipo) {
  const icone = tipo === 'origem' ? 'fa-plane-departure' : 'fa-plane-arrival';
  return L.divIcon({
    className: '',
    html: `<div class="marcador-selecao ${tipo}"><i class="fas ${icone}"></i></div>`,
    iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14]
  });
}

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

  const pistas = (estado.pistas && estado.pistas[aero.ciad]) || [];
  const tabelaPistas = pistas.length
    ? `<table class="tabela-pistas">
         <thead><tr><th>Pista</th><th>Compr.</th><th>Larg.</th><th>Piso</th></tr></thead>
         <tbody>${pistas.map(p => `
           <tr>
             <td><strong>${esc(p.designacao || '–')}</strong></td>
             <td>${p.comprimento ? `${numeroBR(p.comprimento)} m` : '–'}</td>
             <td>${p.largura ? `${numeroBR(p.largura)} m` : '–'}</td>
             <td>${esc(p.superficie || '–')}</td>
           </tr>
           ${p.resistencia ? `<tr class="resist"><td colspan="4">Resistência: ${esc(p.resistencia.replace(/\s+/g, ' '))}</td></tr>` : ''}`).join('')}
         </tbody>
       </table>
       <div class="nota">Dados de pista do cadastro ANAC de mai/2025; o arquivo atual da ANAC não traz mais essas informações.</div>`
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

function inicializarMapa() {
  mapa = L.map('map', { zoomControl: true }).setView([-15.78, -47.93], 4);
  L.tileLayer(TILE_URL, {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(mapa);

  cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 });
  for (const aero of estado.aeroportos) {
    L.marker([aero.latitude, aero.longitude], { icon: iconeAeroporto(aero), title: `${aero.codigo_oaci} – ${aero.nome}` })
      .bindPopup(() => gerarPopup(aero), { maxWidth: 340, minWidth: 280 })
      .addTo(cluster);
  }
  mapa.addLayer(cluster);
  camadaSelecao = L.layerGroup().addTo(mapa);
  mapa.fitBounds(cluster.getBounds(), { padding: [20, 20] });

  // Botões "Definir como origem/destino" dentro dos popups
  mapa.on('popupopen', e => {
    e.popup.getElement().querySelectorAll('[data-definir]').forEach(botao => {
      botao.addEventListener('click', () => {
        const aero = estado.porCiad.get(botao.dataset.ciad);
        if (!aero) return;
        mapa.closePopup();
        definirPonto(botao.dataset.definir, aero);
        const rotulo = botao.dataset.definir === 'origem' ? 'Origem' : 'Destino';
        if (!estado.trajeto) showMessage(`${rotulo} definida: ${aero.codigo_oaci} – ${aero.nome}`, 'info');
      });
    });
  });
}

function atualizarMarcadoresSelecao() {
  camadaSelecao.clearLayers();
  for (const tipo of ['origem', 'destino']) {
    const aero = estado[tipo];
    if (!aero) continue;
    L.marker([aero.latitude, aero.longitude], { icon: iconeSelecao(tipo), zIndexOffset: 1000, title: `${tipo === 'origem' ? 'Origem' : 'Destino'}: ${aero.nome}` })
      .bindPopup(() => gerarPopup(aero), { maxWidth: 340, minWidth: 280 })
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

// Atualiza os dois campos de um lado (origem ou destino) para refletir o estado
function sincronizarCampos(tipo) {
  sincronizando = true;
  try {
    const aero = estado[tipo];
    const chave = aero ? chaveMunicipio(aero) : '';
    preencherChoices(seletores[`municipio-${tipo}`], estado.municipios, chave, PLACEHOLDER_MUNICIPIO);
    const lista = aero ? estado.porMunicipio.get(chave) : estado.aeroportos;
    preencherChoices(seletores[`aeroporto-${tipo}`], opcoesAeroportos(lista), aero ? aero.ciad : '', PLACEHOLDER_AEROPORTO);
  } finally {
    sincronizando = false;
  }
}

function inicializarSeletores() {
  for (const tipo of ['origem', 'destino']) {
    seletores[`municipio-${tipo}`] = criarChoices(`municipio-${tipo}`, PLACEHOLDER_MUNICIPIO);
    seletores[`aeroporto-${tipo}`] = criarChoices(`aeroporto-${tipo}`, PLACEHOLDER_AEROPORTO);
    sincronizarCampos(tipo);

    document.getElementById(`municipio-${tipo}`).addEventListener('change', () => {
      if (sincronizando) return;
      const chave = seletores[`municipio-${tipo}`].getValue(true);
      const lista = chave ? (estado.porMunicipio.get(chave) || []) : estado.aeroportos;
      if (lista.length === 1 && chave) {
        definirPonto(tipo, lista[0]);
        return;
      }
      estado[tipo] = null;
      sincronizando = true;
      try {
        preencherChoices(seletores[`aeroporto-${tipo}`], opcoesAeroportos(lista), '', PLACEHOLDER_AEROPORTO);
      } finally {
        sincronizando = false;
      }
      aoMudarSelecao();
      if (chave && lista.length > 1) {
        seletores[`aeroporto-${tipo}`].showDropdown();
      }
    });

    document.getElementById(`aeroporto-${tipo}`).addEventListener('change', () => {
      if (sincronizando) return;
      const ciad = seletores[`aeroporto-${tipo}`].getValue(true);
      const aero = ciad ? estado.porCiad.get(ciad) : null;
      if (aero) {
        definirPonto(tipo, aero);
        if (!estado.trajeto) mapa.panTo([aero.latitude, aero.longitude]);
      } else {
        estado[tipo] = null;
        aoMudarSelecao();
      }
    });
  }
}

function definirPonto(tipo, aero) {
  estado[tipo] = aero;
  sincronizarCampos(tipo);
  aoMudarSelecao();
}

function inverterOrigemDestino() {
  [estado.origem, estado.destino] = [estado.destino, estado.origem];
  sincronizarCampos('origem');
  sincronizarCampos('destino');
  aoMudarSelecao();
}

// Volta a página ao estado inicial: aeronave, origem, destino, rota e enquadramento do mapa
function limparTudo() {
  estado.origem = null;
  estado.destino = null;
  const selAeronave = document.getElementById('aeronave');
  selAeronave.value = '';
  document.getElementById('velocidade-personalizada').value = '';
  document.getElementById('custom-speed-input').style.display = 'none';
  sincronizarCampos('origem');
  sincronizarCampos('destino');
  limparTrajeto();
  atualizarMarcadoresSelecao();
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

// Subida + descida a velocidade média menor; restante em cruzeiro (ver README)
function calcularTempo(tipoAeronave, distancia, velocidadePersonalizada) {
  if (tipoAeronave === 'custom') return distancia / velocidadePersonalizada;
  const p = AERONAVES[tipoAeronave];
  const cruzeiro = Math.max(0, distancia - p.subidaDescida);
  return p.subidaDescida / p.velSubidaDescida + cruzeiro / p.velCruzeiro;
}

// Retorna mensagem de erro (string) ou null se tudo estiver pronto para calcular
function validarEntrada() {
  const tipo = document.getElementById('aeronave').value;
  if (!tipo) return 'Selecione a aeronave.';
  if (tipo === 'custom') {
    const v = parseFloat(document.getElementById('velocidade-personalizada').value);
    if (!Number.isFinite(v) || v <= 0) return 'Informe uma velocidade de cruzeiro válida.';
  }
  if (!estado.origem) return 'Selecione o aeroporto de origem (nos campos ou clicando no mapa).';
  if (!estado.destino) return 'Selecione o aeroporto de destino (nos campos ou clicando no mapa).';
  if (estado.origem.ciad === estado.destino.ciad) return 'Origem e destino são o mesmo aeroporto.';
  return null;
}

function limparTrajeto() {
  estado.trajeto = null;
  if (linhaVoo) { mapa.removeLayer(linhaVoo); linhaVoo = null; }
  document.getElementById('resultado').style.display = 'none';
  document.getElementById('exportar-pdf').disabled = true;
}

// Chamado sempre que origem, destino ou aeronave mudam: recalcula sozinho se possível
function aoMudarSelecao() {
  atualizarMarcadoresSelecao();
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

  const selAeronave = document.getElementById('aeronave');
  const tipo = selAeronave.value;
  const velCustom = parseFloat(document.getElementById('velocidade-personalizada').value);
  const { origem, destino } = estado;

  const distancia = calcularDistancia(origem.latitude, origem.longitude, destino.latitude, destino.longitude);
  const tempo = calcularTempo(tipo, distancia, velCustom);
  const nomeAeronave = tipo === 'custom'
    ? `Personalizado (${velCustom.toLocaleString('pt-BR')} km/h)`
    : AERONAVES[tipo].nome;

  estado.trajeto = { aeronave: nomeAeronave, origem, destino, distancia, tempo };

  if (linhaVoo) mapa.removeLayer(linhaVoo);
  linhaVoo = L.polyline([[origem.latitude, origem.longitude], [destino.latitude, destino.longitude]],
    { color: COR_ROTA, weight: 4, opacity: 0.9, dashArray: '10 6' }).addTo(mapa);
  linhaVoo.bindPopup(
    `<strong>${esc(nomeAeronave)}</strong><br>
     <strong>Distância:</strong> ${Math.round(distancia).toLocaleString('pt-BR')} km<br>
     <strong>Tempo estimado:</strong> ${formatarTempo(tempo)}`);
  mapa.fitBounds(linhaVoo.getBounds(), { padding: [60, 60], maxZoom: 9 });

  const avisos = [origem, destino].filter(a => a.situacao === 'Interditado')
    .map(a => `<div class="linha" style="color:var(--error-color)">⚠ ${esc(a.codigo_oaci)} consta como interditado</div>`).join('');

  const resultado = document.getElementById('resultado');
  resultado.innerHTML = `
    <div class="linha"><span>Trecho</span><span class="valor">${esc(origem.codigo_oaci)} → ${esc(destino.codigo_oaci)}</span></div>
    <div class="linha"><span>Aeronave</span><span class="valor">${esc(nomeAeronave)}</span></div>
    <div class="linha"><span>Distância</span><span class="valor">${Math.round(distancia).toLocaleString('pt-BR')} km</span></div>
    <div class="linha"><span>Tempo estimado</span><span class="valor">${formatarTempo(tempo)}</span></div>
    ${avisos}`;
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
  for (let z = 13; z >= 3; z--) {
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
  desenharPonto(o, COR_ORIGEM, `${origem.codigo_oaci} (origem)`);
  desenharPonto(d, COR_DESTINO, `${destino.codigo_oaci} (destino)`);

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
    const { aeronave, origem, destino, distancia, tempo } = estado.trajeto;
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = pdf.internal.pageSize.getWidth();   // 297
    const H = pdf.internal.pageSize.getHeight();  // 210

    // Cabeçalho
    pdf.setFillColor(0, 64, 128);
    pdf.rect(0, 0, W, 20, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(16);
    pdf.text('Estimativa de Tempo de Voo', 10, 12.5);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    const agora = new Date();
    pdf.text(`Gerado em ${agora.toLocaleDateString('pt-BR')} às ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`,
      W - 10, 12.5, { align: 'right' });

    // Painel de dados (coluna esquerda)
    const xE = 10, larguraE = 78;
    let y = 30;
    const bloco = (titulo, linhas, cor = [0, 64, 128]) => {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      pdf.setTextColor(...cor);
      pdf.text(titulo.toUpperCase(), xE, y);
      y += 5;
      pdf.setTextColor(33, 37, 41);
      linhas.forEach(([texto, negrito, tamanho]) => {
        pdf.setFont('helvetica', negrito ? 'bold' : 'normal');
        pdf.setFontSize(tamanho || 10);
        const partes = pdf.splitTextToSize(String(texto), larguraE);
        pdf.text(partes, xE, y);
        y += partes.length * ((tamanho || 10) * 0.42) + 1;
      });
      y += 4;
    };

    const descreverAero = a => [
      [`${a.codigo_oaci} – ${a.nome}`, true, 11],
      [`${a.municipio}/${a.uf_sigla}`],
      [`${a.latitude_gms} ${a.longitude_gms}`.trim(), false, 9],
      ...(a.situacao === 'Interditado' ? [['Situação: INTERDITADO', true, 9]] : [])
    ];

    bloco('Aeronave', [[aeronave, true, 11]]);
    bloco('Origem', descreverAero(origem), [26, 127, 55]);
    bloco('Destino', descreverAero(destino), [198, 40, 40]);

    // Destaques
    pdf.setDrawColor(206, 212, 218);
    pdf.setFillColor(244, 244, 244);
    pdf.roundedRect(xE, y - 2, larguraE, 26, 2, 2, 'FD');
    pdf.setTextColor(92, 99, 106);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.text('Distância', xE + 4, y + 5);
    pdf.text('Tempo estimado', xE + larguraE / 2 + 2, y + 5);
    pdf.setTextColor(33, 37, 41);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(16);
    pdf.text(`${Math.round(distancia).toLocaleString('pt-BR')} km`, xE + 4, y + 15);
    pdf.text(formatarTempo(tempo), xE + larguraE / 2 + 2, y + 15);
    y += 32;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(92, 99, 106);
    const nota = 'Distância em linha reta (ortodrômica) entre os aeródromos. O tempo considera trechos de subida e descida '
      + 'com velocidade média menor e o restante em velocidade de cruzeiro; é uma estimativa e não substitui o planejamento oficial do voo.';
    pdf.text(pdf.splitTextToSize(nota, larguraE), xE, y);

    // Mapa (coluna direita)
    const xM = 95, yM = 26, wM = W - xM - 10, hM = H - yM - 18;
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
    const fonte = `Fonte: ANAC – Dados cadastrais de aeródromos públicos${estado.dataAtualizacao ? ` (dados de ${estado.dataAtualizacao})` : ''}. `
      + 'Mapa: © OpenStreetMap contributors.';
    pdf.text(fonte, 10, H - 8);

    pdf.save(`plano_voo_${origem.codigo_oaci}_${destino.codigo_oaci}.pdf`);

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

function aplicarTema(tema) {
  const icone = document.querySelector('#theme-toggle i');
  if (tema === 'dark') {
    document.body.setAttribute('data-theme', 'dark');
    icone.classList.replace('fa-moon', 'fa-sun');
  } else {
    document.body.removeAttribute('data-theme');
    icone.classList.replace('fa-sun', 'fa-moon');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  try { aplicarTema(localStorage.getItem('tema')); } catch (e) { /* sem localStorage */ }
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const novo = document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    aplicarTema(novo);
    try { localStorage.setItem('tema', novo); } catch (e) { /* ignora */ }
  });

  document.getElementById('aeronave').addEventListener('change', e => {
    document.getElementById('custom-speed-input').style.display = e.target.value === 'custom' ? 'block' : 'none';
    aoMudarSelecao();
  });
  document.getElementById('velocidade-personalizada').addEventListener('input', aoMudarSelecao);
  document.getElementById('calcular').addEventListener('click', () => {
    calcularTrajeto();
    // No celular o mapa fica abaixo do formulário: rola até ele para mostrar a rota
    if (estado.trajeto && window.matchMedia('(max-width: 767px)').matches) {
      document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  document.getElementById('inverter').addEventListener('click', inverterOrigemDestino);
  document.getElementById('exportar-pdf').addEventListener('click', exportarPDF);
  document.getElementById('limpar').addEventListener('click', limparTudo);

  carregarDadosAeroportos();
});
