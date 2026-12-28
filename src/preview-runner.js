const RENDER_MESSAGE = 'dtkit-preview-render';
const STATUS_MESSAGE = 'dtkit-preview-status';
const JS_SCRIPT_TYPES = new Set([
    '',
    'text/javascript',
    'application/javascript',
    'application/ecmascript',
    'text/ecmascript',
    'module'
]);
const INLINE_EVENTS = new Set([
    'onclick', 'ondblclick', 'onchange', 'oninput', 'onsubmit', 'onreset',
    'onkeydown', 'onkeyup', 'onkeypress',
    'onmousedown', 'onmouseup', 'onmousemove', 'onmouseover', 'onmouseout', 'onmouseenter', 'onmouseleave',
    'onfocus', 'onblur', 'onload', 'onerror', 'onwheel', 'onscroll'
]);
const SAFE_ROOT_ATTRS = new Set(['id', 'class', 'lang', 'dir']);
const activeBlobUrls = [];
const activeHeadNodes = [];
let renderVersion = 0;
let activeRender = null;
let runtimeObserver = null;
let inlineEventSeq = 0;

function reportRenderStatus(render, status, error) {
    if (!render || render.version !== renderVersion || render.failed
        || typeof render.requestId !== 'string') return;

    const message = {
        type: STATUS_MESSAGE,
        requestId: render.requestId,
        status
    };
    if (status === 'error') {
        render.failed = true;
        const detail = typeof error === 'string' ? error : error?.message;
        message.message = typeof detail === 'string' && detail.trim()
            ? detail.replace(/\s+/g, ' ').trim().slice(0, 200)
            : 'JavaScript 运行失败';
    }
    window.parent.postMessage(message, '*');
}

function makeBlobUrl(content, mimeType) {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    activeBlobUrls.push(url);
    return url;
}

function cleanupRenderResources() {
    runtimeObserver?.disconnect();
    runtimeObserver = null;
    while (activeHeadNodes.length) {
        activeHeadNodes.pop().remove();
    }
    while (activeBlobUrls.length) {
        URL.revokeObjectURL(activeBlobUrls.pop());
    }
}

function resolveHttpUrl(rawUrl, baseHref) {
    if (!rawUrl) return null;
    try {
        const resolved = baseHref ? new URL(rawUrl, baseHref) : new URL(rawUrl);
        if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
            return resolved.href;
        }
        return null;
    } catch {
        return null;
    }
}

async function fetchExternalText(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.text();
    } finally {
        clearTimeout(timer);
    }
}

function parseStyleDeclarations(raw) {
    const declarations = [];
    const input = String(raw || '');
    let chunk = '';
    let quote = '';
    let parenDepth = 0;

    const pushChunk = text => {
        const trimmed = text.trim();
        if (!trimmed) return;
        let colonIndex = -1;
        let inQuote = '';
        for (let i = 0; i < trimmed.length; i++) {
            const ch = trimmed[i];
            if (inQuote) {
                if (ch === '\\') { i++; continue; }
                if (ch === inQuote) inQuote = '';
                continue;
            }
            if (ch === '"' || ch === "'") inQuote = ch;
            else if (ch === ':' && colonIndex < 0) {
                colonIndex = i;
                break;
            }
        }
        if (colonIndex <= 0) return;
        const prop = trimmed.slice(0, colonIndex).trim();
        let value = trimmed.slice(colonIndex + 1).trim();
        let priority = '';
        const importantMatch = value.match(/!\s*important\s*$/i);
        if (importantMatch) {
            priority = 'important';
            value = value.slice(0, importantMatch.index).trim();
        }
        if (prop && value) declarations.push([prop, value, priority]);
    };

    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (quote) {
            chunk += ch;
            if (ch === '\\' && i + 1 < input.length) {
                chunk += input[++i];
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            chunk += ch;
        } else if (ch === '(') {
            parenDepth++;
            chunk += ch;
        } else if (ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1);
            chunk += ch;
        } else if (ch === ';' && parenDepth === 0) {
            pushChunk(chunk);
            chunk = '';
        } else {
            chunk += ch;
        }
    }
    pushChunk(chunk);
    return declarations;
}

