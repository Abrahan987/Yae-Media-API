# Yae Media API

API pública para bots. Pasale un enlace de YouTube o un enlace directo a un archivo público compatible y recibís el archivo listo para enviar. No requiere cuenta, API key ni proveedores externos como Stellar o Ryuzei. El servicio no aplica cuotas por usuario, IP o día.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Abrahan987/Yae-Media-API)

## Endpoints

| Método | Ruta | Respuesta |
| --- | --- | --- |
| GET | `/play?q=NOMBRE` | Busca por canción y artista, entrega MP3 directamente |
| GET | `/mp3?url=ENLACE` | MP3 de 128 kbps, `audio/mpeg` |
| GET | `/mp4?url=ENLACE` | Video MP4 con audio, H.264/AAC hasta 720p, `video/mp4` |
| GET | `/brat?text=TEXTO` | Sticker WebP estático de 512 × 512 |
| GET | `/bratv?text=TEXTO` | Sticker WebP animado de 512 × 512 |
| GET | `/health` | `{"ok":true}` si la API está escuchando |
| GET | `/dashboard` | Estado de la API, ejemplos y pruebas desde el navegador |
| GET | `/` | Dashboard para el navegador e índice JSON para clientes de la API |

También podés usar `/dl/ytmp3` y `/dl/ytmp4`. Se aceptan enlaces a videos individuales de YouTube, Shorts, YouTube Music y youtu.be. Usá `URL.searchParams.set('url', enlace)` para conservar la URL completa. Los mismos endpoints aceptan archivos HTTPS públicos de GitHub Raw, Wikimedia Upload, Google Cloud Storage (`storage.googleapis.com`), Cloudflare R2 (`pub-….r2.dev`) y W3C Media. El enlace debe apuntar al archivo, tener extensión de audio o video y responder directamente. Esta opción funciona independientemente de YouTube. Para crear un MP4 con sonido, la fuente debe tener una pista de video y una de audio.

Las descargas de audio y video admiten `HEAD` para consultar el tamaño y `Range` para reanudar una descarga.

## Stickers Brat

`text` admite hasta 160 caracteres y 20 palabras. El resultado es un archivo binario. Para el plugin de stickers de Yae también están disponibles `/canvas/brat` (WebP) y `/canvas/bratvideo` (MP4). FFmpeg y la fuente se instalan con el Dockerfile. La fuente incluye texto latino y acentos. La cobertura de emoji y otros alfabetos depende de la fuente instalada.

```sh
curl -f -G 'https://yae-media-api.onrender.com/bratv' \
  --data-urlencode 'text=hola Yae' -o bratv.webp
```

El dashboard permite probar Brat, BratV, Play, MP3 y MP4 desde el navegador y descargar el resultado. Se abre en `/dashboard` o desde la raíz del servicio.

## Play por nombre

### Fuente SaveTube para el bot Yae

La integración de SaveTube se activa con `provider=savetube` en las rutas existentes. Enviá la variable privada `SAVETUBE_ACCESS_KEY` en la cabecera `x-yae-savetube-key`. El Blueprint de Render puede generar la clave y está disponible en **Environment** del servicio. Configurá el mismo valor como secreto en el alojamiento de Yae.

| Ruta GET | Entrada | Salida |
| --- | --- | --- |
| `/play?provider=savetube&q=...` | Nombre o enlace de YouTube | MP3 |
| `/mp3?provider=savetube&url=...` | Enlace de YouTube | MP3 |
| `/mp4?provider=savetube&url=...` | Enlace de YouTube | MP4 con audio |

También funcionan `/dl/ytmp3` y `/dl/ytmp4`. El catálogo local y los enlaces directos de orígenes admitidos conservan su resolución. Para títulos ajenos al catálogo, Yae hace una búsqueda pública antes de enviar el enlace a SaveTube. Cuando SaveTube devuelve pistas separadas, FFmpeg las une o convierte. Acepta hasta 30 minutos desde SaveTube y un máximo de 40 MiB por archivo final. Usa archivos temporales, caché interna y un número limitado de tareas simultáneas.

```js
const endpoint = new URL('/mp4', 'https://yae-media-api.onrender.com')
endpoint.searchParams.set('provider', 'savetube')
endpoint.searchParams.set('url', enlace)
const response = await fetch(endpoint, {
  headers: { 'x-yae-savetube-key': process.env.SAVETUBE_ACCESS_KEY }
})
if (!response.ok) throw new Error(`Yae Media API respondió ${response.status}`)
const video = Buffer.from(await response.arrayBuffer())
await sock.sendMessage(jid, { video, mimetype: 'video/mp4' })
```

La clave se usa entre Yae y su API. Las solicitudes a SaveTube llevan solo el enlace público. Las respuestas de SaveTube pueden presentar límites de velocidad, enlaces caducados o formatos no disponibles. Ante HTTP 429, el bot debe esperar el tiempo de `Retry-After`.

