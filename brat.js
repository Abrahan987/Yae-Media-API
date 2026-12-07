import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaError } from './media.js';
const maxCharacters = 160;
const maxWords = 20;
const cacheTtl = 10 * 60_000;
const maxCacheEntries = 32;
const maxJobs = 2;
const maxBytes = {
    static: 100_000,
    animated: 500_000,
    mp4: 1_000_000
};
const cache = new Map();
const pending = new Map();
let fontData;
function parseText(value) {
    if (typeof value !== 'string' || value.length > 640) {
        throw new MediaError(400, 'INVALID_TEXT', 'Envía un solo parámetro text de hasta 160 caracteres.');
    }
    const text = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if (!text || /\p{Cc}/u.test(text) || [...text].length > maxCharacters || text.split(' ').length > maxWords) {
        throw new MediaError(400, 'INVALID_TEXT', 'Usa entre 1 y 160 caracteres y hasta 20 palabras.');
    }
    return text;
}
function width(character) {
    if (/\p{Mark}/u.test(character))
        return 0;
    if (/[ ilIjt.,!|:;']/u.test(character))
        return 0.36;
    if (/[WM@%&mw]/u.test(character))
        return 1.02;
    if (/[^\u0000-\u024f]/u.test(character))
        return 1.18;
    return 0.72;
}
function wrap(text) {
    const rows = [];
    let line = '';
    let units = 0;
    let widest = 0;
    const pushLine = () => {
        if (!line)
            return;
        rows.push(line);
        widest = Math.max(widest, units);
        line = '';
        units = 0;
    };
    for (const word of text.split(' ')) {
        const characters = [...word];
        const total = characters.reduce((sum, character) => sum + width(character), 0);
        if (line && units + 0.36 + total > 13)
            pushLine();
        if (line) {
            line += ' ';
            units += 0.36;
        }
        for (const character of characters) {
            const next = width(character);
            if (units + next > 13)
                pushLine();
            line += character;
            units += next;
        }
    }
    pushLine();
    return { rows, widest };
}
async function font() {
    const configured = process.env.BRAT_FONT;
    const defaults = process.platform === 'win32'
        ? [join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'arial.ttf')]
        : ['/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];
    fontData ??= (async () => {
        for (const path of configured ? [configured] : defaults) {
            try {
                return await readFile(path);
            }
            catch { /* Try the next installed font. */ }
        }
        throw new MediaError(503, 'BRAT_FONT_UNAVAILABLE', 'No se encontró la fuente del generador.');
    })().catch(error => { fontData = undefined; throw error; });
    return fontData;
}
function runFfmpeg(args, cwd, deadline) {
    return new Promise((resolve, reject) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0)
            return reject(new MediaError(504, 'BRAT_TIMEOUT', 'El sticker tardó demasiado.'));
        const child = spawn(process.env.FFMPEG_BIN || 'ffmpeg', args, {
            cwd, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']
        });
        let killed = false;
        let unavailable = false;
        let details = '';
        child.stderr.on('data', (chunk) => { if (details.length < 1000)
            details += chunk.toString().slice(0, 1000); });
        const timeout = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, remaining);
        timeout.unref();
        child.once('error', () => { unavailable = true; });
        child.once('close', code => {
            clearTimeout(timeout);
            if (killed)
                return reject(new MediaError(504, 'BRAT_TIMEOUT', 'El sticker tardó demasiado.'));
            if (unavailable)
                return reject(new MediaError(503, 'BRAT_ENGINE_UNAVAILABLE', 'FFmpeg no está disponible.'));
            if (code !== 0) {
                if (process.env.BRAT_DEBUG === '1')
                    console.warn('FFmpeg brat:', details.slice(0, 1000));
                return reject(new MediaError(500, 'BRAT_RENDER_FAILED', 'No se pudo generar el sticker.'));
            }
            resolve();
        });
    });
}
async function render(text, format) {
    const directory = await mkdtemp(join(tmpdir(), 'yae-brat-'));
    const limit = Date.now() + 12_000;
    try {
        const words = text.split(' ');
        const full = wrap(text);
        const fontSize = Math.max(12, Math.floor(Math.min(96, 416 / full.widest, 410 / (full.rows.length * 1.24))));
        const lineSpacing = Math.max(2, Math.floor(fontSize * 0.14));
        const filters = [];
        const writes = [writeFile(join(directory, 'font.ttf'), await font())];
        const draw = (rows, enable) => {
            const file = `text-${filters.length}.txt`;
            writes.push(writeFile(join(directory, file), rows.join('\n')));
            const condition = enable ? `:enable='${enable}'` : '';
            filters.push(`drawtext=fontfile=font.ttf:textfile=${file}:expansion=none:fontcolor=black:fontsize=${fontSize}:line_spacing=${lineSpacing}:x=(w-tw)/2:y=(h-th)/2${condition}`);
        };
        // At 10 fps, display the completed sticker first, then reveal the words.
        const reveal = 7;
        const finalFrame = reveal + (words.length - 1) * 2;
        if (format === 'static')
            draw(full.rows);
        else {
            draw(full.rows, `lt(n,5)+gte(n,${finalFrame})`);
            for (let index = 0; index < words.length - 1; index++) {
                const start = reveal + index * 2;
                draw(wrap(words.slice(0, index + 1).join(' ')).rows, `between(n,${start},${start + 1})`);
            }
        }
        const results = await Promise.allSettled(writes);
        const failed = results.find(result => result.status === 'rejected');
        if (failed)
            throw failed.reason;
        const output = format === 'mp4' ? 'brat.mp4' : 'brat.webp';
        const common = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1',
            '-f', 'lavfi', '-i', 'color=c=0x8ACE00:s=512x512:r=10', '-vf', filters.join(','),
            '-frames:v', format === 'static' ? '1' : String(finalFrame + 10), '-an', '-threads', '1'];
        const encode = (quality) => runFfmpeg([...common, ...(format === 'mp4'
                ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
                : ['-c:v', format === 'animated' ? 'libwebp_anim' : 'libwebp', '-pix_fmt', 'yuv420p',
                    '-lossless', '0', '-quality', quality, '-compression_level', '4', '-loop', '0']), output], directory, limit);
        await encode('75');
        const path = join(directory, output);
        if (format !== 'mp4' && (await stat(path)).size > maxBytes[format])
            await encode('38');
        const { size } = await stat(path);
        if (!size || size > maxBytes[format])
            throw new MediaError(422, 'BRAT_TOO_LARGE', 'El sticker excede el tamaño permitido.');
        return await readFile(path);
    }
    finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 2 }).catch(() => { });
    }
}
export async function getBrat(value, format) {
    const text = parseText(value);
    const key = `${format}:${text}`;
    const now = Date.now();
    for (const [entryKey, entry] of cache)
        if (entry.expires <= now)
            cache.delete(entryKey);
    const entry = cache.get(key);
    if (entry) {
        cache.delete(key);
        cache.set(key, entry);
        return { data: entry.data, hit: true };
    }
    const shared = pending.get(key);
    if (shared)
        return { data: await shared, hit: true };
    if (pending.size >= maxJobs)
        throw new MediaError(429, 'BUSY', 'El generador de stickers está ocupado.');
    const job = render(text, format);
    pending.set(key, job);
    try {
        const data = await job;
        if (cache.size >= maxCacheEntries) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined)
                cache.delete(oldest);
        }
        cache.set(key, { data, expires: Date.now() + cacheTtl });
        return { data, hit: false };
    }
    finally {
        pending.delete(key);
    }
}
