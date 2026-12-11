#!/usr/bin/env python3
"""
Atualiza pistas.json com as dimensões das pistas de cada aeródromo público.

Ordem de preferência, aeródromo por aeródromo:
  1. ROTAER/AISWEB (DECEA) - fonte oficial, atualizada a cada ciclo AIRAC;
  2. a última leitura do ROTAER já gravada em pistas.json (se a consulta de hoje falhar);
  3. cadastro da ANAC de mai/2025 (pistas_2025.json);
  4. OurAirports (domínio público, colaborativo) - só para o que faltar.

Uso:
  python3 scripts/atualizar_pistas.py               # atualização completa
  python3 scripts/atualizar_pistas.py -v            # com log de depuração
  python3 scripts/atualizar_pistas.py --limite 20   # teste rápido com 20 aeródromos
  python3 scripts/atualizar_pistas.py --sem-rotaer  # só reorganiza as fontes locais
"""
import argparse
import csv
import io
import json
import logging
import re
import sys
import time
import urllib.request
from datetime import date
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
ARQ_AERODROMOS = RAIZ / "AerodromosPublicos.json"
ARQ_SAIDA = RAIZ / "pistas.json"
ARQ_ANAC_2025 = RAIZ / "pistas_2025.json"
ARQ_LOG = RAIZ / "scripts" / "atualizar_pistas.log"

URL_ROTAER = "https://aisweb.decea.mil.br/?i=aerodromos&codigo={}"
URL_OURAIRPORTS = "https://davidmegginson.github.io/ourairports-data/runways.csv"
AGENTE = "estimativa_de_voo/1.0 (+https://github.com/jfguatura/estimativa_de_voo)"
PAUSA_S = 1.0           # intervalo entre consultas ao AISWEB, para não sobrecarregar o site
MIN_SUCESSO_ROTAER = 0.5  # abaixo disso, provavelmente o AISWEB bloqueou ou mudou o layout

log = logging.getLogger("pistas")

# Trecho do ROTAER: <strong>17R</strong> ... ( 1883x45 ASPH 590/F/C/X/T ... <strong>35L</strong>
RE_PISTA = re.compile(
    r"<strong>\s*([0-9]{2}[LRC]?)\s*</strong>"
    r"(?:(?!<strong>)[\s\S]){0,3000}?"
    r"\(\s*(\d{3,4})x(\d{2,3})\s+([A-ZÀ-Ý]{2,6})\s*([^\s<]*)"
    r"(?:(?!<strong>)[\s\S]){0,3000}?"
    r"<strong>\s*([0-9]{2}[LRC]?)\s*</strong>"
)

SUPERFICIES = {
    "ASPH": "Asfalto", "CONC": "Concreto", "GRASS": "Grama", "GRVL": "Cascalho",
    "TER": "Terra", "SAND": "Areia", "PSP": "Placas metálicas", "PAVED": "Pavimentada",
    "MACADAM": "Macadame", "PIÇ": "Piçarra", "PIC": "Piçarra", "SAIB": "Saibro", "SAI": "Saibro", "ARE": "Areia",
    "CON": "Concreto", "ASP": "Asfalto", "TURF": "Grama", "GRS": "Grama", "GRE": "Cascalho",
    "DIRT": "Terra", "GRAVEL": "Cascalho",
}


def configurar_log(verboso):
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%H:%M:%S")
    tela = logging.StreamHandler(sys.stdout)
    tela.setFormatter(fmt)
    tela.setLevel(logging.DEBUG if verboso else logging.INFO)
    arquivo = logging.FileHandler(ARQ_LOG, mode="w", encoding="utf-8")
    arquivo.setFormatter(fmt)
    arquivo.setLevel(logging.DEBUG)
    log.setLevel(logging.DEBUG)
    log.addHandler(tela)
    log.addHandler(arquivo)


