'use strict';

/* =========================================================================
   Modo Internacional: rotas com escalas entre aeroportos de qualquer país
   - Dados: aeroportos_mundo.json (OurAirports, gerado pelo workflow mensal),
     baixado só quando o usuário escolhe "Internacional".
     Aeroportos brasileiros usam as pistas do pistas.json (ROTAER).
   - Rota automática: menor tempo total (voo + solo nas escalas), algoritmo de
     Dijkstra sobre os aeroportos com pista adequada à aeronave.
   - Cada escala pode ser trocada por alternativas, e a rota pode ser montada
     passo a passo clicando nos aeroportos dentro do alcance.
   Depende de script.js (AVIOES, perfilAviao, mapa, utilidades).
   ========================================================================= */

// Parâmetros padrão (o usuário pode mudar em "Opções de escala")
const INT_FRACAO_ALCANCE = 0.85;   // fração do alcance usada por perna (reserva, alternativa, vento)
const INT_SOLO_H = 1.5;            // tempo de solo em cada escala (combustível, alfândega, tripulação)
const INT_MAX_ALTERNATIVAS = 8;    // alternativas listadas ao trocar uma escala
const INT_MAX_SUGESTOES = 5;       // sugestões destacadas no modo passo a passo
const INT_ORIGEM_PADRAO = 'SBBR';
// Desempate: entre rotas quase iguais, prefere escalas em aeroportos grandes (hubs internacionais).
// Só influencia a escolha; não entra no tempo mostrado.
const INT_PREFERENCIA_GRANDE_H = 0.25;
const COR_ESCALA = '#6f42c1';

const intEstado = {
  escopo: 'nacional',
  carregado: false,
  carregando: null,        // Promise do download em andamento
  geradoEm: null,
  aeroportos: [],
  porIcao: new Map(),
  marcadores: new Map(),   // aeroporto -> marcador
  cluster: null,
  camadaRota: null,
  camadaManual: null,
  legenda: null,
  origem: null,
  destino: null,
  rota: null,              // { aeros, pernas, voo, solo, total, distancia, avisos }
  manual: null,            // { aeros: [...] } enquanto monta passo a passo
  grafo: null,
  seletores: {}
};

const intLog = (...args) => console.info('[internacional]', ...args);

const nomePais = (() => {
  try {
    const dn = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
    return c => { try { return (c && dn.of(c)) || c || '?'; } catch (e) { return c || '?'; } };
  } catch (e) { return c => c || '?'; }
})();

/* ------------------------------- Dados ---------------------------------- */

function ehPavimentada(superficie) {
  return /asfalt|concret|pavim|asph|conc|bit/i.test(superficie || '');
}

