/**
 * 收藏视图 - 交换式拖拽
 */
import appState, { clearFavorites, saveFavorites } from '../core/state.js';
import DOM from '../core/dom.js';
import { getAllTools } from '../tools/index.js';
import { createToolCard } from '../components/toolCard.js';

// 打开工具的回调
let onOpenTool = null;
let onRenderToolLibrary = null;

// 拖拽状态
let dragTarget = null;
let startPos = { x: 0, y: 0, offsetX: 0, offsetY: 0 };
let startIndex = -1;
let hasMoved = false; // 标记是否发生了拖拽移动
let cards = []; // 存储 { el, toolId, currentIndex }
let gridConfig = { cols: 0, cardWidth: 0, cardHeight: 0, gap: 20 };
let layoutFrame = null;
let observedGridWidth = 0;

const gridResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(entries => {
        if (!DOM.favoritesView?.classList.contains('view--active')) return;
        const width = entries[0]?.contentRect?.width || 0;
        if (!width || Math.abs(width - observedGridWidth) < 1) return;
        observedGridWidth = width;
        scheduleFavoriteGridLayout();
    })
    : null;

function scheduleFavoriteGridLayout() {
    if (!DOM.favoritesView?.classList.contains('view--active') || !cards.length) return;
    if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(() => {
        layoutFrame = null;
        syncFavoriteGridLayout();
    });
}

const favoritesController = typeof AbortController === 'function' ? new AbortController() : null;
if (typeof window !== 'undefined') {
    window.addEventListener('resize', scheduleFavoriteGridLayout, {
        passive: true,
        signal: favoritesController?.signal
    });
    window.addEventListener('pagehide', () => {
        if (layoutFrame !== null) {
            cancelAnimationFrame(layoutFrame);
            layoutFrame = null;
        }
        gridResizeObserver?.disconnect();
        favoritesController?.abort();
    }, { once: true });
}

/**
 * 检查当前是否处于拖拽状态（供外部使用）
 */
export function isDragging() {
    return dragTarget !== null;
}

/**
 * 设置回调函数
 */
export function setFavoritesCallbacks(callbacks) {
    onOpenTool = callbacks.onOpenTool;
    onRenderToolLibrary = callbacks.onRenderToolLibrary;
}

/**
 * 根据索引计算卡片的像素位置
 */
function getPosByIndex(index) {
    const col = index % gridConfig.cols;
    const row = Math.floor(index / gridConfig.cols);
    return {
        x: col * (gridConfig.cardWidth + gridConfig.gap),
        y: row * (gridConfig.cardHeight + gridConfig.gap)
    };
}

function readGridMetrics(grid) {
    const styles = window.getComputedStyle(grid);
    const columns = styles.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
    const cardWidth = Number.parseFloat(columns[0]);
    gridConfig.cols = Math.max(1, columns.length);
    gridConfig.cardWidth = Number.isFinite(cardWidth) ? cardWidth : grid.clientWidth;
    gridConfig.gap = Number.parseFloat(styles.columnGap || styles.gap) || 20;
}

function syncFavoriteGridLayout() {
    const grid = DOM.favoritesGrid;
    if (!grid || !cards.length || grid.clientWidth <= 0) return;

    grid.classList.add('tool-grid--relayout');
    readGridMetrics(grid);
    cards.forEach(item => {
        item.el.style.width = `${gridConfig.cardWidth}px`;
        item.el.style.height = 'auto';
    });
    gridConfig.cardHeight = Math.max(180, ...cards.map(item => Math.ceil(item.el.getBoundingClientRect().height)));
    cards.forEach(item => { item.el.style.height = `${gridConfig.cardHeight}px`; });
    refreshPositions();
    const rows = Math.ceil(cards.length / gridConfig.cols);
    grid.style.height = `${rows * gridConfig.cardHeight + Math.max(0, rows - 1) * gridConfig.gap}px`;
    requestAnimationFrame(() => grid.classList.remove('tool-grid--relayout'));
}

/**
 * 渲染收藏页面
 */
