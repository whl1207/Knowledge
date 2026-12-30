# Noto Color Emoji

AI-KM 内置的彩色 Emoji 字体，供没有系统 Emoji 字体的 Linux（如统信 UOS）直接显示模型输出的图标表情。

- 来源：https://fonts.google.com/noto/specimen/Noto+Color+Emoji
- 构建：Google Fonts CSS API 返回的 11 个 woff2 子集（`emoji.css` 中的 unicode-range 规则），总大小约 2 MB
- 许可：SIL Open Font License 1.1，见同目录 `OFL.txt`

`emoji.css` 中每个 `@font-face` 的 `src` 已改写为同目录下的本地 woff2 文件；请保留子集与 unicode-range 的对应关系。
