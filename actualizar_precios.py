#!/usr/bin/env python3
"""Baja una copia fresca de precios de TCGplayer (vía tcgcsv.com) a app/precios.json."""
import json
import sys

from comun import APP, GRUPOS, bajar, precios_del_grupo


def main():
    cartas = json.loads((APP / "cartas.json").read_text())
    precios = {}
    for clave in GRUPOS:
        precios.update(precios_del_grupo(clave))

    usados = {v["p"] for c in cartas["cartas"] for v in c["variantes"]}
    faltan = usados - precios.keys()
    if len(faltan) > len(usados) * 0.1:
        sys.exit(f"Faltan {len(faltan)} de {len(usados)} precios: no sobrescribo precios.json")

    fecha = bajar("https://tcgcsv.com/last-updated.txt").decode().strip()[:10]
    datos = {"fecha": fecha, "usd": {str(p): precios[p][0] for p in sorted(usados) if p in precios}}
    (APP / "precios.json").write_text(json.dumps(datos, separators=(",", ":")))
    print(f"{len(datos['usd'])} precios del {fecha}; sin precio: {len(faltan)}")


if __name__ == "__main__":
    main()
