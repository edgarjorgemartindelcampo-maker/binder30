"""Dónde está el logo del 30 aniversario en cada carta (para distinguirla de la original sin logo)."""
import numpy as np
from PIL import Image, ImageFilter

# (carpeta, código, caja del logo en la referencia de 180x252) de donde se toma cada modelo de logo
MODELOS = {"amarillo": ("30C", "CC2", (134, 102, 42, 32)), "colores": ("MEE", "009", (134, 198, 42, 32))}
ESCALAS = (0.85, 0.95, 1.0, 1.1, 1.2)


def modelos(plana, imagen):
    a = np.asarray(plana(imagen(*MODELOS["amarillo"][:2], "EN")).crop(_caja(MODELOS["amarillo"][2])), np.float32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    forma = ((r > 200) & (g > 160) & (b < 110)) | ((r > 160) & (g < 90) & (b < 90))  # amarillo y el "30" rojo
    forma = Image.fromarray((forma * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3))
    salida = []
    for nombre, (carpeta, codigo, caja) in MODELOS.items():
        img = plana(imagen(carpeta, codigo, "EN")).crop(_caja(caja))
        salida.append((img, forma))  # los dos logos tienen la misma silueta
    return salida


# Con menos de esto no hay logo chico que comprobar (los 30 Pikachu, Mew RGB y algunas energías
# traen dibujo exclusivo). Verificado a ojo sobre las 220 referencias.
UMBRAL = 0.45
HORIZONTALES = ("30C-CC16", "30C-CC17", "30C-CC22")


def localizar_todos(cartas, plana, imagen):
    """(silueta del logo como filas de 0/1, {id: [x, y, ancho, alto, giro] o None})."""
    plantillas = modelos(plana, imagen)
    cajas = {}
    for c in cartas:
        carpeta, codigo = c["id"].split("-", 1)
        giros = (0, 90, 270) if c["id"] in HORIZONTALES else (0,)
        nota, caja = buscar(plana(imagen(carpeta, codigo, "EN")), plantillas, giros)
        cajas[c["id"]] = caja if nota >= UMBRAL else None
    forma = np.asarray(plantillas[0][1]) > 127
    return ["".join("1" if v else "0" for v in fila) for fila in forma], cajas


def _caja(c):
    x, y, w, h = c
    return (x, y, x + w, y + h)


def buscar(carta, plantillas, giros=(0,)):
    """Mejor coincidencia (correlación con máscara) en la carta: (nota, [x, y, ancho, alto, giro])."""
    a = np.asarray(carta, np.float64).transpose(2, 0, 1)
    alto, ancho = a.shape[1:]
    forma_fft = (alto + 64, ancho + 64)
    fa = np.fft.rfft2(a, forma_fft)
    fa2 = np.fft.rfft2(a * a, forma_fft)
    mejor = (-1.0, None)
    for img, forma in plantillas:
        for giro in giros:
            for e in ESCALAS:
                t = img.rotate(giro, expand=True)
                m = forma.rotate(giro, expand=True)
                tam = (round(t.width * e), round(t.height * e))
                t = np.asarray(t.resize(tam, Image.Resampling.BILINEAR), np.float64).transpose(2, 0, 1)
                m = (np.asarray(m.resize(tam, Image.Resampling.BILINEAR)) > 127).astype(np.float64)
                th, tw = m.shape
                n = m.sum()
                t = (t - (t * m).sum((1, 2), keepdims=True) / n) * m
                corr = lambda f, k: np.fft.irfft2(f * np.conj(np.fft.rfft2(k, forma_fft)), forma_fft)[..., :alto - th + 1, :ancho - tw + 1]
                num = corr(fa, t).sum(0)
                var = (corr(fa2, m[None]) - corr(fa, m[None]) ** 2 / n).sum(0)
                nota = num / np.sqrt(np.maximum(var, 1.0) * (t * t).sum())
                y, x = np.unravel_index(np.argmax(nota), nota.shape)
                if nota[y, x] > mejor[0]:
                    mejor = (float(nota[y, x]), [int(x), int(y), tw, th, giro])
    return mejor