async function intCarregar() {
  if (intEstado.carregado) return true;
  if (intEstado.carregando) return intEstado.carregando;
  intEstado.carregando = (async () => {
    showLoading('Carregando aeroportos do mundo...');
    const t0 = performance.now();
    try {
      let bruto;
      try {
        const r = await fetch('aeroportos_mundo.json');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        bruto = await r.json();
      } catch (e) {
        // Cache corrompido ou download interrompido: tenta de novo sem cache
        intLog('nova tentativa sem cache:', e.message);
        const r = await fetch('aeroportos_mundo.json', { cache: 'reload' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        bruto = await r.json();
      }
      const c = Object.fromEntries(bruto.campos.map((n, i) => [n, i]));
      intEstado.geradoEm = bruto.gerado_em;
      const lista = bruto.dados.map(d => ({
        icao: d[c.icao], iata: d[c.iata], nome: d[c.nome], cidade: d[c.cidade], pais: d[c.pais],
        lat: d[c.lat], lon: d[c.lon], tipo: d[c.tipo], regular: !!d[c.regular],
        comp: d[c.comp] || 0, larg: d[c.larg] || 0, pav: !!d[c.pav], pista: d[c.pista] || '',
        fontePista: 'OurAirports'
      }));
      const porIcao = new Map(lista.map(a => [a.icao, a]));

      // Brasil: pistas do ROTAER/ANAC e aeródromos que não estão na base mundial
      let trocados = 0, incluidos = 0;
      for (const aero of estado.aeroportos) {
        const reg = pistasDe(aero);
        const pistas = reg ? reg.pistas.filter(p => numeroPista(p.comprimento)) : [];
        const melhor = pistas.length ? pistas.reduce((m, p) => (numeroPista(p.comprimento) > numeroPista(m.comprimento) ? p : m)) : null;
        let ap = porIcao.get(aero.codigo_oaci);
        if (!ap) {
          ap = {
            icao: aero.codigo_oaci, iata: '', nome: aero.nome, cidade: aero.municipio, pais: 'BR',
            lat: aero.latitude, lon: aero.longitude, tipo: 'P', regular: false,
            comp: 0, larg: 0, pav: false, pista: '', fontePista: ''
          };
          lista.push(ap); porIcao.set(ap.icao, ap); incluidos++;
        }
        ap.anac = aero;
        if (melhor) {
          ap.comp = Math.round(numeroPista(melhor.comprimento));
          ap.larg = Math.round(numeroPista(melhor.largura) || 0);
          ap.pav = ehPavimentada(melhor.superficie);
          ap.pista = melhor.designacao || '';
          ap.fontePista = NOMES_FONTE_PISTA[reg.fonte] || reg.fonte;
          trocados++;
        }
      }
      lista.sort((a, b) => a.icao.localeCompare(b.icao));
      intEstado.aeroportos = lista;
      intEstado.porIcao = porIcao;
      intEstado.carregado = true;
      intLog(`${lista.length} aeroportos (base de ${bruto.gerado_em}); Brasil: ${trocados} com pistas do ROTAER/ANAC, `
        + `${incluidos} aeródromos da ANAC acrescentados; ${Math.round(performance.now() - t0)} ms`);
      intMontarMapa();
      intMontarSeletores();
      return true;
    } catch (e) {
      showError(`Não foi possível carregar os aeroportos do mundo (${e.message}).`);
      intEstado.carregando = null;
      return false;
    } finally {
      hideLoading();
    }
  })();
  return intEstado.carregando;
}

/* --------------------------- Aeronave e opções -------------------------- */

function intAeronave() {
  const a = AVIOES[document.getElementById('int-aeronave').value];
  return a && a.alcance && a.pista ? a : null;
}

function intOpcoes() {
  const fr = parseFloat(document.getElementById('int-fracao').value);
  const solo = parseFloat(String(document.getElementById('int-solo').value).replace(',', '.'));
  const evitar = intEstado.seletores.evitar ? intEstado.seletores.evitar.getValue(true) : [];
  return {
    fracao: Number.isFinite(fr) && fr >= 30 && fr <= 100 ? fr / 100 : INT_FRACAO_ALCANCE,
    solo: Number.isFinite(solo) && solo >= 0 ? solo : INT_SOLO_H,
    regular: document.getElementById('int-regular').checked,
    amarelo: document.getElementById('int-amarelo').checked,
    evitar: new Set(evitar)
  };
}

// Maior distância em linha reta de uma perna (o fator de rota entra no alcance)
function intPernaMaxima(a, opc) {
  return a.alcance * opc.fracao / AVIAO_FATOR_ROTA;
}

function intAdequacao(ap, a) {
  if (!a) return null;
  if (!ap.comp) return 'semdados';
  if (!ap.pav) return 'inapto';   // jato em pista sem pavimento
  return classificarPista(ap.comp, ap.larg, a);
}

// Tempo de uma perna (h), igual ao perfilAviao, sem criar objetos (usado milhões de vezes)
function intFabricaTempo(a) {
  const tSub = a.altitudeFt / a.razaoSubidaFpm / 60;
  const tDes = a.altitudeFt / a.razaoDescidaFpm / 60;
  const dSD = a.velSubida * tSub + a.velDescida * tDes;
  const tSD = tSub + tDes;
  return d => {
    const dist = d * AVIAO_FATOR_ROTA;
    return dist >= dSD ? tSD + (dist - dSD) / a.velCruzeiro : tSD * dist / dSD;
  };
}

/* ------------------------------- Grafo ---------------------------------- */

// Aeroportos aceitos como escala automática: pista adequada, país não evitado, voo regular (opcional)
function intElegivel(ap, a, opc) {
  const ad = intAdequacao(ap, a);
  return (ad === 'apto' || (opc.amarelo && ad === 'quase')) && !opc.evitar.has(ap.pais) && (!opc.regular || ap.regular);
}

// Monta o grafo e calcula, de trás para frente a partir do destino, o menor custo de cada
// aeroporto até o destino (voo + solo nas escalas intermediárias). Fica em cache.
function intGrafo() {
  const a = intAeronave();
  const { origem, destino } = intEstado;
  if (!a || !destino) return null;
  const opc = intOpcoes();
  const chave = [a.nome, opc.fracao, opc.solo, opc.regular, opc.amarelo, [...opc.evitar].sort().join(','), destino.icao,
    origem ? origem.icao : ''].join('|');
  if (intEstado.grafo && intEstado.grafo.chave === chave) return intEstado.grafo;

  const t0 = performance.now();
  const nos = intEstado.aeroportos.filter(ap => ap === origem || ap === destino || intElegivel(ap, a, opc));
  const n = nos.length;
  const rad = Math.PI / 180;
  const lat = new Float64Array(n), lon = new Float64Array(n), cosl = new Float64Array(n);
  nos.forEach((ap, i) => { lat[i] = ap.lat * rad; lon[i] = ap.lon * rad; cosl[i] = Math.cos(lat[i]); });
  const idx = new Map(nos.map((ap, i) => [ap, i]));
  const pen = new Float64Array(n);
  nos.forEach((ap, i) => { pen[i] = ap.tipo === 'G' ? 0 : INT_PREFERENCIA_GRANDE_H; });
  const tempo = intFabricaTempo(a);
  const maxLeg = intPernaMaxima(a, opc);
  const dist = (i, j) => {
    const h = Math.sin((lat[j] - lat[i]) / 2) ** 2 + cosl[i] * cosl[j] * Math.sin((lon[j] - lon[i]) / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
  };

  // Dijkstra (O(n²), sem fila de prioridade: n ~ 1–3 mil, as arestas são calculadas sob demanda)
  const s = idx.get(destino);
  const custo = new Float64Array(n).fill(Infinity);
  const prox = new Int32Array(n).fill(-1);
  const feito = new Uint8Array(n);
  custo[s] = 0;
  for (;;) {
    let u = -1, melhor = Infinity;
    for (let i = 0; i < n; i++) if (!feito[i] && custo[i] < melhor) { melhor = custo[i]; u = i; }
    if (u < 0) break;
    feito[u] = 1;
    const base = custo[u] + (u === s ? 0 : opc.solo + pen[u]);
    for (let v = 0; v < n; v++) {
      if (feito[v]) continue;
      const d = dist(u, v);
      if (d > maxLeg) continue;
      const c = base + tempo(d);
      if (c < custo[v]) { custo[v] = c; prox[v] = u; }
    }
  }
  const g = { chave, a, opc, nos, idx, pen, dist, tempo, maxLeg, custo, prox, destinoIdx: s };
  intEstado.grafo = g;
  intLog(`grafo: ${n} aeroportos elegíveis, perna máx. ${Math.round(maxLeg)} km, ${Math.round(performance.now() - t0)} ms`);
  return g;
}

// Caminho ótimo de um aeroporto até o destino
function intCaminho(g, ap) {
  let i = g.idx.get(ap);
  if (i === undefined || !Number.isFinite(g.custo[i])) return null;
  const lista = [g.nos[i]];
  while (i !== g.destinoIdx) {
    i = g.prox[i];
    if (i < 0) return null;
    lista.push(g.nos[i]);
  }
  return lista;
}

function intDistancia(p, q) {
  return calcularDistancia(p.lat, p.lon, q.lat, q.lon);
}

// Monta a rota (pernas, tempos, avisos) a partir da sequência de aeroportos
function intMontarRota(aeros) {
  const a = intAeronave();
  const opc = intOpcoes();
  const maxLeg = intPernaMaxima(a, opc);
  const pernas = [];
  const avisos = [];
  for (let k = 1; k < aeros.length; k++) {
    const d = intDistancia(aeros[k - 1], aeros[k]);
    const perfil = perfilAviao(a, d);
    pernas.push({ de: aeros[k - 1], para: aeros[k], distancia: d, tempo: perfil.total, perfil });
    if (d > maxLeg) {
      avisos.push({ nivel: d * AVIAO_FATOR_ROTA > a.alcance ? 'alerta' : 'atencao',
        texto: `Perna ${aeros[k - 1].icao} → ${aeros[k].icao} (${km(d)}) passa de ${Math.round(opc.fracao * 100)}% do alcance`
          + `${d * AVIAO_FATOR_ROTA > a.alcance ? ' e do próprio alcance da aeronave' : ''}.` });
    }
  }
  aeros.forEach((ap, k) => {
    const papel = k === 0 ? 'Origem' : k === aeros.length - 1 ? 'Destino' : `Escala ${k}`;
    const ad = intAdequacao(ap, a);
    if (ad === 'quase') {
      avisos.push({ nivel: 'atencao',
        texto: `${papel} ${ap.icao}: pista ${numeroBR(ap.comp)} × ${ap.larg ? numeroBR(ap.larg) : '?'} m opera com restrição de peso`
          + `${k < aeros.length - 1 ? '; a decolagem daqui pode exigir menos combustível do que a perna seguinte precisa' : ''}.` });
    } else if (ad !== 'apto') {
      avisos.push({ nivel: 'alerta',
        texto: `${papel} ${ap.icao}: ${ad === 'semdados' ? 'sem dados de pista' : `pista ${ap.comp ? `${numeroBR(ap.comp)} × ${ap.larg ? numeroBR(ap.larg) : '?'} m` : ''}${ap.pav ? '' : ' sem pavimento'} abaixo do mínimo de pouso`}.` });
    }
    if (k > 0 && k < aeros.length - 1 && opc.evitar.has(ap.pais)) {
      avisos.push({ nivel: 'atencao', texto: `${papel} ${ap.icao} fica em país marcado para evitar (${nomePais(ap.pais)}).` });
    }
  });
  const voo = pernas.reduce((s, p) => s + p.tempo, 0);
  const solo = Math.max(0, aeros.length - 2) * opc.solo;
  return {
    aeronave: a, opc, aeros, pernas, avisos, voo, solo, total: voo + solo,
    distancia: pernas.reduce((s, p) => s + p.distancia, 0),
    direta: intDistancia(aeros[0], aeros[aeros.length - 1])
  };
}

/* -------------------------------- Mapa ---------------------------------- */

function intIcone(ap) {
  const a = intAeronave();
  const ad = intAdequacao(ap, a);
  const evitado = intOpcoes().evitar.has(ap.pais);
  const cor = ad ? `background:${CORES_ADEQUACAO[ad].cor};` : '';
  const tam = ap.tipo === 'G' ? 14 : 11;
  return L.divIcon({
    className: '',
    html: `<div class="marcador-aero${evitado ? ' evitado' : ''}" style="${cor}width:${tam}px;height:${tam}px"></div>`,
    iconSize: [tam, tam], iconAnchor: [tam / 2, tam / 2], popupAnchor: [0, -6]
  });
}

function intMontarMapa() {
  intEstado.cluster = L.markerClusterGroup({
    showCoverageOnHover: false, maxClusterRadius: 50, chunkedLoading: true, iconCreateFunction: iconeCluster
  });
  for (const ap of intEstado.aeroportos) {
    const m = L.marker([ap.lat, ap.lon], { icon: intIcone(ap), title: `${ap.icao} – ${ap.nome}` })
      .bindPopup(() => intPopup(ap), { maxWidth: 320, minWidth: 260 });
    m._adequacao = intAdequacao(ap, intAeronave());
    intEstado.marcadores.set(ap, m);
    intEstado.cluster.addLayer(m);
  }
  intEstado.camadaRota = L.layerGroup();
  intEstado.camadaManual = L.layerGroup();
  intEstado.legenda = L.control({ position: 'bottomleft' });
  intEstado.legenda.onAdd = () => L.DomUtil.create('div', 'legenda-alcance legenda-int');

  mapa.on('popupopen', e => {
    const el = e.popup.getElement();
    el.querySelectorAll('[data-int-definir]').forEach(b => b.addEventListener('click', () => {
      const ap = intEstado.porIcao.get(b.dataset.icao);
      mapa.closePopup();
      if (b.dataset.intDefinir === 'escala') intPassoAdicionar(ap);
      else intDefinir(b.dataset.intDefinir, ap);
    }));
  });
}

function intMostrarCamadas(mostrar) {
  const camadas = [intEstado.cluster, intEstado.camadaManual, intEstado.camadaRota];
  for (const c of camadas) {
    if (!c) continue;
    if (mostrar && !mapa.hasLayer(c)) mapa.addLayer(c);
    if (!mostrar && mapa.hasLayer(c)) mapa.removeLayer(c);
  }
  if (intEstado.legenda) {
    if (mostrar) intEstado.legenda.addTo(mapa); else intEstado.legenda.remove();
  }
}

let intAssinaturaCores = '';
function intAtualizarCores() {
  if (!intEstado.cluster) return;
  const a = intAeronave();
  const opc = intOpcoes();
  const ass = `${a ? a.nome : '-'}|${[...opc.evitar].join(',')}`;
  if (ass === intAssinaturaCores) return;
  intAssinaturaCores = ass;
  const cont = {};
  for (const [ap, m] of intEstado.marcadores) {
    const ad = intAdequacao(ap, a);
    m._adequacao = ad;
    if (ad) cont[ad] = (cont[ad] || 0) + 1;
    m.setIcon(intIcone(ap));
  }
  intEstado.cluster.refreshClusters();
  intLog('cores', a ? a.nome : '(sem aeronave)', cont);
  intAtualizarLegenda(a, cont);
}

function intAtualizarLegenda(a, cont) {
  const caixa = intEstado.legenda && intEstado.legenda.getContainer();
  if (!caixa) return;
  if (!a) { caixa.innerHTML = '<div class="leg-nota">Escolha a aeronave para colorir os aeroportos pela pista.</div>'; return; }
  caixa.innerHTML = `<div class="leg-titulo">Pistas para o ${esc(a.nome.split(' (')[0])}</div>`
    + Object.entries(CORES_ADEQUACAO).map(([k, v]) =>
      `<div><span class="leg-ponto" style="background:${v.cor}"></span> ${esc(v.rotulo)} <span class="leg-num">${cont[k] || 0}</span></div>`).join('')
    + `<div class="leg-nota">Verde: ${numeroBR(Math.max(a.pista.decolagem, a.pista.pouso))} × ${numeroBR(a.pista.largura)} m (peso máximo). `
    + `Amarelo: a partir de ${numeroBR(a.pista.pouso * PISTA_FRACAO_POUSO)} m (pouso no MLW). Fora do Brasil: OurAirports.</div>`;
}

function intPopup(ap) {
  const a = intAeronave();
  const ad = intAdequacao(ap, a);
  const opc = intOpcoes();
  const pista = ap.comp
    ? `${ap.pista ? `${esc(ap.pista)}: ` : ''}${numeroBR(ap.comp)} × ${ap.larg ? numeroBR(ap.larg) : '?'} m${ap.pav ? '' : ' (sem pavimento)'}`
    : 'sem dados';
  let botaoEscala = '';
  if (intEstado.manual && a) {
    const ultimo = intEstado.manual.aeros[intEstado.manual.aeros.length - 1];
    const d = intDistancia(ultimo, ap);
    if (ap !== ultimo) {
      botaoEscala = d <= intPernaMaxima(a, opc)
        ? `<button type="button" class="b-escala" data-int-definir="escala" data-icao="${esc(ap.icao)}"><i class="fas fa-location-dot"></i> ${ap === intEstado.destino ? 'Seguir para o destino' : 'Fazer escala aqui'} (${km(d)})</button>`
        : `<div class="nota">Fora do alcance a partir de ${esc(ultimo.icao)} (${km(d)}).</div>`;
    }
  }
  return `
    <div class="popup-aero">
      <div class="cabecalho">
        <div class="titulo">${esc(ap.nome)}</div>
        <div class="sub"><span class="oaci">${esc(ap.icao)}</span>${ap.iata ? ` ${esc(ap.iata)} ·` : ''} ${esc(ap.cidade || '')}${ap.cidade ? ', ' : ''}${esc(nomePais(ap.pais))}</div>
      </div>
      ${ad ? `<div class="adequacao adequacao-${ad}"><span class="leg-ponto" style="background:${CORES_ADEQUACAO[ad].cor}"></span> ${esc(CORES_ADEQUACAO[ad].rotulo)}${a ? ` para o ${esc(a.nome.split(' (')[0])}` : ''}</div>` : ''}
      <table>
        ${linhaInfo('Maior pista', pista)}
        ${linhaInfo('Fonte da pista', esc(ap.fontePista || '–'))}
        ${linhaInfo('Voo regular', ap.regular ? 'sim' : 'não')}
        ${opc.evitar.has(ap.pais) ? linhaInfo('Atenção', 'país marcado para evitar') : ''}
      </table>
      ${botaoEscala}
      <div class="popup-botoes">
        <button type="button" class="b-origem" data-int-definir="origem" data-icao="${esc(ap.icao)}">Definir como origem</button>
        <button type="button" class="b-destino" data-int-definir="destino" data-icao="${esc(ap.icao)}">Definir como destino</button>
      </div>
    </div>`;
}

// Arco de círculo máximo entre dois pontos, com longitudes contínuas a partir de lonInicial
function intArco(p, q, lonInicial = p.lon, n = 64) {
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [p.lat * rad, p.lon * rad, q.lat * rad, q.lon * rad];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
  const pontos = [];
  let anterior = lonInicial;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    let lat, lon;
    if (d < 1e-9) { lat = p.lat; lon = p.lon; } else {
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
      const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
      const z = A * Math.sin(la1) + B * Math.sin(la2);
      lat = Math.atan2(z, Math.hypot(x, y)) / rad;
      lon = Math.atan2(y, x) / rad;
    }
    while (lon - anterior > 180) lon -= 360;
    while (lon - anterior < -180) lon += 360;
    anterior = lon;
    pontos.push([lat, lon]);
  }
  return pontos;
}

// Trajeto completo (todas as pernas) com longitudes contínuas
function intTrajeto(aeros) {
  const linhas = [];
  let lon = aeros[0].lon;
  for (let k = 1; k < aeros.length; k++) {
    const arco = intArco(aeros[k - 1], aeros[k], lon);
    linhas.push(arco);
    lon = arco[arco.length - 1][1];
  }
  return linhas;
}

function intIconeNumero(texto, cor) {
  return L.divIcon({
    className: '',
    html: `<div class="marcador-escala" style="background:${cor}">${esc(texto)}</div>`,
    iconSize: [24, 24], iconAnchor: [12, 12], popupAnchor: [0, -10]
  });
}

function intDesenharRota(aeros, ajustar = true) {
  const camada = intEstado.camadaRota;
  camada.clearLayers();
  const linhas = intTrajeto(aeros);
  linhas.forEach((arco, k) => {
    const perna = intEstado.rota && intEstado.rota.pernas[k];
    L.polyline(arco, { color: '#fff', weight: 7, opacity: 0.8, interactive: false }).addTo(camada);
    const linha = L.polyline(arco, { color: COR_ROTA, weight: 4, opacity: 0.95, dashArray: '10 6' }).addTo(camada);
    if (perna) linha.bindTooltip(`Perna ${k + 1}: ${perna.de.icao} → ${perna.para.icao} · ${km(perna.distancia)} · ${formatarTempo(perna.tempo)}`, { sticky: true });
  });
  // Marcadores na posição desdobrada (para ficarem sobre a linha)
  const posicoes = [[aeros[0].lat, aeros[0].lon], ...linhas.map(l => l[l.length - 1])];
  aeros.forEach((ap, k) => {
    const ultimo = k === aeros.length - 1;
    const icone = k === 0 ? iconeSelecao('origem') : (ultimo && ap === intEstado.destino) ? iconeSelecao('destino')
      : intIconeNumero(String(k), COR_ESCALA);
    L.marker(posicoes[k], { icon: icone, zIndexOffset: 1000, title: `${ap.icao} – ${ap.nome}` })
      .bindPopup(() => intPopup(ap), { maxWidth: 320, minWidth: 260 }).addTo(camada);
  });
  if (ajustar && aeros.length > 1) {
    mapa.fitBounds(L.latLngBounds(linhas.flat()), { padding: [50, 50], maxZoom: 7 });
  }
}

function intDesenharSelecao() {
  if (intEstado.rota || intEstado.manual || !intEstado.camadaRota) return;
  intEstado.camadaRota.clearLayers();
  [['origem', intEstado.origem], ['destino', intEstado.destino]].forEach(([lado, ap]) => {
    if (ap) {
      L.marker([ap.lat, ap.lon], { icon: iconeSelecao(lado), zIndexOffset: 1000, title: ap.nome })
        .bindPopup(() => intPopup(ap), { maxWidth: 320, minWidth: 260 }).addTo(intEstado.camadaRota);
    }
  });
}

/* ----------------------------- Formulário ------------------------------- */

function intRotulo(ap) {
  return `${ap.icao}${ap.iata ? ` · ${ap.iata}` : ''} – ${ap.nome} (${ap.cidade ? `${ap.cidade}, ` : ''}${nomePais(ap.pais)})`;
}

function intMontarSeletores() {
  const opcoesAero = intEstado.aeroportos.map(ap => ({ value: ap.icao, label: intRotulo(ap) }));
  for (const lado of ['origem', 'destino']) {
    const inst = new Choices(document.getElementById(`int-${lado}`), {
      allowHTML: false, searchEnabled: true, shouldSort: false, searchResultLimit: 30, renderChoiceLimit: 60,
      itemSelectText: '', noResultsText: 'Nenhum resultado', placeholder: true,
      placeholderValue: 'Código OACI/IATA, nome ou cidade...', searchPlaceholderValue: 'Buscar...',
      fuseOptions: { threshold: 0.3, ignoreLocation: true, keys: ['label'] }
    });
    inst.setChoices([{ value: '', label: 'Código OACI/IATA, nome ou cidade...', placeholder: true, selected: true }, ...opcoesAero],
      'value', 'label', true);
    document.getElementById(`int-${lado}`).addEventListener('change', e => {
      if (intEstado.sincronizando) return;
      intDefinir(lado, intEstado.porIcao.get(e.target.value) || null, false);
    });
    intEstado.seletores[lado] = inst;
  }

  const paises = [...new Set(intEstado.aeroportos.map(ap => ap.pais).filter(Boolean))]
    .map(c => ({ value: c, label: `${nomePais(c)} (${c})` }))
    .sort((x, y) => x.label.localeCompare(y.label, 'pt-BR'));
  intEstado.seletores.evitar = new Choices(document.getElementById('int-evitar'), {
    allowHTML: false, removeItemButton: true, shouldSort: false, searchResultLimit: 20, itemSelectText: '',
    placeholder: true, placeholderValue: 'Nenhum', noResultsText: 'Nenhum resultado', choices: paises
  });
  document.getElementById('int-evitar').addEventListener('change', intAoMudarOpcoes);

  const origem = intEstado.porIcao.get(INT_ORIGEM_PADRAO);
  if (origem) intDefinir('origem', origem, true);
}

function intSincronizarCampo(lado) {
  const inst = intEstado.seletores[lado];
  if (!inst) return;
  intEstado.sincronizando = true;
  try {
    const ap = intEstado[lado];
    if (ap) inst.setChoiceByValue(ap.icao); else inst.setChoiceByValue('');
  } finally { intEstado.sincronizando = false; }
}

function intDefinir(lado, ap, sincronizar = true) {
  intEstado[lado] = ap;
  if (sincronizar) intSincronizarCampo(lado);
  intLimparRota(false);
  intDesenharSelecao();
  if (ap) showMessage(`${lado === 'origem' ? 'Origem' : 'Destino'}: ${ap.icao} – ${ap.nome}`, 'info');
}

function intRenderizarParametros() {
  const caixa = document.getElementById('int-parametros');
  const a = intAeronave();
  if (!a) { caixa.hidden = true; return; }
  const opc = intOpcoes();
  const aberto = caixa.querySelector('details')?.open || false;
  const linhas = [
    ...listaParametros(a),
    ['Perna máxima (linha reta)', `${km(intPernaMaxima(a, opc))} (${Math.round(opc.fracao * 100)}% do alcance, com fator de rota)`],
    ['Solo por escala', formatarTempo(opc.solo)]
  ];
  caixa.innerHTML = `
    <details${aberto ? ' open' : ''}>
      <summary class="parametros-titulo"><i class="fas fa-sliders"></i> Parâmetros usados no cálculo</summary>
      <table>${linhas.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      <div class="formula">Rota mais rápida = menor soma de tempo de voo (perfil de 3 fases em cada perna) e de solo nas escalas.
      Escalas automáticas em aeroportos com pista ${opc.amarelo ? 'verde ou amarela' : 'verde'}${opc.regular ? ' e voo regular' : ''};
      em empate, preferência por aeroportos grandes. O caminho "mais rápido" ignora vento, sobrevoo e ETOPS.</div>
      <div class="fonte">${esc(fonteParametros(a))} Pista: ${esc(a.pista.fonte)}</div>
    </details>`;
  caixa.hidden = false;
}

function intAoMudarOpcoes() {
  intEstado.grafo = null;
  intRenderizarParametros();
  intAtualizarCores();
  if (intEstado.manual) intPassoAtualizar();
  else if (intEstado.rota) intCalcularAutomatico(false);
}

/* --------------------------- Rota automática ---------------------------- */

function intValidar() {
  if (!intAeronave()) return 'Selecione a aeronave.';
  if (!intEstado.origem) return 'Escolha o aeroporto de origem.';
  if (!intEstado.destino) return 'Escolha o aeroporto de destino.';
  if (intEstado.origem === intEstado.destino) return 'Origem e destino são iguais.';
  return null;
}

function intCalcularAutomatico(ajustar = true) {
  const erro = intValidar();
  if (erro) { showError(erro); return; }
  intEstado.manual = null;
  intEstado.camadaManual.clearLayers();
  document.getElementById('int-passo').hidden = true;
  const g = intGrafo();
  const caminho = intCaminho(g, intEstado.origem);
  if (!caminho) {
    intLimparRota(false);
    showError('Não há rota com essas restrições. Tente aumentar o alcance utilizável, permitir aeroportos sem voo regular ou remover países evitados.');
    return;
  }
  intAplicarRota(caminho, ajustar);
  intLog('rota automática', caminho.map(ap => ap.icao).join(' → '), formatarTempo(intEstado.rota.total));
}

function intAplicarRota(aeros, ajustar = true) {
  intEstado.rota = intMontarRota(aeros);
  intDesenharRota(aeros, ajustar);
  intMostrarResultado();
}

// Alternativas para a escala k (1 .. n-2): custo total se a escala k fosse "c" e o resto ótimo
function intAlternativas(k) {
  const r = intEstado.rota;
  const g = intGrafo();
  const anterior = r.aeros[k - 1];
  const usados = new Set(r.aeros.slice(0, k));
  let prefixo = 0;
  for (let i = 0; i < k - 1; i++) prefixo += r.pernas[i].tempo;
  prefixo += (k - 1) * g.opc.solo;
  const lista = [];
  for (let i = 0; i < g.nos.length; i++) {
    const c = g.nos[i];
    if (usados.has(c) || !Number.isFinite(g.custo[i])) continue;
    const d = intDistancia(anterior, c);
    if (d > g.maxLeg) continue;
    const escore = c === intEstado.destino
      ? prefixo + g.tempo(d)
      : prefixo + g.tempo(d) + g.opc.solo + g.pen[i] + g.custo[i];
    lista.push({ ap: c, escore, atual: c === r.aeros[k] });
  }
  lista.sort((x, y) => x.escore - y.escore);
  // Tempo real (sem a preferência por aeroportos grandes) das primeiras opções
  lista.slice(0, INT_MAX_ALTERNATIVAS * 2).concat(lista.filter(x => x.atual)).forEach(x => {
    const resto = x.ap === intEstado.destino ? [x.ap] : intCaminho(g, x.ap);
    x.total = resto ? intMontarRota([...r.aeros.slice(0, k), ...resto]).total : Infinity;
    x.delta = x.total - r.total;
  });
  const escolhidas = lista.slice(0, INT_MAX_ALTERNATIVAS);
  const atual = lista.find(x => x.atual);
  if (atual && !escolhidas.includes(atual)) escolhidas.push(atual);
  intLog(`alternativas para a escala ${k} (após ${anterior.icao}): ${lista.length} possíveis`);
  return escolhidas;
}

function intTrocarEscala(k, ap) {
  const g = intGrafo();
  const resto = ap === intEstado.destino ? [ap] : intCaminho(g, ap);
  if (!resto) { showError('Não há como seguir até o destino a partir desse aeroporto.'); return; }
  intAplicarRota([...intEstado.rota.aeros.slice(0, k), ...resto], true);
  showMessage(`Escala ${k} trocada por ${ap.icao}; o restante da rota foi recalculado.`, 'info');
}

/* ------------------------- Montar passo a passo ------------------------- */

function intIniciarManual() {
  const erro = intValidar();
  if (erro) { showError(erro); return; }
  intEstado.rota = null;
  document.getElementById('int-resultado').hidden = true;
  document.getElementById('int-pdf').disabled = true;
  intEstado.manual = { aeros: [intEstado.origem] };
  intPassoAtualizar(true);
}

function intPassoAdicionar(ap) {
  const m = intEstado.manual;
  if (!m || !ap) return;
  m.aeros.push(ap);
  intLog('passo a passo:', m.aeros.map(x => x.icao).join(' → '));
  if (ap === intEstado.destino) {
    const aeros = m.aeros;
    intEstado.manual = null;
    intEstado.camadaManual.clearLayers();
    document.getElementById('int-passo').hidden = true;
    intAplicarRota(aeros, true);
    showMessage('Rota montada. Você ainda pode trocar qualquer escala.', 'success');
    return;
  }
  intPassoAtualizar(true);
}

function intPassoAtualizar(ajustar = false) {
  const m = intEstado.manual;
  if (!m) return;
  const a = intAeronave();
  const g = intGrafo();
  const ultimo = m.aeros[m.aeros.length - 1];
  const camada = intEstado.camadaManual;
  camada.clearLayers();

  // Rota até aqui
  intEstado.rota = null;
  intDesenharRota(m.aeros, false);

  L.marker([intEstado.destino.lat, intEstado.destino.lon], { icon: iconeSelecao('destino'), zIndexOffset: 1000, title: intEstado.destino.nome })
    .bindPopup(() => intPopup(intEstado.destino), { maxWidth: 320, minWidth: 260 }).addTo(camada);

  // Círculo de alcance a partir do último ponto
  const raio = g.maxLeg;
  const pontos = circuloGeodesico(ultimo.lat, ultimo.lon, raio);
  [-360, 0, 360].forEach(dl => {
    L.polyline(pontos.map(([la, lo]) => [la, lo + dl]), { color: '#e00000', weight: 3, opacity: 0.7, dashArray: '8 6', interactive: false })
      .addTo(camada);
  });

  // Sugestões: as que mais aproximam do destino (menor custo restante)
  const destinoAoAlcance = intDistancia(ultimo, intEstado.destino) <= raio;
  const usados = new Set(m.aeros);
  const sugestoes = [];
  if (!destinoAoAlcance) {
    for (let i = 0; i < g.nos.length; i++) {
      const c = g.nos[i];
      if (usados.has(c) || c === intEstado.destino || !Number.isFinite(g.custo[i])) continue;
      const d = intDistancia(ultimo, c);
      if (d > raio) continue;
      sugestoes.push({ ap: c, d, resto: g.custo[i], total: g.tempo(d) + g.opc.solo + g.pen[i] + g.custo[i] });
    }
    sugestoes.sort((x, y) => x.total - y.total);
    sugestoes.splice(INT_MAX_SUGESTOES);
    sugestoes.forEach((s, i) => {
      L.marker([s.ap.lat, s.ap.lon], { icon: intIconeNumero(`${i + 1}`, '#1a7f37'), zIndexOffset: 900, title: s.ap.nome })
        .bindPopup(() => intPopup(s.ap), { maxWidth: 320, minWidth: 260 }).addTo(camada);
    });
  }

  const painel = document.getElementById('int-passo');
  painel.innerHTML = `
    <div class="passo-titulo"><i class="fas fa-shoe-prints"></i> Passo a passo: ${m.aeros.length === 1 ? 'primeira escala' : `escala ${m.aeros.length}`}</div>
    <div class="passo-rota">${m.aeros.map(x => `<span class="oaci">${esc(x.icao)}</span>`).join(' → ')} → …</div>
    ${destinoAoAlcance
      ? `<p>O destino <strong>${esc(intEstado.destino.icao)}</strong> já está ao alcance (${km(intDistancia(ultimo, intEstado.destino))}).</p>
         <button type="button" class="btn btn-primary btn-pequeno" data-passo="destino"><i class="fas fa-flag-checkered"></i> Seguir para o destino</button>`
      : `<p>Clique num aeroporto dentro do círculo vermelho (perna máxima ${km(raio)}) e escolha <strong>Fazer escala aqui</strong>.
         Sugestões (as que mais aproximam do destino):</p>
         ${sugestoes.length ? `<ol class="passo-sugestoes">${sugestoes.map(s => `
           <li><button type="button" class="btn-link" data-passo-icao="${esc(s.ap.icao)}">${esc(s.ap.icao)} – ${esc(s.ap.nome)}</button>
           <span class="sec">${esc(nomePais(s.ap.pais))} · ${km(s.d)} · faltariam ~${formatarTempo(s.resto)}</span></li>`).join('')}</ol>`
          : '<p class="aviso-trecho alerta">Nenhum aeroporto adequado ao alcance a partir daqui. Desfaça a última escala ou mude as opções.</p>'}`}
    <div class="passo-botoes">
      <button type="button" class="btn btn-outline btn-pequeno" data-passo="desfazer" ${m.aeros.length > 1 ? '' : 'disabled'}><i class="fas fa-rotate-left"></i> Desfazer</button>
      <button type="button" class="btn btn-outline btn-pequeno" data-passo="completar"><i class="fas fa-wand-magic-sparkles"></i> Completar automaticamente</button>
      <button type="button" class="btn btn-outline btn-pequeno" data-passo="cancelar"><i class="fas fa-xmark"></i> Cancelar</button>
    </div>`;
  painel.hidden = false;
  painel.querySelectorAll('[data-passo-icao]').forEach(b => b.addEventListener('click', () => intPassoAdicionar(intEstado.porIcao.get(b.dataset.passoIcao))));
  painel.querySelectorAll('[data-passo]').forEach(b => b.addEventListener('click', () => {
    const acao = b.dataset.passo;
    if (acao === 'destino') intPassoAdicionar(intEstado.destino);
    else if (acao === 'desfazer') { m.aeros.pop(); intPassoAtualizar(true); }
    else if (acao === 'cancelar') intLimparRota(true);
    else if (acao === 'completar') {
      const resto = intCaminho(g, ultimo);
      if (!resto) { showError('Não há como chegar ao destino a partir daqui com essas opções.'); return; }
      const aeros = [...m.aeros.slice(0, -1), ...resto];
      intEstado.manual = null;
      intEstado.camadaManual.clearLayers();
      painel.hidden = true;
      intAplicarRota(aeros, true);
    }
  }));

  if (ajustar) {
    const b = L.latLngBounds(pontos);
    m.aeros.forEach(x => b.extend([x.lat, x.lon]));
    mapa.fitBounds(b, { padding: [30, 30] });
  }
  if (a) intLog(`passo: último ${ultimo.icao}, ${sugestoes.length} sugestões, destino ao alcance: ${destinoAoAlcance}`);
}

/* ------------------------------ Resultado ------------------------------- */

function intMostrarResultado() {
  const r = intEstado.rota;
  const caixa = document.getElementById('int-resultado');
  const escalas = r.aeros.length - 2;
  const linhaAero = (ap, k) => {
    const papel = k === 0 ? 'Origem' : k === r.aeros.length - 1 ? 'Destino' : `Escala ${k}`;
    const classe = k === 0 ? 'origem' : k === r.aeros.length - 1 ? 'destino' : 'escala';
    const ad = intAdequacao(ap, r.aeronave);
    return `
      <div class="rota-ponto ${classe}">
        <div class="rota-ponto-cab">
          <span class="rota-papel">${papel}</span>
          <button type="button" class="btn-link rota-ir" data-ir="${esc(ap.icao)}" title="Ver no mapa"><span class="oaci">${esc(ap.icao)}</span> ${esc(ap.nome)}</button>
        </div>
        <div class="sec"><span class="leg-ponto" style="background:${CORES_ADEQUACAO[ad].cor}"></span>
          ${esc(ap.cidade ? `${ap.cidade}, ` : '')}${esc(nomePais(ap.pais))} · pista ${ap.comp ? `${numeroBR(ap.comp)} × ${ap.larg ? numeroBR(ap.larg) : '?'} m` : 'sem dados'}
          ${classe === 'escala' ? ` · solo ${formatarTempo(r.opc.solo)}` : ''}</div>
        ${classe === 'escala' ? `<button type="button" class="btn-link trocar" data-trocar="${k}"><i class="fas fa-arrows-rotate"></i> Trocar escala</button>
          <div class="alternativas" data-alt="${k}" hidden></div>` : ''}
      </div>`;
  };
  const linhaPerna = (p, k) => `
    <div class="rota-perna"><i class="fas fa-plane"></i> Perna ${k + 1}: ${km(p.distancia)} · ${formatarTempo(p.tempo)}</div>`;

  caixa.innerHTML = `
    <div class="linha"><span>Aeronave</span><span class="valor">${esc(r.aeronave.nome)}</span></div>
    <div class="linha"><span>Escalas</span><span class="valor">${escalas === 0 ? 'voo direto' : escalas}</span></div>
    <div class="linha"><span>Distância direta</span><span class="valor">${km(r.direta)}</span></div>
    <div class="linha"><span>Distância voada (linha reta por perna)</span><span class="valor">${km(r.distancia)}</span></div>
    <div class="linha"><span>Tempo de voo</span><span class="valor">${formatarTempo(r.voo)}</span></div>
    <div class="linha"><span>Tempo em solo</span><span class="valor">${formatarTempo(r.solo)}</span></div>
    <div class="linha destaque"><span>Tempo total</span><span class="valor">${formatarTempo(r.total)}</span></div>
    <div class="rota-lista">${r.aeros.map((ap, k) => linhaAero(ap, k) + (k < r.pernas.length ? linhaPerna(r.pernas[k], k) : '')).join('')}</div>
    ${r.avisos.map(av => `<div class="aviso-trecho ${av.nivel}"><i class="fas fa-triangle-exclamation"></i> ${esc(av.texto)}</div>`).join('')}
    <div class="aviso-resultado"><i class="fas fa-circle-info"></i> Não considera autorizações de sobrevoo, ETOPS, vento, NOTAM,
      horário dos aeroportos nem disponibilidade de combustível. ${esc(AVISO_OFICIAL)}</div>`;
  caixa.hidden = false;
  document.getElementById('int-pdf').disabled = false;

  caixa.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => {
    const ap = intEstado.porIcao.get(b.dataset.ir);
    mapa.setView([ap.lat, ap.lon], 9);
  }));
  caixa.querySelectorAll('[data-trocar]').forEach(b => b.addEventListener('click', () => {
    const k = Number(b.dataset.trocar);
    const div = caixa.querySelector(`[data-alt="${k}"]`);
    if (!div.hidden) { div.hidden = true; return; }
    const alts = intAlternativas(k);
    div.innerHTML = alts.length
      ? `<div class="sec">Alternativas a partir de ${esc(r.aeros[k - 1].icao)}, ordenadas pelo tempo total:</div>
         <ul>${alts.map(x => `<li>${x.atual ? '<strong>' : ''}<button type="button" class="btn-link" data-escolher="${esc(x.ap.icao)}" ${x.atual ? 'disabled' : ''}>
            ${esc(x.ap.icao)} – ${esc(x.ap.nome)}</button> <span class="sec">${esc(nomePais(x.ap.pais))}</span>
            <span class="delta ${x.delta > 0.01 ? 'pior' : x.delta < -0.01 ? 'melhor' : ''}">${x.atual ? 'atual' : x.ap === intEstado.destino ? `direto ao destino ${sinalTempo(x.delta)}` : sinalTempo(x.delta)}</span>${x.atual ? '</strong>' : ''}</li>`).join('')}</ul>`
      : '<div class="sec">Nenhuma alternativa ao alcance com essas opções.</div>';
    div.hidden = false;
    div.querySelectorAll('[data-escolher]').forEach(e => e.addEventListener('click', () => intTrocarEscala(k, intEstado.porIcao.get(e.dataset.escolher))));
  }));
}

