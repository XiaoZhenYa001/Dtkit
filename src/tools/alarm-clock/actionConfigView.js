const BUILTIN_ALARM_AUDIO_META = {
    'dtkit-林间微风.wav': {
        name: '林间微风',
        kind: 'music',
        tag: '音乐铃声',
        subtitle: '轻快木琴 · 6.4s',
        icon: 'ri-leaf-line',
        order: 1
    },
    'dtkit-星河八音盒.wav': {
        name: '星河八音盒',
        kind: 'music',
        tag: '音乐铃声',
        subtitle: '梦幻音乐盒 · 7.2s',
        icon: 'ri-star-line',
        order: 2
    },
    'dtkit-晴空钢琴.wav': {
        name: '晴空钢琴',
        kind: 'music',
        tag: '音乐铃声',
        subtitle: '温暖电钢 · 6.8s',
        icon: 'ri-music-2-line',
        order: 3
    },
    'dtkit-云端竖琴.wav': {
        name: '云端竖琴',
        kind: 'music',
        tag: '音乐铃声',
        subtitle: '舒缓拨弦 · 6.4s',
        icon: 'ri-moon-line',
        order: 4
    },
    'dtkit-活力晨醒.wav': {
        name: '活力晨醒',
        kind: 'music',
        tag: '音乐铃声',
        subtitle: '清亮晨曲 · 6.0s',
        icon: 'ri-flashlight-line',
        order: 5
    },
    'dtkit-晨光.wav': {
        name: '晨光',
        kind: 'chime',
        tag: '轻提示音',
        subtitle: '柔和提示音 · 2.6s',
        icon: 'ri-alarm-line',
        order: 6
    },
    'dtkit-水滴.wav': {
        name: '水滴',
        kind: 'chime',
        tag: '轻提示音',
        subtitle: '清脆提示音 · 2.6s',
        icon: 'ri-alarm-line',
        order: 7
    },
    'dtkit-轻钟.wav': {
        name: '轻钟',
        kind: 'chime',
        tag: '轻提示音',
        subtitle: '静谧提示音 · 2.6s',
        icon: 'ri-alarm-line',
        order: 8
    }
};

