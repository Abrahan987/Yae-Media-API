# Yae Media API

API pública para bots. Pasale el enlace a un video de YouTube, Instagram, Facebook o TikTok, o a un archivo público compatible, y recibís el archivo listo para enviar. Las rutas públicas se pueden usar sin cuenta ni clave.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Abrahan987/Yae-Media-API)

## Endpoints

| Método | Ruta | Respuesta |
| --- | --- | --- |
| GET | `/play?q=NOMBRE` | Busca por canción y artista, entrega MP3 directamente |
| GET | `/mp3?url=ENLACE` | MP3 de 128 kbps, `audio/mpeg` |
| GET | `/mp4?url=ENLACE` | Video MP4 con audio, H.264/AAC hasta 720p, `video/mp4` |
| GET | `/ig?url=ENLACE` | Video público de Instagram en MP4 |
| GET | `/fb?url=ENLACE` | Video público de Facebook en MP4 |
| GET | `/tt?url=ENLACE` | Video público de TikTok en MP4 sin marca de agua identificada |
| GET | `/brat?text=TEXTO` | Sticker WebP estático de 512 × 512 |
| GET | `/bratv?text=TEXTO` | Sticker WebP animado de 512 × 512 |
| GET | `/tools/emojimix?emoji1=😺&emoji2=✨` | Imagen PNG que combina dos emojis |
| GET | `/tools/country?country=Colombia` | Datos de un país en JSON |
| GET | `/tools/npmjs?package=axios` | Metadatos de un paquete de npm en JSON |
| GET | `/search/yt?query=Node.js%20tutorial` | Hasta cinco resultados de YouTube en JSON |
| GET | `/reacciones` | Categorías de reacciones con la cantidad de videos de cada una |
| GET | `/reacciones/enojo` | Lista de enlaces directos para la categoría `enojo` |
| GET | `/reacciones/enojo/aleatoria` | Enlace directo a un clip al azar de la categoría |
| GET | `/sfw/interaction?inter=angry` | Archivo MP4 al azar de la categoría |
| GET | `/sfw/interaction?inter=list` | JSON con los identificadores de interacciones admitidos |
| GET | `/nsfw` | Categorías +18 y cantidad de elementos configurados |
| GET | `/nsfw?categoria=tetas` | Enlace aleatorio de la categoría en JSON |
| GET | `/nsfw?categoria=tiktoknsfw` | MP4 aleatorio de TikTok preparado al pedirlo |
| GET | `/reacciones/archivos/ID.mp4` | Video del catálogo alojado por Yae. Admite `HEAD` y `Range` |
| GET | `/health` | `{"ok":true}` si la API está escuchando |
| GET | `/status` | Tiempo activo, estado por servicio y totales del catálogo |
| GET | `/dashboard` | Catálogo por categorías y probador de endpoints |
| GET | `/` | Dashboard para el navegador e índice JSON para clientes de la API |

También podés usar `/dl/ytmp3` y `/dl/ytmp4`. Se aceptan IDs y enlaces a videos individuales de YouTube, Shorts, YouTube Music y youtu.be. Usá `URL.searchParams.set('url', enlace)` para conservar la URL completa. Los mismos endpoints aceptan archivos HTTPS públicos de GitHub Raw, Wikimedia Upload, Google Cloud Storage (`storage.googleapis.com`), Cloudflare R2 (`pub-….r2.dev`) y W3C Media. El enlace debe apuntar al archivo, tener extensión de audio o video y responder directamente. Para crear un MP4 con sonido, la fuente debe tener una pista de video y una de audio.

Las descargas de audio y video admiten `HEAD` para consultar el tamaño y `Range` para reanudar una descarga.

## Descargas de redes sociales

Usá `/ig`, `/fb` o `/tt` con el enlace HTTPS a un video individual público que tengas permiso de descargar. Sus alias son `/dl/instagram`, `/dl/facebook` y `/dl/tiktok`. Cada ruta responde con el archivo `video/mp4` en la misma solicitud. También podés ingresarlo en **Laboratorio → Multimedia** en el panel.

```sh
curl -fG 'https://yae-media-api.onrender.com/tt' \
  --data-urlencode 'url=ENLACE_PUBLICO_DE_TIKTOK' -o tiktok.mp4
```

Instagram y Facebook usan la versión pública disponible. En TikTok se busca una variante sin marca de agua identificada por el extractor. Una marca incrustada en la versión original puede seguir visible.

