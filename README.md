# MIDI Studio

MIDI Studio 是一款基于 Electron + React + TypeScript 的桌面 MIDI 调试与监听工具。界面参考 StudioCode 的 Web MIDI Tester，并针对桌面使用做了增强：可视化钢琴、Pitch/Mod 滚轮、IN/OUT 双向事件监视器、消息预设、任意字节发送，以及可拖拽的模块化工作区。

[下载 Windows 安装包](https://github.com/ASMBanner68m31/miditool/releases/latest) · [使用交流与问答](https://github.com/ASMBanner68m31/miditool/discussions) · [查看星标](https://github.com/ASMBanner68m31/miditool/stargazers)

- 当前版本：1.0.18
- 平台：Windows（NSIS 安装包）、macOS（DMG）
- 界面语言：中文 + MIDI 英文术语

## 界面预览

[![MIDI Studio 主界面](https://github.com/user-attachments/assets/942874a2-74f3-4270-be28-501b87704658)](docs/screenshots/main-window.png)

主工作区：左侧为消息卡片与任意消息发送，右侧为预设面板，中部为虚拟钢琴与 Pitch/Mod 滚轮，底部为 IN/OUT 双向监视器。

[![虚拟钢琴与滚轮](https://github.com/user-attachments/assets/42c42fa2-f852-45a2-9e3a-733461409a06)](docs/screenshots/piano-wheel.png)

彩虹键盘按音高分配色相，按住琴键时显示实时 Aftertouch 数值；力度越大颜色仅略微加深。

[![IN/OUT 事件监视器](https://github.com/user-attachments/assets/4a4da1f7-65e1-4ebc-badf-73618714e8e9)](docs/screenshots/monitors.png)

输入与输出各自独立的监视器，支持类型过滤、暂停、清空、跳转最新以及 CSV/JSON 导出。

## 功能特性

### 设备管理

- 顶部设备栏自动枚举系统 MIDI 输入/输出设备，并监听设备热插拔。
- 输入设备支持多选，可同时监听多个设备的输入消息。
- 输出目标支持三种模式：不输出、单个设备、全部设备（广播）。
- 设备选择会持久化，下次启动自动恢复。
- 顶部状态胶囊显示 MIDI 授权状态与设备数量。

### 消息卡片

内置 7 种常用消息卡片，每张卡片都可独立配置通道与数据：

| 卡片 | 状态字节 | 字段 |
| --- | --- | --- |
| Note On | 0x90 | Note / Velocity |
| Note Off | 0x80 | Note / Velocity |
| Poly Key Pressure | 0xA0 | Note / Pressure |
| Control Change | 0xB0 | Controller / Value |
| Program Change | 0xC0 | Program |
| Channel Pressure | 0xD0 | Pressure |
| Pitch Bend | 0xE0 | LSB / MSB |

- 1–16 通道一键切换，数值支持滑杆与数字输入。
- 底部实时显示即将发送的 HEX 字节。
- 按下 Enter 可快速发送（输入框聚焦时除外）。
- 卡片可折叠，折叠后仅保留标题栏。
- 点击书签按钮可把当前配置保存为预设。

### 任意消息 / SysEx

- 支持十六进制或十进制输入，例如 `90 3C 64`、`0xF0 0x7E 0x7F 0x09 0x01 0xF7`。
- 多个字节可用空格、逗号或分号分隔。
- 可开启「SysEx 7-bit mask」，自动把数据区字节与 0x7F。
- 输入时实时解析并显示消息类型与摘要，单次最多 512 字节。

### 虚拟钢琴

- 37 键（C4–C7），八度可调，白键/黑键完整渲染。
- 彩虹配色：按音高分配色相，按下后为明亮粉彩，力度越大仅略微加深。
- Velocity 滑杆（1–127）控制 Note On 力度。
- 按住琴键可持续发送 Aftertouch：
  - 关：不发送压力
  - Poly：发送 Poly Key Pressure（0xA0）
  - Channel：发送 Channel Pressure（0xD0）
- 压力值从 0 递增到 127，松开归零；键面实时显示当前 AT 数值。
- 支持电脑键盘弹奏（映射见下文）。

### Pitch / Mod 滚轮

- Pitch：0–16383 范围，中值 8192，显示 -8192 ~ +8191，松开自动回中。
- Mod：CC1（Modulation Wheel），0–127，松开保持。
- 两个滚轮均支持鼠标拖动，双击回中。
- 使用 Pitch Bend 卡片的通道作为发送通道。

### IN / OUT 事件监视器

- 输入、输出拆分为两张独立卡片，可分别调整高度、折叠和拖动换位。
- 支持按消息类型过滤：全部 / Note / CC / Program / Aftertouch / Pitch / SysEx / System。
- 支持暂停录制、清空记录、跳到最新消息。
- 滚动到底部自动跟随；向上滚动后停止跟随，避免打断查看。
- 单次会话最多保留 1000 条消息。
- 支持导出 CSV（含 UTF-8 BOM，可直接用 Excel 打开）与 JSON。

### 预设

- 消息卡片可保存预设（自定义名称，最长 40 字符）。
- 预设支持：立即发送、载入到对应卡片、删除。
- 支持导入/导出预设 JSON，方便备份与团队共享。
- 预设持久化存储在本地，重启后保留。

### 模块化工作区

- 工作区为 12 列网格，消息卡片占 3 列、乐器区占 12 列、监视器各占 6 列。
- 拖动模块左侧的点状手柄可与其他模块交换位置，顺序自动持久化。
- 消息卡片、Raw 卡片、监视器均可折叠。
- 窗口尺寸变化时布局自适应：小于 1080px 时卡片变半宽、监视器占满整行；小于 980px 时预设面板移到下方。

## 技术栈

| 类别 | 技术 |
| --- | --- |
| 桌面框架 | Electron 45 |
| 构建工具 | electron-vite 6 + Vite 7 |
| 界面框架 | React 19 + TypeScript 5.9 |
| 打包发布 | electron-builder 26（NSIS / DMG） |
| MIDI | Web MIDI API（`navigator.requestMIDIAccess`，启用 SysEx） |
| 样式 | 原生 CSS（CSS 变量、Grid、clamp 响应式） |

## 目录结构

```text
miditool/
├─ src/
│  ├─ main/                 # Electron 主进程：窗口、权限、文件读写 IPC
│  │  └─ index.ts
│  ├─ preload/              # 预加载脚本：暴露最小化 window.api
│  │  ├─ index.ts
│  │  └─ index.d.ts
│  └─ renderer/
│     ├─ index.html
│     └─ src/
│        ├─ App.tsx         # 应用状态、布局、监视器、导入导出
│        ├─ components/
│        │  ├─ DeviceBar.tsx    # 顶部设备选择
│        │  ├─ MessageCard.tsx  # 消息卡片
│        │  ├─ RawSend.tsx      # 任意字节 / SysEx
│        │  ├─ Piano.tsx        # 虚拟钢琴
│        │  ├─ Wheel.tsx        # Pitch / Mod 滚轮
│        │  ├─ Monitor.tsx      # IN / OUT 监视器
│        │  ├─ Presets.tsx      # 预设面板
│        │  ├─ Widget.tsx       # 模块容器与拖拽手柄
│        │  ├─ icons.tsx        # 内置图标
│        │  └─ ...
│        ├─ hooks/
│        │  └─ useMidi.ts       # Web MIDI 授权、设备监听、发送
│        ├─ lib/
│        │  ├─ midi.ts          # 消息构造、解析、预设与格式化
│        │  ├─ storage.ts       # localStorage 封装
│        │  └─ files.ts         # 文件保存/打开（Electron IPC + 浏览器兜底）
│        └─ styles/
│           └─ theme.css        # 全局主题与全部组件样式
├─ electron.vite.config.ts
├─ electron-builder.yml
├─ package.json
├─ tsconfig*.json
└─ docs/
   └─ screenshots/          # README 界面截图
```

## 快速开始

### 环境要求

- Node.js 20.19+ 或 22.12+（Vite 7 要求）
- npm 10+
- Windows 10/11 或 macOS

### 安装依赖

```bash
npm install
```

项目自带 `.npmrc`，默认使用 npmmirror 镜像加速 Electron 与打包工具下载。如需使用官方源，可删除或修改 `.npmrc` 中的 `registry`、`electron_mirror`、`electron_builder_binaries_mirror`。

### 本地开发

```bash
npm run dev
```

以开发模式启动 Electron，渲染进程支持热更新。

### 类型检查与构建

```bash
npm run typecheck   # 主进程与渲染进程 TypeScript 检查
npm run build       # 构建到 out/ 目录
npm start           # 预览构建产物
```

### 打包

```bash
npm run build:win   # Windows NSIS 安装包
npm run build:mac   # macOS DMG（需在 macOS 上执行）
```

也可以先构建再单独调用 electron-builder：

```bash
npm run build
npx electron-builder --win
```

产物位置：

- Windows 安装包：`dist/MIDI Studio-<version>-setup.exe`
- Windows 免安装目录：`dist/win-unpacked/MIDI Studio.exe`
- macOS：`dist/MIDI Studio-<version>-<arch>.dmg`

打包注意事项：

- 打包前请关闭正在运行的 `MIDI Studio.exe`，否则 `dist/win-unpacked` 中的文件可能被占用（EBUSY）。
- Windows 包未配置代码签名，首次运行可能出现 SmartScreen 提示，选择「仍要运行」即可。
- 若网络下载 Electron 缓慢，可设置环境变量：

```powershell
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npx electron-builder --win
```

## 使用指南

### 1. 选择设备

1. 在顶部 **IN** 下拉中选择输入设备，可多选或全选。
2. 在顶部 **OUT** 下拉中选择输出目标：单个设备、全部设备或不输出。
3. 状态显示「MIDI 已就绪」后，IN 监视器即可收到消息；发送类操作需要先选择输出。

### 2. 发送消息

- 在消息卡片中设置通道与参数，点击「发送」。
- 或使用「Any Message」直接输入字节后发送。
- 发送成功后右上角会出现提示，并在 OUT 监视器中记录。

### 3. 电脑键盘弹奏

键盘映射以当前八度的 C 为起点，覆盖一个八度加一个 C：

| 按键 | A | W | S | E | D | F | T | G | Y | H | U | J | K |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 音级 | C | C# | D | D# | E | F | F# | G | G# | A | A# | B | C |

- 输入框聚焦时不会触发演奏。
- 按住琴键不松开时，会根据 Hold AT 模式持续发送压力值。
- 力度由 Piano 区域的 Velocity 滑杆决定。

### 4. 监视器

- 拖动监视器底部横条可调整高度，双击恢复默认。
- 使用过滤下拉只看某一类消息。
- 暂停后仍可继续浏览已有记录，恢复后继续追加。
- CSV/JSON 导出的数据来自当前全部记录（两个监视器共享同一份消息列表）。

### 5. 预设管理

1. 在消息卡片右上角点击书签图标。
2. 输入名称并确认保存。
3. 在右侧预设面板中可发送、载入或删除。
4. 使用面板右上角的导入/导出按钮备份为 JSON。

预设 JSON 结构示例：

```json
{
  "version": 1,
  "presets": [
    {
      "id": "m3k2l1-a8f3c",
      "name": "音量 100",
      "type": "cc",
      "config": { "channel": 1, "v1": 7, "v2": 100 },
      "createdAt": 1730000000000
    }
  ]
}
```

## 连接真实 MIDI 设备

MIDI Studio 通过系统 Web MIDI 接口访问设备，不需要在应用内安装额外驱动。连接方式主要有三类：

| 连接方式 | 适用场景 | 说明 |
| --- | --- | --- |
| USB-MIDI 直连 | 大多数现代键盘、控制器、合成器 | 设备通过 USB 线连接电脑，系统识别后直接可用 |
| 5-pin DIN + USB MIDI 接口 | 老式合成器、音源、硬件音序器 | 设备的 MIDI OUT/IN 接到 USB MIDI 接口，再由接口连接电脑 |
| 蓝牙 MIDI | 支持 BLE MIDI 的键盘/控制器 | 先在系统中完成蓝牙配对，设备才会出现在应用列表 |

### Windows 连接步骤

1. 使用 USB 线连接设备，或把 5-pin MIDI 线接到 USB MIDI 接口后插入电脑。
2. 打开「设备管理器」，确认在「声音、视频和游戏控制器」或「通用串行总线设备」中出现对应设备，且没有黄色感叹号。
3. 部分品牌（如 KORG、Roland、Yamaha）需要安装厂商驱动才能使用高级功能；仅收发 MIDI 消息时，类兼容设备通常免驱。
4. 启动 MIDI Studio，在顶部 **IN** 中选择设备的 MIDI 输入端口，在 **OUT** 中选择输出端口。
5. 弹奏设备或转动旋钮，IN 监视器出现消息即表示连接成功。

### macOS 连接步骤

1. 连接设备后打开「音频 MIDI 设置」（Audio MIDI Setup，位于「应用程序 → 实用工具」）。
2. 在「MIDI 工作室」窗口确认设备已出现；若使用网络 MIDI 或虚拟端口，可在此创建。
3. 蓝牙 MIDI 设备需先在「系统设置 → 蓝牙」中配对。
4. 启动 MIDI Studio，分别选择顶部 **IN** 与 **OUT** 中的对应端口。
5. 弹奏设备，确认 IN 监视器有消息进入。

### 在应用内确认连接

1. 顶部状态显示「MIDI 已就绪」，说明 Web MIDI 授权成功。
2. **IN** 选择输入设备后，IN 监视器开始记录设备发来的 Note、CC、Pitch Bend 等消息。
3. **OUT** 选择输出设备后，点击消息卡片的「发送」或弹奏虚拟钢琴，OUT 监视器会记录发送内容，设备端应同时有响应（如发声、指示灯变化）。
4. 若设备同时具备输入与输出端口，需要分别在 IN 和 OUT 中选择；MIDI 是单向协议，只选一端不会自动建立双向连接。

### 常见设备与端口说明

- 一台键盘可能暴露多个端口，例如 `KEYBOARD MIDI`、`DAW`、`CTRL`。弹奏琴键通常走主端口；DAW 端口多用于宿主软件控制，按实际用途选择。
- 带 USB 音频功能的合成器可能同时显示音频设备与 MIDI 设备，只有 MIDI 设备会出现在本应用中。
- 使用 5-pin DIN 时注意方向：设备的 **MIDI OUT** 接接口的 **MIDI IN**，设备的 **MIDI IN** 接接口的 **MIDI OUT**。
- 蓝牙 MIDI 连接成功后，系统里可能显示为 `BLE MIDI` 或设备型号名；若列表中没有，先取消配对再重新配对。

### 用虚拟 MIDI 端口做回环测试

没有实体设备时，可以创建虚拟 MIDI 端口验证收发链路：

- Windows：安装 [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) 并新建一个端口。
- macOS：打开「音频 MIDI 设置 → 窗口 → 显示 MIDI 工作室」，双击 IAC Driver 并勾选「设备在线」。

随后在 MIDI Studio 中把 **OUT** 设为该虚拟端口、**IN** 也设为同一端口，点击消息卡片发送或弹奏虚拟钢琴，IN 与 OUT 监视器应同时出现对应消息，说明应用内收发正常。

### 连接问题排查

- **列表中找不到设备**：确认线缆与接口正常；尝试更换 USB 口；蓝牙设备先完成系统配对；必要时重启应用，设备热插拔后列表会自动刷新。
- **有输入但发送无响应**：检查 OUT 是否选中正确端口，设备是否处于可接收状态（部分合成器需要在菜单中选择 MIDI 接收通道）。
- **消息被其他软件占用**：关闭可能独占 MIDI 端口的宿主软件、编辑器或厂商工具后重试。
- **消息通道不匹配**：确认设备监听通道与卡片通道一致；部分设备只响应通道 1 或指定通道。
- **SysEx 无响应**：确认设备支持并允许接收 SysEx；应用已默认开启 SysEx 权限，但部分设备需要在系统菜单中手动启用。

## MIDI 消息速查

### 通道消息

| 消息 | 状态字节 | 数据字节 |
| --- | --- | --- |
| Note Off | 0x80 + ch | Note, Velocity |
| Note On | 0x90 + ch | Note, Velocity |
| Poly Key Pressure | 0xA0 + ch | Note, Pressure |
| Control Change | 0xB0 + ch | Controller, Value |
| Program Change | 0xC0 + ch | Program |
| Channel Pressure | 0xD0 + ch | Pressure |
| Pitch Bend | 0xE0 + ch | LSB, MSB |

- `ch` 为 0–15，界面显示为通道 1–16。
- 所有数据字节范围 0–127。
- Pitch Bend 值 = `(MSB << 7) | LSB`，范围 0–16383，中值 8192，界面显示偏移 -8192 ~ +8191。

### 系统消息

监视器可识别 SysEx（0xF0/0xF7）以及常见系统实时消息：MTC Quarter Frame、Song Position、Song Select、Tune Request、Timing Clock、Start、Continue、Stop、Active Sensing、System Reset。

## 数据存储

### 本地配置（localStorage）

| Key | 内容 |
| --- | --- |
| `midi-studio.cards` | 7 张消息卡片的当前参数 |
| `midi-studio.presets` | 预设列表 |
| `midi-studio.devices` | 已选输入设备与输出目标 |
| `midi-studio.piano` | 钢琴八度、力度、Hold AT 模式 |
| `midi-studio.layout` | 模块排列顺序 |
| `midi-studio.collapsed` | 各模块折叠状态 |
| `midi-studio.monitor-heights` | IN/OUT 监视器高度 |

### 窗口状态

窗口大小、位置与最大化状态保存在 Electron `userData` 目录下的 `window-state.json`：

- Windows：`%APPDATA%\MIDI Studio\window-state.json`
- macOS：`~/Library/Application Support/MIDI Studio/window-state.json`

默认窗口 1380×900，最小 1120×720。

## 安全与权限

- 渲染进程启用 `contextIsolation`，关闭 `nodeIntegration`。
- 通过 preload 仅暴露文件保存/打开两个 IPC 能力。
- Web MIDI 权限（含 SysEx）由主进程放行，其余权限一律拒绝。
- 外部链接使用系统浏览器打开，不在应用内创建新窗口。

## 常见问题

**看不到 MIDI 设备？**

- 确认设备已通过 USB/蓝牙连接，并在系统「设备管理器」或「音频 MIDI 设置」中正常识别。
- 部分设备需要在宿主软件中启用，或安装厂商驱动。
- 顶部状态若为「MIDI 未授权」，请重启应用后重新授权。

**点击发送没有反应？**

- 检查顶部 OUT 是否选择了设备；未选择时左下角会提示。
- 确认输出设备未被其他独占模式软件占用。

**监视器没有输入消息？**

- 确认顶部 IN 已选择对应设备。
- 确认未处于暂停状态。
- 检查过滤条件是否屏蔽了当前消息类型。

**打包时报 EBUSY / 文件被占用？**

- 关闭正在运行的 MIDI Studio、杀毒软件扫描任务。
- 删除 `dist/win-unpacked` 后重新执行打包。

**安装包提示未知发布者？**

- 当前构建未配置代码签名证书，Windows SmartScreen 或 macOS Gatekeeper 会给出提示。开发自用可选择信任并运行；正式分发建议配置签名。

## 许可证

MIT
