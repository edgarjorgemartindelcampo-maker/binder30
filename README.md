# Binder 30 Aniversario

Cámara en vivo (Safari, iPhone) que reconoce cartas del 30 aniversario y pone el precio encima de cada una,
con la suma de la página y del binder. Exporta a PDF (por páginas y por grupos) y a Excel.

Herramienta personal de aficionado, sin relación con Pokémon, Nintendo ni Creatures; las imágenes de las
cartas pertenecen a sus dueños. Precios: TCGplayer vía tcgcsv.com. Nombres: TCGdex. Imágenes de
referencia: Limitless TCG.

- `app/` — la página web. Se publica sola con GitHub Pages y actualiza precios cada día.
- `construir.py` — rehace el catálogo y las imágenes de referencia.
- `pruebas/` — aciertos con fotos simuladas y la app completa con una cámara simulada en movimiento.

## Cómo funciona

1. `detector.js` busca rectángulos con forma de carta, de cualquier tamaño y en cualquier parte.
2. `motor.js` encuentra las 4 esquinas de cada uno, la endereza y la compara con las imágenes de referencia.
3. `vivo.js` sigue cada carta cuadro por cuadro, para que el precio no se despegue al mover el teléfono.
4. `app.js` junta las cartas que se ven en páginas del binder y no cuenta dos veces la misma.

## Pruebas

    python3 pruebas/generar.py && python3 pruebas/por_carta.py && python3 pruebas/originales.py
    python3 pruebas/correr.py "pruebas/banco.html?juegos=libre,angulo,pocas,originales"
    python3 pruebas/e2e.py <carpeta de salida>

Al cambiar los scripts de `app/`, sube `VERSION` en `comun.js` y el `?v=` de `index.html`.

El precio en español es el de inglés por un porcentaje ajustable (estimación).