### Catálogo y búsqueda normal

Una sola petición devuelve el audio. Cualquier bot puede usarla sin cuenta ni clave. Para probar con la melodía original incluida en este repositorio, abrí [Yae Prueba en Render](https://yae-media-api.onrender.com/play?q=Yae%20Prueba).

```js
const endpoint = new URL('/play', 'https://yae-media-api.onrender.com')
endpoint.searchParams.set('q', args.join(' '))
await sock.sendMessage(jid, { audio: { url: endpoint.href }, mimetype: 'audio/mpeg' })
```

Para agregar música propia o con permiso de distribución, guardá `Artista - Título.mp3` o `.wav` en `tracks/` y desplegá el commit. La búsqueda admite cambios de mayúsculas, tildes y orden de palabras. Si hay varias coincidencias, la API devuelve `409 ambiguous_query` para que el usuario precise el título. Los MP3 del catálogo se sirven directamente y los WAV se convierten en el servidor.

Si la canción no está en el catálogo, el servidor busca por nombre en YouTube con yt-dlp e intenta obtener el primer resultado. Si YouTube requiere verificación, responde `502 source_verification`. Una búsqueda nunca devuelve el audio de demostración como sustituto. La API no usa intermediarios de descarga.

## Despliegue

Abrí **Deploy to Render**, elegí tu workspace y aplicá el Blueprint gratuito. Cuando Render marque el servicio como **Live**, usá la dirección HTTPS que aparece en el panel. La imagen incluye Node 24, FFmpeg y yt-dlp. No necesitás configurar claves.

Con Docker en tu equipo:

```sh
docker build -t yae-media-api .
docker run --rm -p 10000:10000 yae-media-api
```

Descargar Big Buck Bunny, el corto abierto de Blender con el servidor local:

```sh
curl -fLG 'http://localhost:10000/mp3' --data-urlencode 'url=https://www.youtube.com/watch?v=YE7VzlLtp-4' -o prueba.mp3
curl -fLG 'http://localhost:10000/mp4' --data-urlencode 'url=https://www.youtube.com/watch?v=YE7VzlLtp-4' -o prueba.mp4
```

Con un MP4 público de Sintel (Blender Foundation), alojado por MDN:

```sh
curl -fG 'http://localhost:10000/mp3' --data-urlencode 'url=https://raw.githubusercontent.com/mdn/learning-area/main/javascript/apis/video-audio/finished/video/sintel-short.mp4' -o sintel.mp3
```

## Ejemplo con Baileys

Dentro de tu comando, `base` es la URL de tu servicio, `enlace` es el video de YouTube y `jid` es el chat de destino. Baileys recibe la URL de descarga directamente.

```js
async function enviarMedia(sock, jid, base, enlace, formato) {
  const endpoint = new URL(formato === 'mp4' ? '/mp4' : '/mp3', base)
  endpoint.searchParams.set('url', enlace)
  const archivo = { url: endpoint.href }

  if (formato === 'mp4') {
    return sock.sendMessage(jid, { video: archivo, mimetype: 'video/mp4' })
  }

  return sock.sendMessage(jid, { audio: archivo, mimetype: 'audio/mpeg' })
}
```

## Rendimiento y respuestas de error

La primera solicitud prepara el archivo en disco y luego lo transmite por partes. El MP4 prioriza una pista que ya incluya audio para evitar conversiones, o combina pistas compatibles cuando es necesario. Las solicitudes simultáneas del mismo video y formato comparten el trabajo. La caché local conserva resultados recientes hasta 10 minutos, con un presupuesto de 256 MiB. Una descarga activa conserva su archivo hasta que termina de enviarse.

Por defecto se preparan dos archivos distintos a la vez. Ajustá `MEDIA_WORKERS` según la capacidad de tu instancia. Si ambos trabajadores están ocupados podés seguir descargando archivos en caché. Una solicitud nueva recibe `503` con `Retry-After` y se puede reintentar. Cada preparación tiene un plazo de ocho minutos. El ancho de banda y el espacio disponibles dependen del host. En Render Free, un arranque en frío puede demorar la primera petición.

Los errores devuelven JSON con `error` y `message`. El bot debe comprobar el estado HTTP antes de tratar el cuerpo como audio o video. Si YouTube pide verificación al servidor, la API responde `502` con `source_verification`.

| HTTP | Significado |
| --- | --- |
| 400 | Enlace de YouTube o archivo público inválido |
| 416 | El rango de bytes solicitado es inválido |
| 422 | Video privado, directo en curso, formato incompatible o video no disponible |
| 502 | YouTube no entregó el contenido, por ejemplo si restringe la IP del host |
| 503 | La instancia está ocupada o el disco está lleno |
| 504 | La preparación del archivo superó el tiempo disponible |

Para actualizar el extractor, cambiá `YTDLP_VERSION` en el Dockerfile y volvé a desplegar. Descargá contenido propio o que tengas permiso para reutilizar.
