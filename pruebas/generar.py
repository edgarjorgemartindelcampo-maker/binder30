#!/usr/bin/env python3
"""Páginas de binder sintéticas con respuestas conocidas, para medir aciertos.

Imita lo que estorba con el teléfono: bolsillos de plástico, reflejos, inclinación, desenfoque,
luz cálida, ruido y que la página no quede exacta en la guía.
"""
import json
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ))
from construir import imagen  # noqa: E402

SALIDA = RAIZ / "pruebas" / "paginas"
CARTA_W, CARTA_H, SEP = 330, 461, 22


def pagina(cartas, semilla, dureza, libre=False, exactas=False):
    """Con `exactas`, `cartas` son 9 (carta, idioma) que se colocan tal cual, sin huecos."""
    rnd = random.Random(semilla)
    w, h = 3 * CARTA_W + 4 * SEP, 3 * CARTA_H + 4 * SEP
    hoja = Image.new("RGB", (w, h), (24, 24, 28))
    verdad = []
    for k in range(9):
        x = SEP + (k % 3) * (CARTA_W + SEP)
        y = SEP + (k // 3) * (CARTA_H + SEP)
        if exactas and k >= len(cartas) or not exactas and rnd.random() < 0.08:  # bolsillo vacío
            verdad.append(None)
            continue
        c, idioma = cartas[k] if exactas else (rnd.choice(cartas), rnd.choice(["en", "es"]))
        if "archivo" in c:  # una imagen suelta (las originales sin logo, para las trampas)
            original = Image.open(c["archivo"]).convert("RGBA")
        else:
            original = imagen(*c["id"].split("-", 1), idioma.upper())
        img = original.resize((CARTA_W, CARTA_H), Image.LANCZOS)
        dx, dy = rnd.randint(-8, 8), rnd.randint(-8, 8)
        img = img.rotate(rnd.uniform(-1.8, 1.8) * dureza, expand=False, resample=Image.BICUBIC)
        hoja.paste(img, (x + dx, y + dy), img)
        verdad.append({"id": c["id"], "lang": idioma})

    # reflejos sobre el plástico
    brillo = Image.new("L", hoja.size, 0)
    d = ImageDraw.Draw(brillo)
    for _ in range(int(5 * dureza)):
        cx, cy = rnd.randint(0, w), rnd.randint(0, h)
        d.ellipse((cx - 160, cy - 50, cx + 160, cy + 50), fill=rnd.randint(50, 130))
    brillo = brillo.filter(ImageFilter.GaussianBlur(45))
    hoja = Image.composite(Image.new("RGB", hoja.size, (255, 255, 255)), hoja, brillo)

    # foto: encuadre imperfecto + perspectiva sobre una mesa
    W, H = 1440, 1920
    escala = 0.94 * min(W / w, H / h) * rnd.uniform(1 - 0.05 * dureza, 1 + 0.02 * dureza)
    nw, nh = w * escala, h * escala
    ox = (W - nw) / 2 + rnd.uniform(-20, 20) * dureza
    oy = (H - nh) / 2 + rnd.uniform(-20, 20) * dureza
    if libre:  # sin acomodar: más lejos y en cualquier parte del encuadre
        escala *= rnd.uniform(0.70, 1.0)
        nw, nh = w * escala, h * escala
        ox = rnd.uniform(10, max(11, W - nw - 10))
        oy = rnd.uniform(10, max(11, H - nh - 10))
    j = lambda: rnd.uniform(-16, 16) * dureza
    destino = [(ox + j(), oy + j()), (ox + nw + j(), oy + j()),
               (ox + nw + j(), oy + nh + j()), (ox + j(), oy + nh + j())]
    origen = [(0, 0), (w, 0), (w, h), (0, h)]
    A, b = [], []
    for (X, Y), (u, v) in zip(destino, origen):
        A.append([X, Y, 1, 0, 0, 0, -u * X, -u * Y])
        A.append([0, 0, 0, X, Y, 1, -v * X, -v * Y])
        b += [u, v]
    coef = np.linalg.solve(np.array(A, float), np.array(b, float))
    foto = hoja.transform((W, H), Image.PERSPECTIVE, list(coef), Image.BICUBIC, fillcolor=(120, 92, 66))
    if libre:  # teléfono chueco
        foto = foto.rotate(rnd.uniform(-4.5, 4.5), Image.BICUBIC, center=(ox + nw / 2, oy + nh / 2), fillcolor=(120, 92, 66))

    foto = ImageEnhance.Brightness(foto).enhance(rnd.uniform(1 - 0.3 * dureza, 1 + 0.15 * dureza))
    a = np.asarray(foto, np.float32) * np.array([1 + 0.08 * dureza, 1.0, 1 - 0.10 * dureza], np.float32)
    a += np.random.default_rng(semilla).normal(0, 5 * dureza, a.shape)
    foto = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    return foto.filter(ImageFilter.GaussianBlur(0.9 * dureza)), verdad


def main():
    SALIDA.mkdir(parents=True, exist_ok=True)
    cartas = json.loads((RAIZ / "app" / "cartas.json").read_text())["cartas"]
    for nombre, prefijo, base, libre in (("indice", "", 1000, False), ("libre", "l", 7000, True)):
        indice = []
        for n in range(30):
            dureza = (0.5, 1.0, 1.5)[n % 3]
            foto, verdad = pagina(cartas, base + n, dureza, libre)
            foto.save(SALIDA / f"{prefijo}{n:02d}.jpg", quality=80)
            indice.append({"archivo": f"paginas/{prefijo}{n:02d}.jpg", "dureza": dureza, "verdad": verdad})
        (SALIDA.parent / f"{nombre}.json").write_text(json.dumps(indice))
        print(len(indice), "páginas", nombre)


if __name__ == "__main__":
    main()
