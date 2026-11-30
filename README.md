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

Por eso, desde el celular, el último paso se hace dentro de la app, y solo funciona si la cuenta ya tiene el botón de ondas de sonido (WhatsApp lo está activando por etapas).

## Extensión para WhatsApp Web (enviar con sonido desde el computador)

La carpeta [`extension/`](extension) es una extensión de Chrome/Edge (Manifest V3) que envía el sticker **con su audio enlazado**, aunque la cuenta no tenga el botón de ondas:

1. La página genera el formato nativo ([`js/wa-format.js`](js/wa-format.js)): WebP animado de 512 × 512 con metadatos EXIF `0x5741` (incluye `sound-sha256`) y audio Ogg Opus mono a 48 kHz.
2. [`page-bridge.js`](extension/page-bridge.js) pasa los archivos al service worker, que abre o enfoca la pestaña de WhatsApp Web.
3. [`wa-sender.js`](extension/wa-sender.js), dentro de WhatsApp Web y con tu sesión, sube el audio cifrado, envía el sticker con `stickerAudio` a tu chat contigo mismo y abre **Reenviar**. En el celular, lo tocas y eliges **Añadir a Favoritos**.

**Instalación:** descarga [`descargas/sticker-sonoro-extension.zip`](descargas/sticker-sonoro-extension.zip), descomprímelo, abre `chrome://extensions` (o `edge://extensions`), activa **Modo de desarrollador** y toca **Cargar descomprimida**.

**Avisos:**
- No es oficial. Usa módulos internos de WhatsApp Web y activa solo en tu pestaña las banderas de stickers con sonido. WhatsApp podría restringir cuentas que usan extensiones no oficiales, y una actualización de WhatsApp Web puede romperla.
- Solo actúa en esta página y en `web.whatsapp.com`. No envía datos a servidores propios.
- La forma de enviar stickers con sonido se basa en la ingeniería inversa pública de proyectos como [raditted/whatsapp-sound-sticker](https://github.com/raditted/whatsapp-sound-sticker) y [4x4Tools-Wa-Audio-Stickers](https://github.com/Insider4444/4x4Tools-Wa-Audio-Stickers). El código de esta extensión es propio.

Para regenerar el ZIP después de cambiar la extensión: `python tools/build-extension-zip.py`.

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