El máximo es de 40 MiB por archivo y 30 minutos de duración. La descarga y preparación con yt-dlp tienen un plazo de 65 segundos dentro del límite general de 110 segundos. Si la plataforma restringe un video o aplica un límite, la API responde con JSON y un código HTTP en lugar de un MP4.

| HTTP | Error | Significado |
| --- | --- | --- |
| 400 | `invalid_social_url` | El enlace no pertenece a la plataforma de la ruta o no identifica un video compatible |
| 403 | `social_access` | La plataforma exige acceso o verificación |
| 404 | `social_not_found` | La publicación ya no está disponible |
| 413 | `social_too_large` | El archivo supera 40 MiB |
| 422 | `social_link_unresolved` | El enlace compartido requiere el enlace directo al video |
| 422 | `social_unavailable` | La plataforma no entregó un video compatible |
| 422 | `tiktok_clean_unavailable` | TikTok no ofreció una variante elegible |
| 429 | `social_rate_limited` | Alcanzó el límite del origen. Respetá `Retry-After` |
| 504 | `social_timeout` | Se agotó el tiempo de preparación en el origen |

## Stickers Brat

`text` admite hasta 160 caracteres y 20 palabras. El resultado es un archivo binario. `/tools/brat` y `/canvas/brat` son alias de `/brat` y devuelven WebP. `/canvas/bratvideo` devuelve MP4. FFmpeg y la fuente se instalan con el Dockerfile. La fuente incluye texto latino y acentos. La cobertura de emoji y otros alfabetos depende de la fuente instalada.

```sh
curl -f -G 'https://yae-media-api.onrender.com/bratv' \
  --data-urlencode 'text=hola Yae' -o bratv.webp
```

El catálogo de `/dashboard` agrupa las rutas de YouTube, redes sociales, stickers, reacciones, herramientas y estado. Abrí cualquier ruta para probarla. El probador muestra el código HTTP, la latencia, los datos de origen y caché cuando la API los entrega, y el progreso de los archivos con tamaño conocido. Podés cancelar una solicitud, inspeccionar el JSON, previsualizar el archivo y copiar la URL.

