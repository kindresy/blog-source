---
title: "i.MX93—cur-proj 双端 MCTP/PLDM 软件架构与实现说明"
date: 2026-12-12 12:03:00
categories: [嵌入式开发, MCTP 与 PLDM, 原理与网络]
tags: [mctp, pldm, smbus, code-analysis]
permalink: 2026/12/12/imx93-dual-binding-management-stack/
---

目前已经建立了从 i.MX93 Linux 用户态命令到 cur-proj 裸机固件、再将响应返回应用的完整链路。**Host 用 libpldm 编解码管理命令，通过 AF_MCTP 进入 Linux 内核。芯片端用 libmctp 处理传输消息，用 libpldm 处理 PLDM Base，在裸机前台循环推进总线服务。** SMBus 响应由芯片另起主写事务，I3C 响应经芯片准备 TX、发 IBI，再由 Host 读取。

这份实现为后续系统级验证提供了双端基础。当前芯片端按**单实例、单活动总线后端、串行请求与响应**组织，SMBus 对端固定为 Host。第二台 FPGA 模拟 MCU 的方案将增加主动请求来源，需要在这个基础上补充来源映射、事务调度和卡内接口适配。

本文描述截至 **2026-12-08** 的双端软件实现，采用 C4 的系统上下文、运行单元和组件三个层次组织架构，并展开关键调用链、缓冲区所有权、状态机和验证覆盖。版本与构建参数见第 2 节，已完成的验证及待补项见第 7 节。

## 1. 系统定位与运行边界

i.MX93 是台架上的 Linux 管理发起端，承担服务器 BMC 的角色。HAPS 运行 cur-proj 芯片端裸机固件。当前工程的仓库、SoC 文件名和运行横幅使用 **Current Proj** 命名，产品名、固件名与具体 RTL 版本的对应关系由构建记录维护，版本映射仍需补齐。

芯片代码中的 `bmc`、`SMBUS_BMC`、`bmc_service` 等命名指向芯片内部的管理端点或诊断模块。后文将外部 Linux 节点称为 **Host**，将芯片内部软件称为 **芯片端服务**。协议上的 Requester/Responder 描述请求关系，总线上的 Controller/Target 描述一笔传输中的角色。

### 1.1 系统上下文

![i.MX93 与 HAPS 的管理链路验证环境](imx93-dual-binding-management-stack/validation-bench.png)


