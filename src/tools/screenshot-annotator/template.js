const paths = {
    capture: '<path d="M7 3H4a1 1 0 0 0-1 1v3m10-4h3a1 1 0 0 1 1 1v3M3 13v3a1 1 0 0 0 1 1h3m10-4v3a1 1 0 0 1-1 1h-3"/><rect x="6" y="6" width="8" height="8" rx="1.5"/>',
    select: '<path d="m5 3 11 7-5 1-2 5-4-13Z"/>',
    pen: '<path d="m13 4 3 3M4 16l3-1L17 5a1.4 1.4 0 0 0-2-2L5 13l-1 3Z"/>',
    highlight: '<path d="m12 3 5 5-7 7H5v-5l7-7Zm-7 12-2 2h5m2-11 5 5"/>',
    rect: '<rect x="3.5" y="4.5" width="13" height="11" rx="1.5"/>',
    ellipse: '<ellipse cx="10" cy="10" rx="7" ry="5.5"/>',
    line: '<path d="m4 16 12-12"/>',
    arrow: '<path d="m4 16 12-12M8 4h8v8"/>',
    text: '<path d="M4 5V3h12v2M10 3v14m-3 0h6"/>',
    step: '<circle cx="10" cy="10" r="7"/><path d="m8 8 2-2v8m-2 0h4"/>',
    mosaic: '<rect x="3" y="3" width="14" height="14" rx="2"/><path d="M8 3v14m4-14v14M3 8h14M3 12h14"/>',
    blur: '<path d="M10 2.8c-3.2 4.3-5.4 6.9-5.4 9.6a5.4 5.4 0 0 0 10.8 0c0-2.7-2.2-5.3-5.4-9.6Z"/><path d="M8 13.2a2.2 2.2 0 0 0 2.2 2"/>',
    redact: '<rect x="3" y="5" width="14" height="10" rx="1.5" fill="currentColor" stroke="none"/><path d="M6 3h8M6 17h8"/>',
    spotlight: '<circle cx="10" cy="10" r="3.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2m-12.7-5.3 1.4 1.4m7.6 7.6 1.4 1.4m0-10.4-1.4 1.4m-7.6 7.6-1.4 1.4"/>',
    crop: '<path d="M5 2v12a1 1 0 0 0 1 1h12M2 5h12a1 1 0 0 1 1 1v12"/>',
    import: '<rect x="3" y="3" width="14" height="14" rx="2"/><path d="m3 13 4-4 4 4 2-2 4 4"/><circle cx="12.5" cy="6.5" r=".7" fill="currentColor"/>',
    copy: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M12 4V3H5a2 2 0 0 0-2 2v7h1"/>',
    pin: '<path d="m12.5 3.5 4 4-2.3 2.3.8 3.2-2.2-1.2-3.3 3.3-1.5-1.5 3.3-3.3-1.2-2.2 3.2.8 2.2-2.4ZM6 14l-3 3"/>',
    save: '<path d="M10 3v10m-4-4 4 4 4-4M3 13v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/>',
    down: '<path d="m6 8 4 4 4-4"/>',
    undo: '<path d="M7 5 3 9l4 4m-4-4h8a5 5 0 0 1 5 5v1"/>',
    redo: '<path d="M13 5 17 9l-4 4m4-4H9a5 5 0 0 0-5 5v1"/>',
    minus: '<path d="M5 10h10"/>',
    plus: '<path d="M5 10h10M10 5v10"/>',
    fit: '<path d="M7 3H3v4m10-4h4v4M3 13v4h4m6 0h4v-4"/><path d="M7 7h6v6H7Z"/>',
    round: '<path d="M4 16V9a5 5 0 0 1 5-5h7M10 16h6V10"/>',
    ocr: '<path d="M6 3H3v3m11-3h3v3M3 14v3h3m8 0h3v-3M6 7h8M6 10h8M6 13h5"/>',
    clock: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4l3 2"/>',
    long: '<rect x="5" y="2.5" width="10" height="15" rx="1.5"/><path d="M8 8h4m-2-3v6m-2 2 2 2 2-2"/>',
    delete: '<path d="M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8 8v6m4-6v6"/>',
    clear: '<path d="M4 8a6 6 0 1 1 1 7M4 3v5h5"/>',
    front: '<rect x="8" y="3" width="9" height="9" rx="1.5"/><path d="M5 8H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-1"/>',
    back: '<rect x="3" y="8" width="9" height="9" rx="1.5"/><path d="M8 5V4a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-1"/>',
    close: '<path d="m5 5 10 10M15 5 5 15"/>',
    check: '<path d="m4 10 4 4 8-8"/>',
    help: '<circle cx="10" cy="10" r="7"/><path d="M8 7a2 2 0 1 1 3 1.7c-.9.5-1 1-1 1.8M10 13.5h.01"/>',
    shield: '<path d="m10 2 6 3v5c0 4-6 7-6 7s-6-3-6-7V5l6-3Z"/><path d="m7 9 2 2 4-4"/>',
    rotate: '<path d="M15 5.5A6.5 6.5 0 1 0 16.5 11"/><path d="M15 2.5v3.5h-3.5"/>',
    flipH: '<path d="M10 3v14M4 14l4-4-4-4v8Zm12 0-4-4 4-4v8Z"/>',
    flipV: '<path d="M3 10h14M14 4l-4 4-4-4h8Zm0 12-4-4-4 4h8Z"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 8.3v6.2a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5v-8Z"/>',
};

