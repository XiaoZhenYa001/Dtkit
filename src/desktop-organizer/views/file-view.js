import { parseSearch } from '../search.js';

export function formatFileSize(bytes) {
    if (bytes === 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let index = 0;
    let size = bytes;
    while (size >= 1024 && index < units.length - 1) {
        size /= 1024;
        index++;
    }
    return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function getFileIcon(file) {
    if (file.icon) return `<img src="${escapeAttribute(file.icon)}" class="file-icon-img" alt="" loading="lazy">`;
    if (file.is_folder) return '<i class="ri-folder-2-line"></i>';
    const iconMap = {
        document: '<i class="ri-file-text-line"></i>',
        image: '<i class="ri-image-line"></i>',
        video: '<i class="ri-video-line"></i>',
        audio: '<i class="ri-music-2-line"></i>',
        archive: '<i class="ri-archive-line"></i>',
        program: '<i class="ri-apps-2-line"></i>',
        other: '<i class="ri-attachment-2"></i>'
    };
    return iconMap[file.category] || iconMap.document;
}

export function escapeHtml(text) {
    return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function escapeAttribute(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

export function highlightText(text, query) {
    if (!query) return escapeHtml(text);
    const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    return text.split(regex).map((part, index) => index % 2
        ? `<mark class="search-highlight">${escapeHtml(part)}</mark>` : escapeHtml(part)).join('');
}

export function renderFileList(files, highlightQuery = '') {
    return files.map(file => {
        const trailingContent = file.is_folder
            ? '<span class="folder-drill">浏览 <i class="ri-arrow-right-s-line"></i></span>'
            : `<span class="file-size">${formatFileSize(file.size)}</span>`;
        return `
        <button type="button" class="file-item${file.is_folder ? ' file-item--folder' : ''}" data-path="${escapeAttribute(file.path)}" data-name="${escapeAttribute(file.name)}" data-is-folder="${file.is_folder ? 'true' : 'false'}"${file.app_id ? ` data-app-id="${escapeAttribute(file.app_id)}"` : ''}>
            <span class="file-icon${file.icon ? ' file-icon-real' : ''}" data-kind="${escapeAttribute(file.category)}">${getFileIcon(file)}</span>
            <span class="file-name" title="${escapeAttribute(file.name)}">${highlightText(file.name, highlightQuery)}</span>
            ${trailingContent}
        </button>`;
    }).join('');
}

export function renderSearchResultsMarkup(files, query) {
    if (!files.length) {
        return `<div class="empty-state"><div class="empty-state-icon"><i class="ri-search-line"></i></div><strong>${query === '/' ? '选择要查找的文件类型' : '未找到匹配的项目'}</strong><button type="button" class="empty-action" data-clear-query>清除搜索</button></div>`;
    }
    return renderFileList(files, parseSearch(query).searchTerm);
}
