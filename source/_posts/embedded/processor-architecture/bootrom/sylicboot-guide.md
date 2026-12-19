---
title: "SylicBoot 文档导航：从第一轮启动回放开始"
date: 2026-12-16 10:59:00
categories: [嵌入式开发, 处理器架构, BootROM]
tags: [bootrom, sylicboot, tutorial]
permalink: 2026/12/16/sylicboot-guide/
---

第一次看 BootROM，最容易把读失败、镜像损坏和验签失败当成一回事。SylicBoot 的启动回放可以把这三条路径放在一起看。想直接动手，可以先跑一遍使用手册里的主机测试。要移植到板上，再沿软件架构读到 HAL。

SylicBoot 是一个可移植的 C11 BootROM 参考工程，支持 SPI Flash、eMMC 用户区与引导区、SD、UART 和 USB。启动核心通过 HAL 访问硬件，同一套选择、校验与恢复逻辑可以直接在主机上运行。

**同一份镜像可以适配不同的 SPI NOR。** 启用自动协商后，启动核心读取 JEDEC ID 和 SFDP，结合器件、控制器、板级与镜像约束生成读计划。运行 `flash` 回放可观察 80 MHz 超时、40 MHz 摘要不符、8 MHz 单线重读成功的全过程。三次读取都在 A 槽完成。

**为什么有时切到 B，有时必须停机？** 载荷损坏时可以恢复控制器现场，再读同一介质的另一份镜像。验签失败时，启动核心禁止换槽或换源。克隆后用浏览器打开 [离线测试报告](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/zig/index.html)，对比 `flash`、`fallback` 和 `tamper` 的逐步回放。

## 文档导航

| 文档 | 适合解决的问题 |
| --- | --- |
| [BootROM 设计方案](/2026/12/16/sylicboot-design/) · [Word 版](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/docs/BootROM_Design.docx) | 复位到移交的完整流程、镜像格式、下载协议、系统资源和板级验收 |
| [使用手册](/2026/12/16/sylicboot-user-guide/) | 从克隆到首轮测试、八个场景回放、定位失败和新增用例 |
| [软件架构](/2026/12/16/sylicboot-architecture/) | 模块依赖、启动时序、状态所有权、两层现场恢复与 HAL 契约 |
| [特性分析与实现](/2026/12/16/sylicboot-features/) | Flash 兼容、A/B 断电恢复、宏执行预算、签名绑定与用例依据 |
| [SPI NOR 参数解析](/2026/12/16/sylicboot-flash-sfdp/) · [协商测试](/2026/12/16/sylicboot-flash-negotiation/) | JEDEC ID、SFDP 字节布局、四字节地址、QE 与协议选择 |
| [板级移植](/2026/12/16/sylicboot-board-porting/) | 实现 HAL、规划内存、适配 BOR1 及检查目标平台约束 |


### 专项文档

- [A/B 启动、升级与断电恢复](/2026/12/16/sylicboot-ab-recovery/)
- [主机真实密码算法集成测试](/2026/12/16/sylicboot-crypto/)
- [启动宏解释器](/2026/12/16/sylicboot-macro/)
- [第 7 章　主机下载与故障恢复](/2026/12/16/sylicboot-download/)
- [启动链测试设计](/2026/12/16/sylicboot-integration-tests/)

## 本地运行

从本目录运行 Python 3.10+。需要 C11 编译器。支持 GCC、Clang、Zig cc 和 Windows TinyCC。工具不自动联网安装依赖。可用 `--cc` 指定编译器可执行文件，路径有空格时加引号。未指定编译器时，也会查找当前 Python 环境安装的 `ziglang`。首次搭建可按[使用手册](/2026/12/16/sylicboot-user-guide/)创建虚拟环境。

~~~powershell
python -X utf8 tools/run.py
.\build\replay.exe flash
.\build\replay.exe fallback
.\build\replay.exe tamper
~~~

其他主机用 `./build/replay`。回放参数有 normal、fallback、tamper、rollback、trial、usb、clock、flash。tamper 和 rollback 的正确结果是 SECURITY 停止，演示程序据此返回 0。每轮构建在 build 生成本机二进制，成功后在 build/report 写出 HTML 和 JSON，仓库的 reports 目录保留三组测试快照。

~~~powershell
# 带真实算法及裸机链接检查。Zig 路径可由 --cc 指定
python -X utf8 tools/run.py --crypto on --cross
# 在已有 GCC 或 Clang 的环境，仅跑不需要密码库的基础套件
python -X utf8 tools/run.py --crypto off
# 以优化配置复核
python -X utf8 tools/run.py --release --crypto on
~~~

完整回归 133 项，其中基础套件 125 项，仅需 Python 标准库和编译器。默认自动探测 Python 的 cryptography 包，未安装时清楚标明跳过 8 项。需要强制跑齐时，先在自己的环境安装 `python -m pip install cryptography`，再传 `--crypto on`。仓库测试快照使用 cryptography 48.0.0。若选择 Zig，运行 `zig cc` 的首次编译可能慢于后续编译。构建和用例均检查退出码，漏项、重复编号、超时、断言失败均不会生成本轮成功报告。报告时间戳及源码校验值可用于辨认旧快照。

## 设计与测试定位

