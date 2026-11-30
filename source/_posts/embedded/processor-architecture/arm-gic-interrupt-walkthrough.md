---
title: "UART 收到一个字节后，Arm GIC 怎样通知 CPU？"
date: 2026-11-30
description: "从一个电平触发的串口中断读懂 GICv3 的 INTID、路由、应答与结束，再看 PCIe MSI 怎样经 ITS 送到处理器。"
categories: ["嵌入式开发", "处理器架构"]
tags: ["arm", "gic", "interrupts", "uart", "msi", "tutorial"]
permalink: "2026/11/30/arm-gic-interrupt-walkthrough/"
toc: true
---

UART 是处理串口收发的外设。它收到的字节先放进接收 FIFO，一个按到达顺序读出的小队列。假设队列原先为空，刚收到字符 `A`，也就是 `0x41`。我们把接收门限设成一个字节，打开接收中断，让 UART 在 FIFO 非空时持续拉起中断线。主机有两个处理单元，叫 PE A 和 PE B。现在希望由 B 收走这个字节。

调试时会看到两个数。字符值 `0x41` 留在 UART 的 FIFO 里。**40** 是本例分配给这条中断线的 **INTID**（Interrupt Identifier）。GIC 递交 40，串口驱动随后才从 UART 读到 `0x41`。两个数的来处不同，用它们调试时，观察点也不同。本文的设备、编号和路由都是教学设定。

## 先认出谁负责哪一段

Arm A-profile 常用的 GIC 是通用中断控制器（Generic Interrupt Controller）。PE（Processing Element）是执行指令、接收异常的处理单元。在本例中，可以先把两个 PE 理解为两颗 CPU 核。IRQ 则是一类送到 PE 的中断请求，PE 收到后进入相应异常入口。**IRQ 入口本身还没告诉软件是哪只外设。**

| GICv3 的部件 | 程序通常在哪里与它打交道 | 放回这只 UART 怎么看 |
|---|---|---|
| Distributor（GICD，分发器） | 通过内存映射配置共享外设中断的触发方式、优先级、使能和目的地 | 把共享中断 40 配成电平触发，目标设为 PE B |
| Redistributor（GICR，重分发器） | 每个 PE 有自己的 GICR 接口。这里配置这个 PE 的 SGI、PPI，支持 LPI 时还关联 LPI 表 | 想给 UART 40 选核，应查 GICD 的 SPI 路由。换成 B 的本地定时器或下文的 LPI，才需要查 B 对应的 GICR 配置 |
| CPU interface（CPU 接口） | 在 GICv3 原生模式下，PE 通过 `ICC_*` 系统寄存器设置优先级屏蔽、应答、结束中断 | B 在这里读出 40，也在这里告知 GIC 这次处理已经结束 |

