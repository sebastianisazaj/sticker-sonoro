# Sticker Sonoro 🔊

Página web para preparar **stickers con audio** para WhatsApp: subes una imagen, subes (o grabas) un audio, y la página te entrega los dos archivos listos para juntarlos en WhatsApp en un par de toques.

**Sitio:** https://sebastianisazaj.github.io/sticker-sonoro/

## Cómo funciona

1. **Imagen**: se recorta a 512 × 512 px (el tamaño de un sticker), con forma libre, redondeada, círculo o corazón, borde blanco tipo sticker y texto opcional con 7 fuentes y tamaño ajustable. Se exporta en PNG con fondo transparente.
2. **Audio**: subes un MP3, M4A, WAV u OGG, usas el sonido de un video (MP4, MOV, WebM) o grabas tu voz. Eliges el tramo en la onda (máximo 9,9 s), con suavizado de entrada/salida y subida de volumen opcionales. Se exporta en MP3 mono 44,1 kHz a 128 kbps.
3. **Listo**: vista previa del sticker sonando, botones para guardar cada archivo y la guía para crearlo en WhatsApp:
   abrir un chat → stickers → **Crear sticker** → elegir la imagen → botón de **ondas de sonido** → importar el audio → enviar.
   Quien lo recibe lo toca para oírlo y lo puede guardar en **Favoritos**.

### ¿Por qué no hay botón «Añadir a WhatsApp»?

Un sticker con sonido no es un solo archivo. Según la ingeniería inversa publicada en GitHub, son dos archivos subidos por separado (un WebP y un audio Ogg Opus) enlazados dentro de un mensaje especial de WhatsApp (`audioStickerMessage`). Cuando una página o app comparte archivos con el menú de compartir, WhatsApp los recibe como una imagen y un audio sueltos. WhatsApp dice en [WhatsApp/stickers#1163](https://github.com/WhatsApp/stickers/issues/1163) que el audio para paquetes de terceros está en su hoja de ruta pero aún no está disponible.

Por eso el último paso se hace dentro de la app, y solo funciona si la cuenta ya tiene el botón de ondas de sonido (WhatsApp lo está activando por etapas).

## Privacidad

Todo corre en el navegador: la imagen y el audio no se suben a ningún servidor. Lo único que se descarga de internet son las fuentes (Google Fonts) y el codificador MP3 ([lamejs](https://github.com/zhuker/lamejs), LGPL), que se carga desde jsDelivr solo cuando hace falta. Si no carga, el audio se entrega en WAV.

## Desarrollo local

No hay que compilar nada. Sirve la carpeta con cualquier servidor estático:

```bash
python -m http.server 5178
```

y abre http://localhost:5178. Para grabar con el micrófono desde el celular se necesita HTTPS (GitHub Pages ya lo tiene).

## Estructura

```
index.html            página
css/styles.css        estilos (modo claro y oscuro)
js/app.js             flujo general, guardar/compartir
js/image-editor.js    recorte, forma, borde y texto de la imagen
js/audio-editor.js    carga, grabación, onda y recorte del audio
js/audio-export.js    render del tramo y codificación MP3/WAV
js/confetti.js        celebración al crear el sticker
assets/               ícono, favicon y vista previa para compartir
tools/                fuentes HTML de og.png e icon-180.png
```

Para regenerar `assets/og.png` (vista previa al compartir el enlace), con el servidor local corriendo:

```bash
msedge --headless=new --window-size=1200,630 --screenshot=assets/og.png http://127.0.0.1:5178/tools/og.html
```

---

Proyecto independiente, sin relación con WhatsApp ni Meta.
