---
title: "cur-proj 算力卡与服务器 BMC 的带外管理硬件设计"
date: 2026-12-12 12:01:00
categories: [嵌入式开发, MCTP 与 PLDM, 原理与网络]
tags: [mctp, pldm, smbus, tutorial]
permalink: 2026/12/12/accelerator-card-management-wiring/
---

服务器 BMC 想知道 cur-proj 的温度，可以直接问芯片，也可以问卡上的 MCU。这两条路对应算力卡的两种装配方式。**R_LINK 贴装时，cur-proj 和板载 GD32F527 一起接入服务器管理总线。R_LINK 不贴装时，GD32F527 成为卡上唯一对外的管理端点，由它通过 SPI 访问 cur-proj。**

两种装配服务于同一分工。BMC 掌握整机状态，按需查询并协调维护。GD32F527 留在卡上持续监控，即使 BMC 暂时没有请求，也会采集芯片状态。cur-proj 提供原始遥测和错误信息，并执行芯片级控制。两种接法的区别在于，**谁能直接对 cur-proj 发起这笔访问**。

## 从服务器接口沿 SCL、SDA 看进卡内

![图 1　服务器 BMC 与算力卡的电气连接，标出 R_LINK、两处 SMBus 滤波以及卡内 SPI/GPIO](accelerator-card-management-wiring/board-wiring.png)

*图 1　从右向左读。BMC 在服务器侧，GD32F527 和 cur-proj 都在算力卡上。图中的 Host 指服务器 BMC。*

从 BMC 向左沿蓝线看，**先遇到 MCU 的接入点，再遇到 R_LINK**。接入点向上的支路经过 MCU 侧的 50 ns 滤波接到其 SMBus 接口。继续向左，主线经过 R_LINK 和电平转换器，接到 cur-proj 的 DIE0。正是这个先后关系，使 R_LINK 的装配只决定 cur-proj 的直连支路是否导通。BMC 与 MCU 在两种装配下都保持连接。

图中一条蓝线代表 SCL、SDA 两根信号。落实到原理图，两根线上各有自己的串联电阻位，R_LINK 是这组装配位的统称。贴装或不贴装在板卡装配时决定，运行期间没有 MUX 选路。

