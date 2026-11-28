// The lesson as a PDF, the static companion of the HTML download (static/lesson_export.js): the board cannot
// move in a PDF, so it carries images of it instead. The final board goes large after the exercise, and next to
// each step goes the board as it was after that step (the static version of "Show on the board"). Built in the
// browser with pdfmake, loaded from cdnjs only when a student asks for a PDF; the text stays selectable.
// Everything the student or the model wrote goes in as plain text: pdfmake never reads it as markup.

const PDFMAKE_JS = {
    src: 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.23/pdfmake.min.js',
    integrity: 'sha512-9sbH2hd5es1juYCFXDxjDVLhUzPz63IttCCuJJb2sCvMjfI21lnLxYyGkASZMxSzZmMap1HWBEVPGnHKZ1Y44A==',
};
// The fonts are fetched here and checked against their hash (pdfmake reads them from the vfs passed to createPdf).
// Roboto (pdfmake's own) covers accents and the common math signs (² √ π ≤ ≥ ≈ ≠ ∞ ∫ ∑). It lacks arrows, set
// and logic signs, ℝ, ∠, ⊥, ∥, ✓... (they would print as boxes): those runs go in DejaVu Sans, fetched only when
// the lesson has one.
const PDFMAKE_FONTS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.23/fonts/Roboto';
const FONT_FILES = {
    'Roboto-Regular.ttf': { src: `${PDFMAKE_FONTS_URL}/Roboto-Regular.ttf`, sha256: 'a93f6bc56ef0349a4426b717c182482bb878534f31077ae5e1b2b4dae7a089d1' },
    'Roboto-Medium.ttf': { src: `${PDFMAKE_FONTS_URL}/Roboto-Medium.ttf`, sha256: '79a763229b01229cfd921a9a0108e58c162d045d828037e32c6fb85ed6f914be' },
    'DejaVuSans.ttf': {
        src: 'https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSans.ttf',
        sha256: '7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954',
    },
};
// No italics in the PDF; bold symbols use the regular DejaVu
const FONTS = {
    Roboto: { normal: 'Roboto-Regular.ttf', bold: 'Roboto-Medium.ttf', italics: 'Roboto-Regular.ttf', bolditalics: 'Roboto-Medium.ttf' },
    Symbols: { normal: 'DejaVuSans.ttf', bold: 'DejaVuSans.ttf', italics: 'DejaVuSans.ttf', bolditalics: 'DejaVuSans.ttf' },
};
// The code points Roboto lacks and DejaVu Sans has, in the math and symbol blocks (fontTools over both cmaps)
const SYMBOLS = '\\u2071\\u2090-\\u209c\\u2100-\\u218f\\u2190-\\u2201\\u2203-\\u2205\\u2207-\\u220e\\u2210\\u2213-\\u2219'
    + '\\u221b-\\u221d\\u221f-\\u222a\\u222c-\\u2247\\u2249-\\u225f\\u2261-\\u2263\\u2266-\\u23ff\\u25a0-\\u25ff\\u2700-\\u27ff'
    + '\\u2900-\\u2aff\\u{1d538}-\\u{1d56b}';
const SYMBOL_RE = new RegExp(`[${SYMBOLS}]`, 'u');
const SYMBOL_RUNS_RE = new RegExp(`([${SYMBOLS}]+)`, 'u');

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
// Base64 without its "data:...;base64," prefix, or '' when it is not base64
const cleanBase64 = (value) => {
    if (typeof value !== 'string') return '';
    const raw = value.replace(/^data:[^,]*,/, '');
    return BASE64_RE.test(raw) ? raw : '';
};

// TutorGebra's logo (the app's header lockup, indigo on transparent; 900 x 148 px), drawn in every page header
const LOGO_URL = '/static/images/tutorgebra-logo.png';
const LOGO_RATIO = 900 / 148;
const LOGO_HEIGHT = 17; // pt

