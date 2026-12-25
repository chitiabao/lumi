# lumi · 光子集成芯片设计与仿真

在本地设计光子器件，查看光场与端口功率，再把器件模型放进芯片光路，比较不同波长和连接方式下的传输结果。

**[下载 Windows x64 完整版](https://github.com/chitiabao/lumi/releases/latest/download/lumi-Full-Setup-x64.exe)** · [版本说明与 SHA-256 校验值](https://github.com/chitiabao/lumi/releases/latest)

安装包内置 Python 3.11、Node.js 和仿真依赖。使用本地设计与求解功能无需配置 AI 服务。安装包尚未进行代码签名，建议从上方 GitHub Releases 下载并核对 SHA-256。

![在 lumi 工作台上编辑由六个光开关组成的 4×4 光交换芯片](web-studio/public/help/chip-workbench.png)

## 第一次使用

1. 在 64 位 Windows 上运行 `lumi-Full-Setup-x64.exe`。如已安装旧版，请先从系统托盘退出 Lumi。
2. 从桌面或开始菜单启动 **Lumi Full**。启动器会在本机开启服务，并在默认浏览器打开工作台。
3. 在工程中心打开 **4×4 可重构光交换芯片**，点击「运行仿真」。切换输入端口，观察各输出端的功率，再更改开关设置并对比结果。
4. 关闭浏览器后，服务仍在运行。要停止服务，请右键单击系统托盘图标，选择「退出 Lumi」。

桌面版工程数据保存在 `%LOCALAPPDATA%\Lumi\Full\data`，启动日志位于 `%LOCALAPPDATA%\Lumi\Full\launcher.log`。

## 工作台功能

- **器件设计**　设置输入、输出、波长和优化目标，逐轮查看结构、光场和功率变化。
- **模型复用**　从器件仿真结果提取模型，保存到器件库，在芯片工程中复用。
- **芯片仿真**　连接器件、配置激励、检查端口，按波长和输入条件对比结果。
- **AI 助手（可选）**　在「模型设置」中填写服务地址、模型 ID 和密钥，可接入兼容 OpenAI 或 Anthropic 的服务。使用时，对话、设计参数和结果摘要可能发送至所选服务。

![器件仿真结果与光场分布](web-studio/public/help/device-results.png)

## 从源码运行

准备 Python 3.11、[uv](https://docs.astral.sh/uv/) 和 Node.js 24（含 npm）。在仓库根目录打开两个终端。

在第一个终端启动仿真服务。

```powershell
uv sync --locked
uv run --locked python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

在第二个终端启动工作台，然后打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。

```powershell
npm --prefix web-studio ci
npm --prefix web-studio run dev -- --hostname 127.0.0.1 --port 3000
```

在仓库根目录运行测试和接口检查。

```powershell
uv run --locked pytest -q
npm --prefix web-studio test
npm --prefix web-studio run typecheck
npm --prefix web-studio run contracts:check
```

### 构建 Windows 完整版

在 Windows x64 上安装前端依赖后，使用 PowerShell 7.2 或更高版本执行以下命令。构建时需要联网下载运行时和 NSIS，并使用系统的 .NET Framework 4.x C# 编译器。

```powershell
pwsh -File .\packaging\windows\build-windows.ps1 -Edition Full
```

生成的安装包位于 `release\lumi-Full-Setup-x64.exe`。

## 许可

lumi 采用 [MIT 许可证](LICENSE)。第三方依赖遵循各自的许可证，安装目录内的 `THIRD-PARTY.txt` 列出了相关声明与位置。
