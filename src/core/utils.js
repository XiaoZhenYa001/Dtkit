/**
 * 通用工具函数
 */

let hideTimer = null;
let removeTimer = null;

/**
 * 显示 Toast 提示
 * @param {string} message - 提示消息
 * @param {'success' | 'error' | 'info' | 'warning'} type - 提示类型
 */
export function showToast(message, type = 'success') {
    if (hideTimer !== null) {
        clearTimeout(hideTimer);
        hideTimer = null;
    }
    if (removeTimer !== null) {
        clearTimeout(removeTimer);
        removeTimer = null;
    }

    // 移除已存在的 toast
    const existingToast = document.querySelector('.dtkit-toast');
    if (existingToast) {
        existingToast.remove();
    }

    const toast = document.createElement('div');
    toast.className = `dtkit-toast dtkit-toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
    toast.textContent = message;

    document.body.appendChild(toast);

    hideTimer = setTimeout(() => {
        hideTimer = null;
        toast.classList.add('dtkit-toast--closing');
        removeTimer = setTimeout(() => {
            removeTimer = null;
            toast.remove();
        }, 280);
    }, 2800);
}

// 挂载到浏览器窗口供旧模块使用；纯逻辑测试环境没有 window。
if (typeof window !== 'undefined') window.showToast = showToast;