function sinalTempo(h) {
  if (Math.abs(h) < 1 / 60) return '±0';
  return `${h > 0 ? '+' : '−'}${formatarTempo(Math.abs(h))}`;
}

function intLimparRota(redesenhar = true) {
  intEstado.rota = null;
  intEstado.manual = null;
  if (intEstado.camadaManual) intEstado.camadaManual.clearLayers();
  if (intEstado.camadaRota) intEstado.camadaRota.clearLayers();
  document.getElementById('int-resultado').hidden = true;
  document.getElementById('int-passo').hidden = true;
  document.getElementById('int-pdf').disabled = true;
  if (redesenhar) intDesenharSelecao();
}

/* -------------------------------- PDF ----------------------------------- */

async function intRenderizarMapaRota(aeros, largura, altura) {
  const linhas = intTrajeto(aeros);
  const pontos = linhas.flat();
  const margem = 0.1;
  let zoom = 1;
  for (let z = 12; z >= 1; z--) {
    const ps = pontos.map(([la, lo]) => projetar(la, lo, z));
    const w = Math.max(...ps.map(p => p.x)) - Math.min(...ps.map(p => p.x));
    const h = Math.max(...ps.map(p => p.y)) - Math.min(...ps.map(p => p.y));
    if (w <= largura * (1 - 2 * margem) && h <= altura * (1 - 2 * margem)) { zoom = z; break; }
  }
  const ps = pontos.map(([la, lo]) => projetar(la, lo, zoom));
  const cx = (Math.max(...ps.map(p => p.x)) + Math.min(...ps.map(p => p.x))) / 2;
  const cy = (Math.max(...ps.map(p => p.y)) + Math.min(...ps.map(p => p.y))) / 2;
  const x0 = cx - largura / 2, y0 = cy - altura / 2;
  const nTiles = 2 ** zoom;

  const canvas = document.createElement('canvas');
  canvas.width = largura; canvas.height = altura;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#aad3df';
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
  tiles.forEach(t => { if (t.img) ctx.drawImage(t.img, Math.round(t.dx), Math.round(t.dy)); });

  const xy = ([la, lo]) => { const p = projetar(la, lo, zoom); return { x: p.x - x0, y: p.y - y0 }; };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const [largLinha, cor, tracejado] of [[10, 'rgba(255,255,255,0.9)', []], [6, COR_ROTA, [22, 12]]]) {
    ctx.strokeStyle = cor; ctx.lineWidth = largLinha; ctx.setLineDash(tracejado);
    linhas.forEach(arco => {
      ctx.beginPath();
      arco.forEach((p, i) => { const q = xy(p); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
      ctx.stroke();
    });
  }
  ctx.setLineDash([]);

  const posicoes = [[aeros[0].lat, aeros[0].lon], ...linhas.map(l => l[l.length - 1])];
  aeros.forEach((ap, k) => {
    const p = xy(posicoes[k]);
    const cor = k === 0 ? COR_ORIGEM : k === aeros.length - 1 ? COR_DESTINO : COR_ESCALA;
    const texto = k === 0 ? `${ap.icao} (origem)` : k === aeros.length - 1 ? `${ap.icao} (destino)` : `${k}. ${ap.icao}`;
    ctx.beginPath(); ctx.arc(p.x, p.y, 12, 0, 2 * Math.PI);
    ctx.fillStyle = cor; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.font = 'bold 24px Arial, sans-serif';
    const w = ctx.measureText(texto).width + 14;
    let lx = p.x + 18;
    if (lx + w > largura - 4) lx = p.x - 18 - w;
    const ly = Math.min(Math.max(p.y - 17, 4), altura - 38);
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(lx, ly, w, 34);
    ctx.strokeStyle = cor; ctx.lineWidth = 2; ctx.strokeRect(lx, ly, w, 34);
    ctx.fillStyle = cor; ctx.textBaseline = 'middle'; ctx.fillText(texto, lx + 7, ly + 18);
  });

  const credito = '© OpenStreetMap contributors';
  ctx.font = '18px Arial, sans-serif';
  const cw = ctx.measureText(credito).width + 12;
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(largura - cw, altura - 26, cw, 26);
  ctx.fillStyle = '#333'; ctx.textBaseline = 'middle'; ctx.fillText(credito, largura - cw + 6, altura - 13);
  return { canvas, faltando: tiles.filter(t => !t.img).length, total: tiles.length };
}

async function intExportarPDF() {
  const r = intEstado.rota;
  if (!r) { showError('Calcule a rota antes de exportar o PDF.'); return; }
  if (!window.jspdf) { showError('A biblioteca de PDF não carregou. Recarregue a página.'); return; }
  showLoading('Gerando PDF...');
  try {
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();

    pdf.setFillColor(0, 64, 128); pdf.rect(0, 0, W, 18, 'F');
    pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15);
    pdf.text('Estimativa de Tempo de Voo – Rota internacional com escalas', 10, 11.5);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9);
    const agora = new Date();
    pdf.text(`Gerado em ${agora.toLocaleDateString('pt-BR')} às ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`, W - 10, 11.5, { align: 'right' });
    pdf.setFillColor(255, 243, 205); pdf.rect(0, 18, W, 7, 'F');
    pdf.setTextColor(133, 77, 14); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
    pdf.text(`ATENÇÃO: ${AVISO_OFICIAL.toUpperCase()}`, W / 2, 22.6, { align: 'center' });

    const xE = 10, lE = 84;
    let y = 31;
    const titulo = (t, cor = [0, 64, 128]) => {
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5); pdf.setTextColor(...cor); pdf.text(t.toUpperCase(), xE, y); y += 4.3;
    };
    const texto = (t, negrito = false, tam = 8.5, cor = [33, 37, 41]) => {
      pdf.setFont('helvetica', negrito ? 'bold' : 'normal'); pdf.setFontSize(tam); pdf.setTextColor(...cor);
      // A fonte padrão do PDF não tem a seta "→"
      const partes = pdf.splitTextToSize(String(t).replace(/→/g, '->').replace(/−/g, '-'), lE);
      pdf.text(partes, xE, y); y += partes.length * tam * 0.4 + 0.6;
    };

    titulo('Aeronave'); texto(r.aeronave.nome, true, 10); y += 1.5;

    // Totais
    pdf.setDrawColor(206, 212, 218); pdf.setFillColor(244, 244, 244);
    pdf.roundedRect(xE, y - 2, lE, 19, 2, 2, 'FD');
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(92, 99, 106);
    const col = lE / 3;
    ['Escalas', 'Tempo de voo', 'Tempo total'].forEach((t, i) => pdf.text(t, xE + 3 + i * col, y + 3));
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(13); pdf.setTextColor(33, 37, 41);
    [String(r.aeros.length - 2), formatarTempo(r.voo), formatarTempo(r.total)].forEach((t, i) => pdf.text(t, xE + 3 + i * col, y + 11));
    y += 21;
    texto(`Distância direta ${km(r.direta)} · voada ${km(r.distancia)} · solo ${formatarTempo(r.solo)} (${formatarTempo(r.opc.solo)} por escala)`, false, 8);
    y += 1.5;

    titulo('Rota');
    r.aeros.forEach((ap, k) => {
      const papel = k === 0 ? 'Origem' : k === r.aeros.length - 1 ? 'Destino' : `Escala ${k}`;
      const cor = k === 0 ? [26, 127, 55] : k === r.aeros.length - 1 ? [198, 40, 40] : [111, 66, 193];
      texto(`${papel}: ${ap.icao} – ${ap.nome}`, true, 8.5, cor);
      texto(`${ap.cidade ? `${ap.cidade}, ` : ''}${nomePais(ap.pais)} · pista ${ap.comp ? `${numeroBR(ap.comp)} × ${ap.larg ? numeroBR(ap.larg) : '?'} m` : 'sem dados'}`, false, 7.5, [92, 99, 106]);
      if (k < r.pernas.length) {
        const p = r.pernas[k];
        texto(`    Perna ${k + 1}: ${km(p.distancia)} · ${formatarTempo(p.tempo)}`, false, 8);
      }
    });
    y += 1;
    r.avisos.forEach(av => texto(`! ${av.texto}`, true, 7.5, av.nivel === 'alerta' ? [176, 0, 32] : [133, 77, 14]));

    y += 1;
    titulo('Parâmetros');
    const params = [
      ['Alcance de referência', km(r.aeronave.alcance)],
      ['Perna máxima (linha reta)', `${km(intPernaMaxima(r.aeronave, r.opc))} (${Math.round(r.opc.fracao * 100)}%)`],
      ['Pista mínima', `${numeroBR(Math.max(r.aeronave.pista.decolagem, r.aeronave.pista.pouso))} × ${numeroBR(r.aeronave.pista.largura)} m`],
      ['Cruzeiro', `${numeroBR(r.aeronave.velCruzeiro)} km/h a ${numeroBR(r.aeronave.altitudeFt)} ft`],
      ['Escalas só com voo regular', r.opc.regular ? 'sim' : 'não'],
      ['Escalas em pista amarela', r.opc.amarelo ? 'aceitas' : 'não'],
      ['Países evitados', r.opc.evitar.size ? [...r.opc.evitar].join(', ') : 'nenhum']
    ];
    pdf.setFontSize(8);
    params.forEach(([k, v]) => {
      if (y > H - 22) return;
      pdf.setFont('helvetica', 'normal'); pdf.setTextColor(92, 99, 106); pdf.text(k, xE, y);
      pdf.setFont('helvetica', 'bold'); pdf.setTextColor(33, 37, 41); pdf.text(String(v), xE + lE, y, { align: 'right' });
      y += 3.8;
    });

    const xM = 100, yM = 30, wM = W - xM - 10, hM = H - yM - 16;
    let info = null;
    try {
      info = await intRenderizarMapaRota(r.aeros, Math.round(wM * 8), Math.round(hM * 8));
      pdf.addImage(info.canvas.toDataURL('image/jpeg', 0.9), 'JPEG', xM, yM, wM, hM);
    } catch (e) { console.error(e); }
    pdf.setDrawColor(150, 150, 150); pdf.rect(xM, yM, wM, hM);

    pdf.setFontSize(7.5); pdf.setTextColor(92, 99, 106); pdf.setFont('helvetica', 'normal');
    const rodape = 'Elaborado pelo Gabinete Pessoal do Presidente da República (GPPR). '
      + `Fontes: OurAirports (base de ${intEstado.geradoEm ? new Date(`${intEstado.geradoEm}T12:00:00`).toLocaleDateString('pt-BR') : '?'}); `
      + 'no Brasil, ROTAER/DECEA e ANAC. Mapa: © OpenStreetMap contributors. Não considera sobrevoo, ETOPS, vento, NOTAM nem combustível. '
      + AVISO_OFICIAL;
    pdf.text(pdf.splitTextToSize(rodape, W - 20), 10, H - 9.5);

    pdf.save(`rota_${r.aeros.map(a => a.icao).join('_')}.pdf`);
    if (!info) showError('PDF gerado, mas sem a imagem do mapa.');
    else if (info.faltando) showMessage(`PDF gerado. ${info.faltando} de ${info.total} partes do mapa não carregaram.`, 'info');
    else showMessage('PDF gerado com sucesso!', 'success');
  } catch (e) {
    showError(`Erro ao gerar o PDF: ${e.message}`);
  } finally {
    hideLoading();
  }
}