export function renderFavoritesPage() {
    const grid = DOM.favoritesGrid;
    if (!grid) return;

    cancelActiveDrag();
    grid.innerHTML = '';
    grid.style.height = '';
    cards = [];

    if (appState.favorites.length === 0) {
        grid.innerHTML = '<div class="empty-state"><p>还未收藏任何工具</p></div>';
        return;
    }

    // 计算网格配置
    const gridStyles = window.getComputedStyle(grid);
    const templateColumns = gridStyles.gridTemplateColumns;
    gridConfig.cols = Math.max(1, templateColumns.trim().split(/\s+/).filter(Boolean).length);

    // 计算单个卡片宽度（从 grid-template-columns 中提取）
    const colWidth = parseFloat(templateColumns.split(' ')[0]);
    gridConfig.cardWidth = Number.isFinite(colWidth) ? colWidth : grid.clientWidth;
    gridConfig.cardHeight = 180; // 固定高度，与 CSS 中的 tool-card 一致

    // 从 CSS 变量获取间距
    const gapValue = gridStyles.gap || gridStyles.gridGap;
    gridConfig.gap = parseFloat(gapValue) || 20;

    // 设置容器为相对定位
    grid.style.position = 'relative';

    const allTools = getAllTools();
    let visibleIndex = 0;
    appState.favorites.forEach(favId => {
        const tool = allTools.find(t => t.id === favId);
        if (tool) {
            const card = createToolCard(tool, onOpenTool);
            card.classList.add('tool-card--favorite-positioned');

            // 改为绝对定位
            card.style.position = 'absolute';
            card.style.width = `${gridConfig.cardWidth}px`;
            card.style.transition = 'transform 0.4s cubic-bezier(0.2, 1, 0.3, 1)';

            // 计算初始位置
            const { x, y } = getPosByIndex(visibleIndex);
            card.style.transform = `translate(${x}px, ${y}px)`;
            card.dataset.toolId = favId;

            // 显示拖动手柄
            const dragHandle = card.querySelector('.tool-card__drag-handle');
            if (dragHandle) dragHandle.style.display = 'flex';

            // 绑定拖拽事件
            card.addEventListener('mousedown', onMouseDown);

            grid.appendChild(card);
            cards.push({ el: card, toolId: favId, currentIndex: visibleIndex });
            visibleIndex += 1;
        }
    });

    if (cards.length) {
        grid.style.height = `${Math.ceil(cards.length / gridConfig.cols) * (gridConfig.cardHeight + gridConfig.gap)}px`;
        syncFavoriteGridLayout();
    } else {
        grid.innerHTML = '<div class="empty-state"><p>当前没有可显示的已收藏工具</p></div>';
    }
    observedGridWidth = grid.getBoundingClientRect().width;
    gridResizeObserver?.disconnect();
    gridResizeObserver?.observe(grid);
}

function cancelActiveDrag() {
    if (!dragTarget) return;
    dragTarget.classList.remove('dragging');
    dragTarget.style.zIndex = '1';
    dragTarget.style.transition = 'transform 0.4s cubic-bezier(0.2, 1, 0.3, 1)';
    refreshPositions();
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('blur', cancelActiveDrag);
    dragTarget = null;
    hasMoved = false;
}

/**
 * 鼠标按下 - 开始拖拽
 */
function onMouseDown(e) {
    // 只有点击拖动手柄才能拖拽
    if (!e.target.closest('.tool-card__drag-handle')) return;

    dragTarget = e.currentTarget;
    const rect = dragTarget.getBoundingClientRect();

    // 记录偏移
    startPos.offsetX = e.clientX - rect.left;
    startPos.offsetY = e.clientY - rect.top;

    const draggedItem = cards.find(item => item.el === dragTarget);
    startIndex = draggedItem ? draggedItem.currentIndex : -1;
    hasMoved = false;

    // 添加拖拽样式
    dragTarget.classList.add('dragging');
    dragTarget.style.zIndex = '100';
    dragTarget.style.transition = 'transform 0.05s linear';

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', cancelActiveDrag);

    e.preventDefault();
}

/**
 * 鼠标移动 - 实时更新
 */