La cabecera sirve dos ilustraciones de la configuración del bot como archivos WebP. [Retrato original](https://raw.githubusercontent.com/IrokzDal/data/main/1789777142507.jpeg) · [Tarjeta original](https://raw.githubusercontent.com/IrokzDal/data/main/1789776770221.jpeg)

`/status` mide la disponibilidad local y reporta el estado del catálogo. Descargas externas, redes sociales y stickers figuran como `sin_verificar` en ese informe. Podés probar sus respuestas en el laboratorio. `/health` sigue disponible para los chequeos de Render.

## Mezcla de emojis

`/tools/emojimix` recibe un emoji por campo en `emoji1` y `emoji2` y devuelve `image/png`. En el laboratorio está dentro de **Stickers** y podés cargar un ejemplo con 😺 y ✨.

```sh
curl -fG 'https://yae-media-api.onrender.com/tools/emojimix' \
  --data-urlencode 'emoji1=😺' --data-urlencode 'emoji2=✨' -o emojimix.png
```

El PNG se compone con ilustraciones de [OpenMoji](https://openmoji.org/) 17.0.0. El arte y sus composiciones se comparten bajo [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## Consultas

Las rutas de **Laboratorio → Consultas** responden con JSON y se pueden usar sin clave. Usá `URL.searchParams.set()` para enviar nombres que incluyan espacios o caracteres como `@` y `/` en los paquetes de npm.

| Ruta | Parámetro principal | Alias |
| --- | --- | --- |
| `/tools/country` | `country` | `name`, `q` |
| `/tools/npmjs` | `package` | `query`, `q` |
| `/search/yt` | `query` | `q` |

Países acepta nombres en español o códigos ISO y responde con la ficha del país. Los datos vienen de [World Countries](https://github.com/mledoze/countries), mantenido por Mohammed Le Doze y distribuido bajo [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

npm devuelve los metadatos de la versión publicada como `latest` en el registro oficial. La búsqueda de YouTube devuelve `resultados` con hasta cinco objetos `{ id, title, duration, channel, url }`. `duration` se expresa en segundos o vale `null` cuando la fuente no la incluye.

## Reacciones

El catálogo `reactions.json` guarda los enlaces HTTPS directos por categoría. Los clips alojados por Yae se incluyen en el despliegue desde `reaction-clips/`.

`/reacciones` lista las categorías y `/reacciones/alegria` devuelve sus enlaces en `videos`. `/reacciones/alegria/aleatoria` devuelve `categoria`, `nombre` y un enlace en `video`. El alias `happy` también funciona en ambas rutas. El bot puede usar el enlace para enviar el archivo por WhatsApp. Cada consulta se resuelve con el catálogo guardado en el despliegue.

`/sfw/interaction?inter=angry` devuelve directamente un MP4 elegido al azar de la categoría. Acepta nombres como `alegría` o `chocar los cinco`, además de los alias existentes. El panel usa esta misma ruta con un campo para escribir la acción. `/sfw/interaction?inter=list` devuelve `{ "interacciones": [...] }` para consultar los identificadores.

Este catálogo se preparó con clips de [Stellar](https://api.stellarwa.xyz/) autorizados para su redistribución. Para incorporar más clips propios o con permiso, usá MP4 con H.264, conservá un nombre basado en la huella SHA-256 del archivo y agregá su enlace a la categoría correspondiente.

## Catálogo +18

`/nsfw` lista las categorías de imágenes y videos. `tetas` (también `tts`), `coreanas` y `hentai` devuelven un objeto con `categoria`, `imagen` y el `credito` si está configurado. `tiktoknsfw` (también `tiktok`) elige un enlace original del catálogo y usa el mismo ejecutor y la misma caché temporal que `/tt`. Devuelve el `video/mp4` completo en una sola solicitud y aplica los mismos errores de descarga. La categoría `girls` se conserva por compatibilidad. Las categorías vacías devuelven HTTP 404 con el código `nsfw_empty`.

El catálogo se incluye en `nsfw-catalog.json`, así que no hace falta cargar una variable en Render. Si ya tienes `NSFW_CATALOG_JSON`, sus enlaces se suman a los del archivo y los duplicados se eliminan. Las categorías de imagen aceptan URLs HTTPS directas o entradas con crédito. `tiktoknsfw` acepta enlaces originales a videos de TikTok. El bot puede incluir el crédito al reenviar una imagen.

```json
{"tetas":[{"imagen":"https://imagenes.example/archivo.webp","credito":"Autor · licencia"}],"coreanas":[],"girls":[],"hentai":[],"tiktoknsfw":[]}
```

## Descargas de YouTube

`/play`, `/mp3` y `/mp4` usan primero el servicio público de Stellar para los videos de YouTube. Yae recibe el archivo por partes y lo prepara con FFmpeg. Cuando la respuesta de audio contiene AAC, Yae la convierte a MP3 de 128 kbps. Para video entrega MP4 con H.264 y AAC. Los límites son 30 minutos y 40 MiB por archivo final. Usá estas rutas para contenido que tengas permiso de descargar y distribuir.

`X-Yae-Provider` indica qué proveedor entregó el archivo. Cuando una falla temporal impide que Stellar lo entregue, la API intenta con sus proveedores de respaldo. Si el proveedor exige acceso o limita las solicitudes, Yae devuelve ese estado. Los bots siguen pasando el enlace o ID. Para probar un servicio por separado, podés fijar `MEDIA_PROVIDER=savetube` o `MEDIA_PROVIDER=prexzy` en el entorno del servidor.

Para sumar Jere-API como proveedor de MP4, guardá su clave en `JERE_API_KEY` como variable privada del servidor. El selector aplica un límite local de 200 intentos por 24 horas y respeta la cuota de la cuenta de Jere, que puede compartirse con otras aplicaciones. [Plan gratuito de Jere-API](https://api.jerexd.my.id/buyplan)

```js
const endpoint = new URL('/mp4', 'https://yae-media-api.onrender.com')
endpoint.searchParams.set('url', enlace)
const response = await fetch(endpoint)
if (!response.ok) throw new Error(`Yae Media API respondió ${response.status}`)
const video = Buffer.from(await response.arrayBuffer())
await sock.sendMessage(jid, { video, mimetype: 'video/mp4' })
```

Los proveedores pueden limitar solicitudes o indicar que el contenido no está disponible. Yae deja descansar a cada proveedor según su `Retry-After`. Si recibís HTTP 429 en la API, respetá el tiempo de espera indicado.

En Render Free, el primer acceso después de un periodo de inactividad puede demorar cerca de un minuto mientras arranca el servicio. A esa espera se suma la preparación del archivo. Si SaveTube tarda, probá con un enlace directo a un vídeo corto para verificar la descarga.

### Sesión privada opcional con yt-dlp

Las rutas `/sesion/mp3?url=ID_O_ENLACE`, `/sesion/mp4?url=ID_O_ENLACE` y `/sesion/play?q=TITULO_O_ENLACE` permiten hacer solicitudes de YouTube directamente con yt-dlp y una sesión administrada por quien opera la API. Cada solicitud requiere `Authorization: Bearer <token>`. El bot debe guardar ese token en su configuración privada. Los archivos privados se eliminan después de la transferencia.

1. En **Environment → Secret Files** de Render, creá `youtube-cookies.txt` con una [exportación Netscape de tu sesión de YouTube](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies).
2. En **Environment Variables**, asigná `YOUTUBE_COOKIES_FILE` a `/etc/secrets/youtube-cookies.txt` y guardá un token base64url aleatorio de al menos 32 caracteres en `YOUTUBE_SESSION_TOKEN`.
3. Desplegá y probá desde el servidor del bot con un video que puedas descargar. Las rutas privadas tienen un trabajador, un máximo de 20 minutos de contenido y un plazo de preparación de 75 segundos. Los límites son 20 MiB para MP3 y 40 MiB para MP4.

```sh
curl -fG 'https://yae-media-api.onrender.com/sesion/mp3' \
  -H "Authorization: Bearer $YOUTUBE_SESSION_TOKEN" \
  --data-urlencode 'url=ID_DEL_VIDEO' -o audio.mp3
```

Si faltan las variables, la API devuelve `503 youtube_session_disabled`. Un archivo ausente o inválido devuelve `503 youtube_session_cookies`. Una solicitud sin un token válido devuelve `401 youtube_session_unauthorized`. YouTube puede pedir verificación o invalidar las cookies incluso con una sesión configurada. Guardá el archivo completo como [archivo secreto de Render](https://render.com/docs/docker-secrets).

## Play por nombre

Una sola petición devuelve el audio. Cualquier bot puede usarla sin cuenta ni clave. Para probar con la melodía original incluida en este repositorio, abrí [Yae Prueba en Render](https://yae-media-api.onrender.com/play?q=Yae%20Prueba).

```js
const endpoint = new URL('/play', 'https://yae-media-api.onrender.com')
endpoint.searchParams.set('q', args.join(' '))
await sock.sendMessage(jid, { audio: { url: endpoint.href }, mimetype: 'audio/mpeg' })
```

Para agregar música propia o con permiso de distribución, guardá `Artista - Título.mp3` o `.wav` en `tracks/` y desplegá el commit. La búsqueda admite cambios de mayúsculas, tildes y orden de palabras. Si hay varias coincidencias, la API devuelve `409 ambiguous_query` para que el usuario precise el título. Los MP3 del catálogo se sirven directamente y los WAV se convierten en el servidor.

Si la canción no está en el catálogo, Yae busca por título en Stellar y prepara el audio del primer resultado disponible. `/search/yt?query=TEXTO` usa el mismo buscador y devuelve hasta cinco resultados.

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

Por defecto se preparan dos archivos distintos a la vez. Ajustá `MEDIA_WORKERS` según la capacidad de tu instancia. Si ambos trabajadores están ocupados podés seguir descargando archivos en caché. Una solicitud nueva recibe `503` con `Retry-After` y se puede reintentar. Cada preparación tiene un plazo de 110 segundos. El intento con Stellar dispone de hasta 50 segundos dentro de ese plazo. En Render Free, un arranque en frío puede demorar la primera petición.

Los errores devuelven JSON con `error` y `message`. El bot debe comprobar el estado HTTP antes de tratar el cuerpo como audio o video. Si SaveTube rechaza la solicitud o reporta verificación en el origen, la API responde `502` con `savetube_access`.

| HTTP | Significado |
| --- | --- |
| 400 | Enlace de YouTube o archivo público inválido |
| 416 | El rango de bytes solicitado es inválido |
| 422 | Video privado, directo en curso, formato incompatible o video no disponible |
| 502 | YouTube no entregó el contenido, por ejemplo si restringe la IP del host |
| 503 | La instancia está ocupada o el disco está lleno |
| 504 | La preparación del archivo superó el tiempo disponible |

Para actualizar el extractor, cambiá `YTDLP_VERSION` en el Dockerfile y volvé a desplegar. Descargá contenido propio o que tengas permiso para reutilizar.

