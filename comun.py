"""Descargas compartidas por construir.py y actualizar_precios.py."""
import json
import time
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
CACHE = RAIZ / "cache"
APP = RAIZ / "app"
CSV = "https://tcgcsv.com/tcgplayer/3"  # 3 = Pokémon en TCGplayer

# Grupos de TCGplayer donde salen cartas del 30 aniversario.
GRUPOS = {
    "principal": 24722,
    "clasica": 24837,
    "promo": 24451,    # MEP (solo las que dicen "30th Celebration")
    "energia": 24461,  # MEE (solo las selladas del 30)
    "blister": 2289,   # Eevee holo cosmos
}


def bajar(url, intentos=3):
    pedido = urllib.request.Request(url, headers={"User-Agent": "catalogo-cartas/1.0"})
    for i in range(intentos):
        try:
            with urllib.request.urlopen(pedido, timeout=40) as r:
                return r.read()
        except Exception:
            if i == intentos - 1:
                raise
            time.sleep(2 * (i + 1))
    raise RuntimeError(url)


def bajar_json(url):
    return json.loads(bajar(url))


def numero(producto):
    for d in producto.get("extendedData", []):
        if d["name"] == "Number":
            return d["value"]
    return None


def cartas_del_grupo(clave):
    """Productos que son cartas del 30 aniversario dentro de un grupo."""
    productos = bajar_json(f"{CSV}/{GRUPOS[clave]}/products")["results"]
    cartas = [p for p in productos if numero(p)]
    if clave in ("promo", "energia", "blister"):
        cartas = [p for p in cartas if "30th Celebration" in p["name"]]
    return cartas


def precios_del_grupo(clave):
    """productId -> (precio de mercado, precio más bajo) en USD."""
    salida = {}
    for r in bajar_json(f"{CSV}/{GRUPOS[clave]}/prices")["results"]:
        precio = r["marketPrice"] or r["midPrice"] or r["lowPrice"]
        if precio is None:
            continue
        # Si un producto trae varios acabados, nos quedamos con el más barato: no infla la suma.
        previo = salida.get(r["productId"])
        if previo is None or precio < previo[0]:
            salida[r["productId"]] = (precio, r["lowPrice"])
    return salida
