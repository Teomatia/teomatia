// The brand mark's three shapes (Font Awesome "shapes": circle, triangle, square) as small characters under the board.
// While a step's voice plays, one of them talks: its mouth opens with the loudness of that very clip (decoded once
// into an envelope and read at audio.currentTime) and the other two look at it. One speaker per step, in turns.
// Decorative only: aria-hidden, and the lesson's audio element is only listened to, never routed through Web Audio.

const FPS = 60; // envelope frames per second of audio
const MAX_CACHED = 48;
const envelopes = new Map(); // audio data URL -> Float32Array of 0..1 per frame, or the Promise decoding it

// The clip's loudness per frame, scaled so normal speech spans 0..1 (95th percentile = fully open)
async function decodeEnvelope(src) {
    const comma = src.indexOf(',');
    if (!src.startsWith('data:') || comma < 0) throw new Error('Not an inline audio clip');
    const binary = atob(src.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new Offline(1, 1, 22050);
    const buffer = await new Promise((resolve, reject) => {
        const promise = ctx.decodeAudioData(bytes.buffer, resolve, reject);
        if (promise && promise.catch) promise.catch(reject); // modern browsers also return a promise
    });
    const data = buffer.getChannelData(0);
    const hop = buffer.sampleRate / FPS;
    const frames = Math.ceil(data.length / hop);
    const env = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
        const start = Math.floor(f * hop);
        const end = Math.min(data.length, Math.floor((f + 1) * hop));
        let sum = 0;
        for (let i = start; i < end; i++) sum += data[i] * data[i];
        env[f] = Math.sqrt(sum / Math.max(1, end - start));
    }
    const loud = Float32Array.from(env).sort()[Math.floor(frames * 0.95)] || 0;
    if (!loud) return env.fill(0);
    for (let f = 0; f < frames; f++) env[f] = Math.min(1, Math.max(0, (env[f] / loud - 0.12) / 0.75));
    return env;
}

function envelopeFor(src) {
    if (envelopes.has(src)) return envelopes.get(src);
    const job = decodeEnvelope(src).then(
        (env) => { envelopes.set(src, env); return env; },
        (err) => { console.warn('Talking shapes: could not read the clip, using a generic mouth', err); return null; }
    );
    envelopes.set(src, job);
    if (envelopes.size > MAX_CACHED) envelopes.delete(envelopes.keys().next().value);
    return job;
}

// Colours and the blink, once per page (a template cannot hold a <style>, and styles.css has no cache-busting query)
const CSS = `
.ts-c1 { fill: rgb(var(--color-primary-500)); }
.ts-c2 { fill: rgb(var(--color-primary-400)); stroke: rgb(var(--color-primary-400)); }
.ts-c3 { fill: rgb(var(--color-primary-600)); }
.dark .ts-c1 { fill: rgb(var(--color-primary-400)); }
.dark .ts-c2 { fill: rgb(var(--color-primary-300)); stroke: rgb(var(--color-primary-300)); }
.dark .ts-c3 { fill: rgb(var(--color-primary-500)); }
.ts-floor { fill: #111827; opacity: 0.1; }
.dark .ts-floor { fill: #000000; opacity: 0.35; }
.ts-ink { fill: #1f2937; }
.ts-smile { fill: none; stroke: #1f2937; stroke-width: 2.2; stroke-linecap: round; }
.ts-pupils { transition: transform 0.25s ease-out; }
.ts-eyes { transform-box: fill-box; transform-origin: center; animation: ts-blink 5s infinite; }
@keyframes ts-blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.1); } }
@media (prefers-reduced-motion: reduce) { .ts-eyes { animation: none; } .ts-pupils { transition: none; } }
`;
function ensureStyles() {
    if (document.getElementById('talking-shapes-css')) return;
    const style = document.createElement('style');
    style.id = 'talking-shapes-css';
    style.textContent = CSS;
    document.head.appendChild(style);
}