export function formatAudioFileSize(bytes) {
    const size = Number(bytes);
    if (!Number.isFinite(size) || size <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const unitIndex = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
    const value = Math.round((size / (1024 ** unitIndex)) * 100) / 100;
    return `${value} ${units[unitIndex]}`;
}

export function getAlarmAudioMetadata(name) {
    const builtin = BUILTIN_ALARM_AUDIO_META[name];
    if (builtin) return { ...builtin, builtin: true };
    return {
        name: name || '未命名音频',
        kind: 'custom',
        tag: '本地音频',
        subtitle: '',
        icon: 'ri-music-line',
        order: Number.POSITIVE_INFINITY,
        builtin: false
    };
}

export function displayAlarmAudioName(name) {
    return getAlarmAudioMetadata(name).name;
}

export function sortAlarmAudioFiles(audioFiles) {
    return [...audioFiles]
        .map((audio, index) => ({
            audio,
            index,
            order: getAlarmAudioMetadata(audio?.name).order
        }))
        .sort((left, right) => (left.order - right.order) || (left.index - right.index))
        .map(entry => entry.audio);
}

export function syncAlarmAudioPreviewState(root, previewPath = '') {
    if (!root) return;
    const activePath = String(previewPath || '');
    root.querySelectorAll('.alarm-audio-item').forEach(item => {
        const previewing = Boolean(activePath) && item.dataset.audioPath === activePath;
        item.classList.toggle('is-previewing', previewing);
        const button = item.querySelector('.alarm-audio-preview-btn');
        if (!button) return;
        const label = item.dataset.audioName || '音频';
        button.setAttribute('aria-pressed', String(previewing));
        button.setAttribute('aria-label', previewing ? `停止预览 ${label}` : `预览 ${label}`);
        button.title = previewing ? '停止试听' : '试听铃声';
        const icon = button.querySelector('i');
        if (icon) icon.className = previewing ? 'ri-stop-circle-line' : 'ri-play-line';
    });
}

function selectAudioItem(items, selectedItem) {
    items.forEach(item => {
        const selected = item === selectedItem;
        item.classList.toggle('selected', selected);
        item.setAttribute('aria-checked', String(selected));
        item.tabIndex = selected ? 0 : -1;
    });
}

function createAudioItem(audio, selected, getItems, { signal, onPreview }) {
    const meta = getAlarmAudioMetadata(audio.name);
    const item = document.createElement('div');
    item.className = `alarm-audio-item${selected ? ' selected' : ''}`;
    item.dataset.audioPath = String(audio.path || '');
    item.dataset.audioName = meta.name;
    item.dataset.audioKind = meta.kind;
    item.setAttribute('role', 'radio');
    item.setAttribute('aria-checked', String(selected));
    item.tabIndex = selected ? 0 : -1;

    const icon = document.createElement('div');
    icon.className = 'alarm-audio-icon';
    icon.innerHTML = `<i class="${meta.icon}" aria-hidden="true"></i><span class="alarm-audio-eq" aria-hidden="true"><span></span><span></span><span></span></span>`;

    const info = document.createElement('div');
    info.className = 'alarm-audio-info';
    const head = document.createElement('div');
    head.className = 'alarm-audio-head';
    const name = document.createElement('div');
    name.className = 'alarm-audio-name';
    name.textContent = meta.name;
    name.title = meta.name;
    const badge = document.createElement('span');
    badge.className = `alarm-audio-badge alarm-audio-badge--${meta.kind}`;
    badge.textContent = meta.tag;
    head.append(name, badge);

    const size = document.createElement('div');
    size.className = 'alarm-audio-size';
    size.textContent = meta.subtitle
        ? `${meta.subtitle} · ${formatAudioFileSize(audio.size)}`
        : formatAudioFileSize(audio.size);
    info.append(head, size);

    const previewButton = document.createElement('button');
    previewButton.className = 'alarm-audio-preview-btn';
    previewButton.type = 'button';
    previewButton.dataset.audioPath = item.dataset.audioPath;
    previewButton.setAttribute('aria-pressed', 'false');
    previewButton.setAttribute('aria-label', `预览 ${meta.name}`);
    previewButton.title = '试听铃声';
    previewButton.innerHTML = '<i class="ri-play-line" aria-hidden="true"></i>';
    previewButton.addEventListener('click', event => {
        event.stopPropagation();
        void onPreview(item.dataset.audioPath);
    }, { signal });

    const select = () => {
        selectAudioItem(getItems(), item);
        item.dispatchEvent(new Event('input', { bubbles: true }));
    };
    item.addEventListener('click', select, { signal });
    item.addEventListener('keydown', event => {
        if (event.target !== item) return;
        const items = getItems();
        const index = items.indexOf(item);
        const offset = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1
            : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0;
        if (offset || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const next = event.key === 'Home' ? items[0] : event.key === 'End' ? items.at(-1)
                : items[(index + offset + items.length) % items.length];
            selectAudioItem(items, next);
            next.dispatchEvent(new Event('input', { bubbles: true }));
            next.focus();
            return;
        }
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        select();
    }, { signal });
    item.append(icon, info, previewButton);
    return item;
}

function renderSoundConfig(container, audioFiles, handlers) {
    const group = document.createElement('div');
    group.className = 'alarm-input-group';

    const playableFiles = sortAlarmAudioFiles(
        audioFiles.filter(audio => String(audio?.path || '').length > 0)
    );

    const labelRow = document.createElement('div');
    labelRow.className = 'alarm-label-row';
    const label = document.createElement('div');
    label.className = 'alarm-label';
    label.title = '选择一个铃声，点击右侧播放按钮可试听或停止';
    const labelText = document.createElement('span');
    labelText.textContent = '选择提示音';
    label.appendChild(labelText);
    if (playableFiles.length > 0) {
        const count = document.createElement('span');
        count.className = 'alarm-audio-count';
        count.textContent = `${playableFiles.length} 首`;
        label.appendChild(count);
    }

    const tools = document.createElement('div');
    tools.className = 'alarm-audio-tools';
    const openFolderButton = document.createElement('button');
    openFolderButton.className = 'alarm-open-folder-btn';
    openFolderButton.type = 'button';
    openFolderButton.title = '打开音频文件夹';
    openFolderButton.setAttribute('aria-label', '打开音频文件夹');
    openFolderButton.innerHTML = '<i class="ri-folder-open-line" aria-hidden="true"></i>';
    openFolderButton.addEventListener('click', () => void handlers.onOpenFolder(), {
        signal: handlers.signal
    });
    tools.appendChild(openFolderButton);
    if (handlers.onReload) {
        const reload = document.createElement('button');
        reload.className = 'alarm-open-folder-btn';
        reload.type = 'button';
        reload.title = '刷新提示音列表';
        reload.setAttribute('aria-label', '刷新提示音列表');
        reload.innerHTML = '<i class="ri-refresh-line" aria-hidden="true"></i>';
        reload.addEventListener('click', () => void handlers.onReload(), { signal: handlers.signal });
        tools.appendChild(reload);
    }
    labelRow.append(label, tools);

    const list = document.createElement('div');
    list.className = 'alarm-audio-list';
    list.id = 'audioList';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', '提示音列表');
    if (playableFiles.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'alarm-no-audio';
        empty.innerHTML = '<i class="ri-music-line alarm-audio-empty__icon" aria-hidden="true"></i>';
        const title = document.createElement('p');
        title.textContent = '未找到音频文件';
        const hint = document.createElement('p');
        hint.className = 'alarm-audio-empty__hint';
        hint.textContent = '请将音频放入应用数据目录的 Kits/Alarm 文件夹';
        empty.append(title, hint);
        list.appendChild(empty);
    } else {
        const getItems = () => [...list.querySelectorAll('.alarm-audio-item')];
        playableFiles.forEach((audio, index) => {
            list.appendChild(createAudioItem(audio, index === 0, getItems, handlers));
        });
        syncAlarmAudioPreviewState(list, handlers.getPreviewPath?.() || '');
    }

    group.append(labelRow, list);
    container.appendChild(group);
    return playableFiles.length > 0;
}

function renderProgramConfig(container, { signal, onSelectProgram }) {
    container.innerHTML = `
        <div class="alarm-input-group">
            <span class="alarm-label">选择程序或脚本</span>
            <div class="alarm-file-picker">
                <div class="alarm-file-path" id="selectedFilePath">未选择文件</div>
                <button class="alarm-file-btn" id="selectFileBtn" type="button">
                    <i class="ri-folder-open-line" aria-hidden="true"></i> 浏览
                </button>
            </div>
        </div>`;
    container.querySelector('#selectFileBtn')?.addEventListener('click', () => {
        void onSelectProgram();
    }, { signal });
}

export function renderAlarmActionConfig(container, actionType, audioFiles, handlers) {
    container.replaceChildren();
    if (actionType === 'sound') return renderSoundConfig(container, audioFiles, handlers);
    if (actionType === 'run') renderProgramConfig(container, handlers);
    return true;
}