const icon = name => `<svg class="capture-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.capture}</svg>`;

const modes = [
    ['select', '选择', 'V'], ['pen', '画笔', 'P'], ['highlight', '荧光', 'H'],
    ['rect', '矩形', 'R'], ['ellipse', '椭圆', 'E'], ['line', '直线', 'L'], ['arrow', '箭头', 'A'],
    ['text', '文字', 'T'], ['step', '编号', 'N'],
    ['mosaic', '马赛克', 'M'], ['blur', '模糊', 'U'], ['redact', '遮挡', 'B'], ['spotlight', '聚焦', 'K'], ['crop', '裁剪', 'C'],
];

const colorPresets = [
    ['#cf6c43', '赤陶橙'],
    ['#ef4444', '珊瑚红'],
    ['#007aff', '晴空蓝'],
    ['#f59e0b', '琥珀黄'],
    ['#22a06b', '森绿'],
    ['#8b5cf6', '紫罗兰'],
    ['#ffffff', '纯白'],
    ['#1d1d1f', '墨黑'],
];

const backdrops = [
    ['none', '无背景'],
    ['sunset', '暖霞'],
    ['ocean', '深海'],
    ['forest', '松影'],
    ['lavender', '暮紫'],
    ['obsidian', '黑曜'],
    ['paper', '暖纸'],
];

const beautifierPresets = [
    ['clean', '原图'],
    ['card', '洁白卡片'],
    ['sunset-pro', '日落幻彩'],
    ['dark-showcase', '暗夜精装'],
    ['minimal-paper', '海洋悬浮'],
];

function modeButton([mode, label, key]) {
    return `<button ${mode === 'rect' ? 'id="captureShapeTrigger" ' : ''}class="capture-mode${mode === 'pen' ? ' is-active' : ''}" type="button" data-capture-mode="${mode}" aria-pressed="${mode === 'pen'}" aria-label="${label} (${key})" title="${label} (${key})">${icon(mode)}<span>${label}</span><kbd>${key}</kbd></button>`;
}

