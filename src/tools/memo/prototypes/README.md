# 备忘录交互原型

用于选择备忘录的布局与交互方式。三个独立 HTML 页面位于同一 DtKit 对比外壳中，不接入正式工具库或原生数据。

从仓库根目录运行：

```powershell
python -m http.server 18764 --bind 127.0.0.1 --directory src/tools/memo/prototypes
```

打开 `http://127.0.0.1:18764/index.html?variant=A`，底部切换 A / B / C。也可单独打开各 HTML。

- `01-library.html`：三栏笔记库，适合分类与持续编辑。
- `02-timeline.html`：时间线随记，适合快速捕捉和回看。
- `03-board.html`：清单看板，适合把备忘转为行动。

页面中的内容为示例，各自使用独立浏览器 localStorage，真实支持编辑、自动保存、搜索、整理、恢复和 Markdown 下载。清除浏览器数据会清除这些原型数据；它们不是正式备忘录数据库。未实现云同步、原生提醒、附件和加密。选定方案后再按原生存储和多窗口生命周期要求实现正式工具。

参考项目（2026-10-29 审阅项目 README）：

- [Memos](https://github.com/usememos/memos)：自托管、个人时间线、Markdown，MIT。最贴近轻量随记的流程。
- [Joplin](https://github.com/laurent22/joplin)：离线优先的笔记与待办，笔记本、标签、搜索和 Markdown 导入导出。适合参考组织方式。
- [Trilium Notes](https://github.com/TriliumNext/Trilium)：层级知识库、富文本、版本和关系。适合参考结构化管理，完整功能规模超出 DtKit 当前备忘录需求。

本次独立编写 HTML/CSS/JavaScript；未复制上述项目代码、图标或商标。最终方案待用户选择，可组合不同方案的部件。
