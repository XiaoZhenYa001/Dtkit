/**
 * 工具模块索引。
 *
 * 启动阶段只注册轻量元数据；工具实现会在首次打开时通过显式
 * dynamic import 加载。显式路径也便于 Vite 为每个工具生成独立 chunk。
 */

export * from './toolRegistry.js';

import { registerToolManifest } from './toolRegistry.js';

export const toolManifests = Object.freeze([
    {
        id: 'sendinfo', name: '手机连接', icon: 'ri-wifi-line',
        colorClass: 'tool-card__icon--green', category: 'utility', status: 'ready',
        description: '连接 SendInfo 手机端，独立接收短信、文字、剪贴板和文件。',
        loader: () => import('./sendinfo/index.js')
    },
    {
        id: 'desktop-app-manager',
        name: '应用与图标管理',
        surface: 'internal',
        icon: 'ri-apps-2-line',
        colorClass: 'tool-card__icon--orange',
        category: 'utility',
        status: 'ready',
        description: '管理桌面整理识别到的应用、分类和自定义图标。',
        loader: () => import('./desktop-app-manager/index.js')
    },
    {
        id: 'timestamp-converter',
        name: '时间戳转换',
        icon: 'ri-time-line',
        colorClass: 'tool-card__icon--blue',
        category: 'dev',
        status: 'ready',
        description: '在 Unix 时间戳和日期时间之间相互转换。',
        loader: () => import('./timestamp-converter/index.js')
    },
    {
        id: 'json-formatter',
        name: 'JSON / YAML / XML 转换',
        icon: 'ri-code-box-line',
        colorClass: 'tool-card__icon--orange',
        category: 'dev',
        status: 'ready',
        description: '在本地完成 JSON、YAML 与 XML 的互转、校验、格式化和压缩。',
        loader: () => import('./json-formatter/index.js')
    },
    {
        id: 'text-diff',
        name: '文本对比',
        icon: 'ri-file-copy-line',
        colorClass: 'tool-card__icon--blue',
        category: 'dev',
        status: 'ready',
        description: '逐行对比文本，以行号和行内高亮定位差异。',
        loader: () => import('./text-diff/index.js')
    },
    {
        id: 'base64-codec',
        name: 'Base64 编解码',
        icon: 'ri-lock-2-line',
        colorClass: 'tool-card__icon--green',
        category: 'dev',
        status: 'ready',
        description: 'Base64 编码和解码，支持文本和二进制数据',
        loader: () => import('./base64-codec/index.js')
    },
    {
        id: 'hash-tool',
        name: 'MD5 / Hash',
        icon: 'ri-hashtag',
        colorClass: 'tool-card__icon--blue',
        category: 'dev',
        status: 'ready',
        description: '计算文本或文件的哈希值 (MD5, SHA-1, SHA-256, SHA-512)',
        loader: () => import('./hash-tool/index.js')
    },
    {
        id: 'qr-generator',
        name: '二维码生成',
        icon: 'ri-qr-code-line',
        colorClass: 'tool-card__icon--cyan',
        category: 'dev',
        status: 'ready',
        description: '生成自定义样式二维码，支持 Logo、多种格式下载',
        loader: () => import('./qr-generator/index.js')
    },
    {
        id: 'color-picker',
        name: '颜色提取器',
        icon: 'ri-palette-line',
        colorClass: 'tool-card__icon--pink',
        category: 'design',
        status: 'ready',
        description: '屏幕与图片取色、透明度调色、颜色转换与色板收藏。',
        loader: () => import('./color-picker/index.js')
    },
    {
        id: 'whiteboard',
        name: '白板',
        icon: 'ri-brush-2-line',
        colorClass: 'tool-card__icon--orange',
        category: 'design',
        status: 'ready',
        description: '鼠标、触控和压感笔书写，支持撤销、橡皮擦、本地保存与 PNG 导出。',
        loader: () => import('./whiteboard/index.js')
    },
    {
        id: 'clipboard-puzzle',
        name: '剪贴板拼图',
        icon: 'ri-clipboard-line',
        colorClass: 'tool-card__icon--green',
        category: 'design',
        status: 'ready',
        description: '收集文字、链接与图片，在无限画布中整理、区域截取并复制或导出 PNG。',
        loader: () => import('./clipboard-puzzle/index.js')
    },
    {
        id: 'html-preview',
        name: 'HTML 预览',
        icon: 'ri-code-box-line',
        colorClass: 'tool-card__icon--orange',
        category: 'design',
        status: 'ready',
        description: '实时预览 HTML/CSS/JS 代码效果',
        loader: () => import('./html-preview/index.js')
    },
    {
        id: 'image-compressor',
        name: '图片压缩',
        icon: 'ri-image-line',
        colorClass: 'tool-card__icon--indigo',
        category: 'design',
        status: 'planned',
        description: '无损压缩 PNG/JPG，支持批量。'
    },
    {
        id: 'favicon-generator',
        name: 'Favicon 生成',
        icon: 'ri-file-image-line',
        colorClass: 'tool-card__icon--yellow',
        category: 'design',
        status: 'planned',
        description: '一键生成多尺寸网站图标。'
    },
    {
        id: 'url-encoder',
        name: 'URL 编码',
        icon: 'ri-global-line',
        colorClass: 'tool-card__icon--blue',
        category: 'other',
        status: 'ready',
        description: 'URL 与表单编解码、逐行处理和查询参数检查。',
        loader: () => import('./url-encoder/index.js')
    },
    {
        id: 'crontab-explainer',
        name: 'Crontab 解释',
        icon: 'ri-terminal-box-line',
        colorClass: 'tool-card__icon--rose',
        category: 'other',
        status: 'ready',
        description: '解释五段 Cron，按起算时间预估执行计划。',
        loader: () => import('./crontab-explainer/index.js')
    },
    {
        id: 'unit-converter',
        name: '单位换算',
        icon: 'ri-calculator-line',
        colorClass: 'tool-card__icon--slate',
        category: 'other',
        status: 'ready',
        description: '数据、长度、温度等常用单位换算与精度设置。',
        loader: () => import('./unit-converter/index.js')
    },
    {
        id: 'alarm-clock',
        name: '定时闹钟',
        icon: 'ri-alarm-line',
        colorClass: 'tool-card__icon--rose',
        category: 'utility',
        status: 'ready',
        description: '创建倒计时、固定时间、整点报时、间隔提醒等定时任务',
        loader: () => import('./alarm-clock/index.js')
    },
    {
        id: 'file-batch',
        name: '文件批处理',
        icon: 'ri-file-list-3-line',
        colorClass: 'tool-card__icon--cyan',
        category: 'utility',
        status: 'ready',
        description: '实时预览、编号与查找替换，批量重命名、复制、移动和可恢复删除。',
        loader: () => import('./file-batch/index.js')
    },
    {
        id: 'transfer-station',
        name: '临时文件中转站',
        icon: 'ri-box-3-line',
        colorClass: 'tool-card__icon--orange',
        category: 'utility',
        status: 'ready',
        description: '本地临时保存文件，并按需通过局域网安全分享。',
        loader: () => import('./transfer-station/index.js')
    },
    {
        id: 'password-vault',
        name: '密码',
        surface: 'primary',
        icon: 'ri-lock-2-line',
        colorClass: 'tool-card__icon--orange',
        category: 'utility',
        status: 'ready',
        description: '当前 Windows 用户保护的本机密码库，支持快捷搜索、JSON/CSV 导入导出与安全复制。',
        loader: () => import('./password-vault/index.js')
    },
    {
        id: 'resource-center',
        name: '资源控制中心',
        icon: 'ri-dashboard-line',
        colorClass: 'tool-card__icon--green',
        category: 'utility',
        status: 'ready',
        description: '按需查看资源快照并配置低能耗策略。',
        loader: () => import('./resource-center/index.js')
    },
    {
        id: 'system-assistant',
        name: '系统助手',
        icon: 'ri-windows-line',
        colorClass: 'tool-card__icon--purple',
        category: 'utility',
        status: 'ready',
        description: '按需检测并安全管理开机启动项，后续系统小功能统一在这里扩展。',
        loader: () => import('./system-assistant/index.js')
    },
    {
        id: 'startup-manager',
        name: '自启动管理',
        icon: 'ri-rocket-2-line',
        colorClass: 'tool-card__icon--purple',
        category: 'utility',
        status: 'ready',
        description: '按需检测自动启动程序，打开文件位置，关闭或恢复自启动。',
        loader: () => import('./startup-manager/index.js')
    },
    {
        id: 'software-analysis',
        name: '软件分析',
        icon: 'ri-apps-2-line',
        colorClass: 'tool-card__icon--orange',
        category: 'utility',
        status: 'ready',
        description: '查看软件安装位置、登记大小，按需分析目录空间与关联自启动。',
        loader: () => import('./software-analysis/index.js')
    },
    {
        id: 'context-menu',
        name: '右键菜单管理',
        icon: 'ri-menu-2-line',
        colorClass: 'tool-card__icon--blue',
        category: 'utility',
        status: 'ready',
        description: '按文件、文件夹、桌面等场景整理右键菜单，支持可恢复的启停。',
        loader: () => import('./context-menu/index.js')
    },
    {
        id: 'text-snippets',
        name: '文本片段库',
        icon: 'ri-file-copy-2-line',
        colorClass: 'tool-card__icon--blue',
        category: 'utility',
        status: 'ready',
        description: '保存常用回复、代码和模板，通过快捷键快速搜索复制。',
        loader: () => import('./text-snippets/index.js')
    },
    {
        id: 'region-mirror',
        name: '区域悬浮',
        icon: 'ri-picture-in-picture-line',
        colorClass: 'tool-card__icon--green',
        category: 'utility',
        status: 'ready',
        description: '框选窗口中的视频或任意区域，实时置顶显示，支持拖动和等比缩放。',
        loader: () => import('./region-mirror/index.js')
    },
    {
        id: 'memo',
        name: '备忘录',
        icon: 'ri-file-text-line',
        colorClass: 'tool-card__icon--green',
        category: 'utility',
        status: 'ready',
        description: '时间线随手记录，支持清单、标签检索和归档。',
        loader: () => import('./memo/index.js')
    },
    {
        id: 'sticky-notes',
        name: '便签',
        icon: 'ri-sticky-note-line',
        colorClass: 'tool-card__icon--yellow',
        category: 'utility',
        status: 'ready',
        description: '模板速记、清单与 Markdown，分类检索、批量整理和备份，让桌面便签随手可用。',
        loader: () => import('./sticky-notes/index.js')
    },
    {
        id: 'timetable',
        name: '课表',
        icon: 'ri-calendar-line',
        colorClass: 'tool-card__icon--green',
        category: 'utility',
        status: 'ready',
        description: '周视图与日程、课程搜索、可视化周次、冲突预览和桌面小部件，从容安排每一周。',
        loader: () => import('./timetable/index.js')
    },
    {
        id: 'screenshot-annotator',
        name: '截图与标注',
        icon: 'ri-screenshot-2-line',
        colorClass: 'tool-card__icon--orange',
        category: 'design',
        status: 'ready',
        description: '区域与长截图、丰富标注、裁剪遮挡、本地文字识别与图片复制。',
        loader: () => import('./screenshot-annotator/index.js')
    }
]);

toolManifests.forEach(registerToolManifest);