// Words that say nothing about the exercise, left out of the file name (Spanish and English, without accents)
const FILLER_WORDS = new Set((
    'al algo algun alguna ante cada como con cual cuales cuando cuanto cuanta cuantos cuantas del desde donde dos '
    + 'ella ellas ellos entre esa esas ese eso esos esta estas este esto estos hay las les los mas mismo muy nos otra '
    + 'otro otros para pero por porque que quien quienes sea ser sin sobre son sus tambien tiene tienen una uno unos '
    + 'unas cada entonces luego ademas segun hasta tras mediante '
    + 'calcula calcular calculalo dibuja dibujar dibujalo grafica graficar graficalo traza trazar encuentra encontrar '
    + 'halla hallar resuelve resolver determina determinar explica explicar explicalo explicame muestra mostrar '
    + 'demuestra demostrar obten obtener usa usar usando utiliza compara comparar indica sabe saber parece parecen '
    + 'debe deben puede pueden quiero quieres necesito ayuda ayudame dado dada dados dadas siguiente siguientes '
    + 'ejercicio problema pregunta valor valores inventados ejemplo paso pasos '
    + 'and are can does find for from how into its not that the then this use using what when which why with '
    + 'draw calculate compute solve explain plot graph determine given following exercise problem values value step steps'
).split(' '));
const MAX_NAME_WORDS = 3;
const MAX_NAME_CHARS = 30;

const isoDay = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0')).join('-');

/**
 * A short file name made of the exercise's key words: "¿Cómo sabe una IA que «gato» se parece más a «tigre»...?"
 * gives tutorgebra-gato-tigre-coche.pdf. Without words (a photo) it is tutorgebra-<fallback>-<date>.pdf.
 */
export function pdfFileName(promptText, date, fallback) {
    const words = [];
    const candidates = (promptText || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/);
    for (const word of candidates) {
        if (word.length < 3 || /\d/.test(word) || FILLER_WORDS.has(word) || words.includes(word)) continue;
        if ([...words, word].join('-').length > MAX_NAME_CHARS) break;
        words.push(word);
        if (words.length === MAX_NAME_WORDS) break;
    }
    return words.length ? `tutorgebra-${words.join('-')}.pdf` : `tutorgebra-${fallback}-${isoDay(date)}.pdf`;
}

let logoLoading = null;
// The logo as a data URL; '' when it cannot be fetched (the header then writes the name)
function loadLogo() {
    if (!logoLoading) {
        logoLoading = (async () => {
            const response = await fetch(LOGO_URL);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return `data:image/png;base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`;
        })().catch((err) => {
            console.warn('Could not load the logo for the PDF', err);
            logoLoading = null;
            return '';
        });
    }
    return logoLoading;
}

// Same colours as the HTML download
const INK = '#1f2937', MUTED = '#6b7280', LINE = '#e5e7eb', BRAND = '#4f46e5', CODE = '#be185d';
const WARN_BG = '#fffbeb', WARN_LINE = '#f59e0b', WARN_INK = '#92400e';
const PAGE_WIDTH = 515; // A4 (595 pt) minus the side margins
const STEP_IMAGE_BOX = [200, 190]; // the board next to a step, fitted into this box (pt)

function loadScript({ src, integrity }) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.integrity = integrity;
        script.crossOrigin = 'anonymous';
        script.onload = resolve;
        script.onerror = () => {
            script.remove();
            reject(new Error(`Could not load ${src}`));
        };
        document.head.appendChild(script);
    });
}

const toHex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
function toBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

// The fonts fetched so far (file name -> base64), the vfs given to pdfmake
const vfs = {};
const fontLoads = {};
function loadFont(file) {
    if (!fontLoads[file]) {
        const { src, sha256 } = FONT_FILES[file];
        fontLoads[file] = (async () => {
            const response = await fetch(src);
            if (!response.ok) throw new Error(`Could not load ${src}: HTTP ${response.status}`);
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (toHex(await crypto.subtle.digest('SHA-256', bytes)) !== sha256) throw new Error(`Unexpected file at ${src}`);
            vfs[file] = toBase64(bytes);
        })().catch((err) => {
            delete fontLoads[file]; // a failed load (no connection) can be retried
            throw err;
        });
    }
    return fontLoads[file];
}

let pdfMakeLoading = null;
// pdfmake and the Roboto files, loaded once
export function loadPdfMake() {
    if (!pdfMakeLoading) {
        pdfMakeLoading = (async () => {
            await Promise.all([
                window.pdfMake ? null : loadScript(PDFMAKE_JS),
                loadFont('Roboto-Regular.ttf'),
                loadFont('Roboto-Medium.ttf'),
            ]);
            return window.pdfMake;
        })().catch((err) => {
            pdfMakeLoading = null;
            throw err;
        });
    }
    return pdfMakeLoading;
}

// DejaVu Sans for the symbols; false when it cannot be fetched (no connection): the symbols then print as boxes
async function loadSymbolFont() {
    try {
        await loadFont('DejaVuSans.ttf');
        return true;
    } catch (err) {
        console.warn('Could not load the symbol font for the PDF', err);
        return false;
    }
}

