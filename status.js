export function createStatus({ categorias }) {
  const startedAt = performance.now();
  const videos = categorias.reduce((total, categoria) => total + categoria.total, 0);
  const catalogo = { categorias: categorias.length, videos };
  const servicios = {
    api: { estado: 'operativo', rutas: ['/health', '/status'] },
    reacciones: {
      estado: videos > 0 ? 'operativo' : 'sin_contenido',
      rutas: ['/reacciones', '/reacciones/:id', '/reacciones/:id/aleatoria', '/sfw/interaction']
    },
    stickers: { estado: 'sin_verificar', rutas: ['/brat', '/bratv'] },
    descargas: { estado: 'sin_verificar', rutas: ['/play', '/mp3', '/mp4'] },
    redes: { estado: 'sin_verificar', rutas: ['/ig', '/fb', '/tt'] },
    herramientas: { estado: 'sin_verificar', rutas: ['/tools/emojimix', '/tools/country', '/tools/npmjs', '/search/yt'] }
  };

  return () => ({
    ok: true,
    estado: 'operativo',
    uptimeSegundos: Math.floor((performance.now() - startedAt) / 1000),
    verificadoEn: new Date().toISOString(),
    catalogo,
    servicios
  });
}
