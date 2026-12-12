---
title: "cur-proj 硅前系统验证需求与用例 · MCTP / PLDM"
date: 2026-12-12 12:00:00
categories: [嵌入式开发, MCTP 与 PLDM, 移植与回归]
tags: [mctp, pldm, smbus, tutorial]
permalink: 2026/12/12/pre-silicon-management-testcases/
---

**验证目标**　从服务器 BMC 发起一笔真实的管理操作，证明它到达了正确的算力卡资源，cur-proj 看到的请求、产生的副作用、返回给请求方的结果三者一致。再在仲裁、背压、重启或链路中断时，证明系统仍能给出可信的结果并恢复服务。

**两种装配要看到不同的证据。** R_LINK 贴装时，cur-proj 直接承担 MCTP 端点责任，重点看它能否同时服务 BMC 与板载 MCU。R_LINK 不贴装时，BMC 只管理 GD32F527 这一个卡侧端点，cur-proj 的验收点转到 DIE0 的 SPI 从接口、GPIO 通知和芯片内部的执行结果。两种装配分别建模、分别出报告。

本文是需求与测试设计。P0 是建议首轮必跑项，P1 是扩展覆盖，**条件项**要在对应产品能力或平台条件成立后执行。用例表里的数据、时限建议和地址示例用于建环境，产品承诺由项目评审确定。