function boardImage(api, scale) {
    try {
        return cleanBase64(api.getPNGBase64(scale, false, 72));
    } catch (err) {
        console.error('Could not take the image of the board', err);
        return '';
    }
}

/**
 * Images of the board of the applet that played the lesson: `final` as the student sees it now (at twice the
 * resolution, it goes large) and `steps[i]` after step i, replaying the lesson the way the player does (reset,
 * then evalCommand). '' where a step leaves the board as it was (an explanation without a command, a number).
 * Synchronous, with repainting paused: the student never sees the replay and cannot start the player in the
 * middle of it, and it ends with the whole lesson on the board again.
 * commands: prepared for evalCommand (prepareCommand), one per step
 */
export function captureBoards(api, commands) {
    const final = boardImage(api, 2);
    const steps = [];
    const canPausePainting = typeof api.setRepaintingActive === 'function';
    if (canPausePainting) api.setRepaintingActive(false);
    try {
        api.reset();
        if (api.setErrorDialogsActive) api.setErrorDialogsActive(false); // in case reset() restores them
        let previous = '';
        for (const cmd of commands || []) {
            if (!cmd) {
                steps.push('');
                continue;
            }
            api.evalCommand(cmd);
            const image = boardImage(api, 1);
            steps.push(image && image !== previous ? image : '');
            if (image) previous = image;
        }
    } finally {
        if (canPausePainting) api.setRepaintingActive(true);
    }
    return { final, steps };
}