|测试集|数量|功能及判据|
|---|---:|---|
|[BOOT](/2026/12/16/sylicboot-integration-tests/)|56|六种来源、同槽降级、16 种镜像布局、失败分流、寄存器与时钟、恢复、跨重启升级|
|[FLASH](/2026/12/16/sylicboot-flash-negotiation/)|24|SFDP 字节解析、静态表、三字节与四字节寻址、QE 和能力交集|
|[AB](/2026/12/16/sylicboot-ab-recovery/)|13|双记录选举、掉电、健康提交、陈旧请求及丢应答|
|[MAC](/2026/12/16/sylicboot-macro/)|18|12 种宏的参数、受限执行、边界、权限与预算|
|[DL](/2026/12/16/sylicboot-download/)|14|串口五次交换、USB、分块、超时、迟到帧和 CRC|
|[CR](/2026/12/16/sylicboot-crypto/)|8|独立的 SHA-256、ECDSA P-256 和 AES-128-CBC 测试回调、跨版本拼接和失败终止|

测试数量按用例 ID 计。参数遍历和同一套代码在不同编译器上的复跑不重复计数。详细结果见 [Zig 调试](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/zig/results.json)、[Zig 优化](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/optimized/results.json) 和 [TinyCC](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/reports/tcc/results.json)。其中 BOOT-29 在 824 字节合成镜像上分别翻转 6,592 位，逐次检查被扰动的 A 不会被移交。BOOT-28 和 AB-01 各检查 65,536 个请求字。AB-10、AB-11 在两个操作中合计模拟 477 个逐字节掉电位置。这些是模型覆盖范围，尚未测量目标板代码覆盖率。

## 关键设计决策

**先区分失败来源，再决定重试范围。** 在 [镜像加载器](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_image.c) 中，只有结构错误或摘要确实不匹配时才标记 damaged。摘要引擎超时、主机数据包 CRC 错、存储读错都不会换同介质的 B。安全认证失败、解密失败和低于版本下限直接终止。若后续介质都不存在，启动结果保留最近一次非空故障。日志中仍可看到每次决策。

**两层可恢复状态。** 外层保存选择端口前的现场，内层保存在接口初始化和补丁完成之后。A 已经执行时钟宏，随后载荷损坏时，恢复内层再试 B。彻底放弃该介质时，关闭接口并恢复外层。若硬件不能可靠回到已知状态，应让 restore 报错。不可逆的操作从宏权限中排除。

**试运行与正式提交分开。** 在 [BOOT-30](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/tests/test_boot.c) 中，从 A 启动，写入新 B、读回、发布新一代选择记录、热复位试启、做健康检查，再启动一次验证持久选择。通过后实际运行 B，失败时仍选 A。启动程序本身不替后续软件做健康承诺。双记录使用 CRC、代际比较与最后写入的提交字，真实介质需要有序持久化和独立擦除单元。

**让超时本身也有保护。** [控制器初始化](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/src/br_ctrl.c) 同时限制轮询时间和轮询次数。BOOT-39 冻结计时源，验证系统仍退出等待。宏解释器先完整扫描指令和作用域，再按执行路径复核权限，额外限制工作量和累计延时。下载重试次数可以配置，示例使用有限次数，持续重试需要显式启用。

**可信版本与绑定。** 设备策略提供最低可接受版本，启动程序不会自动提高下限。真实算法套件使用临时密钥，分别签署头和绑定该头的载荷。把另一版本的有效载荷签名拼接过来仍会被拒绝。基础 Mock 的摘要标记与异或变换仅用来控制测试行为，严禁在目标板替代密码算法。

## 如何接入芯片

从 [HAL 契约](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/include/br_boot.h) 和 [移植说明及镜像格式](/2026/12/16/sylicboot-board-porting/) 开始。源文件都在 src，mock/br_mock.c 是唯一的虚拟硬件环境，examples/replay.c 演示如何装配策略并进入 br_boot。应用侧的升级和提交 API 与 ROM 只读路径可独立裁剪。

- 第 1–4 章由 br_boot、br_ctrl、br_sfdp、br_flash、br_image 和密码回调共同实现。单次模式请求优先于引脚，SPI、eMMC 和引导分区可依次转至 SD、USB。显式 UART/USB 请求只尝试所选接口。
- 第 5–7 章对应 br_ab、br_macro、br_download。示例固定分区，BI 使用相对偏移。串口经过五次消息交换完成速率协商。下载结果用于加载，持久升级由应用侧在独立授权后调用 br_ab_stage。
- 第 8–10 章的受控配置由 HAL 提供，时钟失败后仅允许明确列出的低速来源。检查点有时间戳和 64 项环形记录。第 11 章列出了参考时钟兼容性等板级验收项目。
- 默认采用合成 BOR1 格式、逻辑地址和示例协议编码。板级映射、OTP 策略和密钥服务由平台提供。AArch64 检查仅以 br_boot 为入口验证可达代码的无标准库链接和符号，不含启动向量、板级 HAL、链接脚本、实际密码引擎及真实跳转。不得把 check.elf 当作可烧录固件。

---

[原文与代码 · kindresy/SylicBoot](https://github.com/kindresy/sylicboot/blob/8eef18c0693f3e2cbcf037367e0dd5c4348de061/README.md)
