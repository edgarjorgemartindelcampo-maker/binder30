#!/usr/bin/env python3
"""Baja las cartas ORIGINALES de la Colección Clásica (sin logo del 30): son la trampa de las pruebas."""
import json
import re
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ))
from comun import bajar, bajar_json  # noqa: E402

API = "https://api.tcgdex.net/v2/en"


def clave(nombre):
    return re.sub(r"\(.*?\)|\W", "", nombre).lower()[:6]


def main():
    cartas = json.loads((RAIZ / "app" / "cartas.json").read_text())["cartas"]
    conjuntos = bajar_json(f"{API}/sets")
    faltan = []
    for c in cartas:
        m = re.match(r"(CC\d+) \((\w+)/(\d+)\)", c["num"])
        if not m:
            continue
        cc, num, total = m.group(1), m.group(2), int(m.group(3))
        destino = RAIZ / "cache" / f"orig_{cc}.png"
        if destino.exists():
            continue
        for s in conjuntos:
            if s.get("cardCount", {}).get("official") != total:
                continue
            datos = bajar_json(f"{API}/sets/{s['id']}")
            hallada = next((x for x in datos["cards"] if x["localId"].lstrip("0") == num.lstrip("0")
                            and clave(x["name"]) == clave(c["en"]) and "image" in x), None)
            if hallada:
                destino.write_bytes(bajar(hallada["image"] + "/high.png"))
                break
        else:
            faltan.append((cc, c["en"], f"{num}/{total}"))
    # La reimpresión del 25 aniversario trae un logo casi igual, con "25": la trampa más difícil.
    destino = RAIZ / "cache" / "orig25_4.png"
    if not destino.exists():
        destino.write_bytes(bajar("https://images.pokemontcg.io/cel25c/4_A_hires.png"))
    print("originales:", len(list((RAIZ / "cache").glob("orig_*.png"))), "sin imagen:", faltan)


if __name__ == "__main__":
    main()