/** Screenshot workspace markup; editing and lifecycle are managed by index.js. */
function captureIllustration() {
    return `<svg viewBox="0 0 210 140" class="capture-empty-mark" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="shotSky" x2="0" y2="1"><stop stop-color="#8fcbfa"/><stop offset="1" stop-color="#e2f7fd"/></linearGradient>
          <linearGradient id="shotLand" x2="1" y2="1"><stop stop-color="#29b9a1"/><stop offset="1" stop-color="#087779"/></linearGradient>
          <linearGradient id="shotPen" x2="1" y2="0"><stop stop-color="#fe954a"/><stop offset=".44" stop-color="#ffb455"/><stop offset="1" stop-color="#e86f3d"/></linearGradient>
          <clipPath id="shotMask"><rect x="38" y="23" width="133" height="91" rx="13"/></clipPath>
        </defs>
        <rect x="33" y="19" width="142" height="99" rx="17" transform="rotate(-10 104 68)" fill="#94cbd7" stroke="#edfaff" stroke-width="2"/>
        <rect x="32" y="17" width="145" height="103" rx="18" fill="#ffffff" stroke="#d3e6f6"/>
        <g clip-path="url(#shotMask)">
          <path d="M37 20h136v96H37z" fill="url(#shotSky)"/>
          <circle cx="133" cy="47" r="13" fill="#fff4c1"/>
          <path d="M35 86Q55 76 74 56T113 64T178 68V117H35Z" fill="#79b3cb"/>
          <path d="M33 75Q57 50 93 79T180 64V118H33Z" fill="#7aded0"/>
          <path d="M35 96C76 107 106 62 131 72S169 94 180 86V122H35Z" fill="url(#shotLand)"/>
          <rect x="56" y="39" width="94" height="58" rx="3" stroke="white" stroke-dasharray="4 3" stroke-width="1.5"/>
          <path d="M66 39H56v10m84-10h10v10M56 87v10h10m74 0h10V87" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        <g transform="translate(190 42) rotate(39)">
          <rect x="-9" width="18" height="82" rx="6" fill="url(#shotPen)"/>
          <path d="M-9 14H9" stroke="#fff" stroke-width="5"/>
          <path d="M-9 76H9L0 96Z" fill="#ffe0b9"/>
          <path d="M-4 87H4L0 96Z" fill="#334754"/>
        </g>
    </svg>`;
}

