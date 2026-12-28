import {
    clearAlarmNotifications,
    removeAlarmNotification,
    showSoundAlarmNotification
} from './notifications.js';

const DEFAULT_MAX_QUEUE_SIZE = 5;
const AUDIO_LOAD_TIMEOUT_MS = 5_000;
const MAX_PLAYBACK_MS = 7 * 60 * 1_000;
const PREVIEW_DURATION_MS = 7_500;

function backgroundTimers() {
    const custom = globalThis.window?.__DTKIT_BACKGROUND_TIMERS__;
    if (custom) return custom;
    return {
        setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
        clearTimeout: handle => globalThis.clearTimeout(handle)
    };
}

function audioMimeType(filePath) {
    const extension = String(filePath || '').toLowerCase().split('.').pop();
    return {
        wav: 'audio/wav',
        mp3: 'audio/mpeg',
        ogg: 'audio/ogg',
        m4a: 'audio/mp4'
    }[extension] || 'audio/wav';
}

export function enqueueUniqueAudioTask(queue, currentTaskId, task, maxSize = DEFAULT_MAX_QUEUE_SIZE) {
    if (currentTaskId === task.id || queue.some(item => item.id === task.id)) {
        return { queue: [...queue], added: false };
    }
    const nextQueue = [...queue, task];
    if (nextQueue.length > maxSize) nextQueue.shift();
    return { queue: nextQueue, added: true };
}

export class AlarmAudioManager {
    constructor({ maxQueueSize = DEFAULT_MAX_QUEUE_SIZE } = {}) {
        this.maxQueueSize = maxQueueSize;
        this.availableFiles = [];
        this.queue = [];
        this.processing = false;
        this.currentController = null;
        this.controllers = new Map();
        this.blobUrls = new Set();
        this.previewAudio = null;
        this.previewBlobUrl = null;
        this.previewTimeout = null;
        this.previewPath = '';
        this.previewEndedHandler = null;
        this.previewListener = null;
        this.previewGeneration = 0;
    }

    setPreviewListener(listener) {
        this.previewListener = typeof listener === 'function' ? listener : null;
    }

    emitPreviewChange() {
        this.previewListener?.(this.previewPath);
    }

    get isPlaying() {
        return Boolean(this.currentController && !this.currentController.stop);
    }

    get hasActiveAudio() {
        return this.isPlaying || this.queue.length > 0;
    }

    async loadAvailableFiles() {
        if (!window.__TAURI__) {
            this.availableFiles = [{ name: '默认提示音', path: '', size: 0 }];
            return this.availableFiles;
        }
        this.availableFiles = await window.__TAURI__.core.invoke('scan_audio_files');
        return this.availableFiles;
    }

    async openAudioFolder() {
        if (!window.__TAURI__) throw new Error('此功能需要在 Tauri 环境中使用');
        await window.__TAURI__.core.invoke('open_audio_folder');
    }

    async preview(filePath) {
        this.stopPreview();
        if (!filePath) return;

        const generation = ++this.previewGeneration;
        const audio = new Audio();
        const convertedPath = await this.convertPath(filePath);
        if (generation !== this.previewGeneration) {
            this.revokeBlobUrl(convertedPath);
            return;
        }

        this.previewAudio = audio;
        this.previewPath = String(filePath);
        this.previewBlobUrl = convertedPath.startsWith('blob:') ? convertedPath : null;
        const onEnded = () => {
            if (generation === this.previewGeneration) this.stopPreview();
        };
        this.previewEndedHandler = onEnded;
        audio.addEventListener?.('ended', onEnded);
        audio.preload = 'auto';
        audio.src = convertedPath;
        // Match the regular and native background alarm volume.
        audio.volume = 0.7;
        this.emitPreviewChange();
        try {
            await audio.play();
        } catch (firstError) {
            if (generation !== this.previewGeneration) return;
            let recovered = false;
            if (!convertedPath.startsWith('blob:') && window.__TAURI__) {
                try {
                    const blobUrl = await this.loadAudioBlobUrl(filePath);
                    if (generation !== this.previewGeneration) {
                        this.revokeBlobUrl(blobUrl);
                        return;
                    }
                    if (blobUrl) {
                        this.previewBlobUrl = blobUrl;
                        audio.src = blobUrl;
                        audio.load?.();
                        await audio.play();
                        recovered = true;
                    }
                } catch {
                    recovered = false;
                }
            }
            if (!recovered) {
                if (generation !== this.previewGeneration) return;
                this.stopPreview();
                throw firstError;
            }
        }
        if (generation !== this.previewGeneration) return;
        this.previewTimeout = setTimeout(() => {
            if (generation === this.previewGeneration) this.stopPreview();
        }, PREVIEW_DURATION_MS);
    }