export default {
    props: {
        audio: { type: Object, default: null }, // the HTMLAudioElement of the step being spoken
        speaker: { type: Number, default: 0 }   // 0 circle, 1 triangle, 2 square
    },
    template: `
    <div class="flex justify-center" aria-hidden="true">
        <svg viewBox="0 0 216 64" class="h-10 w-auto overflow-visible select-none pointer-events-none">
            <!-- Circle -->
            <g data-shape>
                <ellipse class="ts-floor" cx="32" cy="61" rx="17" ry="2.2"/>
                <g data-bob>
                    <circle class="ts-c1" cx="32" cy="34" r="24"/>
                    <g class="ts-eyes" style="animation-duration: 4.6s">
                        <ellipse cx="25" cy="30" rx="5" ry="5.5" fill="#fff"/>
                        <ellipse cx="39" cy="30" rx="5" ry="5.5" fill="#fff"/>
                        <g class="ts-pupils"><circle class="ts-ink" cx="25" cy="30.5" r="2.6"/><circle class="ts-ink" cx="39" cy="30.5" r="2.6"/></g>
                    </g>
                    <path class="ts-smile" d="M27 41 Q32 45 37 41"/>
                    <ellipse class="ts-ink" data-mouth cx="32" cy="42" rx="5" ry="1" opacity="0"/>
                </g>
            </g>
            <!-- Triangle (rounded corners: a stroke of its own colour) -->
            <g data-shape transform="translate(76 0)">
                <ellipse class="ts-floor" cx="32" cy="61" rx="19" ry="2.2"/>
                <g data-bob>
                    <path class="ts-c2" d="M32 8 L57 54 L7 54 Z" stroke-width="8" stroke-linejoin="round"/>
                    <g class="ts-eyes" style="animation-duration: 6.1s; animation-delay: -2.2s">
                        <ellipse cx="26" cy="38" rx="4.4" ry="4.9" fill="#fff"/>
                        <ellipse cx="38" cy="38" rx="4.4" ry="4.9" fill="#fff"/>
                        <g class="ts-pupils"><circle class="ts-ink" cx="26" cy="38.5" r="2.3"/><circle class="ts-ink" cx="38" cy="38.5" r="2.3"/></g>
                    </g>
                    <path class="ts-smile" d="M28 46 Q32 49.5 36 46"/>
                    <ellipse class="ts-ink" data-mouth cx="32" cy="47" rx="4.5" ry="1" opacity="0"/>
                </g>
            </g>
            <!-- Square -->
            <g data-shape transform="translate(152 0)">
                <ellipse class="ts-floor" cx="32" cy="61" rx="18" ry="2.2"/>
                <g data-bob>
                    <rect class="ts-c3" x="9.5" y="13" width="45" height="45" rx="9"/>
                    <g class="ts-eyes" style="animation-duration: 5.3s; animation-delay: -3.9s">
                        <ellipse cx="25" cy="31" rx="5" ry="5.5" fill="#fff"/>
                        <ellipse cx="39" cy="31" rx="5" ry="5.5" fill="#fff"/>
                        <g class="ts-pupils"><circle class="ts-ink" cx="25" cy="31.5" r="2.6"/><circle class="ts-ink" cx="39" cy="31.5" r="2.6"/></g>
                    </g>
                    <path class="ts-smile" d="M27 43 Q32 47 37 43"/>
                    <ellipse class="ts-ink" data-mouth cx="32" cy="44" rx="5" ry="1" opacity="0"/>
                </g>
            </g>
        </svg>
    </div>
    `,
    created() {
        ensureStyles();
        this.reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.level = 0;      // smoothed mouth opening, 0..1
        this.env = null;     // envelope of the clip playing now (null: not decoded yet, or unreadable)
        this.raf = 0;
        this.talking = false;
        this.listening = null;
        this.onPlaying = () => this.start();
        this.onStop = () => this.stop();
    },
    mounted() {
        this.shapes = [...this.$el.querySelectorAll('[data-shape]')].map((g) => ({
            bob: g.querySelector('[data-bob]'),
            pupils: g.querySelector('.ts-pupils'),
            smile: g.querySelector('.ts-smile'),
            mouth: g.querySelector('[data-mouth]')
        }));
        this.follow(this.audio);
    },
    beforeUnmount() {
        this.follow(null);
    },
    watch: {
        audio(next) { this.follow(next); },
        speaker() { if (this.talking) this.pose(); }
    },
    methods: {
        // Listen to the step's audio element (and stop listening to the previous one)
        follow(audio) {
            if (this.listening) {
                this.listening.removeEventListener('playing', this.onPlaying);
                this.listening.removeEventListener('pause', this.onStop);
                this.listening.removeEventListener('ended', this.onStop);
            }
            this.stop();
            this.listening = audio;
            this.env = null;
            if (!audio) return;
            audio.addEventListener('playing', this.onPlaying);
            audio.addEventListener('pause', this.onStop);
            audio.addEventListener('ended', this.onStop);
            const src = audio.getAttribute('src') || '';
            const env = envelopeFor(src);
            if (env instanceof Float32Array) this.env = env;
            else env.then((ready) => { if (this.listening === audio) this.env = ready; });
            if (!audio.paused && !audio.ended) this.start();
        },
        start() {
            if (this.talking) return;
            this.talking = true;
            this.pose();
            this.raf = requestAnimationFrame(this.tick);
        },
        stop() {
            cancelAnimationFrame(this.raf);
            this.raf = 0;
            this.talking = false;
            this.level = 0;
            if (this.shapes) { this.draw(0); this.pose(); }
        },
        tick(now) {
            const audio = this.listening;
            if (!audio || audio.paused || audio.ended) { this.stop(); return; }
            let target;
            if (this.env) {
                target = this.env[Math.floor(audio.currentTime * FPS)] || 0;
            } else {
                const t = now / 1000; // until the clip is decoded (a few ms), or if it cannot be: a generic chatter
                target = Math.max(0, 0.45 + 0.45 * Math.sin(t * 17) * Math.sin(t * 5.3));
            }
            this.level += (target - this.level) * (target > this.level ? 0.55 : 0.3);
            this.draw(this.level);
            this.raf = requestAnimationFrame(this.tick);
        },
        // Who shows a mouth and where everyone looks: the listeners turn their eyes to the speaker
        pose() {
            this.shapes.forEach((shape, i) => {
                const speaking = this.talking && i === this.speaker;
                shape.smile.setAttribute('opacity', speaking ? '0' : '1');
                shape.mouth.setAttribute('opacity', speaking ? '1' : '0');
                const look = this.talking && !speaking ? Math.sign(this.speaker - i) * 1.6 : 0;
                shape.pupils.style.transform = `translate(${look}px, 0px)`;
                if (!speaking) shape.bob.removeAttribute('transform');
            });
        },
        draw(level) {
            const shape = this.shapes[this.speaker];
            if (!shape) return;
            shape.mouth.setAttribute('ry', (0.9 + 6 * level).toFixed(2));
            shape.mouth.setAttribute('rx', ((shape === this.shapes[1] ? 4.5 : 5) - level).toFixed(2));
            if (!this.reducedMotion) shape.bob.setAttribute('transform', `translate(0 ${(-1.8 * level).toFixed(2)})`);
        }
    }
};
