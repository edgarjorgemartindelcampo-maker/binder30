#!/usr/bin/env python3
"""Cada carta, en inglés y en español, a varios niveles de dificultad: cuáles fallan y por qué."""
import json
import random
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / "pruebas"))
import generar  # noqa: E402

NIVELES = {"buena": 0.5, "normal": 1.2, "mala": 2.2}


def main():
    cartas = json.loads((RAIZ / "app" / "cartas.json").read_text())["cartas"]
    (generar.SALIDA / "c").mkdir(parents=True, exist_ok=True)
    for nivel, dureza in NIVELES.items():
        todas = [(c, l) for c in cartas for l in ("en", "es")]
        random.Random(nivel).shuffle(todas)
        indice = []
        for n in range(0, len(todas), 9):
            foto, verdad = generar.pagina(todas[n:n + 9], 20000 + n, dureza, libre=True, exactas=True)
            nombre = f"paginas/c/{nivel}-{n // 9:02d}.jpg"
            foto.save(RAIZ / "pruebas" / nombre, quality=75)
            indice.append({"archivo": nombre, "dureza": dureza, "verdad": verdad})
        (RAIZ / "pruebas" / f"carta_{nivel}.json").write_text(json.dumps(indice))
        print(nivel, len(indice), "páginas")

    # Trampa: las originales sin logo del 30 (no deben contar como las del 30).
    originales = sorted((RAIZ / "cache").glob("orig_CC*.png"))
    originales += sorted((RAIZ / "cache").glob("orig25_*.png"))
    trampa = [({"id": "trampa-" + f.stem, "archivo": f}, "en") for f in originales]
    indice = []
    for d, (nivel, dureza) in enumerate(NIVELES.items()):
        mezcla = trampa[:]
        random.Random(d).shuffle(mezcla)
        for n in range(0, len(mezcla), 9):
            foto, verdad = generar.pagina(mezcla[n:n + 9], 30000 + 100 * d + n, dureza, libre=True, exactas=True)
            nombre = f"paginas/c/orig-{nivel}-{n // 9}.jpg"
            foto.save(RAIZ / "pruebas" / nombre, quality=75)
            indice.append({"archivo": nombre, "dureza": dureza, "verdad": verdad})
    (RAIZ / "pruebas" / "originales.json").write_text(json.dumps(indice))
    print("trampa:", len(indice), "páginas con", len(originales), "originales")


if __name__ == "__main__":
    main()
