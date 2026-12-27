#!/usr/bin/env python3
"""Arma el catálogo del 30 aniversario y las imágenes de referencia en inglés y español.

Salida: app/cartas.json y app/ref-<idioma>-<n>.jpg (mosaicos de 8x8 cartas).
Imágenes: Limitless TCG. Nombres en español: TCGdex. Lista y productos: tcgcsv.
"""
import json
import re
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

import sello
from comun import APP, CACHE, bajar, bajar_json, cartas_del_grupo, numero

LIMITLESS = "https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci"
ANCHO, ALTO, COLS, FILAS = 180, 252, 8, 8
# Reimpresiones de otros aniversarios casi idénticas a una del 30: se comparan una contra otra.
CONTRA = {"30C-CC2": "https://images.pokemontcg.io/cel25c/4_A_hires.png"}  # Charizard del 25


def imagen(carpeta, codigo, idioma):
    """Descarga (una vez) la imagen de Limitless y la devuelve."""
    destino = CACHE / f"{carpeta}_{codigo}_{idioma}.png"
    if not destino.exists():
        datos = bajar(f"{LIMITLESS}/{carpeta}/{carpeta}_{codigo}_R_{idioma}_LG.png")
        destino.write_bytes(datos)
    return Image.open(destino).convert("RGBA")


def plana(img):
    fondo = Image.new("RGB", img.size, (128, 128, 128))
    fondo.paste(img, mask=img.split()[3])
    return fondo.resize((ANCHO, ALTO), Image.LANCZOS)


def huella(img):
    a = np.asarray(img.convert("RGB").resize((48, 66), Image.LANCZOS), dtype=np.float32)
    a -= a.mean((0, 1))
    return a.ravel() / np.linalg.norm(a)


def nombres_tcgdex(conjunto, idioma):
    datos = bajar_json(f"https://api.tcgdex.net/v2/{idioma}/sets/{conjunto}")
    return {c["localId"].lstrip("0") or "0": c["name"] for c in datos.get("cards", [])}


def limpio(nombre):
    """Quita el número y las notas que TCGplayer mete en el nombre."""
    nombre = re.sub(r"\s*\((30th Celebration|Cosmos Holo|Pokemon Center Exclusive)\)", "", nombre)
    return re.sub(r"\s+-\s+\S+$", "", nombre).strip()


def catalogo_base():
    """Una entrada por imagen distinta: (id, grupo, carpeta, código, nombreEN, producto)."""
    salida = []
    for p in cartas_del_grupo("principal"):
        n = numero(p).split("/")[0]
        codigo = n if n.isalpha() else f"{int(n):03d}"
        rareza = next((d["value"] for d in p["extendedData"] if d["name"] == "Rarity"), "")
        if rareza == "RGB Rare":
            grupo = "Mew RGB"
        elif rareza == "Pikachu Rare":
            grupo = "Pikachu especial"
        elif n.isdigit() and int(n) > 128:
            grupo = "Secreta"
        else:
            grupo = "Principal"
        salida.append(dict(id=f"30C-{codigo}", grupo=grupo, carpeta="30C", codigo=codigo,
                           num=numero(p), en=limpio(p["name"]), p=p["productId"]))
    for p in cartas_del_grupo("promo"):
        if "Pokemon Center Exclusive" in p["name"]:
            continue  # misma ilustración: se agrega como variante
        codigo = f"{int(numero(p)):03d}"
        salida.append(dict(id=f"MEP-{codigo}", grupo="Promo", carpeta="MEP", codigo=codigo,
                           num=f"MEP {codigo}", en=limpio(p["name"]), p=p["productId"]))
    for p in cartas_del_grupo("energia"):
        codigo = f"{int(numero(p)):03d}"
        salida.append(dict(id=f"MEE-{codigo}", grupo="Energía", carpeta="MEE", codigo=codigo,
                           num=f"MEE {codigo}", en=limpio(p["name"]), p=p["productId"]))
    return salida


def clasicas():
    """TCGplayer numera la Colección Clásica con el número original; la emparejamos por imagen."""
    productos = cartas_del_grupo("clasica")

    def foto_tcgplayer(p):
        destino = CACHE / f"tcgp_{p['productId']}.jpg"
        if not destino.exists():
            destino.write_bytes(bajar(
                f"https://tcgplayer-cdn.tcgplayer.com/product/{p['productId']}_in_1000x1000.jpg"))
        foto = Image.open(destino)
        # Las cartas horizontales vienen giradas respecto a Limitless: probamos los 4 giros.
        return [huella(foto.rotate(g, expand=True)) for g in (0, 90, 180, 270)]

    fotos = np.array([foto_tcgplayer(p) for p in productos])  # (productos, giros, n)
    refs = np.stack([huella(plana(imagen("30C", f"CC{i}", "EN"))) for i in range(1, 31)])
    parecido = np.einsum("in,jgn->ijg", refs, fotos).max(axis=2)
    asignado = {}
    for _ in range(30):  # el mejor par primero, sin repetir
        i, j = np.unravel_index(np.argmax(parecido), parecido.shape)
        asignado[int(i) + 1] = (productos[j], float(parecido[i, j]))
        parecido[i, :] = -9
        parecido[:, j] = -9
    salida = []
    for i in range(1, 31):
        p, s = asignado[i]
        salida.append(dict(id=f"30C-CC{i}", grupo="Colección Clásica", carpeta="30C", codigo=f"CC{i}",
                           num=f"CC{i} ({numero(p)})", en=limpio(p["name"]), p=p["productId"], s=s))
    return salida