/* ------------------------------- Escopo --------------------------------- */

const camadasNacionais = () => [cluster, camadaSelecao, camadaAlcance, linhaVoo].filter(Boolean);

async function definirEscopo(escopo) {
  if (escopo === intEstado.escopo) return;
  if (escopo === 'internacional' && !mapa) { showError('Aguarde o carregamento do mapa.'); return; }
  intEstado.escopo = escopo;
  document.body.dataset.escopo = escopo;
  document.querySelectorAll('#seletor-escopo button').forEach(b => {
    const ativo = b.dataset.escopo === escopo;
    b.classList.toggle('ativo', ativo);
    b.setAttribute('aria-pressed', ativo ? 'true' : 'false');
  });
  document.getElementById('painel-nacional').hidden = escopo !== 'nacional';
  document.getElementById('painel-internacional').hidden = escopo !== 'internacional';
  try { localStorage.setItem('escopo', escopo); } catch (e) { /* sem localStorage */ }
  mapa.closePopup();

  if (escopo === 'internacional') {
    if (estado.modo !== 'aviao') definirModo('aviao');
    camadasNacionais().forEach(c => { if (mapa.hasLayer(c)) mapa.removeLayer(c); });
    const ok = await intCarregar();
    if (!ok) { definirEscopo('nacional'); return; }
    intMostrarCamadas(true);
    intAssinaturaCores = '';
    intAtualizarCores();
    intRenderizarParametros();
    if (intEstado.rota) intDesenharRota(intEstado.rota.aeros, true);
    else { intDesenharSelecao(); mapa.setView([15, -30], 2); }
  } else {
    intMostrarCamadas(false);
    camadasNacionais().forEach(c => { if (!mapa.hasLayer(c)) mapa.addLayer(c); });
    if (linhaVoo) mapa.fitBounds(linhaVoo.getBounds(), { padding: [60, 60], maxZoom: 11 });
    else mapa.fitBounds(cluster.getBounds(), { padding: [20, 20] });
  }
  document.getElementById('fonte-dados').innerHTML = escopo === 'internacional'
    ? '<i class="fas fa-database"></i> Fonte: OurAirports (mundo); no Brasil, ROTAER/DECEA e ANAC'
    : '<i class="fas fa-database"></i> Fonte: Dados cadastrais de aeródromos públicos, ANAC';
  intLog('escopo:', escopo);
}