// Long commands without spaces ("Polygon((0,0),(4,0),(6,3))") may break after a comma or a bracket
const breakable = (text) => text.replace(/\S{28,}/g, (word) => word.replace(/([,(=+*/])/g, '$1​'));

// Text for pdfmake with its symbol runs in the symbol font (when it loaded)
const textWith = (symbols) => (text) => {
    if (!symbols || !SYMBOL_RE.test(text)) return text;
    return text.split(SYMBOL_RUNS_RE).filter(Boolean)
        .map((part) => (SYMBOL_RE.test(part) ? { text: part, font: 'Symbols' } : part));
};

// The board image in a thin frame (the board is white on a white page)
const framed = (node) => ({
    table: { widths: ['auto'], body: [[node]] },
    layout: {
        hLineColor: () => LINE, vLineColor: () => LINE, hLineWidth: () => 0.75, vLineWidth: () => 0.75,
        paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0,
    },
});
const centered = (node) => ({ columns: [{ width: '*', text: '' }, { width: 'auto', stack: [node] }, { width: '*', text: '' }] });

const stepLayout = {
    hLineColor: () => LINE, vLineColor: () => LINE, hLineWidth: () => 0.75, vLineWidth: () => 0.75,
    paddingLeft: () => 10, paddingRight: () => 10, paddingTop: () => 8, paddingBottom: () => 8,
};

/**
 * The PDF as a Blob.
 * lesson: { prompt, image (JPEG base64), date, model, checksFailed, steps: [{command, speech}], boards
 *           (captureBoards), lang }
 * t: the translation function of static/i18n.js
 */
export async function buildLessonPdf(pdfMake, lesson, t) {
    const steps = lesson.steps || [];
    const boards = lesson.boards || { final: '', steps: [] };
    const promptText = (lesson.prompt || '').trim();
    const firstLine = promptText.split('\n')[0];
    const title = firstLine ? (firstLine.length > 90 ? `${firstLine.slice(0, 88).trimEnd()}…` : firstLine) : t('export.photoTitle');
    const date = lesson.date instanceof Date ? lesson.date : new Date();
    const dateText = date.toLocaleString(lesson.lang || undefined, { dateStyle: 'long', timeStyle: 'short' });
    const photo = cleanBase64(lesson.image);
    const finalBoard = cleanBase64(boards.final);

    const written = [promptText, ...steps.flatMap((step) => [step.command || '', step.speech || ''])];
    const [symbols, logo] = await Promise.all([
        written.some((text) => SYMBOL_RE.test(text)) ? loadSymbolFont() : false,
        loadLogo(),
    ]);
    const rich = textWith(symbols);

    const content = [
        { text: rich(title), style: 'title' },
        { text: t('export.generated', { date: dateText }) + (lesson.model ? ` · ${t('export.model', { model: lesson.model })}` : ''), style: 'meta' },

        { text: t('export.exercise'), style: 'heading' },
    ];
    if (promptText) content.push({ text: rich(breakable(promptText)) });
    if (photo) content.push({ image: `data:image/jpeg;base64,${photo}`, fit: [PAGE_WIDTH, 300], margin: [0, 8, 0, 0] });

    if (lesson.checksFailed) {
        content.push({
            margin: [0, 14, 0, 0],
            table: { widths: ['*'], body: [[{ text: t('lesson.checksFailed'), color: WARN_INK, fillColor: WARN_BG }]] },
            layout: { ...stepLayout, hLineColor: () => WARN_LINE, vLineColor: () => WARN_LINE },
        });
    }

    // A heading never stays alone at the bottom of a page: it goes in one unbreakable block with what follows it
    if (finalBoard) {
        content.push({
            unbreakable: true,
            stack: [
                { text: t('export.board'), style: 'heading' },
                { text: t('pdf.boardNote'), style: 'meta', margin: [0, 0, 0, 8] },
                centered(framed({ image: `data:image/png;base64,${finalBoard}`, fit: [PAGE_WIDTH, 420] })),
            ],
        });
    }

    steps.forEach((step, index) => {
        const command = (step.command || '').trim();
        const text = {
            stack: [
                {
                    text: [
                        { text: `${index + 1}   `, bold: true, color: BRAND },
                        command ? { text: rich(breakable(command)), color: CODE, fontSize: 9 } : { text: t('export.explanation'), color: MUTED, fontSize: 9 },
                    ],
                },
                { text: rich(breakable(step.speech || '')), margin: [0, 4, 0, 0] },
            ],
        };
        const image = cleanBase64(boards.steps[index]);
        const card = {
            table: {
                widths: image ? ['*', STEP_IMAGE_BOX[0]] : ['*'],
                body: [image ? [text, { image: `data:image/png;base64,${image}`, fit: STEP_IMAGE_BOX, alignment: 'center' }] : [text]],
            },
            layout: stepLayout,
        };
        // The steps start on a new page after the final board; their heading goes with the first one
        content.push(index === 0
            ? { unbreakable: true, margin: [0, 0, 0, 8], pageBreak: finalBoard ? 'before' : undefined,
                stack: [{ text: t('export.steps'), style: 'heading' }, card] }
            : { unbreakable: true, margin: [0, 0, 0, 8], stack: [card] });
    });

    // Every page: the logo on the left, on the right the site (first page) or the lesson (the rest), and a rule
    const runningTitle = title.length > 64 ? `${title.slice(0, 62).trimEnd()}…` : title;
    const header = (page) => ({
        margin: [40, 22, 40, 0],
        stack: [
            {
                columns: [
                    logo
                        ? { image: 'logo', width: LOGO_HEIGHT * LOGO_RATIO, height: LOGO_HEIGHT }
                        : { text: 'TutorGebra AI', color: BRAND, bold: true, fontSize: 13, width: 'auto' },
                    {
                        text: page === 1 ? 'tutorgebra.com' : rich(runningTitle),
                        alignment: 'right', fontSize: 8.5, color: MUTED, margin: [16, 4.5, 0, 0],
                    },
                ],
            },
            { canvas: [{ type: 'line', x1: 0, y1: 9, x2: PAGE_WIDTH, y2: 9, lineWidth: 0.75, lineColor: LINE }] },
        ],
    });

    const doc = {
        pageSize: 'A4',
        pageMargins: [40, 70, 40, 48],
        info: { title: `${title} · TutorGebra`, author: 'TutorGebra', creator: 'TutorGebra' },
        defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.25, color: INK },
        styles: {
            title: { fontSize: 18, bold: true, margin: [0, 2, 0, 3] },
            meta: { fontSize: 9, color: MUTED },
            heading: { fontSize: 13, bold: true, margin: [0, 16, 0, 6] },
        },
        header,
        images: logo ? { logo } : {}, // by name: the file holds the logo once, not once per page
        footer: (page, pages) => ({
            margin: [40, 14, 40, 0],
            fontSize: 8.5,
            color: MUTED,
            columns: [
                { text: `${t('export.footer')} · ${dateText}` },
                { text: t('pdf.page', { n: page, total: pages }), alignment: 'right', width: 'auto' },
            ],
        }),
        content,
    };
    return new Promise((resolve, reject) => {
        try {
            pdfMake.createPdf(doc, null, FONTS, vfs).getBlob(resolve);
        } catch (err) {
            reject(err);
        }
    });
}