def variantes_extra():
    """Mismo dibujo, otro producto y otro precio."""
    extra = {}
    for p in cartas_del_grupo("promo"):
        if "Pokemon Center Exclusive" in p["name"]:
            extra[f"MEP-{int(numero(p)):03d}"] = ("Sello Pokémon Center", p["productId"])
    for p in cartas_del_grupo("blister"):
        extra[f"30C-{int(numero(p).split('/')[0]):03d}"] = ("Holo cosmos (blíster)", p["productId"])
    return extra


def main():
    CACHE.mkdir(exist_ok=True)
    APP.mkdir(exist_ok=True)
    cartas = catalogo_base() + clasicas()
    cartas.sort(key=lambda c: c["id"])

    pares = [(c["carpeta"], c["codigo"], i) for c in cartas for i in ("EN", "ES")]
    with ThreadPoolExecutor(6) as hilos:
        list(hilos.map(lambda t: imagen(*t), pares))

    es = {s: nombres_tcgdex(s, "es") for s in ("30th", "30th-c", "mep", "mee")}

    def clave_nombre(n):
        return re.sub(r"\(.*?\)|\W", "", n).lower()

    en_clasicas = nombres_tcgdex("30th-c", "en")
    clasicas_es = {clave_nombre(n): es["30th-c"][k] for k, n in en_clasicas.items()}

    def nombre_es(c):
        cod = c["codigo"]
        if cod.startswith("CC"):  # TCGdex numera la Colección Clásica en otro orden
            return clasicas_es.get(clave_nombre(c["en"]), c["en"])
        conjunto = {"30C": "30th", "MEP": "mep", "MEE": "mee"}[c["carpeta"]]
        return es[conjunto].get(cod.lstrip("0"), c["en"])

    extra = variantes_extra()
    final = []
    for c in cartas:
        variantes = [{"n": "Normal", "p": c["p"]}]
        if c["id"] in extra:
            variantes.append({"n": extra[c["id"]][0], "p": extra[c["id"]][1]})
        final.append({"id": c["id"], "g": c["grupo"], "num": c["num"], "en": c["en"],
                      "es": nombre_es(c), "variantes": variantes})

    for viejo in APP.glob("ref-*.jpg"):
        viejo.unlink()
    por_hoja = COLS * FILAS
    for idioma in ("EN", "ES"):
        for h in range((len(cartas) + por_hoja - 1) // por_hoja):
            grupo = cartas[h * por_hoja:(h + 1) * por_hoja]
            hoja = Image.new("RGB", (COLS * ANCHO, FILAS * ALTO), (128, 128, 128))
            for k, c in enumerate(grupo):
                hoja.paste(plana(imagen(c["carpeta"], c["codigo"], idioma)),
                           ((k % COLS) * ANCHO, (k // COLS) * ALTO))
            hoja.save(APP / f"ref-{idioma.lower()}-{h}.jpg", quality=82)

    silueta, cajas = sello.localizar_todos(final, plana, imagen)
    for c in final:
        c["sello"] = cajas[c["id"]]

    plantillas = sello.modelos(plana, imagen)
    contra = {}
    for ident, url in CONTRA.items():
        destino = CACHE / f"contra_{ident}.png"
        if not destino.exists():
            destino.write_bytes(bajar(url))
        img = plana(Image.open(destino).convert("RGBA"))
        img.save(APP / f"contra-{ident}.jpg", quality=92)
        contra[ident] = sello.buscar(img, plantillas)[1]

    meta = {"contra": contra, "silueta": silueta, "ancho": ANCHO, "alto": ALTO, "cols": COLS, "porHoja": por_hoja, "cartas": final}
    (APP / "cartas.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")))

    peor = min((c for c in cartas if "s" in c), key=lambda c: c["s"])
    print(len(final), "cartas;", "emparejado clásico más flojo:", peor["num"], peor["en"], round(peor["s"], 3))
    from collections import Counter
    print(Counter(c["g"] for c in final))
    print("con logo del 30 comprobable:", sum(1 for c in final if c["sello"]))


if __name__ == "__main__":
    main()