function onMouseMove(e) {
    if (!dragTarget) return;

    hasMoved = true;

    const gridRect = DOM.favoritesGrid.getBoundingClientRect();
    const curX = e.clientX - gridRect.left - startPos.offsetX;
    const curY = e.clientY - gridRect.top - startPos.offsetY;

    // 手里的卡片实时跟随
    dragTarget.style.transform = `translate(${curX}px, ${curY}px)`;

    // 计算当前悬停在哪个格子上
    const centerX = curX + gridConfig.cardWidth / 2;
    const centerY = curY + gridConfig.cardHeight / 2;
    const col = Math.round(centerX / (gridConfig.cardWidth + gridConfig.gap));
    const row = Math.round(centerY / (gridConfig.cardHeight + gridConfig.gap));
    const hoverIndex = row * gridConfig.cols + col;

    // 处理其他卡片的位移
    cards.forEach(item => {
        if (item.el === dragTarget) return;

        const targetPos = getPosByIndex(item.currentIndex);

        if (hoverIndex === item.currentIndex && hoverIndex >= 0 && hoverIndex < cards.length) {
            const startCoords = getPosByIndex(startIndex);
            item.el.style.transform = `translate(${startCoords.x}px, ${startCoords.y}px)`;
            item.el.classList.add('swapping');
        } else {
            item.el.style.transform = `translate(${targetPos.x}px, ${targetPos.y}px)`;
            item.el.classList.remove('swapping');
        }
    });
}

/**
 * 鼠标松开 - 完成拖拽
 */
function onMouseUp(e) {
    if (!dragTarget) return;

    const gridRect = DOM.favoritesGrid.getBoundingClientRect();
    const centerX = (e.clientX - gridRect.left - startPos.offsetX) + gridConfig.cardWidth / 2;
    const centerY = (e.clientY - gridRect.top - startPos.offsetY) + gridConfig.cardHeight / 2;
    const col = Math.round(centerX / (gridConfig.cardWidth + gridConfig.gap));
    const row = Math.round(centerY / (gridConfig.cardHeight + gridConfig.gap));
    const finalIndex = Math.max(0, Math.min(cards.length - 1, row * gridConfig.cols + col));

    dragTarget.classList.remove('dragging');
    dragTarget.style.zIndex = '1';
    dragTarget.style.transition = 'transform 0.4s cubic-bezier(0.2, 1, 0.3, 1)';

    // 查找被交换的卡片
    const swappedItem = cards.find(item => item.currentIndex === finalIndex && item.el !== dragTarget);

    if (swappedItem) {
        const draggedItem = cards.find(item => item.el === dragTarget);
        const oldTargetIndex = swappedItem.currentIndex;
        swappedItem.currentIndex = draggedItem.currentIndex;
        draggedItem.currentIndex = oldTargetIndex;

        swappedItem.el.dataset.index = swappedItem.currentIndex;
        dragTarget.dataset.index = draggedItem.currentIndex;

        // 重建可见收藏顺序，并保留已停用或隐藏的收藏项不丢失
        const orderedVisible = new Array(cards.length);
        const visibleSet = new Set();
        cards.forEach(item => {
            orderedVisible[item.currentIndex] = item.toolId;
            visibleSet.add(item.toolId);
        });
        const hiddenFavorites = appState.favorites.filter(id => !visibleSet.has(id));
        appState.favorites = [...orderedVisible.filter(Boolean), ...hiddenFavorites];
        saveFavorites();
    }

    refreshPositions();

    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('blur', cancelActiveDrag);

    if (hasMoved) {
        const tempTarget = dragTarget;
        tempTarget.style.pointerEvents = 'none';
        setTimeout(() => {
            if (tempTarget.isConnected) tempTarget.style.pointerEvents = 'auto';
        }, 100);
    }

    dragTarget = null;
    hasMoved = false;
}

/**
 * 刷新所有卡片到正确位置
 */
function refreshPositions() {
    cards.forEach(item => {
        const { x, y } = getPosByIndex(item.currentIndex);
        item.el.style.transform = `translate(${x}px, ${y}px)`;
        item.el.classList.remove('swapping');
    });
}

/**
 * 更新清空收藏按钮状态
 */
export function updateClearFavoritesButton() {
    const btn = document.getElementById('clearFavoritesBtn');
    if (btn) {
        btn.style.display = appState.favorites.length === 0 ? 'none' : 'flex';
    }
}

/**
 * 初始化清空收藏按钮事件
 */
export function initClearFavoritesListener() {
    document.getElementById('clearFavoritesBtn')?.addEventListener('click', () => {
        if (confirm('确定要清空所有收藏吗？')) {
            clearFavorites();
            renderFavoritesPage();
            updateClearFavoritesButton();
            if (onRenderToolLibrary) onRenderToolLibrary();
        }
    });
}