def baixar(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": AGENTE})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def numero(valor):
    """Converte '1200,0000', '1.200,5' ou 1200 em float (ou None)."""
    if valor is None or valor == "":
        return None
    if isinstance(valor, (int, float)):
        return float(valor)
    s = str(valor).strip()
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def ler_rotaer(html):
    pistas = []
    for m in RE_PISTA.finditer(html):
        cab1, comp, larg, sup, resist, cab2 = m.groups()
        pistas.append({
            "designacao": f"{cab1}/{cab2}",
            "comprimento": int(comp),
            "largura": int(larg),
            "superficie": SUPERFICIES.get(sup, sup),
            "resistencia": resist,
        })
    return pistas


def consultar_rotaer(icao, tentativas=2):
    for t in range(1, tentativas + 1):
        try:
            html = baixar(URL_ROTAER.format(icao))
            pistas = ler_rotaer(html)
            log.debug("ROTAER %s: %d pista(s) %s", icao, len(pistas),
                      ", ".join(f"{p['designacao']} {p['comprimento']}x{p['largura']}" for p in pistas))
            return pistas
        except Exception as e:  # noqa: BLE001 - qualquer falha de rede cai no fallback
            log.debug("ROTAER %s: tentativa %d falhou (%s)", icao, t, e)
            time.sleep(PAUSA_S * 3)
    return None


def carregar_json(caminho):
    try:
        with open(caminho, encoding="utf-8-sig") as f:
            return json.load(f)
    except FileNotFoundError:
        log.info("Arquivo %s não existe (ok na primeira execução).", caminho.name)
    except json.JSONDecodeError as e:
        log.warning("Arquivo %s inválido: %s", caminho.name, e)
    return None


def carregar_anac_2025():
    dados = carregar_json(ARQ_ANAC_2025) or {}
    saida = {}
    for ciad, lista in (dados.get("pistas") or {}).items():
        pistas = []
        for p in lista:
            comp, larg = numero(p.get("comprimento")), numero(p.get("largura"))
            if comp:
                pistas.append({
                    "designacao": p.get("designacao") or "",
                    "comprimento": round(comp),
                    "largura": round(larg) if larg else None,
                    "superficie": p.get("superficie") or "",
                    "resistencia": " ".join(str(p.get("resistencia") or "").split()),
                })
        if pistas:
            saida[ciad] = pistas
    log.info("ANAC mai/2025: %d aeródromos com pistas.", len(saida))
    return saida


def carregar_ourairports():
    try:
        texto = baixar(URL_OURAIRPORTS, timeout=90)
    except Exception as e:  # noqa: BLE001
        log.warning("OurAirports indisponível: %s", e)
        return {}
    saida = {}
    for r in csv.DictReader(io.StringIO(texto)):
        if r.get("closed") == "1":
            continue
        comp = numero(r.get("length_ft"))
        if not comp:
            continue
        larg = numero(r.get("width_ft"))
        saida.setdefault(r["airport_ident"], []).append({
            "designacao": "/".join(x for x in (r.get("le_ident"), r.get("he_ident")) if x),
            "comprimento": round(comp * 0.3048),
            "largura": round(larg * 0.3048) if larg else None,
            "superficie": SUPERFICIES.get((r.get("surface") or "").upper(), r.get("surface") or ""),
            "resistencia": "",
        })
    log.info("OurAirports: %d aeródromos no mundo com pistas.", len(saida))
    return saida


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-v", "--verbose", action="store_true", help="mostra cada consulta no console")
    ap.add_argument("--limite", type=int, default=0, help="consulta só os N primeiros aeródromos (teste)")
    ap.add_argument("--sem-rotaer", action="store_true", help="não consulta o AISWEB")
    args = ap.parse_args()
    configurar_log(args.verbose)

    aerodromos = carregar_json(ARQ_AERODROMOS)
    if not isinstance(aerodromos, list):
        log.error("Não foi possível ler %s.", ARQ_AERODROMOS.name)
        return 1
    lista = [(a.get("CIAD"), (a.get("CódigoOACI") or "").strip().upper()) for a in aerodromos if a.get("CIAD")]
    if args.limite:
        lista = lista[:args.limite]
    log.info("%d aeródromos a processar.", len(lista))

    anterior = (carregar_json(ARQ_SAIDA) or {}).get("aeroportos", {})
    anac = carregar_anac_2025()
    ourairports = None  # baixado só se for preciso

    hoje = date.today().isoformat()
    saida, contagem, falhas_rotaer = {}, {}, []
    inicio = time.time()

    for i, (ciad, icao) in enumerate(lista, 1):
        registro = None
        if icao and not args.sem_rotaer:
            pistas = consultar_rotaer(icao)
            if pistas:
                registro = {"fonte": "ROTAER", "data": hoje, "pistas": pistas}
            else:
                falhas_rotaer.append(icao)
            time.sleep(PAUSA_S)
        if not registro and anterior.get(ciad, {}).get("fonte") == "ROTAER":
            registro = anterior[ciad]
            log.debug("%s %s: mantida a leitura do ROTAER de %s", ciad, icao, registro.get("data"))
        if not registro and ciad in anac:
            registro = {"fonte": "ANAC", "data": "2025-05", "pistas": anac[ciad]}
        if not registro and icao:
            if ourairports is None:
                ourairports = carregar_ourairports()
            if icao in ourairports:
                registro = {"fonte": "OurAirports", "data": hoje, "pistas": ourairports[icao]}
        if registro:
            saida[ciad] = registro
            contagem[registro["fonte"]] = contagem.get(registro["fonte"], 0) + 1
        else:
            contagem["sem dados"] = contagem.get("sem dados", 0) + 1
            log.debug("%s %s: sem dados de pista em nenhuma fonte", ciad, icao)
        if i % 50 == 0 or i == len(lista):
            log.info("[%d/%d] %.0fs  %s", i, len(lista), time.time() - inicio,
                     ", ".join(f"{k}: {v}" for k, v in sorted(contagem.items())))

    consultados = sum(1 for _, icao in lista if icao) if not args.sem_rotaer else 0
    if consultados:
        taxa = 1 - len(falhas_rotaer) / consultados
        log.info("ROTAER respondeu com pistas para %.0f%% dos aeródromos consultados.", taxa * 100)
        if falhas_rotaer:
            log.info("Sem pistas no ROTAER: %s", " ".join(falhas_rotaer[:80]) + (" ..." if len(falhas_rotaer) > 80 else ""))
        if taxa < MIN_SUCESSO_ROTAER:
            log.warning("Taxa baixa: o AISWEB pode ter bloqueado o acesso ou mudado o layout da página. "
                        "Leituras anteriores do ROTAER foram mantidas.")

    if args.limite:
        log.info("Modo de teste (--limite): pistas.json não foi gravado.")
        return 0

    resultado = {
        "gerado_em": hoje,
        "descricao": "Pistas dos aeródromos públicos. Fontes, por ordem de preferência: ROTAER/AISWEB (DECEA), "
                     "cadastro ANAC de mai/2025 e OurAirports.",
        "contagem": contagem,
        "aeroportos": dict(sorted(saida.items())),
    }
    with open(ARQ_SAIDA, "w", encoding="utf-8") as f:
        json.dump(resultado, f, ensure_ascii=False, separators=(",", ":"))
    log.info("Gravado %s (%d aeródromos). Log completo em %s.", ARQ_SAIDA.name, len(saida), ARQ_LOG.name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
