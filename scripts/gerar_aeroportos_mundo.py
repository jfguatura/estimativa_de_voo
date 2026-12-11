#!/usr/bin/env python3
"""
Gera aeroportos_mundo.json (modo Internacional do site) a partir do OurAirports
(https://ourairports.com/data/, domínio público, atualizado diariamente).

Mantém só aeroportos médios e grandes, com a maior pista aberta de cada um.
No site, os aeroportos brasileiros usam as pistas do pistas.json (ROTAER), mais confiáveis.

Uso:
  python3 scripts/gerar_aeroportos_mundo.py        # gera o arquivo
  python3 scripts/gerar_aeroportos_mundo.py -v     # com log de depuração
"""
import argparse
import csv
import io
import json
import logging
import sys
import urllib.request
from datetime import date
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
ARQ_SAIDA = RAIZ / "aeroportos_mundo.json"
BASE = "https://davidmegginson.github.io/ourairports-data/"
AGENTE = "estimativa_de_voo/1.0 (+https://github.com/jfguatura/estimativa_de_voo)"
TIPOS = {"large_airport": "G", "medium_airport": "M"}
PAVIMENTOS = ("ASP", "CON", "PEM", "BIT", "PAV", "TAR", "TARMAC", "ASPHALT", "CONCRETE")
MIN_REGISTROS = 3000   # proteção contra download incompleto

log = logging.getLogger("mundo")


def baixar_csv(nome):
    log.info("Baixando %s ...", nome)
    req = urllib.request.Request(BASE + nome, headers={"User-Agent": AGENTE})
    with urllib.request.urlopen(req, timeout=120) as r:
        texto = r.read().decode("utf-8")
    linhas = list(csv.DictReader(io.StringIO(texto)))
    log.info("  %s: %d linhas", nome, len(linhas))
    return linhas


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(asctime)s %(levelname)-7s %(message)s", datefmt="%H:%M:%S")

    aeroportos = baixar_csv("airports.csv")
    pistas = baixar_csv("runways.csv")

    # Maior pista aberta de cada aeroporto (preferindo as pavimentadas)
    melhor = {}
    for p in pistas:
        if p.get("closed") == "1":
            continue
        comp = num(p.get("length_ft"))
        if not comp:
            continue
        sup = (p.get("surface") or "").upper()
        pav = any(sup.startswith(x) for x in PAVIMENTOS)
        chave = (pav, comp)
        atual = melhor.get(p["airport_ident"])
        if not atual or chave > atual["chave"]:
            melhor[p["airport_ident"]] = {
                "chave": chave,
                "comp": round(comp * 0.3048),
                "larg": round(num(p.get("width_ft")) * 0.3048) if num(p.get("width_ft")) else 0,
                "pav": 1 if pav else 0,
                "des": "/".join(x for x in (p.get("le_ident"), p.get("he_ident")) if x),
            }

    campos = ["icao", "iata", "nome", "cidade", "pais", "lat", "lon", "tipo", "regular",
              "comp", "larg", "pav", "pista"]
    dados = []
    for a in aeroportos:
        tipo = TIPOS.get(a.get("type"))
        if not tipo:
            continue
        lat, lon = num(a.get("latitude_deg")), num(a.get("longitude_deg"))
        if lat is None or lon is None:
            continue
        p = melhor.get(a["ident"], {})
        dados.append([
            a.get("icao_code") or a.get("gps_code") or a["ident"], a.get("iata_code") or "", a.get("name") or "",
            a.get("municipality") or "", a.get("iso_country") or "",
            round(lat, 4), round(lon, 4), tipo, 1 if a.get("scheduled_service") == "yes" else 0,
            p.get("comp", 0), p.get("larg", 0), p.get("pav", 0), p.get("des", ""),
        ])
        log.debug("%s %s %s pista %s m", dados[-1][0], dados[-1][4], dados[-1][2], dados[-1][9])

    if len(dados) < MIN_REGISTROS:
        log.error("Só %d aeroportos: download incompleto? Arquivo anterior mantido.", len(dados))
        return 1

    dados.sort(key=lambda d: d[0])
    saida = {
        "gerado_em": date.today().isoformat(),
        "fonte": "OurAirports (ourairports.com), domínio público",
        "campos": campos,
        "dados": dados,
    }
    with open(ARQ_SAIDA, "w", encoding="utf-8") as f:
        json.dump(saida, f, ensure_ascii=False, separators=(",", ":"))
    com_pista = sum(1 for d in dados if d[9])
    log.info("Gravado %s: %d aeroportos (%d com pista, %d grandes, %d com voo regular), %.0f KB.",
             ARQ_SAIDA.name, len(dados), com_pista, sum(1 for d in dados if d[7] == "G"),
             sum(1 for d in dados if d[8]), ARQ_SAIDA.stat().st_size / 1024)
    return 0


if __name__ == "__main__":
    sys.exit(main())
