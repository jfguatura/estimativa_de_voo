# Estimativa de tempo de voo

> **Ferramenta de estimativa para planejamento. Não substitui o plano de voo oficial.**

Site: https://jfguatura.github.io/estimativa_de_voo/

Os aeródromos vêm do cadastro de aeródromos públicos da ANAC (`AerodromosPublicos.json`), atualizado todo dia 1º pelo workflow `.github/workflows/atualizar_aerodromos.yml`. A distância é calculada em linha reta (ortodrômica) entre origem e destino.

## Dados de pista

O arquivo `pistas.json` é gerado por `scripts/atualizar_pistas.py`, que roda no mesmo workflow mensal. Para cada aeródromo, usa a primeira fonte disponível:

1. **ROTAER/AISWEB (DECEA)**: fonte oficial, atualizada a cada ciclo AIRAC. O script consulta a página de cada aeródromo com intervalo de 1 s (~10 min no total).
2. A última leitura boa do ROTAER, se a consulta do mês falhar.
3. Cadastro da ANAC de mai/2025 (`pistas_2025.json`), o último publicado com dados de pista.
4. OurAirports (domínio público, colaborativo), só para o que faltar.

O popup de cada aeródromo mostra a fonte e a data dos dados. Para rodar no computador: `python scripts/atualizar_pistas.py -v` (o `-v` mostra cada consulta; `--limite 20` faz um teste rápido sem gravar). Se o DECEA liberar uma chave da API do AISWEB, ela pode substituir a leitura das páginas (guardada como *secret* do repositório).

## Adequação da pista à aeronave

No modo avião, com a aeronave escolhida, cada aeródromo é colorido pela sua **melhor pista** em relação ao mínimo da aeronave: comprimento = o maior entre decolagem no peso máximo (MTOW) e pouso no peso máximo de pouso (MLW), ao nível do mar e em atmosfera padrão, mais a largura mínima.

| Cor | Significado |
|---|---|
| Verde | atende comprimento e largura com peso máximo |
| Amarelo | opera com restrição de peso: comprimento ≥ pouso no MLW (`PISTA_FRACAO_POUSO`) e largura ≥ 85% da mínima (`PISTA_FRACAO_LARGURA`) |
| Vermelho | abaixo do mínimo de pouso |
| Cinza-escuro | sem dados de pista |

| Aeronave | Decolagem (MTOW) | Pouso (MLW) | Largura | Fonte |
|---|---|---|---|---|
| VC-1 (A319/ACJ319) | 1.850 m | 1.360 m | 30 m | dados do ACJ319 |
| VC-2 (E190) | 1.830 m | 1.226 m | 30 m | ficha técnica Embraer (E190 LR) |
| KC-30 (A330-200) | 2.300 m | 1.800 m | 45 m | SKYbrary; código 4E |

É uma triagem para planejamento: altitude, temperatura, inclinação, resistência do piso (PCN/PCR) e o peso real mudam a pista necessária. Os agrupamentos do mapa mostram um anel com a proporção de cada cor. Helicópteros e aeronaves personalizadas não usam essa classificação.

## Internacional: rotas com escalas

A chave **Nacional | Internacional** no topo troca a base de dados. A base mundial (`aeroportos_mundo.json`, ~5,3 mil aeroportos médios e grandes do OurAirports, ~190 KB comprimido) só é baixada quando alguém escolhe *Internacional*. Ela é gerada por `scripts/gerar_aeroportos_mundo.py` no workflow `atualizar_aeroportos_mundo.yml` (todo dia 1º, ou quando o script muda). No Brasil, valem as pistas do `pistas.json` (ROTAER/ANAC), e os aeródromos da ANAC que faltam na base mundial são acrescentados.

- **Rota mais rápida**: menor soma de tempo de voo (perfil de 3 fases em cada perna) e de tempo em solo nas escalas (padrão 1,5 h). As escalas automáticas só usam aeroportos com pista verde (ou também amarela, se o usuário marcar a opção) e, por padrão, com voo regular; em caso de empate, a preferência vai para aeroportos grandes (`INT_PREFERENCIA_GRANDE_H`). O algoritmo é o de Dijkstra, calculado no navegador em menos de 1 s.
- **Perna máxima**: alcance × fração utilizável (padrão 85%, para reserva, alternativa e vento), já descontado o fator de rota.
- **Trocar escala**: lista as alternativas ao alcance a partir da escala anterior, com quanto tempo cada uma acrescenta, e recalcula o resto da rota.
- **Montar passo a passo**: o mapa mostra o círculo de alcance a partir do último ponto e numera as 5 escalas que mais aproximam do destino. Dá para desfazer ou completar automaticamente a qualquer momento.
- **Países a evitar**: não entram nas escalas automáticas (e aparecem esmaecidos no mapa).
- PDF com a rota em arcos de círculo máximo, as pernas, os tempos e os parâmetros.

Não considera autorizações de sobrevoo, ETOPS, vento, NOTAM, horário dos aeroportos nem disponibilidade de combustível. Fora do Brasil, as pistas vêm do OurAirports (base colaborativa): servem para triagem, não para planejamento.

## Bibliotecas