[硬件与软件需求](#requirements)　·　[R_LINK 贴装用例](#case-a)　·　[R_LINK 不贴装用例](#case-b)　·　[执行与验收](#acceptance)

## 1. 一次典型的管理访问是怎样完成的

以 BMC 查询芯片温度为例。它先在总线上找到管理端点，给端点分配或确认 EID，再询问对方能处理哪些 PLDM 命令。随后读取平台描述记录 PDR，从中找到温度传感器的 ID、类型和单位，最后拿这个 ID 发 `GetSensorReading`。所以，单看见 SMBus 上有 ACK，只证明某个地址得到了应答。要证明读到了 **cur-proj 的温度**，还要把端点身份、PDR、响应和芯片侧已知温度对上。[MCTP Base §8、§12](https://www.dmtf.org/sites/default/files/standards/documents/DSP0236_1.3.3.pdf) · [PLDM Base](https://www.dmtf.org/sites/default/files/standards/documents/DSP0240_1.2.0.pdf) · [平台监控规范 §18、§26、§28](https://www.dmtf.org/sites/default/files/standards/documents/DSP0248_1.3.0.pdf)

### 1.1 典型命令、方向和有效载荷

下表是算力卡管理所用的命令族。固件应通过能力查询公布实际实现的类型、版本和命令位图。首轮建议实现 MCTP Control、PLDM Base 和一条真实传感器链路。执行器、事件、FRU 和固件更新按交付范围逐项开启。

| 使用场景 | 发起方、对端与代表命令 | 请求和响应里真正要核对的内容 |
|---|---|---|
| 找到端点，分配身份 | BMC Bus Owner → 卡侧端点，MCTP `Get Endpoint ID` (0x02)、`Set Endpoint ID` (0x01) | 按物理地址接触端点。Set 请求带操作和新 EID，应答中的 completion code、分配状态和实际 EID 分别检查。Get 再读回。`Get Endpoint UUID` (0x03) 按端点声明及绑定要求验证。 |
| 发现协议能力 | 请求方 → 端点，MCTP `Get MCTP Version Support` (0x04)、`Get Message Type Support` (0x05) | 按指定消息类型查版本。消息类型清单应包含实际可处理的 PLDM (0x01)。MCTP Control 自身用消息类型 0x00。 |
| 初始化 PLDM | BMC 初始化代理 → Terminus，PLDM Base (Type 0x00) `SetTID`、`GetTID`、`GetPLDMTypes`、`GetPLDMVersion`、`GetPLDMCommands` | TID 为 PLDM 管理实体标识。Types 返回类型位图，Version 可分段，Commands 以类型和版本为输入返回命令位图。选取置位命令实调，并对明确未实现的命令核对错误码。 |
| 找到资源、解释读数 | BMC/MCU → 提供资源的端点，Platform (Type 0x02) `GetPDRRepositoryInfo`、`GetPDR`、`GetSensorReading` (0x11) | `GetPDR` 有 recordHandle、dataTransferHandle、请求字节数等。返回记录、分段标志和后继句柄。读数请求带 16 位 sensorID 和 `rearmEventState`。应答包含完成码、数据宽度/符号类型、运行及事件状态和原始读数，单位与换算依据相应 PDR。 |
| 修改资源 | 经授权的管理方 → 资源端点，`SetNumericEffecterValue` / `GetNumericEffecterValue`，或状态型 effecter 命令 | 用 effecterID、编码宽度和值定位操作。检查允许范围、执行结果、pending/present 状态与实际寄存器变化。有副作用的读也在权限表里，例如 `GetSensorReading(rearm=true)` 可重新武装事件状态。 |
| 主动上报 | 配置方 → 事件源 `SetEventReceiver`。事件源 → 接收方 `PlatformEventMessage`。接收方返回响应 | 配置接收地址与事件方式。上报载荷有格式版本、源 TID、eventClass 和事件数据。传感器事件可进一步核对 sensorID 和状态。此时事件源是 PLDM Requester。外部接收方及确认/重试策略按项目定义。 |
| 盘点卡信息（条件） | BMC → FRU 服务（Type 0x04），`GetFRURecordTableMetadata`、`GetFRURecordTable` | 元数据给出表长度、记录数量和整表校验信息。按分段取得记录，解析产品配置的部件号等字段，并核对整表校验。 |
| 固件维护（条件） | Update Agent（UA，通常 BMC）→ Firmware Device（FD）`RequestUpdate`、`PassComponentTable`、`UpdateComponent`。**FD → UA** `RequestFirmwareData` | FD 用组件内 `offset`、`length` 拉取镜像。FD 向 UA 报 `TransferComplete`、`VerifyComplete`、`ApplyComplete`。UA 按能力发 `ActivateFirmware` 或取消。转移完成、校验成功和新版本生效分别验收。 |

命令编码和字段的基线采用发布版规范，逐命令按所选版本核对。PLDM 报文通过 MCTP 承载，普通 PLDM 请求头含 Instance ID、Type、Command。目的端点由 MCTP EID 指定，TID 在 `GetTID`、平台事件等规定它的字段中出现。[MCTP Control §12](https://www.dmtf.org/sites/default/files/standards/documents/DSP0236_1.3.3.pdf#page=67) · [PLDM Base](https://www.dmtf.org/sites/default/files/standards/documents/DSP0240_1.2.0.pdf) · [PLDM over MCTP §6–7](https://www.dmtf.org/sites/default/files/standards/documents/DSP0241_1.0.0.pdf#page=8) · [平台监控与控制](https://www.dmtf.org/sites/default/files/standards/documents/DSP0248_1.3.0.pdf) · [FRU §13](https://www.dmtf.org/sites/default/files/standards/documents/DSP0257_2.0.0.pdf) · [固件更新 §12](https://www.dmtf.org/sites/default/files/standards/documents/DSP0267_1.3.0.pdf)

### 1.2 用一笔可手算的报文贯穿驱动与应用

贴装场景举例，BMC EID `0x08` 查询 cur-proj EID `0x21` 的示例传感器 `0x1234`，普通读取，Tag=3，PLDM Instance ID=5。下面从 **MCTP 传输头**开始，空格分隔字节，竖线分隔字段。外层地址、绑定头、PEC 均另计。

```text
01 21 08 CB | 01 | 85 02 11 | 34 12 00
MCTP 传输头   类型   PLDM 请求头   SensorID（小端）及 rearm=false
```

`CB` 表示首尾同包、SEQ=0、Tag Owner=1、Tag=3。响应的目的和源 EID 互换，Tag 仍为 3、TO=0。PLDM 保持 IID=5、Type=2、Command=0x11，清请求位，随后给出 completion code 和成功或错误载荷。成功向量由测试台预置芯片温度原始值，独立参考模型按 PDR 换算。代理模式对 BMC 的目的 EID 改为 `0x20`，sensorID 取 MCU 对外 PDR 公布的值，再沿 MCU 的映射表找到 cur-proj 资源。[PLDM 消息封装](https://www.dmtf.org/sites/default/files/standards/documents/DSP0241_1.0.0.pdf#page=8) · [GetSensorReading §18.2](https://www.dmtf.org/sites/default/files/standards/documents/DSP0248_1.3.0.pdf) · [OpenBMC 字段定义](https://github.com/openbmc/libpldm/blob/main/include/libpldm/platform.h)

例如给测试传感器设定 `sint16`、线性换算每计数 0.25 °C、零偏移，将芯片原始寄存器置为 `−8`。返回的 `presentReading` 两个字节应为 `F8 FF`，应用换算结果应为 `−2 °C`。这一个向量可同时抓出字节序、符号扩展和 PDR 分辨率三类错误。

| 承载 | 在线上应该看见什么 | 对 cur-proj 硅前的含义 |
|---|---|---|
| MCTP over SMBus | `目的7位地址/W → 0x0F → Byte Count → 源地址字段 → MCTP包 → PEC`。例中 Byte Count=1+4+7=12。响应由响应方重新取得总线，向请求方物理地址做另一笔 Master Block Write。 | 每个直接端点都要能接收寻址写、发起主写并处理仲裁。用普通寄存器式 Write-then-Read 探活不能覆盖真实回包。长度也要越过常见的 32 B SMBus 软件 API 上限。 |
| MCTP over I3C | Controller 分配动态地址（DA）后以 Private Write 下发。标准 IBI 路线由 Target 排好 TX 包，经 IBI 通知（MDB=`0xAE`），Controller 再 Private Read。每笔 MCTP 数据传输校验 PEC。 | 观察 DA、RX/TX 队列、IBI、实际读取长度及回收顺序。DSP0233 同时要求 Target 支持 IBI 和轮询取包，轮询子项用支持它的 Controller/BFM，单列结果。 |
| MCU 私有 SPI + GPIO | 仅 R_LINK 不贴装时使用。GD32F527 做 SPIM，cur-proj DIE0 做 SPIS。CS/SCLK 来自 MCU。cur-proj 的 GPIO 表示有数据待取，MCU 启动 SPI 取数。 | 在 CS 窗口检查完整帧、寄存器提交和数据可见性。GPIO 与外侧 PLDM 事件是两次独立交互，事件内容和交付确认分别观测。 |

**两个容易混淆的 69 B。** 以 64 B MCTP 包载荷为基准，SMBus 的 **Byte Count=69**，计入源地址字段和 4 B MCTP 头，不计 PEC。I3C 的 **数据阶段=69 B**，计入 4 B MCTP 头、64 B 载荷和 1 B PEC，不计总线地址阶段。MCTP 消息类型字节只出现在消息开头，占首包载荷。续片直接承接消息数据。后文长度均标明计数层级。[SMBus 绑定 §6、表 2](https://www.dmtf.org/sites/default/files/standards/documents/DSP0237_1.2.0.pdf#page=12) · [I3C 绑定 §5.2、§5.4.2](https://www.dmtf.org/sites/default/files/standards/documents/DSP0233_1.0.1.pdf#page=27)

### 1.3 “断了以后从哪里继续”要分层判定

| 中断发生的位置 | 恢复语义 | 用什么证据判通过 |
|---|---|---|
| 一条 MCTP 消息丢了中片或尾片 | 用 SOM/EOM、2 位 SEQ 模 4、源/目的 EID 和 TO/Tag 识别组包。错误序列或超时按协议及栈策略处置。超时后需要时由上层重新发完整请求。MCTP Control 命令本身使用单包。 | 残包未交付业务。新首片能开始新消息。超时后上下文回收到基线。重发的完整消息内容逐字节正确。 |
| I3C 读某个待发包时提前结束 | 若 Controller 在取完该包 PEC 前结束读取，Target 保留整个待发包，按绑定从包头重发。IBI 启用时按绑定重新通知。 | 比较两次读出的共同前缀。第二次完整取到正确 PEC 后才允许消费该包，后续包顺序正确。 |
| PLDM `GetPDR` 分段 | `nextDataTransferHandle` 续取同一条记录的下一段。`nextRecordHandle` 定位下一条记录。记录变更或句柄失效应走命令定义的错误/重新读取流程。 | 对稳定记录拼接后与 PDR 原始字节一致。跨代记录不能拼在一起。按该命令的 transferFlag 检查末段校验字段。 |
| 固件传输中断或设备掉电 | 同一更新会话中，FD 可按 offset/length 重取某段。复位后能否从已写位置继续，取决于产品持久化契约。首版若仅支持重新开始，就验安全退出、重启更新及可恢复镜像。 | 对宣称跨复位续传的方案，核对镜像身份、组件、已校验块、提交边界和整镜像摘要。换包、损坏记录或未提交块必须走规定的回退路径。 |

这些机制分属不同状态机。尤其是 FW 更新，读到最后一个字节不等于可以启动该镜像。[MCTP Base §8.7–8.9、§11.6](https://www.dmtf.org/sites/default/files/standards/documents/DSP0236_1.3.3.pdf) · [I3C 提前终止读取 §5.2.2.7](https://www.dmtf.org/sites/default/files/standards/documents/DSP0233_1.0.1.pdf#page=22) · [GetPDR §26.2](https://www.dmtf.org/sites/default/files/standards/documents/DSP0248_1.3.0.pdf) · [固件更新状态及恢复范围](https://www.dmtf.org/sites/default/files/standards/documents/DSP0267_1.3.0.pdf)

## 2. 系统边界与开源验证环境

服务器 BMC 负责整机策略、按需查询和协调维护，板载 GD32F527 负责持续监控。cur-proj 的对外管理接口位于 DIE0。若业务暴露 DIE1 的遥测，可用不同资源 ID 验资源映射，拓扑仍使用同一个芯片管理端点。下列 EID/TID 都是既有设计的**示例分配**，驱动和 testcase 应从本轮发现结果取值。

| 装配 | 端点、身份与发起关系 | 测试台接线与探针 |
|---|---|---|
| R_LINK 贴装 · 共享 SMBus | BMC 为 Bus Owner 和 PLDM 初始化代理，EID `0x08`，自身 TID 依服务器配置。BMC 分别分配/确认 MCU `0x20 / TID 0x01` 和 cur-proj `0x21 / TID 0x02`。运行时 BMC↔MCU 查卡、BMC↔cur-proj 查芯片、MCU↔cur-proj 主动监控。 | cur-proj 共用外口经电平转换和 R_LINK 接主干，MCU 在 BMC 一侧接主干。两端 SMBus 分支各自经过 50 ns 滤波，cur-proj I3C 旁路该滤波。分别观察各节点输出使能、地址 ACK、仲裁及芯片寄存器。SPI/GPIO 管理路径保持空闲。 |
| R_LINK 不贴装 · MCU 管理代理 | BMC 只分配/确认 MCU `0x20 / TID 0x01`。BMC 与 MCU 通过 SMBus 运行 MCTP/PLDM。MCU 终止请求、自行读取缓存或转换为卡内 SPI 操作。cur-proj 对服务器没有独立 EID/TID。 | R_LINK 在模型和板卡装配中均开路，无 MUX。GD32F527 SPIM↔DIE0 SPIS，DIE0 GPIO OUT→MCU IRQ IN。同步采外部 SMBus 和内部 CS/SCLK/MOSI/MISO/GPIO，再与芯片服务日志关联。 |

**I3C 单列一组绑定测试。** 贴装时可让 I3C Controller 对 cur-proj 的 I3C Target 跑独立剖面。进入前先确认板级上拉、电平转换、开漏/推挽路径及遗留器件兼容性，MCU 停止主动占线。若实际板型不支持这个组合，直接在 cur-proj 引脚侧用 I3C BFM 跑，并标为 IP/绑定覆盖。R_LINK 不贴装时，BMC 到卡的产品流量只会到 MCU。GD32F527 公开资料列出 I²C/SMBus、SPI。本文不给它分配 I3C Controller/Target 角色。[I3C 绑定](https://www.dmtf.org/sites/default/files/standards/documents/DSP0233_1.0.1.pdf) · [GD32F527 产品与数据手册](https://www.gigadevice.com/product/mcu/high-performance-mcus/gd32f5xx-series/gd32f527)

### 2.1 哪些开源组件可以直接用

| 位置 | 可复用资源 | 在本项目中怎么用，以及要补什么 |
|---|---|---|
| Linux BMC 或等价 Linux 主机 | 内核 AF_MCTP、`mctp-i2c`、`mctp-i3c`，CodeConstruct `mctp` / `mctpd` | 正常流量走实际 socket、路由、邻居和设备驱动。`mctpd` 可承担 Bus Owner 动态分配 EID，PLDM 初始化服务另行处理 TID。SMBus 适配器须具备本地 Target 收包和主动主写能力。验证坏 PEC、地址阶段或乱序时，在绑定以下用可控 BFM 注入。 [内核接口](https://docs.kernel.org/networking/mctp.html) · [SMBus 驱动](https://github.com/torvalds/linux/blob/master/drivers/net/mctp/mctp-i2c.c) · [I3C 驱动](https://github.com/torvalds/linux/blob/master/drivers/net/mctp/mctp-i3c.c) · [mctp 工具](https://github.com/CodeConstruct/mctp) |
| BMC 管理应用 | OpenBMC `pldm`、`pldmtool`、`libpldm` | 用 pldmtool 做发现和业务读取，用独立参考数据校验响应。例中的 EID 分配就绪后，`pldmtool base GetPLDMTypes -m 33` 应命中贴装的 cur-proj，`pldmtool base GetTID -m 32` 应命中两种模式的 MCU。保存 CLI 输出及底层报文。 [pldm 服务](https://github.com/openbmc/pldm) · [pldmtool 用法](https://github.com/openbmc/pldm/blob/master/pldmtool/README.md) |
| cur-proj 固件与 MCU 固件 | `libmctp` 和 `libpldm` 的传输核心、消息编解码及项目已有裸机包 | cur-proj 补绑定 HAL、缓冲区寿命和真实资源后端。GD32F527 补 SMBus 主写/Target 收包、SPI 主机、GPIO IRQ、代理映射及任务调度。Linux 用户态守护进程留在 BMC。共用编解码器之外，保留独立手算向量与引脚检查。 [libmctp](https://github.com/openbmc/libmctp) · [libpldm](https://github.com/openbmc/libpldm) |
| 工业应用参照 | AMD Alveo 卡侧 Satellite Controller | 其遥测文档展示 SC 保存最新读数，BMC 通过 PLDM PDR/传感器命令访问。可用这个公开流程设计“芯片值已变、MCU 快照尚未刷新”的测试。具体芯片间 SPI 帧沿用本项目定义。 [Alveo 遥测](https://xilinx.github.io/Alveo-Cards/master/management-specification/pldm-t2-telemetry.html) |

**GD32F527 的先决条件。** 厂商把 I2C0/1/2 和 I2C3/4/5 分开描述，主从、多主和 PEC 有硬件依据，实例的速率与寄存器配置不同。先按料号封装、原理图和固件选定外设，做一轮示波/逻辑分析仪记录，确认本地 7 位地址应答、超过 32 B 的 Block Write、有效 PEC、丢仲裁后能立即接收发给自己的写。测到这四项，再把真实 MCU 接入 cur-proj 联调。数字仿真可先用实现相同事务的模型。[GD32F527 手册 §24.1](https://www.gd32mcu.com/data/documents/userManual/GD32F527xx_User_Manual_Rev1.5.pdf#page=667) · [§24.2](https://www.gd32mcu.com/data/documents/userManual/GD32F527xx_User_Manual_Rev1.5.pdf#page=696)

**已有工程起点。** 相邻工程有裸机端点包，已记录 MCTP Control、PLDM Base、PEC 等内存测试与 RISC-V 编译，PDR、传感器、事件及板级适配需要另外接入。另有 i.MX93 I3C Host 工具链可复用。历史 `212614` 轮记录了 69 B+6 B 两个 I3C 数据包、Target 软件 PEC 和 65 B 消息重组，并命中“数据先到、描述晚到”的等待分支。该消息类型为 `0x7E`，当轮未逐字节比对完整载荷，也未产生 PLDM 响应。A12/A13 分别补数据与回程。历史阈值字段 5/4 对应的 64/32 字空位语义仅作为该 IP 版本的回归线索，执行时读取实际寄存器配置。《端点包及功能边界》 · 《离线验证记录》 · 《历史异常现场》 · 《后续双端记录，第 11–13 节》

### 2.2 硅前环境如何搭起来

| 层次 | 实现和职责 | 能给出的证据 |
|---|---|---|
| 软件参考环境 | Linux BMC 运行实际管理客户端，端点用内存传输。使用可预测温度寄存器、事件计数器和带提交计数的测试执行器。 | 快速检验报文、PDR 字典、错误码及状态机。固定黄金向量与预期结果来自测试数据，独立于端点编码库。 |
| RTL 仿真 | DUT 为 cur-proj 管理域、两类总线 IP、DIE0 SPIS/GPIO 和目标固件。外部用 BMC/MCU 总线功能模型（BFM）及被动 monitor，以开漏线解析多主仲裁。用两份装配参数产生实际连通或开路的网表。 | 在引脚、FIFO、描述符、IRQ、驱动和资源提交点对时。能定点制造 NACK、坏 PEC、短读、总线竞争、复位等时序。仿真中注入的数字毛刺只证明数字滤波逻辑。 |
| 硬件仿真器 / FPGA 原型 | 承载 cur-proj RTL 与目标固件，接 Linux 主机。有条件时让真实 GD32F527 执行板级固件。无法接真 MCU 的用例，记录使用的模型及其能力。 | 真实软件互通、长时间运行、吞吐与恢复。记录时钟比和总线速率，区分 DUT 周期、线上事务时间、主机墙钟。电平转换、边沿和板级信号裕量留给原型/板测。 |

<a id="requirements"></a>

## 3. 硬件与系统软件需求

IP 基本功能作为入场条件。SMBus 先由 BFM 对 cur-proj 分别跑主发、目标收、地址不匹配、ACK/NACK、START/STOP、所支持的时钟拉伸与超时，再做多主仲裁。I3C 先完成 DAA、所需 CCC、SDR Private Write/Read、IBI 使能/禁能和复位重入。两者都做窄/宽访问、FIFO 空满和 IRQ 清除。SPI 从机用已知字节序列验证 CS 边界及收发时序。进入系统级后让目标固件、真实协议报文与业务后端一起工作，保留 IP 层探针以便定位失败。

| 类别 | 待实现或考察的行为 | 可观测量与判定依据 |
|---|---|---|
| H1 · 引脚与绑定 | cur-proj SMBus 能做主写和 Target 接收。I3C 支持发现/动态地址、Private Write/Read、IBI 与轮询取包、收发长度及 PEC。检查共用外口路由、50 ns 滤波分支、复位后首事务。 | 抓 SCL/SDA 的驱动方和模式、地址和 ACK、START/STOP、IBI/读回及链路错误计数。共享监听阶段单独记录，选路后的业务事务由目标 IP 应答和上送。门限附近按时钟相位与 IP 规格容差扫描。 |
| H2 · 队列与驱动 | 分别验证 RX/TX FIFO、描述符与数据异步到达、阈值、IRQ 屏蔽/再开、PIO。产品使用 DMA 时另验缓冲区边界、所有权及完成顺序。 | 记录水位、读写字节、描述符出队、丢包原因、中断/完成次数。待发缓冲保留到真实传输完成，错误退出后能接下一条合法命令。 |
| H3 · 芯片资源及卡内引脚 | 建独立资源模型，对温度、锁存告警、执行器提交和复位域设已知值。SPI 帧边界、GPIO 通知、读清/ACK 时机可观测。 | 用内部寄存器回读、事件序号/产生计数、执行脉冲计数核对外部结果。探针读带副作用的寄存器时使用旁路镜像，避免改变现场。 |
| S1 · 端点和绑定层 | 管理物理地址与 EID 映射、分片重组、每包 PEC、并发事务、错误计数和资源上限。绑定层明确由硬件还是软件生成/剥离 PEC。 | 每包记录端点、SOM/EOM/SEQ/TO/Tag、长度。分源跟踪组包，检查字节和上下文回收。错误包不进 PLDM。 |
| S2 · 业务和并发 | 固件维护 PDR/传感器和 effecter 后端、命令能力表、有副作用操作所有权。BMC 负责策略，MCU 独立定时监控。 | 每笔业务关联对端 EID、PLDM Type/Command/IID 和 MCTP 会话。响应回正确请求方。普通读与 rearm/清除分开授权。EID 仅用于寻址，权限依据平台约定。 |
| S3 · GD32F527 代理 | 对外终止 PLDM，对内执行 SPI。为每个资源定义来源、单位、缓存时效、强制刷新条件，以及离线/忙/过期的对外表示。 | MCU 日志把外部请求关联到缓存代次或 SPI 操作 ID。GPIO 到达后排队、读数、提交缓存、对外发事件各有证据。 |
| S4 · 恢复与维护 | 分别处理复位、重枚举、EID 重分配、命令超时及可选固件更新。对执行中断后的结果查询/重试定义语义。 | 记录复位前后身份、路由、事务代次、传感器快照、镜像及执行器提交点。非幂等写的响应丢失时，按已定义方案查询或报告结果待确认，禁止盲目重放。 |

**开测前填好四项参数。** ① 各端真实物理地址、绑定/速率、可用队列深度与最大消息长度。② 资源字典、采样周期 `P`、缓存有效期 `F`、每项数据的所有者。③ 每条请求的超时 `T_req`、重试预算、事件交付/溢出策略和复位恢复预算 `T_rec`。④ 私有 SPI 的 CPOL/CPHA、帧格式、从机就绪/长度、提交及重试语义、GPIO 极性/保持和清除条件。值来自 IP 规格、选定协议版本和板级契约。**没有定义的判据标为待决**，不靠放宽超时取得通过。

<a id="case-a"></a>

## 4. Testcase A · R_LINK 贴装

缺省使用三端共享 SMBus。A11–A13 是 cur-proj 的 I3C 独立剖面。表中“观察/通过条件”包含芯片侧和对端两端的验收。每个注入子项应另存运行记录，便于定位首个偏离点。

| ID / 优先级 | 目标与前置条件 | 激励 / 注入位置 | 观察 / 通过条件 |
|---|---|---|---|
| A01 · P0 | SMBus 冷启动与端点发现（三端物理地址唯一） | 由 BMC 按平台地址清单或已实现的发现方式接触两个卡侧端点，分别 Get/Set/Get EID、Get Version Support、Get Message Type Support。 | 两个物理应答者分别得到不同 EID。抓到各自对 BMC 的主写回包，正确 PEC、Tag、完成码和 assignment status。MCU 等身份初始化完成后开始监控。 |
| A02 · P0 | PLDM 能力、资源与三条业务路径 | BMC 为两个端点确认 TID，取 Types/Version/Commands。BMC→MCU 查卡级值，BMC→cur-proj 查芯片值。停止 BMC 业务请求至少 `3P`，MCU→cur-proj 连续读。 | 三条路径各有请求、响应及唯一预期值。BMC 和 MCU 读同一颗 cur-proj 时用同一个芯片 EID/TID。BMC 静默期仍出现 MCU 发起的周期访问，SPI 未启用。 |
| A03 · P0 | 双请求方并发、真实仲裁与回包归属 | BMC、MCU 以相同 Tag 和 PLDM IID 读取两个值不同的 sensorID，延迟首个响应使请求交叠。另让双方同拍 START，向同一 cur-proj 发一长一短的合法请求，再互换请求长度，使两方分别在 Byte Count 的首个差异位失仲裁。 | 输方发 1、采到 0，有仲裁丢失标志并释放驱动，恢复接收后按预算重试。单纯检测到总线忙另计。cur-proj 按源区分上下文，每方只收到自己的数据，双方在预算内得到服务。 |
| A04 · P0 | 硬件寄存器的副作用与权限 | 锁存一次芯片告警。BMC 普通读与 MCU 周期读交错，再由约定所有者发 rearm/清除。对未获权请求走产品规定的拒绝或主机侧协调路径。 | 两个普通读都保留锁存。仅允许的操作令锁存改变一次，有执行脉冲/计数证明。响应丢失时按确认策略收敛，仲裁获胜不会授予业务权限。 |
| A05 · P0 | 合法长包、MCTP 分片与 SEQ 回绕 | 基准包载荷配置为 64 B，以含类型的完整消息长度 63、64、65、257 B 发送特征数据（257 B 需端点声明可容纳）。用长 PLDM 响应或测试消息覆盖双向。 | 对应 1、1、2、5 包，四包后 SEQ 回绕。各包长度、PEC、Tag 与重组字节逐一正确。合法整条消息只交付一次，日志区分测试消息与实际 PLDM 服务。 |
| A06 · P0 | 分层错误处置 | 在 BFM 分别注入坏 PEC、Byte Count 与实收不符、乱序/重复中片、丢尾超时。另发一条校验正确但命令不支持的 PLDM 请求。每组后发合法 GetTID。 | 对应链路/组包错误有记录，残包无业务访问。合法封装的未知命令返回对应 PLDM 错误。恢复后 GetTID 成功，前一条的片段、Tag 和缓冲未污染下一条。 |
| A07 · P0 | **cur-proj EID 热切换**（已有动态 EID 0x21） | 保留一笔旧查询的响应，在有未完成消息时由同一 Bus Owner 以旧目的 EID 0x21 发送 SetEID→0x22。按确认结果刷新 BMC/MCU 地址表，再释放迟到响应及旧目的业务包。 | 该 SetEID 应答源使用请求的旧目的 EID 0x21，载荷报接受和实际 0x22。双方在新地址 GetEID/读传感器成功，旧普通业务包没有产生芯片副作用。旧响应不匹配新请求。GetTID 独立读回。 |
| A08 · P1 | PLDM PDR 分段与记录一致性 | 对大 PDR 限小 requestCount，用有效 handle 续取。另一轮改变记录版本，或注入无效 handle。同时 MCU 继续读该传感器。 | 稳定记录拼接与参考记录一致，按 transferFlag 检查完整性。错误句柄走规定错误/重新读取，读数仍对应正确资源。记录迭代和段迭代用两个独立句柄。 |
| A09 · P1 | SMBus 背压、总线恢复和复位 | 在芯片接收/发送期间分轮制造地址 NACK、可解除的 SDA 占低、cur-proj 复位及 BMC 重启。记录注入在哪一笔 START/STOP 或提交点。 | 检查总线释放、本端状态清理及重试上限。重启后由 BMC 集中重建地址和资源映射，MCU 恢复监控。在 `T_rec` 内完成首笔真实读数，旧命令不造成二次写。 |
| A10 · P1 | 外口选择与 50 ns 滤波 | 分别选择 SMBus 和 I3C，扫描远低于/接近/远高于滤波门限的数字脉冲及采样相位，再发送合法首包。若有首地址 Monitor，加入两种冷启动首包和 STOP 后稳定选路。 | SMBus 抑制/透传与 IP 滤波规格一致，临界区记录时钟相位。I3C 旁路只验其独立接收行为。引脚路由及 ACK 来源与选择匹配，合法首包只进期望 IP。 |
| A11 · P0（I3C） | 枚举到第一笔 PLDM | Controller 完成 DAA，记录 PID/DA、收发长度，启用 IBI，发 MCTP 版本查询。暂缓分配 EID，观察 Target 按规范发 Discovery Notify，再由 Bus Owner 配置 EID 并发 GetTID。重枚举后按本轮 DA 检查。 | 分配完成后本轮发现通知停止。Private Write 入 RX，Target 排好包后发 MDB=0xAE 的 IBI，Controller Private Read 得到正确 TID。PEC 使用本次方向及 DA。另禁 IBI，用支持轮询的 BFM 检查 GETSTATUS pending 并读出待发包，空队列私读地址 NACK。 |
| A12 · P0（I3C） | 历史 **69+6 B** 无人为片间延迟，补齐载荷闭环 | 重放 65 B 特征消息。扫描 RX 空位门槛、预存 1 B 描述、IRQ 延迟与尾片数据先于描述到达。另跑容量不足的背压子项。 | 正常配置两片收齐，独立逐字节比较 65 B，PEC、描述符消费、一次交付均正确。命中目标时序分支须有 trace。背压轮按允许位置 NACK/重试，恢复后仍能交付完整新消息。 |
| A13 · P0（I3C） | IBI 与 TX 队列所有权、短读重取 | 准备可识别的长 PLDM 响应，先拒绝/延迟 IBI，再在一次 Private Read 的 PEC 前提前结束。随后放行完整读。 | TX 数据先就绪再通知，IBI 被 ACK 本身不释放包。短读后按绑定重发整包，完整包和 PEC 正确，业务方获得一条正确响应，队列排空。 |
| A14 · P1（事件） | BMC 无查询时接收 cur-proj 告警 | 配置事件目的 EID，触发一次芯片阈值跨越，同时 MCU 周期读 `rearm=false`。在另一轮延迟事件响应。 | 外部看到 cur-proj 发起的 `PlatformEventMessage` 到约定接收方，TID、sensorID、状态正确。延迟按策略重试或记失败，MCU 普通读未提前清事件。 |
| A15 · P1（更新） | cur-proj 公布目标组件及所需 Type 5 更新命令，验证重复取块与复位恢复 | BMC 做 UA、cur-proj 做 FD，取已知镜像。重复请求某个 offset，分别在 DOWNLOAD、校验后/激活前复位，另测内容损坏。 | 按状态机回报转移、验证、应用结果，重取数据一致。损坏镜像不可激活。会话重建与恢复按 §1.3 中已选能力验收，核对最终活动版本或可恢复版本。 |
| A16 · P1 | 三方持续负载与公平性 | 依 §6 运行 MCU 周期读、BMC 突发查询和芯片响应，覆盖 Tag/IID 多次回绕及 RX/TX 队列高水位。中间插入一轮可恢复仲裁冲突。 | 核对每方发起/完成/规定失败及超时，采两请求方最大等待、p99、FIFO 高水位和池占用。零错配、零越权写、稳态无资源增长，尾轮三路径仍可用。 |

A07 的旧 EID 应答规则针对端点已有 EID 且此次请求显式发往旧 EID 的情形。首次使用空 EID 接触端点应另按规范初始化规则判。[DSP0236 §12.4、表 14](https://www.dmtf.org/sites/default/files/standards/documents/DSP0236_1.3.3.pdf#page=70)

<a id="case-b"></a>

## 5. Testcase B · R_LINK 不贴装

本表使用 **BMC↔GD32F527 外侧 SMBus** 和 **GD32F527↔cur-proj 内侧 SPI/GPIO** 两个观测面。即使测试台用模型代替 MCU，也要真实驱动 cur-proj 的 SPI/GPIO 引脚，才能计为芯片覆盖。

| ID / 优先级 | 目标与前置条件 | 激励 / 注入位置 | 观察 / 通过条件 |
|---|---|---|---|
| B01 · P0 | 装配隔离与外部身份 | BMC 启动，按候选物理地址做发现，给 MCU Set/Get EID、取 MCTP 版本和消息类型，再 Set/Get TID。在可控 BFM 对外尝试原 cur-proj 物理地址及无效目的 EID。 | 仅 MCU 是卡侧可寻址端点。外部管理无 cur-proj 地址 ACK，普通错误目的包不能触发芯片 SPI 操作。DUT 引脚显示 R_LINK 分隔的两段，MCU 可正常回包。 |
| B02 · P0 | 对外能力与单芯片资源映射 | 在 MCU 开 PLDM Base 和一个芯片温度 PDR，核对 Types/Commands、GetPDR。向 cur-proj 注入两个不同的原始值，分别触发采样后从 BMC 读取。 | 两次读回值与各轮 DUT 真值及 PDR 换算一致，对外始终是 MCU EID/TID。SPI 地址或操作码指向预期资源，解析非法 sensorID 有规定完成码。 |
| B03 · P0 | 自主监控、缓存命中与过期 | 停 BMC 请求至少 `3P`，检查周期 SPI 采样。缓存 A 后将芯片改为 B，在有效期内、过期且刷新成功、过期且 SPI 故障三个时间点查询。 | 新鲜缓存读按契约完成并可核对 SPI 次数。刷新后返回 B。刷新失败时按资源策略返回不可用/错误或可辨认的陈旧状态。旧 A 不能作为新采样成功交付。 |
| B04 · P0 | BMC 下发一笔有副作用的控制 | 经 MCU 的 PLDM effecter（或已声明的控制服务）写入已知合法值，另测越界。观察 MCU 调度、SPI 完整帧、cur-proj 寄存器提交，再读回 present 状态。 | 非法请求无提交。正常请求的命令、目标、值正确，只提交一次。即时完成与已接受待执行的状态可区分，外部读回与 DUT 生效值一致。 |
| B05 · P0 | cur-proj 主动报告数据待取 | BMC 保持空闲，DUT 先准备带序号数据，再置 GPIO。另在 MCU 读第一批时加入第二批，覆盖通知合并及 IRQ 暂时屏蔽。 | 只有 GD32F527 发起 CS/SCLK。芯片队列、取走/确认计数及缓存逐条对账，第二批没有丢失唤醒。GPIO 按契约释放，随后 BMC 能读到更新值。 |
| B06 · P1（事件） | GPIO 到外部 PLDM 主动上报 | BMC 配置 MCU 的事件接收方。cur-proj 触发 GPIO，MCU 完成 SPI 取数后主动向 BMC 发事件，一轮延迟 BMC 的响应。 | SMBus 上是 **MCU 源 EID/TID** 和它公布的 sensorID，外部流量为 MCU 主写发事件、BMC 主写回响应。事件内容与同轮 SPI 数据一致，重试/合并按约定，无 BMC 轮询依赖。 |
| B07 · P0 | SPI 部分帧与“已提交但回包丢失” | 对测试执行器分别在完整命令前撤 CS、在芯片提交后遮断 SPI 结果、在 MCU 得知结果后丢外部响应，然后重试。 | 前一分支提交计数为 0。后两分支依据 token 去重或状态回读确认已生效。若协议无法确认，返回约定的不确定状态并抑制自动重放。逐轮核对执行脉冲，禁止重复副作用。 |
| B08 · P1 | 外侧封包错误与内侧故障隔离 | 外侧分别注入坏 PEC、丢 MCTP 尾片、未知 PLDM 命令。内侧分别制造 SPI 超时、帧长度错误。选一条规定必须访问芯片的查询。每轮清除注入后再发合法请求。 | 外侧坏包无对应 SPI CS，合法未知命令由 MCU 规范应答。内侧错误可溯源且不报告新成功数据。外侧发现仍可用，下一笔合法业务读能访问 cur-proj。 |
| B09 · P0 | **只切换 MCU EID**，保留卡内业务 | 用旧目的 EID 0x20 向 MCU SetEID→0x24，期间让 MCU 保留一笔待回外侧查询，cur-proj 继续积累事件。更新 BMC 路由后重新取数。 | SetEID 应答源为此次请求指定的旧 EID，报告接受的新 EID。新 EID GetTID 读回 MCU 的 TID，旧请求不会串到新查询。cur-proj 无端点分配操作，SPI 采集状态按实际复位域保持。 |
| B10 · P1 | 双侧独立复位和 GPIO 异常 | 分别在 CS 有效、GPIO 已置且数据未读、缓存刚提交时复位 MCU 或 cur-proj。另测 GPIO 保持有效直至队列清空。 | MCU 重启后重新建立外部服务，检查 GPIO 电平/积压，按策略取数。cur-proj 重启后其资源重新就绪前缓存标为无效。确认事件缺口可发现、IRQ 不空转、`T_rec` 内可查询。 |
| B11 · P1 | 外部 PDR 多段与内部数据源变化 | BMC 从 MCU 多段读取其仓库中的 PDR，段间改变芯片原始读数，再单独制造仓库更新/失效 handle。 | 普通读数变化不破坏同一代描述记录。有效句柄得到完整 MCU PDR，错误句柄走相应恢复。仅在私有契约确有需要时产生 SPI，没有逐段透明转发 MCTP。 |
| B12 · P1（更新） | 外侧一个 FD，验证目标为 cur-proj 的组件 | 前置为 MCU 对外声明此组件及所需更新命令。BMC 做 UA，MCU 对外拉取 offset/length，在内部断开 SPI 写入、令 cur-proj 校验失败，或在 MCU 重启时换一份镜像。 | 区分 MCU 已收块、cur-proj 已提交块、芯片校验/激活三个状态。按声明能力终止、重启或经校验续传。最终核对 cur-proj 镜像身份和版本，不能只用 MCU 的接收进度判成功。 |
| B13 · P1 | 高负载下代理队列和数据一致性 | 混合外侧查询突发、周期 SPI、GPIO 事件突发，扫到队列接近满、达到满、恢复三个水位，并穿插外侧重试。 | 记录外侧延迟、芯片事件到可读取的时延、两侧水位及缓存年龄。按既定排队/合并/溢出计数对账，资源回到基线，恢复后采样与一笔控制仍可完成。 |

<a id="acceptance"></a>

## 6. 执行顺序、指标与交付证据

**第一轮先打通两条最短闭环。** 贴装先跑 A01、A02，让 BMC 和 MCU 分别读到同一芯片的已知值，再跑 A03 使两者真正发生竞争。不贴装先跑 B01、B02、B05，让 cur-proj 自己产生一条新数据，等 MCU 经 GPIO/SPI 取走后再由 BMC 读回。两条闭环都需要芯片侧可控数据源，单独运行 pldmtool 不能替代它。

| 测试层级 | 建议执行量与交叉覆盖 | 出口判据 |
|---|---|---|
| 每次固件或 RTL 变更 | 两种装配各跑 P0。按变更影响选择 SMBus、I3C 或 SPIS 的用例，在报告里说明哪些跑在模型，哪些跑在带 RTL 的 DUT。 | P0 的每条断言有证据，绑定、角色、装配与结果对应。未实现或环境做不到的子项单列“待实现/待平台”，不能记通过。 |
| 边界和异常回归 | 除 63/64/65 B 外，在**同一计数层**扫实际 FIFO 水位、支持上限前后各 1 B。覆盖双向、首/中/尾片、SEQ 回绕、不同请求方、复位前/后提交。PIO 必测，产品启用的 DMA 路径用相同黄金数据复跑。 | 覆盖点有命中次数。每个注入点有预期失败层、可见错误和下一笔成功业务。并发用例对每个请求方单独统计，防止总吞吐掩盖一方饥饿。 |
| 稳定性 | 可先从每种装配 `10⁴` 笔混合业务起步，再按仿真速度与产品持续时间目标扩展。每轮固定并记录 seed、比例、速率和 IRQ 延迟。正常流量和故障注入分开统计。 | 正常负载下错值、串包、重复提交、未解释的丢失均为 0。每笔请求归入成功、规定错误或超时之一。记录 p50/p95/p99、最大服务等待、队列/内存峰值及收尾占用，对照 `T_req`、`T_rec`、`P`、`F` 与产品预算。 |
| 选配业务 | 采用 FRU Record Table 访问方式时，在 A 模式向声明 FRU 的端点取表，B 模式只向 MCU 取表，比较预置卡信息与元数据/校验。端点公布完整更新能力及目标组件时分别执行 A15/B12，加入重复块、组件边界、最后一块、损坏镜像和激活前复位。 | 仅开放 Type 5 盘点的端点验证 QueryDeviceIdentifiers、GetFirmwareParameters 及公布的位图。固件更新另外保存组件标识、期望摘要、实际写入摘要与启动版本。启用跨复位续传时保存检查点提交前后两轮的证据。 |

**每条用例归档一组能相互校验的记录。** 最少包含用例及子项 ID、装配/绑定、RTL 和两端软件版本、真实 MCU 或模型标识、时钟与随机种子、输入和独立期望值、总线波形/抓包、cur-proj 队列或执行器 trace、BMC/MCU 实际结果。以运行号和可观测字段关联各端。对 SPI 副作用用内部操作 ID/执行计数关联，无需改动标准 PLDM 报文。失败时标出第一个偏离点，例如“尾片地址未 ACK”“整条消息未交付”“SPI 已提交但 MCU 状态未知”。这样才能把问题准确分给 RTL、驱动、协议栈或代理固件。
