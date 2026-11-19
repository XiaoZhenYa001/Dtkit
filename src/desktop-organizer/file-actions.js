import { migrateFileCategory } from './categories.js';

export function createFileActions({
    invoke,
    state,
    setStatus,
    saveCategories,
    loadDesktopFiles,
    refreshCurrentView,
    onRename
}) {
    async function open(path, appId = '') {
        try {
            await invoke(appId ? 'desktop_open_app' : 'desktop_open_file', { path });
        } catch (error) {
            console.error('打开文件失败:', error);
            setStatus(`打开失败 · ${String(error)}`);
        }
    }

    async function locate(path, appId = '') {
        try {
            await invoke(appId ? 'desktop_locate_app' : 'desktop_locate_file', { path });
        } catch (error) {
            console.error('定位文件失败:', error);
            setStatus(`定位失败 · ${String(error)}`);
        }
    }

    async function rename(oldPath, newName) {
        let newPath;
        try {
            newPath = await invoke('desktop_rename_file', { oldPath, newName });
        } catch (error) {
            return { error: `重命名失败 · ${String(error)}` };
        }
        try {
            const migratedCategories = migrateFileCategory(state.fileCategories, oldPath, newPath);
            let categoryWarning = '';
            if (migratedCategories !== state.fileCategories) {
                state.fileCategories = migratedCategories;
                if (saveCategories() === false) categoryWarning = '文件已重命名，分类设置尚未保存，请在存储恢复后刷新重试';
            }
            await onRename?.(oldPath, newPath);
            await loadDesktopFiles();
            if (state.folderView.active) await refreshCurrentView();
            if (categoryWarning) setStatus(categoryWarning);
        } catch (error) {
            setStatus(`文件已重命名，更新视图失败 · ${String(error)}`);
        }
        return { newPath };
    }

    async function copyToClipboard(text) {
        try {
            await navigator.clipboard.writeText(text);
            setStatus('路径已复制');
        } catch (error) {
            setStatus(`复制路径失败 · ${String(error)}`);
        }
    }

    return { open, locate, rename, copyToClipboard };
}
