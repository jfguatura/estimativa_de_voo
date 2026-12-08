# Estimativa de tempo de voo

> **Ferramenta de estimativa para planejamento. Não substitui o plano de voo oficial.**

Site: https://jfguatura.github.io/estimativa_de_voo/

Os aeródromos vêm do cadastro de aeródromos públicos da ANAC (`AerodromosPublicos.json`), atualizado todo dia 1º pelo workflow `.github/workflows/atualizar_aerodromos.yml`. A distância é calculada em linha reta (ortodrômica) entre origem e destino.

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
| VH-35 (Airbus H135) | 252 km/h | 633 km | 3h36 | Airbus Helicopters, ficha técnica do H135 |
| VH-36 (Airbus H225M Caracal) | 262 km/h | 920 km | 4h30 | Airbus Helicopters, ficha técnica do H225M |
| H-60L Black Hawk (UH-60L) | 278 km/h | 520 km | — | Cruzeiro: Exército dos EUA (UH-60L, 150 kt); alcance: Sikorsky, S-70 (alcance básico) |

Os valores são de catálogo (peso máximo, nível do mar, atmosfera padrão, sem vento e sem reserva). Para uso operacional, substitua-os pelos parâmetros do operador.

Coordenadas aceitas: decimal (`-15,7939` ou `-15.7939`), graus e minutos (`15 47,6 S`) ou graus, minutos e segundos (`15°47'38"S`). Sul e oeste: sinal negativo ou letras S e W/O.
