# Estimativa de tempo de voo

> **Ferramenta de estimativa para planejamento. Não substitui o plano de voo oficial.**

Site: https://jfguatura.github.io/estimativa_de_voo/

Os aeródromos vêm do cadastro de aeródromos públicos da ANAC (`AerodromosPublicos.json`), atualizado todo dia 1º pelo workflow `.github/workflows/atualizar_aerodromos.yml`. A distância é calculada em linha reta (ortodrômica) entre origem e destino.

Todos os parâmetros ficam no início do `script.js` (`AVIOES`, `HELICOPTEROS`, `HELI_ACRESCIMO_MIN`, `HELI_RESERVA_MIN`) e são mostrados ao usuário na tela e no PDF.

## Aviões (origem e destino em aeródromos)

O voo é dividido em 3 partes:
- Subida (até atingir a altitude de cruzeiro): distância fixa, velocidade média menor
- Cruzeiro: distância variável, velocidade de cruzeiro
- Descida: distância fixa, velocidade média menor

Fórmula, com distância total D:
- D(s) + D(d): distância de subida + descida (km)
- V(sd): velocidade média na subida e na descida
- V(c): velocidade de cruzeiro
- Distância de cruzeiro: D(c) = D − D(s) − D(d)
- Tempo total: T = [D(s) + D(d)] / V(sd) + D(c) / V(c)

| Aeronave | Subida + descida | V(sd) | V(c) |
|---|---|---|---|
| VC-1 (Airbus A319) | 314 km | 537 km/h | 833 km/h |
| VC-2 (Embraer E-190) | 268 km | 537 km/h | 852 km/h |
| KC-30 (Airbus A330) | 362 km | 546 km/h | 870 km/h |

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