这里的 **SPI** 展开是 *Shared Peripheral Interrupt*，表示可在系统里路由给目标 PE 的共享外设中断。串行外设总线 SPI（Serial Peripheral Interface）也恰好写作 SPI。哪怕这个外设是 UART，它的中断也可以属于前一种 SPI。[Arm GICv3/v4 入门手册，Interrupt types 与 GIC components](https://documentation-service.arm.com/static/68077c770887e84c5ae973da)

## 字节抵达后，PE B 怎么找到 UART

为了讲清一条具体路径，假设 UART 40 属于 **Non-secure Group 1**，目标 PE B 的非安全 EL1（操作系统内核所在的异常级）接收物理 IRQ。系统寄存器接口已启用，Group 1 与中断 40 均已使能，中断优先级也能通过 B 的门限。安全分组和更高异常级的路由设置会影响谁最终收到 IRQ，这里先固定这些条件。

![UART 收到字节、GIC 路由 SPI 40、PE B 应答并进入串口驱动](arm-gic-interrupt-walkthrough/gic-uart-route.svg)

1. **UART 拉起线。** 字节进 FIFO 后，UART 的接收条件成立。GIC 将 40 记为 pending，即“有一次中断等着处理”。这个时刻 B 可能还在执行别的代码。
2. **GIC 选目的地。** 在本例使用的指定目标路由中，`GICD_IROUTER40` 选择 B 的 affinity（处理单元在平台拓扑中的标识）。若 B 本地屏蔽了 IRQ，或优先级不足以抢占正在处理的中断，pending 和“B 已进入处理函数”之间会隔一段时间。
3. **B 进入公共 IRQ 入口。** B 从 `ICC_IAR1_EL1` 应答一个符合条件的 Group 1 中断。这次返回的 INTID 是 40。应答会推进 GIC 的中断状态，所以不要为了打印日志再读一次 IAR。内核的中断分派代码根据第一次读到的编号找到已注册的 UART 处理程序。
4. **串口驱动取数。** 驱动读 UART 的接收寄存器，把 `0x41` 交给上层。在这个简化例子里，读走最后一个字节就消除了“FIFO 非空”的条件，UART 撤销电平。换一款 UART，接收超时、溢出或其他已使能的中断原因可能要单独处理，以外设手册为准。

在 Linux 里还可能看到第三个数。比如，使用 Arm GIC 设备树绑定时，设备树的 `GIC_SPI 8` 写的是 **SPI 类别内**的编号，换算成 GIC 的 INTID 是 `32 + 8 = 40`。Linux 通过 IRQ domain 建立映射后，`/proc/interrupts` 左栏显示的 Linux IRQ 号又可能不同。核对接线时，要先搞清文档中那一列写的是哪一种号。[Linux v6.6 的 GICv3 设备树绑定](https://github.com/torvalds/linux/blob/v6.6/Documentation/devicetree/bindings/interrupt-controller/arm%2Cgic-v3.yaml)

## 读完字符，GIC 还在等什么

调串口时有时会碰见这种现象。第一次中断到了，处理函数也运行了，刚退出又进来了。把下面三件事分开看，就知道该查哪个部件。

| 发生的动作 | 改变的状态 |
|---|---|
| 读 `ICC_IAR1_EL1` 应答 | 对有效的 UART SPI，GIC 将这一实例置为 active，并更新当前运行优先级。外设仍保持有效电平时，还可能同时 pending |
| 驱动读取 UART、处理其余已触发的原因 | 外设有机会撤销中断线。这里才会真正取走 FIFO 的字节 |
| 写 `ICC_EOIR1_EL1`，必要时再写 `ICC_DIR_EL1` | 对已应答的 40 进行 priority drop（释放本次中断占用的运行优先级）以及 deactivation（撤销 active 状态） |

最容易混的是最后一行。对于这个物理 SPI，在 **EOImode=0** 时，匹配的 EOIR 写会同时完成 priority drop 和 deactivation。**EOImode=1** 时，软件把这两步分开，先向 EOIR 写回应答到的 INTID，稍后再向 DIR 写该 INTID 完成 deactivation。实际内核可以先降运行优先级，再处理外设、最后撤销 active。这个先后顺序取决于采用的模式和内核实现。

如果线一直有效，GIC 在结束本次处理后仍可能再次递交 40。相反，若串口条件已经清除但漏掉了分离模式下的 deactivation，同一 SPI 后续递交可能被 active 状态挡住。对于“只进一次”和“进个不停”这两种相反现象，UART 原因寄存器、GIC 的 pending/active 状态、CPU 接口实际走过的应答和结束路径，最好放在一起看。[Arm GIC 架构规范，Interrupt states 与 End of Interrupt](https://documentation-service.arm.com/static/67eaa4d098aa3c3b6eea7351)

## 定时器、核间通知、PCIe 设备分别属于哪类

| 类型 | 入门常用的 INTID 范围 | 一个容易记住的例子 |
|---|---:|---|
| SGI，软件生成中断 | 0～15 | A 通知 B 重新调度。操作系统用软件触发核间中断 |
| PPI，私有外设中断 | 16～31 | 每个 PE 的本地定时器。同一号码在 A 和 B 可以对应各自的定时器实例 |
| SPI，共享外设中断 | 32～1019 | 本例 UART 占用 40，GICD 路由给 B。“共享”不表示每颗核都接收一份 |
| LPI，局部性相关外设中断 | 8192 起，实际上限取决于实现 | PCIe 设备某个队列的 MSI，经翻译后成为发往 B 的物理 LPI |

表里列的是传统 SGI、PPI、SPI 段。GICv3.1 定义了可选的扩展 PPI、SPI 范围。1020～1023 这组数有特殊用途，例如 IAR 返回 1023 可表示此时没有可应答的中断。不能拿这些特殊值调用普通设备处理程序。[Arm GICv3/v4 入门手册，INTID 分类](https://documentation-service.arm.com/static/68077c770887e84c5ae973da)

## PCIe 网卡完成一项工作时，谁给它编号

把 UART 换成网卡，设备可以用原生 MSI/MSI-X 发通知。完成队列里有了新条目时，网卡向系统预先配置的消息地址发一笔写。在支持 **ITS（Interrupt Translation Service，中断翻译服务）** 的 GICv3 平台上，一条典型的物理中断路径如下。

![PCIe 设备的 MSI 经 ITS 按 DeviceID 和 EventID 映射为 LPI 8192，送往 PE B](arm-gic-interrupt-walkthrough/gic-msi-translation.svg)

ITS 根据事务的设备身份取得 **DeviceID**，用它选该设备的翻译表，再用消息中的 **EventID** 查表项。操作系统预先建立的映射给出物理 INTID，例如 **8192**，以及指向目标 GICR 的中断集合（collection）。B 对应的 GICR 管理这项 LPI 的 pending，CPU 接口向 B 递交。B 应答到的就是 8192。PCIe Requester ID 怎样转成 ITS 使用的 DeviceID 取决于平台接线与固件描述，不能单靠一个 MSI 数据字反推出全部身份。

这条路也解释了为什么不能把上一节硬套过来。物理 LPI 采用消息触发，有 pending 状态，没有 SPI 那样需显式去激活的 active 状态。应答后仍要完成优先级处理，但不用再给 LPI 8192 发一笔 DIR 来“清网卡”。网卡驱动消费完成队列、处理设备自己的状态，是另外的动作。

ITS 是可选部件。GIC 架构也定义了由 Redistributor 直接接收物理 LPI 的实现方式。看到一台机器支持 MSI 时，要先查它的中断控制器和实际映射。原生 MSI 描述的是设备发通知的方式，ITS 描述的是这类平台如何处理这次写入。[Arm GIC 架构规范，Locality-specific Peripheral Interrupts and the ITS](https://documentation-service.arm.com/static/601412d54ccc190e5e681269)

## 读芯片手册时，版本号怎么看

如果资料里写的是 **GICv2**，会经常见到以内存映射方式访问的 `GICC_*` CPU 接口。**GICv3** 引入面向 PE 的 Redistributor、基于 affinity 的路由及原生系统寄存器接口。**GICv4** 在这一基础上扩展了虚拟化，典型能力是将虚拟 LPI 直接注入虚拟处理单元。读普通物理 UART 的路径，从 v3 的几个部件开始就够用了。[Arm GICv3/v4 入门手册](https://documentation-service.arm.com/static/68077c770887e84c5ae973da)

**CoreLink GIC-600** 则是实现 GICv3 架构的具体控制器 IP。架构手册回答“读 IAR 或写 EOIR 的语义是什么”，IP 和 SoC 手册回答“这颗芯片实现了哪些选项，这个地址上接的是哪个实例”。把型号末尾的 600 当成架构版本，会查错资料。[Arm CoreLink GIC-600 技术参考手册](https://documentation-service.arm.com/static/5e7ddb7fa3736a0d2e8619bb)

要换到 RISC-V 对照，可以继续沿用第一节的字节，看看 hart 何时进入 trap，又从哪里知道中断来源。两套架构用同一只串口，比背两张缩写表更直观。[RISC-V 中断入门](/2026/11/30/riscv-architecture-interrupt-basics/) · [Arm GIC 与 RISC-V AIA 对照](/2026/11/30/arm-gic-vs-riscv-aia/)
