import AsciiWaves from './components/AsciiWaves.js?v=12';
import FloatingBackground from './components/FloatingBackground.js?v=12';
import ExampleCarousel from './components/ExampleCarousel.js?v=12';
import CustomSelect from './components/CustomSelect.js?v=12';
import MiniAlert from './components/MiniAlert.js?v=13';
import Errors from './components/Errors.js?v=13';
import TalkingShapes from './components/TalkingShapes.js?v=1';
import { lang, t, setLang, translateProgress, LANGS } from './i18n.js?v=26';
import { evaluateLesson, prepareCommand, releaseDynamicZoom } from './ggb_evaluate.js?v=6';
import { buildLessonPage, lessonFileName, readBoard, saveFile } from './lesson_export.js?v=3';
import { buildLessonPdf, captureBoards, loadPdfMake, pdfFileName } from './lesson_pdf.js?v=4';

const { createApp, ref, shallowRef, computed, watch, nextTick, onMounted } = window.Vue;

const app = createApp({
    setup() {
        const apiKey = ref('');
        const showApiKeyModal = ref(false);

        // Terms of use: shown on the first visit, and again when TERMS_VERSION changes. No lesson starts until they
        // are accepted. Without browser storage (a private window) they are asked on every visit.
        const TERMS_VERSION = '2026-12-02';
        const readTermsAccepted = () => { try { return localStorage.getItem('termsAccepted') === TERMS_VERSION; } catch { return false; } };
        const termsAccepted = ref(readTermsAccepted());
        const showTerms = ref(!termsAccepted.value);
        const acceptTerms = () => {
            termsAccepted.value = true;
            showTerms.value = false;
            try { localStorage.setItem('termsAccepted', TERMS_VERSION); } catch { /* asked again next visit */ }
        };
        const prompt = ref('');
        const promptBox = ref(null);

        // Grow the prompt textarea with its content; past its CSS max-height it scrolls instead.
        const autoResize = () => {
            const el = promptBox.value;
            if (!el) return;
            el.style.height = 'auto'; // shrink back to rows="3" before measuring
            const borders = el.offsetHeight - el.clientHeight;
            el.style.height = `${el.scrollHeight + borders}px`;
            const maxHeight = parseFloat(getComputedStyle(el).maxHeight);
            el.style.overflowY = el.scrollHeight + borders > maxHeight ? 'auto' : 'hidden';
        };
        // Watching the model (not @input) also covers text set by the example carousel.
        watch(prompt, () => nextTick(autoResize));

        // Injected by the server in GET / from MAX_PROMPT_CHARS in app/security.py
        const MAX_PROMPT_CHARS = ref(window.TUTOR_CONFIG.maxPromptChars);
        const imageBase64 = ref(null);
        const imagePreview = ref(null);
        const ttsVoice = ref('auto');
        const edgeVoice = ref('es-MX-JorgeNeural');
        const useEdgeTts = ref(false);
        const selectedModel = ref('auto'); // Auto: Claude Sonnet 5.5 reads and classifies the exercise first, then solves it
        // "Explain more": the lesson explains the why of every step. Remembered per browser; storage may be blocked
        const readExplainMore = () => { try { return localStorage.getItem('explainMore') === '1'; } catch { return false; } };
        const explainMore = ref(readExplainMore());
        watch(explainMore, (on) => { try { localStorage.setItem('explainMore', on ? '1' : '0'); } catch { /* not remembered */ } });
        
        // Option labels are computed so they follow the UI language; voice and model names stay as-is.
        const gttsOptions = computed(() => [
            { value: 'auto', label: t('voice.auto') },
            { label: t('voice.spanishFemale'), options: [
                { value: 'es-es', label: 'Español (España)' },
                { value: 'es-com.mx', label: 'Español (México)' }
            ]},
            { label: t('voice.englishFemale'), options: [
                { value: 'en-us', label: 'English (US)' },
                { value: 'en-co.uk', label: 'English (UK)' }
            ]}
        ]);
        
        const edgeTtsOptions = computed(() => {
            const male = t('voice.male'), female = t('voice.female');
            return [
                { label: t('voice.spanish'), options: [
                    { value: 'es-MX-JorgeNeural', label: `Español (México) - Jorge (${male})` },
                    { value: 'es-MX-DaliaNeural', label: `Español (México) - Dalia (${female})` },
                    { value: 'es-ES-AlvaroNeural', label: `Español (España) - Alvaro (${male})` },
                    { value: 'es-ES-ElviraNeural', label: `Español (España) - Elvira (${female})` }
                ]},
                { label: t('voice.english'), options: [
                    { value: 'en-US-GuyNeural', label: `English (US) - Guy (${male})` },
                    { value: 'en-US-JennyNeural', label: `English (US) - Jenny (${female})` }
                ]}
            ];
        });
        
        const modelOptions = computed(() => [
            { value: 'auto', label: t('model.auto') },
            { value: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5' }
        ]);

        const toggleEdgeTts = () => { useEdgeTts.value = !useEdgeTts.value; };
        
        const isPromptOverLimit = computed(() => (prompt.value?.length || 0) > MAX_PROMPT_CHARS.value);
        const canGenerate = computed(() => {
            if (loading.value) return false;
            const hasText = !!(prompt.value && prompt.value.trim().length > 0);
            const hasImage = !!imageBase64.value;
            if (!hasText && !hasImage) return false;
            if (isPromptOverLimit.value) return false;
            return true;
        });

        const loading = ref(false);
        const loadingMessage = ref(''); // raw server message; shown through translateProgress
        const progressText = computed(() => translateProgress(loadingMessage.value) || t('progress.starting'));
        const loadingPercent = ref(0);
        const error = ref('');

        // Codes of app/provider.py -> explanation; an unknown code gets the generic one
        const providerReason = (code) => {
            const key = `provider.reason.${code}`;
            const text = t(key);
            return text === key ? t('provider.reason.provider') : text;
        };
        const steps = ref([]);
        const meta = ref({});
        // The lesson was generated, but the model provider had problems on the way (meta.provider_issues)
        const providerWarning = computed(() => {
            const issues = meta.value.provider_issues || [];
            return issues.length ? t('provider.warning', { reasons: issues.map(providerReason).join('; ') }) : '';
        });
        const sessionId = ref(null);
        // The exercise as it was sent (the student may edit the text box afterwards), for the downloaded lesson
        const lessonSource = ref(null);
        const downloadMenuOpen = ref(false); // the HTML / PDF choice under "Download lesson"
        const downloading = ref(''); // the format being created ('html' or 'pdf'), '' when none
        
        const appletLoaded = ref(false);
        const isPlaying = ref(false);
        const isFullscreen = ref(false);
        const currentStep = ref(0);
        const volume = ref(1.0);
        let currentAudio = null;
        // The step's audio element, for the talking shapes under the board (components/TalkingShapes.js)
        const voiceAudio = shallowRef(null);

        watch(volume, (newVol) => {
            if (currentAudio) {
                currentAudio.volume = newVol;
            }
        });
        let ggbAppletInstance = null;
        let resizeObserver = null;

        // Cleanup on tab close
        window.addEventListener('beforeunload', () => {
            if (sessionId.value) {
                navigator.sendBeacon(`/api/cleanup/${sessionId.value}`);
            }
        });

        // Dark Mode Logic
        const isDark = ref(localStorage.getItem('theme') === 'dark' || (!('theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches));

        if (isDark.value) {
            document.documentElement.classList.add('dark');
        }

        const toggleDarkMode = () => {
            isDark.value = !isDark.value;
            if (isDark.value) {
                document.documentElement.classList.add('dark');
                localStorage.setItem('theme', 'dark');
            } else {
                document.documentElement.classList.remove('dark');
                localStorage.setItem('theme', 'light');
            }
        };

        const toggleFullscreen = () => {
            isFullscreen.value = !isFullscreen.value;
        };

        // Must stay below MAX_IMAGE_B64_CHARS in app/main.py
        const MAX_IMAGE_B64_CHARS = 5_000_000;
        const MAX_IMAGE_DIMENSION = 1600;

        const handleImageUpload = (event) => {
            const file = event.target.files[0];
            event.target.value = ''; // allow re-selecting the same file
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                error.value = t('error.notImage');
                return;
            }

            const objectUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                // Downscale and re-encode as JPEG: keeps uploads small (cheaper vision tokens)
                // and under the server's body size limit, even for large phone photos.
                const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff'; // flatten transparent PNGs onto white
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

                const base64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
                if (base64.length > MAX_IMAGE_B64_CHARS) {
                    URL.revokeObjectURL(objectUrl);
                    error.value = t('error.imageTooLarge');
                    return;
                }
                imagePreview.value = objectUrl;
                imageBase64.value = base64;
            };
            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                error.value = t('error.imageUnreadable');
            };
            img.src = objectUrl;
        };

        const removeImage = () => {
            imagePreview.value = null;
            imageBase64.value = null;
        };

        const initGeoGebra = () => {
            if (appletLoaded.value) return;
            const container = document.getElementById('ggb-container');
            const params = {
                "appName": "classic",
                "width": container.clientWidth,
                "height": container.clientHeight || 700,
                "showToolBar": true,
                "showAlgebraInput": true,
                "showMenuBar": false,
                "language": "en", // GeoGebra API language
                // A rejected command must not open a "Please check your input" popup in front of the
                // student; executeGgbCommand logs it to the console instead
                "errorDialogsActive": false,
                // GeoGebra preloads every command module except "discrete" (ConvexHull, Voronoi...),
                // whose commands fail with "Discrete commands not loaded yet". No spaces in the list.
                "preloadModules": "advanced,prover,scripting,stats,cas,spatial,discrete",
                "appletOnLoad": (api) => {
                    ggbAppletInstance = api;
                    api.setErrorDialogsActive(false); // same as errorDialogsActive, in case reset() restores it
                    appletLoaded.value = true;
                    
                    let resizeTimeout;
                    resizeObserver = new ResizeObserver(entries => {
                        clearTimeout(resizeTimeout);
                        resizeTimeout = setTimeout(() => {
                            if (ggbAppletInstance) {
                                const rect = entries[0].contentRect;
                                if (rect.width > 0 && rect.height > 0) {
                                    ggbAppletInstance.setSize(rect.width, rect.height);
                                }
                            }
                        }, 150); // wait for rotation/animations to finish
                    });
                    resizeObserver.observe(container);
                }
            };
            const applet = new GGBApplet(params, true);
            applet.inject('ggb-element');
        };

        // Cloudflare Turnstile, the bot check of /api/run (app/turnstile.py). Each lesson sends one token, which works
        // once: after taking it the widget fetches the next one. The widget only shows itself when Cloudflare wants a
        // click ('interaction-only'). With no site key (local development without a secret) there is no check.
        const TURNSTILE_SITE_KEY = window.TUTOR_CONFIG.turnstileSiteKey || '';
        const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        const TURNSTILE_WAIT_MS = 30000; // time to solve an interactive check after pressing "Generate"
        const turnstileInteractive = ref(false); // the widget is asking for a click
        let turnstileWidget = null;
        let turnstileToken = ''; // a fresh token nobody has used yet
        let turnstileWaiter = null; // a lesson waiting for the next token
        let turnstileScript = null;

        const loadTurnstile = () => {
            if (window.turnstile) return Promise.resolve(window.turnstile);
            if (!turnstileScript) {
                turnstileScript = new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = TURNSTILE_SCRIPT; // Cloudflare asks to load it from its URL, never a copy
                    script.async = true;
                    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not start')));
                    script.onerror = () => {
                        turnstileScript = null; // blocked or offline: a later lesson tries again
                        script.remove();
                        reject(new Error('Could not load Turnstile'));
                    };
                    document.head.appendChild(script);
                });
            }
            return turnstileScript;
        };

        const onTurnstileToken = (token) => {
            const waiter = turnstileWaiter;
            turnstileWaiter = null;
            if (waiter) waiter(token);
            else turnstileToken = token;
        };

        // (Re)draws the widget, also when the theme or the language change (Turnstile cannot restyle a widget).
        // Draws run one after another, so a lesson started while the page loads cannot draw a second widget.
        let turnstileDrawing = Promise.resolve();
        const renderTurnstile = () => {
            turnstileDrawing = turnstileDrawing.catch(() => {}).then(drawTurnstile);
            return turnstileDrawing;
        };
        const drawTurnstile = async () => {
            if (!TURNSTILE_SITE_KEY) return;
            const api = await loadTurnstile();
            if (turnstileWidget !== null) api.remove(turnstileWidget);
            turnstileToken = '';
            turnstileInteractive.value = false;
            turnstileWidget = api.render('#turnstile-widget', {
                sitekey: TURNSTILE_SITE_KEY,
                action: 'lesson',
                appearance: 'interaction-only',
                size: 'flexible',
                theme: isDark.value ? 'dark' : 'light',
                language: lang.value,
                'refresh-expired': 'auto',
                callback: onTurnstileToken,
                'expired-callback': () => { turnstileToken = ''; },
                'error-callback': (code) => { console.warn('Turnstile error', code); }, // it retries by itself
                'before-interactive-callback': () => { turnstileInteractive.value = true; },
                'after-interactive-callback': () => { turnstileInteractive.value = false; },
            });
        };
        onMounted(() => renderTurnstile().catch((err) => console.error('Could not start Turnstile', err)));
        watch([isDark, lang], () => renderTurnstile().catch((err) => console.error('Could not start Turnstile', err)));

        // The token for one lesson ('' when there is no check). Throws, with a message for the student, when the
        // check cannot load (an ad blocker, no connection) or is not solved in time.
        const takeTurnstileToken = async () => {
            if (!TURNSTILE_SITE_KEY) return '';
            try {
                await loadTurnstile();
            } catch (err) {
                throw new Error(t('captcha.unavailable'));
            }
            await turnstileDrawing.catch(() => {});
            if (turnstileWidget === null) await renderTurnstile();
            let token = turnstileToken;
            turnstileToken = '';
            if (!token) {
                token = await new Promise((resolve) => {
                    const timer = setTimeout(() => {
                        turnstileWaiter = null;
                        resolve('');
                    }, TURNSTILE_WAIT_MS);
                    turnstileWaiter = (value) => {
                        clearTimeout(timer);
                        resolve(value);
                    };
                });
            }
            if (!token) throw new Error(t('captcha.pending'));
            window.turnstile.reset(turnstileWidget); // used: start on the next lesson's token
            return token;
        };

        const postJson = (url, body) => fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Tutor-Client': 'TutorGebraWeb'
            },
            body: JSON.stringify(body)
        });

        // Reads the SSE stream the server sends over a POST body (EventSource only does GET). Progress events
        // update the loading bar, an error event throws, and every other event goes to onEvent.
        const readEventStream = async (response, onEvent) => {
            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData.detail || t('error.server'));
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop(); // keep incomplete chunk

                for (let line of lines) {
                    line = line.trim();
                    if (!line.startsWith('data:')) continue;
                    const jsonStr = line.substring(5).trim();
                    if (!jsonStr) continue;

                    let data;
                    try {
                        data = JSON.parse(jsonStr);
                    } catch (err) {
                        console.error("Error parsing SSE JSON:", jsonStr, err);
                        continue;
                    }

                    if (data.status === 'error') {
                        // A provider failure comes with a code (app/provider.py) that the UI explains in its language
                        throw new Error(data.code
                            ? t('provider.fatal', { reason: providerReason(data.code) })
                            : (data.detail || t('error.generation')));
                    } else if (data.status === 'progress') {
                        loadingMessage.value = data.message;
                        loadingPercent.value = data.percent;
                    } else {
                        onEvent(data);
                    }
                }
            }
        };

        // The applet is created on the first lesson and loads in parallel with the generation
        const waitForApplet = (timeoutMs = 30000) => new Promise((resolve) => {
            const started = Date.now();
            const check = () => {
                if (appletLoaded.value) resolve(true);
                else if (Date.now() - started > timeoutMs) resolve(false);
                else setTimeout(check, 200);
            };
            check();
        });

        const startTutor = async () => {
            if (!termsAccepted.value) {
                showTerms.value = true;
                return;
            }
            // Clean up previous session if it exists
            if (sessionId.value) {
                navigator.sendBeacon(`/api/cleanup/${sessionId.value}`);
            }
            
            loading.value = true;
            loadingMessage.value = '';
            error.value = '';
            steps.value = [];
            meta.value = {};
            sessionId.value = null;
            lessonSource.value = null;
            const source = { prompt: prompt.value, image: imageBase64.value };
            pauseLesson();
            currentStep.value = 0;
            
            if (ggbAppletInstance) {
                ggbAppletInstance.reset();
            } else {
                initGeoGebra();
            }
            
            try {
                // 0. The bot check (Cloudflare Turnstile); usually its token is already waiting
                loadingMessage.value = 'Checking that you are not a robot...';
                const captchaToken = await takeTurnstileToken();

                // 1. Generate the lesson. It comes back signed, with its commands and the {name} placeholders to fill
                const request = {
                    prompt: source.prompt,
                    api_key: apiKey.value,
                    voice: useEdgeTts.value ? null : ttsVoice.value,
                    edge_voice: useEdgeTts.value ? edgeVoice.value : null,
                    image: source.image,
                    selected_model: selectedModel.value,
                    explain_more: explainMore.value
                };
                let lesson = null;
                await readEventStream(await postJson('/api/run', { ...request, turnstile_token: captchaToken }), (data) => {
                    if (data.status === 'evaluate') lesson = data;
                });
                if (!lesson) {
                    throw new Error(t('error.interrupted'));
                }

                // 2. Run it in GeoGebra without playing it, to read the values the board really computes.
                //    If the applet is not available the server falls back to its own (arithmetic only) values.
                loadingMessage.value = 'Checking the values on the board...';
                loadingPercent.value = lesson.percent || 30;
                let evaluation = { values: {}, failed: [] };
                if (await waitForApplet()) {
                    try {
                        evaluation = await evaluateLesson(ggbAppletInstance, lesson.commands, lesson.names);
                    } catch (err) {
                        console.error('Could not evaluate the lesson in GeoGebra; the server will use its own values', err);
                    }
                }

                // 2b. A check came out false on the board (often one only GeoGebra can compute, such as a circle
                //     tangent to every side): the method is probably wrong. One correction round, whose lesson
                //     is kept only if it breaks fewer checks. If it fails for any reason, the first lesson goes on.
                const falseChecks = (data, result) => (data.checks || []).filter((name) => result.values[name] === 0);
                const broken = falseChecks(lesson, evaluation);
                if (broken.length && lesson.repairable) {
                    console.warn('GeoGebra found these checks false, asking for a correction:', broken);
                    try {
                        loadingMessage.value = 'GeoGebra found a mistake in the lesson. Correcting it...';
                        const repairCaptcha = await takeTurnstileToken();
                        let repaired = null;
                        await readEventStream(await postJson('/api/run', {
                            ...request,
                            turnstile_token: repairCaptcha,
                            repair: { token: lesson.token, values: evaluation.values }
                        }), (data) => {
                            if (data.status === 'evaluate') repaired = data;
                        });
                        if (repaired) {
                            loadingMessage.value = 'Checking the values on the board...';
                            const second = await evaluateLesson(ggbAppletInstance, repaired.commands, repaired.names);
                            const stillBroken = falseChecks(repaired, second);
                            console.info(`Correction round: ${broken.length} false checks before, ${stillBroken.length} after`);
                            if (stillBroken.length < broken.length) {
                                lesson = repaired;
                                evaluation = second;
                            }
                        }
                    } catch (err) {
                        console.warn('The correction round failed; the first lesson goes on', err);
                    }
                }

                // 3. The server puts those values into the speeches and synthesizes the voice
                let completedSuccessfully = false;
                await readEventStream(await postJson('/api/voice', {
                    token: lesson.token,
                    values: evaluation.values,
                    failed: evaluation.failed
                }), (data) => {
                    if (data.status !== 'done') return;
                    completedSuccessfully = true;
                    steps.value = data.steps;
                    sessionId.value = data.session_id;
                    lessonSource.value = { ...source, date: new Date() };
                    if (data.meta) meta.value = data.meta;
                    // Check if GeoGebra finished loading
                    const checkAndPlay = setInterval(() => {
                        if (appletLoaded.value) {
                            clearInterval(checkAndPlay);
                            togglePlay();
                        }
                    }, 500);
                });

                if (!completedSuccessfully) {
                    throw new Error(t('error.interrupted'));
                }
            } catch (e) {
                error.value = e.message;
            } finally {
                loading.value = false;
            }
        };

        const currentTypedText = ref(null);
        
        let audioCtx = null;
        const playTypingSound = () => {
            if (!audioCtx) {
                audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            if (audioCtx.state === 'suspended') {
                audioCtx.resume();
            }
            
            const osc = audioCtx.createOscillator();
            const gainNode = audioCtx.createGain();
            
            // Tono corto y seco
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(300 + Math.random() * 100, audioCtx.currentTime);
            
            // Envolvente de volumen atado a volume.value
            const maxVol = 0.1 * volume.value;
            gainNode.gain.setValueAtTime(0, audioCtx.currentTime);
            gainNode.gain.linearRampToValueAtTime(maxVol, audioCtx.currentTime + 0.01);
            gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);
            
            osc.connect(gainNode);
            gainNode.connect(audioCtx.destination);
            
            osc.start(audioCtx.currentTime);
            osc.stop(audioCtx.currentTime + 0.05);
        };

        const typeCommand = (command, callback) => {
            currentTypedText.value = '';
            let i = 0;
            const typeChar = () => {
                if (!isPlaying.value) {
                    currentTypedText.value = null;
                    return;
                }
                if (i < command.length) {
                    currentTypedText.value += command.charAt(i);
                    playTypingSound();
                    i++;
                    setTimeout(typeChar, Math.random() * 40 + 30); // Human-like variable delay
                } else {
                    setTimeout(() => {
                        currentTypedText.value = null;
                        if (isPlaying.value) callback();
                    }, 500); // Dramatic pause before evaluating
                }
            };
            typeChar();
        };

        const executeGgbCommand = (rawCmd) => {
            if (!ggbAppletInstance || !rawCmd || rawCmd.trim() === '') return;
            const cmd = prepareCommand(rawCmd); // same preparation as the evaluation before the voice
            // evalCommand returns whether GeoGebra accepted the command (error dialogs are disabled)
            const accepted = ggbAppletInstance.evalCommand(cmd);
            if (!accepted) {
                console.warn('GeoGebra rejected command:', cmd);
            }
            releaseDynamicZoom(ggbAppletInstance, cmd); // the student keeps the mouse-wheel zoom after a lesson's ZoomIn
        };

        const playCurrentStep = () => {
            if (currentStep.value >= steps.value.length) {
                isPlaying.value = false;
                return;
            }
            
            const step = steps.value[currentStep.value];
            
            // Simular escritura primero
            typeCommand(step.command, () => {
                if (!isPlaying.value) return;
                
                // Al terminar de escribir, inyectarlo en GeoGebra
                executeGgbCommand(step.command);
                
                // Reproducir el audio inmediatamente después de inyectar el gráfico
                if (step.audio_url) {
                    currentAudio = new Audio(step.audio_url);
                    currentAudio.volume = volume.value;
                    voiceAudio.value = currentAudio;
                    currentAudio.onended = () => {
                        if (isPlaying.value) {
                            currentStep.value++;
                            setTimeout(playCurrentStep, 600); // pause between steps
                        }
                    };
                    currentAudio.play().catch(e => {
                        console.error("Audio blocked by browser, advancing automatically", e);
                        setTimeout(() => {
                            if (isPlaying.value) {
                                currentStep.value++;
                                playCurrentStep();
                            }
                        }, 2000);
                    });
                } else {
                    setTimeout(() => {
                        if (isPlaying.value) {
                            currentStep.value++;
                            playCurrentStep();
                        }
                    }, 1500);
                }
            });
        };

        const togglePlay = () => {
            if (currentStep.value >= steps.value.length) {
                currentStep.value = 0;
                if (ggbAppletInstance) ggbAppletInstance.reset();
            }
            
            isPlaying.value = !isPlaying.value;
            if (isPlaying.value) {
                playCurrentStep();
            } else {
                pauseLesson();
            }
        };
        
        const pauseLesson = () => {
            isPlaying.value = false;
            if (currentAudio) {
                currentAudio.pause();
            }
        };

        const resetLesson = () => {
            pauseLesson();
            currentStep.value = 0;
            if (ggbAppletInstance) ggbAppletInstance.reset();
        };

        // The lesson has played (or been stepped) to its last step, so the board holds the whole construction
        const lessonFinished = computed(() => steps.value.length > 0 && currentStep.value >= steps.value.length
            && !isPlaying.value && !loading.value);

        // The finished lesson, to read it again later: 'html' is a standalone page with the live board, the audio and
        // every step (static/lesson_export.js); 'pdf' is a static copy with an image of the board at each step
        // (static/lesson_pdf.js)
        const downloadLesson = async (format) => {
            if (!lessonFinished.value || !ggbAppletInstance || !lessonSource.value || downloading.value) return;
            downloading.value = format;
            try {
                const source = lessonSource.value;
                const lesson = {
                    ...source,
                    model: meta.value.model,
                    checksFailed: !!(meta.value.failed_checks && meta.value.failed_checks.length),
                    steps: steps.value,
                    commands: steps.value.map((step) => prepareCommand(step.command)),
                    lang: lang.value
                };
                if (format === 'pdf') {
                    let pdfMake;
                    try {
                        pdfMake = await loadPdfMake();
                    } catch (err) {
                        console.error('Could not load pdfmake', err);
                        error.value = t('download.pdfUnavailable');
                        return;
                    }
                    // The student may have restarted the lesson while pdfmake loaded: the board is no longer the whole lesson
                    if (!lessonFinished.value) return;
                    const boards = captureBoards(ggbAppletInstance, lesson.commands);
                    const pdf = await buildLessonPdf(pdfMake, { ...lesson, boards }, t);
                    saveFile(pdfFileName(source.prompt, source.date, t('export.fileFallback')), pdf, 'application/pdf');
                } else {
                    const board = await readBoard(ggbAppletInstance);
                    saveFile(lessonFileName(source.prompt, source.date, t('export.fileFallback')), buildLessonPage({ ...lesson, ...board }, t));
                }
                downloadMenuOpen.value = false;
            } catch (err) {
                console.error('Could not create the lesson file', err);
                error.value = t('download.failed');
            } finally {
                downloading.value = '';
            }
        };

        const nextStep = () => {
            pauseLesson();
            if (currentStep.value < steps.value.length) {
                const step = steps.value[currentStep.value];
                executeGgbCommand(step.command);
                currentStep.value++;
            }
        };

        return { 
            isDark, toggleDarkMode, showApiKeyModal, apiKey, prompt, promptBox, ttsVoice,
            showTerms, termsAccepted, acceptTerms,
            imageBase64, imagePreview, handleImageUpload, removeImage,
            useEdgeTts, edgeVoice, toggleEdgeTts, selectedModel, explainMore,
            gttsOptions, edgeTtsOptions, modelOptions,
            MAX_PROMPT_CHARS, isPromptOverLimit, canGenerate,
            loading, loadingMessage, loadingPercent, error, steps, meta, startTutor,
            appletLoaded, isPlaying, currentStep, togglePlay, resetLesson, nextStep,
            lessonFinished, downloadMenuOpen, downloading, downloadLesson,
            isFullscreen, toggleFullscreen, currentTypedText, volume,
            progressText, lang, LANGS, setLang, providerWarning, turnstileInteractive, voiceAudio
        };
    }
});

// Available in every template (root and components) as t('key')
app.config.globalProperties.t = t;

app.component('ascii-waves', AsciiWaves);
app.component('floating-background', FloatingBackground);
app.component('example-carousel', ExampleCarousel);
app.component('custom-select', CustomSelect);
app.component('mini-alert', MiniAlert);
app.component('errors', Errors);
app.component('talking-shapes', TalkingShapes);

app.mount('#app');
