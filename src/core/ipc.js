/**
 * 统一的 Tauri IPC 与事件订阅桥接层。
 * 始终动态读取 window.__TAURI__，确保 iframe 代理与测试模拟对象均可透传生效。
 */

export function getTauriApi() {
    return globalThis.window?.__TAURI__ ?? null;
}

export function isTauriRuntime() {
    return typeof getTauriApi()?.core?.invoke === 'function';
}

export function formatIpcError(error, fallback = '操作失败') {
    if (!error) return fallback;
    if (typeof error === 'string') return error;
    if (typeof error?.message === 'string' && error.message.trim()) return error.message;
    return String(error) || fallback;
}

/**
 * 调用后端 Tauri 命令；非 Tauri 环境下可按需抛出错误或返回 fallback。
 */
export async function invokeCommand(command, args = {}, { required = false, fallback = undefined, unavailableMessage = '该功能需要在桌面应用中运行' } = {}) {
    const invoke = getTauriApi()?.core?.invoke;
    if (typeof invoke !== 'function') {
        if (required) throw new Error(unavailableMessage);
        return fallback;
    }
    return invoke(command, args);
}

/**
 * 订阅 Tauri 原生事件，自动处理异步 unlisten 与 AbortSignal 提前取消，杜绝监听器泄漏。
 */
export function listenTauriEvent(eventName, handler, { signal } = {}) {
    const listen = getTauriApi()?.event?.listen;
    if (typeof listen !== 'function' || signal?.aborted) {
        return () => {};
    }

    let disposed = false;
    let unlisten = null;
    const cleanup = () => {
        if (disposed) return;
        disposed = true;
        if (typeof unlisten === 'function') {
            const release = unlisten;
            unlisten = null;
            try { release(); } catch { /* ignore late unlisten errors */ }
        }
    };

    if (signal) {
        signal.addEventListener('abort', cleanup, { once: true });
    }

    Promise.resolve()
        .then(() => listen(eventName, event => {
            if (!disposed) handler(event);
        }))
        .then(release => {
            if (disposed) {
                try { release?.(); } catch { /* already disposed */ }
            } else {
                unlisten = release;
            }
        })
        .catch(() => {
            cleanup();
        });

    return cleanup;
}
