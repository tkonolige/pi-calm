# pi-calm

面向 [Pi](https://github.com/badlogic/pi-mono) coding agent 的简洁对话式 transcript 展示扩展。

English | [简体中文](README.zh-CN.md)

## 功能

Calm **默认开启**。启用时：

| 保留显示 | 隐藏（仅展示层） |
| --- | --- |
| 用户真实提示 | 所有工具行（内置工具和用户自定义 custom tools） |
| 助手真实文本 | 思考 / CoT 区块（`/calm thinking` 可显示） |
| Pi 原生 `Working...` 行 | 带 `U+2063` envelope 的操作型用户行 |

工具仍然会执行，结果仍会保存在 session 中，也不会改变模型上下文、消息顺序或权限。关闭 Calm 后，隐藏内容会恢复显示。

## 安装

### GitHub

```sh
pi install git:github.com/JesseZhang97/pi-calm
```

### npm

```sh
pi install npm:pi-calm
```

### 本地路径

```sh
pi install /path/to/calm-mode
```

本包包含 `pi-package` keyword 和 `pi` manifest，可以被 Pi package gallery/index 发现。

安装后重启 Pi，或执行 `/reload`。

## 使用

```text
/calm on              # 开启 Calm，隐藏思考
/calm thinking        # 保持 Calm，切换思考 / CoT 显示
/calm off             # 关闭 Calm，恢复普通 transcript
```

只有这三个命令。输入 `/calm ` 后，Pi 会提供参数补全。

`Working...` 始终保持显示，扩展加载后不能被关闭。

## 偏好设置

默认保存于：

```text
~/.pi/agent/calm
```

| 文件内容 | 含义 |
| --- | --- |
| `on` | Calm 开启，隐藏思考（默认） |
| `on thinking` | Calm 开启，显示思考 / CoT |
| `off` | Calm 关闭 |

可通过 `PI_CALM_PREFERENCE_PATH` 覆盖保存路径。

## 展示范围

Calm 使用 Pi 的展示层 seam：

- 所有 `ToolExecutionComponent` 工具行都会隐藏，包括任意第三方 custom tools
- custom messages 和 custom entries 仍然显示
- compaction / branch summary 仍然显示
- `!` / `!!` 用户 bash 行仍然显示
- `/export` 和 `/share` 序列化时会临时恢复标准展示

隐藏只影响终端展示，不会删除 session 数据。

## 开发验证

```sh
node --experimental-strip-types tests/self-check.ts
```

## License

MIT