function applyDeclarationsToElement(element, declarations) {
    if (!element?.style || !declarations?.length) return;
    for (const [prop, value, priority] of declarations) {
        try {
            element.style.setProperty(prop, value, priority);
        } catch {
            // Ignore unrecognized CSS properties from author markup.
        }
    }
}

function decodeHtmlAttr(raw) {
    return String(raw || '')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}

function rewriteOpeningTagStyles(segment, styleQueue) {
    return segment.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*)?>/g, (tag, tagName, attrs) => {
        if (!attrs) return tag;
        const selfClosing = attrs.endsWith('/');
        const body = selfClosing ? attrs.slice(0, -1) : attrs;
        let replaced = false;
        const nextAttrs = body.replace(
            /(^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=>]+))/gi,
            (_m, lead, dq, sq, uq) => {
                const raw = decodeHtmlAttr(dq ?? sq ?? uq ?? '');
                const decls = parseStyleDeclarations(raw);
                if (!decls.length) return lead;
                replaced = true;
                const token = String(++inlineEventSeq);
                styleQueue.set(token, decls);
                return `${lead}data-dtkit-style-id="${token}"`;
            }
        );
        if (!replaced) return tag;
        return `<${tagName}${nextAttrs}${selfClosing ? '/' : ''}>`;
    });
}