    stopPreview() {
        this.previewGeneration++;
        const hadPreview = Boolean(this.previewPath);
        this.previewPath = '';
        if (this.previewTimeout) clearTimeout(this.previewTimeout);
        this.previewTimeout = null;
        if (this.previewAudio) {
            if (this.previewEndedHandler) {
                this.previewAudio.removeEventListener?.('ended', this.previewEndedHandler);
            }
            this.previewEndedHandler = null;
            this.previewAudio.pause();
            this.previewAudio.src = '';
            this.previewAudio = null;
        } else {
            this.previewEndedHandler = null;
        }
        if (this.previewBlobUrl) this.revokeBlobUrl(this.previewBlobUrl);
        this.previewBlobUrl = null;
        if (hadPreview) this.emitPreviewChange();
    }

    async play(task) {
        const result = enqueueUniqueAudioTask(
            this.queue,
            this.currentController?.taskId,
            task,
            this.maxQueueSize
        );
        this.queue = result.queue;
        if (!result.added) return false;
        await this.processQueue();
        return true;
    }

    async processQueue() {
        if (this.processing || this.currentController) return;
        this.processing = true;
        try {
            while (this.queue.length > 0 && !this.currentController) {
                const task = this.queue.shift();
                if (await this.startTaskAudio(task)) break;
            }
        } finally {
            this.processing = false;
        }
    }

    detachControllerAudio(controller) {
        if (controller.audio) {
            if (controller.onError) controller.audio.removeEventListener?.('error', controller.onError);
            controller.onError = null;
            controller.audio.pause();
            controller.audio.loop = false;
            controller.audio.src = '';
            controller.audio.load?.();
            controller.audio = null;
        }
        if (controller.blobUrl) {
            this.revokeBlobUrl(controller.blobUrl);
            controller.blobUrl = null;
        }
    }

    async attemptWebAudio(controller, task, src) {
        this.detachControllerAudio(controller);
        const audio = new Audio();
        controller.audio = audio;
        controller.blobUrl = src.startsWith('blob:') ? src : null;
        audio.preload = 'auto';
        audio.src = src;
        audio.volume = 0.7;
        audio.loop = true;
        if (audio.readyState < 2) audio.load?.();

        await this.waitUntilPlayable(audio, { signal: controller.loadAbortController.signal });
        if (controller.stop) return false;
        await audio.play();
        if (controller.stop) return false;

        controller.onError = error => {
            console.error(`[AlarmClock] 音频播放中断: ${task.config.audioName || '默认提示音'}`, error);
            this.cleanupController(controller);
        };
        audio.addEventListener?.('error', controller.onError);
        return true;
    }

    async startTaskAudio(task) {
        const audioPath = task.config?.audioPath;
        if (!audioPath) return false;
        this.stopPreview();

        const controller = {
            taskId: task.id,
            taskName: task.name,
            audio: null,
            blobUrl: null,
            nativeAudio: false,
            timeoutId: null,
            timers: backgroundTimers(),
            loadAbortController: new AbortController(),
            onError: null,
            stop: false,
            cleaned: false
        };
        this.currentController = controller;
        this.controllers.set(task.id, controller);

        try {
            controller.timeoutId = controller.timers.setTimeout(
                () => this.cleanupController(controller),
                MAX_PLAYBACK_MS
            );

            void showSoundAlarmNotification(
                task,
                () => this.cleanupController(controller),
                () => !controller.stop
            ).catch(error => console.error('[AlarmClock] 显示闹钟通知失败', error));

            if (task.nativeAudioStarted) {
                controller.nativeAudio = true;
                return !controller.stop;
            }

            const convertedPath = await this.convertPath(audioPath);
            if (controller.stop) {
                this.revokeBlobUrl(convertedPath);
                return false;
            }

            let played = false;
            try {
                played = await this.attemptWebAudio(controller, task, convertedPath);
            } catch (firstError) {
                if (controller.stop || firstError?.name === 'AbortError') throw firstError;
                this.detachControllerAudio(controller);
                if (!convertedPath.startsWith('blob:') && window.__TAURI__) {
                    try {
                        const blobUrl = await this.loadAudioBlobUrl(audioPath);
                        if (controller.stop) {
                            this.revokeBlobUrl(blobUrl);
                            return false;
                        }
                        if (blobUrl) {
                            played = await this.attemptWebAudio(controller, task, blobUrl);
                        }
                    } catch (blobError) {
                        if (controller.stop || blobError?.name === 'AbortError') throw blobError;
                        this.detachControllerAudio(controller);
                    }
                }
                if (!played && !controller.stop && window.__TAURI__?.core?.invoke) {
                    const nativeStarted = await window.__TAURI__.core
                        .invoke('play_background_alarm_audio', { taskId: task.id, audioPath })
                        .catch(nativeError => {
                            console.error('[AlarmClock] 原生兜底播放失败', nativeError);
                            return false;
                        });
                    if (nativeStarted) {
                        if (controller.stop) {
                            void window.__TAURI__.core
                                .invoke('stop_background_alarm_audio', { taskId: task.id })
                                .catch(() => {});
                            return false;
                        }
                        controller.nativeAudio = true;
                        return true;
                    }
                }
                if (!played) throw firstError;
            }
            return played && !controller.stop;
        } catch (error) {
            if (error?.name !== 'AbortError') console.error('[AlarmClock] 播放音频失败', error);
            this.cleanupController(controller);
            return false;
        }
    }

