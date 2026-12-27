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


def pagina(cartas, semilla, dureza, libre=False, exactas=False, lado=0.0, giro=0.0, pocas=None):
    """Con `exactas`, `cartas` son 9 (carta, idioma) que se colocan tal cual, sin huecos.
    `lado`: cuánto se ve de costado (0.2 = el lado lejano 20% más angosto). `giro`: grados del teléfono.
    `pocas`: número de cartas en la página; los demás bolsillos quedan vacíos, con sus costuras."""
    rnd = random.Random(semilla)
    w, h = 3 * CARTA_W + 4 * SEP, 3 * CARTA_H + 4 * SEP
    hoja = Image.new("RGB", (w, h), (24, 24, 28))
    verdad = []
    llenos = set(rnd.sample(range(9), pocas)) if pocas else None
    if pocas:
        d = ImageDraw.Draw(hoja)
        for k in range(9):
            x = SEP + (k % 3) * (CARTA_W + SEP)
            y = SEP + (k // 3) * (CARTA_H + SEP)
            d.rectangle((x - 9, y - 9, x + CARTA_W + 9, y + CARTA_H + 9), fill=(17, 17, 20), outline=(58, 58, 66), width=3)
    for k in range(9):
        x = SEP + (k % 3) * (CARTA_W + SEP)
        y = SEP + (k // 3) * (CARTA_H + SEP)
        vacio = k not in llenos if pocas else exactas and k >= len(cartas) or not exactas and rnd.random() < 0.08
        if vacio:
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
    if lado:  # visto desde un costado: un lado queda más lejos (más corto) y el otro eje se acorta
        eje = rnd.choice(["arriba", "abajo", "izq", "der"])
        t = rnd.uniform(0.6, 1.0) * lado
        x0, y0, x1, y1 = ox, oy, ox + nw, oy + nh
        cx, cy, dx, dy = (x0 + x1) / 2, (y0 + y1) / 2, nw / 2, nh / 2
        cerca, lejos, corto = 1.0, 1.0 - t, 1.0 - 0.6 * t
        if eje in ("arriba", "abajo"):
            a, b = (lejos, cerca) if eje == "arriba" else (cerca, lejos)
            destino = [(cx - dx * a, cy - dy * corto), (cx + dx * a, cy - dy * corto),
                       (cx + dx * b, cy + dy * corto), (cx - dx * b, cy + dy * corto)]
        else:
            a, b = (lejos, cerca) if eje == "izq" else (cerca, lejos)
            destino = [(cx - dx * corto, cy - dy * a), (cx + dx * corto, cy - dy * b),
                       (cx + dx * corto, cy + dy * b), (cx - dx * corto, cy + dy * a)]
    if giro:
        g = np.radians(rnd.uniform(-giro, giro))
        cx, cy = ox + nw / 2, oy + nh / 2
        destino = [(cx + (x - cx) * np.cos(g) - (y - cy) * np.sin(g), cy + (x - cx) * np.sin(g) + (y - cy) * np.cos(g))
                   for x, y in destino]
        ancho = max(p[0] for p in destino) - min(p[0] for p in destino)
        alto = max(p[1] for p in destino) - min(p[1] for p in destino)
        k = min(1.0, (W - 20) / ancho, (H - 20) / alto)  # que la página siga cabiendo
        destino = [(W / 2 + (x - cx) * k, H / 2 + (y - cy) * k) for x, y in destino]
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
    # Difíciles: de costado y girado; y páginas con 1, 2 o 3 cartas.
    for nombre, prefijo, base, extra in (("angulo", "a", 11000, lambda n: dict(lado=(0.12, 0.2, 0.3)[n % 3], giro=14)),
                                         ("pocas", "p", 13000, lambda n: dict(pocas=1 + n % 3, lado=0.08 * (n % 2), giro=5))):
        indice = []
        for n in range(30):
            dureza = (0.5, 1.0)[n % 2]
            foto, verdad = pagina(cartas, base + n, dureza, **extra(n))
            foto.save(SALIDA / f"{prefijo}{n:02d}.jpg", quality=80)
            indice.append({"archivo": f"paginas/{prefijo}{n:02d}.jpg", "dureza": dureza, "verdad": verdad})
        (SALIDA.parent / f"{nombre}.json").write_text(json.dumps(indice))
        print(len(indice), "páginas", nombre)


if __name__ == "__main__":
    main()
