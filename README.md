# Skill Hub Desktop

在一个窗口里查看、搜索和编辑 Claude Code、Codex、Cursor 等工具的本地 Skills。支持查看同名冲突、相似技能、版本记录和回收站。

本项目基于黄叔的 [Skill Hub](https://github.com/Backtthefuture/skillmanager/tree/d487b66cbffbe060fb54023ba5db7f5e28dfb72f) 开发，由社区独立维护。桌面版内置运行环境，日常使用无需安装 Node.js 或打开终端。

## 安装和启动

- macOS 用户打开与芯片架构匹配的 DMG，把 Skill Hub Desktop 拖到「应用程序」，然后双击打开。arm64 对应 Apple 芯片。
- Windows 用户运行 x64 版 EXE 安装程序，之后从桌面快捷方式或开始菜单启动。

预览构建供本地测试。macOS 使用临时签名，尚未经过 Apple 公证。Windows 预览构建未配置发行证书。

## 首次使用

1. 双击应用，等待自动扫描。再次启动会切回已有窗口。
2. 在左侧按工具或项目筛选，点击技能卡片查看内容。编辑会写回原目录中的 SKILL.md，可用 ⌘S 或 Ctrl+S 保存。
3. 如果首次打开时没有任何技能，可以在编程工具中安装一个技能，然后点击「一键扫描」。空列表下的「查看诊断信息」会显示扫描路径和结果。

常见扫描目录包括 `~/.claude/skills`、`~/.codex/skills`、`~/.cursor/skills`、`~/.agents/skills` 以及常用项目目录下的技能目录。已发现的目录会监听文件变化。启用和禁用操作沿用上游的 Claude Code 权限设置，复制和移动的目标也是 Claude Code 技能目录。使用 Git 同步功能需要另行安装 Git。

桌面版在本机回环地址使用临时端口，每次启动都会生成新的访问凭据。关闭窗口会停止本地服务。在 macOS 上点 Dock 图标可重开窗口，按 ⌘Q 退出应用。主题和侧栏状态会保存在应用数据目录中。

## 从源码运行

开发环境使用 Node.js 22.12 或更高版本和 npm。在项目根目录运行以下命令。

```sh
npm ci
npm run desktop
```

在 macOS 上执行 `npm run package:mac` 生成当前架构的 DMG，在 Windows 上执行 `npm run package:win` 生成 x64 安装程序。输出位于 `out/`。首次打包需要下载 Electron 和构建工具。也可手动运行 GitHub Actions 里的 Desktop preview 工作流，从运行结果下载构建产物。

开发网页版可使用 `npm run dev`。运行 `npm run build` 和 `npm start` 可启动独立网页版，默认使用本机 3456 端口。网页版支持以下环境变量。

- `PORT` 指定起始端口。
- `SKILL_HUB_NO_OPEN=1` 关闭自动打开浏览器。
- `SKILL_HUB_EXTRA_PATHS` 指定额外的技能目录，多个目录可用逗号分隔。

## 来源与许可

原作者为黄叔（Backtthefuture）。[上游 README](https://github.com/Backtthefuture/skillmanager/blob/d487b66cbffbe060fb54023ba5db7f5e28dfb72f/README.md#许可) 标注 MIT。本预览版保留原项目来源及作者信息。