export function template() {
    return `<section class="capture-shell" data-ready="false" aria-label="截图与标注工作台">
      <header class="capture-toolbar">
        <div class="capture-identity">
          <span class="capture-identity-mark">${icon('capture')}</span>
          <div class="capture-identity-copy">
            <h2>截图与标注</h2>
            <small id="captureDimensions">等待一张图像</small>
          </div>
        </div>
        <div class="capture-source-actions">
          <button id="captureImport" class="capture-button" type="button" title="导入图片 (Ctrl+O)，也可拖放或粘贴">${icon('import')}<span>导入图片</span></button>
          <input id="captureFile" class="capture-sr-only" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" aria-label="选择要标注的图片" tabindex="-1">
          <div class="capture-split-button capture-tool-group">
            <button id="captureAgain" class="capture-button capture-button--capture" type="button" title="在屏幕上选择区域截图">${icon('capture')}<span id="captureAgainLabel">开始截图</span></button>
            <button id="captureOptionsTrigger" class="capture-button capture-split-button__more" type="button" aria-label="更多截图选项" title="延时截图与长截图" aria-haspopup="dialog" aria-expanded="false" aria-controls="captureOptionsMenu">${icon('down')}</button>
            <div id="captureOptionsMenu" class="capture-tool-menu capture-options-menu" role="dialog" aria-label="截图选项" hidden>
              <div class="capture-tool-menu__title"><strong>截图选项</strong><small>延时截取菜单弹窗，或拼接长图</small></div>
              <label class="capture-option-row" for="captureDelay"><span>${icon('clock')}延时截图</span><select id="captureDelay"><option value="0">立即</option><option value="3">3 秒后</option><option value="5">5 秒后</option><option value="10">10 秒后</option></select></label>
              <button id="captureLong" class="capture-menu-action" type="button" title="手动滚轮或自动滚动拼接所选区域">${icon('long')}<span><strong>长截图</strong><small>手动滚轮或自动滚动拼接</small></span>${icon('arrow')}</button>
            </div>
          </div>
        </div>
        <div class="capture-actions">
          <button id="capturePin" class="capture-button capture-button--pin" type="button" title="将当前成品钉在桌面置顶悬浮" disabled>${icon('pin')}<span>贴图</span></button>
          <button id="captureCopy" class="capture-button capture-button--copy" type="button" title="复制图片 (Ctrl+C)" disabled>${icon('copy')}<span>复制图片</span></button>
          <button id="captureSave" class="capture-button capture-button--primary capture-save" type="button" title="保存图片 (Ctrl+S)" disabled>${icon('save')}<span id="captureSaveLabel">保存 PNG</span></button>
        </div>
      </header>

      <div class="capture-editbar">
        <div class="capture-tools" role="toolbar" aria-label="标注工具">
          <div class="capture-mode-group" role="group" aria-label="选择与笔刷">${modes.slice(0, 3).map(modeButton).join('')}</div>
          <span class="capture-divider" aria-hidden="true"></span>
          <div class="capture-mode-group" role="group" aria-label="形状">${modes.slice(3, 7).map(modeButton).join('')}</div>
          <span class="capture-divider" aria-hidden="true"></span>
          <div class="capture-mode-group" role="group" aria-label="文字与步骤">${modes.slice(7, 9).map(modeButton).join('')}</div>
          <span class="capture-divider" aria-hidden="true"></span>
          <div class="capture-mode-group" role="group" aria-label="隐私聚焦与裁剪">${modes.slice(9).map(modeButton).join('')}</div>
        </div>
        <div class="capture-utilities">
          <button id="captureCompare" class="capture-compare" type="button" aria-label="按住对比原图" aria-pressed="false" title="按住查看原图" disabled>
            <svg class="capture-icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none" aria-hidden="true"><path d="M12 2v20M8 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3M16 5h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-3M16 10l4-4m-4 10 5-5"/></svg>
            <span>按住对比</span>
          </button>
          <div class="capture-history" role="group" aria-label="编辑历史">
            <button id="captureUndo" class="capture-icon-button" type="button" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled>${icon('undo')}</button>
            <button id="captureRedo" class="capture-icon-button" type="button" title="重做 (Ctrl+Shift+Z)" aria-label="重做" disabled>${icon('redo')}</button>
          </div>
          <span class="capture-divider" aria-hidden="true"></span>
          <button id="captureOcr" class="capture-icon-button" type="button" title="识别图中文字 (OCR)" aria-label="识别图中文字" disabled>${icon('ocr')}</button>
          <div class="capture-tool-group">
            <button id="captureCanvasTrigger" class="capture-icon-button" type="button" title="画布美化、旋转与导出设置" aria-label="截图外观与导出设置" aria-haspopup="dialog" aria-expanded="false" aria-controls="captureCanvasMenu" disabled>${icon('round')}</button>
            <div id="captureCanvasMenu" class="capture-tool-menu capture-canvas-menu" role="dialog" aria-label="截图外观与导出设置" hidden>
              <div class="capture-tool-menu__title"><strong>画布美化与导出</strong><small>一键预设、水印、变换与输出格式</small></div>
              <div class="capture-preset-section">
                <div class="capture-preset-header">
                  <span>美化预设</span>
                  <div class="capture-preset-default-actions">
                    <button id="captureSaveDefaultBeautifier" class="capture-mini-link" type="button" title="将当前美化与水印样式设为默认">设为默认</button>
                    <button id="captureResetDefaultBeautifier" class="capture-mini-link" type="button" title="清除已保存的默认样式" hidden>还原</button>
                  </div>
                </div>
                <div class="capture-preset-grid" role="group" aria-label="一键美化预设">${beautifierPresets.map(([key, label]) => `<button type="button" class="capture-preset-chip" data-beautify-preset="${key}" aria-pressed="false">${label}</button>`).join('')}</div>
              </div>
              <label class="capture-range-label" for="captureCornerRadius"><span>画面圆角</span><output id="captureCornerRadiusValue" for="captureCornerRadius">0 px</output></label>
              <input id="captureCornerRadius" type="range" min="0" max="64" value="0" aria-label="画面圆角">
              <label class="capture-range-label" for="captureBeautifyPadding"><span>画布留白</span><output id="captureBeautifyPaddingValue" for="captureBeautifyPadding">0 px</output></label>
              <input id="captureBeautifyPadding" type="range" min="0" max="96" step="4" value="0" aria-label="画布留白">
              <div class="capture-backdrop-section">
                <span>渐变背景</span>
                <div class="capture-backdrop-grid" role="group" aria-label="画布背景预设">${backdrops.map(([key, label]) => `<button type="button" class="capture-backdrop-chip${key === 'none' ? ' is-active' : ''}" data-backdrop="${key}" aria-pressed="${key === 'none'}" title="${label}"><i class="capture-backdrop-dot" data-backdrop-dot="${key}"></i><span>${label}</span></button>`).join('')}</div>
              </div>
              <label class="capture-option-row capture-checkbox-row" for="captureBeautifyShadow"><span>卡片阴影</span><input id="captureBeautifyShadow" type="checkbox"></label>
              <div class="capture-watermark-section">
                <span>轻水印</span>
                <input id="captureWatermarkText" class="capture-watermark-input" type="text" maxlength="60" placeholder="输入水印文字（如 @DtKit）" aria-label="水印文字">
                <div class="capture-watermark-controls">
                  <select id="captureWatermarkMode" aria-label="水印排版">
                    <option value="tile">斜向平铺</option>
                    <option value="corner">右下角标</option>
                  </select>
                  <label class="capture-watermark-alpha" for="captureWatermarkOpacity">
                    <input id="captureWatermarkOpacity" type="range" min="5" max="60" step="5" value="16" aria-label="水印透明度">
                    <output id="captureWatermarkOpacityValue" for="captureWatermarkOpacity">16%</output>
                  </label>
                </div>
              </div>
              <div class="capture-transform-row" role="group" aria-label="图像变换">
                <button id="captureRotateCw" class="capture-chip-btn" type="button" title="顺时针旋转 90°">${icon('rotate')}<span>旋转</span></button>
                <button id="captureFlipH" class="capture-chip-btn" type="button" title="水平翻转">${icon('flipH')}<span>水平</span></button>
                <button id="captureFlipV" class="capture-chip-btn" type="button" title="垂直翻转">${icon('flipV')}<span>垂直</span></button>
              </div>
              <label class="capture-option-row" for="captureExportFormat"><span>导出格式</span><select id="captureExportFormat"><option value="png">PNG 无损</option><option value="jpeg">JPEG 轻量</option><option value="webp">WebP 现代</option></select></label>
              <label class="capture-option-row" for="captureExportScale"><span>导出倍率</span><select id="captureExportScale"><option value="1">1× 原始尺寸</option><option value="2">2× 双倍尺寸</option></select></label>
              <button id="captureClear" class="capture-menu-action capture-danger" type="button" title="移除图像和全部标注">${icon('clear')}<span>移除当前图像</span></button>
            </div>
          </div>
          <button id="captureHelp" class="capture-icon-button" type="button" title="快捷键与使用提示" aria-label="快捷键与使用提示">${icon('help')}</button>
        </div>
      </div>

      <div class="capture-properties">
        <div class="capture-brush-properties" role="group" aria-label="标注样式">
          <label class="capture-color-control" title="自定义标注颜色"><input id="captureColor" type="color" value="#cf6c43" aria-label="自定义标注颜色"><span>颜色</span></label>
          <div class="capture-color-presets" role="group" aria-label="常用颜色">${colorPresets.map(([color, name]) => `<button type="button" class="capture-color-swatch${color === '#cf6c43' ? ' is-active' : ''}" data-capture-color="${color}" aria-label="${name}" aria-pressed="${color === '#cf6c43'}" title="${name}"></button>`).join('')}</div>
          <span class="capture-divider" aria-hidden="true"></span>
          <label id="captureSizeLabel" class="capture-size-label" for="captureSize">粗细</label>
          <input id="captureSize" type="range" min="2" max="40" value="5" aria-label="标注粗细">
          <output id="captureSizeValue" for="captureSize">5 px</output>
          <div class="capture-tool-group">
            <button id="captureShapeOptionsTrigger" class="capture-style-trigger" type="button" title="描边、填充、箭头与文字样式" aria-label="形状与文字样式" aria-haspopup="dialog" aria-expanded="false" aria-controls="captureShapeMenu">${icon('rect')}<span>样式</span>${icon('down')}</button>
            <div id="captureShapeMenu" class="capture-tool-menu capture-shape-menu" role="dialog" aria-label="形状与文字样式" hidden>
              <div class="capture-tool-menu__title"><strong>标注样式</strong><small>即时作用于当前或选中标注</small></div>
              <div class="capture-style-section">
                <span>形状填充</span>
                <div class="capture-style-toggle" role="group" aria-label="形状样式"><button class="is-active" type="button" data-shape-style="outline" aria-pressed="true">${icon('rect')}描边</button><button type="button" data-shape-style="fill" aria-pressed="false">${icon('redact')}填充</button></div>
              </div>
              <div class="capture-style-section">
                <span>线条样式</span>
                <div class="capture-style-toggle" role="group" aria-label="线条样式"><button class="is-active" type="button" data-stroke-dash="solid" aria-pressed="true">实线</button><button type="button" data-stroke-dash="dashed" aria-pressed="false">虚线</button></div>
              </div>
              <div class="capture-style-section">
                <span>箭头外观</span>
                <div class="capture-style-toggle" role="group" aria-label="箭头外观"><button class="is-active" type="button" data-arrow-style="open" aria-pressed="true">经典</button><button type="button" data-arrow-style="filled" aria-pressed="false">实心</button></div>
              </div>
              <div class="capture-style-section">
                <span>文字效果</span>
                <div class="capture-style-toggle capture-style-toggle--3" role="group" aria-label="文字效果"><button class="is-active" type="button" data-text-style="plain" aria-pressed="true">纯字</button><button type="button" data-text-style="badge" aria-pressed="false">标签</button><button type="button" data-text-style="outline" aria-pressed="false">描边</button></div>
              </div>
            </div>
          </div>
        </div>
        <div id="captureSelectionActions" class="capture-selection-actions" role="group" aria-label="选中标注操作" hidden>
          <span class="capture-selection-label">已选中</span>
          <button id="captureDuplicate" class="capture-icon-button" type="button" title="复制选中标注 (Ctrl+D)" aria-label="复制选中标注">${icon('copy')}</button>
          <button id="captureBringFront" class="capture-icon-button" type="button" title="移至顶层" aria-label="移至顶层">${icon('front')}</button>
          <button id="captureSendBack" class="capture-icon-button" type="button" title="移至底层" aria-label="移至底层">${icon('back')}</button>
          <button id="captureDelete" class="capture-icon-button capture-danger" type="button" title="删除选中标注 (Delete)" aria-label="删除选中标注" disabled>${icon('delete')}</button>
        </div>
        <div id="captureCropActions" class="capture-crop-actions" role="group" aria-label="裁剪操作" hidden>
          <output id="captureCropSize">拖动选取裁剪范围</output>
          <button id="captureCropReset" class="capture-text-button" type="button">还原全图</button>
          <button id="captureCropCancel" class="capture-text-button" type="button" title="取消裁剪 (Esc)">取消</button>
          <button id="captureCropApply" class="capture-text-button capture-text-button--primary" type="button" title="应用裁剪 (Enter)">${icon('check')}应用裁剪</button>
        </div>
      </div>

      <div class="capture-workspace">
        <div id="captureStage" class="capture-stage" tabindex="0" aria-label="图像编辑区域，空格拖动画布，Ctrl 加滚轮缩放">
          <div id="captureStageContent" class="capture-stage-content">
            <div id="captureViewport" class="capture-viewport" hidden>
              <canvas id="captureCanvas" aria-label="截图画布"></canvas>
              <canvas id="captureOverlay" aria-label="标注编辑画布"></canvas>
              <div id="captureBrushCursor" class="capture-brush-cursor" hidden aria-hidden="true"></div>
              <textarea id="captureInlineText" class="capture-inline-text" maxlength="2000" rows="1" wrap="off" hidden aria-label="输入文字标注，Enter 确认，Shift 加 Enter 换行" spellcheck="false"></textarea>
            </div>
          </div>
          <div id="captureLoading" class="capture-loading" data-state="ready">
            ${captureIllustration()}
            <strong>拖入图片开始标注</strong>
            <span>也可以按 Ctrl + V 粘贴剪贴板里的图片</span>
            <div class="capture-empty-actions">
              <button id="captureEmptyLong" class="capture-button" type="button">${icon('long')}长截图</button>
            </div>
            <div id="captureRecentStrip" class="capture-recent-strip" hidden>
              <span class="capture-recent-title">最近编辑</span>
              <div id="captureRecentList" class="capture-recent-list" role="list"></div>
            </div>
            <small>支持 PNG、JPG、WebP、GIF 和 BMP</small>
          </div>
          <div class="capture-drop-hint" aria-hidden="true">${icon('import')}松开以导入图片</div>
        </div>
        <aside id="captureOcrPanel" class="capture-ocr-panel" aria-label="文字识别结果" hidden>
          <header>
            <div><span class="capture-panel-mark">${icon('ocr')}</span><strong>图中文字</strong></div>
            <button id="captureOcrClose" class="capture-icon-button" type="button" aria-label="关闭文字识别结果" title="关闭">${icon('close')}</button>
          </header>
          <p>识别结果可以直接编辑与复制。</p>
          <textarea id="captureOcrText" aria-label="可编辑的文字识别结果" placeholder="识别结果将在这里显示…" spellcheck="false"></textarea>
          <footer>
            <span>${icon('shield')}本地识别</span>
            <button id="captureOcrCopy" class="capture-text-button capture-text-button--primary" type="button">${icon('copy')}复制文字</button>
          </footer>
        </aside>
      </div>

      <footer class="capture-footer">
        <div class="capture-status-group">
          <span id="captureStatus" role="status" aria-live="polite">准备就绪，可截图、导入或粘贴图片。</span>
          <button id="captureRevealFile" class="capture-reveal-btn" type="button" hidden title="在资源管理器中定位已保存的截图">${icon('folder')}<span>打开位置</span></button>
        </div>
        <div class="capture-footer-end">
          <span class="capture-shortcuts"><kbd>空格</kbd> 平移 <span>·</span> <kbd>Ctrl</kbd> + 滚轮缩放 <span>·</span> <kbd>[</kbd><kbd>]</kbd> 粗细</span>
          <div class="capture-zoom" role="group" aria-label="截图缩放">
            <button id="captureZoomOut" class="capture-icon-button" type="button" title="缩小 (-)" aria-label="缩小" disabled>${icon('minus')}</button>
            <button id="captureZoomToggle" class="capture-zoom-readout" type="button" title="点击切换 100% / 适应窗口 (0 / 1)" disabled><output id="captureZoomValue" aria-live="off">100%</output></button>
            <button id="captureZoomIn" class="capture-icon-button" type="button" title="放大 (+)" aria-label="放大" disabled>${icon('plus')}</button>
            <button id="captureZoomFit" class="capture-icon-button" type="button" title="适合窗口 (0)" aria-label="适合窗口" disabled>${icon('fit')}</button>
          </div>
        </div>
      </footer>

      <dialog id="captureLongDialog" class="capture-dialog capture-long-dialog" aria-labelledby="captureLongTitle">
        <form method="dialog">
          <header>
            <span class="capture-dialog-mark">${icon('long')}</span>
            <div><h3 id="captureLongTitle">长截图</h3><p>选择固定范围，再按需要滚动拼接。</p></div>
          </header>
          <div class="capture-long-directions" role="group" aria-label="拼接方向">
            <button class="is-active" data-long-direction="vertical" type="button" aria-pressed="true">${icon('long')}<strong>纵向拼接</strong><span>网页、聊天记录</span></button>
            <button data-long-direction="horizontal" type="button" aria-pressed="false">${icon('long')}<strong>横向拼接</strong><span>表格、横向画布</span></button>
          </div>
          <label class="capture-option-row" for="captureLongMode"><span>滚动方式</span><select id="captureLongMode"><option value="manual">手动滚轮</option><option value="automatic">自动滚动</option></select></label>
          <label class="capture-option-row" for="captureLongSegments"><span>最多采集</span><span><input id="captureLongSegments" type="number" min="2" max="20" value="12"> 段</span></label>
          <p id="captureLongNote" class="capture-dialog-note">将鼠标放在选区内，自行缓慢向下（横向时向右）滚动，每次保留至少半屏重叠并稍停。Enter 完成，Esc 取消；10 分钟或达到段数上限时结束。</p>
          <p class="capture-dialog-note">开始截图会最小化 DtKit 主界面和独立窗口，完成或取消后可从任务栏恢复并查看结果。</p>
          <footer>
            <button id="captureLongCancel" class="capture-button" type="button">取消</button>
            <button id="captureLongStart" class="capture-button capture-button--primary capture-long-primary" type="button">选择范围并开始${icon('arrow')}</button>
          </footer>
        </form>
      </dialog>

      <dialog id="captureHelpDialog" class="capture-dialog capture-help-dialog" aria-labelledby="captureHelpTitle">
        <form method="dialog">
          <header>
            <span class="capture-dialog-mark">${icon('help')}</span>
            <div><h3 id="captureHelpTitle">快捷键与标注技巧</h3><p>按住「对比」查看标注前的画面。含马赛克、模糊或遮挡时不可用。</p></div>
            <button class="capture-icon-button capture-dialog-close" value="close" aria-label="关闭使用提示" title="关闭">${icon('close')}</button>
          </header>
          <div class="capture-help-tools">${modes.map(([mode, label, key]) => `<span>${icon(mode)}${label}<kbd>${key}</kbd></span>`).join('')}</div>
          <div class="capture-help-shortcuts">
            <div><span>撤销 / 重做</span><span><kbd>Ctrl Z</kbd><kbd>Ctrl Shift Z</kbd></span></div>
            <div><span>复制图片 / 保存</span><span><kbd>Ctrl C</kbd><kbd>Ctrl S</kbd></span></div>
            <div><span>复制 / 删除选中标注</span><span><kbd>Ctrl D</kbd><kbd>Delete</kbd></span></div>
            <div><span>平移 / 缩放 / 100% / 适应</span><span><kbd>空格拖动</kbd><kbd>Ctrl 滚轮</kbd><kbd>1</kbd><kbd>0</kbd></span></div>
            <div><span>增减粗细 / 确认 / 取消</span><span><kbd>[</kbd><kbd>]</kbd><kbd>Enter</kbd><kbd>Esc</kbd></span></div>
          </div>
          <p class="capture-dialog-note">双击文字可重新编辑；编辑文字时可直接切换颜色与标签/描边样式。按住 Shift 绘制正方形、圆形或约束线条角度；文字中使用 Shift + Enter 换行。</p>
          <footer><button class="capture-button capture-button--primary" value="close">开始创作</button></footer>
        </form>
      </dialog>
    </section>`;
}