![1.1 系统上下文](imx93-dual-binding-management-stack/diagram-1.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
flowchart LR
    OP["台架操作者"]
    HOST["i.MX93 Linux Host<br/>管理命令 Requester"]
    DUT["HAPS 上的 cur-proj<br/>裸机管理 Responder"]
    FUT["拟接入的第二台 FPGA<br/>模拟板载 MCU"]
    OP -. "UART CLI" .-> HOST
    OP -. "UART CLI" .-> DUT
    HOST <-->|"共用 SCL/SDA<br/>MCTP Control / PLDM Base<br/>选择 SMBus 或 I3C"| DUT
    OP -. "计划新增第三路 UART CLI" .-> FUT
    FUT -. "计划在共享 SMBus 主动查询<br/>或通过 SPI 代理管理" .-> DUT
    classDef planned fill:#f4effb,stroke:#8657ad,stroke-dasharray:5 5
    class FUT planned
```

</details>

图中的实线是已有双端业务链路。虚线标出了 UART 操作连接及后续 MCU 模拟端扩展。当前完成验证的是 i.MX93 与 HAPS 芯片端的双端流程，GD32F527 和第二台 FPGA 的接入验证属于后续工作。

### 1.2 运行单元

从 C4 的运行单元层观察，Host 上有短生命周期的业务 CLI、独立的配置 CLI，以及承载协议传输的 Linux 内核。芯片侧的管理模块和协议库共同编入一个裸机固件。

![1.2 运行单元](imx93-dual-binding-management-stack/diagram-2.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
flowchart TB
    subgraph H["i.MX93 Linux"]
        APP["mctp-pldm-request<br/>单次请求进程<br/>链接 libpldm Base codec"]
        CFG["mctp 配置 CLI<br/>EID / route / neighbour"]
        K["Linux 6.6.36-slim-mctp-dual<br/>MCTP core 与总线绑定"]
        APP <-->|"AF_MCTP / SOCK_DGRAM"| K
        CFG -->|"netlink 配置"| K
    end
    subgraph T["HAPS 芯片端"]
        FW["gsp-bm 裸机固件<br/>端点管理、协议分派、传输后端和 HAL"]
    end
    K <-->|"SMBus 或 I3C"| FW
```

</details>

Host 的正常管理数据流使用内核 MCTP。`mctp` 配置工具通过 netlink 显式建立网络接口上的 EID、路由与邻居。两端共用的 libpldm 负责消息编解码。芯片额外使用 libmctp。各组件的职责见下表。

| 位置 | 组件 | 当前职责 |
|---|---|---|
| Host 用户态 | `mctp-pldm-request`、libpldm | 构造请求、收取并校验响应、打印结果 |
| Host 配置侧 | `mctp` / mctp-tools | 通过 netlink 写入 EID、路由和邻居 |
| Host 内核 | `af_mctp.c`、`route.c` | socket、MCTP 寻址、Tag/key、分片与重组 |
| Host SMBus 绑定 | `mctp-i2c.c` | 主写封包和 TX 线程、Target 接收与 PEC 校验 |
| Host I3C 绑定 | `mctp-i3c.c` | 私有写发送、IBI 接收后读取、实际长度与 PEC 校验 |
| 芯片管理层 | `bmc_endpoint_manager` | 管理启动、总线后端选择、adopt 和停止 |
| 芯片 SMBus 服务 | `bmc_smbus.c` | 前台处理已收完整帧、调用协议端点、同步主写响应 |
| 芯片 I3C 服务 | `bmc_service.c` | 接收、TX 准备、IBI、读取完成确认和恢复状态机 |
| 芯片协议适配 | `chip_endpoint.c` | 绑定头和 PEC、协议包入口、TX 副本环、完成契约 |
| 芯片协议核心 | libmctp、libpldm、`on_message` | MCTP Control/分片重组、PLDM Base 分派与编解码 |

## 2. 版本与构建基线

| 项目 | 当前版本基线 |
|---|---|
| Host 分支 | `integration/mctp-pldm-013c31a-keep-stability-20261202` |
| Host HEAD | `f534c696869c12e932d186b0a90d5a862841ef79`，基线工作区 clean |
| Host 内核 | `6.6.36-slim-mctp-dual` |
| 芯片端分支 | `feature/mctp-smbus-20261203` |
| 芯片端 HEAD | `8dc9fa984e1210035e8f0618a7dd2e9ba35813a6` |
| libpldm | `v0.13.0`，固定提交前缀 `af271b8247` |
| 芯片 libmctp | 固定提交前缀 `ab58506f08`，使用 core/control/alloc 与项目绑定 |
| 芯片构建配置 | `core=gsp/platform=fpga/gsp-only`，模块包含 `i3c i2c bus_monitor bmc clock` |
| 芯片 DMA 配置 | `CONFIG_BOARD_DMA=0` |
| 协议编译参数 | `MCTP_MAX_MESSAGE_SIZE=512`、`MCTP_MAX_BUSES=1`、`MCTP_REASSEMBLY_CTXS=2` |
| 自动启动 | `BMC_AUTOSTART` 默认 0，用户入口为 `bmc start` |

芯片工作区另有 README 修改和宿主机测试文件，验证时需记录这些工作区差异及其是否参与构建。每轮验证关联 Git 版本、实际加载二进制的哈希、隔离构建参数和 UART 配置，以完整标识所用产物。

Host 的项目修改涉及内核 MCTP 共享 `skb`/flow 的生命周期、I3C `actual_len` 和控制器时序/恢复。芯片使用项目实现的 `chip_endpoint` 绑定。本文关于内存释放、长度和恢复的说明以本节版本基线为准。

## 3. 双端软件分层

### 3.1 Host 的配置流与业务流

![3.1 Host 的配置流与业务流](imx93-dual-binding-management-stack/diagram-3.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
flowchart TB
    CFG["mctp 配置 CLI"] -->|"netlink"| MAP["接口 EID、route、neighbour"]
    CLI["mctp-pldm-request<br/>build_request / libpldm"] <-->|"sendto / poll / recvfrom"| SOCK["AF_MCTP<br/>af_mctp.c"]
    SOCK <--> CORE["route.c<br/>寻址、Tag/key、分片、重组"]
    MAP --> CORE
    CORE <--> BI["mctp-i2c.c<br/>TX queue/thread、Target RX"]
    CORE <--> B3["mctp-i3c.c<br/>TX thread、IBI handler、read"]
    BI <--> LP["I2C core<br/>i2c-imx-lpi2c.c / LPI2C"]
    B3 <--> SVC["I3C core<br/>svc-i3c-master.c / 工作队列"]
    LP <-->|"SMBus"| D1["cur-proj SMBus IP"]
    SVC <-->|"I3C"| D2["cur-proj I3C IP"]
```

</details>

台架的 SMBus 路径使用 **LPI2C**，对应 `i2c-imx-lpi2c.c`。I3C 使用 **SVC I3C Controller**。设备树和 pinctrl 决定采用哪个控制器路径，板级引脚复用与协议绑定共同构成切换条件。

完成链路配置后，通过管理工具发起 GetTID 的命令为

```sh
MCTP_TIMEOUT_MS=5000 ./mctp-pldm-request base 1 9 get-tid
```

`base` 选择 PLDM Base，`1` 是 MCTP network，`9` 是目标 EID。CLI 从 `getpid() & 31` 取得 5 位 Instance ID，经 `build_request()` 和 `encode_get_tid_req()` 形成消息。

应用缓冲开头保留 MCTP 消息类型，发送时将类型填入 `sockaddr_mctp.smctp_type`，传给 `sendto()` 的正文从类型后开始。内核添加该类型字节。收包时类型由 socket 地址返回，CLI 恢复消息视图后调用 libpldm 解码。这条边界决定抓包和用户缓冲的长度口径，类型在完整 MCTP 消息中出现一次。

### 3.2 芯片端的统一入口与两种后端

![3.2 芯片端的统一入口与两种后端](imx93-dual-binding-management-stack/diagram-4.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
flowchart TB
    MAIN["cmd_test_loop<br/>先推进协议，再处理非阻塞 CLI"] --> MAN["bmc_endpoint_poll<br/>bmc_endpoint_manager"]
    MON["首地址监控 / PAD 选路<br/>初始化阶段识别总线"] -. "选择后端并接管" .-> MAN
    MAN --> BS["bmc_smbus_poll<br/>完整帧处理、主写响应"]
    MAN --> B3["bmc_service_poll / bmc_step<br/>RX、TX_ARM、IBI、TX 完成"]
    BS <--> HAL2["i2c.c<br/>DW SMBus FIFO、STOP、角色切换"]
    B3 <--> HAL3["I3C Target HAL<br/>PIO、TX、IBI、session generation"]
    BS <--> EP["chip_endpoint.c<br/>绑定适配、软件 PEC、ep.tx 副本环"]
    B3 <--> EP
    EP <--> MC["libmctp<br/>Control、EID、分片与重组"]
    MC <--> PL["on_message + libpldm<br/>PLDM Base、ep.tid"]
```

</details>

`cmd_test_loop()` 先调用 `bmc_endpoint_poll()`，再执行非阻塞的 `cmd_poll()`，使串口操作与协议推进能够共存。管理器选择一个 `bmc_transport_ops` 后端并调用 adopt 接管已初始化的外设。首地址监控在这里承担启动选路，正常业务由选定后端处理。

启动时 Host 停发，芯片到 `MONITOR_ARMED` 后使用独立探测事务识别接口，再进入后端服务就绪阶段。I3C 还要完成 DAA。当前启动流程将接口探测作为独立事务，首业务包的保留与重放能力需要单独验收。

## 4. GetTID 请求—响应调用链

### 4.1 Host 从应用发送到绑定驱动

| 阶段 | 主要调用和动作 |
|---|---|
| 构造 PLDM | `main → build_request → encode_get_tid_req`，在应用请求缓冲中保存类型与 PLDM 正文 |
| 进入 socket | `sendto → mctp_sendmsg`，分配 `skb`、复制正文并添加消息类型 |
| 寻址与分片 | `mctp_route_lookup → mctp_local_output → mctp_alloc_local_tag`，取本地 EID，按需要调用 `mctp_do_fragment_route` |
| 交给总线绑定 | `mctp_route_output → mctp_neigh_lookup → dev_hard_header → dev_queue_xmit`，由绑定的 `ndo_start_xmit` 接管 |
| 收到完整消息 | 绑定接收后 `netif_rx → mctp_pkttype_receive → mctp_route_input`，通过 key/socket 查找交付目标，多包先重组 |
| 返回应用 | `poll(POLLIN) → recvfrom → mctp_recvmsg`，恢复类型并检查 network、源 EID、TO、IID、PLDM Type/Command，最后 `decode_get_tid_resp` 取得 TID |

内核按 MCTP key 管理响应归属，应用按 PLDM 命令字段校验。CLI 的普通自动 Tag 由内核分配和匹配，应用核对响应 TO。SetEID 路径另外通过 `SIOCMCTPALLOCTAG` 使用 ANY peer，并限制可接受的旧/新 EID。

Host 侧的接口、路由和邻居由配置工具建立。当前 SMBus 台架配置使用本地 EID 8、目标 EID 9、目标物理地址 `0x40`。I3C 邻居使用六字节 PID `be:ee:00:00:01:01`，驱动据 PID 找设备并使用它的当前动态地址。

### 4.2 芯片从完整包进入协议，再将响应入队

SMBus IRQ 将 FIFO 数据排入服务借出的静态 RX 缓冲，STOP 后标记完成。前台取到完整帧，校验 command/count/source/PEC，经 `chip_endpoint_smbus_rx()` 进入协议。I3C PIO 按描述符和实际字节数构造接收结果，再通过 `chip_endpoint_rx()` 进入同一协议核心。

协议适配层的 `endpoint_rx_packet()` 分配 `mctp_pktbuf` 并复制包，调用 `mctp_bus_rx()`。在当前 libmctp 版本中，此输入 pktbuf 在同步调用期间由 core 借用，调用返回后由适配层释放。多包消息的重组存储由 libmctp 管理。

完整消息经过 Control 分派或 `on_message()` 的 PLDM 分派。GetTID 从 `ep.tid` 读出当前值，用 `encode_get_tid_resp()` 形成栈上响应，再调用 `mctp_message_tx()`。core 复制响应，分包时 `binding_tx()` 又将每个包复制进 `ep.tx[16]`。硬件随后从这些端点副本取得待发数据。

**入队成功之后还要确认实际传输完成。** `chip_endpoint_*_tx_peek()` 准备绑定头、数据和 PEC，并记录 `prepared`。只有后端报告正常结束且 `actual == prepared`，`chip_endpoint_tx_complete()` 才移动队头。这个条件贯穿下面两种回包路径。

### 4.3 SMBus 请求与响应

![4.3 SMBus 请求与响应](imx93-dual-binding-management-stack/diagram-5.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
sequenceDiagram
    participant APP as Host CLI / libpldm
    participant HK as Linux MCTP / LPI2C
    participant HAL as cur-proj SMBus HAL
    participant EP as 芯片前台服务 / 协议端点
    APP->>HK: AF_MCTP 发送 GetTID
    HK->>HAL: 主写目标地址 0x40 / MCTP Block Write
    HAL->>HAL: IRQ 排 FIFO，STOP 后标记 RX done
    EP->>HAL: 前台取得完整帧
    EP->>EP: 校验 PEC、处理 MCTP、编码 PLDM 响应并入队
    EP->>HAL: tx_peek 后调用 i2c_mctp_reply
    HAL->>HAL: 确认总线空闲，保存状态，切换为 Master
    HAL->>HK: 主写 Host 地址 0x30，Host Target 接收
    HK->>HK: STOP 时校验长度和 PEC，交给 MCTP
    HAL->>HAL: 确认发送并恢复 Target 配置
    HAL-->>EP: 正常完成与长度结果
    EP->>EP: tx_complete，出队并重新 arm RX
    HK-->>APP: 完整响应，校验后取得 TID
```

</details>

芯片平时作为 Target 接收，回包时 `i2c_mctp_reply()` 暂时关闭接收 IRQ、切换 Master 标准速率、写入 Host 地址 `0x30`，最后一个 FIFO 字节带 STOP。正常结束后恢复寄存器配置及 Target 接收。当前实现以 Host 串行发送并等待响应为前提，芯片主写期间的连续新请求需要另行处理。

Host 的发送主链是 `mctp_i2c_start_xmit → tx_queue → mctp_i2c_tx_thread → mctp_i2c_xmit → __i2c_transfer → lpi2c_imx_xfer`。响应进入 LPI2C Target 事件回调，`mctp_i2c_slave_cb()` 累积帧，在 STOP 时校验 count/PEC，剥离绑定头和 PEC，再上送 MCTP。

Host 控制器检测仲裁丢失后可向 I²C core 返回 `-EAGAIN`，由适配器重试配置决定后续。芯片检测 `IC_TX_ABRT` 并记录 `abort_source`，当前服务缺少专门的 ARB_LOST 重试机制。现有双端结果仍需补多 Master 竞争的专项验证。

### 4.4 I3C 请求、IBI 与读取完成

![4.4 I3C 请求、IBI 与读取完成](imx93-dual-binding-management-stack/diagram-6.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
sequenceDiagram
    participant APP as Host CLI / libpldm
    participant HK as Linux MCTP / SVC I3C
    participant HAL as cur-proj I3C Target HAL
    participant EP as 芯片前台服务 / 协议端点
    APP->>HK: AF_MCTP 发送 GetTID
    HK->>HAL: Private Write 到本轮动态地址
    EP->>HAL: 轮询接收结果与实际长度
    EP->>EP: PEC 校验、MCTP 分派、PLDM 应答入队
    EP->>HAL: tx_peek，复制到驱动并预填 FIFO、发布长度
    EP->>HAL: TX_ARM 成功后请求 IBI，MDB 0xAE
    HAL-->>HK: IBI 通知
    HK->>HK: IRQ 后经工作队列调用 MCTP IBI handler
    HK->>HAL: Private Read，读取长度上限由 MRL 决定
    HAL-->>HK: 实际响应字节与 PEC
    HK->>HK: 用 actual_len 校验 PEC，上送完整响应
    HAL-->>EP: TX 完成、剩余量、generation 与 DA
    EP->>EP: 完整正常结束后 tx_complete 出队
    HK-->>APP: 完整响应，校验后取得 TID
```

</details>

Host 的 I3C 发送经过 `mctp_i3c_start_xmit → mctp_i3c_tx_thread → mctp_i3c_xmit → i3c_device_do_priv_xfers → svc_i3c_master_priv_xfers`。回程由 `svc_i3c_master_irq_handler`、IBI work 和 I3C core 推进，最终在 `mctp_i3c_ibi_handler()` 中校验 MDB 并调用 `mctp_i3c_read()`。Private Read 在工作队列上下文执行。

芯片端先用 `i3c_target_tx_begin_queued()` 复制待发数据、预填 FIFO 并发布长度，再调用 IBI notify。IBI ACK 后服务进入 `TX_WAIT`，在等待期间继续服务 FIFO。响应队列的完成确认同时检查 completion、err、remaining、queued/requested 长度，以及本次 generation/DA。

Host 通常按允许上限发起读，Target 正常结束后返回较短的实际响应。这种变长读取由项目扩展的 `i3c_priv_xfer.actual_len` 表达，绑定必须用实际长度计算 PEC。若 Host 在 Target 数据未发完时截断读取，芯片 queued TX 的可恢复分支保留队头，经恢复后重新准备 TX 并通知。

当前恢复机制仍有边界。IBI 被拒或 notify 超时可能使服务进入 fault，Host 读取失败后的自动重取尚无通用保障。DA 或会话 generation 变化会使旧事务失效。短读、拒绝和延迟已有处理分支，各分支还需完成独立的业务故障注入验证。

## 5. 地址、消息边界和数据所有权

### 5.1 本台架的身份参数

| 参数 | 当前配置或生成方式 | 用途 |
|---|---|---|
| Host SMBus 接收地址 | `0x30`，7 位地址 | 接收芯片主动主写的响应 |
| 芯片 SMBus 接收地址 | `0x40`，7 位地址 | 接收 Host 主写请求 |
| 芯片 SMBus peer | 固定 `0x30` | 决定当前回包目的物理节点 |
| I3C PID | `be:ee:00:00:01:01` | Host 邻居按 PID 定位设备 |
| I3C DA | 已验证轮次分配为 `0x44` | 当前总线寻址与 PEC。重枚举后重新确认 |
| MCTP network / EID | network 1，Host EID 8，芯片默认 EID 9 | 网络内消息寻址 |
| PLDM TID | 芯片初始化默认 1，保存在 `ep.tid` | PLDM 管理实体身份 |
| PLDM IID | CLI 使用 `getpid() & 31` | 校验当前请求和响应，单次进程一个请求 |
| MCTP Tag/TO | Host 内核分配/匹配，芯片响应复用请求 Tag 并清 TO | 传输层响应归属 |
| MCTP SEQ/SOM/EOM | 内核或 libmctp 生成/校验 | 包顺序和完整消息边界，SEQ 模 4 |

这组 **8/9/1** 是已实现台架的参数。系统硬件拓扑图中的 **0x08、0x20、0x21** 和对应 TID 是三角色设计示例，接入 MCU 模拟端时应集中规划身份和映射。物理地址、动态地址、EID、TID 分属不同层，每次配置和日志都应注明层级。

SetEID 更新芯片 libmctp 的 bus EID，后端随后从同一权威状态读取。普通业务运行期间保持本代身份，完整 deinit/init 后恢复默认 EID 9、TID 1。芯片支持 SetTID，Host CLI 尚需补充对应入口，TID 持久化也需进一步实现。

### 5.2 长度的计数层级

| 对象 | 当前容量或口径 |
|---|---|
| 完整 MCTP message | 芯片最多 512 B，包含消息类型字节 |
| 每包载荷 / BTU | 64 B，消息类型占第一包载荷中的一个字节 |
| MCTP packet | 最多 68 B，即 4 B 传输头加 64 B 载荷 |
| I3C 数据缓冲中的 wire | 最多 69 B，即 MCTP 包加 PEC |
| SMBus 数据缓冲中的 wire | 最多 72 B，即 command、count、source、MCTP 包、PEC，地址阶段另外计 |
| SMBus Byte Count | 上述最大包为 69，包含 source 和 MCTP 包，command/count/PEC 另外计 |

GetTID 在各层的封装长度如下。表中数值依据消息字段计算，验收时应与同轮总线抓包核对。

| 层级 | 请求 | 成功响应 |
|---|---|---|
| PLDM 正文 | 3 B 头 | 3 B 头 + 1 B completion code + 1 B TID |
| 完整 MCTP 消息 | 4 B，含 type | 6 B，含 type |
| MCTP 包 | 8 B | 10 B |
| I3C 数据阶段，含 PEC | 9 B | 11 B |
| SMBus wire 缓冲，含 PEC、不含地址阶段 | 12 B | 14 B |

Host 的 raw I²C transfer 路径承载 MCTP Block Write。当前与芯片互通时使用 MTU 68，最大消息通过分片传输。I3C IP 的 FIRST/LAST 描述符表示硬件内部数据片段，MCTP 的 SOM/EOM 表示协议消息边界，两者在各自的驱动/协议层处理。

### 5.3 缓冲区交接与生命周期

**RX 逐层交付，TX 通过独立副本延长寿命。** 应用或协议回调中的栈数据，在需要跨越本次调用保存时先复制到接收方拥有的对象。底层驱动仍在使用数据时，该对象保持有效。

| 对象 | 拥有者与用途 | 允许复用或释放的条件 |
|---|---|---|
| Host `req[64]`、`resp[4096]` | 单次 CLI 的栈缓冲 | socket 层复制请求到 skb，响应复制回应用。进程退出释放栈 |
| Host TX/RX `skb` | Linux socket、MCTP core、网卡绑定 | 入队后由网络/绑定路径负责生命周期。`sendto` 返回表示内核接收请求 |
| Host SMBus RX/scratch 259 B | `mctp-i2c` 接收与封包 | STOP 时复制成独立 skb 后，可接收下一帧 |
| Host I3C `tx_skb` | 绑定的单个待发槽，TX 线程取用 | Private 传输 API 完成后释放。内核其他队列另有自己的状态 |
| Host IBI slots | 绑定请求 4 个槽，I3C core 消费 | handler 完成后 recycle，disable/free IBI 时回收 |
| 芯片 SMBus RX/TX 各 72 B | `bmc_smbus` 拥有，HAL 借用 | RX 完整交给前台后 rearm。同步 reply 返回后 TX wire 可复用 |
| 芯片 I3C RX 70 B | PIO 接收结果的静态存储 | 当前帧处理完成后重新 arm，协议入口另分配包副本 |
| 芯片 I3C wire 69 B / driver TX 70 B | 服务生成 wire，TX begin 再复制到驱动 | 发布给硬件后保持数据有效，完成或受控恢复后再处理 |
| 芯片协议输入 pktbuf | `endpoint_rx_packet` 分配并复制，core 同步借用 | `mctp_bus_rx` 返回后由适配层 free。按此 libmctp 版本核对契约 |
| 芯片重组消息 | libmctp 动态分配，最多 512 B | 完整交付、序列/大小错误、同 key 新 SOM 重置或销毁时释放 |
| 芯片 libmctp TX message | core 复制响应栈内容，逐包调用 binding | 包被绑定成功复制后推进。busy 时保留待发状态 |
| 芯片 `ep.tx[16]` | 每槽最多 68 B，独立于 core 包的副本环 | peek 只准备，正常结束且长度匹配才出队 |

当前 I3C 驱动按 4 个 32 位 word、共 16 B 的硬件 TX FIFO 组织预填，实际 RTL 容量需在构建配置中核对。服务通过续填支持完整 wire，评估包长时应同时看硬件 FIFO 和软件缓冲。

### 5.4 队列数量与并发能力

当前 `endpoint_rx_packet()` 在存在待发队列或 prepared 数据时返回 `-EBUSY`，服务按串行流程推进。16 槽 TX 环保存待发包，2 个重组上下文按 `(src, dest, tag)` 查找，尚未纳入独立物理 peer 和 TO。Host CLI 同样按一次进程一个请求组织，IID 取进程号低 5 位，尚无共享事务表或 IID 分配器。

芯片重组上下文目前缺少独立 expiry 字段和定时扫描。Host 内核的 key lifetime 与请求 Tag 超时属于另外的对象，芯片半包释放需要针对丢尾片单独验证。新增 MCU 请求源后，资源隔离和公平服务应进入显式设计。

诊断 trace 也有自己的 ring，SMBus 记录 64 项，I3C trace 记录 128 项并另有 RX-arm 记录。它们保存字段和状态，可被新记录覆盖。实际业务数据由上述收发和协议对象持有。为了避免打印拖慢前台 PIO，读取大段诊断信息应与发包节奏协调。

## 6. 状态机、超时与恢复

### 6.1 芯片 I3C 后端的正常路径

![6.1 芯片 I3C 后端的正常路径](imx93-dual-binding-management-stack/diagram-7.svg)

<details><summary>查看图的 Mermaid 源码</summary>

```mermaid
stateDiagram-v2
    [*] --> WAIT_DA
    WAIT_DA --> RX_ARM: 枚举和身份有效
    RX_ARM --> RX_WAIT: 接收就绪
    RX_WAIT --> TX_ARM: 完整请求产生响应
    TX_ARM --> NOTIFY_WAIT: TX 数据已发布，发送 IBI
    NOTIFY_WAIT --> TX_WAIT: IBI ACK
    TX_WAIT --> RX_ARM: 完整正常读出，响应出队
    TX_WAIT --> TX_RECOVER: 数据未发完而提前结束
    TX_RECOVER --> TX_ARM: 恢复成功，保留队头重发
    NOTIFY_WAIT --> FAULT: 拒绝或超时等错误
    TX_WAIT --> FAULT: 传输错误或会话失效
```

</details>

该状态机描述 I3C 后端保存和消费待发包的主要路径。管理器还负责 OFF、等待总线空闲、监控器捕获、路由就绪、SERVICE_READY 和受控停止等外层状态。SMBus 的正常循环则为 arm RX、IRQ 接收、STOP 完成、前台协议处理、同步 Master reply、再次 arm RX。

### 6.2 分层超时与等待机制

| 时限对象 | 当前参数 | 工程含义 |
|---|---|---|
| Host CLI | `MCTP_TIMEOUT_MS` 默认 30000 ms，范围 1–300000 ms，实测使用 5000 ms | socket 发送等待与 `sendto` 完成后的响应 deadline 分阶段执行 |
| Host MCTP key | `6 * CONFIG_HZ`，约 6 s | 内核 Tag/key 生命周期，独立于 CLI 响应等待 |
| Host LPI2C | completion 等待约 1 s | 对应控制器传输。GetTID 请求 12 B 低于 DMA 阈值 16，走 PIO |
| Host SVC I3C | Private 事务等待约 1000 ms | 控制器传输完成等待，内部轮询预算另受 SCL 状态影响 |
| 芯片 SMBus | 首数据后无 STOP 等待 100000 μs，reply 超时 100000 μs | RX 帧收尾与同步发送分别约束 |
| 芯片 SMBus 使能切换 | 1000 μs 加迭代 guard | 外设 enable/disable 的受控切换 |
| 芯片 I3C | IBI 5000 ms，孤立 RX/响应描述等待约 5 s | 对应通知或驱动接收阶段 |
| 芯片 queued I3C TX | recoverable TX 相位约 60 s | 管理服务使用的 queued 入口启用该约束，普通 TX 入口参数另行确定 |

这些时间构成多层等待。应用看到请求超时后，底层已排队事务的收尾仍由相应驱动和服务负责。Host GetTID 短传输的 PIO 路径已有记录，较长传输是否采用 DMA 要按长度和通道配置逐轮确认。

### 6.3 错误传播与恢复边界

| 情况 | 当前实现的处理边界 |
|---|---|
| SMBus 协议校验失败 | 记录 rejected，非硬件 fault 的坏帧可重新 arm RX |
| 芯片 I3C PEC/长度错误 | 相应协议错误可返回 RX_ARM，其他故障可能保留 FIFO/队头进入 fault |
| TX 环满 | `binding_tx` 返回 `-EBUSY`，core 保留待发消息，完成出队后重新允许推进 |
| binding 其他错误 | core 存在 drop 分支，完整错误向调用方传播的能力需要逐路核对 |
| I3C 提前终止读 | queued TX 的 recoverable 路径可保留队头并再次准备/通知，需完成独立故障注入验证 |
| IBI 被拒、notify 超时 | 记录 rejected/errors，服务可能进入 fault，后续由受控恢复处理 |
| DA/generation 变化 | 旧会话被判失效，受控退场和重枚举后重建 |
| stop 时仍有错误或待发数据 | 当前路径可返回 `-EBUSY`。正常退场先停止硬件/IRQ，再销毁 libmctp 和端点数据 |
| Host socket 关闭 | 回收 socket/key。接口、route、neighbour 的生命周期另由配置和设备移除管理 |

## 7. 验证覆盖与待补项

现有验证按运行轮次记录。每轮结果关联对应的软件版本、加载产物和台架条件，覆盖范围见下表。

| 能力 | 已有记录 | 尚需补齐的边界 |
|---|---|---|
| SMBus 100 kHz 双端业务 | R4 完成 1000 轮，包括 500 次 GetEID 和 500 次 GetTID，另有 100 项分片、40 项坏 PEC 测试记录 | 分片/坏 PEC 测试需补齐计数单位、载荷和逐项结果。多主并发另做验证 |
| I3C 双端业务 | R3 最新修复版三轮完整生命周期和 GetEID/GetTID，R1 详细记录 TX_READY、IBI_ACK、TX_DONE | IBI 拒绝、短读和延迟等各分支需独立 MCTP 业务注入证据 |
| MCTP Control | 已实现 SetEID、GetEID、GetVersionSupport、GetMessageTypeSupport，已有 EID 9→10→9 的验收记录 | EID 在有未完成事务时切换、切换后多请求方映射仍需设计和测试 |
| PLDM Base | 已实现 SetTID/GetTID/GetTypes/GetVersion/GetCommands，已完成 GetTID 完整响应和 Base 基础回归 | Host SetTID CLI、传感器/PDR、事件、FRU、固件更新需要各自实现与验证 |
| 自动识别和服务启动 | R4 统一入口到达 SERVICE_READY，选择唯一后端 | 首业务包接管/重放、切换过程和不同速率逐项验证。400 kHz 历史测试存在失败，尚待修复与验收 |

## 8. MCU 模拟端扩展设计

现有协议端点可以提供 MCTP 传输与 PLDM Base 的复用起点，第二台 FPGA 还要具备 MCU 在系统中的角色。它需要主动查询 DUT，同时响应来自 i.MX93 的卡级请求。实际 SPI/GPIO 代理服务、持续监控任务和资源映射则要在协议核心外组织。

| 后续场景 | 可利用的基础 | 需要明确的接口或机制 |
|---|---|---|
| 等效 R_LINK 贴装，三端共享 SMBus | 已调通的双向 Block Write、Host Target 接收、芯片协议端点与 PEC | 为新节点规划物理地址/EID/TID。从固定 peer 扩展为按请求来源回包。分别覆盖仲裁丢失和繁忙后公平服务 |
| MCU 模拟端周期查询 DUT | MCTP 与 PLDM Base 编解码 | Requester Tag/IID 分配、响应匹配、采样调度、多个待完成事务的上限与超时 |
| MCU 同时对外响应和对内查询 | 已有 Responder 处理链及 TX 副本机制 | 区分两个方向的事务及资源所有权，检查重组 key、队列背压和接收忙处理 |
| 等效 R_LINK 不贴装，外部请求经 SPI | 业务处理与传输 HAL 分层、统一端点管理的组织方式 | 在 MCU 端解析外部管理请求并映射到 SPIM，在 DUT 实现 SPIS 服务。定义操作、长度、状态及提交确认 |
| cur-proj 有数据待取 | 芯片状态机与前台服务框架 | GPIO OUT 到模拟端 IRQ 的映射、待取数据保留/确认、通知合并和重新取数流程 |
| 从 PLDM Base 走向真实管理资源 | 端点身份与命令分派 | 传感器/PDR、缓存时效、有副作用操作权限及复位/维护语义 |

为三端业务增加的软件机制应先定义可观测结果。例如，在 BMC 和模拟 MCU 都查询同一个告警时，芯片保留什么状态、谁可以清除、响应分别送到哪个物理端点。再将这些要求落到 Requester 事务表、Responder 分派和具体 HAL，使系统硬件拓扑中的三条逻辑路径具备明确的软件实现和验收判据。
