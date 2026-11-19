export const SEARCH_COMMANDS = Object.freeze({
    '/d': 'document',
    '/p': 'image',
    '/v': 'video',
    '/a': 'program',
    '/f': 'folder',
    '/z': 'archive'
});

const SEARCH_CATEGORY_KEYS = Object.freeze([
    'documents',
    'images',
    'videos',
    'audios',
    'archives',
    'programs',
    'folders',
    'others',
    'applications',
    'recent'
]);

function normalizedPath(path) {
    return path.replaceAll('/', '\\')
        .replace(/^\\\\\?\\UNC\\/i, '\\\\')
        .replace(/^\\\\\?\\/, '')
        .toLocaleLowerCase();
}

export function buildSearchIndex(files) {
    const sourceRank = file => file.app_manual ? 0 : file.app_id ? 1 : 2;
    const seenAppIds = new Set();
    const seenPaths = new Set();
    return SEARCH_CATEGORY_KEYS
        .flatMap(key => files?.[key] || [])
        .sort((left, right) => sourceRank(left) - sourceRank(right))
        .filter(file => {
            if (!file.name.trim()) return false;
            const appId = typeof file.app_id === 'string' ? file.app_id.trim() : '';
            const path = typeof file.path === 'string' ? normalizedPath(file.path) : '';
            const duplicate = appId && seenAppIds.has(appId) || path && seenPaths.has(path);
            if (appId) seenAppIds.add(appId);
            if (path) seenPaths.add(path);
            return !duplicate;
        })
        .map(file => ({ file, normalizedName: file.name.toLocaleLowerCase() }));
}

export function parseSearch(query) {
    const value = query.trim();
    const prefix = value.slice(0, 2).toLowerCase();
    const categoryFilter = SEARCH_COMMANDS[prefix];
    return { categoryFilter, searchTerm: categoryFilter ? value.slice(2).trim() : value };
}

export function querySearchIndex(index, query, limit = 200) {
    const { categoryFilter, searchTerm } = parseSearch(query);
    if (!searchTerm && !categoryFilter) return [];
    const normalizedTerm = searchTerm.toLocaleLowerCase();
    const matches = [];
    for (const { file, normalizedName } of index) {
        if (categoryFilter && file.category !== categoryFilter || !normalizedName.includes(normalizedTerm)) continue;
        matches.push(file);
        if (matches.length >= limit) break;
    }
    return matches;
}