document.addEventListener('DOMContentLoaded', () => {
  const sel = document.getElementById('int-aeronave');
  sel.add(new Option('Selecione uma aeronave...', ''));
  sel.options[0].disabled = true;
  Object.entries(AVIOES).forEach(([valor, a]) => { if (a.alcance && a.pista) sel.add(new Option(a.nome, valor)); });
  sel.value = 'vc1';

  document.querySelectorAll('#seletor-escopo button').forEach(b => b.addEventListener('click', () => definirEscopo(b.dataset.escopo)));
  sel.addEventListener('change', () => { intLimparRota(true); intAoMudarOpcoes(); });
  ['int-fracao', 'int-solo', 'int-regular', 'int-amarelo'].forEach(id => document.getElementById(id).addEventListener('change', intAoMudarOpcoes));
  document.getElementById('int-auto').addEventListener('click', () => intCalcularAutomatico(true));
  document.getElementById('int-manual').addEventListener('click', intIniciarManual);
  document.getElementById('int-pdf').addEventListener('click', intExportarPDF);
  document.getElementById('int-limpar').addEventListener('click', () => intLimparRota(true));
  document.getElementById('int-inverter').addEventListener('click', () => {
    const { origem, destino } = intEstado;
    intEstado.origem = destino; intEstado.destino = origem;
    intSincronizarCampo('origem'); intSincronizarCampo('destino');
    intLimparRota(true);
  });
  document.getElementById('int-fracao').value = Math.round(INT_FRACAO_ALCANCE * 100);
  document.getElementById('int-solo').value = INT_SOLO_H;
});

// Volta ao escopo usado da última vez (a base mundial só é baixada se for "internacional")
document.addEventListener('dados-carregados', () => {
  let salvo = null;
  try { salvo = localStorage.getItem('escopo'); } catch (e) { /* sem localStorage */ }
  if (salvo === 'internacional') definirEscopo('internacional');
});