function preprocessRawHtml(rawHtml, extractedStyles, styleQueue) {
    const protectedSpan = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<textarea\b[\s\S]*?<\/textarea\s*>|<pre\b[\s\S]*?<\/pre\s*>|<xmp\b[\s\S]*?<\/xmp\s*>/gi;
    const parts = [];
    let cursor = 0;

    const processChunk = chunk => {
        if (!chunk) return '';
        const withoutStyle = chunk.replace(
            /<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi,
            (_m, attrs, css) => {
                if (css && css.trim()) {
                    const mediaMatch = String(attrs || '').match(/\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
                    const media = mediaMatch ? (mediaMatch[1] ?? mediaMatch[2] ?? mediaMatch[3] ?? '').trim() : '';
                    extractedStyles.push(media ? `@media ${media} {\n${css}\n}` : css);
                }
                return '';
            }
        );
        return rewriteOpeningTagStyles(withoutStyle, styleQueue);
    };

    for (const match of String(rawHtml).matchAll(protectedSpan)) {
        if (match.index > cursor) {
            parts.push(processChunk(rawHtml.slice(cursor, match.index)));
        }
        parts.push(match[0]);
        cursor = match.index + match[0].length;
    }
    if (cursor < rawHtml.length) {
        parts.push(processChunk(rawHtml.slice(cursor)));
    }
    return parts.join('');
}

function walkTreeWithTemplates(root, visitor) {
    if (!root) return;
    if (root.nodeType === 1) visitor(root);
    const elements = root.querySelectorAll('*');
    for (const el of elements) {
        visitor(el);
        if (el.tagName === 'TEMPLATE' && el.content) {
            walkTreeWithTemplates(el.content, visitor);
        }
    }
}

function sanitizeElementAttributes(root, styleQueue, inlineEventQueue) {
    walkTreeWithTemplates(root, element => {
        const rawStyle = element.getAttribute('style');
        if (rawStyle) {
            const declarations = parseStyleDeclarations(rawStyle);
            element.removeAttribute('style');
            if (declarations.length) {
                const token = String(++inlineEventSeq);
                element.dataset.dtkitStyleId = token;
                styleQueue.set(token, declarations);
            }
        }
        for (const attr of [...element.attributes]) {
            const name = attr.name.toLowerCase();
            if (INLINE_EVENTS.has(name)) {
                const code = attr.value || '';
                element.removeAttribute(attr.name);
                const evId = String(++inlineEventSeq);
                element.dataset.dtkitEvId = evId;
                inlineEventQueue.push({
                    id: evId,
                    eventName: name.slice(2),
                    code
                });
            }
        }
    });
}

function applyQueuedInlineStyles(root, styleQueue) {
    if (!styleQueue.size) return;
    walkTreeWithTemplates(root, element => {
        const token = element.dataset?.dtkitStyleId;
        if (!token) return;
        const declarations = styleQueue.get(token);
        delete element.dataset.dtkitStyleId;
        applyDeclarationsToElement(element, declarations);
    });
}

function syncRootAttributes(sourceEl, targetEl) {
    for (const attr of [...targetEl.attributes]) {
        const name = attr.name.toLowerCase();
        if (SAFE_ROOT_ATTRS.has(name) || name.startsWith('data-') || name.startsWith('aria-')) {
            targetEl.removeAttribute(attr.name);
        }
    }
    if (!sourceEl) return;
    for (const attr of [...sourceEl.attributes]) {
        const name = attr.name.toLowerCase();
        if (SAFE_ROOT_ATTRS.has(name) || name.startsWith('data-') || name.startsWith('aria-')) {
            targetEl.setAttribute(attr.name, attr.value);
        }
    }
}

function rewriteCssRelativeUrls(cssText, baseUrl) {
    if (!baseUrl) return cssText;
    return String(cssText).replace(
        /url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi,
        (match, quote, ref) => {
            if (!ref || ref.startsWith('data:') || ref.startsWith('blob:') || ref.startsWith('#')
                || /^[a-z][a-z0-9+.-]*:/i.test(ref) && !/^https?:/i.test(ref)) {
                return match;
            }
            try {
                const resolved = new URL(ref, baseUrl).href;
                const q = quote || '"';
                return `url(${q}${resolved}${q})`;
            } catch {
                return match;
            }
        }
    );
}

function injectBlobStylesheet(cssText, media) {
    const wrapped = media ? `@media ${media} {\n${cssText}\n}` : cssText;
    const url = makeBlobUrl(wrapped, 'text/css');
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    activeHeadNodes.push(link);
    document.head.appendChild(link);
    return link;
}

function waitLinkLoaded(link) {
    return new Promise((resolve, reject) => {
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => reject(new Error('CSS 加载失败')), { once: true });
    });
}

function installRuntimeDomObserver(render) {
    const styledNodes = new WeakSet();
    let busy = false;
    runtimeObserver = new MutationObserver(mutations => {
        if (busy || render.version !== renderVersion) return;
        busy = true;
        try {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    walkTreeWithTemplates(node, el => {
                        if (el.tagName === 'STYLE') {
                            const css = el.textContent || '';
                            const media = el.getAttribute('media') || '';
                            el.remove();
                            if (css.trim()) injectBlobStylesheet(css, media);
                            return;
                        }
                        if (styledNodes.has(el)) return;
                        const raw = el.getAttribute('style');
                        if (raw) {
                            const decls = parseStyleDeclarations(raw);
                            el.removeAttribute('style');
                            styledNodes.add(el);
                            applyDeclarationsToElement(el, decls);
                        }
                    });
                }
            }
        } finally {
            runtimeObserver?.takeRecords();
            busy = false;
        }
    });
    runtimeObserver.observe(document.documentElement, {
        subtree: true,
        childList: true
    });
}

function buildInlineEventScript(inlineEventQueue) {
    if (!inlineEventQueue.length) return '';
    const lines = inlineEventQueue.map(({ id, eventName, code }) => {
        const selector = JSON.stringify(`[data-dtkit-ev-id="${id}"]`);
        const ev = JSON.stringify(eventName);
        return `(() => {
            const el = document.querySelector(${selector});
            if (!el) return;
            delete el.dataset.dtkitEvId;
            el.addEventListener(${ev}, function(event) {
                const res = (function(event) { ${code}\n }).call(this, event);
                if (res === false) event.preventDefault();
            });
        })();`;
    });
    return lines.join('\n');
}