Leaflet 1.9.4, Leaflet.markercluster 1.5.3, Choices.js 10.2.0, Font Awesome 6.4.0 e jsPDF 4.2.1 ficam na pasta `vendor/`, servidas pelo próprio site: assim ele não depende de CDN externo (que pode ser bloqueado por redes corporativas). São cópias idênticas aos pacotes do npm (o `integrity` no `index.html` confere cada arquivo). Para atualizar uma biblioteca: baixar o pacote do npm, copiar os arquivos para `vendor/` e recalcular o hash com `openssl dgst -sha384 -binary arquivo | openssl base64 -A`.

## Mapa

- Seletor de mapas (canto superior direito): Padrão (OpenStreetMap), Ruas, Relevo (topográfico), Relevo sombreado, Satélite, Satélite com nomes, Claro, Escuro e Humanitário. A escolha fica guardada no navegador, separada para o tema claro e o escuro; no tema escuro o padrão é o mapa Escuro.
- Com origem e aeronave escolhidas, o mapa mostra a partir da origem:
  - **linha vermelha**: alcance da aeronave;
  - **linha amarela** (helicópteros): até onde se chega com 30 min de voo (5 min de acréscimo + 25 min de cruzeiro).
- O PDF mantém o mapa padrão (OpenStreetMap), traz no rodapé "Elaborado pelo Gabinete Pessoal do Presidente da República (GPPR)" e, para helicóptero, avisa quando o trajeto passa de 30 minutos.

Todos os parâmetros ficam no início do `script.js` (`AVIOES`, `HELICOPTEROS`, `HELI_ACRESCIMO_MIN`, `HELI_RESERVA_MIN`) e são mostrados ao usuário na tela e no PDF.

## Aviões (origem e destino em aeródromos)

Os mesmos parâmetros são usados no app Guaereo (https://flight-tracker.streamlit.app/).

Perfil de voo em 3 fases, sobre a distância em linha reta (haversine) acrescida de um **fator de rota de 5%** (rotas aéreas, vento e controle de tráfego):
- Subida: tempo = altitude de cruzeiro ÷ razão média de subida; distância = tempo × velocidade média de subida
- Descida: tempo = altitude de cruzeiro ÷ razão média de descida; distância = tempo × velocidade média de descida
- Cruzeiro: distância restante ÷ velocidade de cruzeiro
- Trechos curtos (sem cruzeiro): subida e descida reduzidas proporcionalmente à distância

O resultado é tempo em voo (decolagem ao pouso), sem táxi.

| Aeronave | Altitude | Subida | Cruzeiro | Descida |
|---|---|---|---|---|
| VC-1 (Airbus A319) | 35.000 ft | 1.500 ft/min a 500 km/h (~23 min) | 830 km/h | 1.800 ft/min a 600 km/h (~19 min) |
| VC-2 (Embraer E-190) | 37.000 ft | 2.200 ft/min a 480 km/h (~17 min) | 829 km/h | 1.800 ft/min a 580 km/h (~21 min) |
| KC-30 (Airbus A330) | 41.000 ft | 2.000 ft/min a 550 km/h (~21 min) | 870 km/h | 2.000 ft/min a 650 km/h (~21 min) |

Alcance de referência (linha vermelha no mapa): VC-1 ~8.500 km (dentro das especificações de segurança, Folha de S.Paulo); VC-2 ~4.500 km (E190, ficha técnica Embraer: 2.450 nm); KC-30 ~14.500 km (FAB).

Fontes: cruzeiro Mach 0,78 da família A320 (~830 km/h); cruzeiro normal do E190 Mach 0,78 (~829 km/h) e 16 min até o FL350 (ficha técnica Embraer); cruzeiro do A330-200 Mach 0,82 (~870 km/h, Airbus); perfil de subida do A319 (SKYbrary). Velocidades médias de subida e descida, razões de descida e os valores do KC-30: estimativas da ferramenta, a confirmar com o operador.

## Helicópteros (aeródromo, ponto no mapa ou coordenadas)

Tempo total: T = acréscimo fixo + D / V(c)

- Acréscimo fixo de **5 min** para partida, decolagem, aproximação e pouso (valor adotado pela ferramenta).
- Aviso de reabastecimento quando o trecho passa do alcance com **reserva de 30 min**: alcance útil = alcance − V(c) × 0,5 h. O tempo de solo das paradas não entra no cálculo.

| Helicóptero | V(c) | Alcance (tanque padrão) | Autonomia | Fonte |
|---|---|---|---|---|
| VH-35 – pequeno (Airbus H135) | 252 km/h | 633 km | 3h36 | Airbus Helicopters, ficha técnica do H135 |
| VH-36 – grande (Airbus H225M Caracal) | 262 km/h | 920 km | 4h30 | Airbus Helicopters, ficha técnica do H225M |
| H-60L Black Hawk (UH-60L) | 278 km/h | 520 km | — | Cruzeiro: Exército dos EUA (UH-60L, 150 kt); alcance: Sikorsky, S-70 (alcance básico) |

Os valores são de catálogo (peso máximo, nível do mar, atmosfera padrão, sem vento e sem reserva). Para uso operacional, substitua-os pelos parâmetros do operador.

Coordenadas aceitas: decimal (`-15,7939` ou `-15.7939`), graus e minutos (`15 47,6 S`) ou graus, minutos e segundos (`15°47'38"S`). Sul e oeste: sinal negativo ou letras S e W/O.