再看 DIE0 内部。SMBus IP 经自己的 50 ns 滤波接到共用引脚，I3C IP 直接接到同一组引脚，旁路该滤波。这样可以从同一个外口进入不同协议的 IP。下文三方共用总线的工作方式按 **SMBus** 描述。若这组引脚运行 I3C，需要按 I3C 的 Controller/Target 关系组织传输，并确认电平转换器和同线器件适配该模式。图中的 DIE1 是芯片内部资源，图示对外管理入口位于 DIE0。[DMTF MCTP over I3C 绑定](https://www.dmtf.org/sites/default/files/standards/documents/DSP0233_1.0.1.pdf)

## R_LINK 贴装时，BMC 和 MCU 都能直接访问 cur-proj

![图 2　R_LINK 贴装，BMC、MCU 和 cur-proj 共享 SMBus，三条管理路径复用同一组引脚](accelerator-card-management-wiring/shared-topology.png)

*图 2　下半部分的三组箭头表示谁向谁发请求，都复用上半部分的同一组 SCL/SDA。橙色虚线表示初始化时的身份分配。*

贴装后，BMC 可以选择问谁。要看整张卡最近一次采样的状态，它访问 **MCU**，由 MCU 返回整理好的结果。要读取某个芯片传感器的当前值，它可以直接访问 **cur-proj**，这笔通信无需 MCU 转发。与此同时，**MCU 也能直接访问 cur-proj**，按自己的周期采样。此装配下，卡内 SPI/GPIO 管理通路停用。

三个器件各有自己的 SMBus 物理地址。其上的 MCTP 端点和 PLDM 管理实体由 BMC 统一初始化。按图中示例，BMC 的 EID 为 `0x08`，MCU 的 EID/TID 为 `0x20/0x01`，cur-proj 为 `0x21/0x02`。EID 用于 MCTP 报文寻址，TID 标识 PLDM 管理实体。BMC 和 MCU 访问的是同一个 cur-proj 身份，这些示例编号也独立于引脚上发送的 SMBus 物理地址。

这对硬件有一个直接要求。以 BMC 读取 cur-proj 为例，请求由 BMC 取得总线后写给 cur-proj。返回结果时，**cur-proj 自己取得总线，再向 BMC 的物理地址发起一次 Block Write**。即使 cur-proj 在应用层只响应查询，其 SMBus 控制器仍要能够主动发送。三个端点都需要主写发送、作为 Target 接收，以及在多主竞争时完成仲裁的能力。[DMTF MCTP over SMBus/I²C §6.11.1](https://www.dmtf.org/sites/default/files/standards/documents/DSP0237_1.2.0.pdf#page=16)

![图 3　R_LINK 贴装时，BMC 负责整机管理，MCU 持续监控，cur-proj 向两者提供芯片服务](accelerator-card-management-wiring/shared-roles.png)

*图 3　两方都具备发起访问的硬件条件，有副作用的操作仍需约定执行权限。*

例如，BMC 和 MCU 先后读取普通温度值，两次读可以各自完成。但如果某个告警位具有“读后清零”语义，MCU 的一次周期读就可能让 BMC 错过故障。总线仲裁能决定本次由谁先发，什么操作会清告警、谁有权清、另一方从哪里取得故障记录，则要由管理软件约定。复位和升级同样需要协调。

## R_LINK 不贴装时，外部请求到 MCU 为止

![图 4　R_LINK 不贴装，外部 SMBus 连接 BMC 与 MCU，卡内 SPI/GPIO 连接 MCU 与 cur-proj](accelerator-card-management-wiring/proxy-topology.png)

*图 4　紫色虚线圈出服务器可见的 MCTP 网络。它跨过板卡边界，包含 BMC 和板载 MCU 两个端点。*

R_LINK 不贴装后，BMC 侧的 SCL、SDA 到 cur-proj 共用外口的直连支路开路。BMC 只发现一个卡侧管理端点，即 GD32F527。外部的 MCTP/PLDM 请求由 MCU 接收、解释并应答，cur-proj 的资源由 MCU 对外描述，服务器不再给芯片另分一个 EID/TID。MCU 根据请求选用缓存或发起卡内 SPI 操作，因此外部的一条 PLDM 命令不必一一对应一笔 SPI 事务。

**从 BMC 下发控制。** BMC 经 SMBus 把控制请求发给 MCU。MCU 解出目标和参数，以 SPI 主机（SPIM）身份选中 cur-proj 的 DIE0 从接口（SPIS），驱动 CS、SCLK，通过 MOSI 送出命令和数据，通过 MISO 取得芯片返回的数据或状态。MCU 再用外部 PLDM 响应把结果交给 BMC。卡内 SPI 承载的是板卡定义的控制和数据，MCU 在这里充当管理代理。

**从 cur-proj 上报状态。** 芯片出现新告警时，先准备好待取数据，再通过 DIE0 的 GPIO OUT 通知 MCU 的 GPIO/IRQ IN。这个信号只表达“有数据待取”。接下来仍由 MCU 拉起一笔 SPI 读，提供片选和时钟，取回告警内容并更新卡级状态。BMC 随后可以查询该状态。若已配置 PLDM 事件接收，MCU 也可主动经 SMBus 向 BMC 报告。GPIO 的终点是板载 MCU。

![图 5　R_LINK 不贴装时，MCU 统一处理外部管理、卡内持续监控和 cur-proj 待取通知](accelerator-card-management-wiring/proxy-roles.png)

*图 5　BMC 仍负责整机策略，cur-proj 仍负责提供芯片事实和执行动作。外部请求与卡内采样都由 MCU 调度。*

回到最初的温度查询。贴装时，BMC 可以直接向芯片取当前值，也可以向 MCU 取卡级快照。不贴装时，BMC 始终问 MCU，读数有多新取决于 MCU 最近一次采样，以及该查询是否要求即时刷新。评审这套设计时，应先沿图 1 确认**哪一段物理连通**，再沿图 2 或图 4 确认**哪一个器件对本次结果负责**。至于 R_LINK 阻值、接口电压与转换器型号，以及 SPI 帧格式、GPIO 极性和清除时机，架构图未给出，分别以板级原理图和接口定义为准。