function runScriptEntry({ code, isModule, label }) {
    return new Promise((resolve, reject) => {
        const source = `${code}\n//# sourceURL=${label}`;
        const url = makeBlobUrl(source, 'text/javascript');
        const script = document.createElement('script');
        if (isModule) script.type = 'module';
        script.src = url;
        script.addEventListener('load', () => resolve(), { once: true });
        script.addEventListener('error', () => reject(new Error('JavaScript 加载失败')), { once: true });
        document.body.appendChild(script);
    });
}

async function renderPreview({ html = '', css = '', js = '' } = {}, requestId) {
    const version = ++renderVersion;
    const render = { version, requestId, failed: false };
    activeRender = render;
    cleanupRenderResources();
    document.body.replaceChildren();

    const styleQueue = new Map();
    const inlineEventQueue = [];
    const extractedStyles = [];
    const preparedHtml = preprocessRawHtml(String(html), extractedStyles, styleQueue);
    const parsedDocument = new DOMParser().parseFromString(preparedHtml, 'text/html');
    const baseHref = parsedDocument.querySelector('base[href]')?.getAttribute('href') || '';

    const externalStylesheetTasks = [];
    for (const node of [...parsedDocument.querySelectorAll('style, link[rel~="stylesheet"]')]) {
        if (node.tagName === 'STYLE') {
            const text = node.textContent || '';
            const media = node.getAttribute('media') || '';
            node.remove();
            if (text.trim()) {
                extractedStyles.push(media ? `@media ${media} {\n${text}\n}` : text);
            }
        } else {
            const href = node.getAttribute('href') || '';
            const media = node.getAttribute('media') || '';
            const resolved = resolveHttpUrl(href, baseHref);
            node.remove();
            if (resolved) {
                externalStylesheetTasks.push(
                    fetchExternalText(resolved)
                        .then(cssText => ({ cssText: rewriteCssRelativeUrls(cssText, resolved), media, url: resolved }))
                        .catch(error => {
                            console.warn('[HTMLPreview] 外部样式表加载失败:', resolved, error?.message || error);
                            return null;
                        })
                );
            } else if (href) {
                console.warn('[HTMLPreview] 已忽略不支持的外部样式表地址:', href);
            }
        }
    }

    const scriptQueue = [];
    for (const script of [...parsedDocument.querySelectorAll('script')]) {
        const type = (script.getAttribute('type') || '').trim().toLowerCase();
        if (type && !JS_SCRIPT_TYPES.has(type)) {
            continue;
        }
        const src = script.getAttribute('src') || '';
        const isModule = type === 'module';
        const code = script.textContent || '';
        script.remove();
        if (src) {
            scriptQueue.push({ kind: 'external', src: resolveHttpUrl(src, baseHref), rawSrc: src, isModule });
        } else if (code.trim()) {
            scriptQueue.push({ kind: 'inline', code, isModule });
        }
    }

    sanitizeElementAttributes(parsedDocument.documentElement, styleQueue, inlineEventQueue);

    const htmlStyleDecls = styleQueue.get(parsedDocument.documentElement?.dataset?.dtkitStyleId) || [];
    const bodyStyleDecls = styleQueue.get(parsedDocument.body?.dataset?.dtkitStyleId) || [];
    syncRootAttributes(parsedDocument.documentElement, document.documentElement);
    syncRootAttributes(parsedDocument.body, document.body);
    if (document.documentElement?.dataset) delete document.documentElement.dataset.dtkitStyleId;
    if (document.body?.dataset) delete document.body.dataset.dtkitStyleId;
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    applyDeclarationsToElement(document.documentElement, htmlStyleDecls);
    applyDeclarationsToElement(document.body, bodyStyleDecls);

    const sanitizedNodes = [...parsedDocument.body.childNodes]
        .map(node => document.importNode(node, true));
    document.body.replaceChildren(...sanitizedNodes);
    applyQueuedInlineStyles(document.body, styleQueue);
    styleQueue.clear();

    installRuntimeDomObserver(render);

    const loadedExternalCss = await Promise.all(externalStylesheetTasks);
    if (render.version !== renderVersion) return;

    const stylePromises = [];
    const baseStyle = injectBlobStylesheet('* { box-sizing: border-box; }');
    stylePromises.push(waitLinkLoaded(baseStyle));

    for (const sheet of loadedExternalCss) {
        if (!sheet?.cssText) continue;
        stylePromises.push(waitLinkLoaded(injectBlobStylesheet(sheet.cssText, sheet.media)));
    }

    const authorStyles = [...extractedStyles, String(css)].filter(Boolean).join('\n');
    if (authorStyles.trim()) {
        stylePromises.push(waitLinkLoaded(injectBlobStylesheet(authorStyles)));
    }

    try {
        await Promise.all(stylePromises);
    } catch (error) {
        console.error('[HTMLPreview] 用户 CSS 加载失败');
        reportRenderStatus(render, 'error', error?.message || 'CSS 加载失败');
        return;
    }
    if (render.version !== renderVersion) return;

    const inlineEventBindingCode = buildInlineEventScript(inlineEventQueue);
    const fullScriptQueue = [];
    if (inlineEventBindingCode) {
        fullScriptQueue.push({ kind: 'inline', code: inlineEventBindingCode, isModule: false });
    }
    fullScriptQueue.push(...scriptQueue);
    if (String(js).trim()) {
        fullScriptQueue.push({ kind: 'inline', code: String(js), isModule: false });
    }

    const externalScripts = await Promise.all(
        fullScriptQueue.map(entry => {
            if (entry.kind !== 'external') return Promise.resolve(entry);
            if (!entry.src) {
                if (entry.rawSrc) console.warn('[HTMLPreview] 已忽略不支持的外部脚本地址:', entry.rawSrc);
                return Promise.resolve(null);
            }
            return fetchExternalText(entry.src)
                .then(code => ({ kind: 'inline', code, isModule: entry.isModule, label: entry.src }))
                .catch(error => {
                    console.warn('[HTMLPreview] 外部脚本加载失败:', entry.src, error?.message || error);
                    return null;
                });
        })
    );
    if (render.version !== renderVersion) return;

    let scriptIndex = 0;
    for (const entry of externalScripts) {
        if (!entry || !entry.code?.trim()) continue;
        try {
            await runScriptEntry({
                code: entry.code,
                isModule: entry.isModule,
                label: entry.label || `dtkit-html-preview-user-code-${++scriptIndex}.js`
            });
        } catch (error) {
            console.error('[HTMLPreview] 用户 JavaScript 执行失败');
            reportRenderStatus(render, 'error', error?.message || 'JavaScript 加载失败');
            return;
        }
        if (render.version !== renderVersion) return;
    }

    document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
    window.dispatchEvent(new Event('load'));
    reportRenderStatus(render, 'ready');
}

window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== RENDER_MESSAGE) return;
    void renderPreview(event.data.payload, event.data.requestId);
});

window.addEventListener('error', event => {
    reportRenderStatus(activeRender, 'error', event.message);
});

window.addEventListener('unhandledrejection', event => {
    reportRenderStatus(activeRender, 'error', event.reason);
});

window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing
        || typeof activeRender?.requestId !== 'string') return;
    window.parent.postMessage({
        type: 'dtkit-preview-escape',
        requestId: activeRender.requestId
    }, '*');
});

window.addEventListener('beforeunload', () => {
    cleanupRenderResources();
});