    waitUntilPlayable(audio, { signal } = {}) {
        if (signal?.aborted) return Promise.reject(new DOMException('音频加载已取消', 'AbortError'));
        if (audio.readyState >= 2) return Promise.resolve();
        const timers = backgroundTimers();
        return new Promise((resolve, reject) => {
            let timeoutId;
            const cleanup = () => {
                timers.clearTimeout(timeoutId);
                audio.removeEventListener('canplay', onCanPlay);
                audio.removeEventListener('error', onError);
                signal?.removeEventListener('abort', onAbort);
            };
            const onCanPlay = () => {
                cleanup();
                resolve();
            };
            const onError = error => {
                cleanup();
                reject(error);
            };
            const onAbort = () => {
                cleanup();
                reject(new DOMException('音频加载已取消', 'AbortError'));
            };
            audio.addEventListener('canplay', onCanPlay);
            audio.addEventListener('error', onError);
            signal?.addEventListener('abort', onAbort, { once: true });
            timeoutId = timers.setTimeout(() => {
                cleanup();
                reject(new Error('音频加载超时'));
            }, AUDIO_LOAD_TIMEOUT_MS);
        });
    }

    stop(taskId) {
        this.queue = this.queue.filter(task => task.id !== taskId);
        const controller = this.controllers.get(taskId);
        if (controller) this.cleanupController(controller);
        else removeAlarmNotification(taskId, { animate: false });
    }

    stopAll() {
        this.queue = [];
        [...this.controllers.values()].forEach(controller => {
            this.cleanupController(controller, { processNext: false });
        });
        this.controllers.clear();
        this.currentController = null;
        clearAlarmNotifications();
    }

    cleanupController(controller, { processNext = true } = {}) {
        if (!controller || controller.cleaned) return;
        controller.cleaned = true;
        controller.stop = true;
        controller.loadAbortController?.abort();
        if (controller.timeoutId) controller.timers.clearTimeout(controller.timeoutId);
        controller.timeoutId = null;
        this.detachControllerAudio(controller);
        if (controller.nativeAudio) {
            controller.nativeAudio = false;
            const invoke = globalThis.window?.__TAURI__?.core?.invoke;
            if (invoke) {
                void Promise.resolve()
                    .then(() => invoke('stop_background_alarm_audio', { taskId: controller.taskId }))
                    .catch(error => console.warn('[AlarmClock] 停止原生兜底提示音失败', error));
            }
        }
        this.controllers.delete(controller.taskId);
        if (this.currentController === controller) this.currentController = null;
        removeAlarmNotification(controller.taskId);
        if (processNext) void this.processQueue();
    }

    async loadAudioBlobUrl(filePath) {
        let audioData = null;
        const invoke = window.__TAURI__?.core?.invoke;
        if (invoke) {
            try {
                audioData = await invoke('read_alarm_audio', { path: filePath });
            } catch (error) {
                console.warn('[AlarmClock] read_alarm_audio 失败，尝试 fs.readFile', error);
            }
        }
        if (!audioData && window.__TAURI__?.fs?.readFile) {
            audioData = await window.__TAURI__.fs.readFile(filePath);
        }
        if (!audioData) return null;
        const bytes = audioData instanceof ArrayBuffer || ArrayBuffer.isView(audioData)
            ? audioData
            : new Uint8Array(audioData);
        const url = URL.createObjectURL(new Blob([bytes], { type: audioMimeType(filePath) }));
        this.blobUrls.add(url);
        return url;
    }

    async convertPath(filePath) {
        if (!window.__TAURI__) return filePath;
        if (window.__TAURI__.core?.convertFileSrc) {
            try {
                return window.__TAURI__.core.convertFileSrc(filePath);
            } catch (error) {
                console.warn('[AlarmClock] convertFileSrc 失败，尝试 Blob 读取', error);
            }
        }
        return (await this.loadAudioBlobUrl(filePath)) || filePath;
    }

    revokeBlobUrl(url) {
        if (!url?.startsWith('blob:')) return;
        URL.revokeObjectURL(url);
        this.blobUrls.delete(url);
    }

    suspend() {
        this.stopPreview();
    }
}
